import { useCallback, useState, type ReactNode } from "react";
import type { RunState } from "../../../shared/events";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import type { Thread } from "../../../shared/stock";

export type ThreadTone = "accent" | "doing" | "wait" | "muted" | "done";
export type ThreadStatus = { word: string; tone: ThreadTone };

const runStatus: Record<RunState, ThreadStatus> = {
  idle: { word: "返事待ち", tone: "accent" },
  working: { word: "作業中", tone: "doing" },
  waiting_answer: { word: "判断待ち", tone: "wait" },
  waiting_permission: { word: "判断待ち", tone: "wait" },
  stopped: { word: "止まった", tone: "muted" },
  failed: { word: "失敗", tone: "wait" },
  usage_limited: { word: "利用枠切れ", tone: "wait" },
};
const closedStatus: ThreadStatus = { word: "終了", tone: "done" };

export function threadStatus(thread: Pick<Thread, "closedAt" | "runState">): ThreadStatus {
  return thread.closedAt === null ? runStatus[thread.runState] : closedStatus;
}

const newestFirst = (a: Thread, b: Thread) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

export function threadGroups(threads: readonly Thread[]): { live: Thread[]; done: Thread[] } {
  const sorted = [...threads].sort(newestFirst);
  return {
    live: sorted.filter((thread) => thread.closedAt === null),
    done: sorted.filter((thread) => thread.closedAt !== null),
  };
}

export function threadElapsed(
  thread: Pick<Thread, "closedAt" | "lastActivityAt">,
  now: number,
): string | null {
  const from = thread.closedAt ?? thread.lastActivityAt;
  return from === null ? null : formatElapsed(from, { now: () => now });
}

export type ThreadAnswer = { text: string; ai: boolean; strong: boolean };

export function threadAnswer(
  thread: Pick<Thread, "latestAnswer" | "runState" | "unread">,
): ThreadAnswer {
  if (thread.latestAnswer !== null)
    return { text: thread.latestAnswer, ai: true, strong: thread.unread };
  return {
    text:
      thread.runState === "failed"
        ? "回答の前に失敗しました。開くと理由が出ます"
        : "回答はまだありません",
    ai: false,
    strong: false,
  };
}

export const threadTitle = (thread: Pick<Thread, "title">) => thread.title || "無題";

export type ObserveOverflow = (
  element: HTMLElement,
  report: (overflowing: boolean) => void,
) => () => void;

export const observeOverflow: ObserveOverflow = (element, report) => {
  const measure = () => report(element.scrollHeight > element.clientHeight);
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(element);
  return () => observer.disconnect();
};

export function openingQuestionBody(text: string): string {
  const lines = text.split("\n");
  const quoteStart = lines.findIndex((line) => line.startsWith("> "));
  if (quoteStart < 0) return text;
  const quoteEnd = lines.findIndex((line, index) => index > quoteStart && !line.startsWith("> "));
  return quoteEnd < 0 ? "" : lines.slice(quoteEnd + 1).join("\n");
}
const firstLine = (value: string) => value.split(/\r?\n/, 1)[0];
export const newAnswerLabel = "● 新しい回答";

export function threadParts(thread: Thread, now: number): string[] {
  const elapsed = threadElapsed(thread, now);
  if (thread.closedAt !== null)
    return ["✓", threadTitle(thread), ...(elapsed === null ? [] : [elapsed])];
  const answer = threadAnswer(thread);
  return [
    threadStatus(thread).word,
    ...(thread.unread ? [newAnswerLabel] : []),
    ...(elapsed === null ? [] : [elapsed]),
    threadTitle(thread),
    firstLine(thread.quote.text),
    answer.ai ? `AI ${answer.text}` : answer.text,
  ];
}

const color = (tone: ThreadTone) => `var(--color-${tone})`;

export function StatusPill({ status }: { status: ThreadStatus }) {
  return (
    <span
      className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full px-2 text-[12px] font-bold whitespace-nowrap"
      style={{
        color: color(status.tone),
        background: `color-mix(in srgb, ${color(status.tone)} 11%, transparent)`,
      }}
    >
      {status.tone === "done" ? (
        <span aria-hidden="true">✓</span>
      ) : (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full"
          style={{ background: color(status.tone) }}
        />
      )}
      {status.word}
    </span>
  );
}

function Elapsed({ value }: { value: string | null }) {
  return value === null ? null : (
    <span className="shrink-0 text-[12px] text-muted tabular-nums whitespace-nowrap">{value}</span>
  );
}

