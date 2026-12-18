import type { Improvement, ImprovementItemView } from "../../../shared/api/improvements";
import type { LineInfo } from "../../buffer/line";
import {
  commentAuthor,
  fileChange,
  itemStateWords,
  rangeText,
  targetWords,
  emptyMessage,
} from "../../lib/improvement-words";

export type BufferRowType =
  | "header"
  | "diff"
  | "more"
  | "thread"
  | "background"
  | "comment"
  | "note";

export type ImprovementBufferMeta = {
  type: BufferRowType;
  improvementId: string;
  itemId: string | null;
  searchText: string;
};

export type BufferInput = {
  improvements: readonly Improvement[];
  expanded: ReadonlySet<string>;
  openThreads: ReadonlySet<string>;
  onExpand: (itemId: string) => void;
  onToggleThread: (itemId: string) => void;
  formatTime: (at: number) => string;
};

export function visibleItems(improvements: readonly Improvement[]) {
  return improvements
    .map((improvement) => ({
      improvement,
      items: improvement.items.filter(
        (item) => item.state !== "applied" && item.state !== "rejected",
      ),
    }))
    .filter(({ items }) => items.length > 0);
}

export function improvementsSummary(improvements: readonly Improvement[]) {
  const visible = visibleItems(improvements);
  const files = new Set(visible.flatMap(({ items }) => items.map((item) => item.path)));
  const adopted = visible.flatMap(({ items }) => items).filter((item) => item.state === "adopted");
  return {
    improvements: visible.length,
    files: files.size,
    adopted,
  };
}

function diffRows(
  item: ImprovementItemView,
  expanded: boolean,
  onExpand: (itemId: string) => void,
): { lines: LineInfo[]; meta: ImprovementBufferMeta[]; searchExtras: string[] } {
  const lines: LineInfo[] = [];
  const meta: ImprovementBufferMeta[] = [];
  const base = {
    improvementId: "",
    itemId: item.id,
  };
  if (item.diff.binary) {
    const text = "バイナリのため差分を出しません";
    lines.push({ kind: "note", text, id: `binary:${item.id}` });
    meta.push({ ...base, type: "note", searchText: text });
    return { lines, meta, searchExtras: [] };
  }
  const diffLines = item.diff.hunks.flatMap((hunk) => hunk.lines);
  const all = diffLines.map((line, index) => {
    const lineNo =
      line.kind === "add"
        ? line.newNo
        : line.kind === "del"
          ? line.oldNo
          : (line.newNo ?? line.oldNo);
    const sign = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
    const text = `${String(lineNo ?? "").padStart(4)} ${sign}${line.text}`;
    return {
      line: {
        kind:
          line.kind === "add"
            ? ("add" as const)
            : line.kind === "del"
              ? ("del" as const)
              : ("text" as const),
        text,
        id: `diff:${item.id}:${index}`,
      },
      meta: { ...base, type: "diff" as const, searchText: text },
    };
  });
  const cut = all.length > 25 && !expanded;
  const shown = cut ? all.slice(0, 10) : all;
  for (const entry of shown) {
    lines.push(entry.line);
    meta.push(entry.meta);
  }
  if (cut) {
    const remaining = all.length - 10;
    const text = `残り ${remaining} 行を開く`;
    lines.push({
      kind: "note",
      text,
      id: `more:${item.id}`,
      disclosure: false,
      open: () => onExpand(item.id),
    });
    meta.push({ ...base, type: "more", searchText: text });
  }
  return { lines, meta, searchExtras: [] };
}

function threadSearchText(item: ImprovementItemView) {
  return [
    rangeText(item.range),
    "変更背景",
    item.why,
    ...item.comments.map((comment) => `${commentAuthor(comment.author)} ${comment.body}`),
    ...(item.replying ? ["AI が返信しています"] : []),
  ].join("\n");
}

