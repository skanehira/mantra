import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import {
  optionalRejectReason,
  type ImprovementDetail,
  type ImprovementItem,
} from "../../../shared/api/improvements";
import {
  canCheck,
  pruneChecks,
  toggleCheck,
  type ImprovementCheck,
} from "../../lib/improvement-check";
import { routeUrl } from "../../lib/routes";
import { cardStatus, headline, targetNames } from "../../lib/improvement-words";
import {
  createImprovementsStore,
  ImprovementApiError,
  reviewCount,
  type ImprovementsApi,
  type ImprovementsStore,
} from "../../lib/improvements-api";
import {
  fileAnchor,
  ImprovementBody,
  toneClass,
} from "../../pages/improvements/improvement-detail";
import { ScreenMessage, Sheet, TopBar } from "../parts";
import type { PhoneNavigation } from "../routes";
import type { ServerMessage } from "../../../shared/ws";
import {
  checkModeTransition,
  initialCheckMode,
  type CheckModeEffect,
  type CheckModeEvent,
} from "./improvement-check-mode";

export type PhoneImprovementServices = {
  api: ImprovementsApi;
  subscribe: (topic: string, receive: (message?: ServerMessage) => void) => () => void;
  count: ImprovementsStore;
  formatTime: (at: number) => string;
  flash: (text: string) => void;
};
type Props = { services: PhoneImprovementServices; navigation: PhoneNavigation };
const staleMessage = "改善案が変わったので、読み直しました。もう一度確かめてください";

export function ImprovementsRow({
  store,
  navigation,
}: {
  store: ImprovementsStore;
  navigation: Pick<PhoneNavigation, "open">;
}) {
  const { items } = useSyncExternalStore(store.subscribe, store.snapshot);
  const count = reviewCount(items ?? []);
  if (count === 0) return null;
  return (
    <button
      type="button"
      className="flex min-h-11 w-full items-center gap-2 border-b border-line bg-surface px-4 text-left text-[15px]"
      onClick={() => navigation.open("/improvements")}
    >
      <span className="font-bold">改善案 {count} 件</span>
      <span className="text-[13px] text-muted">レビューを待っています</span>
    </button>
  );
}

