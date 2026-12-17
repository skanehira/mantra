import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { err, ok } from "neverthrow";
import { parseDocument, stringify } from "yaml";
import {
  invalidProvider,
  providerUnavailable,
  dshNoRetract,
  type ApiProvider,
  type ModelInfo,
} from "../../../../shared/agent";
import { AsyncQueue } from "../../../../shared/async-queue";
import type {
  AgentPort,
  AgentSession,
  AgentOutput,
  Command,
  OpenParams,
  CompleteParams,
} from "../domain/agent-port";
import { dshProtocol } from "./dsh-protocol";
import { configFrom, DshMapping, routes } from "./dsh-mapping";
import { DshRpc, DshResponseError, startDsh, type DshProcessOptions } from "./dsh-rpc";
import {
  remindersSessionKey,
  remindersTokenKey,
  timelineMcpTokenKey,
  type OpenedReminders,
  type TimelineMcp,
} from "./timeline-mcp";

type Options = DshProcessOptions & {
  home: string;
  timelineMcp?: TimelineMcp;
  reminderRelay?: string;
  models(): ReturnType<AgentPort["models"]>;
  cachedModels(): ModelInfo[] | undefined;
  previousDuration(id: string): number;
};
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const emptyUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
};
const mode = {
  default: "read-only",
  plan: "read-only",
  acceptEdits: "workspace-write",
  bypassPermissions: "danger-full-access",
};
const file = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile();
const dshHome = (options: Options) => options.env.DSH_HOME ?? join(options.home, ".dsh");

function skillFiles(directory: string) {
  if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(directory)
    .map((entry) => join(directory, entry, "SKILL.md"))
    .filter(file);
}

function claudeHome(options: Options) {
  return join(options.env.CLAUDE_CONFIG_DIR ?? options.home, ".claude");
}

/**
 * dsh のスキルの置き場所のうち、Claude Code のプラグインの今の版のディレクトリ (`<キャッシュ>/<マーケット>/<プラグイン>/<版>`) を返す。
 * Claude Code は版を入れ替えると前の版を消さず、`.orphaned_at` を置いて古い版にする。それがある版は除く。
 * dsh は置き場所の直下と `<名前>/SKILL.md` の 2 階層だけを読むので、この下の `skills` を
 * `customSkillDirs` に渡す。一覧の呼び出しも同じ `skills` を読み、実行と名前が食い違わないようにする。
 */
function claudeSkillRoots(options: Options) {
  const cache = join(claudeHome(options), "plugins", "cache");
  let markets: string[];
  try {
    markets = readdirSync(cache);
  } catch {
    return [];
  }
  const isDirectory = (path: string) =>
    statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  const roots = markets.flatMap((market) => {
    if (!isDirectory(join(cache, market))) return [];
    return readdirSync(join(cache, market)).flatMap((plugin) => {
      const path = join(cache, market, plugin);
      if (!isDirectory(path)) return [];
      return readdirSync(path)
        .filter((version) => !file(join(path, version, ".orphaned_at")))
        .map((version) => join(path, version))
        .filter(isDirectory);
    });
  });
  return roots.sort();
}

function remember(entries: Map<string, Command>, path: string) {
  const header = readFileSync(path, "utf8").match(
    /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/,
  )?.[1];
  if (!header) return;
  const doc = parseDocument(header);
  const name = doc.get("name");
  const description = doc.get("description");
  if (typeof name === "string" && name && !entries.has(name) && typeof description === "string")
    entries.set(name, { name, description });
}

function skills(options: Options, { cwd, harness }: Parameters<AgentPort["commands"]>[0]) {
  const roots: string[] = [];
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (statSync(join(dir, ".git"), { throwIfNoEntry: false })) {
      roots.push(join(dir, ".dsh"), join(dir, ".agents"));
      break;
    }
    if (dir === dirname(dir)) break;
  }
  if (harness) roots.push(harness.path);
  // dsh は置き場所の下の `skills` を読む。Claude Code のプラグインはその `skills` を
  // `customSkillDirs` に渡すので、一覧では置き場所そのものとして読む
  const claude = claudeSkillRoots(options).map((root) => join(root, "skills"));
  roots.push(dshHome(options), join(options.home, ".agents"));
  const entries = new Map<string, Command>();
  const scan = (root: string) => {
    for (const path of skillFiles(root)) remember(entries, path);
  };
  for (const root of roots) scan(join(root, "skills"));
  claude.forEach(scan);
  return [...entries.values()];
}

