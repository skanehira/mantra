import type { RunState } from "../../../shared/events";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import type { ColumnDef, LineInfo } from "../../buffer/line";
import { threadStatus } from "../../components/stock/thread-parts";
import { routeUrl } from "../routes";
import type { SearchResult } from "./api";

const runLabels: Record<RunState, string> = {
  idle: "指示待ち",
  working: "作業中",
  waiting_answer: "判断待ち",
  waiting_permission: "判断待ち",
  stopped: "止まった",
  failed: "失敗",
  usage_limited: "利用枠切れ",
};

export const lifecycleColumns: ColumnDef[] = [
  {
    name: "lifecycle",
    heads: ["題名", "状況", "プロジェクト", "経過"],
    widths: [22, 22, 8, 5],
    align: ["left", "left", "left", "right"],
    classes: ["", "text-muted text-[13px]", "text-muted text-[13px]", "text-muted text-[12px]"],
  },
];

type ChatRow = {
  closedAt: number | null;
  runState: RunState;
};

export function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ");
}

export function conversationUrl(id: string, thread?: string): string {
  return routeUrl({ kind: "conversation", id, thread });
}

export function conversationStatus(
  row: Pick<ChatRow, "closedAt" | "runState">,
  kind: "chat" | "thread" = "chat",
): string {
  if (kind === "thread") return threadStatus(row).word;
  return row.closedAt === null ? runLabels[row.runState] : "閉じた";
}

export function lifecycleLine(row: SearchResult, project: string, now: number): LineInfo {
  const rowTitle = (row.kind === "chat" ? "会話: " : "スレッド: ") + row.title;
  const status = conversationStatus(row, row.kind);
  const cols = [
    singleLine(rowTitle),
    status ?? "",
    singleLine(project),
    formatElapsed(row.lastActivityAt, { now: () => now }),
  ];
  const url = row.kind === "chat" ? conversationUrl(row.id) : conversationUrl(row.parentId, row.id);
  return {
    kind: "row",
    id: row.kind + ":" + row.id,
    text: cols.join("  "),
    cols,
    colDef: "lifecycle",
    target: { url },
  };
}

export function searchLines(
  results: SearchResult[],
  projects: { id: string; name: string }[],
  now: number,
): LineInfo[] {
  const names = new Map(projects.map((project) => [project.id, project.name]));
  return results.map((result) => lifecycleLine(result, names.get(result.projectId) ?? "", now));
}
