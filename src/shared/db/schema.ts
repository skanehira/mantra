import type {
  CompletionFinishReason,
  LessonFailureKind,
  LessonFields,
  LessonStrength,
} from "../api/lessons";
import type {
  CommentAuthor,
  ImprovementEventKind,
  ChangeType,
  CommitType,
  ImprovementFailure,
  ImprovementFailureSessionRecord,
  ImprovementJudgment,
  ImprovementQuote,
  ImprovementRoundEventKind,
  ImprovementSessionRecord,
  ImprovementSkipReason,
  ImprovementSource,
  ImprovementState,
  ImprovementTarget,
} from "../api/improvements";
import type { RoundStep } from "../settings/improvement";
import type { TurnAgent } from "../events";
import type { TimelineEntry } from "../progress/schema";
import type { Agent, ApiProvider, LegacyAgent } from "../agent";
import type { StatsSavedCall } from "../stats/aggregate";
import type { QueueDeliveryContext } from "../conversation/api";
import type { StoredTiming } from "../schedule/timing";
import type { TargetKind, TaskStatus } from "../schedule/task";
import type { TimelineAnchor } from "../progress/draft";
import { sql } from "drizzle-orm";
import type {
  ConversationStage,
  ConversationStageEventStage,
  StageTrigger,
} from "../activity/stage";
import type {
  PullRequestChecks,
  PullRequestMergeable,
  PullRequestState,
} from "../pull-request/pr-stage";
import type { MergePhase } from "../conversation/merge-status";
import type { PrMergeState, PrMergeWaitingKind } from "../conversation/pr-merge-status";
import type {
  WorktreePreparationPhase,
  WorktreePreparationState,
} from "../workspace/worktree-preparation";
import {
  blob,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

type ConversationKind = "chat" | "thread";
type ConversationRunState =
  | "idle"
  | "working"
  | "waiting_answer"
  | "waiting_permission"
  | "stopped"
  | "failed"
  | "usage_limited";
type ConversationStopReason =
  | "user"
  | "restarted"
  | "api_error"
  | "error"
  | "credits_required"
  | "usage_limit";
type StockKind = "question" | "instruction";
type StockState = "stocked" | "sent" | "cancelled";
type QuestionKind = "choice" | "text";
type WorktreeOrigin = "user";
type PermissionMode = "bypassPermissions" | "acceptEdits" | "default";

type PullRequestSource = "reported" | "branch";

export const workspaces = sqliteTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [uniqueIndex("workspaces_name_unique").on(table.name)],
);

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    path: text("path").notNull(),
    defaultBranch: text("default_branch").notNull(),
    permissionMode: text("permission_mode")
      .$type<PermissionMode>()
      .notNull()
      .default("bypassPermissions"),
    agent: text("agent").$type<Agent>(),
    apiProvider: text("api_provider").$type<ApiProvider>(),
    model: text("model"),
    modelApiProvider: text("model_api_provider").$type<ApiProvider>(),
    workspaceId: text("workspace_id"),
    settingsRevision: integer("settings_revision").notNull().default(0),
    removedAt: integer("removed_at"),
    sortOrder: integer("sort_order"),
  },
  (table) => [
    uniqueIndex("projects_path_unique").on(table.path),
    check(
      "projects_registered_workspace",
      sql`${table.removedAt} IS NOT NULL OR ${table.workspaceId} IS NOT NULL`,
    ),
  ],
);

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    kind: text("kind").$type<ConversationKind>().notNull(),
    parentConversationId: text("parent_conversation_id"),
    title: text("title"),
    titleEditedAt: integer("title_edited_at"),
    agent: text("agent").$type<Agent>().notNull().default("claude"),
    apiProvider: text("api_provider").$type<ApiProvider>(),
    modelOverride: text("model_override"),
    sessionId: text("session_id"),
    sessionCwd: text("session_cwd"),
    codexImportTools: integer("codex_import_tools", { mode: "boolean" }).notNull().default(false),
    previousImportCwd: text("previous_import_cwd"),
    cwd: text("cwd").notNull(),
    worktreeId: text("worktree_id"),
    removedWorktreeId: text("removed_worktree_id"),
    runState: text("run_state").$type<ConversationRunState>().notNull().default("idle"),
    stopReason: text("stop_reason").$type<ConversationStopReason>(),
    resetsAt: integer("resets_at"),
    lastSeq: integer("last_seq").notNull().default(0),
    lastReadSeq: integer("last_read_seq").notNull().default(0),
    lastPosition: integer("last_position"),
    lastActivityAt: integer("last_activity_at"),
    backgroundTasks: integer("background_tasks").notNull().default(0),
    backgroundWait: text("background_wait"),
    statusLine: text("status_line"),
    stage: text("stage").$type<ConversationStage>(),
    stageChangedAt: integer("stage_changed_at"),
    stageManual: integer("stage_manual", { mode: "boolean" }).notNull().default(false),
    closedAt: integer("closed_at"),
    timelineSeed: text("timeline_seed", { mode: "json" }).$type<readonly TimelineEntry[]>(),
  },
  (table) => [
    index("conversations_project_id_closed_at_index").on(table.projectId, table.closedAt),
    index("conversations_parent_conversation_id_index").on(table.parentConversationId),
  ],
);

