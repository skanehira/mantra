import { Fragment, type CSSProperties, type ReactNode } from "react";
import { bufferDisclosure } from "../../buffer/line";
import { eventKey } from "../../buffer/keymap/notation";
import { highlightParts } from "../../lib/conversation/search-picker";
import type { ResumePreview } from "../../lib/conversation/resume-api";
import { ConversationPreview } from "../../pages/conversation/ConversationPreview";

export const actionClass =
  "button-content cursor-pointer rounded px-2 py-1 text-[12px] text-muted hover:bg-raised disabled:cursor-default disabled:opacity-50";
const highlightStyle: CSSProperties = {
  backgroundColor: "color-mix(in srgb, var(--color-accent) 25%, transparent)",
};

export function HighlightedText({ text, terms }: { text: string; terms: readonly string[] }) {
  return (
    <>
      {highlightParts(text, terms).map((part, index) =>
        part.match ? (
          <mark key={index} className="text-inherit" style={highlightStyle}>
            {part.text}
          </mark>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

export type FinderCandidate = { key: string; title: ReactNode; meta?: ReactNode };

export function FinderModal({
  heading,
  label = heading,
  headerExtra,
  onClose,
  onBackdrop,
  dialogRef,
  split = true,
  children,
  footer,
}: {
  heading: string;
  label?: string;
  headerExtra?: ReactNode;
  onClose: () => void;
  onBackdrop: () => void;
  dialogRef?: (element: HTMLElement | null) => void;
  split?: boolean;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <div
      className="absolute inset-x-0 top-0 bottom-7 z-20 flex items-center justify-center bg-ink/60 p-3"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onBackdrop();
      }}
    >
      <section
        role="dialog"
        aria-label={label}
        aria-modal="true"
        ref={dialogRef}
        className={`flex w-full flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-lg ${split ? "h-[min(34rem,100%)] max-w-5xl" : "max-h-full max-w-lg"}`}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
          <h2 className="text-[14px] font-bold">{heading}</h2>
          {headerExtra}
          <button type="button" onClick={onClose} className={`${actionClass} ml-auto`}>
            閉じる
          </button>
        </header>
        <div
          className={`min-h-0 flex-1 ${split ? "grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : "flex flex-col"}`}
        >
          {children}
        </div>
        <footer className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-t border-line bg-ground px-4 py-2 text-[12px] text-muted">
          {footer}
        </footer>
      </section>
    </div>
  );
}

export function FinderSearchInput({
  field,
  value,
  onChange,
  onCompositionStart,
  onCompositionEnd,
  readOnly = false,
  inputRef,
  listId,
  selectedId,
  inputKey,
}: {
  field: string;
  value: string;
  onChange: (value: string) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: (value: string) => void;
  readOnly?: boolean;
  inputRef?: (element: HTMLInputElement | null) => void;
  listId: string;
  selectedId?: string;
  inputKey?: string | number;
}) {
  return (
    <div className="shrink-0 border-b border-line p-3">
      <input
        data-1p-ignore=""
        key={inputKey}
        autoFocus
        role="combobox"
        aria-label={field}
        ref={inputRef}
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={selectedId}
        autoComplete="off"
        spellCheck={false}
        value={value}
        readOnly={readOnly}
        placeholder={field}
        onChange={(event) => onChange(event.target.value)}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={(event) => onCompositionEnd?.(event.currentTarget.value)}
        className="w-full rounded-md border border-accent bg-surface px-2.5 py-1.5 text-[13px] outline-none"
      />
    </div>
  );
}

export function FinderCandidateList<C extends FinderCandidate>({
  listId,
  label,
  heading,
  candidates,
  selectedKey,
  onPick,
  empty,
  slots,
}: {
  listId: string;
  label: string;
  heading?: ReactNode;
  candidates: readonly C[];
  selectedKey: string | undefined;
  onPick: (candidate: C) => void;
  empty?: ReactNode;
  slots?: ReactNode;
}) {
  return (
    <div
      id={listId}
      role="listbox"
      aria-label={label}
      className="min-h-0 overflow-y-auto px-2 py-2"
    >
      {heading ? <p className="px-2 pb-2 text-[13px] font-bold">{heading}</p> : null}
      {candidates.map((candidate, index) => {
        const selected = candidate.key === selectedKey;
        return (
          <div
            key={candidate.key}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={selected}
            ref={(element) => {
              if (selected) element?.scrollIntoView?.({ block: "nearest" });
            }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(candidate)}
            className={`cursor-pointer rounded-md px-2.5 py-1.5 text-[13px] ${selected ? "bg-sel" : "hover:bg-raised"}`}
          >
            <p className="break-words font-medium">{candidate.title}</p>
            {candidate.meta !== undefined ? (
              <p className="text-[12px] text-muted">{candidate.meta}</p>
            ) : null}
          </div>
        );
      })}
      {empty}
      {slots}
    </div>
  );
}

export function FinderReadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1 px-2 py-1.5 text-[12px] text-muted">
      <span role="status">{message}</span>
      <button type="button" className={actionClass} onClick={onRetry}>
        再試行
      </button>
    </div>
  );
}

export function FinderPreviewPane({
  title,
  action,
  problem,
  load,
  failureMessage = "会話の履歴を取得できませんでした",
  onRetry,
  preview,
  previewKey,
  loadContent,
  highlight,
  emptyMessage = "表示できる発言はありません",
  previewRef,
}: {
  title?: ReactNode;
  action?: ReactNode;
  problem?: ReactNode;
  load: "idle" | "loading" | "ready" | "failed";
  failureMessage?: string;
  onRetry: () => void;
  preview: ResumePreview | null;
  previewKey: number;
  loadContent?: (seq: number) => Promise<string>;
  highlight?: readonly string[];
  emptyMessage?: string;
  previewRef?: (element: HTMLDivElement | null) => void;
}) {
  return (
    <section aria-label="プレビュー" className="flex min-h-0 min-w-0 flex-col">
      <div className="flex min-h-12 items-center gap-2 border-b border-line px-3 py-2 text-[13px]">
        <span className="text-muted">プレビュー</span>
        {title ? <span className="min-w-0 flex-1 truncate font-bold">{title}</span> : null}
        {action}
      </div>
      {problem}
      {load === "loading" ? (
        <p role="status" className="p-3 text-[13px] text-muted">
          読み込み中
        </p>
      ) : null}
      {load === "failed" ? <FinderReadError message={failureMessage} onRetry={onRetry} /> : null}
      {preview ? (
        <div
          ref={previewRef}
          onMouseDown={(event) => event.preventDefault()}
          className="flex min-h-0 flex-1 flex-col"
        >
          {preview.events.length ? (
            <ConversationPreview
              key={previewKey}
              preview={preview}
              highlight={highlight}
              {...(preview.id && loadContent ? { loadContent } : {})}
            />
          ) : (
            <p className="p-3 text-[13px] text-muted">{emptyMessage}</p>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function moveFinderFocus(dialog: HTMLElement | null, backwards: boolean) {
  const elements = [
    ...(dialog?.querySelectorAll<HTMLElement>(`input,button:not(:disabled),${bufferDisclosure}`) ??
      []),
  ].sort((left, right) =>
    left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
  const at = elements.indexOf(dialog?.ownerDocument.activeElement as HTMLElement);
  const next =
    at < 0
      ? backwards
        ? elements.length - 1
        : 0
      : (at + (backwards ? -1 : 1) + elements.length) % elements.length;
  elements[next]?.focus();
}

export type FinderKeyHandlers = {
  close: () => void;
  moveFocus: (backwards: boolean) => void;
  move: (delta: 1 | -1) => void;
  confirm: () => void;
  previewPane: () => HTMLElement | null;
  blocked?: boolean;
  workspaceMode?: boolean;
  enterOnButton?: (event: KeyboardEvent) => boolean;
};

export function handleFinderKey(event: KeyboardEvent, handlers: FinderKeyHandlers) {
  if (event.isComposing || event.keyCode === 229) return;
  const key = eventKey(event);
  if (key === "<Esc>" || (event.ctrlKey && event.key === "[")) {
    event.preventDefault();
    handlers.close();
    return;
  }
  if (key === "<Tab>" || key === "<S-Tab>") {
    event.preventDefault();
    handlers.moveFocus(event.shiftKey);
    return;
  }
  if (key === "<CR>" && event.repeat) {
    event.preventDefault();
    return;
  }
  if (
    (key === "<CR>" || event.key === " ") &&
    event.target instanceof HTMLElement &&
    event.target.matches(bufferDisclosure)
  ) {
    event.preventDefault();
    event.target.click();
    return;
  }
  if (handlers.workspaceMode) return;
  const scroller = handlers.previewPane()?.querySelector<HTMLElement>(".cm-scroller");
  if (event.key === "PageUp" || event.key === "PageDown") {
    event.preventDefault();
    scroller?.scrollBy({ top: scroller.clientHeight * (event.key === "PageUp" ? -1 : 1) });
    return;
  }
  if (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    (event.key === "d" || event.key === "u")
  ) {
    event.preventDefault();
    scroller?.scrollBy({ top: scroller.clientHeight * (event.key === "d" ? 0.5 : -0.5) });
    return;
  }
  if (handlers.blocked) return;
  const down = key === "<Down>" || key === "<C-n>";
  if (down || key === "<Up>" || key === "<C-p>") {
    event.preventDefault();
    handlers.move(down ? 1 : -1);
    return;
  }
  if (key === "<CR>" && !handlers.enterOnButton?.(event)) {
    event.preventDefault();
    handlers.confirm();
  }
}
