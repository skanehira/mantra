import type Database from "better-sqlite3";
import {
  decideConversationStage,
  developerMessageOrigins,
  type ConversationStage,
  type ConversationStageEventStage,
} from "../../../../shared/activity/stage";
import { formatAnswerMessage } from "../../../../shared/conversation/answers";
import { eventSchema } from "../../../../shared/events";
import {
  designSkillFromMessage,
  designSkillFromSkillTool,
  type DesignSkill,
} from "../domain/implementation-request";
import type { DesignCompletionRow, ImplementationStore } from "../usecase/start-implementation";

type RawRow = {
  sourceId: string;
  approvalSeq: number;
  requestHash: string;
  mode: "design_only" | "implement";
  completedAt: number | null;
};

export function createImplementationStore(sqlite: Database.Database): ImplementationStore {
  const readRow = (sourceId: string, approvalSeq: number): DesignCompletionRow | null => {
    const row = sqlite
      .prepare(
        `SELECT source_id AS sourceId, approval_seq AS approvalSeq, request_hash AS requestHash,
                mode, completed_at AS completedAt
         FROM design_completions WHERE source_id = ? AND approval_seq = ?`,
      )
      .get(sourceId, approvalSeq) as RawRow | undefined;
    return row ?? null;
  };
  const recordStageIfChanged = (
    conversationId: string,
    trigger: "report" | "pull_request" | "reopen",
    at: number,
  ) => {
    const conversation = sqlite
      .prepare(
        `SELECT kind, stage, stage_changed_at AS stageChangedAt,
                stage_manual AS stageManual
         FROM conversations WHERE id = ?`,
      )
      .get(conversationId) as
      | {
          kind: string;
          stage: ConversationStage | null;
          stageChangedAt: number | null;
          stageManual: number;
        }
      | undefined;
    if (!conversation) return;
    const pullRequests = (
      sqlite
        .prepare(
          "SELECT state, merged_at AS mergedAt FROM conversation_pull_requests WHERE conversation_id = ?",
        )
        .all(conversationId) as { state: string | null; mergedAt: number | null }[]
    ).map((pr) => ({
      number: 0,
      state: pr.state,
      isDraft: false,
      reviewDecision: "",
      reviewRequested: false,
      checks: null,
      mergedAt: pr.mergedAt,
      fetchError: "",
    }));
    const events = sqlite
      .prepare(
        "SELECT stage, at FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
      )
      .all(conversationId) as { stage: ConversationStageEventStage; at: number }[];
    const decided = decideConversationStage({
      conversation: {
        kind: conversation.kind,
        stage: conversation.stage,
        stageChangedAt: conversation.stageChangedAt,
        stageManual: conversation.stageManual === 1,
      },
      pullRequests,
    });
    const last = events.at(-1)?.stage ?? null;
    if ((last ?? "reply") === decided.stage) return;
    const next = sqlite
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM conversation_stage_events WHERE conversation_id = ?",
      )
      .get(conversationId) as { seq: number };
    sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(conversationId, next.seq, decided.stage, trigger, at);
  };
  const markDesignCompleted = (sourceId: string, at: number) => {
    sqlite
      .prepare(
        "UPDATE conversations SET stage = 'design_completed', stage_changed_at = ?, stage_manual = 0 WHERE id = ?",
      )
      .run(at, sourceId);
    sqlite
      .prepare(
        "DELETE FROM conversation_merge_approvals WHERE conversation_id = ? AND merged_at IS NULL",
      )
      .run(sourceId);
    recordStageIfChanged(sourceId, "report", at);
  };
  return {
    transaction: <T>(fn: () => T): T => sqlite.transaction(fn).immediate(),
    get: readRow,
    approval(sourceId, seq) {
      const row = sqlite
        .prepare(
          `SELECT e.type AS type, e.payload AS payload,
                  CASE WHEN e.type='answer' THEN (
                    SELECT q.payload FROM conversation_events q
                    WHERE q.conversation_id=e.conversation_id AND q.type='question' AND q.seq<e.seq
                      AND json_extract(q.payload,'$.request_id')=json_extract(e.payload,'$.request_id')
                    ORDER BY q.seq DESC LIMIT 1
                  ) END AS question
           FROM conversation_events e
           WHERE e.conversation_id = ? AND e.seq = ?
             AND ((
               (e.type='user_message'
                 AND json_extract(e.payload,'$.origin') IN (${developerMessageOrigins.map(() => "?").join(",")}))
               OR (e.type='answer' AND json_extract(e.payload,'$.as_message')=0)
             ))
             AND ((
               SELECT MAX(edge.seq) FROM conversation_events edge
               WHERE edge.conversation_id=e.conversation_id AND edge.seq<=e.seq
                 AND edge.type IN ('user_message','turn_end','agent_changed','stopped','retracted')
             ) IN (
               SELECT json_extract(r.payload,'$.seq') FROM conversation_events r
               WHERE r.conversation_id=e.conversation_id AND r.type='retracted'
             )) IS NOT TRUE`,
        )
        .get(sourceId, seq, ...developerMessageOrigins) as
        | { type: "user_message" | "answer"; payload: string; question: string | null }
        | undefined;
      if (!row) return null;
      if (row.type === "user_message") {
        const parsed = eventSchema.safeParse({ type: row.type, payload: JSON.parse(row.payload) });
        if (!parsed.success || parsed.data.type !== "user_message") return null;
        return { text: parsed.data.payload.text };
      }
      if (row.question === null) return null;
      const question = eventSchema.safeParse({
        type: "question",
        payload: JSON.parse(row.question),
      });
      const answer = eventSchema.safeParse({ type: "answer", payload: JSON.parse(row.payload) });
      if (!question.success || question.data.type !== "question") return null;
      if (!answer.success || answer.data.type !== "answer") return null;
      return {
        text: formatAnswerMessage(question.data.payload, answer.data.payload.answers),
      };
    },
    designSkill(sourceId) {
      const retracted = new Set<number>();
      for (const row of sqlite
        .prepare(
          "SELECT payload FROM conversation_events WHERE conversation_id = ? AND type = 'retracted'",
        )
        .all(sourceId) as { payload: string }[]) {
        try {
          const payload = JSON.parse(row.payload) as { seq?: unknown };
          if (typeof payload.seq === "number") retracted.add(payload.seq);
        } catch {
          continue;
        }
      }
      const rows = sqlite
        .prepare(
          "SELECT seq, type, payload FROM conversation_events WHERE conversation_id = ? AND type IN ('user_message', 'tool_use') ORDER BY seq",
        )
        .all(sourceId) as { seq: number; type: string; payload: string }[];
      let skill: DesignSkill | null = null;
      for (const row of rows) {
        try {
          const payload = JSON.parse(row.payload) as Record<string, unknown>;
          if (row.type === "user_message") {
            if (retracted.has(row.seq)) continue;
            if (typeof payload.text !== "string") continue;
            const found = designSkillFromMessage(payload.text);
            if (found) skill = found;
            continue;
          }
          if (payload.name !== "Skill") continue;
          if (payload.parent_tool_use_id != null) continue;
          const input = payload.input;
          if (typeof input !== "object" || input === null) continue;
          const found = designSkillFromSkillTool((input as { skill?: unknown }).skill);
          if (found) skill = found;
        } catch {
          continue;
        }
      }
      return skill;
    },
    project(id) {
      const row = sqlite
        .prepare(
          "SELECT id, path, default_branch AS defaultBranch, removed_at AS removedAt FROM projects WHERE id = ?",
        )
        .get(id) as
        | { id: string; path: string; defaultBranch: string; removedAt: number | null }
        | undefined;
      return row
        ? {
            id: row.id,
            path: row.path,
            defaultBranch: row.defaultBranch,
            removed: row.removedAt !== null,
          }
        : null;
    },
    worktree(id) {
      const row = sqlite
        .prepare(
          "SELECT id, project_id AS projectId, path, branch, origin, removed_at AS removedAt FROM worktrees WHERE id = ?",
        )
        .get(id) as
        | {
            id: string;
            projectId: string;
            path: string;
            branch: string;
            origin: "user" | "flow";
            removedAt: number | null;
          }
        | undefined;
      return row ?? null;
    },
    queuedCount(conversationId) {
      const row = sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM queued_instructions WHERE conversation_id = ? AND (origin IS NULL OR origin NOT IN ('child_merged', 'command_stopped', 'schedule'))",
        )
        .get(conversationId) as { count: number };
      return row.count;
    },
    writeDesignOnly(input) {
      sqlite
        .prepare(
          `INSERT INTO design_completions
             (source_id, approval_seq, request_hash, mode, completed_at)
           VALUES (?, ?, ?, 'design_only', ?)`,
        )
        .run(input.sourceId, input.approvalSeq, input.requestHash, input.now);
      markDesignCompleted(input.sourceId, input.now);
    },
    completeImplement(input) {
      sqlite
        .prepare(
          `INSERT INTO design_completions
             (source_id, approval_seq, request_hash, mode, completed_at)
           VALUES (?, ?, ?, 'implement', ?)`,
        )
        .run(input.sourceId, input.approvalSeq, input.requestHash, input.now);
      sqlite
        .prepare(
          `INSERT INTO queued_instructions
             (id, conversation_id, text, images, position, client_id, created_at, origin)
           VALUES (?, ?, ?, '[]',
             (SELECT COALESCE(MAX(position), 0) + 1 FROM queued_instructions WHERE conversation_id = ?),
             NULL, ?, 'implementation')`,
        )
        .run(input.queuedId, input.sourceId, input.text, input.sourceId, input.now);
      sqlite
        .prepare(
          "UPDATE conversations SET stage = 'implement', stage_changed_at = ?, stage_manual = 0 WHERE id = ?",
        )
        .run(input.now, input.sourceId);
      sqlite
        .prepare(
          "DELETE FROM conversation_merge_approvals WHERE conversation_id = ? AND merged_at IS NULL",
        )
        .run(input.sourceId);
      sqlite
        .prepare("DELETE FROM conversation_merge_queue WHERE conversation_id = ?")
        .run(input.sourceId);
      recordStageIfChanged(input.sourceId, "report", input.now);
    },
  };
}