export const conversationPullRequests = sqliteTable(
  "conversation_pull_requests",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    source: text("source").$type<PullRequestSource>().notNull(),
    number: integer("number").notNull(),
    state: text("state").$type<PullRequestState>(),
    isDraft: integer("is_draft", { mode: "boolean" }).notNull().default(false),
    reviewDecision: text("review_decision").notNull().default(""),
    reviewRequested: integer("review_requested", { mode: "boolean" }).notNull().default(false),
    mergeable: text("mergeable").$type<PullRequestMergeable>(),
    checks: text("checks").$type<PullRequestChecks>(),
    mergedAt: integer("merged_at"),
    headCommit: text("head_commit"),
    fetchedAt: integer("fetched_at"),
    fetchError: text("fetch_error").notNull().default(""),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.url] }),
    index("conversation_pull_requests_state_index").on(table.state),
  ],
);

export const conversationStageEvents = sqliteTable(
  "conversation_stage_events",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    stage: text("stage").$type<ConversationStageEventStage>().notNull(),
    trigger: text("trigger").$type<StageTrigger>().notNull(),
    at: integer("at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.seq] })],
);

export const conversationMergeApprovals = sqliteTable("conversation_merge_approvals", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  worktreeId: text("worktree_id").notNull(),
  branch: text("branch").notNull(),
  commit: text("commit").notNull(),
  issues: text("issues", { mode: "json" }).$type<number[]>().notNull(),
  createdAt: integer("created_at").notNull(),
  mergedAt: integer("merged_at"),
  mergeCommit: text("merge_commit"),
  mergingStartedAt: integer("merging_started_at"),
  mergePhase: text("merge_phase").$type<MergePhase>(),
  mergeIssue: integer("merge_issue"),
  mergeError: text("merge_error"),
  mergeFailedIssues: text("merge_failed_issues", { mode: "json" }).$type<number[]>(),
  cleanupRequestedAt: integer("cleanup_requested_at"),
});

export const conversationMergeQueue = sqliteTable("conversation_merge_queue", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  queuedAt: integer("queued_at"),
  resolvingSince: integer("resolving_since"),
  autoMerges: integer("auto_merges").notNull().default(0),
});

export const conversationPrMerges = sqliteTable("conversation_pr_merges", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  url: text("url"),
  number: integer("number"),
  state: text("state").$type<PrMergeState>().notNull(),
  waitingKind: text("waiting_kind").$type<PrMergeWaitingKind>(),
  reason: text("reason"),
  autoFixes: integer("auto_fixes").notNull().default(0),
  fixHeadCommit: text("fix_head_commit"),
  ciSince: integer("ci_since"),
  createdAt: integer("created_at").notNull(),
});