function RoundRow({
  store,
  services,
}: {
  store: ImprovementsStore;
  services: PhoneImprovementServices;
}) {
  const { round } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [sending, setSending] = useState(false);
  const state = round?.state;
  const start = async () => {
    setSending(true);
    try {
      await services.api.round();
      await store.reloadRound();
    } catch (error) {
      services.flash(error instanceof Error ? error.message : "回を始められませんでした。");
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="border-b border-line px-4 py-3 text-[12px] text-muted">
      {state?.running ? (
        <p role="status" className="text-doing">
          <span aria-hidden="true" className="mr-1 inline-block animate-spin">
            ◌
          </span>
          まとめています。終わると一覧を読み直します
        </p>
      ) : (
        <p>
          閉じた会話から教訓を拾い、急ぎのものは 5 分後、ほかは毎日 04:00
          にまとめます。最後にまとめた時刻:{" "}
          {state?.lastStartedAt ? services.formatTime(state.lastStartedAt) : "まだありません"}
        </p>
      )}
      {state?.lastError ? (
        <p className="mt-1 text-wait">最後の回の失敗: {state.lastError}</p>
      ) : null}
      {round && !round.enabled ? (
        <p className="mt-2">改善を止めています。設定の画面で動かすと、まとめられます</p>
      ) : (
        <button
          type="button"
          disabled={sending || !!state?.running}
          className="mt-2 h-11 rounded border border-line bg-surface px-4 text-[15px] text-accent disabled:opacity-60"
          onClick={() => void start()}
        >
          今すぐまとめる
        </button>
      )}
    </div>
  );
}

export function ImprovementsListScreen({ services, navigation }: Props) {
  const [store] = useState(() =>
    createImprovementsStore({
      api: services.api,
      subscribe: services.subscribe,
      settings: services.api.settings,
    }),
  );
  const { items, listError } = useSyncExternalStore(store.subscribe, store.snapshot);
  const list = items ?? [];
  const [mode, setMode] = useState(initialCheckMode);
  const modeRef = useRef(initialCheckMode);
  const [checks, setChecks] = useState<ImprovementCheck[]>([]);
  const checksRef = useRef<ImprovementCheck[]>([]);
  const updateChecks = (next: ImprovementCheck[]) => {
    checksRef.current = next;
    setChecks(next);
  };
  const run = (effects: CheckModeEffect[]) => {
    for (const effect of effects) {
      if (effect.type === "message") services.flash(effect.text);
      else if (effect.type === "reload") void store.reload();
      else if (effect.type === "uncheckAll") updateChecks([]);
      else if (effect.type === "uncheck")
        updateChecks(checksRef.current.filter((entry) => !effect.ids.includes(entry.id)));
      else {
        const { request, items: sent } = effect;
        services.api.applyMany(sent).then(
          () => dispatchRef.current({ type: "response", request }),
          (error: unknown) =>
            dispatchRef.current({
              type: "failure",
              request,
              status: error instanceof ImprovementApiError ? error.status : 0,
              message: error instanceof Error ? error.message : "送れませんでした。",
              ids: error instanceof ImprovementApiError ? error.ids : [],
            }),
        );
      }
    }
  };
  const dispatch = (event: CheckModeEvent) => {
    const next = checkModeTransition(modeRef.current, event);
    modeRef.current = next.state;
    setMode(next.state);
    run(next.effects);
  };
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const watched = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      const stop = store.watchList((listed) => {
        const { removed } = pruneChecks(checksRef.current, listed, () => false);
        if (removed.length > 0) dispatchRef.current({ type: "external", removed });
      });
      return () => {
        stop();
        dispatchRef.current({ type: "leave" });
      };
    },
    [store],
  );
  const checking = mode.kind !== "normal";
  const toggle = (item: ImprovementItem) => {
    if (mode.kind !== "checking") return;
    const result = toggleCheck(checksRef.current, item);
    if (result.error) services.flash(result.error);
    else updateChecks(result.checks);
  };
  return (
    <>
      <TopBar
        title={checking ? `${checks.length} 件をチェックしています` : "改善案"}
        onBack={navigation.back}
        actions={
          <>
            <span className="pr-3 text-[13px] text-muted">
              レビューを待つ {reviewCount(list)} 件
            </span>
            {!checking && list.some((item) => canCheck(item, false)) ? (
              <button
                type="button"
                className="h-11 px-3 text-[14px] font-bold text-accent"
                onClick={() => dispatch({ type: "open" })}
              >
                まとめて反映
              </button>
            ) : null}
          </>
        }
      />
      <main ref={watched} className="flex-1 overflow-y-auto">
        <RoundRow store={store} services={services} />
        {items !== null && list.length === 0 ? (
          <div className="p-6">
            <p className="font-bold">レビューを待つ改善案はありません</p>
            <p className="mt-1 text-[13px] text-muted">
              同じ教訓が別々の会話で 2 回見つかると、改善案になります。
            </p>
          </div>
        ) : null}
        {list.map((item) => {
          const status = cardStatus(item);
          const checkable = checking && canCheck(item, false);
          const checked = checks.some((entry) => entry.id === item.id);
          return (
            <button
              key={item.id}
              type="button"
              role={checkable ? "checkbox" : undefined}
              aria-checked={checkable ? checked : undefined}
              className={`relative block w-full border-b border-line bg-surface px-4 py-2.5 text-left ${checking ? "pl-12" : ""} ${checking && !checkable ? "text-muted" : ""}`}
              onClick={() => {
                if (checkable) toggle(item);
                else if (!checking) navigation.open(`/improvements/${encodeURIComponent(item.id)}`);
              }}
            >
              {checkable ? (
                <span
                  aria-hidden="true"
                  className={`absolute top-3 left-4 grid h-6 w-6 place-items-center rounded-md border text-[14px] leading-none ${checked ? "border-accent bg-accent text-white" : "border-muted bg-surface"}`}
                >
                  {checked ? "✓" : ""}
                </span>
              ) : null}
              <div className="line-clamp-2 text-[15px]">{item.title}</div>
              <div className="mt-1 flex text-[12px] text-muted">
                <span className="min-w-0 truncate">
                  {targetNames(item.target, item.project).short}
                </span>
                <span className="ml-auto shrink-0 pl-2">{services.formatTime(item.createdAt)}</span>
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
          );
        })}
        {listError ? <p className="p-4 text-[13px] text-wait">{listError}</p> : null}
      </main>
      {checking ? (
        <div className="flex shrink-0 gap-2 border-t border-line bg-surface px-4 py-2">
          <button
            type="button"
            disabled={mode.kind === "sending"}
            className="h-11 rounded-lg border border-line px-4 text-[14px] disabled:opacity-60"
            onClick={() => dispatch({ type: "close" })}
          >
            やめる
          </button>
          <button
            type="button"
            disabled={mode.kind === "sending" || checks.length === 0}
            className="h-11 flex-1 rounded-lg bg-accent px-4 text-[14px] font-bold text-white disabled:bg-raised disabled:text-muted"
            onClick={() => dispatch({ type: "send", items: checksRef.current })}
          >
            チェックした {checks.length} 件を反映する
          </button>
        </div>
      ) : null}
    </>
  );
}

