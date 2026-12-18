import { err, ok, type Result } from "neverthrow";
import type { AgentPort, CompleteError } from "../../conversation/domain/agent-port";
import type { Clock } from "../../conversation/domain/clock";
import {
  evidenceFor,
  extractionPrompt,
  lessonSystem,
  parseCandidates,
  type LessonRepository,
  type EvidenceCandidate,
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
  lesson_extract: {
    title: "会話から教訓を拾う",
    model: "medium",
    minutes: 5,
    system: lessonSystem,
  },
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

export function createLessonQueue(
  deps: LessonDependencies,
  high: () => void,
  progress: QueueProgress,
) {
  const { repo, clock, log, shutdown } = deps;
  const pending = new Set<string>();
  const waitingForTurn = new Set<string>();
  let running: Promise<CompleteError | null> | undefined;
  let active: string | undefined;
  async function extract(id: string) {
    const scan = repo.read(id);
    if (scan === "active") {
      waitingForTurn.add(id);
      return null;
    }
    waitingForTurn.delete(id);
    if (!scan) return null;
    const items: EvidenceCandidate[] = [];
    if (scan.events.some((e) => e.type === "turn_end")) {
      const result = await askLessons(
        deps,
        "lesson_extract",
        extractionPrompt(scan.context, repo.index(), scan.events, deps.instructions?.(id) ?? null),
        (text) => parseCandidates(text, scan.events[0].seq, scan.events.at(-1)!.seq),
        id,
      );
      if (result.isErr()) return result.error;
      items.push(...evidenceFor(scan, result.value.candidates));
      const dropped = result.value.dropped + result.value.candidates.length - items.length;
      if (dropped) log(`範囲外または文字数が合わない候補を ${dropped} 件捨てました。`, id);
    }
    if (shutdown.aborted || !repo.enabled()) return null;
    const saved = repo.transaction(() => repo.save(scan, items, clock.now()));
    if (saved && items.some((item) => item.urgency === "high")) high();
    return null;
  }
  async function drain() {
    for (const id of pending) {
      pending.delete(id);
      active = id;
      try {
        if (shutdown.aborted || !repo.enabled()) continue;
        const failure = await extract(id);
        if (failure?.kind === "usage_limit") {
          pending.clear();
          return failure;
        }
        if (failure && !shutdown.aborted) {
          pending.delete(id);
          log("会話から教訓を拾えませんでした。", id);
        }
      } catch {
        pending.delete(id);
        log("会話を読み取れないか、教訓を保存できませんでした。", id);
      } finally {
        active = undefined;
        progress.finished();
      }
    }
    return null;
  }
  function add(ids: string[], source: "close" | "round" = "close") {
    if (shutdown.aborted || !repo.enabled()) return;
    for (const id of ids) {
      if (pending.has(id) || (source === "round" && id === active)) continue;
      pending.add(id);
      progress.added();
    }
    if (!running && pending.size)
      running = Promise.resolve()
        .then(drain)
        .finally(() => {
          running = undefined;
          if (pending.size) add([]);
        });
  }
  return {
    add,
    size: () => pending.size + (active === undefined ? 0 : 1),
    turnFinished: (id: string) => {
      if (waitingForTurn.delete(id)) add([id]);
    },
    async idle() {
      while (running) {
        const failure = await running;
        if (failure) return failure;
      }
      return null;
    },
  };
}
