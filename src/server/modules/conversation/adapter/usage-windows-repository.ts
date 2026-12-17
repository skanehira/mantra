import type Database from "better-sqlite3";
import { fixedAgentSchema } from "../../../../shared/agent";
import {
  usageWindowsSchema,
  usageWindowsKeys,
  type UsageWindowsResponse,
} from "../../../../shared/status-line";

export function readUsageAgents(db: Database.Database): UsageWindowsResponse["agents"] {
  const rows = db.prepare("SELECT DISTINCT agent FROM projects WHERE removed_at IS NULL").all() as {
    agent: string;
  }[];
  const active = new Set(rows.map(({ agent }) => agent));
  return fixedAgentSchema.options.filter((agent) => active.has(agent));
}

export function readUsageWindows(db: Database.Database): UsageWindowsResponse {
  const read = db.prepare("SELECT value FROM settings WHERE key = ?");
  const window = (agent: keyof typeof usageWindowsKeys) => {
    const row = read.get(usageWindowsKeys[agent]) as { value: string } | undefined;
    if (!row) return null;
    const value: unknown = JSON.parse(row.value);
    return usageWindowsSchema.safeParse(value).data ?? null;
  };
  return {
    windows: { claude: window("claude"), codex: window("codex") },
    agents: readUsageAgents(db),
  };
}
