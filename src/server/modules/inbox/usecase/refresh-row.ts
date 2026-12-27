import { lastActionInTurn, toolTarget } from "../../../../shared/activity/last-action";
import {
  conversationStageLabels,
  decideConversationStage,
  objectOf,
  resolveStage,
} from "../../../../shared/activity/stage";
import {
  isCountedPullRequest,
  farthestPullRequest,
  pullRequestStageLine,
} from "../../../../shared/pull-request/pr-stage";
import { mergeCardWaitingText } from "../../../../shared/conversation/merge-status";
import type { CardSign, InboxCard, InboxRow } from "../../../../shared/inbox/schema";
import type { InboxConversation, InboxDependencies } from "../domain/ports";
import type { ProjectRelations } from "../domain/project-relations";
import {
  childThreads,
  conversationFacts,
  lastActivity,
  threadAnswerCount,
  unreadConversation,
} from "../domain/conversation";
import { boardPlacement, urgentStage, type CardPlacement } from "../domain/board";
import {
  conversationSection,
  refineSectionWithPullRequest,
  threadNeedsDecision,
} from "../domain/section";
import {
  statusText,
  threadAnswersPrefix,
  worktreeStatusDetail,
  worktreeStatusText,
  type StatusContext,
} from "../domain/status-text";

export type EvaluatedConversation = {
  cardPlacement: CardPlacement | null;
  row: InboxRow | null;
  card: InboxCard | null;
};

