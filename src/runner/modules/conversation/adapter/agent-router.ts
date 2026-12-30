import { err, ok } from "neverthrow";
import type { Agent, AgentModels, ApiProvider } from "../../../../shared/agent";
import type { AgentPort, CompleteParams, OpenParams } from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import { systemClock } from "./system-clock";

const modelCacheMs = 10 * 60_000;
const modelTimeoutMs = 8_000;

type ModelCache = {
  models?: AgentModels;
  expiresAt: number;
  pending?: ReturnType<AgentPort["models"]>;
};

export class AgentRouter implements AgentPort {
  private readonly cache = new Map<string, ModelCache>();
  private readonly claude: AgentPort;
  private readonly codex: AgentPort;
  private readonly clock: Clock;

  constructor(claude: AgentPort, codex: AgentPort, clock: Clock = systemClock) {
    this.claude = claude;
    this.codex = codex;
    this.clock = clock;
  }

  private port(agent: Agent): AgentPort {
    return agent === "claude" ? this.claude : this.codex;
  }

  get subagentHistory() {
    return this.claude.subagentHistory ?? this.codex.subagentHistory;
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

  async models(agent: Agent, apiProvider?: ApiProvider) {
    if (agent === "claude") return this.claude.models(agent, apiProvider);
    const key = agent;
    const previous = this.cache.get(key);
    const cache: ModelCache = previous ?? { expiresAt: 0 };
    this.cache.set(key, cache);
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
        cache.expiresAt = this.clock.now() + modelCacheMs;
      }
      return result;
    } catch (error) {
      return err({ message: error instanceof Error ? error.message : String(error) });
    } finally {
      cancel();
    }
  }
}