function withPermissions(value: string) {
  return {
    __jsExpr: `(() => {
      const mode = process.env.DSH_PERMISSION_MODE
      ctx.on("agent/created", ({ agent: { session } }) => {
        if (session.header.origin === "subagent") return
        const presets = ctx.get("permissionPresets")
        presets.set(session, mode)
        if (presets.current(session) !== mode ||
            ctx.get("sandboxPolicy").resolve({ session }).mode !== mode ||
            ctx.get("approval").overrideOf(session) !== (mode === "danger-full-access" ? "never" : "ask")) {
          throw new Error("DeepSeek Harness の許可の設定を適用できませんでした。")
        }
      })
      return ${JSON.stringify(value)}
    })()`,
  };
}

const remindersPlugin = "@deepseek-ai/dsh-cordis-client-runner";

function remindersRow() {
  return {
    id: "dsh-reminders",
    name: remindersPlugin,
    config: {
      __jsExpr: `(() => {
        const { execFileSync } = process.getBuiltinModule("node:child_process")
        const { createRequire } = process.getBuiltinModule("node:module")
        const { createUserMessage } = createRequire(ctx.profileContext.installAnchor)("@deepseek-ai/dsh-llm")
        const entry = process.env.SUKUNA_REMINDERS_ENTRY
        const main = new Set()
        const ask = (sessionId, args) => {
          try {
            return execFileSync(process.execPath, [entry, ...args], {
              env: { ...process.env, ${remindersSessionKey}: sessionId },
              timeout: 6000,
              encoding: "utf8",
              stdio: ["ignore", "pipe", "ignore"],
            }).trim()
          } catch {
            return ""
          }
        }
        ctx.on("agent/created", ({ agent: { session } }) => {
          if (session.header.origin !== "subagent") main.add(session.id)
        })
        ctx.on("session/event", (session, event) => {
          if (event.type !== "step/start" || !main.has(session.id)) return
          ask(session.id, ["request"])
        })
        ctx.on("tools/post-execute", async (exec, result, next) => {
          const downstream = await next()
          const session = exec.agent?.session
          if (!session || !main.has(session.id)) return downstream
          const succeeded = !result.isError && downstream.kind !== "block"
          const text = ask(session.id, ["tool", exec.name, exec.callId, succeeded ? "ok" : "error"])
          if (!text) return downstream
          const context = createUserMessage({
            content: [{ type: "text", text }],
            source: { kind: "dsh-reminders", form: "notice", summary: text },
          })
          return { ...downstream, additionalContexts: [...(downstream.additionalContexts ?? []), context] }
        })
        return {}
      })()`,
    },
  };
}

const inheritProviders = `- id: llm-pi-ai
  config: !!js >-
    ((require, profile) => {
      const {readProfilePatches, composeEntries} = require("@deepseek-ai/dsh-app-boot")
      const {interpolate} = require("@deepseek-ai/cordis-plugin-loader")
      const layers = readProfilePatches("dsh", {...profile, overlays: []})
      const row = composeEntries([layers]).find(row => row.id === "llm-pi-ai")
      const config = interpolate(ctx, row?.config ?? {})
      return {...config, providers: {"ollama-cloud": {apiKeyEnv: "OLLAMA_CLOUD_API_KEY"}, ...config.providers}}
    })(process.getBuiltinModule("node:module").createRequire(ctx.profileContext.installAnchor), ctx.profileContext)
`;

async function selectModel(options: Options, provider: ApiProvider | null, model: string | null) {
  if (!provider) throw new Error(invalidProvider);
  if (model !== null) {
    const cache = options.cachedModels();
    if (cache && !cache.some((choice) => choice.apiProvider === provider))
      throw new Error(providerUnavailable(provider));
    return { provider: routes[provider], model };
  }
  const list = await options.models();
  if (list.isErr()) throw new Error(list.error.message);
  const first = list.value.find((candidate) => candidate.apiProvider === provider);
  if (!first) throw new Error(providerUnavailable(provider));
  return { provider: routes[provider], model: first.id };
}