export const designCompletions = sqliteTable(
  "design_completions",
  {
    sourceId: text("source_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    approvalSeq: integer("approval_seq").notNull(),
    requestHash: text("request_hash").notNull(),
    mode: text("mode").$type<"design_only" | "implement">().notNull(),
    baseCommit: text("base_commit"),
    worktreeId: text("worktree_id"),
    creation: text("creation", { mode: "json" }).$type<{
      directory: string;
      startCommit: string;
      lockReason?: string;
      checkout?: string;
    }>(),
    targetId: text("target_id"),
    sourceSeq: integer("source_seq"),
    completedAt: integer("completed_at"),
  },
  (table) => [
    primaryKey({ columns: [table.sourceId, table.approvalSeq] }),
    uniqueIndex("design_completions_worktree_id_unique").on(table.worktreeId),
    uniqueIndex("design_completions_target_id_unique").on(table.targetId),
  ],
);

export const conversationCreations = sqliteTable(
  "conversation_creations",
  {
    sourceId: text("source_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    requestHash: text("request_hash").notNull(),
    baseCommit: text("base_commit"),
    worktreeId: text("worktree_id"),
    creation: text("creation", { mode: "json" }).$type<{
      directory: string;
      startCommit: string;
      lockReason?: string;
      checkout?: string;
    }>(),
    targetId: text("target_id"),
    sourceSeq: integer("source_seq"),
    completedAt: integer("completed_at"),
  },
  (table) => [
    primaryKey({ columns: [table.sourceId, table.title] }),
    uniqueIndex("conversation_creations_worktree_id_unique").on(table.worktreeId),
    uniqueIndex("conversation_creations_target_id_unique").on(table.targetId),
  ],
);

export const cliSessionImports = sqliteTable(
  "cli_session_imports",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    agent: text("agent").$type<Agent>().notNull(),
    sourceSessionId: text("source_session_id").notNull(),
    forkSessionId: text("fork_session_id"),
    conversationId: text("conversation_id"),
    state: text("state")
      .$type<"preparing" | "forked" | "unknown" | "imported" | "failed" | "detached">()
      .notNull(),
    forkWorkspace: text("fork_workspace", { mode: "json" }).$type<{
      cwd: string;
      worktreeId: string | null;
      identity: string;
      source?: { cwd: string; repository: string };
    }>(),
  },
  (table) => [
    uniqueIndex("cli_session_imports_active")
      .on(table.projectId, table.agent, table.sourceSessionId)
      .where(sql`${table.state} in ('preparing', 'forked', 'unknown', 'imported')`),
    index("cli_session_imports_agent_fork").on(table.agent, table.forkSessionId),
    index("cli_session_imports_conversation").on(table.conversationId),
  ],
);

export const cliSessionWorkspaces = sqliteTable(
  "cli_session_workspaces",
  {
    projectId: text("project_id").notNull(),
    agent: text("agent").$type<Agent>().notNull(),
    sourceSessionId: text("source_session_id").notNull(),
    worktreeId: text("worktree_id").notNull(),
    branch: text("branch").notNull(),
    existingRegistration: integer("existing_registration", { mode: "boolean" }).notNull(),
    creation: text("creation", { mode: "json" }).$type<{
      directory: string;
      startCommit: string;
      lockReason?: string;
      checkout?: string;
    }>(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.agent, table.sourceSessionId] }),
    uniqueIndex("cli_session_workspaces_worktree").on(table.worktreeId),
  ],
);

export const completionUsage = sqliteTable(
  "completion_usage",
  {
    id: text("id").primaryKey(),
    agent: text("agent").$type<Agent>().notNull(),
    apiProvider: text("api_provider").$type<ApiProvider>(),
    model: text("model"),
    purpose: text("purpose").notNull(),
    conversationId: text("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    cacheCreationInputTokens: integer("cache_creation_input_tokens").notNull(),
    cacheReadInputTokens: integer("cache_read_input_tokens").notNull(),
    costUsd: real("cost_usd"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("completion_usage_created_at_index").on(table.createdAt)],
);

export const subagentUsage = sqliteTable(
  "subagent_usage",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    startSeq: integer("start_seq").notNull(),
    endSeq: integer("end_seq").notNull(),
    apiProvider: text("api_provider").$type<ApiProvider>(),
    usageByModel: text("usage_by_model", { mode: "json" }).$type<
      {
        model: string | null;
        input_tokens: number;
        output_tokens: number;
        cache_creation_input_tokens: number;
        cache_read_input_tokens: number;
      }[]
    >(),
    sessionId: text("session_id"),
    cwd: text("cwd"),
    messageIds: text("message_ids", { mode: "json" }).$type<string[]>(),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.startSeq] })],
);

