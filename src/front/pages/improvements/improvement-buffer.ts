import type { Improvement, ImprovementItemView, LastApply } from "../../../shared/api/improvements";
import {
  canOperateItem,
  commentAuthor,
  fileChange,
  itemStateWords,
  rangeText,
  targetWords,
} from "../../lib/improvement-words";

export type RegionId = "header" | "lastApply" | "diff";
export const regionOrder: readonly RegionId[] = ["header", "lastApply", "diff"];

export type StopType =
  | "item"
  | "line"
  | "binary"
  | "more"
  | "thread"
  | "adopt"
  | "reject"
  | "reply"
  | "progress"
  | "pickLimit"
  | "round"
  | "apply"
  | "roundRetry"
  | "closeApply"
  | "retryApply"
  | "toggleChat"
  | "replyFailure";

export type ImprovementStop = {
  index: number;
  id: string;
  type: StopType;
  improvementId: string;
  itemId: string;
  searchText: string;
};

export type DiffRow = {
  index: number;
  stopIndex: number;
  id: string;
  kind: "add" | "del" | "same";
  lineNo: number | null;
  sign: "+" | "-" | " ";
  text: string;
  display: string;
};

export type ImprovementCard = {
  improvement: Improvement;
  item: ImprovementItemView;
  target: ReturnType<typeof targetWords>;
  state: ReturnType<typeof itemStateWords>;
  adopted: boolean;
  operable: boolean;
  fileChange: string;
  rows: DiffRow[];
  hiddenCount: number;
  binary: boolean;
  range: string;
  stopIndex: {
    item: number;
    binary: number | null;
    more: number | null;
    thread: number;
    adopt: number | null;
    reject: number | null;
    reply: number | null;
  };
};

