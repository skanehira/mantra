import {
  usagePurposeSchema,
  type UsagePurpose,
  rateLimitReadingSchema,
  type UsageReport,
  type UsageTotals,
} from "../../../../shared/api/usage";
import { legacyAgentSchema, type ApiProvider, type LegacyAgent } from "../../../../shared/agent";
import { eventSchema, type ModelTokens, type tokenUsageSchema } from "../../../../shared/events";
import type { z } from "zod";

const hour = 3_600_000;
export const usagePeriod = 7 * 24 * hour;

type Conversation = {
  id: string;
  agent: LegacyAgent;
  projectId: string;
  title: string | null;
  parentConversationId: string | null;
};
type Project = { id: string; name: string };
type UsageEvent = {
  conversationId: string;
  seq: number;
  createdAt: number;
  type: string;
  payload: unknown;
};
export type UsageProvider = "default" | "ollama-cloud" | "fireworks" | "openai" | null;
type SubagentUsageRow = {
  conversationId: string;
  startSeq: number;
  endSeq: number;
  apiProvider: ApiProvider | null;
  usageByModel: ModelTokens[] | null;
  endedAt: number;
};
type TokenRow = z.infer<typeof tokenUsageSchema>;
export type UsageRecords = {
  conversations: Conversation[];
  projects: Project[];
  events: Iterable<UsageEvent>;
  subagentUsage: Iterable<SubagentUsageRow>;
  calls: Iterable<{
    agent: LegacyAgent;
    apiProvider: ApiProvider | null;
    model: string | null;
    conversationId: string | null;
    purpose: string;
    createdAt: number;
    inputTokens: number;
    outputTokens: number;
    cacheCreationInputTokens: number;
    cacheReadInputTokens: number;
  }>;
  rateLimit: unknown;
};
type ModelTotals = UsageTotals & { provider: UsageProvider; model: string | null };
type UsageGroup = {
  total: UsageTotals;
  conversations: Map<string, UsageTotals>;
};
type AgentUsage = {
  agent: LegacyAgent | null;
  total: UsageTotals;
  conversations: UsageTotals;
  subagents: UsageTotals;
  appCalls: UsageTotals;
  purposes: Map<UsagePurpose, UsageTotals>;
};

function emptyTotals(): UsageTotals {
  return { tokens5h: 0, tokens7d: 0 };
}

function hasUsage(total: UsageTotals): boolean {
  return total.tokens7d > 0;
}

function add(target: UsageTotals, tokens: number, within5h: boolean) {
  target.tokens7d += tokens;
  if (within5h) target.tokens5h += tokens;
}

function sumTokens(usage: TokenRow): number {
  return (
    usage.input_tokens +
    usage.output_tokens +
    usage.cache_creation_input_tokens +
    usage.cache_read_input_tokens
  );
}

function rootResolver(conversations: Map<string, Conversation>) {
  const roots = new Map<string, Conversation | undefined>();

  return (id: string): Conversation | undefined => {
    let current = conversations.get(id);
    const visited = new Set<string>();
    let root: Conversation | undefined;
    while (current && !visited.has(current.id)) {
      if (roots.has(current.id)) {
        root = roots.get(current.id);
        break;
      }
      visited.add(current.id);
      if (current.parentConversationId === null) {
        root = current;
        break;
      }
      current = conversations.get(current.parentConversationId);
    }
    for (const visitedId of visited) roots.set(visitedId, root);
    return root;
  };
}

function purposeOf(purpose: string): UsagePurpose {
  switch (purpose) {
    case "title":
    case "task_category":
    case "timeline_report":
    case "lesson_extract":
    case "lesson_consolidate":
    case "harness_diff":
      return purpose;
    case "improvement_group":
    case "improvement_files":
    case "improvement_edits":
    case "improvement_comment_files":
    case "improvement_comment_reply":
    case "improvement_failure_files":
    case "improvement_failure_reply":
    case "improvement_reapply_files":
    case "improvement_reapply_edits":
    case "improvement_rebase":
    case "criteria_update":
      return "improvement";
    default:
      return "other";
  }
}