export const conversationEvents = sqliteTable(
  "conversation_events",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    sdkUuid: text("sdk_uuid"),
    createdAt: integer("created_at").notNull(),
    contentZ: blob("content_z").$type<Buffer>(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.seq] }),
    index("conversation_events_conversation_id_type_seq_index").on(
      table.conversationId,
      table.type,
      table.seq,
    ),
    index("conversation_events_conversation_id_type_tool_use_id_seq_index")
      .on(table.conversationId, table.type, sql`json_extract(payload, '$.tool_use_id')`, table.seq)
      .where(
        sql`(${table.type} = 'tool_use' OR ${table.type} = 'tool_result') AND json_valid(${table.payload})`,
      ),
    uniqueIndex("conversation_events_conversation_id_sdk_uuid_unique")
      .on(table.conversationId, table.sdkUuid)
      .where(sql`${table.sdkUuid} is not null`),
  ],
);

export const conversationWork = sqliteTable("conversation_work", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  workTimeMs: integer("work_time_ms").notNull(),
  growingSince: integer("growing_since"),
});

export const conversationDoneWork = sqliteTable("conversation_done_work", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  completedAt: integer("completed_at").notNull(),
  workDurationMs: integer("work_duration_ms"),
});

export const timelineReports = sqliteTable(
  "timeline_reports",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    throughSeq: integer("through_seq").notNull(),
    createdAt: integer("created_at").notNull(),
    text: text("text").notNull(),
    recap: text("recap"),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.throughSeq] })],
);

export const timelineImports = sqliteTable("timeline_imports", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  journal: text("journal", { mode: "json" }).notNull(),
  reports: text("reports", { mode: "json" }).notNull(),
  comments: text("comments", { mode: "json" }).notNull(),
});

export const timelineEntries = sqliteTable(
  "timeline_entries",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    phase: integer("phase").notNull(),
    seq: integer("seq").notNull(),
    at: integer("at").notNull(),
    toolUseId: text("tool_use_id").notNull(),
    agentId: text("agent_id"),
    ops: text("ops", { mode: "json" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.phase, table.seq] })],
);

export const timelineSummaries = sqliteTable("timeline_summaries", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  completed: real("completed").notNull(),
  task: text("task"),
  startedAt: integer("started_at"),
});

export const taskCategories = sqliteTable(
  "task_categories",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    title: text("title").notNull(),
    category: text("category"),
    failures: integer("failures").notNull().default(0),
    classifiedAt: integer("classified_at"),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.taskId] })],
);

export const statsTasks = sqliteTable(
  "stats_tasks",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    category: text("category").notNull(),
    title: text("title").notNull(),
    seq: integer("seq"),
    startedAt: integer("started_at"),
    endedAt: integer("ended_at").notNull(),
    durationMs: integer("duration_ms"),
    tokens: integer("tokens").notNull(),
    think: integer("think").notNull(),
    tool: integer("tool").notNull(),
    agent: integer("agent").notNull(),
    background: integer("background").notNull(),
    calls: text("calls", { mode: "json" }).$type<StatsSavedCall[]>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.taskId] }),
    index("stats_tasks_ended_at_index").on(table.endedAt),
  ],
);

export const statsSubagentRounds = sqliteTable(
  "stats_subagent_rounds",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    startSeq: integer("start_seq").notNull(),
    subagentType: text("subagent_type").notNull(),
    description: text("description").notNull(),
    startedAt: integer("started_at").notNull(),
    endedAt: integer("ended_at").notNull(),
    durationMs: integer("duration_ms"),
    tokens: integer("tokens"),
    think: integer("think"),
    tool: integer("tool"),
    calls: text("calls", { mode: "json" }).$type<StatsSavedCall[]>(),
    noRecord: integer("no_record", { mode: "boolean" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.startSeq] }),
    index("stats_subagent_rounds_ended_at_index").on(table.endedAt),
  ],
);

