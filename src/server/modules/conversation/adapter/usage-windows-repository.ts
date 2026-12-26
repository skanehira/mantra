import type Database from "better-sqlite3";
import { resolveProjectAgent, type Agent, type ApiProvider } from "../../../../shared/agent";
import { defaultAgentRead } from "../../../../shared/settings/default-agent";
import {
  usageProvider,
  usageProviderSchema,
  type UsageProvider,
  usageWindowsSchema,
  usageWindowsKeys,
  type UsageWindowsResponse,
} from "../../../../shared/status-line";

export function readUsageProviders(db: Database.Database): UsageProvider[] {
  const rows = db
    .prepare(
      "SELECT agent, api_provider AS apiProvider, model FROM projects WHERE removed_at IS NULL",
    )
    .all() as { agent: string | null; apiProvider: string | null; model: string | null }[];
  const defaults = defaultAgentRead(
    new Map(
      (
        db
          .prepare(
            "SELECT key, value FROM settings WHERE key IN ('default_agent','default_api_provider','default_model')",
          )
          .all() as { key: string; value: string }[]
      ).map(({ key, value }) => [key, JSON.parse(value) as unknown]),
    ),
    rows.map((row) => row.agent as Agent | null),
  );
  const active = new Set(
    rows.map((row) => {
      const resolved = resolveProjectAgent(
        {
          agent: row.agent as Agent | null,
          apiProvider: row.apiProvider as ApiProvider | null,
          model: row.model,
        },
        defaults,
      );
      return usageProvider(resolved.agent, resolved.apiProvider);
    }),
  );
  return usageProviderSchema.options.filter((provider) => active.has(provider));
}

export function readUsageWindows(
  db: Database.Database,
): UsageWindowsResponse & { providers: UsageProvider[] } {
  const read = db.prepare("SELECT value FROM settings WHERE key = ?");
  const window = (agent: keyof typeof usageWindowsKeys) => {
    const row = read.get(usageWindowsKeys[agent]) as { value: string } | undefined;
    if (!row) return null;
    const value: unknown = JSON.parse(row.value);
    return usageWindowsSchema.safeParse(value).data ?? null;
  };
  const providers = readUsageProviders(db);
  return {
    windows: {
      claude: window("claude"),
      codex: window("codex"),
      "ollama-cloud": window("ollama-cloud"),
      fireworks: window("fireworks"),
    },
    agents: providers.filter((provider) => provider === "claude" || provider === "codex"),
    providers,
  };
}