function agentUsage(agent: LegacyAgent | null): AgentUsage {
  return {
    agent,
    total: emptyTotals(),
    conversations: emptyTotals(),
    subagents: emptyTotals(),
    appCalls: emptyTotals(),
    purposes: new Map<UsagePurpose, UsageTotals>(),
  };
}

function providerFor(agent: LegacyAgent, apiProvider: string | null | undefined): UsageProvider {
  if (agent === "codex") return "openai";
  if (agent === "claude")
    return apiProvider === "ollama-cloud" || apiProvider === "fireworks"
      ? apiProvider
      : apiProvider === null || apiProvider === undefined || apiProvider === "default"
        ? "default"
        : null;
  return null;
}

function compareNullable(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? -1 : 1;
}

export function summarizeUsage(
  records: UsageRecords,
  now: number,
  includeUnassigned: boolean,
): UsageReport {
  const conversations = new Map(records.conversations.map((row) => [row.id, row]));
  const root = rootResolver(conversations);
  const projects = new Map(records.projects.map((project) => [project.id, project]));
  const groups = new Map<string, UsageGroup>();
  const agentOrder: (LegacyAgent | null)[] = [...legacyAgentSchema.options, null];
  const agents = new Map<LegacyAgent | null, AgentUsage>(
    agentOrder.map((agent) => [agent, agentUsage(agent)]),
  );
  const models = new Map<string, ModelTotals>();
  const addModel = (
    provider: UsageProvider,
    model: string | null,
    tokens: number,
    within5h: boolean,
  ) => {
    const key = `${provider ?? "\u0000"}:${model ?? "\u0000"}`;
    const row = models.get(key) ?? { provider, model, ...emptyTotals() };
    add(row, tokens, within5h);
    models.set(key, row);
  };
  const ownerFor = (conversationId: string) => {
    const owner = root(conversationId);
    return owner && projects.has(owner.projectId) ? owner : undefined;
  };
  const addConversationUsage = (conversationId: string, tokens: number, within5h: boolean) => {
    const owner = ownerFor(conversationId);
    if (!owner) return;
    const group = groups.get(owner.projectId) ?? {
      total: emptyTotals(),
      conversations: new Map(),
    };
    groups.set(owner.projectId, group);
    add(group.total, tokens, within5h);
    const conversationTotals = group.conversations.get(owner.id) ?? emptyTotals();
    add(conversationTotals, tokens, within5h);
    group.conversations.set(owner.id, conversationTotals);
  };
  const addAgent = (
    agent: LegacyAgent | null,
    kind: "conversations" | "subagents",
    tokens: number,
    within5h: boolean,
  ) => {
    const row = agents.get(agent) ?? agentUsage(agent);
    agents.set(agent, row);
    add(row.total, tokens, within5h);
    add(row[kind], tokens, within5h);
  };

  const subagentRows = [...records.subagentUsage];
  const endedWithRow = new Set(subagentRows.map((row) => `${row.conversationId}:${row.endSeq}`));

  for (const event of records.events) {
    if (!root(event.conversationId) || !projects.has(root(event.conversationId)!.projectId))
      continue;
    const parsed = eventSchema.safeParse({ type: event.type, payload: event.payload });
    if (!parsed.success) continue;
    const data = parsed.data;
    const within5h = event.createdAt >= now - 5 * hour;
    if (data.type === "turn_end") {
      const agent = data.payload.agent?.agent ?? null;
      if (agent === "dsh") continue;
      const provider = agent === null ? null : providerFor(agent, data.payload.agent?.apiProvider);
      const model = agent === null ? null : (data.payload.agent?.model ?? null);
      const tokens = sumTokens(data.payload.usage);
      addAgent(agent, "conversations", tokens, within5h);
      addConversationUsage(event.conversationId, tokens, within5h);
      if (data.payload.usage_by_model) {
        for (const entry of data.payload.usage_by_model)
          addModel(provider, entry.model, sumTokens(entry), within5h);
      } else {
        addModel(provider, model, tokens, within5h);
      }
      continue;
    }
    if (data.type === "subagent_ended") {
      if (endedWithRow.has(`${event.conversationId}:${event.seq}`)) continue;
      const tokens = data.payload.tokens;
      if (!tokens) continue;
      if (tokens.agent === "dsh") continue;
      const provider = providerFor(tokens.agent, tokens.api_provider);
      const model = tokens.model ?? null;
      const count = sumTokens(tokens);
      addAgent(tokens.agent, "subagents", count, within5h);
      addConversationUsage(event.conversationId, count, within5h);
      addModel(provider, model, count, within5h);
    }
  }

  for (const row of subagentRows) {
    if (!ownerFor(row.conversationId)) continue;
    if (!row.usageByModel) continue;
    const within5h = row.endedAt >= now - 5 * hour;
    for (const entry of row.usageByModel) {
      const count = sumTokens(entry);
      addAgent("claude", "subagents", count, within5h);
      addConversationUsage(row.conversationId, count, within5h);
      addModel(row.apiProvider ?? null, entry.model, count, within5h);
    }
  }
  for (const call of records.calls) {
    if (call.conversationId === null) {
      if (!includeUnassigned) continue;
    } else {
      if (!ownerFor(call.conversationId)) continue;
    }
    const tokens =
      call.inputTokens +
      call.outputTokens +
      call.cacheCreationInputTokens +
      call.cacheReadInputTokens;
    const within5h = call.createdAt >= now - 5 * hour;
    const row = agents.get(call.agent) ?? agentUsage(call.agent);
    agents.set(call.agent, row);
    const purpose = purposeOf(call.purpose);
    const purposeTotals = row.purposes.get(purpose) ?? emptyTotals();
    row.purposes.set(purpose, purposeTotals);
    for (const target of [row.total, row.appCalls, purposeTotals]) add(target, tokens, within5h);
    addModel(providerFor(call.agent, call.apiProvider), call.model, tokens, within5h);
  }

  const reading = rateLimitReadingSchema.safeParse(records.rateLimit);
  const rateLimit = reading.success
    ? {
        status: reading.data.status,
        resetsAt: reading.data.resetsAt,
        observedAt: reading.data.observedAt,
        usingOverage:
          reading.data.overageStatus === "allowed" ||
          reading.data.overageStatus === "allowed_warning",
      }
    : null;

  return {
    now,
    rateLimit,
    models: [...models.values()]
      .filter(hasUsage)
      .sort(
        (a, b) =>
          b.tokens7d - a.tokens7d ||
          compareNullable(a.provider, b.provider) ||
          compareNullable(a.model, b.model),
      ),
    agents: agentOrder
      .map((agent) => agents.get(agent)!)
      .filter(({ total }) => hasUsage(total))
      .map(({ purposes, appCalls, ...agent }) => ({
        ...agent,
        appCalls: {
          ...appCalls,
          purposes: usagePurposeSchema.options
            .flatMap((purpose) => {
              const totals = purposes.get(purpose);
              return totals && totals.tokens7d > 0 ? [{ purpose, ...totals }] : [];
            })
            .sort(
              (a, b) =>
                b.tokens7d - a.tokens7d ||
                usagePurposeSchema.options.indexOf(a.purpose) -
                  usagePurposeSchema.options.indexOf(b.purpose),
            ),
        },
      })),
    projects: [...groups]
      .filter(([, group]) => hasUsage(group.total))
      .map(([projectId, group]) => ({
        projectId,
        name: projects.get(projectId)!.name,
        total: group.total,
        conversations: [...group.conversations]
          .filter(([, totals]) => hasUsage(totals))
          .map(([conversationId, totals]) => ({
            conversationId,
            title: conversations.get(conversationId)?.title ?? "",
            ...totals,
          }))
          .sort(
            (a, b) =>
              b.tokens7d - a.tokens7d ||
              a.title.localeCompare(b.title, "ja") ||
              a.conversationId.localeCompare(b.conversationId),
          ),
      }))
      .sort(
        (a, b) =>
          b.total.tokens7d - a.total.tokens7d ||
          a.name.localeCompare(b.name, "ja") ||
          a.projectId.localeCompare(b.projectId),
      ),
  };
}