export const statsConversations = sqliteTable("stats_conversations", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  lastSeq: integer("last_seq").notNull(),
  agent: text("agent").$type<LegacyAgent>().notNull(),
  timelineEntries: integer("timeline_entries").notNull(),
  classifiedAt: integer("classified_at"),
  usageRows: integer("usage_rows").notNull(),
  usageFinalized: integer("usage_finalized").notNull(),
});

export const drafts = sqliteTable("drafts", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  text: text("text").notNull(),
  images: text("images", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  timelineAnchors: text("timeline_anchors", { mode: "json" }).$type<TimelineAnchor[]>(),
  updatedAt: integer("updated_at").notNull(),
  updatedBy: text("updated_by").notNull(),
});

export const queuedInstructions = sqliteTable(
  "queued_instructions",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    images: text("images", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    position: integer("position").notNull(),
    stockItemId: text("stock_item_id"),
    deliveryContext: text("delivery_context", { mode: "json" }).$type<QueueDeliveryContext>(),
    clientId: text("client_id"),
    origin: text("origin").$type<"child_merged" | "command_stopped" | "schedule">(),
    createdAt: integer("created_at").notNull(),
    timelineAnchors: text("timeline_anchors", { mode: "json" }).$type<TimelineAnchor[]>(),
    timelineComments: text("timeline_comments", { mode: "json" }).$type<
      { task_id: string; text: string }[]
    >(),
  },
  (table) => [
    index("queued_instructions_conversation_id_position_index").on(
      table.conversationId,
      table.position,
    ),
  ],
);

export const pendingAnswers = sqliteTable(
  "pending_answers",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    questionSeq: integer("question_seq").notNull(),
    answers: text("answers", { mode: "json" }).notNull(),
    updatedAt: integer("updated_at").notNull(),
    revision: integer("revision").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.questionSeq] })],
);

export const stockItems = sqliteTable(
  "stock_items",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    kind: text("kind").$type<StockKind>().notNull(),
    text: text("text").notNull(),
    images: text("images", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    quote: text("quote"),
    state: text("state").$type<StockState>().notNull(),
    sentAt: integer("sent_at"),
    sentSeq: integer("sent_seq"),
    threadConversationId: text("thread_conversation_id"),
  },
  (table) => [
    index("stock_items_conversation_id_state_index").on(table.conversationId, table.state),
  ],
);

export const questions = sqliteTable(
  "questions",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: text("kind").$type<QuestionKind>().notNull(),
    text: text("text").notNull(),
    answered: integer("answered", { mode: "boolean" }).notNull().default(false),
  },
  (table) => [index("questions_conversation_id_seq_index").on(table.conversationId, table.seq)],
);

export const worktrees = sqliteTable(
  "worktrees",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    path: text("path").notNull(),
    branch: text("branch").notNull(),
    branchCreated: integer("branch_created", { mode: "boolean" }).notNull().default(false),
    origin: text("origin").$type<WorktreeOrigin>().notNull(),
    keepAfterConversation: integer("keep_after_conversation", { mode: "boolean" })
      .notNull()
      .default(false),
    removedAt: integer("removed_at"),
  },
  (table) => [
    index("worktrees_project_id_path_index").on(table.projectId, table.path),
    uniqueIndex("worktrees_project_id_path_unique")
      .on(table.projectId, table.path)
      .where(sql`${table.removedAt} is null`),
  ],
);

