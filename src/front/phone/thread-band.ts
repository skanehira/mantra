import type { Thread } from "../../shared/stock";

export type ThreadBandView =
  | { kind: "hidden" }
  | { kind: "unknown"; label: string }
  | { kind: "shown"; total: number; label: string };

export type StockBandView = { kind: "hidden" } | { kind: "shown"; total: number; label: string };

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
  const live = threads.filter((thread) => thread.closedAt === null);
  if (live.length === 0) return { kind: "hidden" };
  return {
    kind: "shown",
    total: threads.length,
    label: `スレッド ${threads.length} 件。スレッドの一覧を開く`,
  };
}

export function stockBand({
  count,
  loaded,
  hidden,
}: {
  count: number;
  loaded: boolean;
  hidden: boolean;
}): StockBandView {
  if (hidden || !loaded || count === 0) return { kind: "hidden" };
  return { kind: "shown", total: count, label: `ストック ${count} 件。ストックの一覧を開く` };
}
