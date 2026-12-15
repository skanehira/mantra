import { useCallback, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { ImprovementDetail, ImprovementItem } from "../../../shared/api/improvements";
import type { ReadyScreen } from "../../App";
import type { BufferController } from "../../buffer/controller";
import { eventKey } from "../../buffer/keymap/notation";
import {
  batchWords,
  cardStatus,
  confirmText,
  operationNote,
  rejectInput,
  targetNames,
  type LocalOutcome,
} from "../../lib/improvement-words";
import {
  canCheck,
  pruneChecks,
  toggleCheck,
  type ImprovementCheck,
} from "../../lib/improvement-check";
import {
  createImprovementsStore,
  ImprovementApiError,
  reviewCount,
  type ImprovementsApi,
  type ImprovementsStore,
} from "../../lib/improvements-api";
import { routeUrl } from "../../lib/routes";
import {
  confirmTransition,
  initialConfirm,
  type ConfirmEffect,
  type ConfirmEvent,
} from "./apply-confirm";
import {
  batchTransition,
  initialBatch,
  type BatchEffect,
  type BatchEvent,
} from "./batch-apply-confirm";
import { fileAnchor, ImprovementBody, toneClass } from "./improvement-detail";
import { improvementWork } from "../../lib/improvement-work";
import { WorkProgressBar } from "../../components/working-line";
import type { ImprovementState } from "../../../shared/settings/improvement";

export const improvementsTitle = "改善案";
const noQuoteMessage =
  "改善案には質問と指示を付けられません。直してほしい点は「直す点を書いて作り直す」で書きます";
const roundText = (at: string) =>
  `閉じた会話から教訓を拾い、急ぎのものは 5 分後、ほかは毎日 04:00 にまとめます。最後にまとめた時刻: ${at}`;
const keyHints = {
  list: "j / k　改善案を選ぶ　　Enter　開く　　x　チェック　　l　詳細へ",
  detail: "Tab　次のボタン　　Enter　押す　　j / k　スクロール　　h　一覧へ",
};
const focusable = "button, a[href]";

export type ImprovementsPlace = { selected: string | null; area: "list" | "detail" };
type Props = {
  controller: BufferController;
  store: ImprovementsStore;
  api: Pick<ImprovementsApi, "apply" | "applyMany" | "reject" | "regenerate" | "round">;
  formatTime: (at: number) => string;
  place?: { read: () => ImprovementsPlace | null; remember: (place: ImprovementsPlace) => void };
  checks?: {
    read: () => ImprovementCheck[];
    remember: (checks: ImprovementCheck[]) => void;
  };
};
const checkHint = "x かカードの左のチェックボックスでチェックすると、まとめて反映できます";

function RoundProgress({ state }: { state: ImprovementState }) {
  const work = improvementWork(state, []);
  if (!work) return null;
  return (
    <>
      <p className="mt-1 leading-5">
        <span className="text-doing">{work.text}</span>
        {work.count === null ? null : (
          <>
            {"　"}
            <span className="whitespace-nowrap text-muted tabular-nums">{work.count}</span>
          </>
        )}
      </p>
      {work.percent === null ? null : <WorkProgressBar percent={work.percent} className="mt-0.5" />}
    </>
  );
}

function RoundBox({
  store,
  api,
  controller,
  formatTime,
}: Pick<Props, "store" | "api" | "controller" | "formatTime">) {
  const { round } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [sending, setSending] = useState(false);
  const state = round?.state;
  const start = async () => {
    setSending(true);
    try {
      await api.round();
      await store.reloadRound();
    } catch (error) {
      controller.notify(
        error instanceof Error ? error.message : "回を始められませんでした。",
        "error",
      );
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="rounded-md border border-line bg-surface p-2.5 text-[12px] text-muted">
      <p>{roundText(state?.lastStartedAt ? formatTime(state.lastStartedAt) : "まだありません")}</p>
      {state?.lastError ? (
        <p className="mt-1 text-wait">最後の回の失敗: {state.lastError}</p>
      ) : null}
      {round && !round.enabled ? (
        <p className="mt-2">改善を止めています。設定の画面で動かすと、まとめられます</p>
      ) : state?.running ? (
        <div className="mt-2">
          <p role="status" className="text-doing">
            <span aria-hidden="true" className="mr-1 inline-block animate-spin">
              ◌
            </span>
            まとめています。終わると一覧を読み直します
          </p>
          {state.progress ? <RoundProgress state={state} /> : null}
        </div>
      ) : (
        <button
          type="button"
          disabled={sending}
          className="mt-2 rounded border border-line bg-surface px-3 py-1 text-[13px] text-accent disabled:opacity-60"
          onClick={() => void start()}
        >
          今すぐまとめる
        </button>
      )}
    </div>
  );
}

type CardCheck = { checked: boolean; disabled: boolean; onToggle: () => void };

function Card({
  item,
  selected,
  local,
  formatTime,
  check,
  onChoose,
}: {
  item: ImprovementItem;
  selected: boolean;
  local: LocalOutcome | undefined;
  formatTime: (at: number) => string;
  check: CardCheck | null;
  onChoose: () => void;
}) {
  const status = cardStatus(item, local);
  return (
    <div className="relative mt-2">
      {check ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={check.checked}
          aria-label={`「${item.title}」をチェック`}
          tabIndex={-1}
          disabled={check.disabled}
          className={`absolute top-[11px] left-2.5 grid h-4 w-4 place-items-center rounded-[3px] border text-[11px] leading-none ${check.checked ? "border-accent bg-accent text-white" : "border-muted bg-surface"}`}
          onClick={check.onToggle}
        >
          {check.checked ? "✓" : ""}
        </button>
      ) : null}
      <button
        type="button"
        data-improvement-card={item.id}
        aria-current={selected ? "true" : undefined}
        className={`block w-full rounded-[6px] border border-line px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-accent ${selected ? "bg-sel/40" : "bg-surface"}`}
        onClick={onChoose}
      >
        <div className={`line-clamp-2 text-[14px] font-medium ${check ? "pl-6" : ""}`}>
          {item.title}
        </div>
        <div className="mt-1 flex text-[12px] text-muted">
          <span className="min-w-0 truncate">{targetNames(item.target, item.project).short}</span>
          <span className="ml-auto shrink-0 pl-2">{formatTime(item.createdAt)}</span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className={`min-w-0 truncate ${toneClass[status.tone]}`}>{status.text}</span>
          {item.loosensVerification ? (
            <span className="rounded border border-wait px-1 text-wait">
              検証を緩める変更を含む
            </span>
          ) : null}
          {item.kind === "revert" ? (
            <span className="rounded border border-line px-1">反映を戻す案</span>
          ) : null}
        </div>
      </button>
    </div>
  );
}

function CheckBand({
  items,
  batch,
  onSend,
  onClose,
}: {
  items: ImprovementItem[];
  batch: ReturnType<typeof batchTransition>["state"];
  onSend: () => void;
  onClose: (via: "clear" | "answer" | "blur") => void;
}) {
  const words = batchWords(items);
  return (
    <div className="rounded-md border border-line bg-raised p-2.5 text-[13px]">
      <p className="leading-5">
        <span className="font-bold">{words.heading}</span>
        <span className="block text-[12px] text-muted">{words.targets}</span>
      </p>
      {batch.kind === "confirming" ? (
        <div
          role="alertdialog"
          aria-label="まとめた反映の確認"
          className="mt-2"
          onBlur={(event) => {
            const left = !event.currentTarget.contains(event.relatedTarget);
            if (left && (event.relatedTarget || event.currentTarget.ownerDocument.hasFocus()))
              onClose("blur");
          }}
        >
          <p className="font-bold [overflow-wrap:anywhere]">{words.question}</p>
          <ul className="mt-1 text-[12px] leading-5 [overflow-wrap:anywhere]">
            {words.repositories.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {words.reverts ? <p className="text-[12px] leading-5">{words.reverts}</p> : null}
          {words.loosens ? (
            <p className="text-[12px] leading-5 font-bold text-wait">{words.loosens}</p>
          ) : null}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="rounded bg-accent px-3 py-1 text-[13px] text-white"
              onClick={onSend}
            >
              はい (y)
            </button>
            <button
              type="button"
              data-batch-no
              className="rounded border border-line bg-surface px-3 py-1 text-[13px]"
              onClick={() => onClose("answer")}
            >
              いいえ (n)
            </button>
          </div>
        </div>
      ) : batch.kind === "sending" ? (
        <p role="status" className="mt-2 text-doing">
          {batch.sent.length} 件を反映しています
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            data-batch-apply
            className="rounded bg-accent px-3 py-1 text-[13px] text-white"
            onClick={onSend}
          >
            {words.apply}
          </button>
          <button
            type="button"
            className="rounded border border-line bg-surface px-3 py-1 text-[13px]"
            onClick={() => onClose("clear")}
          >
            チェックをすべて外す
          </button>
        </div>
      )}
    </div>
  );
}

export function ImprovementsPage({ controller, store, api, formatTime, place, checks }: Props) {
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);
  const host = useRef<HTMLDivElement | null>(null);
  const storeRef = useRef(store);
  const carried = useRef<ImprovementDetail | null>(null);
  const detailPane = useRef<HTMLDivElement | null>(null);
  const [confirm, setConfirm] = useState(initialConfirm);
  const [local, setLocal] = useState<Record<string, LocalOutcome>>({});
  const localRef = useRef(local);
  const updateLocal = (
    change: (current: Record<string, LocalOutcome>) => Record<string, LocalOutcome>,
  ) => {
    localRef.current = change(localRef.current);
    setLocal(localRef.current);
  };
  const [checked, setChecked] = useState<ImprovementCheck[]>(() => checks?.read() ?? []);
  const checkedRef = useRef(checked);
  const [batch, setBatch] = useState(initialBatch);
  const batchRef = useRef(initialBatch);
  const pendingG = useRef(false);
  const wantDetail = useRef<{ id: string; from: Element | null } | null>(null);
  const [area, setArea] = useState(() => place?.read()?.area ?? "list");
  const items = snapshot.items ?? [];
  const entry = snapshot.detail;
  const detail = entry?.kind === "ready" ? entry.detail : null;
  const selected = snapshot.selected;

  const run = (effects: ConfirmEffect[], shown: ImprovementDetail | null) => {
    for (const effect of effects) {
      if (effect.type === "focus")
        requestAnimationFrame(() =>
          host.current
            ?.querySelector<HTMLButtonElement>(
              effect.target === "no" ? "[data-confirm-no]" : "[data-apply]",
            )
            ?.focus(),
        );
      else if (effect.type === "message") controller.notify(effect.text, "error");
      else if (effect.type === "reload") void storeRef.current.reload();
      else if (effect.type === "request" && shown) {
        const request = effect.request;
        api.apply(shown.id, effect.headCommit).then(
          () => {
            dropChecks([shown.id]);
            dispatch({ type: "response", request }, shown);
          },
          (error: unknown) =>
            dispatch(
              {
                type: "failure",
                request,
                status: error instanceof ImprovementApiError ? error.status : 0,
                message: error instanceof Error ? error.message : "反映できませんでした。",
              },
              shown,
            ),
        );
      }
    }
  };
  const confirmRef = useRef(initialConfirm);
  const dispatch = (event: ConfirmEvent, shown: ImprovementDetail | null = detail) => {
    const next = confirmTransition(confirmRef.current, event);
    confirmRef.current = next.state;
    setConfirm(next.state);
    run(next.effects, shown);
  };
  const dispatchRef = useRef(dispatch);
  const updateChecks = (next: ImprovementCheck[]) => {
    checkedRef.current = next;
    setChecked(next);
    checks?.remember(next);
  };
  const dropChecks = (ids: readonly string[]) =>
    updateChecks(checkedRef.current.filter((entry) => !ids.includes(entry.id)));
  const runBatch = (effects: BatchEffect[]) => {
    for (const effect of effects) {
      if (effect.type === "focus")
        requestAnimationFrame(() =>
          host.current
            ?.querySelector<HTMLButtonElement>(
              effect.target === "no" ? "[data-batch-no]" : "[data-batch-apply]",
            )
            ?.focus(),
        );
      else if (effect.type === "message") controller.notify(effect.text, effect.kind);
      else if (effect.type === "reload") void storeRef.current.reload();
      else if (effect.type === "uncheckAll") updateChecks([]);
      else if (effect.type === "uncheck") dropChecks(effect.ids);
      else if (effect.type === "request") {
        const { request, items: sent } = effect;
        api.applyMany(sent).then(
          () => {
            storeRef.current.keep(sent.map((entry) => entry.id));
            dispatchBatchRef.current({ type: "response", request });
          },
          (error: unknown) =>
            dispatchBatchRef.current({
              type: "failure",
              request,
              status: error instanceof ImprovementApiError ? error.status : 0,
              message: error instanceof Error ? error.message : "反映できませんでした。",
              ids: error instanceof ImprovementApiError ? error.ids : [],
            }),
        );
      }
    }
  };
  const dispatchBatch = (event: BatchEvent) => {
    const next = batchTransition(batchRef.current, event);
    batchRef.current = next.state;
    setBatch(next.state);
    runBatch(next.effects);
  };
  const dispatchBatchRef = useRef(dispatchBatch);
  const operated = (id: string) => localRef.current[id] !== undefined;
  const pruneRef = useRef((listed: ImprovementItem[]) => {
    const { removed } = pruneChecks(checkedRef.current, listed, operated);
    if (removed.length > 0) dispatchBatchRef.current({ type: "external", removed });
  });
  const settleLocal = useRef((next: ImprovementDetail) => {
    updateLocal((current) => {
      if (current[next.id] !== "regenerating") return current;
      if (next.state === "superseded") return { ...current, [next.id]: "regenerated" };
      if (!next.error?.startsWith("作り直せませんでした: ")) return current;
      const rest = { ...current };
      delete rest[next.id];
      return rest;
    });
  });

  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      host.current = element;
      storeRef.current = store;
      const unregister = controller.registerWindow("main", {
        name: improvementsTitle,
        view: "improvements",
        temporary: true,
        posKey: "improvements",
        url: controller.options.url ?? "/improvements",
        opening: controller.screenOpening(),
        contains: (target) => target instanceof Node && element.contains(target),
        focus: () => {
          if (element.contains(element.ownerDocument.activeElement)) return;
          const detail =
            place?.read()?.area === "detail"
              ? element.querySelector<HTMLElement>(
                  "[data-improvement-detail] button, [data-improvement-detail] a[href]",
                )
              : null;
          (
            detail ??
            element.querySelector<HTMLElement>('[data-improvement-card][aria-current="true"]') ??
            element.querySelector<HTMLElement>("[data-improvement-card]") ??
            element.querySelector<HTMLElement>("[data-improvement-list]")
          )?.focus();
        },
        lines: () => [],
        position: () => ({ line: 0, column: 0, topLine: 0 }),
        place() {},
        scrollCursor() {},
      });
      const watched = (previous: ImprovementDetail, next: ImprovementDetail) => {
        settleLocal.current(next);
        dispatchRef.current(
          {
            type: "external",
            state: next.state,
            headCommit: next.headCommit,
            shownHead: previous.headCommit,
            rejectedBy: next.rejectedBy,
          },
          next,
        );
      };
      const stopWatching = store.watch(watched);
      const previous = carried.current;
      carried.current = null;
      if (previous) {
        const shown = store.snapshot().detail;
        if (shown?.kind === "ready" && shown.detail.id === previous.id)
          watched(previous, shown.detail);
        else dispatchRef.current({ type: "open" });
      }
      const remembered = checks?.read();
      if (remembered && remembered !== checkedRef.current) {
        checkedRef.current = remembered;
        setChecked(remembered);
      }
      const stopListing = store.watchList((listed) => pruneRef.current(listed));
      const listed = store.snapshot().items;
      if (listed) pruneRef.current(listed);
      let leavingFrom: string | undefined;
      const stopLeaving = controller.onLeave(() => {
        leavingFrom = controller.options.url;
      });
      return () => {
        if (leavingFrom !== undefined) {
          const reopened =
            leavingFrom === controller.options.url && !controller.options.restoringPosition;
          dispatchRef.current({ type: "leave" });
          dispatchBatchRef.current({ type: reopened ? "reopen" : "leave" });
        } else {
          const shown = store.snapshot().detail;
          carried.current = shown?.kind === "ready" ? shown.detail : null;
        }
        host.current = null;
        stopWatching();
        stopListing();
        stopLeaving();
        unregister();
      };
    },
    [controller, store, place, checks],
  );

  const choose = (id: string, focusDetail: boolean, reveal = false) => {
    place?.remember({ selected: id, area: focusDetail ? "detail" : "list" });
    if (id !== selected) {
      dispatch({ type: "open" });
      controller.closePrompt();
      updateLocal((current) => {
        const next = { ...current };
        if (selected) delete next[selected];
        return next;
      });
      void store.select(id, reveal);
      controller.replaceViewUrl(routeUrl({ kind: "improvements", id }));
    }
    detailPane.current?.scrollTo?.({ top: 0 });
    if (focusDetail) moveToDetail(id, null);
  };
  const moveToDetail = (id: string | null, from: Element | null) => {
    if (id !== null && id === detail?.id) {
      wantDetail.current = null;
      detailPane.current?.querySelector<HTMLElement>(focusable)?.focus();
    } else
      wantDetail.current =
        id !== null && store.snapshot().detail?.kind === "loading" ? { id, from } : null;
  };
  const detailShown = (element: HTMLDivElement | null) => {
    const wanted = wantDetail.current;
    if (!element || !wanted || wanted.id !== element.dataset.improvementId) return;
    wantDetail.current = null;
    const focused = element.ownerDocument.activeElement;
    const stayed =
      focused === wanted.from ||
      focused?.getAttribute("data-improvement-card") === wanted.id ||
      focused?.hasAttribute("data-improvement-list");
    if (stayed && controller.snapshot().active === "main")
      element.querySelector<HTMLElement>(focusable)?.focus();
  };
  const detailFailed = (element: HTMLParagraphElement | null) => {
    if (element) wantDetail.current = null;
  };
  const cards = () =>
    Array.from(host.current?.querySelectorAll<HTMLButtonElement>("[data-improvement-card]") ?? []);
  const scrollToSection = (direction: 1 | -1) => {
    const pane = detailPane.current;
    if (!pane) return;
    const top = pane.getBoundingClientRect().top;
    const sections = Array.from(pane.querySelectorAll<HTMLElement>("[data-improvement-section]"));
    const offsets = sections.map((section) => section.getBoundingClientRect().top - top);
    const target =
      direction === 1
        ? offsets.find((offset) => offset > 1)
        : offsets.reverse().find((offset) => offset < -1);
    if (target !== undefined) pane.scrollBy?.({ top: target });
  };
  const openConversation = (conversationId: string, seq: number) =>
    void controller.navigate(`/conversations/${encodeURIComponent(conversationId)}?seq=${seq}`);
  const openIssue = (id: string) => void controller.navigate(routeUrl({ kind: "issue", id }));
  const openIssueDraft = () =>
    host.current
      ?.querySelector<HTMLElement>("[data-issue-draft]")
      ?.scrollIntoView({ block: "start" });
  const openFile = (path: string) =>
    host.current?.ownerDocument
      .getElementById(fileAnchor(path))
      ?.scrollIntoView({ block: "start" });
  const openCautions = () => {
    const box = host.current?.querySelector<HTMLElement>("[data-improvement-cautions]");
    box?.scrollIntoView({ block: "start" });
    host.current?.querySelector<HTMLButtonElement>("[data-apply]")?.focus();
  };
  const openInput = (kind: "reject" | "regenerate") => {
    if (!detail) return;
    const shown = detail;
    const focusButton = () =>
      requestAnimationFrame(() =>
        host.current?.querySelector<HTMLButtonElement>(`[data-open-input="${kind}"]`)?.focus(),
      );
    const reject = rejectInput(shown.kind);
    controller.openPrompt({
      label: kind === "reject" ? "却下の理由" : "直す点を書いて作り直す",
      target:
        kind === "reject" ? reject.target : "元の差分とこの指示を渡し、同じ教訓の改善案を作り直す",
      verb: kind === "reject" ? "却下する" : "作り直す",
      allowEmpty: kind === "reject" && reject.allowEmpty,
      ...(kind === "reject" ? { emptyMessage: "却下の理由を書いてください" } : {}),
      discardOnClose: true,
      escHint: "Esc 閉じる (書いた文は捨てる)",
      async submit(text) {
        if (kind === "reject") await api.reject(shown.id, text.trim() ? text : null);
        else await api.regenerate(shown.id, text);
        dropChecks([shown.id]);
        updateLocal((current) => ({
          ...current,
          [shown.id]: kind === "reject" ? "rejected" : "regenerating",
        }));
        void store.reload();
      },
      close: focusButton,
    });
  };

  const shownItem = (entry: ImprovementItem): ImprovementItem =>
    detail?.id === entry.id
      ? { ...entry, state: detail.state, error: detail.error, revertError: detail.revertError }
      : entry;
  const toggle = (id: string) => {
    const entry = items.find((candidate) => candidate.id === id);
    if (!entry || batch.kind === "sending" || !canCheck(shownItem(entry), operated(id))) return;
    const result = toggleCheck(checkedRef.current, entry);
    if (result.error) controller.notify(result.error, "error");
    else updateChecks(result.checks);
  };

  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const key = eventKey(event);
    const target = event.target as HTMLElement;
    const stop = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (batch.kind === "confirming") {
      if (key === "y") {
        stop();
        dispatchBatch({ type: "send", items: checkedRef.current });
        return;
      }
      if (key === "n" || key === "<Esc>" || key === "<C-[>") {
        stop();
        dispatchBatch({ type: "close", via: "answer" });
        return;
      }
    }
    if (confirm.kind === "confirming") {
      if (key === "y") {
        stop();
        if (detail) dispatch({ type: "send", headCommit: detail.headCommit });
        return;
      }
      if (key === "n" || key === "<Esc>" || key === "<C-[>") {
        stop();
        dispatch({ type: "close", focusLeft: false });
        return;
      }
    }
    const inList = !!target.closest("[data-improvement-list]");
    if (inList && key === "x") {
      stop();
      const id = target.getAttribute("data-improvement-card");
      if (id) toggle(id);
      return;
    }
    const list = cards();
    const index = list.findIndex((card) => card === target);
    if (inList && (key === "j" || key === "<Down>" || key === "k" || key === "<Up>")) {
      stop();
      const step = key === "j" || key === "<Down>" ? 1 : -1;
      const next = list[Math.max(0, Math.min(list.length - 1, index + step))];
      next?.focus();
      next?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (key === "l" && !target.closest("[data-improvement-detail]")) {
      stop();
      moveToDetail(selected, target);
      return;
    }
    if (key === "h") {
      stop();
      wantDetail.current = null;
      (list.find((card) => card.getAttribute("aria-current") === "true") ?? list[0])?.focus();
      return;
    }
    if (target.closest("[data-improvement-detail]")) {
      const pane = detailPane.current;
      const half = (pane?.clientHeight ?? 0) / 2;
      const scrolls: Record<string, () => void> = {
        j: () => pane?.scrollBy?.({ top: 40 }),
        "<Down>": () => pane?.scrollBy?.({ top: 40 }),
        k: () => pane?.scrollBy?.({ top: -40 }),
        "<Up>": () => pane?.scrollBy?.({ top: -40 }),
        "<C-d>": () => pane?.scrollBy?.({ top: half }),
        "<C-u>": () => pane?.scrollBy?.({ top: -half }),
        G: () => pane?.scrollTo?.({ top: pane.scrollHeight }),
        "}": () => scrollToSection(1),
        "{": () => scrollToSection(-1),
      };
      if (key === "g") {
        stop();
        if (pendingG.current) pane?.scrollTo?.({ top: 0 });
        pendingG.current = !pendingG.current;
        return;
      }
      pendingG.current = false;
      const scroll = key ? scrolls[key] : undefined;
      if (scroll) {
        stop();
        scroll();
        return;
      }
    }
    if (key === "<Tab>" || key === "<S-Tab>" || key === "<CR>") return;
    if ((key === "q" || key === "c") && controller.snapshot().prefix === controller.leader) {
      stop();
      controller.update({ prefix: "" });
      controller.notify(noQuoteMessage, "error");
      return;
    }
    controller.receiveItemKey(event.nativeEvent, "main", "improvements", {
      visual: () => false,
      exitVisual() {},
      escape() {},
      builtin: () => false,
      openField: () => false,
      editField: () => false,
      stepField: () => false,
      search: () => false,
      endSearch() {},
    });
  };

  const regenerating = !!(detail && local[detail.id] === "regenerating");
  const operations = detail ? (
    <section data-improvement-section className="mt-6">
      <h3 className="text-[14px] font-bold">操作</h3>
      {confirm.kind === "confirming" ? (
        <div
          role="alertdialog"
          aria-label="確認"
          className="mt-2 rounded-md bg-raised p-3"
          onBlur={(event) => {
            const left = !event.currentTarget.contains(event.relatedTarget);
            if (left && (event.relatedTarget || event.currentTarget.ownerDocument.hasFocus()))
              dispatch({ type: "close", focusLeft: true });
          }}
        >
          <p className="text-[14px] font-bold [overflow-wrap:anywhere]">{confirmText(detail)}</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="rounded bg-accent px-3 py-1 text-[13px] text-white"
              onClick={() => dispatch({ type: "send", headCommit: detail.headCommit })}
            >
              はい (y)
            </button>
            <button
              type="button"
              data-confirm-no
              className="rounded border border-line bg-surface px-3 py-1 text-[13px]"
              onClick={() => dispatch({ type: "close", focusLeft: false })}
            >
              いいえ (n)
            </button>
          </div>
        </div>
      ) : confirm.kind === "sending" ? (
        <p role="status" className="mt-2 text-[13px] text-doing">
          反映しています
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            data-apply
            className="rounded bg-accent px-3 py-1 text-[13px] text-white"
            onClick={() => dispatch({ type: "send", headCommit: detail.headCommit })}
          >
            反映する
          </button>
          <button
            type="button"
            data-open-input="reject"
            className="rounded border border-line bg-surface px-3 py-1 text-[13px]"
            onClick={() => openInput("reject")}
          >
            却下する
          </button>
          {detail.kind === "revert" ? null : (
            <button
              type="button"
              className="rounded border border-line bg-surface px-3 py-1 text-[13px]"
              data-open-input="regenerate"
              onClick={() => openInput("regenerate")}
            >
              直す点を書いて作り直す
            </button>
          )}
        </div>
      )}
      {confirm.kind === "sending" ? null : (
        <p className="mt-2 text-[12px] text-muted">{operationNote(detail)}</p>
      )}
    </section>
  ) : null;

  const outcome = detail ? local[detail.id] : undefined;
  const checkedItems = checked.flatMap((check) =>
    items.filter((entry) => entry.id === check.id).map(shownItem),
  );
  return (
    <section
      aria-label={improvementsTitle}
      className="@container flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <h2 className="flex h-9 shrink-0 items-center gap-3 pl-4 text-sm font-bold">
        {improvementsTitle}
        <span className="ml-auto pr-2 text-xs font-medium whitespace-nowrap text-muted">
          {keyHints[area]}
        </span>
      </h2>
      <div
        ref={attach}
        className="flex min-h-0 flex-1"
        onKeyDown={keydown}
        onFocus={(event) => {
          dispatchRef.current = dispatch;
          if (controller.snapshot().active !== "main") controller.focus("main");
          const focused = event.target.closest("[data-improvement-detail]") ? "detail" : "list";
          setArea(focused);
          place?.remember({ selected, area: focused });
        }}
      >
        <div
          data-improvement-list
          tabIndex={-1}
          className="flex w-[21rem] shrink-0 flex-col bg-ground @max-[48rem]:w-[16rem]"
        >
          <div className="flex items-baseline gap-2 px-3 pt-2 text-[13px] font-bold">
            レビューを待つ改善案
            <span className="text-muted">{reviewCount(items)}</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
            {items.map((entry) => {
              const shown = shownItem(entry);
              return (
                <Card
                  key={entry.id}
                  item={shown}
                  selected={entry.id === selected}
                  local={local[entry.id]}
                  formatTime={formatTime}
                  check={
                    canCheck(shown, local[entry.id] !== undefined)
                      ? {
                          checked: checked.some((check) => check.id === entry.id),
                          disabled: batch.kind === "sending",
                          onToggle: () => {
                            toggle(entry.id);
                            host.current
                              ?.querySelector<HTMLElement>(
                                `[data-improvement-card="${CSS.escape(entry.id)}"]`,
                              )
                              ?.focus();
                          },
                        }
                      : null
                  }
                  onChoose={() => choose(entry.id, true)}
                />
              );
            })}
            {snapshot.listError ? (
              <p className="mt-2 text-[13px] text-wait">{snapshot.listError}</p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-col gap-3 border-t border-line p-3 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-accent">
            {checkedItems.length > 0 ? (
              <CheckBand
                items={checkedItems}
                batch={batch}
                onSend={() => dispatchBatch({ type: "send", items: checkedRef.current })}
                onClose={(via) => dispatchBatch({ type: "close", via })}
              />
            ) : items.some((entry) => canCheck(shownItem(entry), local[entry.id] !== undefined)) ? (
              <p className="text-[12px] leading-5 text-muted">{checkHint}</p>
            ) : null}
            <RoundBox store={store} api={api} controller={controller} formatTime={formatTime} />
          </div>
        </div>
        <div
          ref={detailPane}
          data-improvement-detail
          className="min-w-0 flex-1 overflow-y-auto px-5 py-3 [&_:is(button,a):focus-visible]:outline-2 [&_:is(button,a):focus-visible]:outline-offset-2 [&_:is(button,a):focus-visible]:outline-accent"
        >
          {snapshot.items !== null && items.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <p className="font-bold">レビューを待つ改善案はありません</p>
              <p className="mt-1 max-w-[28rem] text-[13px] text-muted">
                閉じた会話から教訓を拾い、同じ教訓が別々の会話で 2
                回見つかると、改善案になります。04:00
                を待たずに作るときは、左下の「今すぐまとめる」を押します。
              </p>
            </div>
          ) : detail ? (
            <div key={detail.id} data-improvement-id={detail.id} ref={detailShown}>
              <ImprovementBody
                detail={outcome === "rejected" ? { ...detail, state: "rejected" } : detail}
                regenerating={outcome === "rejected" ? false : regenerating}
                stacked={false}
                operations={outcome === "rejected" ? null : operations}
                onOpenConversation={openConversation}
                onOpenFile={openFile}
                onCautions={openCautions}
                onOpenImprovement={(id) => choose(id, true, true)}
                onOpenIssue={openIssue}
                onOpenIssueDraft={openIssueDraft}
              />
            </div>
          ) : entry?.kind === "error" ? (
            <p ref={detailFailed} className="text-[13px] text-wait">
              {entry.message}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export function loadImprovementsScreen({
  controller,
  api,
  subscribe,
  formatTime,
  id,
  place,
  checks,
}: {
  controller: BufferController;
  api: ImprovementsApi;
  subscribe: Parameters<typeof createImprovementsStore>[0]["subscribe"];
  formatTime: (at: number) => string;
  id: string | undefined;
  place: NonNullable<Props["place"]>;
  checks?: Props["checks"];
}): Promise<ReadyScreen> {
  const store = createImprovementsStore({
    api,
    subscribe,
    settings: api.settings,
    selected: id ?? place.read()?.selected ?? null,
    listedOnly: !id,
    autoSelect: true,
    missing: () => {
      if (id) {
        controller.notify("改善案が見つかりません", "error");
        controller.replaceViewUrl("/improvements");
      }
      return store.select(store.snapshot().items?.[0]?.id ?? null);
    },
  });
  return store.open().then(() => ({
    kind: "ready",
    title: improvementsTitle,
    fullWindow: true,
    content: (
      <ImprovementsPage
        controller={controller}
        store={store}
        api={api}
        formatTime={formatTime}
        place={place}
        checks={checks}
      />
    ),
  }));
}
