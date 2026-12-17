import { err, ok } from "neverthrow";
import type { ModelInfo, Agent } from "../../../../shared/agent";
import type { AgentPort, CompleteParams, OpenParams } from "../domain/agent-port";
import type { Clock } from "../domain/clock";
import { systemClock } from "./system-clock";

const modelCacheMs = 10 * 60_000;
const modelTimeoutMs = 8_000;

export class AgentRouter implements AgentPort {
  private codexModels?: { models: ModelInfo[]; expiresAt: number };
  private codexModelLoad?: ReturnType<AgentPort["models"]>;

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

  async models(agent: Agent) {
    if (agent === "claude") return this.claude.models(agent);
    if (this.codexModels && this.codexModels.expiresAt > this.clock.now())
      return ok(this.codexModels.models);
    if (!this.codexModelLoad)
      this.codexModelLoad = this.loadCodexModels(this.codex).finally(() => {
        this.codexModelLoad = undefined;
      });
    return this.codexModelLoad;
  }

  private async loadCodexModels(agent: AgentPort): ReturnType<AgentPort["models"]> {
    let cancel = () => {};
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        cancel = this.clock.setTimeout(
          () => reject(new Error("8 秒たっても届きませんでした")),
          modelTimeoutMs,
        );
      });
      const result = await Promise.race([agent.models("codex"), deadline]);
      if (result.isOk())
        this.codexModels = { models: result.value, expiresAt: this.clock.now() + modelCacheMs };
      return result;
    } catch (error) {
      return err({ message: error instanceof Error ? error.message : String(error) });
    } finally {
      cancel();
    }
  }
}
