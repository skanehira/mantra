import type { CliMessage } from "../../../../shared/conversation/cli-session";
import type { Agent } from "../../../../shared/agent";
import {
  CliHistoryNotFound,
  type CliHistoryPort,
  type CliSessionMetadata,
} from "../usecase/cli-history-port";

export function scriptedCliHistories(
  fixtures: (CliSessionMetadata & { agent: Agent; messages: CliMessage[] })[],
  id: () => string,
): Record<Exclude<Agent, "dsh">, CliHistoryPort> {
  const history = (agent: Agent): CliHistoryPort => {
    const sources = fixtures.filter((fixture) => fixture.agent === agent);
    const transcripts = new Map(sources.map(({ id, messages }) => [id, messages]));
    return {
      async list() {
        return {
          sessions: sources.map(({ id, cwd, title, lastActivityAt }) => ({
            id,
            cwd,
            title,
            lastActivityAt,
          })),
          nextCursor: null,
        };
      },
      async messages({ id }) {
        const messages = transcripts.get(id);
        if (!messages) throw new CliHistoryNotFound();
        return messages;
      },
      async fork({ id: source }, _cwd, recordFork) {
        const messages = transcripts.get(source);
        if (!messages) throw new CliHistoryNotFound();
        const fork = id();
        transcripts.set(fork, messages);
        recordFork(fork);
        return fork;
      },
    };
  };
  return { claude: history("claude"), codex: history("codex") };
}