export const worktreePreparations = sqliteTable(
  "worktree_preparations",
  {
    conversationId: text("conversation_id")
      .primaryKey()
      .references(() => conversations.id, { onDelete: "cascade" }),
    worktreeId: text("worktree_id").notNull(),
    state: text("state").$type<WorktreePreparationState>().notNull(),
    phase: text("phase").$type<WorktreePreparationPhase>(),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
    error: text("error"),
    notice: text("notice"),
  },
  (table) => [uniqueIndex("worktree_preparations_worktree_id_unique").on(table.worktreeId)],
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    reason: text("reason").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),
    dismissedAt: integer("dismissed_at"),
  },
  (table) => [
    index("notifications_target_kind_target_id_created_at_index").on(
      table.targetKind,
      table.targetId,
      table.createdAt,
    ),
    index("notifications_undismissed_created_at_id_index")
      .on(table.createdAt, table.id)
      .where(sql`${table.dismissedAt} is null`),
  ],
);

export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: text("id").primaryKey(),
  endpoint: text("endpoint").notNull(),
  keys: text("keys", { mode: "json" }).notNull(),
  userAgent: text("user_agent").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
});

export const lessonScans = sqliteTable("lesson_scans", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  throughSeq: integer("through_seq").notNull(),
  scannedAt: integer("scanned_at").notNull(),
});

