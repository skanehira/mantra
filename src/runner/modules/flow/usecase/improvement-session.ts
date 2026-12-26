import { err, ok, type Result } from "neverthrow";
import {
  apiProviderNames,
  isCloudApiProvider,
  type Agent,
  type ApiProvider,
} from "../../../../shared/agent";
import type {
  AgentOutput,
  AgentPort,
  AgentSession,
  CompleteError,
  TokenUsage,
} from "../../conversation/domain/agent-port";
import type { Clock } from "../../conversation/domain/clock";
import { classifyStop, type RateLimit } from "../../conversation/domain/stop-reason";
import { improvementSystem } from "../domain/improvements";

export type ImprovementPurpose =
  | "improvement_group"
  | "improvement_edits"
  | "improvement_comment_reply"
  | "improvement_failure_reply"
  | "improvement_reapply_edits"
  | "criteria_update";

export type SavedSession = {
  id: string;
  agent: Agent;
  apiProvider: ApiProvider | null;
  model: string;
};

export type ImprovementSessionRun<T> = {
  purpose: ImprovementPurpose;
  cwd: string;
  roots: readonly string[];
  additionalDirectories?: readonly string[];
  context: { improvementId: string; projectId: string };
  round?: { limit?: CompleteError };
  requireEnabled?: boolean;
  saved: SavedSession | null;
  freshPrompt: string;
  resumePrompt: string;
  validate: (text: string, attempt: number) => Result<T, string> | Promise<Result<T, string>>;
  onSession?: (session: {
    id: string;
    model: string;
    agent: Agent;
    apiProvider: ApiProvider | null;
  }) => void;
};

export type SessionUsage = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  model: string | null;
  purpose: string;
  usage: TokenUsage;
  createdAt: number;
};

export type ImprovementSessionDependencies = {
  agent: Pick<AgentPort, "open">;
  settings: () => { agent: Agent; apiProvider: ApiProvider | null; selectedModel: string | null };
  enabled: () => boolean;
  clock: Clock;
  shutdown: AbortSignal;
  uuid: () => string;
  recordUsage: (entry: SessionUsage) => void;
};

type Settings = ReturnType<ImprovementSessionDependencies["settings"]>;
type Deadline = { signal: AbortSignal; cancel: () => void; expiresAt: number; message: string };
type Handle = {
  session: AgentSession;
  iterator: AsyncIterator<AgentOutput>;
  close: () => void;
};
type OpenOutcome =
  | { kind: "ready"; handle: Handle }
  | { kind: "retry_fresh" }
  | { kind: "error"; error: CompleteError };
type TurnOutcome = { kind: "ok"; text: string } | { kind: "error"; error: CompleteError };

const fiveHourLimit = {
  minutes: 5 * 60,
  message: "改善案の処理が 5 時間以内に終わりませんでした。",
};
const tenMinuteLimit = { minutes: 10, message: "改善案の処理が 10 分以内に終わりませんでした。" };
const sessionLimits: Record<ImprovementPurpose, { minutes: number; message: string }> = {
  improvement_group: fiveHourLimit,
  improvement_edits: fiveHourLimit,
  criteria_update: fiveHourLimit,
  improvement_reapply_edits: fiveHourLimit,
  improvement_comment_reply: tenMinuteLimit,
  improvement_failure_reply: tenMinuteLimit,
};
const stoppedMessage = "改善案の処理を停止しました。";
const agentFailureReasons = {
  usage_limit: "利用枠切れ",
  connection: "エージェントに接続できませんでした。",
  execution: "エージェントでの実行に失敗しました。",
  request_rejected: "エージェントが要求を拒否しました。",
};

