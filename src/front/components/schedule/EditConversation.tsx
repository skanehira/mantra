import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 会話の購読と入力欄の操作を登録し、画面を離れると解除する
import { useEffect } from "react";
import useSWR from "swr";
import { Buffer } from "../../buffer/Buffer";
import {
  SplitWindowContext,
  scheduleConversationHost,
  type BufferController,
} from "../../buffer/controller";
import { PromptEditor } from "../../buffer/PromptEditor";
import type { ConversationSession } from "../../lib/conversation/session";
import { workingSource } from "../../lib/conversation/work-monitor";
import { conversationDisplay } from "../../pages/conversation/tool-images";
import { conversationSource } from "../../lib/stock/quote";
import type { StockSession } from "../../lib/stock/session";

const loading = [{ kind: "skeleton" as const, text: "読み込み中" }];

export type ScheduleConversationServices = {
  load(id: string): Promise<ConversationSession>;
  subscribe(session: ConversationSession): () => void;
};

export function EditConversation({
  controller,
  splitId: givenSplitId,
  taskTitle,
  conversationId,
  services,
  onOpenConversation,
  onStartConversation,
  startError = null,
  starting = false,
  stockSession,
}: {
  controller: BufferController;
  splitId?: string;
  taskTitle: string;
  conversationId: string | null;
  services: ScheduleConversationServices;
  onOpenConversation: (id: string) => void;
  onStartConversation: () => void;
  startError?: string | null;
  starting?: boolean;
  stockSession?: (id: string) => StockSession;
}) {
  const contextSplit = useContext(SplitWindowContext) ?? undefined;
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot,
  );
  const splitId = givenSplitId ?? contextSplit ?? snapshot.splitId;
  const hostKey = scheduleConversationHost(splitId);
  const servicesRef = useRef(services);
  useLayoutEffect(() => {
    servicesRef.current = services;
  }, [services]);
  const { data: session, error: loadError } = useSWR(
    conversationId ? ["schedule-edit-conversation", conversationId] : null,
    () => servicesRef.current.load(conversationId!),
    { shouldRetryOnError: false, revalidateOnFocus: false, revalidateIfStale: false },
  );
  useLayoutEffect(
    () =>
      controller.registerSchedulePromptRenderer(splitId, (spec) => (
        <PromptEditor
          key={controller.schedulePromptId(splitId)}
          controller={controller}
          spec={spec}
          active={controller.schedulePromptActive(splitId)}
          selectedImage={controller.schedulePromptImage(splitId)}
          splitId={hostKey}
        />
      )),
    [controller, splitId, hostKey],
  );
  useEffect(() => {
    if (!session) return;
    const disconnect = session.connect(undefined, hostKey);
    const unsubscribe = servicesRef.current.subscribe(session);
    return () => {
      unsubscribe();
      disconnect();
    };
  }, [session, hostKey, controller]);
  useEffect(() => {
    if (!session || !conversationId) return;
    return controller.registerScheduleConversation(splitId, conversationId);
  }, [session, conversationId, splitId, controller]);
  useEffect(
    () => () => controller.clearScheduleConversation(splitId),
    [controller, splitId, conversationId],
  );
  const stock =
    conversationId && session && stockSession ? stockSession(conversationId) : undefined;
  const marks = useMemo(
    () =>
      stock && session
        ? stock.bufferMarks((lines) =>
            conversationSource(lines, (seq) => session.launchSeqInBody(seq)),
          )
        : undefined,
    [stock, session],
  );
  if (!conversationId)
    return (
      <div
        data-schedule-conversation=""
        className="flex min-h-0 min-w-0 flex-1 flex-col items-start gap-3 p-4 text-[13px] leading-6"
      >
        <p className="text-muted">
          まだ会話はありません。会話を始めると、AI と話してこのタスクを直せます。
        </p>
        <button
          type="button"
          aria-disabled={starting}
          className={`h-9 rounded-md px-4 text-[13px] font-bold ${
            starting ? "bg-raised text-muted" : "bg-accent text-surface"
          }`}
          onClick={() => {
            if (!starting) onStartConversation();
          }}
        >
          会話を始める
        </button>
        {startError ? (
          <p role="alert" className="text-wait">
            {startError}
          </p>
        ) : null}
      </div>
    );
  const title =
    session?.snapshot().data?.conversation.title || (taskTitle ? `${taskTitle} の編集` : "会話");
  const prompt = controller.scheduleConversationPrompt(splitId, conversationId);
  const promptNode: ReactNode = prompt?.registration ? prompt.registration() : null;
  return (
    <div
      data-schedule-conversation=""
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      aria-label={`${title} の編集の会話`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[13px] font-bold">{title}</span>
        <button
          type="button"
          className="h-7 shrink-0 rounded-md border border-line bg-surface px-2 text-[12px]"
          onClick={() => onOpenConversation(conversationId)}
        >
          会話の画面で開く
        </button>
      </div>
      {loadError ? (
        <p role="alert" className="p-3 text-[13px] text-wait">
          {loadError instanceof Error ? loadError.message : "会話を読み込めませんでした。"}
        </p>
      ) : session ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Buffer
              key={conversationId}
              side="schedule-conversation"
              conversation
              viewName="conversation"
              posKey={`${controller.options.url?.split("?")[0] ?? "/schedule"}:conversation`}
              lines={loading}
              display={conversationDisplay(session.id)}
              marks={marks}
              working={{ session, source: workingSource(session) }}
              followTail
              scrollPastEnd
              restorePosition
              onReady={(handle) => {
                session.bind(handle, false);
                controller.focusScheduleConversation(splitId);
              }}
            />
          </div>
          {promptNode}
        </div>
      ) : (
        <p role="status" className="p-3 text-[13px] text-muted">
          読み込み中
        </p>
      )}
    </div>
  );
}