async function probe(options: Options) {
  const cwd = join(options.stateDir, "dsh/probe");
  mkdirSync(cwd, { recursive: true });
  const rpc = new DshRpc(
    options,
    { cwd, mode: "read-only", patch: inheritProviders },
    {
      notification: () => {},
      permission: async () => ({ outcome: { outcome: "cancelled" } }),
      closed: () => {},
    },
  );
  const clear = options.clock.setTimeout(
    () => rpc.close(new Error("8 秒たっても届きませんでした")),
    8000,
  );
  try {
    await rpc.initialize();
    const response = await rpc.request("session/new", { cwd, mcpServers: [] });
    return configFrom(dshProtocol.config.parse(response), true).choices.map(
      (choice) => choice.info,
    );
  } finally {
    clear();
    rpc.close();
  }
}

async function headless(options: Options, params: CompleteParams) {
  const { signal } = params;
  signal?.throwIfAborted();
  const cwd = join(options.stateDir, "dsh/once");
  mkdirSync(cwd, { recursive: true });
  let usage = { ...emptyUsage };
  let text: string | undefined;
  let child: ReturnType<typeof startDsh> | undefined;
  let abort = () => {};
  const deadline = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal?.reason ?? new Error("60 秒たっても届きませんでした"));
  });
  const clear = options.clock.setTimeout(abort, 60000);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const route = await Promise.race([selectModel(options, params.apiProvider, null), deadline]);
    signal?.throwIfAborted();
    const running = new Promise<void>((resolve, reject) => {
      child = startDsh(
        options,
        {
          cwd,
          mode: "read-only",
          prompt: params.system + "\n\n" + params.prompt,
          patch:
            inheritProviders +
            stringify([
              { id: "agent-default-model", config: { ...route, reasoningEffort: "low" } },
              {
                id: "headless-runner",
                config: {
                  task: { __jsExpr: "ctx.headlessStartup.task" },
                  json: true,
                  permissionMode: withPermissions("read-only"),
                },
              },
            ]),
        },
        {
          line: (line) => {
            const event = dshProtocol.headless.parse(JSON.parse(line));
            if (event.type === "final") text = event.text;
            if (event.type === "status" && event.phase === "step_end") {
              const tokens = dshProtocol.tokens.safeParse(event.usage);
              usage = { ...emptyUsage, ...tokens.data };
            }
          },
          closed: (error) => (error ? reject(error) : resolve()),
        },
      );
    });
    await Promise.race([running, deadline]);
    if (text === undefined) throw new Error("DeepSeek Harness の応答がありません。");
    return {
      text,
      model: route.model,
      usage,
      costUsd: null,
    };
  } finally {
    clear();
    signal?.removeEventListener("abort", abort);
    child?.close();
  }
}

export class DshAcp implements AgentPort {
  private options: Options;
  constructor(options: Options) {
    this.options = options;
  }
  async models() {
    try {
      return ok(await probe(this.options));
    } catch (error) {
      return err({ message: message(error) });
    }
  }
  async commands(params: Parameters<AgentPort["commands"]>[0]) {
    try {
      return ok(skills(this.options, params));
    } catch (error) {
      return err({ message: message(error) });
    }
  }
  async complete(params: CompleteParams) {
    try {
      return ok(await headless(this.options, params));
    } catch (error) {
      return err({ message: message(error) });
    }
  }
  async fork() {
    return err({ message: "DeepSeek Harness の会話は分岐できません。" });
  }
  supportsTimelineReminders() {
    return true;
  }
  open(params: OpenParams) {
    return new DshSession(this.options, params);
  }
}