export function createImprovementSession(deps: ImprovementSessionDependencies) {
  const abortError = (deadline: Deadline): CompleteError => {
    if (deps.shutdown.aborted) return { message: "ランナーが終了しました。" };
    if (deadline.signal.aborted) return { message: deadline.message };
    return { message: "ランナーが終了しました。" };
  };
  const makeDeadline = (purpose: ImprovementPurpose): Deadline => {
    const limit = sessionLimits[purpose];
    const controller = new AbortController();
    const cancel = deps.clock.setTimeout(() => controller.abort(), limit.minutes * 60_000);
    return {
      signal: AbortSignal.any([deps.shutdown, controller.signal]),
      cancel,
      expiresAt: deps.clock.now() + limit.minutes * 60_000,
      message: limit.message,
    };
  };
  const stopped = (deadline: Deadline) =>
    new Promise<never>((_resolve, reject) => {
      const stop = () => reject(abortError(deadline));
      if (deadline.signal.aborted) stop();
      else deadline.signal.addEventListener("abort", stop, { once: true });
    });
  async function openSession(
    useResume: boolean,
    saved: SavedSession | null,
    settings: Settings,
    requestedModel: string | null,
    params: ImprovementSessionRun<unknown>,
    deadline: Deadline,
  ): Promise<OpenOutcome> {
    const cloud = isCloudApiProvider(settings.apiProvider);
    const session = deps.agent.open({
      agent: settings.agent,
      apiProvider: settings.apiProvider,
      sessionId: useResume && saved ? saved.id : deps.uuid(),
      resume: useResume && saved !== null,
      cwd: params.cwd,
      model: requestedModel,
      permissionMode: "bypassPermissions",
      appendSystemPrompt: improvementSystem,
      readOnlyTools: { roots: params.roots },
      ...(cloud ? { effort: "max" } : {}),
      ...(params.additionalDirectories?.length
        ? { additionalDirectories: [...params.additionalDirectories] }
        : {}),
      appTools: [],
      context: {
        conversationId: params.context.improvementId,
        projectId: params.context.projectId,
      },
      onQuestion: async () => {
        throw new Error("質問はできません。");
      },
      onPermission: async () => ({ behavior: "deny", message: "この操作はできません。" }),
    });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      session.close();
    };
    const iterator = session.output[Symbol.asyncIterator]();
    const stop = stopped(deadline).catch((error: CompleteError) => ({
      kind: "error" as const,
      error,
    }));
    const work = (async (): Promise<OpenOutcome> => {
      try {
        let init: { sessionId: string; model: string } | null = null;
        for (;;) {
          const next = await iterator.next();
          if (next.done) {
            return useResume
              ? { kind: "retry_fresh" }
              : {
                  kind: "error",
                  error: { message: agentFailureReasons.connection, kind: "connection" },
                };
          }
          const output = next.value;
          if (output.kind !== "init") continue;
          init = { sessionId: output.sessionId, model: output.model };
          break;
        }
        if (deadline.signal.aborted) return { kind: "error", error: abortError(deadline) };
        if (useResume && saved) {
          const initialized = session.initialized ? await session.initialized() : ok(undefined);
          if (initialized.isErr()) return { kind: "retry_fresh" };
          if (requestedModel === null && init.model !== saved.model) return { kind: "retry_fresh" };
        }
        if (deadline.signal.aborted) return { kind: "error", error: abortError(deadline) };
        params.onSession?.({
          id: init.sessionId,
          model: init.model,
          agent: settings.agent,
          apiProvider: settings.apiProvider,
        });
        return { kind: "ready", handle: { session, iterator, close } };
      } catch {
        if (deadline.signal.aborted) return { kind: "error", error: abortError(deadline) };
        return useResume
          ? { kind: "retry_fresh" }
          : {
              kind: "error",
              error: { message: agentFailureReasons.connection, kind: "connection" },
            };
      }
    })();
    const outcome = await Promise.race([stop, work]);
    if (outcome.kind !== "ready") close();
    return outcome;
  }
  async function sendTurn(
    handle: Handle,
    prompt: string,
    settings: Settings,
    params: ImprovementSessionRun<unknown>,
    deadline: Deadline,
  ): Promise<TurnOutcome> {
    const stop = stopped(deadline).catch((error: CompleteError) => ({
      kind: "error" as const,
      error,
    }));
    const work = (async (): Promise<TurnOutcome> => {
      let currentText = "";
      let assistantError: string | null = null;
      let rate: RateLimit | null = null;
      try {
        if (deadline.signal.aborted) return { kind: "error", error: abortError(deadline) };
        handle.session.send({ text: prompt, images: [] });
        for (;;) {
          const next = await handle.iterator.next();
          if (next.done)
            return {
              kind: "error",
              error: { message: agentFailureReasons.execution, kind: "execution" },
            };
          const output = next.value;
          if (output.kind === "message_start" && output.parentToolUseId === null) {
            currentText = "";
            continue;
          }
          if (output.kind === "assistant_text" && output.parentToolUseId === null) {
            currentText += output.text;
            continue;
          }
          if (output.kind === "assistant_error") {
            assistantError = output.error;
            continue;
          }
          if (output.kind === "rate_limit") {
            rate = output;
            continue;
          }
          if (output.kind !== "turn_end") continue;
          const { state, stopped: reason } = classifyStop(output, rate, assistantError, null);
          const limited =
            state === "usage_limited" ||
            reason?.reason === "credits_required" ||
            (rate === null && assistantError === "rate_limit");
          if (limited)
            return {
              kind: "error",
              error: { message: agentFailureReasons.usage_limit, kind: "usage_limit" },
            };
          if (state === "failed")
            return {
              kind: "error",
              error: { message: agentFailureReasons.execution, kind: "execution" },
            };
          if (deadline.signal.aborted) return { kind: "error", error: abortError(deadline) };
          deps.recordUsage({
            agent: settings.agent,
            apiProvider: settings.apiProvider,
            model: output.model ?? null,
            purpose: params.purpose,
            usage: output.usage,
            createdAt: deps.clock.now(),
          });
          return { kind: "ok", text: currentText };
        }
      } catch {
        if (deadline.signal.aborted) return { kind: "error", error: abortError(deadline) };
        return {
          kind: "error",
          error: { message: agentFailureReasons.connection, kind: "connection" },
        };
      }
    })();
    const outcome = await Promise.race([stop, work]);
    if (outcome.kind === "error" && deadline.signal.aborted) {
      void handle.session.interrupt().catch(() => {});
      handle.close();
    }
    return outcome;
  }
  async function run<T>(params: ImprovementSessionRun<T>): Promise<Result<T, CompleteError>> {
    const checkGate = () => {
      if (deps.shutdown.aborted) return err({ message: stoppedMessage });
      if (params.round?.limit) return err(params.round.limit);
      if (params.requireEnabled && !deps.enabled()) return err({ message: stoppedMessage });
      return null;
    };
    const initialGate = checkGate();
    if (initialGate) return initialGate;
    const settings = deps.settings();
    const cloud = isCloudApiProvider(settings.apiProvider) ? settings.apiProvider : null;
    const requestedModel = cloud ? settings.selectedModel : null;
    if (cloud && !requestedModel)
      return err({
        message: `${apiProviderNames[cloud]} のモデルを選んでください。`,
        kind: "execution",
      });
    const saved = params.saved;
    let useResume =
      saved !== null &&
      saved.agent === settings.agent &&
      saved.apiProvider === settings.apiProvider &&
      (requestedModel === null || saved.model === requestedModel);
    let correction = "";
    let handle: Handle | null = null;
    const deadline = makeDeadline(params.purpose);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const blocked = checkGate();
        if (blocked) return blocked;
        if (attempt > 0 && deps.clock.now() >= deadline.expiresAt)
          return err({ message: deadline.message });
        if (handle === null) {
          let opened = await openSession(
            useResume,
            saved,
            settings,
            requestedModel,
            params as ImprovementSessionRun<unknown>,
            deadline,
          );
          if (opened.kind === "retry_fresh") {
            if (!useResume)
              return err({ message: agentFailureReasons.connection, kind: "connection" });
            useResume = false;
            const blockedFresh = checkGate();
            if (blockedFresh) return blockedFresh;
            opened = await openSession(
              false,
              saved,
              settings,
              requestedModel,
              params as ImprovementSessionRun<unknown>,
              deadline,
            );
          }
          if (opened.kind === "retry_fresh")
            return err({ message: agentFailureReasons.connection, kind: "connection" });
          if (opened.kind !== "ready") return err(opened.error);
          handle = opened.handle;
        }
        const prompt =
          attempt === 0
            ? useResume
              ? params.resumePrompt
              : params.freshPrompt
            : `前の回答の修正点\n${correction}`;
        const outcome = await sendTurn(
          handle,
          prompt,
          settings,
          params as ImprovementSessionRun<unknown>,
          deadline,
        );
        if (outcome.kind === "error") {
          if (outcome.error.kind === "usage_limit" && params.round)
            params.round.limit ??= outcome.error;
          return err(outcome.error);
        }
        const checked = await params.validate(outcome.text, attempt);
        if (checked.isOk()) return ok(checked.value);
        correction = checked.error;
      }
      return err({
        message: `改善案の出力を 2 回とも反映できませんでした。${correction.split("\n").at(-1) ?? ""}`,
      });
    } finally {
      deadline.cancel();
      handle?.close();
    }
  }
  return { run };
}

export type ImprovementSessionRunner = ReturnType<typeof createImprovementSession>;
