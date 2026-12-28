import { useId, useSyncExternalStore } from "react";
import { cliWorkspaceRequiredMessage } from "../../../shared/conversation/cli-session";
import type { BufferController } from "../../buffer/controller";
import { ImeEditor } from "../../ime/ImeEditor";
import { imeToggleKey, type ImeBinding } from "../../ime/input-ime";
import type { ResumeApi } from "../../lib/conversation/resume-api";
import {
  ResumePicker,
  sourceNames,
  sources,
  type ResumeCandidate,
} from "../../lib/conversation/resume-picker";
import type { ResumeSlot } from "../../lib/conversation/resume-transition";
import type { StartProject } from "../../lib/conversation/start-modal";
import {
  actionClass,
  FinderCandidateList,
  FinderModal,
  FinderPreviewPane,
  FinderReadError,
  type FinderCandidate,
} from "./ConversationFinder";

const messages: Record<ResumeSlot, string> = {
  projects: "プロジェクトを取得できませんでした",
  mantra: "会話を取得できませんでした",
  claude: "Claude Code の会話を取得できませんでした",
  codex: "Codex CLI の会話を取得できませんでした",
  preview: "会話の履歴を取得できませんでした",
  workspaces: "作業場所を取得できませんでした",
};

export function registerConversationResume(
  controller: BufferController,
  api: ResumeApi,
  now: () => number,
  initial: () => StartProject | null,
): () => void {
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
  let current: ResumePicker | null = null;
  const remove = controller.commands.register({
    name: "resume",
    label: "プロジェクトの会話を探す",
    run: (args) => {
      if (args.length) {
        controller.notify("使い方: :resume", "error");
        return;
      }
      if (current) {
        current.open();
        return;
      }
      const picker = new ResumePicker(
        controller,
        api,
        now,
        initial(),
        (picker) => <ConversationResume picker={picker} />,
        imeBinding(),
      );
      if (picker.open()) current = picker;
    },
  });
  return () => {
    remove();
    current?.close();
  };
}

function WorkspacePicker({
  picker,
  state,
}: {
  picker: ResumePicker;
  state: ReturnType<ResumePicker["snapshot"]>;
}) {
  return (
    <section
      role="dialog"
      aria-label="作業場所を選ぶ"
      aria-modal="true"
      ref={(element) => {
        picker.dialog = element;
      }}
      className="max-h-full w-full max-w-lg overflow-y-auto rounded-lg border border-line bg-surface shadow-lg"
    >
      <header className="flex items-center gap-3 border-b border-line px-4 py-3">
        <h2 className="text-[14px] font-bold">作業場所を選ぶ</h2>
        <button type="button" onClick={picker.close} className={`${actionClass} ml-auto`}>
          戻る
        </button>
      </header>
      <div className="space-y-2 p-4 text-[13px]">
        <p className="font-bold">{state.selected?.title}</p>
        <p className="text-muted">{cliWorkspaceRequiredMessage}</p>
        <button
          type="button"
          autoFocus
          ref={(element) => {
            picker.workspaceDefault = element;
          }}
          className="block w-full cursor-pointer rounded-md border border-line px-2.5 py-1.5 text-left hover:bg-raised"
          onClick={() => picker.chooseWorkspace({ kind: "project" })}
        >
          プロジェクトのディレクトリ
        </button>
        {state.worktrees.map(
          (tree) =>
            tree.id && (
              <button
                type="button"
                key={tree.id}
                className="block w-full cursor-pointer rounded-md border border-line px-2.5 py-1.5 text-left hover:bg-raised"
                onClick={() => {
                  if (tree.id) picker.chooseWorkspace({ kind: "worktree", worktreeId: tree.id });
                }}
              >
                {tree.name}
              </button>
            ),
        )}
        {state.load.workspaces === "loading" ? (
          <p role="status" className="text-muted">
            読み込み中
          </p>
        ) : null}
        {state.load.workspaces === "failed" ? (
          <FinderReadError
            message={messages.workspaces}
            onRetry={() => picker.retry("workspaces")}
          />
        ) : null}
      </div>
    </section>
  );
}

const candidateKey = (candidate: ResumeCandidate) =>
  `${candidate.source ?? "project"}:${candidate.id}`;

function CandidateList({
  state,
  listId,
  picker,
}: {
  state: ReturnType<ResumePicker["snapshot"]>;
  listId: string;
  picker: ResumePicker;
}) {
  const { project, selected, candidates, load, count } = state;
  const slots = project ? sources : ["projects" as const];
  const done = slots.every((slot) => load[slot] === "ready");
  const empty =
    count > 0
      ? project
        ? "一致する会話はありません"
        : "一致するプロジェクトはありません"
      : project
        ? "このプロジェクトに会話はありません"
        : "プロジェクトがありません";
  const rows: (FinderCandidate & { candidate: ResumeCandidate })[] = candidates.map(
    (candidate) => ({
      key: candidateKey(candidate),
      candidate,
      title: candidate.title,
      meta: candidate.source ? picker.meta(candidate) : undefined,
    }),
  );
  return (
    <FinderCandidateList
      listId={listId}
      label={project ? "会話の候補" : "プロジェクトの候補"}
      candidates={rows}
      selectedKey={selected ? candidateKey(selected) : undefined}
      onPick={(row) => picker.pick(row.candidate)}
      empty={
        !candidates.length && (done || count > 0) ? (
          <p className="p-2 text-[13px] text-muted">{empty}</p>
        ) : null
      }
      slots={slots.map((slot) =>
        load[slot] === "failed" ? (
          <FinderReadError key={slot} message={messages[slot]} onRetry={() => picker.retry(slot)} />
        ) : load[slot] === "loading" ? (
          <p key={slot} role="status" className="p-2 text-[12px] text-muted">
            {slot === "projects" ? "読み込み中" : `${sourceNames[slot]} を読み込み中`}
          </p>
        ) : null,
      )}
    />
  );
}

