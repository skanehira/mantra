import {
  usagePurposeSchema,
  type UsagePurpose,
  rateLimitReadingSchema,
  type UsageReport,
  type UsageTotals,
} from "../../../../shared/api/usage";
import { agentSchema, type Agent } from "../../../../shared/agent";
import { eventSchema } from "../../../../shared/events";

const hour = 3_600_000;
export const usagePeriod = 7 * 24 * hour;

type Conversation = {
  id: string;
  agent: Agent;
  projectId: string;
  issueId: string | null;
  parentConversationId: string | null;
};
type Project = { id: string; name: string };
type Issue = { id: string; projectId: string; number: number; title: string };
type UsageEvent = {
  conversationId: string;
  createdAt: number;
  type: string;
  payload: unknown;
  previousCost: number | null;
};
export type UsageRecords = {
  conversations: Conversation[];
  projects: Project[];
  issues: Issue[];
  events: Iterable<UsageEvent>;
  calls: Iterable<{
    agent: Agent;
    conversationId: string | null;
    purpose: string;
    createdAt: number;
    costUsd: number | null;
    inputTokens: number;
    outputTokens: number;
    cacheCreationInputTokens: number;
    cacheReadInputTokens: number;
  }>;
  rateLimit: unknown;
};
type UsageGroup = {
  total: UsageTotals;
  withoutIssue: UsageTotals;
  issues: Map<string, UsageTotals>;
};

function emptyTotals(): UsageTotals {
  return { tokens5h: 0, tokens7d: 0, costUsd7d: null };
}

function hasUsage(total: UsageTotals): boolean {
  return total.tokens7d > 0 || (total.costUsd7d ?? 0) > 0;
}

function add(target: UsageTotals, tokens: number, cost: number | null, within5h: boolean) {
  target.tokens7d += tokens;
  if (within5h) target.tokens5h += tokens;
  if (cost !== null) target.costUsd7d = (target.costUsd7d ?? 0) + cost;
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

export function perTurnCost(current: number, previous: number): number {
  return Math.max(0, current >= previous ? current - previous : current);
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
    case "improvement_files":
    case "improvement_edits":
    case "improvement_issue":
    case "improvement_criteria":
    case "improvement_check":
      return "improvement";
    default:
      return "other";
  }
}

function agentUsage(agent: Agent) {
  return {
    agent,
    total: emptyTotals(),
    conversations: emptyTotals(),
    subagents: { ...emptyTotals(), costUsd7d: null },
    appCalls: emptyTotals(),
    purposes: new Map<UsagePurpose, UsageTotals>(),
  };
}

function eventUsage(event: UsageEvent, currentAgent: Agent) {
  const parsed = eventSchema.safeParse({ type: event.type, payload: event.payload });
  if (!parsed.success) return;
  const data = parsed.data;
  if (data.type === "subagent_ended") {
    const usage = data.payload.tokens;
    if (usage) return { usage, agent: usage.agent, kind: "subagents" as const, cost: null };
  }
  if (data.type === "turn_end") {
    const { usage, cost_usd } = data.payload;
    const agent = data.payload.agent?.agent ?? currentAgent;
    if (agent === "dsh") return;
    const cost =
      agent === "claude" && cost_usd !== null
        ? perTurnCost(cost_usd, event.previousCost ?? 0)
        : null;
    return { usage, agent, kind: "conversations" as const, cost };
  }
}

export function summarizeUsage(
  records: UsageRecords,
  now: number,
  includeUnassigned: boolean,
): UsageReport {
  const conversations = new Map(records.conversations.map((row) => [row.id, row]));
  const root = rootResolver(conversations);
  const projects = new Map(records.projects.map((project) => [project.id, project]));
  const issues = new Map(records.issues.map((issue) => [issue.id, issue]));
  const groups = new Map<string, UsageGroup>();
  const agents = new Map(agentSchema.options.map((agent) => [agent, agentUsage(agent)]));
  for (const event of records.events) {
    const owner = root(event.conversationId);
    if (!owner || !projects.has(owner.projectId)) continue;
    const parsed = eventUsage(event, conversations.get(event.conversationId)!.agent);
    if (!parsed) continue;
    const { usage, cost, agent, kind } = parsed;
    const tokens =
      usage.input_tokens +
      usage.output_tokens +
      usage.cache_creation_input_tokens +
      usage.cache_read_input_tokens;
    const within5h = event.createdAt >= now - 5 * hour;
    const byAgent = agents.get(agent)!;
    add(byAgent.total, tokens, cost, within5h);
    add(byAgent[kind], tokens, cost, within5h);

    const group = groups.get(owner.projectId) ?? {
      total: emptyTotals(),
      withoutIssue: emptyTotals(),
      issues: new Map(),
    };
    groups.set(owner.projectId, group);

    add(group.total, tokens, cost, within5h);
    const issue = owner.issueId === null ? undefined : issues.get(owner.issueId);
    if (issue?.projectId === owner.projectId) {
      const totals = group.issues.get(issue.id) ?? emptyTotals();
      add(totals, tokens, cost, within5h);
      group.issues.set(issue.id, totals);
    } else add(group.withoutIssue, tokens, cost, within5h);
  }

  for (const call of records.calls) {
    if (call.conversationId === null) {
      if (!includeUnassigned) continue;
    } else {
      const owner = root(call.conversationId);
      if (!owner || !projects.has(owner.projectId)) continue;
    }
    const tokens =
      call.inputTokens +
      call.outputTokens +
      call.cacheCreationInputTokens +
      call.cacheReadInputTokens;
    const byAgent = agents.get(call.agent)!;
    const purpose = purposeOf(call.purpose);
    const totals = byAgent.purposes.get(purpose) ?? emptyTotals();
    byAgent.purposes.set(purpose, totals);
    for (const target of [byAgent.total, byAgent.appCalls, totals])
      add(target, tokens, call.costUsd, call.createdAt >= now - 5 * hour);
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
    agents: [...agents.values()]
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
            .sort((a, b) => b.tokens7d - a.tokens7d),
        },
      })),
    projects: [...groups]
      .filter(([, group]) => hasUsage(group.total))
      .map(([projectId, group]) => ({
        projectId,
        name: projects.get(projectId)!.name,
        total: group.total,
        withoutIssue: group.withoutIssue,
        issues: [...group.issues]
          .filter(([, totals]) => hasUsage(totals))
          .map(([issueId, totals]) => {
            const { number, title } = issues.get(issueId)!;
            return { issueId, number, title, ...totals };
          })
          .sort((a, b) => b.tokens7d - a.tokens7d || a.number - b.number),
      }))
      .sort(
        (a, b) =>
          b.total.tokens7d - a.total.tokens7d ||
          a.name.localeCompare(b.name, "ja") ||
          a.projectId.localeCompare(b.projectId),
      ),
  };
}