type SheetState = { kind: "reject" | "regenerate"; text: string; error: string | null } | null;

function Operations({
  detail,
  services,
  navigation,
  store,
  onSheet,
}: {
  detail: ImprovementDetail;
  services: PhoneImprovementServices;
  navigation: PhoneNavigation;
  store: ImprovementsStore;
  onSheet: (sheet: SheetState) => void;
}) {
  const [sending, setSending] = useState(false);
  const apply = async () => {
    setSending(true);
    try {
      await services.api.apply(detail.id, detail.headCommit);
      navigation.back();
    } catch (error) {
      if (error instanceof ImprovementApiError && error.status === 409) {
        services.flash(staleMessage);
        void store.reload();
      } else
        services.flash(
          `反映できませんでした: ${error instanceof Error ? error.message : "送れませんでした。"}`,
        );
    } finally {
      setSending(false);
    }
  };
  const button = "h-11 flex-1 rounded border px-3 text-[15px] disabled:opacity-60";
  return (
    <div className="flex shrink-0 gap-2 border-t border-line bg-surface p-3">
      <button
        type="button"
        className={`${button} border-line bg-surface`}
        onClick={() => onSheet({ kind: "reject", text: "", error: null })}
      >
        却下する
      </button>
      {detail.kind === "revert" ? null : (
        <button
          type="button"
          className={`${button} border-line bg-surface`}
          onClick={() => onSheet({ kind: "regenerate", text: "", error: null })}
        >
          作り直す
        </button>
      )}
      <button
        type="button"
        disabled={sending}
        className={`${button} border-accent bg-accent text-white`}
        onClick={() => void apply()}
      >
        反映する
      </button>
    </div>
  );
}

