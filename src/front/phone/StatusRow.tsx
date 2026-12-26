import { useSyncExternalStore } from "react";
import { turnProgress } from "../../shared/activity/last-action";
import { WorkingLine, type MotionPreference, type Schedule } from "../components/working-line";
import type { ConversationStore } from "../lib/conversation/conversation-store";
import { displayedWorkTime } from "../lib/conversation/work-monitor";
import type { StatusLineElement } from "../lib/status-line/format";
import { Sheet, SheetButton } from "./parts";

export function StatusRow({ connected, text }: { connected: boolean; text: string }) {
  if (connected && !text) return null;
  return (
    <div
      role="status"
      aria-label="状況の行"
      className="flex h-6 shrink-0 items-center gap-2 overflow-hidden border-t border-line bg-ground px-3 text-xs"
    >
      {connected ? null : <span className="shrink-0 font-bold text-wait">つながりません</span>}
      {text ? (
        <span className="min-w-0 truncate whitespace-nowrap font-mono text-muted">{text}</span>
      ) : null}
    </div>
  );
}

export function ConversationWorking({
  store,
  stage,
  motion,
  now,
  schedule,
}: {
  store: ConversationStore;
  stage: { label: string } | null;
  motion: MotionPreference;
  now: () => number;
  schedule: Schedule;
}) {
  const { data } = useSyncExternalStore(store.subscribe, store.snapshot);
  const signals = useSyncExternalStore(store.subscribeWorking, store.workingSnapshot);
  const reduced = useSyncExternalStore(motion.subscribe, motion.snapshot);
  if (data?.conversation.runState !== "working") return null;
  const turn = turnProgress(store.events);
  const workTime =
    store.receivedThrough() >= data.conversation.lastSeq ? displayedWorkTime(store.events) : null;
  return (
    <span aria-label="作業中の状況" aria-live="off" className="tabular-nums text-doing">
      <WorkingLine
        status={{
          action: turn.action,
          turnStartedAt: turn.startedAt,
          outputTokens: signals.outputTokens,
          decode: signals.decode,
          decodeReceivedAt: signals.decodeReceivedAt,
          heldRate: signals.heldRate,
          online: signals.online,
          runnerConnected: signals.runnerConnected,
          stage: stage ? { label: stage.label, workTime } : null,
        }}
        still={reduced || !signals.online}
        now={now}
        schedule={schedule}
      />
    </span>
  );
}

export function StatusSheet({
  elements,
  onClose,
  onOpenSettings,
}: {
  elements: StatusLineElement[];
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <Sheet title="状況" onClose={onClose}>
      {elements.length === 0 ? (
        <p className="px-4 py-3 text-[13px] text-muted">出す値はまだありません</p>
      ) : (
        <dl>
          {elements.map((element) => (
            <div key={element.name} className="flex gap-3 border-b border-line px-4 py-2">
              <dt className="w-24 shrink-0 text-[13px] text-muted">{element.name}</dt>
              <dd className="min-w-0 break-all font-mono text-[13px]">{element.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <SheetButton label="会話の設定" onPress={onOpenSettings} />
    </Sheet>
  );
}
