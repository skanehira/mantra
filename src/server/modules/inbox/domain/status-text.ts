import {
  waitingStatusText,
  type BackgroundWait,
} from "../../../../shared/activity/background-wait";
import type { InboxRow } from "../../../../shared/inbox/schema";
import {
  truncateCardDetail,
  worktreePreparationCardStatus,
  type WorktreePreparationState,
} from "../../../../shared/workspace/worktree-preparation";

export function worktreeStatusText(state: WorktreePreparationState): string {
  return worktreePreparationCardStatus(state) ?? "";
}

export function worktreeStatusDetail(
  state: WorktreePreparationState,
  error: string | null,
): string {
  return state === "failed" ? truncateCardDetail(error ?? "") : "";
}
export type StatusContext = {
  detail?: string;
  stopReason?: string | null;
  resetTime?: string;
  questions?: readonly string[];
  tool?: string;
  target?: string;
  lastText?: string;
  pullRequests?: string | null;
  thread?: { status: string; notice: string };
  threadAnswers?: number;
  backgroundWait?: BackgroundWait | null;
};
export function threadAnswersPrefix(count: number, reason: string): string {
  return count > 0 && reason !== "working" ? `スレッドの回答 ${count} 件 · ` : "";
}
export function firstLine(text: string): string {
  return text.split(/\r?\n/)[0] ?? "";
}
export function statusText(
  reason: InboxRow["reason"],
  input: StatusContext,
): { status: string; notice: string } {
  let status = "";
  let notice = "";
  switch (reason) {
    case "question": {
      const questions = input.questions ?? [];
      const first = firstLine(questions[0] ?? "");
      status = `質問 ${questions.length} 件${first ? `: ${first}` : ""}${questions.length > 1 ? " ほか" : ""}`;
      notice = first;
      break;
    }
    case "failed": {
      const detail = firstLine(input.detail ?? "");
      const reason =
        detail || (input.stopReason === "credits_required" ? "クレジットの購入が要ります" : "");
      status = `失敗${reason ? `: ${reason}` : ""}`;
      notice = status;
      break;
    }
    case "usage_limit":
    case "usage_limited":
      status = `利用枠切れで停止 (${input.resetTime ? `${input.resetTime} に再開` : "15 分ごとに再開を試みる"})`;
      notice = input.resetTime
        ? `利用枠を使い切りました。${input.resetTime} に自動で再開します`
        : "利用枠を使い切りました。15 分ごとに再開を試みます";
      break;
    case "permission":
      status = `許可の確認: ${firstLine(input.tool ?? "")}`;
      notice = `${status}${input.target ? `(${firstLine(input.target)})` : ""}`;
      break;
    case "thread":
      status = `スレッド: ${input.thread?.status ?? ""}`;
      notice = input.thread?.notice ?? "";
      break;
    case "turn_ended":
      status = firstLine(input.lastText ?? "");
      notice = input.pullRequests
        ? status
          ? `${input.pullRequests} · ${status}`
          : input.pullRequests
        : status;
      break;
    case "stopped_by_user":
      status = "止めました";
      notice = input.pullRequests ? `${input.pullRequests} · 止めました` : "";
      break;
    case "pr_waiting":
      status = input.pullRequests ?? "";
      break;
    case "restarted":
      status = "再起動で止まりました";
      notice = "再起動で作業が止まりました。再開するか指示を送ると続けます";
      break;
    case "background_waiting":
      status = waitingStatusText(input.backgroundWait?.tasks ?? []);
      break;
    case "background_finished":
      status = "裏の作業が終わり、続きを進めています";
      break;
    case "working":
      break;
  }
  status = threadAnswersPrefix(input.threadAnswers ?? 0, reason) + status;
  const chars = Array.from(notice);
  return { status, notice: chars.length > 120 ? `${chars.slice(0, 120).join("")}…` : notice };
}
