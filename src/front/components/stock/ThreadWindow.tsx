import {
  useCallback,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 表示中のスレッドだけを購読し、スレッド用のキーと入力欄とウィンドウの外のボタンを登録する
import { useEffect } from "react";
import useSWR from "swr";
import { destinationName } from "../../../shared/agent";
import type { Quote } from "../../../shared/stock";
import { isThreadRight } from "../../buffer/right-window";
import type { BufferController, OuterButton } from "../../buffer/controller";
import { firstKeys } from "../../buffer/hints";
import { ConversationSettingsButton } from "../conversation/ConversationSettings";
import { Buffer } from "../../buffer/Buffer";
import { Frame } from "../../buffer/Frame";
import type { LineInfo } from "../../buffer/line";
import { ConversationApiError } from "../../lib/conversation/api";
import type { ConversationSession } from "../../lib/conversation/session";
import { workingSource } from "../../lib/conversation/work-monitor";
import type { MotionPreference } from "../working-line";
import type { ConversationApi } from "../../lib/conversation/types";
import { completedProposal } from "../../lib/stock/proposal";
import { conversationDisplay } from "../../pages/conversation/tool-images";
import { conversationImageUrl, conversationImageUrlFromPath } from "../../lib/conversation/lines";
import type { ThreadImage } from "./thread-parts";
import type { StockSession } from "../../lib/stock/session";
import { FileBuffer } from "../files/FileBuffer";
import type { LifecycleFeed } from "../lifecycle/use-lifecycle";
import { threadListView } from "./ThreadList";
import {
  openingQuestionBody,
  ThreadHead,
  type ObserveOverflow,
  threadElapsed,
  threadStatus,
} from "./thread-parts";

export const stockThreadView = "stock-thread";
const singleLine = (value: string) => value.split(/\r?\n/, 1)[0];

type Interaction = {
  interaction: number;
  opening: number;
  right: number;
  prompt: number;
};
type PendingProposal = Interaction & {
  sequence: number | null;
  hydrated: boolean;
  confirmFromHistory: boolean;
};

export function ThreadWindow({
  session,
  id,
  stock,
  parentTitle,
  controller,
  conversations,
  subscribe,
  subscribeThread,
  jump,
  finished,
  missing,
  now,
  motion,
  observeQuestion,
}: {
  session: ConversationSession;
  id: string;
  stock: StockSession;
  parentTitle: string;
  controller: BufferController;
  conversations: ConversationApi;
  subscribe: LifecycleFeed;
  subscribeThread(this: void, session: ConversationSession, reload: () => void): () => void;
  jump(this: void, quote: Quote): void | Promise<void>;
  finished(this: void): void;
  missing(this: void, id: string, parent: string): void;
  now(this: void): number;
  motion?: MotionPreference;
  observeQuestion: ObserveOverflow;
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const parent = useSyncExternalStore(stock.subscribe, stock.snapshot, stock.snapshot);
  const thread = parent.threads.find((entry) => entry.id === id);
  const original = parent.items.find(
    (item) => item.id === thread?.stockId || (item.kind === "question" && item.thread?.id === id),
  );
  const quote = thread?.quote ?? original?.quote;
  const loadThread = async () => {
    await session.load();
    const target = session.snapshot().data?.conversation;
    if (!target || target.kind !== "thread" || target.parentConversationId !== stock.id)
      throw new ConversationApiError(404, "not_found", "この会話のスレッドが見つかりません");
    return target.id;
  };
  const [loaded, setLoaded] = useState(false);
  const { data, error, mutate } = useSWR(["stock-thread", session, stock.id], loadThread, {
    shouldRetryOnError: false,
    revalidateOnMount: true,
    dedupingInterval: 0,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    onSuccess: () => setLoaded(true),
  });
  const active = useRef(false);
  const observedThread = useRef(false);
  const pending = useRef<PendingProposal | undefined>(undefined);
  const denied =
    error instanceof ConversationApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 425, 429].includes(error.status);
  const target = snapshot.data?.conversation;
  const ready =
    loaded &&
    data === id &&
    target?.kind === "thread" &&
    target.parentConversationId === stock.id &&
    !denied;
  const focused = () => {
    const view = controller.right.current;
    return view && isThreadRight(view) && view.target === id && view.parent === stock.id;
  };
  useEffect(() => {
    if (error instanceof ConversationApiError && error.status === 404) missing(id, stock.id);
  }, [error, id, missing, stock.id]);
  useEffect(() => {
    if (thread) observedThread.current = true;
    else if (observedThread.current && parent.loaded.threads) {
      observedThread.current = false;
      void mutate().catch(() => undefined);
    }
  }, [thread, parent.loaded.threads, mutate]);
  const retryOnReconnect = error !== undefined && !ready && !denied;
  useEffect(() => {
    if (!retryOnReconnect) return;
    return subscribe("app", (message) => {
      if (!message || message.type === "resync") void mutate().catch(() => undefined);
    });
  }, [retryOnReconnect, subscribe, mutate]);

  const captureInteraction = (): Interaction => ({
    interaction: controller.interactionRevision(),
    opening: controller.screenOpening(),
    right: controller.right.openingRevision(),
    prompt: controller.snapshot().promptId,
  });
  const mayPresent = (start: Interaction) => {
    const state = controller.snapshot();
    const current = captureInteraction();
    return (
      active.current &&
      focused() &&
      state.active === "right" &&
      !state.prompt &&
      state.command === null &&
      !state.confirmation &&
      current.prompt === start.prompt &&
      current.interaction === start.interaction &&
      current.opening === start.opening &&
      current.right === start.right
    );
  };
  const latestUserMessage = () =>
    session.eventRecords().findLast((event) => event.type === "user_message");
  const openProposal = (proposal: string) => {
    session.proposeFinish(proposal, async (text, stillCurrent) => {
      const result = await stock.api.finish(id, text);
      stock.finished(result.item);
      if (active.current && focused() && stillCurrent()) finished();
    });
  };
  const confirmHistory = (seq: number, proposal: string) => {
    const first = Array.from(singleLine(proposal.trimStart()));
    const preview = first.length > 80 ? first.slice(0, 80).join("") + "…" : first.join("");
    controller.confirm(
      `記録 ${seq} の確定事項の案「${preview}」を開きますか?`,
      controller.context("right"),
      async () => {
        const selected = captureInteraction();
        await loadThread();
        const current = completedProposal(session.eventRecords());
        if (!mayPresent(selected)) return;
        if (current?.seq !== seq || current.text !== proposal) {
          controller.notify(
            "案の記録が変わりました。「確定事項をまとめて終える」からもう一度開いてください",
            "error",
          );
          return;
        }
        openProposal(proposal);
      },
    );
  };
  const processProposal = () => {
    const request = pending.current;
    if (!request?.hydrated || request.sequence === null || !active.current || !focused()) return;
    const latest = latestUserMessage();
    if (
      latest?.type !== "user_message" ||
      latest.seq !== request.sequence ||
      latest.payload.origin !== "finish_proposal"
    ) {
      pending.current = undefined;
      controller.notify("確定事項の案を取得できませんでした", "error");
      return;
    }
    const proposal = completedProposal(session.eventRecords());
    if (!proposal) return;
    pending.current = undefined;
    if (!proposal.text) {
      controller.notify("確定事項の案を取得できませんでした", "error");
      return;
    }
    if (!mayPresent(request)) {
      const title = session.snapshot().data?.conversation.title;
      controller.options.notifyTab?.("proposal", {
        title: `スレッド: ${title || "(題名なし)"}`,
        body: "確定事項の案が届きました。スレッドの「確定事項をまとめて終える」から開けます",
        level: "info",
        url: `/conversations/${encodeURIComponent(stock.id)}?thread=${encodeURIComponent(id)}`,
      });
      return;
    }
    if (request.confirmFromHistory) confirmHistory(proposal.seq, proposal.text);
    else openProposal(proposal.text);
  };
  const processUpdate = useEffectEvent(processProposal);
  useEffect(() => {
    if (!ready) return;
    active.current = true;
    const stop = session.connect();
    const watch = subscribeThread(session, () => void mutate().catch(() => undefined));
    const next = session.subscribe(() => processUpdate());
    return () => {
      active.current = false;
      pending.current = undefined;
      next();
      watch();
      stop();
      if (!focused()) session.collapseResults();
    };
  }, [ready, session, subscribeThread, mutate]);

  const failure = error instanceof Error ? singleLine(error.message) : "スレッドを読めませんでした";
  const conversation = ready ? snapshot.data?.conversation : undefined;
  const input = conversation
    ? session
        .eventRecords()
        .find((event) => event.type === "user_message" && event.payload.origin === "stock")
    : undefined;
  const question =
    original?.text ??
    (input?.type === "user_message"
      ? openingQuestionBody(input.payload.text)
      : (conversation?.title ?? ""));
  const questionImages: ThreadImage[] = original
    ? original.images.map((imageId, index) => ({
        url: conversationImageUrl(stock.id, imageId),
        alt: `質問の画像 ${index + 1}`,
      }))
    : input?.type === "user_message"
      ? input.payload.images.flatMap((image, index) => {
          const url = conversationImageUrlFromPath(image.path);
          return url ? [{ url, alt: `質問の画像 ${index + 1}` }] : [];
        })
      : [];
  const jumpTo = quote && quote.kind !== "terminal" ? quote : undefined;
  const proposeFinish = async () => {
    if (pending.current) return;
    const proposal: PendingProposal = {
      ...captureInteraction(),
      sequence: null,
      hydrated: false,
      confirmFromHistory: false,
    };
    pending.current = proposal;
    try {
      const sequence = await stock.api.propose(id);
      if (pending.current !== proposal) return;
      await loadThread();
      if (pending.current !== proposal) return;
      if (sequence === null) {
        const latest = latestUserMessage();
        if (latest?.type !== "user_message" || latest.payload.origin !== "finish_proposal")
          throw new Error("受け付けた確定事項の案を記録から確認できませんでした");
        proposal.sequence = latest.seq;
        proposal.confirmFromHistory = true;
      } else {
        if (session.receivedThrough() < sequence)
          throw new Error("確定事項の案の記録を読み込めませんでした");
        proposal.sequence = sequence;
      }
      proposal.hydrated = true;
      processProposal();
    } catch (failure) {
      if (pending.current === proposal) pending.current = undefined;
      throw failure;
    }
  };
  const closeOnly = async () => {
    await stock.api.close(id);
    stock.finished();
    await session.refresh();
    if (active.current && focused())
      controller.notify("スレッドを閉じました。元の箇所の印から開けます");
  };
  const stopAgent = async () => {
    pending.current = undefined;
    await conversations.stop(id);
    await session.refresh();
  };
  const moving =
    conversation?.runState === "working" ||
    conversation?.runState === "waiting_answer" ||
    conversation?.runState === "waiting_permission";
  const actions: ThreadAction[] = !conversation
    ? []
    : conversation.closedAt !== null
      ? []
      : moving
        ? [
            { label: "閉じるだけ", open: closeOnly },
            { label: "AI を止める", open: stopAgent, danger: true },
          ]
        : [
            { label: "確定事項をまとめて終える", open: proposeFinish },
            { label: "閉じるだけ", open: closeOnly },
          ];
  const before: OuterButton[] = jumpTo ? [{ open: () => jump(jumpTo) }] : [];
  const bufferMenus = conversation
    ? session.bodyLines().filter((line) => line.kind === "menu").length
    : 0;
  const outerMenu = useEffectEvent(() => ({ before, after: actions }));
  useEffect(
    () => controller.registerOuterMenu("right", stockThreadView, () => outerMenu()),
    [controller],
  );
  const showOpeningQuestion = useCallback(
    (overflowing: boolean) => session.showOpeningQuestion(overflowing),
    [session],
  );
  const reply = {
    label: conversation?.closedAt === null ? "返信する" : "再開する",
    open: () => controller.run("prompt.open", controller.context("right")),
  };
  const replyKey = firstKeys(controller.entries(), "normal", "prompt.open") ?? "i";
  const fromList = controller.right.previous()?.view === threadListView;
  const loadingLines = useMemo(
    (): LineInfo[] => [
      error ? { kind: "note", text: failure } : { kind: "skeleton", text: "読み込み中" },
    ],
    [error, failure],
  );
  const title = snapshot.data?.conversation.title;
  return (
    <Frame
      side="right"
      title={title ? `スレッド: ${title}` : "スレッド"}
      aside={
        target ? (
          <ConversationSettingsButton
            store={session.store}
            controller={controller}
            destination={destinationName(target.agent, target.apiProvider)}
          />
        ) : undefined
      }
    >
      {ready && conversation ? (
        <>
          <ThreadHead
            status={threadStatus(conversation)}
            elapsed={threadElapsed(
              { closedAt: conversation.closedAt, lastActivityAt: thread?.lastActivityAt ?? null },
              now(),
            )}
            question={question}
            images={questionImages}
            parentTitle={parentTitle}
            quote={quote?.text ?? ""}
            observeQuestion={observeQuestion}
            onOpenImage={(index) =>
              controller.openImageModal(
                questionImages.map(({ url }) => url),
                index,
              )
            }
            onQuestionOverflow={showOpeningQuestion}
            action={
              before.length ? (
                <ThreadButton
                  number="1"
                  label="元の箇所へ"
                  onPress={() => controller.pressOuter("right", before[0])}
                />
              ) : null
            }
          />
          <Buffer
            side="right"
            viewName={stockThreadView}
            lines={emptyLines}
            menuStart={before.length + 1}
            html={{
              variant: "comment",
              base: { conversation: id },
              imageActivation: "doubleClick",
              onOpenImages: (images, index, kind) =>
                controller.openImageModal(
                  images.map((image) => image.url),
                  index,
                  kind,
                ),
            }}
            display={conversationDisplay(id)}
            followTail
            restorePosition={false}
            working={{ session, source: workingSource(session, motion) }}
            onReady={(handle) => session.bind(handle)}
            key={before.length}
          />
          <div className="shrink-0 border-t border-line bg-ground px-3 py-2">
            {error ? <p className="mb-1.5 text-[13px] text-wait">{failure}</p> : null}
            <div className="flex flex-wrap gap-2">
              <ThreadButton
                number={replyKey}
                label={reply.label}
                main
                onPress={() => controller.pressOuter("right", reply)}
              />
              {actions.map((action, index) => (
                <ThreadButton
                  key={action.label}
                  number={String(before.length + bufferMenus + index + 1)}
                  label={action.label}
                  danger={action.danger}
                  onPress={() => controller.pressOuter("right", action)}
                />
              ))}
            </div>
            <p className="mt-1.5 text-[12px] text-muted">
              番号を押して Enter で実行します。
              {fromList ? (
                <>
                  <span className="font-mono text-ink">Ctrl+h</span> で一覧へ戻ります。
                </>
              ) : null}
            </p>
          </div>
        </>
      ) : (
        <FileBuffer
          side="right"
          viewName={stockThreadView}
          lines={loadingLines}
          ready={error !== undefined}
        />
      )}
    </Frame>
  );
}

type ThreadAction = OuterButton & { label: string; danger?: boolean };
const emptyLines: LineInfo[] = [];

function ThreadButton({
  number,
  label,
  main = false,
  danger = false,
  onPress,
}: {
  number: string;
  label: string;
  main?: boolean;
  danger?: boolean;
  onPress(this: void): void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`inline-flex h-8 max-w-full items-center gap-2 rounded-md border pr-3 pl-2 text-[13px] whitespace-nowrap ${main ? "border-accent bg-accent font-bold text-surface" : "border-line bg-surface font-medium"} ${danger ? "text-wait" : ""}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (event.detail <= 1) onPress();
      }}
    >
      <span
        aria-hidden="true"
        className={`inline-flex h-5 w-[1.4rem] items-center justify-center rounded border font-mono text-[11px] ${main ? "border-surface text-surface" : "border-line text-muted"}`}
      >
        {number}
      </span>
      {label}
    </button>
  );
}
