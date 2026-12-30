import {
  claudeModelList,
  isCloudApiProvider,
  type Agent,
  type AgentModels,
  type ApiProvider,
  type ModelInfo,
} from "../../../../shared/agent";
import { randomUUID } from "node:crypto";
import { Fireworks } from "./fireworks";
import { setTimeout as wait } from "node:timers/promises";
import { err, ok, type Result } from "neverthrow";
import {
  agentScriptSchema,
  type AgentScript,
  type subagentEndSchema,
} from "../../../../shared/agent-script";
import type { z } from "zod";

type AgentScriptSteps = ReturnType<typeof agentScriptSchema.parse>["rules"][number]["steps"];
type SubagentSpec = Extract<AgentScriptSteps[number], { subagent: unknown }>["subagent"];
export type SubagentEnd = z.input<typeof subagentEndSchema>;
import { AsyncQueue } from "../../../../shared/async-queue";
import { runCommand, type CommandResult } from "../../../../shared/command";
import type {
  AgentError,
  AgentPort,
  AgentSession,
  Command,
  AgentOutput,
  OpenParams,
  CompleteParams,
  UsageWindowsAnswer,
  SubagentHistory,
} from "../../../../shared/agent-port";

export type ShellCommand = (
  command: string,
  opts: { cwd: string; signal: AbortSignal },
) => Promise<CommandResult>;
const runShell: ShellCommand = (command, opts) => runCommand("/bin/sh", ["-c", command], opts);

function scriptTokens(
  usage?: {
    input: number;
    output: number;
    cacheCreation: number;
    cacheRead: number;
  } | null,
) {
  return {
    inputTokens: usage?.input ?? 0,
    outputTokens: usage?.output ?? 0,
    cacheCreationInputTokens: usage?.cacheCreation ?? 0,
    cacheReadInputTokens: usage?.cacheRead ?? 0,
  };
}

export function turnEnd(
  subtype: string,
  model: string | null = "fake",
): Extract<AgentOutput, { kind: "turn_end" }> {
  return {
    kind: "turn_end",
    subtype,
    usage: scriptTokens(),
    model,
    durationMs: 0,
    apiDurationMs: 0,
    contextWindows: {},
    fast: false,
    permissionDenials: 0,
    terminalReason: null,
  };
}
const fakeSession = { model: "fake", modelDisplayName: null, thinking: null, fast: false };
export const noUsageWindows = (): Promise<Result<UsageWindowsAnswer, AgentError>> =>
  Promise.resolve(ok({ available: false, fiveHour: null, sevenDay: null }));