export type ImprovementView = {
  cards: ImprovementCard[];
  stops: ImprovementStop[];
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

function locationText(improvement: Improvement, target: ReturnType<typeof targetWords>) {
  if (improvement.source === "criteria") return target.note;
  return improvement.branch ? `${target.note} の ${improvement.branch} ブランチ` : target.note;
}

function headerSearchText(
  improvement: Improvement,
  item: ImprovementItemView,
  target: ReturnType<typeof targetWords>,
  state: ReturnType<typeof itemStateWords>,
) {
  return [
    improvement.title,
    `［${state.text}］`,
    target.full,
    locationText(improvement, target),
    item.path,
    fileChange(item.diff),
    item.loosensVerification ? "検証を緩める変更を含む" : "",
    item.replying ? "AI が返信しています" : "",
  ]
    .filter(Boolean)
    .join("　");
}

function threadSearchText(item: ImprovementItemView) {
  return [
    rangeText(item.range),
    "変更背景",
    ...(item.comments.length > 0 ? [`コメント ${item.comments.length} 件`] : []),
    item.why,
    ...item.comments.map((comment) => `${commentAuthor(comment.author)} ${comment.body}`),
    ...(item.replying ? ["AI が返信しています"] : []),
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildImprovementBuffer(input: {
  improvements: readonly Improvement[];
  expanded: ReadonlySet<string>;
  openThreads?: ReadonlySet<string>;
  composer?: { kind: "reply" | "reject" | "failure"; itemId?: string } | null;
}): ImprovementView {
  const { improvements, expanded, openThreads, composer } = input;
  const cards: ImprovementCard[] = [];
  const stops: ImprovementStop[] = [];
  const addStop = (stop: Omit<ImprovementStop, "index">) => {
    const index = stops.length;
    stops.push({ ...stop, index });
    return index;
  };
  for (const { improvement, items } of visibleItems(improvements)) {
    const target = targetWords(improvement);
    for (const item of items) {
      const state = itemStateWords(item.state);
      const range = rangeText(item.range);
      const itemStop = addStop({
        id: `item:${item.id}`,
        type: "item",
        improvementId: improvement.id,
        itemId: item.id,
        searchText: headerSearchText(improvement, item, target, state),
      });
      const rows: DiffRow[] = [];
      let binaryStop: number | null = null;
      let hiddenCount = 0;
      if (item.diff.binary) {
        binaryStop = addStop({
          id: `binary:${item.id}`,
          type: "binary",
          improvementId: improvement.id,
          itemId: item.id,
          searchText: "バイナリのため差分を出しません",
        });
      } else {
        const lines = item.diff.hunks.flatMap((hunk) => hunk.lines);
        const all = lines.map((line, index) => {
          const lineNo =
            line.kind === "add"
              ? line.newNo
              : line.kind === "del"
                ? line.oldNo
                : (line.newNo ?? line.oldNo);
          const sign: DiffRow["sign"] = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
          return {
            index,
            id: `diff:${item.id}:${index}`,
            kind:
              line.kind === "add"
                ? ("add" as const)
                : line.kind === "del"
                  ? ("del" as const)
                  : ("same" as const),
            lineNo,
            sign,
            text: line.text,
            display: `${sign}${line.text}`,
          };
        });
        const cut = all.length > 25 && !expanded.has(item.id);
        const shown = cut ? all.slice(0, 10) : all;
        hiddenCount = cut ? all.length - 10 : 0;
        for (const row of shown) {
          const stopIndex = addStop({
            id: row.id,
            type: "line",
            improvementId: improvement.id,
            itemId: item.id,
            searchText: row.display,
          });
          rows.push({ ...row, stopIndex });
        }
      }
      let moreStop: number | null = null;
      if (hiddenCount > 0) {
        moreStop = addStop({
          id: `more:${item.id}`,
          type: "more",
          improvementId: improvement.id,
          itemId: item.id,
          searchText: `残り ${hiddenCount} 行を開く`,
        });
      }
      const threadStop = addStop({
        id: `thread:${item.id}`,
        type: "thread",
        improvementId: improvement.id,
        itemId: item.id,
        searchText: threadSearchText(item),
      });
      let adoptStop: number | null = null;
      let rejectStop: number | null = null;
      let replyStop: number | null = null;
      const open = openThreads?.has(item.id) ?? false;
      if (
        open &&
        canOperateItem(item) &&
        !(composer?.kind === "reject" && composer.itemId === item.id)
      ) {
        const action = (type: "adopt" | "reject" | "reply", prefix: string) =>
          addStop({
            id: `${prefix}:${item.id}`,
            type,
            improvementId: improvement.id,
            itemId: item.id,
            searchText: "",
          });
        adoptStop = action("adopt", "adopt");
        rejectStop = action("reject", "reject");
        if (!(composer?.kind === "reply" && composer.itemId === item.id))
          replyStop = action("reply", "reply");
      }
      cards.push({
        improvement,
        item,
        target,
        state,
        adopted: item.state === "adopted",
        operable: canOperateItem(item),
        fileChange: fileChange(item.diff),
        rows,
        hiddenCount,
        binary: item.diff.binary,
        range,
        stopIndex: {
          item: itemStop,
          binary: binaryStop,
          more: moreStop,
          thread: threadStop,
          adopt: adoptStop,
          reject: rejectStop,
          reply: replyStop,
        },
      });
    }
  }
  return { cards, stops };
}

export function buildHeaderStops(input: {
  running: boolean;
  roundSending: boolean;
  retryAvailable: boolean;
  adoptedCount: number;
  sendingApply: boolean;
}): ImprovementStop[] {
  const stops: ImprovementStop[] = [];
  const add = (type: StopType, id: string) => {
    stops.push({
      index: stops.length,
      id,
      type,
      improvementId: "",
      itemId: "",
      searchText: "",
    });
  };
  add("progress", "header:progress");
  if (!input.running) {
    add("pickLimit", "header:pickLimit");
    if (!input.roundSending) add("round", "header:round");
  }
  if (input.adoptedCount >= 1 && !input.sendingApply) add("apply", "header:apply");
  if (!input.running && !input.roundSending && input.retryAvailable)
    add("roundRetry", "header:retry");
  return stops;
}

export function buildLastApplyStops(input: {
  lastApply: LastApply | null;
  hidden: boolean;
  adoptedCount: number;
  retrySending: boolean;
  chatOpen: boolean;
  failureReplying: boolean;
}): ImprovementStop[] {
  const { lastApply } = input;
  if (!lastApply || input.hidden || lastApply.state === "applying") return [];
  const stops: ImprovementStop[] = [];
  const add = (type: StopType, id: string) => {
    stops.push({
      index: stops.length,
      id,
      type,
      improvementId: "",
      itemId: "",
      searchText: "",
    });
  };
  add("closeApply", "lastApply:close");
  if (lastApply.state === "failed") {
    if (input.adoptedCount >= 1 && !input.retrySending) add("retryApply", "lastApply:retry");
    add("toggleChat", "lastApply:toggleChat");
    if (input.chatOpen && !input.failureReplying) add("replyFailure", "lastApply:reply");
  }
  return stops;
}

export function searchMatches(meta: readonly { searchText: string }[], query: string): number[] {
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
  meta: readonly { searchText: string }[],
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