export const lessonFailures = sqliteTable("lesson_failures", {
  conversationId: text("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  failures: integer("failures").notNull(),
  gaveUpAt: integer("gave_up_at"),
  lastKind: text("last_kind").$type<LessonFailureKind>().notNull(),
  lastDetail: text("last_detail").notNull(),
  lastStopReason: text("last_stop_reason").$type<CompletionFinishReason>(),
  lastOutputTokens: integer("last_output_tokens"),
  lastTextLength: integer("last_text_length"),
  lastAttempts: integer("last_attempts").notNull(),
  lastDurationMs: integer("last_duration_ms").notNull(),
  lastSeq: integer("last_seq").notNull(),
  lastFailedAt: integer("last_failed_at").notNull(),
});

const lessonFields = () => ({
  kind: text("kind").$type<LessonFields["kind"]>().notNull(),
  statement: text("statement").notNull(),
  appliesWhen: text("applies_when").notNull(),
  ruleStatus: text("rule_status").$type<LessonFields["ruleStatus"]>().notNull(),
  direction: text("direction").$type<LessonFields["direction"]>().notNull(),
  firstFailedStage: text("first_failed_stage").$type<LessonFields["firstFailedStage"]>().notNull(),
  target: text("target").$type<LessonFields["target"]>().notNull(),
});

export const lessons = sqliteTable(
  "lessons",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id"),
    ...lessonFields(),
    strength: text("strength").$type<LessonStrength>().notNull().default("none"),
    appliedAt: integer("applied_at"),
    dismissedAt: integer("dismissed_at"),
    mergedInto: text("merged_into"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("lessons_kind_index").on(table.kind)],
);

export const lessonCandidates = sqliteTable(
  "lesson_candidates",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    projectId: text("project_id").notNull(),
    conversationStartedAt: integer("conversation_started_at").notNull(),
    conversationTitle: text("conversation_title"),
    seqFrom: integer("seq_from").notNull(),
    seqTo: integer("seq_to").notNull(),
    occurredAt: integer("occurred_at").notNull(),
    ...lessonFields(),
    flagged: integer("flagged", { mode: "boolean" }).notNull(),
    urgency: text("urgency").$type<"high" | "normal">().notNull(),
    note: text("note").notNull(),
    agent: text("agent", { mode: "json" }).$type<TurnAgent>(),
    lessonId: text("lesson_id"),
    discardReason: text("discard_reason"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("lesson_candidates_lesson_occurred").on(table.lessonId, table.occurredAt),
    index("lesson_candidates_pending")
      .on(table.kind, table.createdAt)
      .where(sql`${table.lessonId} IS NULL AND ${table.discardReason} IS NULL`),
  ],
);

export const improvements = sqliteTable(
  "improvements",
  {
    id: text("id").primaryKey(),
    source: text("source").$type<ImprovementSource>().notNull().default("lessons"),
    target: text("target").$type<ImprovementTarget>().notNull(),
    projectId: text("project_id"),
    repositoryPath: text("repository_path"),
    defaultBranch: text("default_branch"),
    branch: text("branch"),
    baseCommit: text("base_commit"),
    headCommit: text("head_commit"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    loosensVerification: integer("loosens_verification", { mode: "boolean" }).notNull(),
    justification: text("justification"),
    judgments: text("judgments", { mode: "json" }).$type<ImprovementJudgment[]>(),
    state: text("state").$type<ImprovementState>().notNull(),
    rejectReason: text("reject_reason"),
    appliedCommit: text("applied_commit"),
    appliedAt: integer("applied_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    commitType: text("commit_type").$type<CommitType>().notNull().default("docs"),
    changeType: text("change_type").$type<ChangeType>().notNull().default("behavioral"),
  },
  (table) => [index("improvements_state_created").on(table.state, table.createdAt)],
);

export const improvementLessons = sqliteTable(
  "improvement_lessons",
  {
    improvementId: text("improvement_id")
      .notNull()
      .references(() => improvements.id, { onDelete: "cascade" }),
    lessonId: text("lesson_id")
      .notNull()
      .references(() => lessons.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.improvementId, table.lessonId] }),
    index("improvement_lessons_lesson").on(table.lessonId),
  ],
);

export const improvementItems = sqliteTable(
  "improvement_items",
  {
    id: text("id").primaryKey(),
    improvementId: text("improvement_id")
      .notNull()
      .references(() => improvements.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    before: text("before"),
    after: text("after"),
    replyingSince: integer("replying_since"),
    conflictResolved: integer("conflict_resolved", { mode: "boolean" }).notNull().default(false),
    error: text("error"),
    session: text("session", { mode: "json" }).$type<ImprovementSessionRecord>(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("improvement_items_improvement").on(table.improvementId)],
);

export const improvementComments = sqliteTable(
  "improvement_comments",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => improvementItems.id, { onDelete: "cascade" }),
    author: text("author").$type<CommentAuthor>().notNull(),
    body: text("body").notNull(),
    quote: text("quote", { mode: "json" }).$type<ImprovementQuote>(),
    changedDiff: integer("changed_diff", { mode: "boolean" }).notNull(),
    failed: integer("failed", { mode: "boolean" }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("improvement_comments_item").on(table.itemId)],
);

export const improvementApplyRuns = sqliteTable("improvement_apply_runs", {
  id: text("id").primaryKey(),
  threadId: text("thread_id"),
  state: text("state").$type<"applying" | "done" | "failed">().notNull(),
  itemIds: text("item_ids", { mode: "json" }).$type<string[]>().notNull(),
  failures: text("failures", { mode: "json" }).$type<ImprovementFailure[]>().notNull(),
  appliedCount: integer("applied_count").notNull().default(0),
  session: text("session", { mode: "json" }).$type<ImprovementFailureSessionRecord>(),
  replyingSince: integer("replying_since"),
  createdAt: integer("created_at").notNull(),
  finishedAt: integer("finished_at"),
  closedAt: integer("closed_at"),
});

export const improvementFailureMessages = sqliteTable(
  "improvement_failure_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    author: text("author").$type<CommentAuthor>().notNull(),
    body: text("body").notNull(),
    changedDiff: integer("changed_diff", { mode: "boolean" }).notNull(),
    failed: integer("failed", { mode: "boolean" }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("improvement_failure_messages_thread").on(table.threadId)],
);

export const improvementRoundEvents = sqliteTable(
  "improvement_round_events",
  {
    id: text("id").primaryKey(),
    roundStartedAt: integer("round_started_at").notNull(),
    at: integer("at").notNull(),
    step: text("step").$type<RoundStep>().notNull(),
    kind: text("kind").$type<ImprovementRoundEventKind>().notNull(),
    refId: text("ref_id"),
    subject: text("subject"),
    detail: text("detail"),
    count: integer("count"),
    total: integer("total"),
  },
  (table) => [index("improvement_round_events_round").on(table.roundStartedAt, table.at, table.id)],
);

export const improvementRetryItems = sqliteTable(
  "improvement_retry_items",
  {
    kind: text("kind").$type<"candidate" | "lesson">().notNull(),
    refId: text("ref_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.kind, table.refId] })],
);

export const improvementEvents = sqliteTable(
  "improvement_events",
  {
    id: text("id").primaryKey(),
    improvementId: text("improvement_id")
      .notNull()
      .references(() => improvements.id, { onDelete: "cascade" }),
    at: integer("at").notNull(),
    kind: text("kind").$type<ImprovementEventKind>().notNull(),
    path: text("path"),
    detail: text("detail"),
    count: integer("count"),
    failures: text("failures", { mode: "json" }).$type<ImprovementFailure[]>(),
  },
  (table) => [index("improvement_events_at_id").on(table.at, table.id)],
);

export const imageBlobs = sqliteTable("image_blobs", {
  hash: text("hash").primaryKey(),
  mediaType: text("media_type").notNull(),
  bytes: integer("bytes").notNull(),
  data: blob("data").$type<Buffer>().notNull(),
});

export const conversationImages = sqliteTable(
  "conversation_images",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    imageId: text("image_id").notNull(),
    blobHash: text("blob_hash")
      .notNull()
      .references(() => imageBlobs.hash),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.imageId] }),
    index("conversation_images_blob_hash_index").on(table.blobHash),
  ],
);

