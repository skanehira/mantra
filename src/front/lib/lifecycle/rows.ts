import type { RunState } from "../../../shared/events";
import {
  conversationStageLabels,
  isEndedStage,
  type ConversationStageEventStage,
} from "../../../shared/activity/stage";
import { threadStatus } from "../../components/stock/thread-parts";
import { routeUrl } from "../routes";

const runLabels: Record<RunState, string> = {
  idle: "指示待ち",
  working: "作業中",
  waiting_answer: "判断待ち",
  waiting_permission: "判断待ち",
  stopped: "止まった",
  failed: "失敗",
  usage_limited: "利用枠切れ",
};

type Row = {
  stage?: ConversationStageEventStage | null;
  closedAt?: number | null;
  runState: RunState;
};

export function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ");
}

export function conversationUrl(id: string, thread?: string): string {
  return routeUrl({ kind: "conversation", id, thread });
}

export function conversationStatus(row: Row, kind: "chat" | "thread" = "chat"): string {
  if (kind === "thread")
    return threadStatus({ closedAt: row.closedAt ?? null, runState: row.runState }).word;
  return row.stage != null && isEndedStage(row.stage)
    ? conversationStageLabels[row.stage]
    : runLabels[row.runState];
}
