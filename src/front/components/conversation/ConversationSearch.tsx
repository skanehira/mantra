import { useId, useSyncExternalStore, type ReactNode } from "react";
import type { BufferController } from "../../buffer/controller";
import type { SplitDirection } from "../../buffer/window-layout";
import { ImeEditor } from "../../ime/ImeEditor";
import { imeToggleKey, type ImeBinding } from "../../ime/input-ime";
import type { ConversationApi } from "../../lib/conversation/types";
import type { LifecycleApi, SearchResult } from "../../lib/lifecycle/api";
import { isEndedStage } from "../../../shared/activity/stage";
import {
  SearchPicker,
  searchEmptyMessage,
  searchHeading,
  searchMessages,
  searchQueryLimit,
  searchTerms,
  searchTitleText,
  type SearchPickerApi,
} from "../../lib/conversation/search-picker";
import {
  FinderCandidateList,
  FinderModal,
  FinderPreviewPane,
  FinderReadError,
  handleFinderKey,
  HighlightedText,
  moveFinderFocus,
} from "./ConversationFinder";
import { NfIcon } from "../NfIcon";

export const searchTitle = "会話を検索";

export function registerConversationSearch(
  controller: BufferController,
  lifecycle: Pick<LifecycleApi, "search">,
  conversations: ConversationApi,
  env: { now(): number; schedule(callback: () => void, ms: number): () => void },
  openInSplit?: (direction: SplitDirection, id: string) => void | Promise<void>,
): () => void {
  const api: SearchPickerApi = {
    search: (query, signal) => lifecycle.search(query, signal),
    projects: () => conversations.projects(),
    preview: (id, signal) => conversations.preview(id, signal),
    toolResultContent: (id, seq, signal) => conversations.toolResultContent(id, seq, signal),
  };
  let current: SearchPicker | null = null;
  const imeBinding = (): ImeBinding | undefined => {
    const engine = controller.options.ime;
    if (!engine) return undefined;
    return {
      engine,
      action: (keys) => controller.imeAction(keys),
      entries: () => controller.entries(),
      notify: (message, kind) => controller.notify(message, kind),
    };
  };
  const open = (query: string) => {
    if (current) {
      current.open(query);
      return;
    }
    const picker: SearchPicker = new SearchPicker(
      controller,
      api,
      env,
      (picker) => <ConversationSearch picker={picker} />,
      {
        ime: imeBinding(),
        openSplit: openInSplit,
        keyHandler: (picker, event) => {
          const before = picker.snapshot().selected;
          handleFinderKey(event, {
            close: picker.close,
            moveFocus: (backwards) => moveFinderFocus(picker.dialog, backwards),
            move: (delta) => picker.move(delta),
            confirm: picker.confirm,
            split: (direction) => picker.split(direction, before),
            previewPane: () => picker.previewPane,
            enterOnButton: (event) => event.target instanceof HTMLButtonElement,
            receiveIme: (event) => picker.search?.receiveKey(event) ?? false,
            editKey: (event) => picker.search?.editKey(event) ?? false,
          });
        },
      },
    );
    if (picker.open(query)) current = picker;
  };
  const find = (args: string[]) => {
    const query = args.join(" ").trim();
    if (!query) {
      controller.notify(searchMessages.empty, "error");
      return;
    }
    if (Array.from(query).length > searchQueryLimit) {
      controller.notify(searchMessages.tooLong, "error");
      return;
    }
    open(query);
  };
  const removeAction = controller.actions.register({
    name: "search.open",
    label: searchTitle,
    group: "そのほか",
    where: "どこでも",
    run: () => open(""),
  });
  const removeCommand = controller.commands.register({
    name: "find",
    label: searchTitle,
    run: find,
  });
  return () => {
    removeAction();
    removeCommand();
    current?.close();
  };
}

type SearchCandidate = {
  key: string;
  title: ReactNode;
  meta: string;
  row: SearchResult;
};

function scheduleMark(row: SearchResult) {
  const count = row.scheduleTaskCount ?? 0;
  if (row.kind !== "chat" || isEndedStage(row.stage) || count <= 0) return null;
  return (
    <span
      role="img"
      aria-label={`定期タスク ${count} 件`}
      className="mr-1 inline-block shrink-0 align-[-2px] text-muted"
    >
      <NfIcon name="clock" size={13} />
    </span>
  );
}