export function ImprovementScreen({ id, services, navigation }: Props & { id: string }) {
  const [store] = useState(() =>
    createImprovementsStore({ api: services.api, subscribe: services.subscribe, selected: id }),
  );
  const { detail: entry } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [openFiles, setOpenFiles] = useState<ReadonlySet<string> | null>(null);
  if (entry?.kind === "missing")
    return (
      <>
        <TopBar title="改善案" onBack={navigation.back} />
        <ScreenMessage message="改善案が見つかりません" navigation={navigation} />
      </>
    );
  if (entry?.kind === "error")
    return (
      <>
        <TopBar title="改善案" onBack={navigation.back} />
        <ScreenMessage
          message={entry.message}
          navigation={navigation}
          onReload={() => void store.reload()}
        />
      </>
    );
  if (entry?.kind !== "ready")
    return (
      <>
        <TopBar title="改善案" onBack={navigation.back} />
        <p role="status" className="p-6 text-muted">
          読み込んでいます
        </p>
      </>
    );
  const detail = entry.detail;
  const names = targetNames(detail.target, detail.project, detail.repository);
  const open = openFiles ?? new Set(detail.files.slice(0, 1).map((file) => file.path));
  const toggle = (path: string) => {
    const next = new Set(open);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setOpenFiles(next);
  };
  const optional = optionalRejectReason(detail.kind);
  const required = !!sheet && (sheet.kind === "regenerate" || !optional) && !sheet.text.trim();
  const submit = async () => {
    if (!sheet) return;
    try {
      if (sheet.kind === "reject")
        await services.api.reject(detail.id, sheet.text.trim() ? sheet.text : null);
      else await services.api.regenerate(detail.id, sheet.text);
      setSheet(null);
      navigation.back();
      services.flash(
        sheet.kind === "reject" ? "却下しました" : "作り直しを始めました。できると一覧に出ます",
      );
    } catch (error) {
      setSheet({
        ...sheet,
        error: `送れませんでした: ${error instanceof Error ? error.message : ""}`,
      });
    }
  };
  return (
    <>
      <TopBar
        title={`改善案　${names.full} (${detail.repository ?? ""})`}
        onBack={navigation.back}
      />
      <main className="flex-1 overflow-y-auto px-4 py-3">
        <ImprovementBody
          detail={detail}
          regenerating={false}
          stacked
          operations={null}
          onOpenConversation={(conversationId, seq) =>
            navigation.open(`/conversations/${encodeURIComponent(conversationId)}?seq=${seq}`)
          }
          onOpenFile={(path) => {
            if (!open.has(path)) toggle(path);
            requestAnimationFrame(() =>
              document.getElementById(fileAnchor(path))?.scrollIntoView({ block: "start" }),
            );
          }}
          onCautions={() =>
            document
              .querySelector("[data-improvement-cautions]")
              ?.scrollIntoView({ block: "start" })
          }
          onOpenImprovement={(other) =>
            navigation.open(routeUrl({ kind: "improvements", id: other }))
          }
          onOpenIssue={(issue) => navigation.open(routeUrl({ kind: "issue", id: issue }))}
          onOpenIssueDraft={() =>
            document.querySelector("[data-issue-draft]")?.scrollIntoView({ block: "start" })
          }
          phoneDiff={{ open, toggle }}
        />
      </main>
      {headline(detail, false).operations ? (
        <Operations
          detail={detail}
          services={services}
          navigation={navigation}
          store={store}
          onSheet={setSheet}
        />
      ) : null}
      {sheet ? (
        <Sheet
          title={sheet.kind === "reject" ? "却下する理由" : "作り直す点"}
          closeLabel="やめる"
          onClose={() => setSheet(null)}
        >
          <div className="px-4 pt-3">
            <p className="text-[15px] font-bold">{detail.title}</p>
            <p className="mt-1 text-[13px] text-muted">
              {sheet.kind === "regenerate"
                ? "元の差分とこの指示を渡して、同じ教訓の改善案を作り直します。"
                : optional
                  ? "書かなくても却下できます。書いた理由は改善案に残ります。"
                  : "書いた理由は改善案に残り、AI が教訓の拾い方と改善案の作り方を直すのに使います。"}
            </p>
            <textarea
              aria-label={sheet.kind === "reject" ? "却下する理由" : "作り直す点"}
              placeholder={
                sheet.kind === "regenerate"
                  ? "直してほしい点を書く (必須)"
                  : optional
                    ? "理由を書く (書かなくてもよい)"
                    : "理由を書く (必須)"
              }
              className="mt-2 block h-28 w-full rounded border border-line p-2 text-[15px]"
              value={sheet.text}
              onChange={(event) => setSheet({ ...sheet, text: event.target.value })}
            />
            {sheet.error ? <p className="mt-1 text-[13px] text-wait">{sheet.error}</p> : null}
            <button
              type="button"
              disabled={required}
              className="mt-2 h-11 w-full rounded bg-accent text-[15px] text-white disabled:opacity-60"
              onClick={() => void submit()}
            >
              {sheet.kind === "regenerate"
                ? required
                  ? "直す点を書くと作り直せる"
                  : "作り直す"
                : required
                  ? "理由を書くと却下できる"
                  : "却下する"}
            </button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
