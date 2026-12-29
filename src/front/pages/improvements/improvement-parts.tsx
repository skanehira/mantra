import { useMemo, type ReactNode, type Ref } from "react";
import type {
  Improvement,
  ImprovementComment,
  ImprovementFile,
  ImprovementItemView,
  ImprovementQuote,
  LineRange,
} from "../../../shared/api/improvements";
import { inlineDiffRanges, inlineHunkRanges, type InlineRange } from "../../lib/diff-inline";
import {
  adoptLabel,
  canAdoptOrReject,
  commentAuthor,
  commentEmptyHint,
  diffBinaryText,
  fileBinaryText,
  fileTooLargeText,
  fileViewNote,
  improvementStateWords,
  inputLabels,
  inputPlaceholders,
  parseBackground,
  quoteHeading,
  rangeText,
  rejectEmptyHint,
  targetWords,
} from "../../lib/improvement-words";

export function CautionBlock({ cautions }: { cautions: readonly [string, string][] }) {
  if (cautions.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {cautions.map(([title, description], index) => (
        <div
          key={index}
          className="rounded border border-wait bg-ground px-3 py-2 text-[13px] leading-5"
        >
          <p className="font-bold text-wait">{title}</p>
          <p className="mt-0.5 text-ink">{description}</p>
        </div>
      ))}
    </div>
  );
}

export type ConflictEntry = {
  improvementId: string;
  title: string;
  path: string;
  range: LineRange;
};

