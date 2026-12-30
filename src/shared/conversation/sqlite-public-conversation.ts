import type Database from "better-sqlite3";
import type { PublicConversation } from "./api";
import { agentSwitchBlocked } from "./agent-switch";
import {
  defaultModelFor,
  effectiveApiProvider,
  resolveProjectAgent,
  resolveDefaultAgent,
  type Agent,
  type ApiProvider,
} from "../agent";
import { defaultAgentRead } from "../settings/default-agent";
import { conversationEndedSql } from "../activity/stage-sql";

export function readPublicConversation(
  sqlite: Database.Database,
  id: string,
  liveWork = false,
): PublicConversation | null {
  const row = sqlite
    .prepare(
      `SELECT c.id,c.project_id AS projectId,COALESCE(p.name,'') AS projectName,c.kind,c.parent_conversation_id AS parentConversationId,COALESCE(c.title,'新しい会話') AS title,c.agent,c.api_provider AS apiProvider,c.model_override AS modelOverride,c.cwd,c.worktree_id AS worktreeId,w.path AS worktreePath,w.branch AS worktreeBranch,c.run_state AS runState,c.stop_reason AS stopReason,c.resets_at AS resetsAt,c.last_seq AS lastSeq,c.last_read_seq AS lastReadSeq,c.last_position AS lastPosition,c.closed_at AS closedAt,${conversationEndedSql("c")} AS ended,(SELECT CASE WHEN e.type='user_message' THEN json_extract(e.payload,'$.origin') ELSE NULL END FROM conversation_events e WHERE e.conversation_id=c.id ORDER BY e.seq LIMIT 1) AS firstEventOrigin,COALESCE((SELECT MAX(e.seq) FROM conversation_events e WHERE e.conversation_id=c.id AND e.type IN ('agent_changed','api_provider_changed','model_changed')),0) AS agentRevision,p.removed_at IS NOT NULL AS projectRemoved,c.background_tasks AS backgroundTasks,c.background_wait IS NOT NULL AS backgroundWait, EXISTS (SELECT 1 FROM queued_instructions q WHERE q.conversation_id=c.id AND (q.origin IS NULL OR q.origin NOT IN ('child_merged', 'command_stopped', 'schedule', 'implementation'))) AS queued FROM conversations c LEFT JOIN projects p ON p.id=c.project_id LEFT JOIN worktrees w ON w.id=c.worktree_id WHERE c.id=?`,
    )
    .get(id) as
    | (Omit<PublicConversation, "worktree" | "agentSwitchBlocked" | "ended"> & {
        projectRemoved: number;
        backgroundTasks: number;
        backgroundWait: number;
        queued: number;
        worktreeId: string | null;
        worktreePath: string | null;
        worktreeBranch: string | null;
        ended: number;
      })
    | undefined;
  if (!row) return null;
  const {
    worktreeId,
    worktreePath,
    worktreeBranch,
    projectRemoved,
    ended,
    backgroundTasks,
    backgroundWait,
    queued,
    ...conversation
  } = row;
  const project = sqlite
    .prepare(
      "SELECT agent, api_provider AS apiProvider, model, model_api_provider AS modelApiProvider FROM projects WHERE id=?",
    )
    .get(conversation.projectId) as
    | {
        agent: Agent | null;
        apiProvider: ApiProvider | null;
        model: string | null;
        modelApiProvider: ApiProvider | null;
      }
    | undefined;
  const settingRows = sqlite
    .prepare(
      "SELECT key, value FROM settings WHERE key IN ('default_agent','default_api_provider','default_model')",
    )
    .all() as { key: string; value: string }[];
  const defaults = resolveDefaultAgent(
    defaultAgentRead(
      new Map(settingRows.map((row) => [row.key, JSON.parse(row.value) as unknown])),
    ),
  );
  const projectResolved = project
    ? resolveProjectAgent(
        {
          agent: project.agent,
          apiProvider: project.apiProvider,
          model: project.model,
          modelApiProvider: project.modelApiProvider,
        },
        defaults,
      )
    : defaults;
  const effectiveProvider = effectiveApiProvider(conversation.agent, conversation.apiProvider);
  const sameGroup =
    projectResolved.agent === conversation.agent &&
    projectResolved.apiProvider === effectiveProvider;
  const inheritedModel = sameGroup
    ? projectResolved.model
    : defaultModelFor(conversation.agent, effectiveProvider);
  const modelOverride = (conversation as { modelOverride?: string | null }).modelOverride ?? null;
  return {
    ...conversation,
    modelOverride,
    resolvedModel: modelOverride ?? inheritedModel,
    inheritedModel,
    inheritsProjectModel: sameGroup,
    agentSwitchBlocked: agentSwitchBlocked({
      ...conversation,
      ended: ended === 1,
      backgroundTasks,
      liveWork: liveWork || Boolean(backgroundWait),
      projectRemoved: Boolean(projectRemoved),
      queued: Boolean(queued),
    }),
    ended: ended === 1,
    worktree:
      worktreeId && worktreePath && worktreeBranch
        ? { id: worktreeId, name: worktreePath.split("/").at(-1)!, branch: worktreeBranch }
        : null,
  };
}