export function initOutput(sessionId: string): Extract<AgentOutput, { kind: "init" }> {
  return { kind: "init", sessionId, ...fakeSession, plugins: [], pluginErrors: [] };
}
export class ScriptedAgent implements AgentPort {
  readonly opened: OpenParams[] = [];
  private historyIndex = 0;
  readonly receivedAnswers: { requestId: string; answers: Record<string, string> }[] = [];
  readonly refusedQuestions: { requestId: string; message: string }[] = [];
  readonly permissionDecisions: {
    requestId: string;
    decision: import("../../../../shared/agent-port").PermissionDecision;
  }[] = [];
  readonly sent: { sessionId: string; text: string; additionalContext?: string }[] = [];
  readonly stoppedTasks: string[] = [];
  private finishers = new Set<
    (taskId: string, status?: "completed" | "failed" | "stopped") => boolean
  >();
  private progressors = new Set<(taskId: string) => boolean>();
  private subagentFinishers = new Set<
    (task: string, end: z.output<typeof subagentEndSchema>) => boolean
  >();
  private subagents = new Map<string, { launchId: string; runs: number }>();
  private script: ReturnType<typeof agentScriptSchema.parse>;
  private uuid: () => string;
  private shell: ShellCommand;
  private heldCompletions: { match: string; release: () => void }[] = [];
  private heldSessions: { match: string; release: () => void }[] = [];
  constructor(
    script: AgentScript,
    uuid: () => string = randomUUID,
    shell: ShellCommand = runShell,
  ) {
    this.uuid = uuid;
    this.shell = shell;
    this.script = agentScriptSchema.parse(script);
  }
  fork(_sessionId: string, _opts: { dir: string }) {
    return Promise.resolve(ok({ sessionId: this.uuid() }));
  }
  progressBackground(taskId: string): void {
    for (const progress of this.progressors) if (progress(taskId)) return;
    throw new Error(`バックグラウンドのタスク ${taskId} がありません。`);
  }
  finishBackground(taskId: string, status: "completed" | "failed" | "stopped" = "completed"): void {
    for (const finish of this.finishers) if (finish(taskId, status)) return;
    throw new Error(`バックグラウンドのタスク ${taskId} がありません。`);
  }
  finishSubagent(task: string, end: SubagentEnd): void {
    const parsed = { summary: "", notify: true, ...end };
    for (const finish of this.subagentFinishers) if (finish(task, parsed)) return;
    throw new Error(`動作中のサブエージェント ${task} がありません。`);
  }
  async complete(params: CompleteParams) {
    const completion = this.script.completions.find(
      (c) => c.purpose === params.purpose && new RegExp(c.match).test(params.prompt),
    );
    if (completion?.hold)
      await new Promise<void>((resolve) => {
        this.heldCompletions.push({ match: completion.match, release: resolve });
      });
    return ok({
      text: completion?.text ?? "",
      usage: scriptTokens(completion?.usage),
      model: completion?.model ?? null,
      finishReason: completion?.finishReason ?? ("stop" as const),
    });
  }
  releaseCompletion(match?: string): void {
    if (match === undefined) {
      for (const entry of this.heldCompletions.splice(0)) entry.release();
      for (const entry of this.heldSessions.splice(0)) entry.release();
      return;
    }
    const completionIndex = this.heldCompletions.findIndex((entry) => entry.match === match);
    if (completionIndex >= 0) {
      const [entry] = this.heldCompletions.splice(completionIndex, 1);
      entry!.release();
      return;
    }
    let matcher: RegExp | null = null;
    try {
      matcher = new RegExp(match);
    } catch {
      matcher = null;
    }
    const sessionIndex = this.heldSessions.findIndex(
      (entry) => entry.match === match || (matcher !== null && matcher.test(entry.match)),
    );
    if (sessionIndex < 0) return;
    const [entry] = this.heldSessions.splice(sessionIndex, 1);
    entry!.release();
  }
  private usageWindows(): Result<UsageWindowsAnswer, AgentError> {
    const answer = this.script.usage_windows;
    if (answer === "fail") return err({ message: "利用量の問い合わせに失敗しました。" });
    return ok(answer ?? { available: false, fiveHour: null, sevenDay: null });
  }
  readonly subagentHistory: SubagentHistory = {
    read: () => {
      const response = this.script.subagent_history[this.historyIndex++];
      if (response === "fail") return Promise.resolve(err({ message: "履歴を読めませんでした。" }));
      if (response === undefined) return Promise.resolve(ok([]));
      return Promise.resolve(
        ok(
          response.map((entry) => ({
            messageId: entry.messageId,
            model: entry.model,
            usage: entry.usage ? scriptTokens(entry.usage) : null,
          })),
        ),
      );
    },
  };
  async models(agent: Agent, apiProvider?: ApiProvider): Promise<Result<AgentModels, AgentError>> {
    const apiProviders: AgentModels["apiProviders"] = [
      { id: "default", available: true },
      { id: "ollama-cloud", available: this.script.ollama_available },
      { id: "fireworks", available: this.script.fireworks_available },
    ];
    if (this.script.models_failed && (apiProvider === "ollama-cloud" || agent === "codex"))
      return err({ message: "モデルの一覧を取得できませんでした。" });
    if (agent === "claude") {
      if (apiProvider === "fireworks")
        return ok({
          models: new Fireworks({
            apiKey: () => (this.script.fireworks_available ? "fake" : null),
          }).models(),
          apiProviders,
        });
      if (apiProvider === "ollama-cloud") {
        if (!this.script.ollama_available) return ok({ models: [], apiProviders });
        const models: ModelInfo[] = this.script.models.filter(
          (model) => model.apiProvider === "ollama-cloud",
        );
        return ok({ models, apiProviders });
      }
      return ok({ models: [...claudeModelList], apiProviders });
    }
    return ok({
      models: this.script.models.filter((model) => model.apiProvider === null),
      apiProviders: [],
    });
  }
  commands(
    _params: Pick<OpenParams, "cwd" | "harness" | "agent" | "apiProvider" | "model">,
  ): Promise<Result<Command[], AgentError>> {
    return Promise.resolve(ok(this.script.commands));
  }
  open(params: OpenParams): AgentSession {
    this.opened.push(params);
    const output = new AsyncQueue<AgentOutput>();
    const codex = params.agent === "codex";
    const readOnly = params.readOnlyTools !== undefined;
    const session = this.script.sessions?.[params.agent] ?? this.script.session ?? fakeSession;
    const cloud = isCloudApiProvider(params.apiProvider);
    const resumeModel =
      params.resume && typeof this.script.session_resume === "object"
        ? this.script.session_resume.model
        : undefined;
    const actualModel = resumeModel ?? (cloud ? (params.model ?? session.model) : session.model);
    const resumeFailed = params.resume && this.script.session_resume === "fail";
    const actualDisplayName = cloud ? actualModel : session.modelDisplayName;
    const pushInit = () =>
      output.push({
        kind: "init",
        sessionId: params.sessionId,
        ...session,
        model: actualModel,
        modelDisplayName: actualDisplayName,
        plugins: [],
        pluginErrors: [],
      });
    pushInit();
    let turnsStarted = 0;
    const rebuildRefused =
      params.resumeAt !== undefined && this.script.resume_drops_turn === "refuse";
    if (params.resumeAt && !rebuildRefused) output.push(turnEnd("success", actualModel));
    let cancelled = false;
    let release: (() => void) | null = null;
    let running = Promise.resolve();
    let playing = false;
    let turnOpen = false;
    let playingSteps: AgentScriptSteps = [];
    const afterTurn: AgentScriptSteps[] = [];
    let turnAbort = new AbortController();
    type Steps = AgentScriptSteps;
    type Task = {
      ambient: boolean;
      after: Steps | undefined;
      taskType: string;
      parentTaskId: string | null;
      description: string;
      output: string;
    };
    const tasks = new Map<string, Task>();
    const taskOutputs = new Map<string, string>();
    const edge = (
      taskId: string,
      running: boolean,
    ): Extract<AgentOutput, { kind: "background_task" }> => ({
      kind: "background_task",
      taskId,
      running,
      toolUseId: null,
      parentTaskId: null,
    });
    const emitTasks = () =>
      output.push({
        kind: "background_tasks",
        tasks: [...tasks].map(([taskId, task]) => ({
          taskId,
          taskType: task.taskType,
          subagentType: null,
          parentTaskId: task.parentTaskId,
          description: task.description,
          ambient: task.ambient,
        })),
      });
    const addTask = (taskId: string, task: Task, toolUseId: string | null) => {
      tasks.set(taskId, task);
      taskOutputs.set(taskId, task.output);
      output.push({ ...edge(taskId, true), toolUseId, parentTaskId: task.parentTaskId });
      emitTasks();
    };
    const stopTasks = () => {
      if (!tasks.size) return;
      for (const taskId of tasks.keys()) {
        output.push(edge(taskId, false));
        this.stoppedTasks.push(taskId);
      }
      tasks.clear();
      emitTasks();
    };
    const emitText = (text: string) => {
      output.push({ kind: "message_start", parentToolUseId: null });
      output.push({ kind: "text_delta", text, parentToolUseId: null });
      output.push({ kind: "assistant_text", uuid: this.uuid(), text, parentToolUseId: null });
    };
    const pendingSubagents = new Map<string, (end: z.output<typeof subagentEndSchema>) => void>();
    const subagentFinisher = (task: string, end: z.output<typeof subagentEndSchema>) => {
      const finish = pendingSubagents.get(task);
      if (!finish) return false;
      pendingSubagents.delete(task);
      finish(end);
      return true;
    };
    this.subagentFinishers.add(subagentFinisher);
    const launchResult = (id: string, isError: boolean, content: string, parent: string | null) =>
      output.push({
        kind: "tool_result",
        uuid: this.uuid(),
        toolUseId: id,
        isError,
        content,
        images: [],
        omittedImages: 0,
        diff: null,
        parentToolUseId: parent,
      });
    const playSubagent = async (
      spec: SubagentSpec,
      parent: string | null,
      parentTask: string | null,
    ): Promise<void> => {
      const id = this.uuid();
      const known = this.subagents.get(spec.task);
      const launchId = spec.via === "SendMessage" && known ? known.launchId : id;
      const run = (known?.runs ?? 0) + 1;
      this.subagents.set(spec.task, { launchId, runs: run });
      output.push({
        kind: "tool_use",
        uuid: this.uuid(),
        toolUseId: id,
        name: spec.via,
        input:
          spec.via === "Agent"
            ? { description: spec.description, prompt: spec.prompt ?? "" }
            : { to: spec.task, message: spec.prompt ?? "" },
        parentToolUseId: parent,
      });
      if (spec.background)
        addTask(
          spec.task,
          {
            ambient: false,
            after: undefined,
            taskType: "local_agent",
            parentTaskId: parentTask,
            description: "",
            output: "",
          },
          id,
        );
      const runId = `${spec.task}-${run}`;
      output.push({
        kind: "subagent_started",
        uuid: this.uuid(),
        taskId: spec.task,
        runId,
        toolUseId: id,
        background: spec.background,
        description: spec.description,
        subagentType: null,
        prompt: spec.prompt,
      });
      for (const step of spec.steps) {
        if (cancelled) break;
        if ("subagent" in step) await playSubagent(step.subagent, launchId, spec.task);
        else if ("background" in step)
          addTask(
            step.background,
            {
              ambient: step.ambient,
              after: undefined,
              taskType: step.type,
              parentTaskId: spec.task,
              description: step.description,
              output: step.output,
            },
            step.tool_use_id ?? null,
          );
        else if ("text" in step)
          output.push({
            kind: "assistant_text",
            uuid: this.uuid(),
            text: step.text,
            parentToolUseId: launchId,
          });
        else {
          const toolId =
            "tool_use_id" in step && typeof step.tool_use_id === "string"
              ? step.tool_use_id
              : this.uuid();
          output.push({
            kind: "tool_use",
            uuid: this.uuid(),
            toolUseId: toolId,
            name: step.tool,
            input: step.input,
            parentToolUseId: launchId,
          });
          let content = step.result;
          let isError = false;
          if (step.tool.startsWith("mcp__mantra__")) {
            const tool = params.appTools.find(
              (t) => t.name === step.tool.slice("mcp__mantra__".length),
            );
            if (!tool) {
              content = "ツールが登録されていません。";
              isError = true;
            } else {
              const result = await tool.handler(step.input, {
                ...params.context,
                subagent: true,
              });
              content = result.text;
              isError = result.isError;
            }
          }
          output.push({
            kind: "tool_result",
            uuid: this.uuid(),
            toolUseId: toolId,
            isError,
            content,
            images: [],
            omittedImages: 0,
            diff: step.diff ?? null,
            parentToolUseId: launchId,
          });
        }
      }
      for (const messageId of spec.messages ?? [])
        output.push({
          kind: "subagent_message",
          parentToolUseId: launchId,
          messageId,
        });
      const finish = (end: z.output<typeof subagentEndSchema>) => {
        if (end.notify)
          output.push({
            kind: "subagent_ended",
            uuid: this.uuid(),
            taskId: spec.task,
            runId,
            status: end.status,
            summary: end.summary,
            usage: null,
            ...(end.tokens && {
              tokens: {
                agent: end.tokens.agent,
                apiProvider: null,
                model: end.tokens.model ?? null,
                inputTokens: end.tokens.inputTokens,
                outputTokens: end.tokens.outputTokens,
                cacheCreationInputTokens: end.tokens.cacheCreationInputTokens,
                cacheReadInputTokens: end.tokens.cacheReadInputTokens,
              },
            }),
          });
        launchResult(id, end.status !== "completed", end.summary, parent);
        if (spec.background && tasks.delete(spec.task)) {
          output.push(edge(spec.task, false));
          emitTasks();
        }
      };
      if (spec.end) finish(spec.end);
      else if (spec.background) pendingSubagents.set(spec.task, finish);
      else if (!cancelled) {
        const signal = turnAbort.signal;
        await new Promise<void>((resolve) => {
          const stop = () => {
            pendingSubagents.delete(spec.task);
            launchResult(id, true, "サブエージェントを止めました", parent);
            resolve();
          };
          signal.addEventListener("abort", stop, { once: true });
          pendingSubagents.set(spec.task, (end) => {
            signal.removeEventListener("abort", stop);
            finish(end);
            resolve();
          });
        });
      }
    };
    const play = async (steps: Steps, after: Steps | undefined, ruleMatch?: string) => {
      let ended = false;
      for (const step of steps) {
        if (cancelled) break;
        if ("text" in step) {
          output.push({ kind: "message_start", parentToolUseId: null });
          output.push({ kind: "text_delta", text: step.text, parentToolUseId: null });
          output.push({
            kind: "message_usage",
            outputTokens: step.usage ?? Math.ceil(Array.from(step.text).length / 4),
            parentToolUseId: null,
          });
          output.push({
            kind: "assistant_text",
            uuid: this.uuid(),
            text: step.text,
            parentToolUseId: null,
          });
        }
        if ("stream" in step) {
          const { prefix, count, interval_ms: interval } = step.stream;
          for (let index = 1; index <= count; index++) {
            await wait(interval, undefined, { signal: turnAbort.signal });
            emitText(prefix + index);
          }
        }
        if ("tool" in step || "shell" in step) {
          const id =
            "tool_use_id" in step && typeof step.tool_use_id === "string"
              ? step.tool_use_id
              : this.uuid();
          const name = "shell" in step ? "Bash" : step.tool;
          const input = "shell" in step ? { command: step.shell } : step.input;
          output.push({
            kind: "tool_use",
            uuid: this.uuid(),
            toolUseId: id,
            name,
            input,
            parentToolUseId: null,
          });
          let content = "";
          let isError = false;
          if ("shell" in step) {
            const result = await this.shell(step.shell, {
              cwd: params.cwd,
              signal: turnAbort.signal,
            });
            content = result.stdout + result.stderr;
            isError = result.exitCode !== 0;
          } else if (name.startsWith("mcp__mantra__")) {
            const tool = params.appTools.find((t) => t.name === name.slice("mcp__mantra__".length));
            if (!tool) {
              content = "ツールが登録されていません。";
              isError = true;
            } else {
              const result = await tool.handler(input, params.context);
              content = result.text;
              isError = result.isError;
            }
          } else content = step.result;
          output.push({
            kind: "tool_result",
            uuid: this.uuid(),
            toolUseId: id,
            isError,
            content,
            images:
              "images" in step
                ? step.images.map((image) => ({
                    mediaType: image.media_type,
                    data: Buffer.from(image.data, "base64"),
                  }))
                : [],
            omittedImages: 0,
            diff: "diff" in step ? (step.diff ?? null) : null,
            parentToolUseId: null,
          });
          if ("shell" in step && step.required && isError) {
            endTurnWithError();
            return;
          }
        }
        if ("ask" in step) {
          const requestId = this.uuid();
          try {
            this.receivedAnswers.push({
              requestId,
              answers: await params.onQuestion({ requestId, questions: step.ask }),
            });
          } catch (error) {
            this.refusedQuestions.push({
              requestId,
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if ("permission" in step) {
          const requestId = this.uuid();
          this.permissionDecisions.push({
            requestId,
            decision: await params.onPermission({
              requestId,
              toolName: step.permission.tool_name,
              input: step.permission.input,
            }),
          });
        }
        if ("hold" in step && !cancelled) {
          if (readOnly) {
            const entry = { match: ruleMatch ?? "", release: () => {} };
            await new Promise<void>((resolve) => {
              const done = () => {
                turnAbort.signal.removeEventListener("abort", onAbort);
                const index = this.heldSessions.indexOf(entry);
                if (index >= 0) this.heldSessions.splice(index, 1);
                resolve();
              };
              const onAbort = () => done();
              entry.release = done;
              this.heldSessions.push(entry);
              turnAbort.signal.addEventListener("abort", onAbort, { once: true });
            });
            if (cancelled) break;
          } else
            await new Promise<void>((resolve) => {
              release = resolve;
            });
        }
        if ("rate_limit" in step)
          output.push({
            kind: "rate_limit",
            ...step.rate_limit,
            resetsAt: step.rate_limit.resetsAt ?? null,
            overageStatus: step.rate_limit.overageStatus ?? null,
            errorCode: step.rate_limit.errorCode ?? null,
            rateLimitType: step.rate_limit.rateLimitType ?? null,
            utilization: step.rate_limit.utilization ?? null,
            raw: { rate_limit_info: step.rate_limit },
          });
        if ("subagent" in step) await playSubagent(step.subagent, null, null);
        if ("background" in step)
          addTask(
            step.background,
            {
              ambient: step.ambient,
              after,
              taskType: step.type,
              parentTaskId: null,
              description: step.description,
              output: step.output,
            },
            step.tool_use_id ?? null,
          );
        if ("end" in step) {
          const values = step.values;
          if (values) {
            output.push({
              kind: "context_usage",
              model: actualModel,
              tokens: values.contextTokens,
            });
            output.push({ kind: "effort", level: values.effort });
          }
          output.push({
            ...turnEnd(step.end, actualModel),
            ...(step.usage ? { usage: scriptTokens(step.usage) } : {}),
            ...(values
              ? {
                  apiDurationMs: values.apiDurationMs,
                  contextWindows: { [actualModel]: values.contextWindow },
                }
              : {}),
            terminalReason: step.terminal_reason ?? null,
          });
          turnOpen = false;
          ended = true;
          break;
        }
      }
      if (cancelled && !ended) endTurnWithError();
    };
    const endTurnWithError = () => {
      output.push(turnEnd("error_during_execution", actualModel));
      turnOpen = false;
    };
    const startTurn = (
      steps: Steps,
      after: Steps | undefined,
      prompt?: string,
      ruleMatch?: string,
    ) => {
      if (turnsStarted++ > 0) pushInit();
      if (prompt !== undefined)
        output.push({
          kind: "prompt_started",
          uuid: prompt,
          ...(codex ? { turnId: this.uuid() } : {}),
        });
      cancelled = false;
      turnOpen = true;
      turnAbort = new AbortController();
      playing = true;
      playingSteps = [...steps];
      running = play(playingSteps, after, ruleMatch)
        .catch(endTurnWithError)
        .finally(() => {
          playing = false;
          if (cancelled) afterTurn.length = 0;
          const next = afterTurn.shift();
          if (next) startTurn(next, undefined);
        });
    };
    const finishBackgroundTask = (
      taskId: string,
      status: "completed" | "failed" | "stopped" = "completed",
    ) => {
      const task = tasks.get(taskId);
      if (!task) return false;
      tasks.delete(taskId);
      output.push(edge(taskId, false));
      emitTasks();
      if (task.taskType === "local_bash")
        output.push({
          kind: "subagent_ended",
          uuid: this.uuid(),
          taskId,
          runId: null,
          status,
          summary: "",
          usage: null,
        });
      if (task.after && playing) afterTurn.push(task.after);
      else if (task.after) startTurn(task.after, undefined);
      return true;
    };
    const finisher = (taskId: string, status?: "completed" | "failed" | "stopped") =>
      finishBackgroundTask(taskId, status);
    this.finishers.add(finisher);
    const progressor = (taskId: string) => {
      if (!tasks.has(taskId)) return false;
      output.push({ kind: "task_activity", taskId, parentToolUseId: null });
      return true;
    };
    this.progressors.add(progressor);
    return {
      output,
      send: ({ text, uuid, additionalContext }) => {
        this.sent.push({
          sessionId: params.sessionId,
          text,
          ...(additionalContext && { additionalContext }),
        });
        const rule = this.script.rules.find(
          (r) =>
            (r.agent === undefined || r.agent === params.agent) && new RegExp(r.match).test(text),
        );
        if (playing) {
          const inserted = (rule?.steps ?? this.script.fallback ?? []).filter(
            (step) => !("end" in step),
          );
          const end = playingSteps.findIndex((step) => "end" in step);
          playingSteps.splice(end < 0 ? playingSteps.length : end, 0, ...inserted);
          return;
        }
        startTurn(
          rule?.steps ?? this.script.fallback ?? [{ end: "success" }],
          rule?.after_background,
          uuid,
          rule?.match,
        );
      },
      backgroundTerminals: () => Promise.resolve(ok(false)),
      initialized: () =>
        Promise.resolve(
          resumeFailed
            ? err({ message: "セッションを再開できませんでした。" })
            : rebuildRefused
              ? err({
                  message: `Resume rejected by --resume-drops-turn: ${params.resumeAt!.dropsTurn}`,
                })
              : ok(undefined),
        ),
      interrupt: async () => {
        cancelled = true;
        turnAbort.abort();
        release?.();
        await running;
        if (turnOpen) endTurnWithError();
        stopTasks();
      },
      stopBackgroundTasks: () => {
        stopTasks();
        return Promise.resolve();
      },
      stopBackgroundTask: (taskId: string) => {
        const task = tasks.get(taskId);
        if (!task) return Promise.resolve(err({ message: "止めるコマンドがありません。" }));
        tasks.delete(taskId);
        output.push(edge(taskId, false));
        emitTasks();
        if (task.taskType === "local_bash")
          output.push({
            kind: "subagent_ended",
            uuid: this.uuid(),
            taskId,
            runId: null,
            status: "stopped",
            summary: "",
            usage: null,
          });
        this.stoppedTasks.push(taskId);
        return Promise.resolve(ok(undefined));
      },
      taskOutput: (taskId: string) => {
        const text = taskOutputs.get(taskId);
        if (text === undefined)
          return Promise.resolve(err({ message: "コマンドの出力がありません。" }));
        return Promise.resolve(
          ok({ output: text, totalBytes: Buffer.byteLength(text), truncated: false }),
        );
      },
      commands: () => Promise.resolve(this.script.commands),
      usageWindows: () => Promise.resolve(this.usageWindows()),
      close: () => {
        this.finishers.delete(finisher);
        this.progressors.delete(progressor);
        this.subagentFinishers.delete(subagentFinisher);
        cancelled = true;
        turnAbort.abort();
        release?.();
        output.close();
      },
    };
  }
}