export function ConflictBlock({
  entries,
  title,
  description,
}: {
  entries: readonly ConflictEntry[];
  title: string;
  description: string;
}) {
  if (entries.length === 0) return null;
  return (
    <div className="rounded-lg border border-wait bg-ground px-4 py-3 text-[13px] leading-5">
      <p className="font-bold text-wait">{title}</p>
      <ul className="mt-1 flex flex-col gap-0.5 text-[13px]">
        {entries.map((entry) => (
          <li key={`${entry.improvementId}:${entry.path}`}>
            改善案「{entry.title}」 · {entry.path} {rangeText(entry.range)}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-ink">{description}</p>
    </div>
  );
}

export function Background({ why }: { why: string }) {
  const groups = parseBackground(why);
  return (
    <div className="border-t border-line px-4 py-3">
      <p className="text-[13px] font-bold text-ink">変更の背景</p>
      <ul className="mt-2 flex flex-col gap-3">
        {groups.map((group, index) => (
          <li key={index} className="flex gap-2">
            <span
              aria-hidden="true"
              className="shrink-0 select-none text-[14px] leading-[23px] text-muted"
            >
              •
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-bold leading-[23px] text-ink">{group.statement}</p>
              {group.lines.length > 0 ? (
                <div className="mt-0.5 flex flex-col gap-0.5 text-[13px] leading-5">
                  {group.lines.map((line, lineIndex) => (
                    <p key={lineIndex} className="[overflow-wrap:anywhere]">
                      {line.label ? <span className="text-muted">{line.label}: </span> : null}
                      <span className="whitespace-pre-wrap text-ink">{line.value}</span>
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StrongText({
  text,
  ranges,
  className,
}: {
  text: string;
  ranges: readonly InlineRange[] | undefined;
  className: string;
}) {
  if (!ranges || ranges.length === 0) return text;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const range of ranges) {
    const from = Math.max(at, Math.min(text.length, range.from));
    const to = Math.max(from, Math.min(text.length, range.to));
    if (to <= from) continue;
    if (from > at) parts.push(text.slice(at, from));
    parts.push(
      <span key={from} className={className}>
        {text.slice(from, to)}
      </span>,
    );
    at = to;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

function DiffLineRow({
  kind,
  lineNo,
  text,
  ranges,
}: {
  kind: "add" | "del" | "ctx";
  lineNo: number | null;
  text: string;
  ranges?: readonly InlineRange[];
}) {
  const strong = kind === "add" ? "bg-add-strong" : kind === "del" ? "bg-del-strong" : "";
  return (
    <div className={`flex ${kind === "add" ? "bg-add" : kind === "del" ? "bg-del" : ""}`}>
      <span className="w-12 shrink-0 pr-2 text-right text-muted select-none">{lineNo ?? ""}</span>
      <span className="min-w-0 flex-1 pr-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {kind === "add" ? "+" : kind === "del" ? "-" : " "}
        <StrongText text={text} ranges={ranges} className={strong} />
      </span>
    </div>
  );
}

export function DiffRows({
  item,
  expanded,
  onExpand,
}: {
  item: ImprovementItemView;
  expanded: boolean;
  onExpand: () => void;
}) {
  const ranges = useMemo(
    () => inlineHunkRanges(item.diff.hunks.map((hunk) => hunk.lines)).flat(),
    [item.diff.hunks],
  );
  if (item.diff.binary) return <p className="px-4 py-2 text-[13px] text-muted">{diffBinaryText}</p>;
  const lines = item.diff.hunks.flatMap((hunk) => hunk.lines);
  const total = lines.length;
  if (total === 0) return null;
  const cut = total > 25 && !expanded;
  const shown = cut ? lines.slice(0, 10) : lines;
  return (
    <div className="border-y border-line font-mono text-[12px] leading-6">
      {shown.map((line, index) => (
        <DiffLineRow
          key={index}
          kind={line.kind}
          lineNo={line.kind === "del" ? line.oldNo : line.newNo}
          text={line.text}
          ranges={ranges[index]}
        />
      ))}
      {cut ? (
        <button
          type="button"
          className="block w-full border-t border-line px-4 py-2 text-left font-sans text-[13px] text-accent"
          onClick={onExpand}
        >
          残り {total - 10} 行を開く
        </button>
      ) : null}
    </div>
  );
}

export function FileRows({
  file,
  deleted,
  expanded,
  onExpand,
}: {
  file: ImprovementFile;
  deleted: boolean;
  expanded: boolean;
  onExpand: () => void;
}) {
  const ranges = useMemo(() => inlineDiffRanges(file.lines), [file.lines]);
  if (file.binary) return <p className="px-4 py-2 text-[13px] text-muted">{fileBinaryText}</p>;
  if (file.tooLarge) return <p className="px-4 py-2 text-[13px] text-muted">{fileTooLargeText}</p>;
  const total = file.lines.length;
  const cut = total > 25 && !expanded;
  const shown = cut ? file.lines.slice(0, 10) : file.lines;
  return (
    <div>
      <p className="px-4 py-1 text-[12px] text-muted">{fileViewNote(total, deleted)}</p>
      {total > 0 ? (
        <div className="border-y border-line font-mono text-[12px] leading-6">
          {shown.map((line, index) => (
            <DiffLineRow
              key={index}
              kind={line.kind}
              lineNo={line.lineNo}
              text={line.text}
              ranges={ranges[index]}
            />
          ))}
          {cut ? (
            <button
              type="button"
              className="block w-full border-t border-line px-4 py-2 text-left font-sans text-[13px] text-accent"
              onClick={onExpand}
            >
              残り {total - 10} 行を開く
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function QuoteCard({ quote }: { quote: ImprovementQuote }) {
  return (
    <div className="my-1 rounded-md bg-ground py-1 pr-3 pl-2 text-[13px] leading-[22px] text-muted">
      <div className="text-[12px]">{quoteHeading(quote)}</div>
      <div className="border-l-2 border-line pl-2">
        {quote.lines.slice(0, 5).map((line, index) => (
          <div key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {line}
          </div>
        ))}
        {quote.lines.length > 5 ? <div>…ほか {quote.lines.length - 5} 行</div> : null}
      </div>
    </div>
  );
}

export function CommentCard({
  comment,
  formatTime,
}: {
  comment: ImprovementComment;
  formatTime: (at: number) => string;
}) {
  return (
    <div
      className={`rounded border border-line p-2 text-[13px] ${comment.author === "developer" ? "bg-raised" : "bg-surface"}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted">
        <span
          className={`inline-block rounded px-1.5 text-[12px] leading-4 font-bold ${
            comment.author === "developer" ? "bg-accent text-white" : "bg-raised text-ink"
          }`}
        >
          {commentAuthor(comment.author)}
        </span>
        <span>{formatTime(comment.createdAt)}</span>
        {comment.changedDiff ? (
          <span className="inline-block rounded border border-done px-1.5 text-[12px] leading-4 text-done">
            差分を変えました
          </span>
        ) : null}
      </div>
      {comment.quote ? <QuoteCard quote={comment.quote} /> : null}
      <p className={`mt-1 whitespace-pre-wrap ${comment.failed ? "text-wait" : ""}`}>
        {comment.body}
      </p>
    </div>
  );
}

export function RejectForm({
  text,
  onText,
  error,
  sending,
  onSubmit,
  onCancel,
  inputRef,
}: {
  text: string;
  onText: (value: string) => void;
  error: string | null;
  sending: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  return (
    <div className="mx-4 mb-2 rounded border border-line bg-raised p-3 text-[13px]">
      <label className="flex flex-col gap-1">
        却下の理由
        <textarea
          data-1p-ignore=""
          ref={inputRef}
          aria-label={inputLabels.rejectReason}
          rows={3}
          value={text}
          disabled={sending}
          onChange={(event) => onText(event.target.value)}
          placeholder={inputPlaceholders.rejectReason}
          className="w-full rounded border border-line bg-ground px-2 py-1 text-[14px]"
        />
      </label>
      {error ? (
        <p role="alert" className="mt-1 text-[12px] text-wait">
          {error}
        </p>
      ) : null}
      {!text.trim() ? <p className="mt-1 text-[12px] text-muted">{rejectEmptyHint}</p> : null}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={!text.trim() || sending}
          className="h-9 rounded bg-accent px-4 text-[13px] font-bold text-white disabled:opacity-40"
          onClick={onSubmit}
        >
          却下する
        </button>
        <button
          type="button"
          disabled={sending}
          className="h-9 rounded border border-line bg-surface px-4 text-[13px] disabled:opacity-40"
          onClick={onCancel}
        >
          やめる
        </button>
      </div>
    </div>
  );
}

export function CommentForm({
  text,
  onText,
  error,
  sending,
  onSubmit,
  onCancel,
  inputRef,
}: {
  text: string;
  onText: (value: string) => void;
  error: string | null;
  sending: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  return (
    <div className="mt-2 rounded border border-line bg-raised p-3 text-[13px]">
      <label className="flex flex-col gap-1">
        {inputLabels.comment}
        <textarea
          data-1p-ignore=""
          ref={inputRef}
          aria-label={inputLabels.comment}
          rows={3}
          value={text}
          disabled={sending}
          onChange={(event) => onText(event.target.value)}
          placeholder={inputPlaceholders.comment}
          className="w-full rounded border border-line bg-ground px-2 py-1 text-[14px]"
        />
      </label>
      {error ? (
        <p role="alert" className="mt-1 text-[12px] text-wait">
          {error}
        </p>
      ) : null}
      {!text.trim() ? <p className="mt-1 text-[12px] text-muted">{commentEmptyHint}</p> : null}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={!text.trim() || sending}
          className="h-9 rounded bg-accent px-4 text-[13px] font-bold text-white disabled:opacity-40"
          onClick={onSubmit}
        >
          送る
        </button>
        <button
          type="button"
          disabled={sending}
          className="h-9 rounded border border-line bg-surface px-4 text-[13px] disabled:opacity-40"
          onClick={onCancel}
        >
          やめる
        </button>
      </div>
    </div>
  );
}

export function ImprovementHeading({ improvement }: { improvement: Improvement }) {
  const names = targetWords(improvement);
  const stateWords = improvementStateWords(improvement.state);
  const stateClass =
    stateWords.tone === "done"
      ? "text-done"
      : stateWords.tone === "doing-strong"
        ? "font-bold text-doing"
        : "text-muted";
  const anyReplying = improvement.items.some((item) => item.replying);
  return (
    <div className="px-4 pt-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-[16px] font-bold leading-6">{improvement.title}</h2>
        <span className="ml-auto rounded border border-line px-1.5 text-[12px] leading-5 text-muted">
          変更 {improvement.items.length} 件
        </span>
      </div>
      <p className="mt-0.5 text-[12px] text-muted">
        <span className={stateClass}>{stateWords.text}</span>　{names.full}　
        {improvement.source === "criteria"
          ? names.note
          : `${names.note} の ${improvement.branch} ブランチ`}
      </p>
      <p className="mt-1 text-[14px] leading-6">{improvement.body}</p>
      {improvement.cautions.length > 0 ? (
        <div className="mb-3 mt-2">
          <CautionBlock cautions={improvement.cautions} />
        </div>
      ) : null}
      {anyReplying ? <p className="mb-2 mt-1 text-[12px] text-doing">AI が返信しています</p> : null}
    </div>
  );
}

export function ImprovementOperations({
  improvement,
  rejecting,
  adopting,
  onReject,
  onAdopt,
}: {
  improvement: Improvement;
  rejecting: boolean;
  adopting: boolean;
  onReject: () => void;
  onAdopt: () => void;
}) {
  if (!canAdoptOrReject(improvement)) return null;
  return (
    <div className="flex flex-wrap gap-2 px-4 py-2">
      <button
        type="button"
        disabled={rejecting}
        className="h-9 rounded border border-line px-3 text-[13px] disabled:opacity-40"
        onClick={onReject}
      >
        却下する
      </button>
      <button
        type="button"
        disabled={adopting}
        className={`h-9 rounded px-3 text-[13px] ${
          improvement.state === "adopted" ? "border border-done text-done" : "bg-accent text-white"
        }`}
        onClick={onAdopt}
      >
        {adoptLabel(improvement)}
      </button>
    </div>
  );
}
