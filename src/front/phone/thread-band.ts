import type { Thread } from "../../shared/stock";

export type ThreadBandView =
  | { kind: "hidden" }
  | { kind: "unknown"; label: string }
  | { kind: "shown"; total: number; waiting: number; unread: number; label: string };

const waitingStates: ReadonlySet<Thread["runState"]> = new Set([
  "waiting_answer",
  "waiting_permission",
  "failed",
  "usage_limited",
]);

export function threadBand({
  threads,
  loaded,
  hidden,
}: {
  threads: readonly Thread[];
  loaded: boolean;
  hidden: boolean;
}): ThreadBandView {
  if (hidden) return { kind: "hidden" };
  if (!loaded) return { kind: "unknown", label: "スレッド。スレッドの一覧を開く" };
  if (threads.length === 0) return { kind: "hidden" };
  const live = threads.filter((thread) => thread.closedAt === null);
  const waiting = live.filter((thread) => waitingStates.has(thread.runState)).length;
  const unread = live.filter((thread) => thread.unread).length;
  const label = `スレッド ${threads.length} 件${waiting > 0 ? `、判断待ち ${waiting} 件` : ""}${unread > 0 ? `、新しい回答 ${unread} 件` : ""}。スレッドの一覧を開く`;
  return { kind: "shown", total: threads.length, waiting, unread, label };
}
