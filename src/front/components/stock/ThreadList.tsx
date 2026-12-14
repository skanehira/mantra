import { useMemo, useSyncExternalStore } from "react";
import type { Thread } from "../../../shared/stock";
import { Frame } from "../../buffer/Frame";
import type { LineInfo } from "../../buffer/line";
import type { StockSession } from "../../lib/stock/session";
import { ItemWindow } from "../../items/ItemWindow";
import { ThreadCard, ThreadSectionHead, threadGroups, threadParts } from "./thread-parts";

export const threadListView = "stock-thread-list";

function sectionLines(
  label: string,
  threads: Thread[],
  now: number,
  open: (thread: Thread) => void,
): LineInfo[] {
  if (!threads.length) return [];
  return [
    {
      kind: "section",
      text: `${label} ${threads.length}`,
      node: () => <ThreadSectionHead label={label} count={threads.length} />,
    },
    ...threads.map((thread): LineInfo => ({
      kind: "row",
      id: thread.id,
      text: threadParts(thread, now).join(" "),
      node: () => <ThreadCard thread={thread} now={now} />,
      open: () => open(thread),
    })),
  ];
}

export function ThreadList({
  stock,
  title,
  open,
  now,
  cursor,
}: {
  stock: StockSession;
  title: string;
  open(this: void, thread: Thread): void;
  now(this: void): number;
  cursor?: { thread: string; afterLoad: number };
}) {
  const state = useSyncExternalStore(stock.subscribe, stock.snapshot, stock.snapshot);
  const lines = useMemo(() => {
    const at = now();
    const { live, done } = threadGroups(state.threads);
    const rows = [
      ...sectionLines("進行中", live, at, open),
      ...sectionLines("終了", done, at, open),
    ];
    if (state.errors.threads)
      rows.push({ kind: "note", text: state.errors.threads.split("\n", 1)[0] });
    else if (!state.loaded.threads) rows.push({ kind: "skeleton", text: "読み込み中" });
    else if (!rows.length)
      rows.push(
        { kind: "note", text: "この会話にスレッドはありません。" },
        { kind: "note", text: "質問をストックして送ると、質問ごとにスレッドが始まります。" },
      );
    return rows;
  }, [state, open, now]);
  const cursorLine =
    cursor === undefined ? -1 : lines.findIndex((line) => line.id === cursor.thread);
  return (
    <Frame title={`スレッド: ${title}`} side="right">
      <ItemWindow
        side="right"
        viewName={threadListView}
        lines={lines}
        initialPosition={
          cursor === undefined
            ? undefined
            : cursorLine >= 0
              ? { line: cursorLine }
              : { line: 0, pending: (state.failedThreadsLoad ?? 0) <= cursor.afterLoad }
        }
        ready={state.loaded.threads || state.errors.threads !== undefined}
        onReady={() => {}}
      />
    </Frame>
  );
}
