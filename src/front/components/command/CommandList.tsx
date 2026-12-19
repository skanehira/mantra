import { useMemo, useSyncExternalStore } from "react";
import { collectCommands, type Command } from "../../../shared/conversation/commands";
import { Frame } from "../../buffer/Frame";
import { firstKeys, resolveHints } from "../../buffer/hints";
import { ItemWindow } from "../../items/ItemWindow";
import type { ConversationSession } from "../../lib/conversation/session";
import { commandListFooter, commandListLines, type CommandListRow } from "../../lib/commands/lines";
import "./CommandList.css";

export const commandListView = "commands";

const statusPaths = {
  completed: "m5 8 2 2 4-4",
  running: "M8 2a6 6 0 1 1-6 6",
  unresponsive: "M8 3v5m0 3v.5",
  failed: "m6 6 4 4m0-4-4 4",
  stopped: "M6 6h4v4H6Z",
  unknown: "M6 6a2 2 0 1 1 3 1.8L8 9m0 2v.1",
};

function renderRow(row: CommandListRow) {
  return (
    <div className="command-grid">
      <span
        className={`command-status flex items-center ${row.tone === "doing" || row.tone === "wait" ? "font-bold" : "font-medium"}`}
        style={{ color: `var(--color-${row.tone})` }}
      >
        <svg
          aria-hidden="true"
          width="15"
          height="15"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="8" cy="8" r="6" opacity={row.status === "running" ? 0.25 : 1} />
          <path d={statusPaths[row.status]} />
        </svg>
        <span>{row.word}</span>
      </span>
      {"  "}
      <span className="command-name truncate">{row.name}</span>
      {"  "}
      <time
        className="text-right text-[12px] text-muted tabular-nums"
        aria-label={`開始 ${row.started}`}
      >
        {row.time}
      </time>
    </div>
  );
}

function alignColumns(header: HTMLDivElement | null) {
  const list = header?.parentElement?.querySelector('[role="listbox"]');
  if (!header || !list) return;
  const observer = new ResizeObserver(([entry]) => {
    header.style.width = `${entry.contentRect.width}px`;
  });
  observer.observe(list);
  return () => observer.disconnect();
}

export function CommandList({
  session,
  now,
  open,
}: {
  session: ConversationSession;
  now(this: void): number;
  open(this: void, command: Command): void;
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const { controller } = session;
  const bindings = useSyncExternalStore(controller.subscribe, controller.bindingSnapshot);
  const selectedId = useSyncExternalStore(
    controller.subscribe,
    () => controller.currentLine("right")?.id ?? "",
  );
  const commands = useMemo(
    () => (snapshot.data ? collectCommands(session.eventRecords()) : []),
    [snapshot, session],
  );
  const lines = useMemo(() => {
    const rows = commandListLines(commands, now(), open, renderRow);
    const selected = commands.find((command) => `command:${command.id}` === selectedId);
    const footer = commandListFooter({
      status: selected?.status,
      openKey: firstKeys(bindings, "normal", "open"),
      stopKey: firstKeys(bindings, "normal", "command.stop"),
    });
    return footer === null ? rows : [...rows, { kind: "note" as const, text: footer }];
  }, [commands, now, open, selectedId, bindings]);
  const count = commands.length;
  const title = snapshot.data?.conversation.title ?? "";
  const loaded =
    snapshot.data !== null && session.receivedThrough() >= snapshot.data.conversation.lastSeq;
  const finishSearch = () => {
    if (controller.searchingItems("right")) controller.closeCommand();
  };
  const button = (action: "view.prev" | "right.close", label: string) => {
    const hint = resolveHints([[action, label]], controller.entries(), controller.actions)[0];
    return (
      <button
        type="button"
        tabIndex={-1}
        className="grid grid-cols-[minmax(0,1fr)_auto] rounded px-1.5 py-0.5 hover:bg-raised"
        onClick={() => {
          finishSearch();
          if (action === "view.prev") controller.previousRight();
          else controller.closeRight();
        }}
      >
        {hint ? (
          <span className="mr-1 truncate font-mono text-ink" title={hint[0]}>
            {hint[0]}
          </span>
        ) : null}
        <span className="col-start-2">{label}</span>
      </button>
    );
  };
  return (
    <Frame
      title={`コマンド: ${title}`}
      side="right"
      preserveCommandFocus
      beforeFocus={() => controller.cancelVimSearch("conversation")}
      heading={
        <span className="command-title">
          <span>コマンド</span>
          <small className="justify-self-start text-[12px] font-medium text-muted">{count}件</small>
          <span className="command-subject truncate font-medium text-muted">{title}</span>
        </span>
      }
      aside={
        <span className="command-actions grid grid-flow-col auto-cols-[minmax(0,max-content)] items-center font-normal whitespace-nowrap">
          {controller.right.state().stack.length > 0 ? button("view.prev", "戻る") : null}
          {button("right.close", "閉じる")}
        </span>
      }
      columnHeader={
        count > 0 ? (
          <div
            ref={alignColumns}
            className="command-grid command-columns shrink-0 border-b border-line pr-3 pl-5 text-[12px] text-muted"
          >
            <span>状態</span>
            <span>コマンド</span>
            <span className="text-right">開始時刻</span>
          </div>
        ) : null
      }
    >
      <ItemWindow
        side="right"
        viewName={commandListView}
        widthContainer="frame"
        preserveRowPosition
        focusOnPick={(line) => {
          if (line.kind === "row") finishSearch();
        }}
        lines={lines}
        startLine={0}
        initialPosition={count > 0 ? { line: 0, pending: !loaded } : undefined}
        restorePosition={false}
        ready={snapshot.data !== null}
        onReady={() => {}}
      />
    </Frame>
  );
}