function ConversationSearch({ picker }: { picker: SearchPicker }) {
  const state = useSyncExternalStore(picker.subscribe, picker.snapshot);
  const listId = useId();
  const terms = searchTerms(state.query);
  const empty = searchEmptyMessage(state);
  const candidates: SearchCandidate[] = state.results.map((row) => ({
    key: `${row.kind}:${row.id}`,
    row,
    title: (
      <>
        {scheduleMark(row)}
        {row.kind === "thread" ? "スレッド: " : ""}
        <HighlightedText text={row.title} terms={terms} />
      </>
    ),
    meta: picker.meta(row),
  }));
  const selectedIndex = state.selected
    ? state.results.findIndex(
        (row) => row.kind === state.selected?.kind && row.id === state.selected?.id,
      )
    : -1;
  const selectedKey = state.selected ? `${state.selected.kind}:${state.selected.id}` : undefined;
  const heading = state.load.search === "ready" ? searchHeading(state) : undefined;
  const toggleKey = picker.ime ? imeToggleKey(picker.ime.entries()) : null;
  const imeHint = toggleKey
    ? `${toggleKey} ${
        state.ime.preedit || state.ime.status !== "off" ? "日本語入力を止める" : "日本語入力"
      }`
    : null;
  const loadContent = (seq: number) => {
    const id = state.preview?.id;
    if (!id) return Promise.reject(new Error(searchMessages.previewFailed));
    return picker
      .toolResultContent(id, seq)
      .then(({ content }) => content)
      .catch((error: unknown) => {
        picker.notifyError(error instanceof Error ? error.message : "結果を読み込めませんでした");
        throw error;
      });
  };
  return (
    <FinderModal
      heading={searchTitle}
      onClose={picker.close}
      onBackdrop={picker.backdrop}
      dialogRef={(element) => {
        picker.dialog = element;
      }}
      footer={
        state.ime.preedit ? (
          imeHint ? (
            <span>{imeHint}</span>
          ) : null
        ) : (
          <>
            <span>↑↓ 候補を選ぶ</span>
            <span>Enter 開く</span>
            <span>Ctrl+v 左に分割して開く</span>
            <span>Ctrl+x 下に分割して開く</span>
            <span>Ctrl+d / Ctrl+u 履歴をスクロール</span>
            {imeHint ? <span>{imeHint}</span> : null}
            <span>Esc 閉じる</span>
          </>
        )
      }
    >
      <div className="flex min-h-0 min-w-0 flex-col border-r border-line">
        <ImeEditor
          variant="search"
          ime={picker.ime}
          field="会話の題名や本文を検索"
          value={state.query}
          onChange={picker.input}
          onCompositionStart={picker.composeStart}
          onCompositionEnd={picker.composeEnd}
          listId={listId}
          selectedId={selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined}
          ref={(element) => {
            picker.search = element;
          }}
          onImeChange={picker.setImeState}
        />
        <FinderCandidateList
          listId={listId}
          label="会話の候補"
          heading={heading}
          candidates={candidates}
          selectedKey={selectedKey}
          onPick={(candidate) => picker.pick(candidate.row)}
          empty={empty ? <p className="p-2 text-[13px] text-muted">{empty}</p> : null}
          slots={
            state.load.search === "loading" ? (
              <p role="status" className="p-2 text-[12px] text-muted">
                {searchMessages.loading}
              </p>
            ) : state.load.search === "failed" ? (
              <FinderReadError message={searchMessages.searchFailed} onRetry={picker.retrySearch} />
            ) : null
          }
        />
      </div>
      <FinderPreviewPane
        title={state.selected ? searchTitleText(state.selected) : undefined}
        action={
          state.selected ? (
            <button
              type="button"
              className="button-content shrink-0 cursor-pointer rounded-md border border-line px-2 py-1 text-[12px] font-medium hover:bg-raised disabled:cursor-default disabled:opacity-50"
              onClick={picker.confirm}
            >
              開く
            </button>
          ) : undefined
        }
        problem={
          state.previewProblem ? (
            <p role="status" className="px-3 py-2 text-[12px] text-muted">
              {state.previewProblem}
            </p>
          ) : undefined
        }
        load={state.load.preview}
        failureMessage={searchMessages.previewFailed}
        onRetry={picker.retryPreview}
        preview={state.preview}
        previewKey={state.previewKey}
        previewView={state.previewView}
        onPreviewViewChange={picker.setPreviewView}
        onPreviewTopLineChange={picker.setPreviewTopLine}
        loadContent={loadContent}
        highlight={terms}
        emptyMessage={searchMessages.noEvents}
        previewRef={(element) => {
          picker.previewPane = element;
        }}
      />
    </FinderModal>
  );
}
