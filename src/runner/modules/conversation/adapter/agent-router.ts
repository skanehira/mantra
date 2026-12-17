import { err, ok } from "neverthrow";
import type { ModelInfo, Agent } from "../../../../shared/agent";
import type { AgentPort, CompleteParams, OpenParams } from "../domain/agent-port";
import type { Clock } from "../domain/clock";
import { systemClock } from "./system-clock";

const modelCacheMs = 10 * 60_000;
const modelTimeoutMs = 8_000;

const unavailable = async () => err({ message: "DeepSeek Harness の実行はまだ使えません。" });
export const unavailableDsh: AgentPort = {
  open: () => ({
    output: {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          throw new Error("DeepSeek Harness の実行はまだ使えません。");
        },
      }),
    },
    send: () => {},
    close: () => {},
    interrupt: async () => {},
    stopBackgroundTasks: async () => {},
    commands: async () => [],
    usageWindows: unavailable,
  }),
  models: unavailable,
  complete: unavailable,
  commands: unavailable,
  fork: unavailable,
};

type ModelCache = {
  path: string | null;
  models?: ModelInfo[];
  expiresAt: number;
  pending?: ReturnType<AgentPort["models"]>;
};

export class AgentRouter implements AgentPort {
  private readonly cache = new Map<Agent, ModelCache>();
  private readonly dsh: AgentPort;
  private readonly dshPath: () => string | null;
  private readonly claude: AgentPort;
  private readonly codex: AgentPort;
  private readonly clock: Clock;

  constructor(
    claude: AgentPort,
    codex: AgentPort,
    clock: Clock = systemClock,
    dsh: AgentPort = unavailableDsh,
    dshPath: () => string | null = () => null,
  ) {
    this.claude = claude;
    this.codex = codex;
    this.clock = clock;
    this.dsh = dsh;
    this.dshPath = dshPath;
  }

  private port(agent: Agent): AgentPort {
    if (agent === "dsh") return this.dsh;
    return agent === "claude" ? this.claude : this.codex;
  }

  supportsTimelineReminders(agent: Agent) {
    return this.port(agent).supportsTimelineReminders?.(agent) ?? false;
  }

  open(params: OpenParams) {
    return this.port(params.agent).open(params);
  }

  async fork(sessionId: string, opts: Parameters<AgentPort["fork"]>[1]) {
    return this.port(opts.agent).fork(sessionId, opts);
  }

  async complete(params: CompleteParams) {
    return this.port(params.agent).complete(params);
  }

  async commands(params: Parameters<AgentPort["commands"]>[0]) {
    return this.port(params.agent).commands(params);
  }

  cachedDshModels() {
    const cache = this.cache.get("dsh");
    if (cache?.path === this.dshPath() && cache.expiresAt > this.clock.now()) return cache.models;
    return undefined;
  }

  async models(agent: Agent) {
    if (agent === "claude") return this.claude.models(agent);
    const path = agent === "dsh" ? this.dshPath() : null;
    const previous = this.cache.get(agent);
    const cache: ModelCache = previous?.path === path ? previous : { path, expiresAt: 0 };
    this.cache.set(agent, cache);
    if (cache.models && cache.expiresAt > this.clock.now()) return ok(cache.models);
    cache.pending ??= this.loadModels(agent, cache).finally(() => {
      delete cache.pending;
    });
    return cache.pending;
  }

  private async loadModels(agent: Agent, cache: ModelCache): ReturnType<AgentPort["models"]> {
    let cancel = () => {};
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        cancel = this.clock.setTimeout(
          () => reject(new Error("8 秒たっても届きませんでした")),
          modelTimeoutMs,
        );
      });
      const result = await Promise.race([this.port(agent).models(agent), deadline]);
      if (result.isOk()) {
        cache.models = result.value;
        cache.expiresAt = this.clock.now() + (agent === "dsh" ? 60_000 : modelCacheMs);
      }
      return result;
    } catch (error) {
      return err({ message: error instanceof Error ? error.message : String(error) });
    } finally {
      cancel();
    }
  }
}
