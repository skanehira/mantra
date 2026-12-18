import type { RunState } from "../../../shared/events";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import type { ColumnDef, LineInfo } from "../../buffer/line";
import { threadStatus } from "../../components/stock/thread-parts";
import { routeUrl } from "../routes";
import type { ListedConversation, ProjectList, SearchResult } from "./api";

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

type RowSource = { id: string; title: string; lastActivityAt: number };
type ChatRow = RowSource & {
  kind: "chat";
  parentId?: never;
  closedAt: number | null;
  runState: RunState;
};
type ThreadRow = RowSource & {
  kind: "thread";
  parentId?: string;
  closedAt: number | null;
  runState: RunState;
};
export type LifecycleRow = ChatRow | ThreadRow;
type Group = ChatRow & { projectName: string; threads: ThreadRow[] };

export function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ");
}

export function conversationUrl(id: string, thread?: string): string {
  return routeUrl({ kind: "conversation", id, thread });
}

function sortedThreads(threads: ListedConversation[], parentId?: string): ThreadRow[] {
  return threads
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .map((thread) => ({
      ...thread,
      kind: "thread",
      parentId,
    }));
}

export function groupsForProjects(projects: ProjectList[]): Group[] {
  const groups: Group[] = projects.flatMap(({ project, listing }) =>
    listing.conversations.map((conversation) => ({
      ...conversation,
      kind: "chat" as const,
      projectName: project.name,
      threads: sortedThreads(conversation.threads, conversation.id),
    })),
  );
  return groups.sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id));
}

export function lifecycleRowId(row: LifecycleRow): string {
  return row.kind + ":" + row.id;
}

export function conversationStatus(
  row: Pick<ChatRow, "closedAt" | "runState">,
  kind: "chat" | "thread" = "chat",
): string {
  if (kind === "thread") return threadStatus(row).word;
  return row.closedAt === null ? runLabels[row.runState] : "閉じた";
}

export function lifecycleLine(
  row: LifecycleRow,
  project: string,
  now: number,
  indent = false,
): LineInfo {
  const rowTitle = (row.kind === "chat" ? "会話: " : "スレッド: ") + row.title;
  const status = conversationStatus(row, row.kind);
  const cols = [
    (indent ? "  " : "") + singleLine(rowTitle),
    status ?? "",
    singleLine(project),
    formatElapsed(row.lastActivityAt, { now: () => now }),
  ];
  const url =
    row.kind === "chat"
      ? conversationUrl(row.id)
      : row.parentId
        ? conversationUrl(row.parentId, row.id)
        : null;
  return {
    kind: "row",
    id: lifecycleRowId(row),
    text: cols.join("  "),
    cols,
    colDef: "lifecycle",
    ...(url ? { target: { url } } : { action: "lifecycle.open-thread" }),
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
