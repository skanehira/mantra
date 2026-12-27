import { backgroundWaitSchema } from "../../../../shared/activity/background-wait";
import { publicAnswers, sameAnswers } from "../../../../shared/conversation/answers";
import { readDraft, writeDraft } from "../../../../shared/conversation/sqlite-draft";
import type Database from "better-sqlite3";
import {
  readAgentRevision,
  readAgentSwitchPreview,
} from "../../../../shared/conversation/sqlite-agent-switch";
import { readPublicConversation } from "../../../../shared/conversation/sqlite-public-conversation";
import {
  hasQuestionBefore,
  wasQuestionSuperseded,
} from "../../../../shared/conversation/sqlite-question";
import { eventSchema } from "../../../../shared/events";
import { decompressEventContent } from "../../../../shared/conversation/event-storage";
import { answersSchema } from "../../../../shared/events";
import {
  queueDeliveryContextSchema,
  type PendingAnswers,
} from "../../../../shared/conversation/api";
import type { ConversationRepository, PendingAnswerDraft } from "../domain/ports";
import {
  decideConversationStage,
  type ConversationStage,
  type ConversationStatus,
} from "../../../../shared/activity/stage";
import {
  conversationStatusLineSchema,
  emptyConversationStatusLine,
} from "../../../../shared/status-line";
import type { QueueItem } from "../domain/message-port";
import { createMessageRetractionReads } from "./message-repository";
import { commentsFromAnchors, timelineAnchorSchema } from "../../../../shared/progress/draft";
import { timelineInputCommentSchema } from "../../../../shared/progress/schema";
import { mergeStatusFromRow, type MergePhase } from "../../../../shared/conversation/merge-status";
import { prMergeStatusFromRow } from "../../../../shared/conversation/pr-merge-status";
import {
  frequencyLabel,
  publicTiming,
  storedTimingSchema,
} from "../../../../shared/schedule/timing";
import { sortSummaries, type ScheduleTaskSummary } from "../../../../shared/schedule/task";
export function createConversationRepository(sqlite: Database.Database): ConversationRepository {
  const secretDrafts = new Map<string, PendingAnswerDraft>();
  const discardSecretAnswersBefore = (id: string, agentRevision: number) => {
    const draft = secretDrafts.get(id);
    if (draft && draft.questionSeq < agentRevision) secretDrafts.delete(id);
  };
  const queue = (id: string): QueueItem[] =>
    (
      sqlite
        .prepare(
          "SELECT id,text,images,position,stock_item_id AS stockItemId,client_id AS clientId,created_at AS createdAt,timeline_comments AS comments,timeline_anchors AS anchors,delivery_context AS deliveryContext FROM queued_instructions WHERE conversation_id=? AND (origin IS NULL OR origin NOT IN ('child_merged', 'command_stopped', 'schedule')) ORDER BY position,rowid",
        )
        .all(id) as (Omit<QueueItem, "images" | "deliveryContext"> & {
        images: string;
        comments: string | null;
        anchors: string | null;
        deliveryContext: string | null;
      })[]
    ).map(({ images, comments, anchors, deliveryContext, ...row }) => ({
      ...row,
      images: JSON.parse(images) as string[],
      ...(deliveryContext === null
        ? {}
        : {
            deliveryContext: queueDeliveryContextSchema.parse(JSON.parse(deliveryContext)),
          }),
      ...(anchors === null
        ? {}
        : { timeline_anchors: timelineAnchorSchema.array().parse(JSON.parse(anchors)) }),
      ...(comments === null
        ? {}
        : { timeline_comments: timelineInputCommentSchema.array().parse(JSON.parse(comments)) }),
    }));
  const toolResultContent: ConversationRepository["toolResultContent"] = (id, seq) => {
    const row = sqlite
      .prepare(
        "SELECT payload, content_z AS contentZ FROM conversation_events WHERE conversation_id=? AND seq=? AND type='tool_result'",
      )
      .get(id, seq) as { payload: string; contentZ: Buffer | null } | undefined;
    if (!row) return null;
    if (row.contentZ && row.contentZ.length > 0) return decompressEventContent(row.contentZ);
    try {
      const payload = JSON.parse(row.payload) as { content?: unknown };
      return typeof payload.content === "string" ? payload.content : "";
    } catch {
      return null;
    }
  };
  const events: ConversationRepository["events"] = (id, after = 0, limit = 2001) =>
    (
      sqlite
        .prepare(
          "SELECT seq,type,payload,sdk_uuid AS sdkUuid,created_at AS createdAt FROM conversation_events WHERE conversation_id=? AND seq>? ORDER BY seq LIMIT ?",
        )
        .all(id, after, limit) as {
        seq: number;
        type: string;
        payload: string;
        sdkUuid: string | null;
        createdAt: number;
      }[]
    ).map((row) => ({
      ...eventSchema.parse({
        type: row.type,
        payload: JSON.parse(row.payload),
        sdkUuid: row.sdkUuid,
      }),
      conversationId: id,
      seq: row.seq,
      createdAt: row.createdAt,
    }));
  return {
    ...createMessageRetractionReads(sqlite),
    transaction: (operation) => sqlite.transaction(operation).immediate(),
    project: (id) =>
      (sqlite.prepare("SELECT id,path FROM projects WHERE id=? AND removed_at IS NULL").get(id) as
        | { id: string; path: string }
        | undefined) ?? null,
    readSnapshot: (operation) => sqlite.transaction(operation).deferred(),
    conversation: (id) => readPublicConversation(sqlite, id),
    agentSwitchPreview: (id, lastSeq) => readAgentSwitchPreview(sqlite, id, lastSeq),
    draft: (id) => readDraft(sqlite, id),
    writeDraft: (id, draft) => writeDraft(sqlite, id, draft),
    queue,
    editQueue: (id, itemId, input, context) => {
      const anchors = input.timeline_anchors;
      const images = JSON.stringify(input.images);
      const delivery = context ? JSON.stringify(context) : null;
      const result =
        anchors === undefined
          ? sqlite
              .prepare(
                "UPDATE queued_instructions SET text=?,images=?,timeline_anchors=CASE WHEN text=? THEN timeline_anchors ELSE NULL END,delivery_context=COALESCE(?,delivery_context) WHERE conversation_id=? AND id=?",
              )
              .run(input.text, images, input.text, delivery, id, itemId)
          : sqlite
              .prepare(
                "UPDATE queued_instructions SET text=?,images=?,timeline_anchors=?,timeline_comments=?,delivery_context=COALESCE(?,delivery_context) WHERE conversation_id=? AND id=?",
              )
              .run(
                input.text,
                images,
                JSON.stringify(anchors),
                JSON.stringify(commentsFromAnchors(input.text, anchors)),
                delivery,
                id,
                itemId,
              );
      return result.changes ? (queue(id).find((item) => item.id === itemId) ?? null) : null;
    },
    removeQueue: (id, itemId) => {
      const item = queue(id).find((entry) => entry.id === itemId);
      if (!item) return null;
      sqlite
        .prepare("DELETE FROM queued_instructions WHERE conversation_id=? AND id=?")
        .run(id, itemId);
      return item;
    },
    returnStock: (id) => {
      sqlite
        .prepare(
          "UPDATE stock_items SET state='stocked',sent_at=NULL,sent_seq=NULL WHERE id=? AND state='sent' AND sent_seq IS NULL",
        )
        .run(id);
    },
    events,
    toolResultContent,
    latestPermissionRequest: (id) => {
      const row = sqlite
        .prepare(
          "SELECT seq,payload FROM conversation_events WHERE conversation_id=? AND type='permission_request' ORDER BY seq DESC LIMIT 1",
        )
        .get(id) as { seq: number; payload: string } | undefined;
      if (!row) return null;
      const event = eventSchema.parse({
        type: "permission_request",
        payload: JSON.parse(row.payload),
      });
      return event.type === "permission_request" ? { seq: row.seq, payload: event.payload } : null;
    },
    unansweredQuestion: (id) => {
      const row = sqlite
        .prepare(
          "SELECT MAX(seq) AS seq FROM questions WHERE conversation_id=? AND kind='choice' AND answered=0",
        )
        .get(id) as { seq: number | null };
      if (row.seq === null || wasQuestionSuperseded(sqlite, id, row.seq)) return null;
      const event = events(id, row.seq - 1, 1)[0];
      return event?.type === "question" ? event : null;
    },
    hasQuestionBefore: (id, beforeSeq) => hasQuestionBefore(sqlite, id, beforeSeq),
    backgroundWait: (id) => {
      const row = sqlite
        .prepare("SELECT background_wait AS wait FROM conversations WHERE id=?")
        .get(id) as { wait: string | null } | undefined;
      return row?.wait ? backgroundWaitSchema.parse(JSON.parse(row.wait)) : null;
    },
    pendingAnswers: (id) => {
      const row = sqlite
        .prepare(
          "SELECT question_seq AS questionSeq,answers,revision FROM pending_answers WHERE conversation_id=? ORDER BY question_seq DESC LIMIT 1",
        )
        .get(id) as { questionSeq: number; answers: string; revision: number } | undefined;
      if (!row || wasQuestionSuperseded(sqlite, id, row.questionSeq)) {
        secretDrafts.delete(id);
        return null;
      }
      const secrets = secretDrafts.get(id);
      return {
        questionSeq: row.questionSeq,
        revision: row.revision,
        answers: {
          ...answersSchema.parse(JSON.parse(row.answers)),
          ...(secrets?.questionSeq === row.questionSeq && secrets.revision === row.revision
            ? secrets.answers
            : {}),
        },
      };
    },
    statusLine: (id) => {
      const row = sqlite
        .prepare(
          "SELECT status_line AS value, session_id AS sessionId FROM conversations WHERE id=?",
        )
        .get(id) as { value: string | null; sessionId: string | null } | undefined;
      const parsed = row?.value
        ? conversationStatusLineSchema.safeParse(JSON.parse(row.value))
        : undefined;
      const { contextModel: _, ...line } = parsed?.success
        ? parsed.data
        : emptyConversationStatusLine;
      return { ...line, sessionId: row?.sessionId ?? null };
    },
    saveAnswers: (id, pending: PendingAnswers, now, secret) => {
      const stored = publicAnswers(pending.answers, secret);
      const current = sqlite
        .prepare(
          "SELECT answers,revision FROM pending_answers WHERE conversation_id=? AND question_seq=?",
        )
        .get(id, pending.questionSeq) as { answers: string; revision: number } | undefined;
      const secrets = secretDrafts.get(id);
      const previous =
        secrets?.questionSeq === pending.questionSeq && secrets.revision === current?.revision
          ? secrets.answers
          : undefined;
      const privateAnswers = Object.fromEntries(
        Object.entries(pending.answers).filter(([index]) => !Object.hasOwn(stored, index)),
      );
      if (
        current &&
        sameAnswers(answersSchema.parse(JSON.parse(current.answers)), stored) &&
        (!secret?.length || (previous && sameAnswers(previous, privateAnswers)))
      )
        return;
      const { revision } = sqlite
        .prepare(
          "INSERT INTO pending_answers (conversation_id,question_seq,answers,updated_at) VALUES (?,?,?,?) ON CONFLICT(conversation_id,question_seq) DO UPDATE SET answers=excluded.answers,updated_at=excluded.updated_at,revision=pending_answers.revision+1 RETURNING revision",
        )
        .get(id, pending.questionSeq, JSON.stringify(stored), now) as { revision: number };
      if (secret?.length)
        secretDrafts.set(id, {
          questionSeq: pending.questionSeq,
          revision,
          answers: privateAnswers,
        });
      else secretDrafts.delete(id);
    },
    discardSecretAnswersBefore,
    reconcileSecretAnswers: (id) => {
      const ids = id === undefined ? secretDrafts.keys() : [id];
      for (const id of ids)
        if (secretDrafts.has(id)) discardSecretAnswersBefore(id, readAgentRevision(sqlite, id));
    },
    discardSecretAnswers: (id, questionSeq) => {
      if (secretDrafts.get(id)?.questionSeq === questionSeq) secretDrafts.delete(id);
    },
    reopen: (id) => {
      const row = sqlite
        .prepare(
          "SELECT parent_conversation_id AS parent FROM conversations WHERE id=? AND kind='thread'",
        )
        .get(id) as { parent: string | null } | undefined;
      const reopened: string[] = [];
      const stageCleared: string[] = [];
      const queueChanged: string[] = [];
      for (const target of [id, ...(row?.parent ? [row.parent] : [])]) {
        const before = sqlite
          .prepare(
            "SELECT stage FROM conversations WHERE id=? AND closed_at IS NOT NULL AND stage IS NOT NULL AND (stage_changed_at IS NULL OR stage_changed_at <= closed_at)",
          )
          .get(target) as { stage: string } | undefined;
        if (
          sqlite
            .prepare(
              "UPDATE conversations SET stage=NULL, stage_changed_at=NULL, stage_manual=0 WHERE id=? AND closed_at IS NOT NULL AND stage IS NOT NULL AND (stage_changed_at IS NULL OR stage_changed_at <= closed_at)",
            )
            .run(target).changes
        ) {
          stageCleared.push(target);
          if (before?.stage === "merge_approval") {
            sqlite
              .prepare(
                "DELETE FROM conversation_merge_approvals WHERE conversation_id=? AND merged_at IS NULL",
              )
              .run(target);
            if (
              sqlite
                .prepare("DELETE FROM conversation_merge_queue WHERE conversation_id=?")
                .run(target).changes > 0
            ) {
              const project = sqlite
                .prepare("SELECT project_id AS projectId FROM conversations WHERE id=?")
                .get(target) as { projectId: string } | undefined;
              if (project)
                for (const other of sqlite
                  .prepare(
                    `SELECT q.conversation_id AS id FROM conversation_merge_queue q
                     JOIN conversations c ON c.id = q.conversation_id
                     WHERE c.project_id = ? AND q.queued_at IS NOT NULL AND q.conversation_id <> ?
                     ORDER BY q.queued_at, q.rowid`,
                  )
                  .all(project.projectId, target) as { id: string }[])
                  queueChanged.push(other.id);
            }
          }
        }
        if (
          sqlite
            .prepare("UPDATE conversations SET closed_at=NULL WHERE id=? AND closed_at IS NOT NULL")
            .run(target).changes
        ) {
          reopened.push(target);
          sqlite.prepare("DELETE FROM conversation_pr_merges WHERE conversation_id=?").run(target);
        }
      }
      return { reopened, stageCleared, queueChanged };
    },
    pullRequestState: (id) =>
      sqlite
        .prepare(
          "SELECT state, merged_at AS mergedAt FROM conversation_pull_requests WHERE conversation_id = ? ORDER BY number, url",
        )
        .all(id) as { state: string | null; mergedAt: number | null }[],
    stageEvents: (id) =>
      sqlite
        .prepare(
          "SELECT stage, at FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
        )
        .all(id) as { stage: string; at: number }[],
    currentStage: (id) => {
      const row = sqlite
        .prepare(
          "SELECT kind, stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual, closed_at AS closedAt FROM conversations WHERE id = ?",
        )
        .get(id) as
        | {
            kind: string;
            stage: ConversationStage | null;
            stageChangedAt: number | null;
            stageManual: number;
            closedAt: number | null;
          }
        | undefined;
      if (!row || row.kind !== "chat") return null;
      const pullRequests = (
        sqlite
          .prepare(
            "SELECT state, merged_at AS mergedAt FROM conversation_pull_requests WHERE conversation_id = ? ORDER BY number, url",
          )
          .all(id) as { state: string | null; mergedAt: number | null }[]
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
      return decideConversationStage({
        conversation: {
          kind: row.kind,
          stage: row.stage,
          stageChangedAt: row.stageChangedAt,
          closedAt: row.closedAt,
          stageManual: row.stageManual === 1,
        },
        pullRequests,
      }).stage;
    },
    mergeStatus: (id) => {
      const row = sqlite
        .prepare(
          `SELECT merging_started_at AS mergingStartedAt, merged_at AS mergedAt,
                  merge_phase AS mergePhase, merge_issue AS mergeIssue, merge_error AS mergeError,
                  merge_failed_issues AS mergeFailedIssues
           FROM conversation_merge_approvals WHERE conversation_id = ?`,
        )
        .get(id) as
        | {
            mergingStartedAt: number | null;
            mergedAt: number | null;
            mergePhase: MergePhase | null;
            mergeIssue: number | null;
            mergeError: string | null;
            mergeFailedIssues: string | null;
          }
        | undefined;
      if (!row) return null;
      const queued = sqlite
        .prepare(
          "SELECT queued_at AS queuedAt FROM conversation_merge_queue WHERE conversation_id = ?",
        )
        .get(id) as { queuedAt: number | null } | undefined;
      let position: number | null = null;
      if (queued?.queuedAt != null) {
        const project = sqlite
          .prepare("SELECT project_id AS projectId FROM conversations WHERE id = ?")
          .get(id) as { projectId: string } | undefined;
        if (project) {
          const ids = (
            sqlite
              .prepare(
                `SELECT q.conversation_id AS id FROM conversation_merge_queue q
                 JOIN conversations c ON c.id = q.conversation_id
                 WHERE c.project_id = ? AND q.queued_at IS NOT NULL
                 ORDER BY q.queued_at ASC, q.rowid ASC`,
              )
              .all(project.projectId) as { id: string }[]
          ).map((entry) => entry.id);
          const index = ids.indexOf(id);
          if (index >= 0) position = index + 1;
        }
      }
      const { mergeFailedIssues, ...rest } = row;
      return mergeStatusFromRow(
        {
          ...rest,
          mergeFailedIssues:
            mergeFailedIssues === null ? [] : (JSON.parse(mergeFailedIssues) as number[]),
        },
        position,
      );
    },
    prMergeStatus: (id) => {
      const row = sqlite
        .prepare(
          `SELECT conversation_id AS conversationId, url, number, state,
                  waiting_kind AS waitingKind, reason, auto_fixes AS autoFixes,
                  fix_head_commit AS fixHeadCommit, ci_since AS ciSince, created_at AS createdAt
           FROM conversation_pr_merges WHERE conversation_id = ?`,
        )
        .get(id) as
        | {
            conversationId: string;
            url: string | null;
            number: number | null;
            state: "creating" | "waiting_ci" | "fixing" | "merging" | "waiting_human";
            waitingKind: string | null;
            reason: string | null;
            autoFixes: number;
            fixHeadCommit: string | null;
            ciSince: number | null;
            createdAt: number;
          }
        | undefined;
      if (!row) return null;
      const pr = row.url
        ? (sqlite
            .prepare(
              "SELECT mergeable, checks FROM conversation_pull_requests WHERE conversation_id = ? AND url = ?",
            )
            .get(id, row.url) as { mergeable: string | null; checks: string | null } | undefined)
        : undefined;
      return prMergeStatusFromRow(row as never, pr ?? null);
    },
    relatedConversations: (id) => {
      const source = sqlite
        .prepare("SELECT project_id AS projectId FROM conversations WHERE id = ?")
        .get(id) as { projectId: string } | undefined;
      if (!source) return [];
      const asDesign = sqlite
        .prepare(
          `SELECT target.id AS id, COALESCE(target.title, '') AS title, dc.source_seq AS anchorSeq
           FROM design_completions dc JOIN conversations target ON target.id = dc.target_id
           WHERE dc.source_id = ? AND dc.target_id IS NOT NULL AND dc.source_seq IS NOT NULL
             AND target.project_id = ?
           ORDER BY dc.source_seq, target.id`,
        )
        .all(id, source.projectId) as { id: string; title: string; anchorSeq: number }[];
      const first = sqlite
        .prepare(
          `SELECT MIN(seq) AS seq FROM conversation_events
           WHERE conversation_id = ? AND type = 'user_message'
             AND json_extract(payload, '$.origin') = 'implementation'`,
        )
        .get(id) as { seq: number | null } | undefined;
      const asImplementation =
        first?.seq == null
          ? []
          : (
              sqlite
                .prepare(
                  `SELECT source.id AS id, COALESCE(source.title, '') AS title
                   FROM design_completions dc JOIN conversations source ON source.id = dc.source_id
                   WHERE dc.target_id = ? AND source.project_id = ?
                   ORDER BY source.id`,
                )
                .all(id, source.projectId) as { id: string; title: string }[]
            ).map((row) => ({
              direction: "design" as const,
              id: row.id,
              title: row.title,
              anchorSeq: first.seq!,
            }));
      const asCreated = (
        sqlite
          .prepare(
            `SELECT target.id AS id, COALESCE(target.title, '') AS title, cc.source_seq AS anchorSeq
             FROM conversation_creations cc JOIN conversations target ON target.id = cc.target_id
             WHERE cc.source_id = ? AND cc.target_id IS NOT NULL AND cc.source_seq IS NOT NULL
               AND cc.completed_at IS NOT NULL AND target.project_id = ?
             ORDER BY cc.source_seq, cc.completed_at, cc.rowid`,
          )
          .all(id, source.projectId) as { id: string; title: string; anchorSeq: number }[]
      ).map((row) => ({
        direction: "created" as const,
        id: row.id,
        title: row.title,
        anchorSeq: row.anchorSeq,
      }));
      return [
        ...asDesign.map((row) => ({
          direction: "implementation" as const,
          id: row.id,
          title: row.title,
          anchorSeq: row.anchorSeq,
        })),
        ...asImplementation,
        ...asCreated,
      ].sort((a, b) => a.anchorSeq - b.anchorSeq);
    },
    saveConversationStage: (id, stage, at) => {
      sqlite
        .prepare(
          "UPDATE conversations SET stage = ?, stage_changed_at = ?, stage_manual = 0 WHERE id = ?",
        )
        .run(stage, at, id);
    },
    conversationStageState: (id) => {
      const row = sqlite
        .prepare(
          "SELECT project_id AS projectId, kind, stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual, closed_at AS closedAt FROM conversations WHERE id = ?",
        )
        .get(id) as
        | {
            projectId: string;
            kind: string;
            stage: string | null;
            stageChangedAt: number | null;
            stageManual: number;
            closedAt: number | null;
          }
        | undefined;
      return row ? { ...row, stageManual: row.stageManual === 1 } : null;
    },
    saveConversationStatus: (id, status: ConversationStatus, at) => {
      sqlite
        .prepare(
          "UPDATE conversations SET stage = ?, stage_changed_at = ?, stage_manual = 1 WHERE id = ?",
        )
        .run(status, at, id);
    },
    deleteUnmergedMergeApproval: (id) => {
      sqlite
        .prepare(
          "DELETE FROM conversation_merge_approvals WHERE conversation_id = ? AND merged_at IS NULL",
        )
        .run(id);
    },
    deleteMergeQueue: (id) =>
      sqlite.prepare("DELETE FROM conversation_merge_queue WHERE conversation_id = ?").run(id)
        .changes > 0,
    queuedConversationIds: (projectId) =>
      (
        sqlite
          .prepare(
            `SELECT q.conversation_id AS id FROM conversation_merge_queue q
             JOIN conversations c ON c.id = q.conversation_id
             WHERE c.project_id = ? AND q.queued_at IS NOT NULL
             ORDER BY q.queued_at ASC, q.rowid ASC`,
          )
          .all(projectId) as { id: string }[]
      ).map((row) => row.id),
    deletePrMerge: (id) =>
      sqlite.prepare("DELETE FROM conversation_pr_merges WHERE conversation_id = ?").run(id)
        .changes > 0,
    worktreePreparation: (id) => {
      const row = sqlite
        .prepare(
          "SELECT state, phase, started_at AS startedAt, finished_at AS finishedAt, error, notice FROM worktree_preparations WHERE conversation_id = ?",
        )
        .get(id) as
        | {
            state: "preparing" | "ready" | "failed";
            phase: "starting" | "fetching" | "creating" | "verifying" | null;
            startedAt: number;
            finishedAt: number | null;
            error: string | null;
            notice: string | null;
          }
        | undefined;
      return row ?? null;
    },
    worktreePreparationByWorktree: (worktreeId) => {
      const row = sqlite
        .prepare(
          "SELECT conversation_id AS conversationId FROM worktree_preparations WHERE worktree_id = ?",
        )
        .get(worktreeId) as { conversationId: string } | undefined;
      return row ?? null;
    },
    scheduleTasks: (id: string): ScheduleTaskSummary[] => {
      const rows = sqlite
        .prepare(
          `SELECT DISTINCT t.id, t.title, t.timing, t.next_run_at AS nextRunAt
           FROM scheduled_tasks t
           WHERE t.status = 'active' AND (
             t.target_conversation_id = ? OR t.last_delivery_conversation_id = ?
             OR EXISTS (
               SELECT 1 FROM scheduled_task_involvements i
               WHERE i.task_id = t.id AND i.conversation_id = ?
             )
           )
           ORDER BY COALESCE(t.next_run_at, 9223372036854775807), t.created_at, t.id`,
        )
        .all(id, id, id) as {
        id: string;
        title: string;
        timing: string;
        nextRunAt: number | null;
      }[];
      return sortSummaries(
        rows.map((row) => ({
          id: row.id,
          title: row.title,
          frequency: frequencyLabel(publicTiming(storedTimingSchema.parse(JSON.parse(row.timing)))),
          nextRunAt: row.nextRunAt,
        })),
      );
    },
    appendStageEvent: (id, stage, trigger, at) => {
      const row = sqlite
        .prepare(
          "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM conversation_stage_events WHERE conversation_id = ?",
        )
        .get(id) as { seq: number };
      sqlite
        .prepare(
          "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(id, row.seq, stage, trigger, at);
    },
  };
}