export function ThreadCard({
  thread,
  now,
  phone = false,
}: {
  thread: Thread;
  now: number;
  phone?: boolean;
}) {
  const elapsed = threadElapsed(thread, now);
  const time =
    elapsed === null ? null : (
      <>
        {" "}
        <Elapsed value={elapsed} />
      </>
    );
  if (thread.closedAt !== null)
    return (
      <div
        className={`flex items-center gap-2 py-1.5 pr-2 pl-3 whitespace-normal ${phone ? "min-h-11" : ""}`}
      >
        <span className="text-[13px] text-done">✓</span>{" "}
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted">
          {threadTitle(thread)}
        </span>
        {time}
      </div>
    );
  const status = threadStatus(thread);
  const answer = threadAnswer(thread);
  return (
    <div
      className="min-w-0 py-2 pr-2 pl-3 whitespace-normal"
      style={{ boxShadow: `inset 3px 0 0 ${color(status.tone)}` }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <StatusPill status={status} />
          {thread.unread ? (
            <>
              {" "}
              <span className="text-[12px] font-bold whitespace-nowrap text-accent">
                {newAnswerLabel}
              </span>
            </>
          ) : null}
        </span>
        {time}
      </div>{" "}
      <p
        className={`mt-1 line-clamp-2 leading-snug font-bold text-ink ${phone ? "text-[15px]" : "text-[14px]"}`}
      >
        {threadTitle(thread)}
      </p>{" "}
      <p className="mt-1 truncate border-l-2 border-line pl-2 text-[12px] leading-relaxed text-muted">
        {firstLine(thread.quote.text)}
      </p>{" "}
      <p
        className={`mt-1 truncate text-[13px] leading-snug ${answer.ai ? "text-ink" : "text-muted"} ${answer.strong ? "font-bold" : "font-normal"}`}
      >
        {answer.ai ? (
          <>
            <b className="mr-1.5 rounded bg-raised px-1 text-[11px]">AI</b>{" "}
          </>
        ) : null}
        {answer.text}
      </p>
    </div>
  );
}

export function ThreadSectionHead({ label, count }: { label: string; count: number }) {
  return (
    <span className="flex items-center gap-2 text-[12px] font-bold whitespace-normal text-muted">
      {label} <span className="font-medium tabular-nums">{count}</span>
    </span>
  );
}

export type ThreadImage = { url: string; alt: string };

function ThreadHeadImage({
  image,
  phone,
  onOpen,
}: {
  image: ThreadImage;
  phone: boolean;
  onOpen?: () => void;
}) {
  const [missing, setMissing] = useState(false);
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={image.alt}
      className={`relative shrink-0 overflow-hidden rounded border border-line bg-ground ${phone ? "h-16 w-16" : "w-[calc((100cqw-0.5rem)/2)] max-w-[214px]"}`}
      onClick={onOpen}
    >
      {missing ? (
        <span className="grid aspect-[16/9] w-full place-items-center px-2 text-center text-[12px] text-muted">
          画像が見つかりません
        </span>
      ) : (
        <img
          src={image.url}
          alt={image.alt}
          className={phone ? "h-full w-full object-cover" : "block h-auto w-full"}
          onError={() => setMissing(true)}
        />
      )}
    </button>
  );
}

export function ThreadHead({
  status,
  elapsed,
  question,
  images = [],
  parentTitle,
  quote,
  action,
  observeQuestion,
  onQuestionOverflow,
  onOpenImage,
  phone = false,
}: {
  status: ThreadStatus;
  elapsed: string | null;
  question: string;
  images?: readonly ThreadImage[];
  parentTitle: string;
  quote: string;
  action?: ReactNode;
  observeQuestion: ObserveOverflow;
  onQuestionOverflow(this: void, overflowing: boolean): void;
  onOpenImage?(this: void, index: number): void;
  phone?: boolean;
}) {
  const watchQuestion = useCallback(
    (element: HTMLParagraphElement | null) =>
      element ? observeQuestion(element, onQuestionOverflow) : undefined,
    [observeQuestion, onQuestionOverflow],
  );
  return (
    <section
      aria-label="スレッドの見出し"
      className={`border-b border-line bg-surface py-3 ${phone ? "px-4" : "px-3.5"}`}
      style={phone ? undefined : { containerType: "inline-size" }}
    >
      <div className="flex items-center justify-between gap-2">
        <StatusPill status={status} />
        <Elapsed value={elapsed} />
      </div>
      <p
        key={question}
        ref={watchQuestion}
        className="mt-1.5 line-clamp-3 text-[15px] leading-snug font-bold whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        {question}
      </p>
      {images.length > 0 ? (
        <div
          role="group"
          aria-label="質問の画像"
          className="mt-2 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:thin] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded [&::-webkit-scrollbar-thumb]:bg-line"
        >
          {images.map((image, index) => (
            <ThreadHeadImage
              key={`${index}:${image.url}`}
              image={image}
              phone={phone}
              onOpen={() => onOpenImage?.(index)}
            />
          ))}
        </div>
      ) : null}
      <div className="mt-2 rounded-md bg-ground px-2.5 py-2">
        <div className="mb-1 flex items-center justify-between gap-2 text-[12px] text-muted">
          <span className="min-w-0 truncate">元の会話: {parentTitle}</span>
          {action}
        </div>
        <p className="line-clamp-2 border-l-2 border-line pl-2 text-[13px] leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
          {quote.split("\n").slice(0, 2).join("\n")}
        </p>
      </div>
    </section>
  );
}