function PreviewPane({
  state,
  picker,
}: {
  state: ReturnType<ResumePicker["snapshot"]>;
  picker: ResumePicker;
}) {
  const { selected, importState, load, preview, previewKey, problem, retryAttempt } = state;
  return (
    <FinderPreviewPane
      title={selected?.title}
      action={
        selected ? (
          importState === "pending" ? (
            <span role="status" className="text-[12px] text-muted">
              引き継ぎ中
            </span>
          ) : (
            <button
              type="button"
              className="button-content shrink-0 cursor-pointer rounded-md border border-line px-2 py-1 text-[12px] font-medium hover:bg-raised disabled:cursor-default disabled:opacity-50"
              disabled={!picker.canOpen || !!retryAttempt}
              onClick={picker.confirm}
            >
              {selected.source === "mantra" ? "開く" : "Mantra で開く"}
            </button>
          )
        ) : undefined
      }
      problem={
        problem ? (
          <div className="flex items-center gap-2 px-3 py-2 text-[12px] text-muted">
            <span role="status">{problem}</span>
            {retryAttempt ? (
              <button type="button" className={actionClass} onClick={picker.retryFork}>
                もう一度分岐する
              </button>
            ) : null}
          </div>
        ) : undefined
      }
      load={load.preview ?? "idle"}
      onRetry={() => picker.retry("preview")}
      preview={preview}
      previewKey={previewKey}
      previewView={state.previewView}
      onPreviewViewChange={picker.setPreviewView}
      onPreviewTopLineChange={picker.setPreviewTopLine}
      {...(preview?.id
        ? {
            loadContent: (seq: number) =>
              picker
                .toolResultContent(preview.id!, seq)
                .then(({ content }) => content)
                .catch((error: unknown) => {
                  picker.notifyError(
                    error instanceof Error ? error.message : "結果を読み込めませんでした",
                  );
                  throw error;
                }),
          }
        : {})}
      previewRef={(element) => {
        picker.previewPane = element;
      }}
    />
  );
}

function ConversationResume({ picker }: { picker: ResumePicker }) {
  const state = useSyncExternalStore(picker.subscribe, picker.snapshot);
  const { project, query, selected, candidates, importState, problem } = state;
  const listId = useId();
  const heading = project ? "会話を探す" : "プロジェクトを選ぶ";
  const field = project ? "会話の題名を検索" : "プロジェクト名を検索";
  const pending = importState === "pending";
  const toggleKey = picker.ime ? imeToggleKey(picker.ime.entries()) : null;
  const imeHint =
    toggleKey && !pending
      ? `${toggleKey} ${
          state.ime.preedit || state.ime.status !== "off" ? "日本語入力を止める" : "日本語入力"
        }`
      : null;
  if (importState === "workspace")
    return (
      <div
        className="absolute inset-x-0 top-0 bottom-7 z-20 flex items-center justify-center bg-ink/60 p-3"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) picker.backdrop();
        }}
      >
        <WorkspacePicker picker={picker} state={state} />
      </div>
    );
  return (
    <FinderModal
      heading={heading}
      headerExtra={
        project ? (
          <button
            type="button"
            disabled={pending}
            onClick={picker.chooseProject}
            className={`${actionClass} max-w-[45%] truncate border border-line`}
            aria-label={`プロジェクトを変更 ${project.name}`}
          >
            {project.name} ▾
          </button>
        ) : undefined
      }
      onClose={picker.backdrop}
      onBackdrop={picker.backdrop}
      dialogRef={(element) => {
        picker.dialog = element;
      }}
      split={!!project}
      footer={
        state.ime.preedit ? (
          imeHint ? (
            <span>{imeHint}</span>
          ) : null
        ) : (
          <>
            {!pending ? (
              <>
                <span>↑↓ 候補を選ぶ</span>
                <span>Enter {project ? "開く" : "決める"}</span>
              </>
            ) : null}
            {imeHint ? <span>{imeHint}</span> : null}
            {project ? <span>Ctrl+d / Ctrl+u 履歴をスクロール</span> : null}
            <span>Esc 閉じる</span>
          </>
        )
      }
    >
      <div className={`flex min-h-0 min-w-0 flex-col ${project ? "border-r border-line" : ""}`}>
        <ImeEditor
          variant="search"
          key={project?.id ?? "projects"}
          ime={picker.ime}
          field={field}
          value={query}
          onChange={picker.input}
          readOnly={pending}
          listId={listId}
          selectedId={selected ? `${listId}-${candidates.indexOf(selected)}` : undefined}
          ref={(element) => {
            picker.search = element;
          }}
          onImeChange={picker.setImeState}
        />
        {!project && problem ? (
          <p role="status" className="p-2 text-[13px] text-muted">
            {problem}
          </p>
        ) : null}
        <CandidateList state={state} listId={listId} picker={picker} />
      </div>
      {project ? <PreviewPane state={state} picker={picker} /> : null}
    </FinderModal>
  );
}
