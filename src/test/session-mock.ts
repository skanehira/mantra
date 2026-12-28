import { randomUUID } from "node:crypto";
import { err, ok, type Result } from "neverthrow";
import type { Agent, ApiProvider } from "../shared/agent";
import type {
  AgentOutput,
  AgentSession,
  CompleteError,
  Completion,
  OpenParams,
} from "../runner/modules/conversation/domain/agent-port";
import type { ScriptedAgent } from "../runner/modules/conversation/adapter/scripted-agent";
import { turnEnd } from "../runner/modules/conversation/adapter/scripted-agent";

export type SessionMockInput = {
  purpose: string;
  prompt: string;
  agent: Agent;
  apiProvider: ApiProvider | null;
  selectedModel: string | null;
  signal: AbortSignal;
  params: OpenParams;
  cwd: string;
  sessionId: string;
  resume: boolean;
};
export type SessionMockReply = Result<Completion, CompleteError>;
export type SessionMockResponder = (
  input: SessionMockInput,
) => Promise<SessionMockReply> | SessionMockReply;

export function inferSessionPurpose(prompt: string) {
  if (prompt.includes("改善案を作るために、対象の教訓を組分けする")) return "improvement_group";
  if (prompt.includes("改善案を作る基準を直す必要があるか判定する")) return "criteria_update";
  if (prompt.includes("開発者のコメントに返信し")) return "improvement_comment_reply";
  if (prompt.includes("反映に失敗した理由を調べ")) return "improvement_failure_reply";
  if (prompt.includes("最新の既定ブランチに載せ替えるため")) return "improvement_rebase";
  if (prompt.includes("最新の既定ブランチの内容に変更を当て直す"))
    return "improvement_reapply_edits";
  if (prompt.includes("次の形の JSON を 1 つだけ返す:")) return "improvement_edits";
  return "improvement";
}

class FakeOutput implements AsyncIterable<AgentOutput> {
  private values: AgentOutput[] = [];
  private waiting: {
    resolve: (value: IteratorResult<AgentOutput>) => void;
    reject: (error: unknown) => void;
  }[] = [];
  private ended = false;
  private failure: Error | undefined;
  push(value: AgentOutput): void {
    if (this.ended) return;
    const waiting = this.waiting.shift();
    if (waiting) waiting.resolve({ value, done: false });
    else this.values.push(value);
  }
  fail(error: Error): void {
    if (this.ended) return;
    this.failure = error;
    this.ended = true;
    for (const waiting of this.waiting.splice(0)) waiting.reject(error);
  }
  close(): void {
    this.ended = true;
    for (const waiting of this.waiting.splice(0)) waiting.resolve({ value: undefined, done: true });
  }
  [Symbol.asyncIterator](): AsyncIterator<AgentOutput> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.failure) return Promise.reject(this.failure);
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
      },
    };
  }
}

type ScriptShape = {
  session?: { model: string };
  sessions?: Partial<Record<Agent, { model: string }>>;
  session_resume?: "fail" | { model: string };
};

function createFakeSession(
  agent: ScriptedAgent,
  params: OpenParams,
  responder: () => SessionMockResponder,
  calls: SessionMockInput[],
): AgentSession {
  const script = (agent as unknown as { script?: ScriptShape }).script;
  const base = script?.sessions?.[params.agent] ?? script?.session ?? { model: "fake" };
  const cloud = params.apiProvider === "ollama-cloud" || params.apiProvider === "fireworks";
  const resumeModel =
    params.resume && typeof script?.session_resume === "object"
      ? script.session_resume.model
      : undefined;
  const actualModel = resumeModel ?? (cloud ? (params.model ?? base.model) : base.model);
  const resumeFailed = params.resume && script?.session_resume === "fail";
  const output = new FakeOutput();
  const controller = new AbortController();
  let closed = false;
  let purpose: string | null = null;
  let chain = Promise.resolve();
  output.push({
    kind: "init",
    sessionId: params.sessionId,
    model: actualModel,
    modelDisplayName: actualModel,
    thinking: null,
    fast: false,
    plugins: [],
    pluginErrors: [],
  });
  const run = async (text: string) => {
    const current = purpose ?? inferSessionPurpose(text);
    purpose = current;
    const input: SessionMockInput = {
      purpose: current,
      prompt: text,
      agent: params.agent,
      apiProvider: params.apiProvider,
      selectedModel: params.model,
      signal: controller.signal,
      params,
      cwd: params.cwd,
      sessionId: params.sessionId,
      resume: params.resume,
    };
    calls.push(input);
    const reply = await responder()(input);
    if (closed) return;
    if (reply.isErr()) {
      if (reply.error.kind === "connection") {
        output.fail(new Error(reply.error.message));
        return;
      }
      if (reply.error.kind === "usage_limit") {
        output.push({
          kind: "rate_limit",
          status: "rejected",
          resetsAt: null,
          overageStatus: null,
          errorCode: null,
          rateLimitType: null,
          utilization: null,
          raw: {},
        });
        output.push({ ...turnEnd("success", actualModel), model: actualModel });
        return;
      }
      output.push({ kind: "assistant_error", error: reply.error.message });
      output.push({
        ...turnEnd("error_during_execution", actualModel),
        model: actualModel,
        terminalReason: "api_error",
      });
      return;
    }
    const completion = reply.value;
    output.push({ kind: "message_start", parentToolUseId: null });
    output.push({ kind: "text_delta", text: completion.text, parentToolUseId: null });
    output.push({
      kind: "assistant_text",
      uuid: randomUUID(),
      text: completion.text,
      parentToolUseId: null,
    });
    output.push({
      ...turnEnd("success", actualModel),
      usage: completion.usage,
      model: completion.model ?? actualModel,
    });
  };
  return {
    output,
    send: ({ text }) => {
      agent.sent.push({ sessionId: params.sessionId, text });
      chain = chain.then(() => run(text)).catch(() => {});
    },
    initialized: async () =>
      resumeFailed ? err({ message: "セッションを再開できませんでした。" }) : ok(undefined),
    interrupt: async () => {
      controller.abort();
    },
    stopBackgroundTasks: async () => {},
    commands: async () => [],
    usageWindows: async () => ok({ available: false, fiveHour: null, sevenDay: null }),
    close: () => {
      closed = true;
      controller.abort();
      output.close();
    },
  };
}

export function installSessionMock(agent: ScriptedAgent, initial: SessionMockResponder) {
  let responder = initial;
  const calls: SessionMockInput[] = [];
  const originalOpen = agent.open.bind(agent);
  agent.open = (params) => {
    if (!params.readOnlyTools) return originalOpen(params);
    agent.opened.push(params);
    return createFakeSession(agent, params, () => responder, calls);
  };
  return {
    calls,
    restore() {
      agent.open = originalOpen;
    },
    set(next: SessionMockResponder) {
      responder = next;
    },
    wrap(
      next: (
        input: SessionMockInput,
        previous: SessionMockResponder,
      ) => Promise<SessionMockReply> | SessionMockReply,
    ) {
      const previous = responder;
      responder = async (input) => next(input, previous);
    },
    get(): SessionMockResponder {
      return responder;
    },
  };
}

export type SessionMock = ReturnType<typeof installSessionMock>;

export function holdSession(sessions: SessionMock, purpose: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  sessions.wrap(async (input, previous) => {
    if (input.purpose === purpose) await released;
    return previous(input);
  });
  return { release };
}
