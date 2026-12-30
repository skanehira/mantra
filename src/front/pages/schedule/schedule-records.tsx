import { useState } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 画面を開いているあいだ配信を購読し、離れたら外す
import { useEffect } from "react";
import useSWR from "swr";
import type { ScheduleDeliveryView } from "../../../shared/schedule/api";
import type { ServerMessage } from "../../../shared/ws";
import { formatLocalDateTime } from "../../../shared/schedule/timing-format";
import type { ScheduleApi } from "../../lib/schedule/api";
import { Skeleton } from "../../shell/loading";

const pageSize = 20;

type DeliveryPage = {
  deliveries: ScheduleDeliveryView[];
  hasMore: boolean;
  historyPruned: boolean;
};

type RecordsState = {
  first: DeliveryPage | undefined;
  deliveries: ScheduleDeliveryView[];
  hasMore: boolean;
  historyPruned: boolean;
  loadingMore: boolean;
  moreError: string | null;
};

export function ScheduleRecords({
  taskId,
  api,
  timeZone,
  subscribeChanges,
  openUrl,
  phone = false,
}: {
  taskId: string;
  api: ScheduleApi;
  timeZone: string;
  subscribeChanges?: (topic: string, listener: (message?: ServerMessage) => void) => () => void;
  openUrl?: (url: string) => void;
  phone?: boolean;
}) {
  const {
    data: firstPage,
    error: reloadError,
    mutate,
  } = useSWR(["schedule-deliveries", taskId], () => api.deliveries(taskId, { limit: pageSize }), {
    shouldRetryOnError: false,
  });
  const [records, setRecords] = useState<RecordsState>({
    first: undefined,
    deliveries: [],
    hasMore: false,
    historyPruned: false,
    loadingMore: false,
    moreError: null,
  });
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    const off = subscribeChanges?.("app", (message) => {
      if (!message || message.type === "schedule_changed") void mutate();
    });
    return () => off?.();
  }, [mutate, subscribeChanges]);

  let current = records;
  if (firstPage !== undefined && records.first !== firstPage) {
    current = {
      first: firstPage,
      deliveries: firstPage.deliveries,
      hasMore: firstPage.hasMore,
      historyPruned: firstPage.historyPruned,
      loadingMore: false,
      moreError: null,
    };
    setRecords(current);
  }

  const loadMore = async () => {
    const before = current.deliveries.at(-1)?.seq;
    if (before === undefined || current.loadingMore) return;
    const first = firstPage;
    setRecords((previous) => ({ ...previous, loadingMore: true, moreError: null }));
    try {
      const page = await api.deliveries(taskId, { limit: pageSize, before });
      setRecords((previous) =>
        previous.first !== first
          ? previous
          : {
              ...previous,
              deliveries: [...previous.deliveries, ...page.deliveries],
              hasMore: page.hasMore,
              historyPruned: page.historyPruned,
              loadingMore: false,
            },
      );
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "配達の記録を読み込めませんでした。";
      setRecords((previous) =>
        previous.first !== first
          ? previous
          : { ...previous, moreError: message, loadingMore: false },
      );
    }
  };

  const reload = () => {
    setRecords((previous) => ({ ...previous, moreError: null }));
    void mutate();
  };

  const loading = firstPage === undefined && !reloadError;
  const error = reloadError
    ? reloadError instanceof Error
      ? reloadError.message
      : "配達の記録を読み込めませんでした。"
    : current.moreError;

  if (loading && current.deliveries.length === 0)
    return (
      <div aria-label="配達の記録を読み込み中">
        <Skeleton side="main" />
      </div>
    );
  return (
    <div className="mt-4" data-schedule-records="">
      <p className="text-[12px] text-muted">配達した記録です。新しい順に 20 件ずつ読み込みます。</p>
      {error ? (
        <div role="alert" className="mt-2 flex items-center gap-2 text-[13px] text-wait">
          <span className="flex-1">{error}</span>
          <button
            type="button"
            className={`shrink-0 rounded-md border border-line bg-surface px-3 ${
              phone ? "min-h-11 text-[15px]" : "h-8"
            }`}
            onClick={reload}
          >
            再読み込み
          </button>
        </div>
      ) : null}
      {!loading && current.deliveries.length === 0 && !error ? (
        <p className="py-6 text-[13px] text-muted">配達の記録はまだありません</p>
      ) : null}
      {current.deliveries.map((delivery) => {
        const lines = delivery.prompt.split("\n");
        const truncated = lines.length > 3 && !expanded.has(delivery.seq);
        const shown = truncated ? lines.slice(0, 3).join("\n") : delivery.prompt;
        const openable = delivery.conversationAvailable && delivery.conversationTitle !== null;
        return (
          <div key={delivery.seq} className="mt-3 rounded-lg border border-line bg-ground p-3">
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-muted">
              <span className="font-mono text-ink">
                {formatLocalDateTime(delivery.occurrenceAt, timeZone)}
              </span>
              <button
                type="button"
                disabled={!openable || !openUrl}
                onClick={() =>
                  openUrl?.(`/conversations/${encodeURIComponent(delivery.conversationId)}`)
                }
                className={`rounded border border-line bg-surface px-2 ${
                  phone ? "min-h-11 text-[15px]" : ""
                } ${openable ? "text-accent" : "text-muted"}`}
              >
                {openable
                  ? `会話「${delivery.conversationTitle}」を開く`
                  : delivery.conversationTitle === null
                    ? "会話が見つかりません"
                    : "会話を開けません"}
              </button>
            </div>
            <p className="mt-2 text-[13px] whitespace-pre-wrap">{shown}</p>
            {lines.length > 3 ? (
              <button
                type="button"
                className="mt-1 text-[12px] text-accent"
                onClick={() =>
                  setExpanded((previous) => {
                    const next = new Set(previous);
                    if (next.has(delivery.seq)) next.delete(delivery.seq);
                    else next.add(delivery.seq);
                    return next;
                  })
                }
              >
                {expanded.has(delivery.seq) ? "折りたたむ" : "全文を表示"}
              </button>
            ) : null}
          </div>
        );
      })}
      {current.hasMore ? (
        <button
          type="button"
          disabled={current.loadingMore}
          className={`mt-3 rounded-md border border-line bg-surface px-4 ${
            phone ? "min-h-11 w-full text-[15px]" : "h-9 text-[13px]"
          }`}
          onClick={() => void loadMore()}
        >
          さらに読み込む
        </button>
      ) : null}
      {!current.hasMore && current.historyPruned ? (
        <p className="mt-3 text-[12px] text-muted">
          古い配達の記録は消えました (タスクごとに最新 200 件・30 日分を残します)
        </p>
      ) : null}
    </div>
  );
}
