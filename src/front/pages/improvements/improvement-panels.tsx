import { useRef, type ReactNode, type RefObject } from "react";
import type { Improvement, ImprovementItemView, LastApply } from "../../../shared/api/improvements";
import type { ImprovementView } from "../../../shared/settings/improvement";
import { confirmMessage } from "./apply-confirm";
import { commentAuthor, failureText, rangeText } from "../../lib/improvement-words";

export function Spinner() {
  return (
    <span aria-hidden="true" className="mr-1 inline-block animate-spin">
      ◌
    </span>
  );
}

export function ApplyConfirmDialog({
  count,
  onYes,
  onNo,
  noRef,
  onBlur,
}: {
  count: number;
  onYes: () => void;
  onNo: () => void;
  noRef: RefObject<HTMLButtonElement | null>;
  onBlur: (focusOutside: boolean) => void;
}) {
  const pressing = useRef(false);
  return (
    <div
      role="alertdialog"
      aria-label="反映の確認"
      className="mt-2 rounded-md border border-line bg-ground p-3"
      onMouseDown={() => {
        pressing.current = true;
        setTimeout(() => {
          pressing.current = false;
        }, 0);
      }}
      onBlur={(event) => {
        if (pressing.current) return;
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) onBlur(true);
      }}
    >
      <p className="text-[13px] font-bold">{confirmMessage(count)}</p>
      <p className="mt-1 text-[12px] text-muted">
        最新の内容に当て直し、コンフリクトした箇所は自動で直して提案しなおします
      </p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          className="rounded bg-accent px-3 py-1 text-[13px] text-surface"
          onClick={onYes}
        >
          はい (y)
        </button>
        <button
          type="button"
          ref={noRef}
          className="rounded border border-line bg-surface px-3 py-1 text-[13px]"
          onClick={onNo}
        >
          いいえ (n)
        </button>
      </div>
    </div>
  );
}

export function HeaderBar({
  summary,
  round,
  formatTime,
  roundSending,
  pickLimit,
  onPickLimitChange,
  onRound,
  adoptedCount,
  applyDisabled,
  onApply,
  confirmStatus,
  onYes,
  onNo,
  applyRef,
  noRef,
  onConfirmBlur,
  notice,
}: {
  summary: { improvements: number; files: number };
  round: ImprovementView | null;
  formatTime: (at: number) => string;
  roundSending: boolean;
  pickLimit: string;
  onPickLimitChange: (value: string) => void;
  onRound: () => void;
  adoptedCount: number;
  applyDisabled: boolean;
  onApply: () => void;
  confirmStatus: "idle" | "confirming" | "sending";
  onYes: () => void;
  onNo: () => void;
  applyRef: RefObject<HTMLButtonElement | null>;
  noRef: RefObject<HTMLButtonElement | null>;
  onConfirmBlur: (focusOutside: boolean) => void;
  notice: string | null;
}) {
  const state = round?.state;
  return (
    <header className="shrink-0 border-b border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-[15px] font-bold">反映していない差分</h2>
        <span className="text-[12px] text-muted">
          改善案 {summary.improvements} 件・{summary.files} ファイル
        </span>
        {adoptedCount > 0 ? (
          <span className="text-[12px] font-bold text-done">採用済み {adoptedCount} 件</span>
        ) : null}
        <span className="ml-auto text-[12px] text-muted">
          最後にまとめた時刻:{" "}
          {state?.lastStartedAt ? formatTime(state.lastStartedAt) : "まだありません"}
        </span>
        {state?.running ? (
          <span role="status" className="text-[12px] font-bold text-doing">
            <Spinner />
            まとめています
          </span>
        ) : round && !round.enabled ? (
          <span className="text-[12px] text-muted">
            改善を止めています。設定の画面で動かすと、まとめられます
          </span>
        ) : (
          <>
            <label className="flex items-center gap-1 text-[12px] text-muted">
              拾う会話の件数
              <input
                data-1p-ignore=""
                type="text"
                placeholder="空なら全部"
                value={pickLimit}
                onChange={(event) => onPickLimitChange(event.target.value)}
                className="w-24 rounded border border-line bg-surface px-2 py-1 text-[12px]"
              />
            </label>
            <button
              type="button"
              disabled={roundSending}
              className="rounded border border-line bg-surface px-2 py-1 text-[12px] text-accent disabled:opacity-60"
              onClick={onRound}
            >
              今すぐまとめる
            </button>
          </>
        )}
        <button
          type="button"
          ref={applyRef}
          disabled={applyDisabled}
          className="rounded bg-accent px-3 py-1 text-[13px] text-surface disabled:opacity-40"
          onClick={onApply}
        >
          未反映分をまとめて反映する
        </button>
      </div>
      {state?.lastError ? (
        <p className="mt-1 text-[12px] text-wait">最後の回の失敗: {state.lastError}</p>
      ) : null}
      {confirmStatus === "confirming" ? (
        <ApplyConfirmDialog
          count={adoptedCount}
          onYes={onYes}
          onNo={onNo}
          noRef={noRef}
          onBlur={onConfirmBlur}
        />
      ) : null}
      {notice ? (
        <p role="status" className="mt-1 text-[13px] text-done">
          {notice}
        </p>
      ) : null}
    </header>
  );
}

