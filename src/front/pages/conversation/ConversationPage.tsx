import { useContext, useRef, useSyncExternalStore, type ReactNode } from "react";
import { queuedStockIds } from "../../../shared/conversation/api";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 会話画面のキーと入力欄の操作を登録し、画面を離れると解除する
import { useEffect } from "react";
import { Buffer } from "../../buffer/Buffer";
import { SplitWindowContext } from "../../buffer/controller";
import type { BufferMarks } from "../../buffer/marks";
import { Frame } from "../../buffer/Frame";
import type { ColumnDef } from "../../buffer/line";
import type { ConversationSession } from "../../lib/conversation/session";
import {
  workingSource,
  type WorkMonitor,
  type WorkingTarget,
} from "../../lib/conversation/work-monitor";
import { conversationDisplay } from "./tool-images";

const loading = [{ kind: "skeleton" as const, text: "読み込み中" }];
export function ConversationPage({
  session,
  activity,
  openAtTail = false,
  subscribe,
  recordSeq,
  recordLine,
  recordColumn,
  recordEnd,
  queuedStockId,
  marks,
  positionKey,
  title,
  tabs,
  columns,
  monitor,
  aside,
  scheduleNew,
}: {
  session: ConversationSession;
  activity?: ReactNode;
  openAtTail?: boolean;
  subscribe?: (session: ConversationSession, monitor?: WorkMonitor, splitId?: string) => () => void;
  recordSeq?: number;
  recordLine?: number;
  recordColumn?: number;
  recordEnd?: { seq: number; line: number };
  queuedStockId?: string;
  marks?: BufferMarks;
  positionKey?: string;
  title?: string;
  tabs?: ReactNode;
  columns?: ColumnDef[];
  monitor?: WorkMonitor;
  aside?: ReactNode;
  scheduleNew?: {
    subscribe: (topic: string, listener: (message?: { type: string }) => void) => () => void;
    loadTask: () => Promise<{ id: string } | null>;
    openTask: (taskId: string) => void;
  };
}) {
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const scheduleNewRef = useRef(scheduleNew);
  scheduleNewRef.current = scheduleNew;
  const scheduleNewSubscribe = scheduleNew?.subscribe;
  const scheduleNewOpened = useRef(false);
  const { data } = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  useEffect(() => {
    if (!scheduleNewSubscribe) return;
    const off = scheduleNewSubscribe("app", (message) => {
      if (message && message.type !== "schedule_changed") return;
      const config = scheduleNewRef.current;
      if (!config || scheduleNewOpened.current) return;
      void config
        .loadTask()
        .then((task) => {
          if (!task || scheduleNewOpened.current) return;
          scheduleNewOpened.current = true;
          config.openTask(task.id);
        })
        .catch(() => undefined);
    });
    return off;
  }, [scheduleNewSubscribe, session.id]);
  useEffect(() => {
    const disconnect = session.connect(monitor, splitId);
    const unsubscribe = subscribe?.(session, monitor, splitId);
    return () => {
      unsubscribe?.();
      disconnect();
    };
  }, [session, subscribe, monitor, splitId]);
  const working: WorkingTarget = {
    session,
    source: monitor ?? workingSource(session),
  };
  return (
    <Frame
      title={title ?? (data ? data.conversation.title || "(題名なし)" : "会話")}
      side="main"
      active
      aside={aside}
    >
      {tabs}
      <Buffer
        side="main"
        conversation
        viewName="conversation"
        posKey={positionKey ?? `/conversations/${session.id}:main`}
        lines={loading}
        display={conversationDisplay(session.id)}
        working={working}
        marks={marks}
        columns={columns}
        followTail
        scrollPastEnd
        beforeSearch={() => session.ensureAllLoaded()}
        onTopReached={() => {
          void session.loadOlder();
        }}
        restorePosition={
          queuedStockId === undefined &&
          (recordSeq !== undefined ||
            (!openAtTail &&
              (session.controller.options.restoringPosition === true || !session.recap)))
        }
        onReady={(handle) => {
          session.bind(handle, openAtTail);
          if (queuedStockId) {
            const id = session
              .snapshot()
              .data?.queue.find((item) => queuedStockIds(item).includes(queuedStockId))?.id;
            const index = id
              ? session
                  .bodyLines()
                  .findIndex((line) => line.kind === "queued" && line.id === `queue:${id}`)
              : -1;
            if (index >= 0) handle.jumpTo(index, { remember: false });
            else session.controller.notify("選んだ届く前の指示が見つかりません");
            return;
          }
          if (recordSeq === undefined) return;
          const jump = (target: { seq: number; seqLine?: number } | undefined) => {
            const found = handle.findSeq(
              target?.seq ?? recordSeq,
              target ? target.seqLine : recordLine,
            );
            if (found === null) return;
            handle.jumpTo(found, { remember: false, column: recordColumn });
            if (recordEnd)
              session.flashLines(
                handle,
                found,
                handle.findSeq(recordEnd.seq, recordEnd.line) ?? found,
              );
          };
          let record = handle.findSeq(recordSeq, recordLine);
          if (record === null) {
            if (recordLine !== undefined) session.expandDiff(recordSeq, true);
            const target = session.openRecord(recordSeq, recordLine);
            if (target instanceof Promise) {
              void target
                .then(jump)
                .catch((error: unknown) =>
                  session.controller.notify(
                    error instanceof Error ? error.message : "開けませんでした",
                    "error",
                  ),
                );
              return;
            }
            jump(target);
            return;
          }
          jump({ seq: recordSeq, ...(recordLine === undefined ? {} : { seqLine: recordLine }) });
        }}
      />
      {activity}
    </Frame>
  );
}
