import { err, ok, type Result } from "neverthrow";
import type { AgentPort, CompleteError, Completion } from "../../conversation/domain/agent-port";
import type { Clock } from "../../conversation/domain/clock";
import type { CompletionFinishReason, LessonFailureKind } from "../../../../shared/api/lessons";
import {
  evidenceFor,
  extractionPrompt,
  extractionRepairPrompt,
  lessonSystem,
  parseExtraction,
  type LessonRepository,
  type EvidenceCandidate,
  type Scan,
} from "../domain/lessons";
import { improvementSystem } from "../domain/improvements";

export type LessonDependencies = {
  repo: LessonRepository;
  clock: Clock;
  agent: Pick<AgentPort, "complete">;
  log: (message: string, conversationId?: string) => void;
  shutdown: AbortSignal;
  instructions?: (conversationId: string) => string | null;
  round?: { limit?: CompleteError };
};

const agentFailureReasons = {
  usage_limit: "利用枠切れ",
  connection: "エージェントに接続できませんでした。",
  execution: "エージェントでの実行に失敗しました。",
  request_rejected: "エージェントが要求を拒否しました。",
};

const calls = {
  lesson_consolidate: {
    title: "教訓をまとめる",
    model: "large",
    minutes: 10,
    system: lessonSystem,
  },
  improvement_group: {
    title: "改善案のために教訓を組分けする",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  improvement_files: {
    title: "改善案のために読むファイルを選ぶ",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  improvement_edits: {
    title: "改善案の差分を作る",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  improvement_comment_files: {
    title: "コメントへの返信のために読むファイルを選ぶ",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  improvement_comment_reply: {
    title: "コメントに返信する",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  improvement_failure_files: {
    title: "反映の失敗を直すために読むファイルを選ぶ",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  improvement_failure_reply: {
    title: "反映の失敗を AI と直す",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  improvement_reapply_files: {
    title: "当て直しのために読むファイルを選ぶ",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  improvement_reapply_edits: {
    title: "最新の内容に変更を当て直す",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
  criteria_update: {
    title: "改善案を作る基準を見直す",
    model: "large",
    minutes: 10,
    system: improvementSystem,
  },
} as const;

export async function askLessons<T>(
  deps: LessonDependencies,
  purpose: keyof typeof calls,
  prompt: string,
  validate: (text: string, attempt: number) => Result<T, string> | Promise<Result<T, string>>,
  conversationId?: string,
): Promise<Result<T, CompleteError>> {
  const { repo, clock, agent, shutdown } = deps;
  const { title, model, minutes, system } = calls[purpose];
  const lesson = purpose.startsWith("lesson_");
  const requiresEnabled =
    lesson ||
    purpose === "improvement_group" ||
    purpose === "improvement_files" ||
    purpose === "improvement_edits" ||
    purpose === "criteria_update";
  let correction = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (shutdown.aborted || (requiresEnabled && !repo.enabled()))
      return err({ message: `${lesson ? "教訓" : "改善案"}の処理を停止しました。` });
    if (deps.round?.limit) return err(deps.round.limit);
    const deadline = new AbortController();
    const signal = AbortSignal.any([shutdown, deadline.signal]);
    const cancel = clock.setTimeout(() => deadline.abort(), minutes * 60000);
    const cancelled = () =>
      err({
        message: shutdown.aborted
          ? "ランナーが終了しました。"
          : `${lesson ? "教訓" : "改善案"}の処理が ${minutes} 分以内に終わりませんでした。`,
      });
    let abort = () => {};
    try {
      const stopped = new Promise<ReturnType<typeof cancelled>>((resolve) => {
        abort = () => resolve(cancelled());
        signal.addEventListener("abort", abort, { once: true });
      });
      const settings = repo.agentSettings();
      const result = await Promise.race([
        stopped,
        agent.complete({
          agent: settings.agent,
          apiProvider: settings.apiProvider,
          selectedModel: settings.selectedModel,
          model,
          purpose,
          ...(conversationId && { conversationId }),
          title,
          system,
          prompt: prompt + correction,
          signal,
        }),
      ]);
      if (signal.aborted) return cancelled();
      if (result.isErr()) {
        const { kind }: CompleteError = result.error;
        const failure = {
          kind,
          message: kind ? agentFailureReasons[kind] : "エージェントの呼び出しに失敗しました。",
        };
        if (failure.kind === "usage_limit" && deps.round) deps.round.limit ??= failure;
        return err(failure);
      }
      const checked = await validate(result.value.text, attempt);
      if (checked.isOk()) return ok(checked.value);
      correction = "\n前の回答の修正点\n" + checked.error;
    } finally {
      signal.removeEventListener("abort", abort);
      cancel();
    }
  }
  return err({
    message:
      `${lesson ? "教訓" : "改善案"}の出力を 2 回とも反映できませんでした。` +
      correction.split("\n").at(-1),
  });
}

export type QueueProgress = { added(): void; finished(): void };

const extractionTimeoutMs = 15 * 60 * 1000;
const extractionTimeoutDetail = "会話 1 本の抽出が 15 分以内に終わりませんでした。";
const detailLimit = 300;
const limitDetail = (text: string) => Array.from(text).slice(0, detailLimit).join("");

type ExtractionDiagnostics = {
  kind: LessonFailureKind;
  detail: string;
  stopReason: CompletionFinishReason | null;
  outputTokens: number | null;
  textLength: number | null;
  attempts: number;
  durationMs: number;
};

type CallOutcome =
  | { kind: "ok"; completion: Completion }
  | { kind: "error"; error: CompleteError }
  | { kind: "timeout" }
  | { kind: "stopped" };

type ExtractOutcome =
  | { kind: "ok" }
  | { kind: "none" }
  | { kind: "stopped" }
  | { kind: "quota"; error: CompleteError }
  | { kind: "failed" };

export function createLessonQueue(
  deps: LessonDependencies,
  high: () => void,
  progress: QueueProgress,
) {
  const { repo, clock, log, shutdown } = deps;
  const pending = new Set<string>();
  const active = new Set<string>();
  const waitingForTurn = new Set<string>();
  const drainedWaiters: (() => void)[] = [];
  let stopQuota: CompleteError | null = null;
  let settledQuota: CompleteError | null = null;

  function logFailure(id: string, failure: ExtractionDiagnostics) {
    log(
      `教訓の抽出に失敗しました。kind=${failure.kind} detail=${failure.detail} stopReason=${failure.stopReason ?? ""} outputTokens=${failure.outputTokens ?? ""} textLength=${failure.textLength ?? ""} attempts=${failure.attempts} durationMs=${failure.durationMs}`,
      id,
    );
  }

  function recordFailure(scan: Scan, failure: ExtractionDiagnostics, lastSeq: number) {
    repo.transaction(() =>
      repo.recordFailure(
        scan,
        {
          lastKind: failure.kind,
          lastDetail: failure.detail,
          lastStopReason: failure.stopReason,
          lastOutputTokens: failure.outputTokens,
          lastTextLength: failure.textLength,
          lastAttempts: failure.attempts,
          lastDurationMs: failure.durationMs,
          lastSeq,
        },
        clock.now(),
      ),
    );
  }

  async function callExtraction(
    prompt: string,
    signal: AbortSignal,
    timedOut: () => boolean,
    id: string,
  ): Promise<CallOutcome> {
    const settings = repo.agentSettings();
    let onAbort = () => {};
    const aborted = new Promise<CallOutcome>((resolve) => {
      onAbort = () =>
        resolve(
          shutdown.aborted
            ? { kind: "stopped" }
            : timedOut()
              ? { kind: "timeout" }
              : { kind: "stopped" },
        );
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    const call = deps.agent
      .complete({
        agent: settings.agent,
        apiProvider: settings.apiProvider,
        selectedModel: settings.selectedModel,
        model: "medium",
        purpose: "lesson_extract",
        conversationId: id,
        title: "会話から教訓を拾う",
        system: lessonSystem,
        prompt,
        signal,
      })
      .then((result): CallOutcome =>
        result.isErr()
          ? { kind: "error", error: result.error }
          : { kind: "ok", completion: result.value },
      );
    try {
      return await Promise.race([aborted, call]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function extractConversation(
    id: string,
    quotaExhausted: () => boolean,
  ): Promise<ExtractOutcome> {
    const scan = repo.read(id);
    if (scan === "active") {
      waitingForTurn.add(id);
      return { kind: "none" };
    }
    if (!scan) return { kind: "none" };
    if (!scan.events.some((event) => event.type === "turn_end")) {
      if (shutdown.aborted || !repo.enabled()) return { kind: "stopped" };
      const saved = repo.transaction(() => repo.save(scan, [], clock.now()));
      return saved ? { kind: "ok" } : { kind: "none" };
    }
    const startedAt = clock.now();
    const from = scan.events[0]!.seq;
    const to = scan.events.at(-1)!.seq;
    const basePrompt = extractionPrompt(
      scan.context,
      repo.index(),
      scan.events,
      deps.instructions?.(id) ?? null,
    );
    const deadline = new AbortController();
    let timedOut = false;
    const cancelDeadline = clock.setTimeout(() => {
      timedOut = true;
      deadline.abort();
    }, extractionTimeoutMs);
    const signal = AbortSignal.any([shutdown, deadline.signal]);
    let attempts = 0;
    let prompt = basePrompt;
    let lastFailure: ExtractionDiagnostics | null = null;
    try {
      while (attempts < 2) {
        if (shutdown.aborted || !repo.enabled()) return { kind: "stopped" };
        if (deps.round?.limit) return { kind: "quota", error: deps.round.limit };
        if (quotaExhausted()) return { kind: "stopped" };
        if (attempts > 0 && extractedRemaining(startedAt) <= 0) break;
        attempts++;
        const outcome = await callExtraction(prompt, signal, () => timedOut, id);
        if (outcome.kind === "stopped") return { kind: "stopped" };
        if (shutdown.aborted || !repo.enabled()) return { kind: "stopped" };
        if (outcome.kind === "timeout") {
          const failure: ExtractionDiagnostics = {
            kind: "timeout",
            detail: extractionTimeoutDetail,
            stopReason: null,
            outputTokens: null,
            textLength: null,
            attempts,
            durationMs: clock.now() - startedAt,
          };
          logFailure(id, failure);
          recordFailure(scan, failure, to);
          return { kind: "failed" };
        }
        if (outcome.kind === "error") {
          if (outcome.error.kind === "usage_limit")
            return {
              kind: "quota",
              error: { kind: "usage_limit", message: agentFailureReasons.usage_limit },
            };
          const kind: LessonFailureKind =
            outcome.error.kind === "connection"
              ? "connection"
              : outcome.error.kind === "request_rejected"
                ? "request_rejected"
                : "execution";
          const failure: ExtractionDiagnostics = {
            kind,
            detail: limitDetail(
              outcome.error.message ||
                agentFailureReasons[kind] ||
                "エージェントの呼び出しに失敗しました。",
            ),
            stopReason: null,
            outputTokens: null,
            textLength: null,
            attempts,
            durationMs: clock.now() - startedAt,
          };
          logFailure(id, failure);
          recordFailure(scan, failure, to);
          return { kind: "failed" };
        }
        const completion = outcome.completion;
        const parsed = parseExtraction(completion.text, from, to, completion.finishReason);
        if (parsed.kind === "ok") {
          if (shutdown.aborted || !repo.enabled()) return { kind: "stopped" };
          const items: EvidenceCandidate[] = evidenceFor(scan, parsed.candidates);
          const dropped = parsed.dropped + parsed.candidates.length - items.length;
          if (dropped)
            log(
              `範囲外または文字数が合わない候補を ${dropped} 件捨てました。${parsed.detail ? `(${parsed.detail})` : ""}`,
              id,
            );
          const saved = repo.transaction(() => repo.save(scan, items, clock.now()));
          if (saved && items.some((item) => item.urgency === "high")) high();
          return { kind: "ok" };
        }
        const failure: ExtractionDiagnostics = {
          kind: parsed.failureKind,
          detail: parsed.detail,
          stopReason: completion.finishReason,
          outputTokens: completion.usage.outputTokens,
          textLength: Array.from(completion.text).length,
          attempts,
          durationMs: clock.now() - startedAt,
        };
        logFailure(id, failure);
        lastFailure = failure;
        if (parsed.failureKind === "truncated") {
          recordFailure(scan, failure, to);
          return { kind: "failed" };
        }
        if (attempts >= 2) {
          recordFailure(scan, failure, to);
          return { kind: "failed" };
        }
        if (extractedRemaining(startedAt) <= 0) {
          recordFailure(scan, failure, to);
          return { kind: "failed" };
        }
        if (quotaExhausted()) return { kind: "stopped" };
        prompt = extractionRepairPrompt(completion.text, parsed.detail);
      }
      if (lastFailure) {
        recordFailure(scan, lastFailure, to);
        return { kind: "failed" };
      }
      return { kind: "none" };
    } finally {
      cancelDeadline();
    }
  }

  function extractedRemaining(startedAt: number) {
    return extractionTimeoutMs - (clock.now() - startedAt);
  }

  async function runExtract(id: string) {
    try {
      if (shutdown.aborted || !repo.enabled()) return { kind: "stopped" } as const;
      return await extractConversation(id, () => !!stopQuota || !!deps.round?.limit);
    } catch {
      log("会話を読み取れないか、教訓を保存できませんでした。", id);
      return { kind: "none" } as const;
    }
  }

  const stopped = () => shutdown.aborted || !repo.enabled() || !!stopQuota || !!deps.round?.limit;

  function settle() {
    if (active.size > 0 || pending.size > 0) return;
    if (stopQuota) {
      settledQuota = stopQuota;
      stopQuota = null;
    }
    const waiters = drainedWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  function startNext() {
    if (stopped()) {
      pending.clear();
      settle();
      return;
    }
    while (active.size < 3 && pending.size > 0) {
      const id = pending.values().next().value!;
      pending.delete(id);
      if (active.has(id)) continue;
      active.add(id);
      void runExtract(id).then((outcome) => {
        if (outcome.kind === "quota") {
          stopQuota ??= outcome.error;
          if (deps.round) deps.round.limit ??= outcome.error;
          pending.clear();
        }
        if (outcome.kind === "stopped") pending.clear();
        active.delete(id);
        progress.finished();
        startNext();
        settle();
      });
    }
  }

  function add(ids: string[], source: "close" | "round" = "close", limit?: number) {
    if (stopped()) return;
    if (active.size === 0 && pending.size === 0) settledQuota = null;
    let added = 0;
    for (const id of ids) {
      if (pending.has(id) || active.has(id)) continue;
      if (source === "close" && !repo.queueableOnClose(id)) continue;
      if (limit !== undefined && added >= limit) break;
      pending.add(id);
      added++;
      progress.added();
    }
    startNext();
  }

  return {
    add,
    size: () => pending.size + active.size,
    turnFinished: (id: string) => {
      if (waitingForTurn.delete(id)) add([id]);
    },
    async idle(): Promise<CompleteError | null> {
      while (active.size > 0 || pending.size > 0) {
        await new Promise<void>((resolve) => drainedWaiters.push(resolve));
      }
      const quota = settledQuota;
      settledQuota = null;
      return quota;
    },
  };
}
