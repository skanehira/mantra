import { useMemo, useSyncExternalStore } from "react";
import { collectSubagents, type Subagent } from "../../../shared/conversation/subagents";
import { Frame } from "../../buffer/Frame";
import { resolveHints } from "../../buffer/hints";
import { ItemWindow } from "../../items/ItemWindow";
import type { ConversationSession } from "../../lib/conversation/session";
import type { Event } from "../../lib/conversation/types";
import { listStartLine, subagentListLines, type SubagentListRow } from "../../lib/subagent/lines";
import { NfIcon, type NfIconName } from "../NfIcon";
import { useTicks, type Schedule } from "../working-line";
import "./SubagentList.css";

export const subagentListView = "subagents";

const statusIcons: Record<SubagentListRow["status"], NfIconName> = {
  completed: "check",
  running: "loading",
  failed: "close",
  stopped: "debug_stop",
  unknown: "question",
};

function renderRow(row: SubagentListRow) {
  return (
    <div className="subagent-grid">
      <span
        className="subagent-name truncate text-[14px] font-medium"
        style={{ paddingLeft: `min(50%, ${row.depth}rem)` }}
      >
        {row.depth > 0 ? <span aria-hidden="true">└ </span> : null}
        {row.name}
      </span>
      {"  "}
      <span
        className={`subagent-status flex items-center ${row.tone === "doing" || row.tone === "wait" ? "font-bold" : "font-medium"}`}
        style={{ color: `var(--color-${row.tone})` }}
      >
        <NfIcon name={statusIcons[row.status]} size={15} />
        <span>{row.word}</span>
      </span>
      {"  "}
      <span className="subagent-count text-right text-[12px] text-muted tabular-nums">
        <span className="subagent-label">{row.tools}</span>
        <span className="subagent-wrench leading-none">
          <NfIcon name="tools" size={14} />
        </span>
        <span className="inline-block min-w-[3ch] max-w-full text-right">{row.count}</span>
      </span>
      {"  "}
      <time
        className="text-right text-[12px] text-muted tabular-nums"
        aria-label={`開始 ${row.started}`}
      >
        {row.time}
      </time>
      {"  "}
      <span
        className="subagent-work text-right text-[12px] text-muted tabular-nums"
        aria-label={`作業時間 ${row.worked}`}
      >
        {row.work}
      </span>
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

export function SubagentList({
  session,
  now,
  schedule,
  open,
}: {
  session: ConversationSession;
  now(this: void): number;
  schedule: Schedule;
  open(this: void, agent: Subagent<Event>): void;
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const agents = useMemo(
    () => collectSubagents(snapshot.data ? session.eventRecords() : []),
    [snapshot, session],
  );
  const running = agents.some((agent) => agent.runs.some((run) => run.status === "running"));
  const tick = useTicks(schedule, 30_000, running);
  const { lines, count } = useMemo(
    () => ({
      lines: subagentListLines(agents, now(), open, renderRow),
      count: agents.length,
    }),
    [agents, now, open, tick],
  );
  const title = snapshot.data?.conversation.title ?? "";
  const loaded =
    snapshot.data !== null && session.receivedThrough() >= snapshot.data.conversation.lastSeq;
  const { controller } = session;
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
      title={`サブエージェント: ${title}`}
      side="right"
      preserveCommandFocus
      beforeFocus={() => controller.cancelVimSearch("conversation")}
      heading={
        <span className="subagent-title">
          <span>サブエージェント</span>
          <small className="justify-self-start text-[12px] font-medium text-muted">{count}件</small>
          <span className="subagent-subject truncate font-medium text-muted">{title}</span>
        </span>
      }
      aside={
        <span className="subagent-actions grid grid-flow-col auto-cols-[minmax(0,max-content)] items-center font-normal whitespace-nowrap">
          {controller.right.state().stack.length > 0 ? button("view.prev", "戻る") : null}
          {button("right.close", "閉じる")}
        </span>
      }
      columnHeader={
        count > 0 ? (
          <div
            ref={alignColumns}
            className="subagent-grid subagent-columns shrink-0 border-b border-line pr-3 pl-5 text-[12px] text-muted"
          >
            <span>状態</span>
            <span>作業内容</span>
            <span className="text-right">ツール</span>
            <span className="text-right">開始時刻</span>
            <span className="text-right">作業時間</span>
          </div>
        ) : null
      }
    >
      <ItemWindow
        side="right"
        viewName={subagentListView}
        widthContainer="frame"
        preserveRowPosition
        focusOnPick={(line) => {
          if (line.kind === "row") finishSearch();
        }}
        lines={lines}
        startLine={listStartLine}
        initialPosition={count > 0 ? { line: listStartLine, pending: !loaded } : undefined}
        restorePosition={false}
        ready={snapshot.data !== null}
        onReady={() => {}}
      />
    </Frame>
  );
}