export function buildImprovementBuffer(input: BufferInput): {
  lines: LineInfo[];
  meta: ImprovementBufferMeta[];
} {
  const { improvements, expanded, openThreads, onExpand, onToggleThread, formatTime } = input;
  const lines: LineInfo[] = [];
  const meta: ImprovementBufferMeta[] = [];
  let markdownSeq = 0;
  const visible = visibleItems(improvements);
  if (visible.length === 0) {
    const line = "反映していない差分はありません";
    lines.push({ kind: "text", text: line, strong: true, id: "empty" });
    meta.push({ type: "note", improvementId: "", itemId: null, searchText: line });
    const help = emptyMessage();
    lines.push({ kind: "note", text: help, id: "empty-help" });
    meta.push({ type: "note", improvementId: "", itemId: null, searchText: help });
    return { lines, meta };
  }
  for (const { improvement, items } of visible) {
    const target = targetWords(improvement);
    for (const item of items) {
      const stateWord = itemStateWords(item.state).text;
      const flags = [
        item.loosensVerification ? "検証を緩める変更を含む" : "",
        item.replying ? "AI が返信しています" : "",
      ]
        .filter(Boolean)
        .join("　");
      const header = [
        improvement.title,
        `［${stateWord}］`,
        target.full,
        `${improvement.repository} の ${improvement.branch} ブランチ`,
        item.path,
        fileChange(item.diff),
        flags,
      ]
        .filter(Boolean)
        .join("　");
      lines.push({
        kind: "text",
        text: header,
        id: `item:${item.id}`,
        strong: true,
      });
      meta.push({
        type: "header",
        improvementId: improvement.id,
        itemId: item.id,
        searchText: header,
      });
      const diff = diffRows(item, expanded.has(item.id), onExpand);
      for (let i = 0; i < diff.lines.length; i++) {
        lines.push(diff.lines[i]!);
        meta.push({ ...diff.meta[i]!, improvementId: improvement.id });
      }
      const open = openThreads.has(item.id);
      const range = rangeText(item.range);
      const count = item.comments.length;
      const threadText = `${open ? "▾" : "▸"} ${range ? `${range} ` : ""}変更背景・コメント ${count} 件　Enter ${open ? "閉じる" : "開く"}${item.state === "adopted" ? "　採用済み" : ""}`;
      lines.push({
        kind: "text",
        text: threadText,
        id: `thread:${item.id}`,
        disclosure: open,
        tone: open ? undefined : "muted",
        open: () => onToggleThread(item.id),
      });
      meta.push({
        type: "thread",
        improvementId: improvement.id,
        itemId: item.id,
        searchText: open ? threadText : `${threadText}\n${threadSearchText(item)}`,
      });
      if (!open) continue;
      const backgroundLines = item.why.split("\n");
      const backgroundSeq = ++markdownSeq;
      for (let index = 0; index < backgroundLines.length; index++) {
        const text = backgroundLines[index]!;
        lines.push({
          kind: "text",
          text,
          id: `why:${item.id}:${index}`,
          tone: "muted",
          markdown: true,
          seq: backgroundSeq,
        });
        meta.push({
          type: "background",
          improvementId: improvement.id,
          itemId: item.id,
          searchText: text,
        });
      }
      if (item.comments.length === 0) {
        const text =
          "まだコメントはありません。この行範囲について質問や直したい点を書くと、AI が返信します";
        lines.push({ kind: "note", text, id: `nocomments:${item.id}` });
        meta.push({
          type: "note",
          improvementId: improvement.id,
          itemId: item.id,
          searchText: text,
        });
      } else {
        for (const comment of item.comments) {
          const head = `${commentAuthor(comment.author)}　${formatTime(comment.createdAt)}${comment.changedDiff ? "　差分を変えた" : ""}${comment.failed ? "　失敗" : ""}`;
          lines.push({
            kind: "note",
            text: head,
            id: `comment-head:${comment.id}`,
            tone: comment.failed ? "wait" : undefined,
          });
          meta.push({
            type: "comment",
            improvementId: improvement.id,
            itemId: item.id,
            searchText: head,
          });
          const bodyLines = comment.body.split("\n");
          for (let index = 0; index < bodyLines.length; index++) {
            const text = bodyLines[index]!;
            lines.push({
              kind: "text",
              text,
              id: `comment:${comment.id}:${index}`,
              tone: comment.failed ? "wait" : undefined,
            });
            meta.push({
              type: "comment",
              improvementId: improvement.id,
              itemId: item.id,
              searchText: text,
            });
          }
        }
      }
      if (item.replying) {
        const text = "AI が返信しています…";
        lines.push({ kind: "note", text, tone: "doing", id: `replying:${item.id}` });
        meta.push({
          type: "note",
          improvementId: improvement.id,
          itemId: item.id,
          searchText: text,
        });
      }
    }
  }
  return { lines, meta };
}

export function searchMatches(meta: readonly ImprovementBufferMeta[], query: string): number[] {
  const term = query.trim();
  if (!term) return [];
  const caseSensitive = /[A-Z]/.test(term);
  const needle = caseSensitive ? term : term.toLowerCase();
  const result: number[] = [];
  meta.forEach((row, index) => {
    const hay = caseSensitive ? row.searchText : row.searchText.toLowerCase();
    if (hay.includes(needle)) result.push(index);
  });
  return result;
}

export function findMatch(
  meta: readonly ImprovementBufferMeta[],
  query: string,
  from: number,
  direction: 1 | -1,
): { index: number; wrapped: boolean } | null {
  const matches = searchMatches(meta, query);
  if (matches.length === 0) return null;
  if (direction === 1) {
    const next = matches.find((index) => index > from);
    return next === undefined
      ? { index: matches[0]!, wrapped: true }
      : { index: next, wrapped: false };
  }
  const previous = [...matches].reverse().find((index) => index < from);
  return previous === undefined
    ? { index: matches[matches.length - 1]!, wrapped: true }
    : { index: previous, wrapped: false };
}