export function evaluateConversation(
  relations: ProjectRelations,
  conversation: InboxConversation,
  deps: InboxDependencies,
): EvaluatedConversation {
  const { project } = relations;
  const threads = childThreads(conversation, relations);
  const attention = threads.find((t) => threadNeedsDecision(conversationFacts(t)));
  const decided = decideConversationStage({
    conversation: {
      kind: conversation.kind,
      stage: conversation.stage,
      stageChangedAt: conversation.stageChangedAt,
      closedAt: conversation.closedAt,
      stageManual: conversation.stageManual,
    },
    pullRequests: conversation.pullRequests,
  });
  const basePlacement =
    conversation.closedAt !== null
      ? null
      : conversationSection(conversationFacts(conversation), attention !== undefined);
  const closed = conversation.closedAt !== null;
  const prMerge = conversation.prMerge ?? null;
  const waitingHuman = prMerge?.state === "waiting_human" && !conversation.stageManual && !closed;
  const prMergeWorking =
    prMerge !== null &&
    (prMerge.state === "waiting_ci" || prMerge.state === "fixing" || prMerge.state === "merging") &&
    !conversation.stageManual &&
    !closed &&
    basePlacement !== null &&
    basePlacement.section === "instruction" &&
    (basePlacement.reason === "turn_ended" || basePlacement.reason === "stopped_by_user");
  const placement =
    waitingHuman && basePlacement !== null && basePlacement.section !== "decision"
      ? {
          section: "instruction" as const,
          reason:
            basePlacement.section === "instruction"
              ? basePlacement.reason
              : ("turn_ended" as const),
        }
      : prMergeWorking
        ? { section: "working" as const, reason: "pr_waiting" as const }
        : refineSectionWithPullRequest(basePlacement, {
            stage: decided.stage,
            farthest: farthestStage(conversation),
            manual: conversation.stageManual,
          });
  const cardPlacement = boardPlacement(placement, {
    category: decided.classification,
    closed,
    merge: conversation.merge ?? null,
    prMerge,
  });
  const counted = conversation.pullRequests.filter(isCountedPullRequest);
  const showPullRequests =
    counted.length > 0 &&
    (decided.stage === "pr" ||
      decided.stage === "merged" ||
      placement?.reason === "pr_waiting" ||
      closed ||
      conversation.stageManual);
  const pullRequests = showPullRequests ? pullRequestStageLine(counted) : null;
  const closedRemaining = closed && counted.some((pr) => pr.state !== "merged");
  const threadAnswers = threadAnswerCount(conversation, relations);
  const context = conversationStatus(conversation, deps);
  const preparation = conversation.worktreePreparation ?? null;
  const preparationBlocked =
    preparation !== null && preparation.state !== "ready" && !closed ? preparation : null;
  const text = preparationBlocked
    ? (() => {
        const status = worktreeStatusText(preparationBlocked.state);
        return { status, notice: status };
      })()
    : placement === null
      ? { status: "", notice: "" }
      : waitingHuman && placement.section === "instruction" && prMerge?.reason != null
        ? {
            status: threadAnswersPrefix(threadAnswers, placement.reason) + prMerge.reason,
            notice: prMerge.reason,
          }
        : statusText(placement.reason, {
            ...context,
            threadAnswers,
            pullRequests,
            thread:
              attention === undefined
                ? undefined
                : statusText(
                    conversationSection(conversationFacts(attention), false)!.reason,
                    conversationStatus(attention, deps),
                  ),
          });
  const unread =
    placement !== null &&
    placement.section !== "working" &&
    (unreadConversation(conversation) || threadAnswers > 0);
  const lastActivityAt = lastActivity(conversation, relations);
  const doneAt = !closed && decided.stage === "done" ? conversation.stageChangedAt : null;
  const designCompletedAt =
    !closed && decided.stage === "design_completed" ? conversation.stageChangedAt : null;
  let activity: InboxRow["activity"] = null;
  const waiting = placement?.reason === "background_waiting";
  if ((placement?.reason === "working" || waiting) && decided !== null) {
    const action = lastActionInTurn(conversation.events, conversation.cwd);
    activity = {
      ...resolveStage({
        conversation: {
          stage: conversation.stage,
          changedAt: conversation.stageChangedAt,
          conversationStage: decided,
        },
      }),
      lastAction: action.lastAction,
      lastActionAt: action.lastActionAt,
    };
  }
  const title = conversation.title || "(題名なし)";
  const row: InboxRow | null =
    placement === null
      ? null
      : {
          key: `conversation:${conversation.id}`,
          id: conversation.id,
          project: { id: project.id, name: project.name },
          title,
          section: placement.section,
          reason: placement.reason,
          ...text,
          unread,
          lastActivityAt,
          threadAnswers,
          activity,
          pullRequests,
          doneAt,
        };
  let card: InboxCard | null = null;
  if (cardPlacement !== null) {
    const status = preparationBlocked
      ? worktreeStatusText(preparationBlocked.state)
      : conversation.merge?.state === "queued"
        ? mergeCardWaitingText(conversation.merge.position)
        : prMerge?.state === "creating"
          ? "PR を作っています…"
          : row !== null
            ? row.status.slice(threadAnswersPrefix(row.threadAnswers, row.reason).length)
            : closedRemaining
              ? "PR を残して閉じた会話"
              : "";
    card = {
      key: `conversation:${conversation.id}`,
      id: conversation.id,
      project: { id: project.id, name: project.name },
      title,
      sign: cardPlacement.sign as CardSign,
      section: placement?.section ?? null,
      reason: placement?.reason ?? null,
      status,
      statusDetail: preparationBlocked
        ? worktreeStatusDetail(preparationBlocked.state, preparationBlocked.error)
        : "",
      notice: row?.notice ?? "",
      stage:
        placement !== null && cardPlacement.column === "urgent" && decided.stage !== "merged"
          ? urgentStage(decided.stage)
          : null,
      pullRequests,
      unread,
      lastActivityAt,
      closedAt: closed ? conversation.closedAt : null,
      designCompletedAt,
      doneAt,
      stageLabel: !closed && placement === null ? conversationStageLabels[decided.stage] : null,
      stageChangedAt: !closed && placement === null ? conversation.stageChangedAt : null,
      workDurationMs: null,
      workTime: closed ? null : conversation.workTime,
      threadAnswers,
      activity,
      progress: null,
      tree: null,
      merge: conversation.merge ?? null,
      prMerge,
      scheduleTasks: closed ? [] : (conversation.scheduleTasks ?? []),
      scheduleTaskCount: closed ? 0 : (conversation.scheduleTaskCount ?? 0),
    };
  }
  return { cardPlacement, row, card };
}

export function refreshRow(
  relations: ProjectRelations,
  conversation: InboxConversation,
  deps: InboxDependencies,
): InboxRow | null {
  return evaluateConversation(relations, conversation, deps).row;
}

function farthestStage(c: InboxConversation) {
  const farthestPr = farthestPullRequest(c.pullRequests);
  return farthestPr === null || farthestPr.stage === "excluded" ? null : farthestPr.stage;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function conversationStatus(c: InboxConversation, deps: InboxDependencies): StatusContext {
  const permission = objectOf(c.events.findLast((e) => e.type === "permission_request")?.payload);
  const stopped = objectOf(
    c.events.findLast((e) => e.type === "stopped" || e.type === "error")?.payload,
  );
  const tool = stringOf(permission.tool_name);
  const target = toolTarget(tool, permission.input, c.cwd);
  return {
    questions: c.questions,
    tool,
    target,
    detail: stringOf(stopped.detail) || stringOf(stopped.message),
    stopReason: c.stopReason,
    backgroundWait: c.backgroundWait,
    resetTime: c.resetsAt === null ? undefined : deps.resetTime(c.resetsAt),
    lastText: stringOf(
      objectOf(
        c.events.findLast(
          (e) => e.type === "assistant_text" && objectOf(e.payload).parent_tool_use_id == null,
        )?.payload,
      ).text,
    ),
  };
}