class DshSession implements AgentSession {
  private options: Options;
  private params: OpenParams;
  private ready: Promise<void>;
  private rpc?: DshRpc;
  private relay?: ReturnType<TimelineMcp["open"]>;
  private reminders?: OpenedReminders;
  private sessionId = "";
  private mapping?: DshMapping;
  private config?: ReturnType<typeof configFrom>;
  private queue = new AsyncQueue<AgentOutput>();
  private failure?: Error;
  private closed = false;
  private started?: number;
  private elapsed: number;
  private denied = 0;
  private cancellations = new Set<() => void>();
  private cancelled = false;
  readonly output = this.outputs();
  constructor(options: Options, params: OpenParams) {
    this.params = params;
    this.options = options;
    this.elapsed = options.previousDuration(params.context.conversationId);
    this.ready = this.connect();
    void this.ready.catch((error: unknown) => this.fail(error));
  }
  private async *outputs() {
    yield* this.queue;
    if (this.failure) throw this.failure;
  }
  private safeMessage(error: unknown) {
    const tokens = [
      this.relay?.env[timelineMcpTokenKey],
      this.reminders?.relay.env[remindersTokenKey],
    ].filter((token): token is string => Boolean(token));
    let text = message(error);
    for (const token of tokens) text = text.replaceAll(token, "[REDACTED]");
    return text;
  }
  private async connect() {
    const { options, params } = this;
    if (params.resumeAt) throw new Error(dshNoRetract);
    const route = await selectModel(options, params.apiProvider, params.model);
    if (this.closed) return;
    const { cwd, harness } = params;
    const rows: unknown[] = [
      { id: "acp", config: { provider: withPermissions(route.provider), model: route.model } },
    ];
    const roots = claudeSkillRoots(options);
    if (harness || roots.length)
      rows.push({
        id: "skill-filesystem",
        config: {
          customSkillDirs: [
            ...(harness ? [join(harness.path, "skills")] : []),
            ...roots.map((root) => join(root, "skills")),
          ],
        },
      });
    rows.push({
      id: "system-prompt",
      config: {
        personaPrefix: "You are a coding agent powered by the {{model}} model.",
        personaSuffix: params.appendSystemPrompt.replace(/\{(?=\{)/g, "{ "),
      },
    });
    rows.push({ id: "tool-todo", disabled: true });
    if (options.timelineMcp?.openReminders && options.reminderRelay) {
      this.reminders = options.timelineMcp.openReminders(params, options.reminderRelay);
      rows.push({ insert: [remindersRow()] });
    }
    const preset =
      harness && basename(harness.path) === "dsh"
        ? join(harness.path, "presets.patch.yml")
        : undefined;
    const rpc = new DshRpc(
      { ...options, warn: (text) => options.warn(this.safeMessage(text), params.context) },
      {
        cwd,
        mode: mode[params.permissionMode],
        patch: inheritProviders + stringify(rows),
        presets: preset && file(preset) ? preset : undefined,
        ...(this.reminders ? { env: this.reminders.relay.env } : {}),
      },
      {
        notification: (value) => {
          const { sessionId, update } = dshProtocol.notification.parse(value);
          if (sessionId !== this.sessionId) return;
          const output = this.mapping?.update(update);
          if (!output) return;
          for (const item of Array.isArray(output) ? output : [output]) this.queue.push(item);
        },
        permission: (value) => this.permission(value),
        closed: (error) => this.fail(error),
      },
    );
    this.rpc = rpc;
    await rpc.initialize();
    if (this.closed) return;
    this.relay = options.timelineMcp?.open(params, "sukuna");
    const mcpServers = this.relay
      ? [
          {
            name: "sukuna",
            command: this.relay.command,
            args: this.relay.args,
            env: Object.entries(this.relay.env).map(([name, value]) => ({ name, value })),
          },
        ]
      : [];
    const response = dshProtocol.config.parse(
      await rpc.request(params.resume ? "session/resume" : "session/new", {
        cwd,
        mcpServers,
        ...(params.resume ? { sessionId: params.sessionId } : {}),
      }),
    );
    const id = params.resume ? params.sessionId : response.sessionId;
    if (!id) throw new Error("DeepSeek Harness の会話の識別子がありません。");
    this.sessionId = id;
    this.reminders?.bind(id);
    this.config = configFrom(response);
    await this.configure(params.apiProvider!, route.model);
  }
  private async configure(provider: ApiProvider, model: string | null) {
    const { config, rpc, params, sessionId } = this;
    const selected = config?.choices.find(
      ({ info }) => info.apiProvider === provider && (model === null || info.id === model),
    );
    if (!selected || !rpc) throw new Error(providerUnavailable(provider));
    const setOption = async (configId: "model" | "reasoning_effort", value: string) => {
      const response = await rpc.request("session/set_config_option", {
        sessionId,
        configId,
        value,
      });
      this.config = configFrom(dshProtocol.config.parse(response));
    };
    if (selected.value !== config?.current) await setOption("model", selected.value);
    if (this.config?.supportsMaxEffort && this.config.effort !== "max")
      await setOption("reasoning_effort", "max");
    this.mapping = new DshMapping(selected.info.id);
    const harness = params.harness;
    const plugins = harness && skillFiles(join(harness.path, "skills")).length ? [harness] : [];
    this.queue.push({
      kind: "init",
      sessionId,
      model: selected.info.id,
      modelDisplayName: selected.info.displayName,
      plugins,
      pluginErrors: [],
      fast: false,
      thinking: null,
    });
    this.queue.push({ kind: "effort", level: this.config?.effort ?? null });
  }
  async initialized() {
    try {
      await this.ready;
      return ok(undefined);
    } catch (error) {
      return err({ message: this.safeMessage(error) });
    }
  }
  async setApiProvider(provider: ApiProvider, model: string | null) {
    try {
      await this.ready;
      await this.configure(provider, model);
      return ok(undefined);
    } catch (error) {
      return err({ message: this.safeMessage(error) });
    }
  }
  private async permission(value: unknown) {
    const { sessionId, toolCall } = dshProtocol.permission.parse(value);
    const request = this.mapping?.permission(toolCall.toolCallId);
    if (!request || sessionId !== this.sessionId || this.cancelled)
      return { outcome: { outcome: "cancelled" } };
    const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });
    if (request.toolName.startsWith("mcp__sukuna__")) return selected("allow-once");
    let cancel = () => {};
    const cancelled = new Promise<null>((resolve) => {
      cancel = () => resolve(null);
      this.cancellations.add(cancel);
    });
    try {
      const choice = await Promise.race([this.params.onPermission(request), cancelled]);
      if (this.cancelled || !choice) return { outcome: { outcome: "cancelled" } };
      if (choice.behavior === "deny") this.denied++;
      return selected(choice.behavior === "allow" ? "allow-once" : "reject-once");
    } finally {
      this.cancellations.delete(cancel);
    }
  }
  private cancelPermissions() {
    this.cancelled = true;
    for (const cancel of this.cancellations) cancel();
    this.cancellations.clear();
  }
  send(msg: Parameters<AgentSession["send"]>[0]) {
    void this.prompt(msg).catch((error: unknown) => this.fail(error));
  }
  private async prompt({ text, images }: Parameters<AgentSession["send"]>[0]) {
    await this.ready;
    if (this.closed || !this.rpc || this.started !== undefined) return;
    this.cancelled = false;
    this.started = this.options.clock.now();
    this.denied = 0;
    this.queue.push({ kind: "message_start", parentToolUseId: null });
    const prompt = [
      { type: "text", text },
      ...images.map(({ mediaType, data }) => ({
        type: "image",
        data: data.toString("base64"),
        mimeType: mediaType,
      })),
    ];
    try {
      const result = await this.rpc.request("session/prompt", {
        sessionId: this.sessionId,
        prompt,
      });
      this.finish(dshProtocol.turn.parse(result).stopReason === "end_turn");
    } catch (error) {
      if (!(error instanceof DshResponseError)) throw error;
      this.queue.push({ kind: "assistant_error", error: this.safeMessage(error) });
      this.finish(false, "api_error");
    }
  }
  private finish(success: boolean, terminalReason: string | null = null) {
    if (this.started === undefined) return;
    const durationMs = this.options.clock.now() - this.started;
    this.elapsed += durationMs;
    this.started = undefined;
    this.mapping?.finish();
    this.queue.push({
      kind: "turn_end",
      subtype: success ? "success" : "error_during_execution",
      durationMs,
      apiDurationMs: this.elapsed,
      usage: emptyUsage,
      costUsd: null,
      contextWindows: this.mapping?.contextWindows() ?? {},
      fast: false,
      permissionDenials: this.denied,
      terminalReason,
    });
  }
  async interrupt() {
    this.cancelPermissions();
    await this.ready;
    if (this.started !== undefined) this.rpc?.cancel(this.sessionId);
  }
  async stopBackgroundTasks() {}
  async commands() {
    return skills(this.options, this.params);
  }
  async usageWindows() {
    return ok({ available: false, fiveHour: null, sevenDay: null });
  }
  private fail(error: unknown) {
    if (this.closed) return;
    if (this.started !== undefined) this.finish(false);
    else this.failure = new Error(this.safeMessage(error));
    this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.cancelPermissions();
    if (this.relay) this.options.timelineMcp?.close(this.relay);
    if (this.reminders) this.options.timelineMcp?.closeReminders?.(this.reminders);
    this.rpc?.close();
    this.queue.close();
  }
}