export function LastApplyPanel({
  lastApply,
  adoptedCount,
  hidden,
  onClose,
  onRetry,
  retrySending,
  chatOpen,
  onToggleChat,
  failureReplying,
  onReply,
  children,
  diffFixed,
}: {
  lastApply: LastApply;
  adoptedCount: number;
  hidden: boolean;
  onClose: () => void;
  onRetry: () => void;
  retrySending: boolean;
  chatOpen: boolean;
  onToggleChat: () => void;
  failureReplying: boolean;
  onReply: () => void;
  children?: ReactNode;
  diffFixed: boolean;
}) {
  if (hidden) return null;
  if (lastApply.state === "applying") {
    return (
      <div className="shrink-0 border-b border-line bg-ground px-4 py-2">
        <div className="rounded-md border border-line bg-surface p-3 text-[13px]">
          <p role="status" className="text-doing">
            <Spinner />
            反映しています
          </p>
          <p className="mt-1 text-[12px] text-muted">終わると自動で読み直します</p>
        </div>
      </div>
    );
  }
  if (lastApply.state === "done") {
    return (
      <div data-apply-done="" className="shrink-0 border-b border-line bg-ground px-4 py-2">
        <div className="flex items-center justify-between rounded-md border border-line bg-surface p-3 text-[13px]">
          <p className="text-done">{lastApply.appliedCount} 件の変更を反映しました</p>
          <button
            type="button"
            className="rounded border border-line bg-surface px-2 py-1 text-[12px]"
            onClick={onClose}
          >
            閉じる
          </button>
        </div>
      </div>
    );
  }
  return (
    <div data-last-apply-failed="" className="shrink-0 border-b border-line bg-ground px-4 py-2">
      <div className="rounded-md border border-wait bg-surface p-3 text-[13px]">
        <p className="font-bold text-wait">前回の反映に失敗しました</p>
        <ul aria-label="失敗の一覧" className="mt-1 flex flex-col gap-1">
          {lastApply.failures.map((failure, index) => (
            <li key={index} className="flex gap-2 leading-5">
              <span className="text-wait">・</span>
              <span>{failureText(failure)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="rounded border border-line bg-surface px-2 py-1 text-[12px]"
            onClick={onClose}
          >
            閉じる
          </button>
          <button
            type="button"
            disabled={adoptedCount === 0 || retrySending}
            className="rounded border border-line bg-surface px-2 py-1 text-[12px] disabled:opacity-40"
            onClick={onRetry}
          >
            もう一度反映する
          </button>
          <button
            type="button"
            className="rounded border border-line bg-surface px-2 py-1 text-[12px]"
            onClick={onToggleChat}
          >
            {chatOpen ? "AI との会話を閉じる" : "AI と直す"}
          </button>
          <span className="text-[12px] text-muted">
            {chatOpen ? undefined : "もう一度で直らないときは、AI と話して直します"}
          </span>
        </div>
        {chatOpen ? (
          <div className="mt-3 rounded-md border border-line bg-ground p-3">
            <p className="text-[12px] font-bold">失敗の原因と直し方を AI と相談する</p>
            <p className="text-[12px] text-muted">
              「どう直せばよいか」を聞いたり、「直して」と頼んだりできます
            </p>
            {lastApply.messages.length > 0 ? (
              <div className="mt-2 flex flex-col gap-1">
                {lastApply.messages.map((message) => (
                  <div
                    key={message.id}
                    className={`rounded-md border border-line p-2 ${message.author === "developer" ? "bg-raised" : "bg-surface"}`}
                  >
                    <p
                      className={`text-[12px] font-bold ${message.author === "developer" ? "text-accent" : "text-ink"}`}
                    >
                      {commentAuthor(message.author)}
                      {message.changedDiff ? (
                        <span className="ml-2 rounded border border-done px-1 text-done">
                          差分を直しました
                        </span>
                      ) : null}
                    </p>
                    <p
                      className={`mt-0.5 text-[13px] leading-5 ${message.failed ? "text-wait" : ""}`}
                    >
                      {message.body}
                    </p>
                  </div>
                ))}
              </div>
            ) : null}
            {failureReplying ? (
              <p role="status" className="mt-2 text-[13px] text-doing">
                <Spinner />
                AI が返信しています…
              </p>
            ) : null}
            {!failureReplying ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="rounded border border-line bg-surface px-2 py-1 text-[12px]"
                  onClick={onReply}
                >
                  返信する
                </button>
                <span className="text-[12px] text-muted">
                  入力欄で会話と同じように書きます (Normal の Enter で送る、Ctrl+Enter ですぐ送る)
                </span>
              </div>
            ) : null}
            {diffFixed ? (
              <p data-diff-fixed="" className="mt-2 text-[13px] text-done">
                直した差分を確かめて、もう一度採用してから反映してください
              </p>
            ) : null}
            {children}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ConflictPanel({
  items,
}: {
  items: readonly { improvement: Improvement; item: ImprovementItemView }[];
}) {
  if (items.length === 0) return null;
  return (
    <div data-conflict-panel="" className="shrink-0 border-b border-line bg-ground px-4 py-2">
      <div className="rounded-md border border-wait bg-surface p-3 text-[13px]">
        <p className="font-bold text-wait">コンフリクトを自動で直して提案しなおしました</p>
        <ul className="mt-1 flex flex-col gap-1">
          {items.map(({ improvement, item }) => (
            <li key={item.id}>
              <span className="font-medium">{improvement.repository}</span> の{" "}
              <span className="font-mono">{item.path}</span>{" "}
              <span className="text-muted">{rangeText(item.range)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-[12px] text-muted">
          ぶつかった箇所を含めた差分と、直した理由を変更背景に書いています。読んでから採用するか却下するかを選んでください
        </p>
      </div>
    </div>
  );
}