export const imeLearning = sqliteTable("ime_learning", {
  name: text("name").primaryKey(),
  content: blob("content").$type<Buffer>().notNull(),
});

export const scheduledTasks = sqliteTable(
  "scheduled_tasks",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    timing: text("timing", { mode: "json" }).$type<StoredTiming>().notNull(),
    targetKind: text("target_kind").$type<TargetKind>().notNull(),
    targetConversationId: text("target_conversation_id"),
    targetProjectId: text("target_project_id"),
    agent: text("agent").$type<Agent | null>(),
    apiProvider: text("api_provider").$type<ApiProvider | null>(),
    model: text("model"),
    status: text("status").$type<TaskStatus>().notNull(),
    nextRunAt: integer("next_run_at"),
    revision: integer("revision").notNull(),
    lastDeliveredAt: integer("last_delivered_at"),
    lastOccurrenceAt: integer("last_occurrence_at"),
    lastDeliveryConversationId: text("last_delivery_conversation_id"),
    lastError: text("last_error"),
    historyPruned: integer("history_pruned", { mode: "boolean" }).notNull().default(false),
    editConversationId: text("edit_conversation_id"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("scheduled_tasks_status_next_run_at_index").on(table.status, table.nextRunAt),
    index("scheduled_tasks_target_conversation_id_index").on(table.targetConversationId),
    index("scheduled_tasks_last_delivery_conversation_id_index").on(
      table.lastDeliveryConversationId,
    ),
    index("scheduled_tasks_edit_conversation_id_index").on(table.editConversationId),
  ],
);

export const scheduledTaskDeliveries = sqliteTable(
  "scheduled_task_deliveries",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    taskId: text("task_id")
      .notNull()
      .references(() => scheduledTasks.id, { onDelete: "cascade" }),
    occurrenceAt: integer("occurrence_at").notNull(),
    deliveredAt: integer("delivered_at").notNull(),
    conversationId: text("conversation_id").notNull(),
    prompt: text("prompt").notNull(),
  },
  (table) => [index("scheduled_task_deliveries_task_id_seq_index").on(table.taskId, table.seq)],
);

export const scheduledTaskInvolvements = sqliteTable(
  "scheduled_task_involvements",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => scheduledTasks.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.conversationId] }),
    index("scheduled_task_involvements_conversation_id_task_id_index").on(
      table.conversationId,
      table.taskId,
    ),
  ],
);

export const scheduledTaskWorktreeReservations = sqliteTable(
  "scheduled_task_worktree_reservations",
  {
    taskId: text("task_id")
      .primaryKey()
      .references(() => scheduledTasks.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    worktreeId: text("worktree_id").notNull(),
    creation: text("creation", { mode: "json" })
      .$type<{
        directory: string;
        startCommit: string;
        lockReason?: string;
        checkout?: string;
      }>()
      .notNull(),
    notice: text("notice"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("scheduled_task_worktree_reservations_worktree_id_unique").on(table.worktreeId),
  ],
);

export type ImprovementSkipReasonRow = ImprovementSkipReason;
