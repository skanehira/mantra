import { useRef, useState, useSyncExternalStore } from "react";
import { formatStageElapsed, formatWorkDuration } from "../../../shared/activity/stage";
import { formatWorkTime } from "../../../shared/activity/work-time";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import { mergeElapsed, mergePhaseText } from "../../../shared/conversation/merge-status";
import type { CardSign, ColumnName, InboxCard, InboxResponse } from "../../../shared/inbox/schema";
import { MarkdownInline } from "../../items/MarkdownBlock";
import { systemTimeZone } from "../../../shared/schedule/timing";
import { NfIcon } from "../NfIcon";
import { scheduleTaskLine, sortScheduleTasks } from "../conversation/ScheduleClock";
import { WorkingMark, type MotionPreference, type Schedule } from "../working-line";
import type { BoardColumnView, BoardItem } from "./Board";

export const columnLabels: Record<ColumnName, string> = {
  urgent: "要対応",
  reply: "応答",
  design: "設計",
  implement: "実装",
  merge: "マージ承認",
  pr: "PR",
  pending: "ペンディング",
  done: "完了",
};
export const signMarks: Record<Exclude<CardSign, "working">, string> = {
  decision: "?",
  instruction: "›",
  waiting: "○",
  done: "✓",
};
export const signWords: Record<CardSign, string> = {
  decision: "判断待ち",
  instruction: "指示待ち",
  working: "作業中",
  waiting: "待ち",
  done: "完了",
};
const signTones: Record<CardSign, { sign: string; well: string; text: string }> = {
  decision: {
    sign: "text-wait",
    well: "bg-[color-mix(in_srgb,var(--color-wait)_9%,white)]",
    text: "font-medium",
  },
  instruction: {
    sign: "text-accent",
    well: "bg-[color-mix(in_srgb,var(--color-accent)_8%,white)]",
    text: "font-medium",
  },
  working: {
    sign: "text-doing",
    well: "bg-[color-mix(in_srgb,var(--color-doing)_9%,white)]",
    text: "",
  },
  waiting: { sign: "text-muted", well: "", text: "text-muted" },
  done: { sign: "text-done", well: "", text: "text-done" },
};
const percent = (value: number) => `${value.toFixed(2)}%`;
const footTones: Record<ImplementingWell["footTone"], string> = {
  tool: "font-mono text-[11.5px]",
  muted: "",
};
const clipStyle = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } as const;
const clock = (now: number) => ({ now: () => now });

export type CardEnvironment = {
  now: number;
  showProject: boolean;
  runnerConnected: boolean;
  colorOf(projectId: string): string;
  motion: MotionPreference;
  schedule: Schedule;
  timeZone?: () => string;
};

function ScheduleCardMark({
  card,
  timeZone,
  now,
}: {
  card: InboxCard;
  timeZone?: () => string;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const markRef = useRef<HTMLSpanElement>(null);
  const count = card.scheduleTaskCount ?? 0;
  if (card.closedAt !== null || count === 0) return null;
  const tasks = sortScheduleTasks(card.scheduleTasks ?? []);
  const zone = timeZone?.() ?? systemTimeZone();
  const show = () => {
    const mark = markRef.current;
    if (mark) {
      const rect = mark.getBoundingClientRect();
      const host = mark.closest("[data-board-row]")?.parentElement?.getBoundingClientRect();
      const minLeft = (host?.left ?? 0) + 8;
      const maxLeft = Math.max(minLeft, (host?.right ?? window.innerWidth) - 8 - 272);
      setPosition({
        left: Math.min(Math.max(rect.right - 272, minLeft), maxLeft),
        top: rect.bottom + 4,
      });
    }
    setOpen(true);
  };
  return (
    <span
      ref={markRef}
      className="relative inline-flex shrink-0 items-center text-muted"
      tabIndex={0}
      role="img"
      aria-label={`定期タスク ${count} 件`}
      onMouseEnter={show}
      onMouseLeave={() => setOpen(false)}
      onFocus={show}
      onBlur={() => setOpen(false)}
    >
      <NfIcon name="clock" size={13} />
      {open ? (
        <span
          role="tooltip"
          style={{ position: "fixed", left: position.left, top: position.top }}
          className="z-30 block w-[17rem] rounded-md border border-line bg-surface p-2 text-[12px] font-normal text-ink shadow-lg"
        >
          {tasks.map((task) => (
            <span key={task.id} className="block">
              <span className="block truncate text-ink">{task.title}</span>
              <span className="block truncate text-muted">{scheduleTaskLine(task, now, zone)}</span>
            </span>
          ))}
          {count > tasks.length ? (
            <span className="mt-1 block text-muted">ほか {count - tasks.length} 件</span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

const stageText = (
  activity: NonNullable<InboxCard["activity"]>,
  workTime: InboxCard["workTime"],
  now: number,
  runnerConnected: boolean,
) =>
  `${activity.stageLabel}${
    workTime === null ? "" : ` ${formatWorkTime(workTime, now, runnerConnected)}`
  }`;
const cardStageText = (card: InboxCard, now: number, runnerConnected: boolean): string | null =>
  card.stageLabel === null
    ? null
    : card.workTime === null
      ? card.stageLabel
      : `${card.stageLabel} ${formatWorkTime(card.workTime, now, runnerConnected)}`;
const workStatus = (label: string, card: InboxCard) =>
  card.workDurationMs === null ? label : `${label} 作業 ${formatWorkDuration(card.workDurationMs)}`;

export function threadAnswersPrefix(card: InboxCard): string {
  return card.threadAnswers > 0 ? `スレッドの回答 ${card.threadAnswers} 件 · ` : "";
}

export type ImplementingWell = {
  sentence: string;
  progress: string | null;
  foot: string;
  footTone: "tool" | "muted";
};

export function implementingWell(
  card: InboxCard,
  now: number,
  runnerConnected = true,
): ImplementingWell {
  const stage = card.activity
    ? stageText(card.activity, card.workTime, now, runnerConnected)
    : null;
  const startedAt = card.tree?.startedAt ?? null;
  const sentence =
    card.reason === "working" || card.reason === "background_waiting"
      ? (card.tree?.task ?? stage ?? card.status)
      : (cardStageText(card, now, runnerConnected) ?? card.status);
  const foot =
    card.reason === "working"
      ? (card.activity?.lastAction ?? "")
      : card.reason === "background_waiting"
        ? card.status
        : "";
  return {
    sentence,
    progress:
      card.progress === null
        ? null
        : startedAt === null
          ? percent(card.progress)
          : `${percent(card.progress)} · ${formatStageElapsed(startedAt, clock(now))}`,
    foot,
    footTone: card.reason === "working" ? "tool" : "muted",
  };
}

export function cardStatus(
  card: InboxCard,
  column: ColumnName,
  now: number,
  runnerConnected = true,
): string {
  const activity = card.activity;
  let status = card.status;
  if (column === "merge") {
    if (card.merge?.state === "merging")
      status = `マージ中 ${mergeElapsed(card.merge.startedAt, now)}`;
    else if (card.merge?.state === "queued") status = `マージ待ち (${card.merge.position}番目)`;
    else if (card.prMerge?.state === "creating") status = "PR を作っています…";
    else {
      const label = card.stageLabel ?? "マージ承認";
      status =
        card.workTime === null
          ? label
          : `${label} ${formatWorkTime(card.workTime, now, runnerConnected)}`;
    }
  } else if (column === "implement") status = implementingWell(card, now, runnerConnected).sentence;
  else if (column === "done") {
    if (card.sign === "working" && activity)
      status = `${stageText(activity, card.workTime, now, runnerConnected)} · ${activity.lastAction}`;
    else if (card.closedAt !== null) status = workStatus("閉じた", card);
    else if (card.designCompletedAt !== null) status = workStatus("設計完了", card);
    else if (card.doneAt !== null) status = workStatus("完了", card);
  } else if (column === "pending") {
    if (card.sign === "working")
      status =
        card.reason === "working" && activity
          ? `${stageText(activity, card.workTime, now, runnerConnected)} · ${activity.lastAction}`
          : card.status;
    else status = "ペンディング";
  } else if (column === "pr") {
    status =
      card.sign === "waiting"
        ? (card.pullRequests ?? card.status)
        : card.reason === "working" && activity
          ? `${stageText(activity, card.workTime, now, runnerConnected)} · ${activity.lastAction}`
          : card.status;
  } else if (card.reason === "working" && activity) {
    status = `${stageText(activity, card.workTime, now, runnerConnected)} · ${activity.lastAction}`;
  } else if (card.section === null) {
    status = cardStageText(card, now, runnerConnected) ?? card.status;
  }
  return threadAnswersPrefix(card) + status;
}

function cardFoot(card: InboxCard, column: ColumnName, now: number): string {
  if (column === "urgent")
    return [
      card.pullRequests,
      signWords[card.sign],
      card.stage,
      formatElapsed(card.lastActivityAt, clock(now)),
    ]
      .filter(Boolean)
      .join(" ");
  if (column === "merge") {
    if (card.merge?.state === "merging") return mergePhaseText(card.merge.phase, card.merge.issue);
    if (card.merge?.state === "failed") return "マージに失敗しました";
    return "";
  }
  if (column === "implement")
    return [card.pullRequests, implementingWell(card, now).foot].filter(Boolean).join("\n");
  if (column === "pr") return card.sign === "working" ? (card.pullRequests ?? "") : "";
  if (column === "pending") {
    if (card.sign === "working") return card.pullRequests ?? "";
    const elapsed =
      card.stageChangedAt === null ? null : formatElapsed(card.stageChangedAt, clock(now));
    return [card.pullRequests, elapsed].filter(Boolean).join(" ");
  }
  if (column === "done") {
    if (card.pullRequests !== null)
      return [card.pullRequests, card.status === "PR を残して閉じた会話" ? card.status : null]
        .filter(Boolean)
        .join("\n");
    return "";
  }
  return card.pullRequests ?? "";
}

export function cardUrl(card: InboxCard): string {
  const id = encodeURIComponent(card.id);
  return `/conversations/${id}${card.sign === "working" ? "?tail=1" : ""}`;
}

function SignMark({
  sign,
  motion,
  schedule,
}: { sign: CardSign } & Pick<CardEnvironment, "motion" | "schedule">) {
  const still = useSyncExternalStore(motion.subscribe, motion.snapshot);
  return sign === "working" ? <WorkingMark still={still} schedule={schedule} /> : signMarks[sign];
}

function CardContent({
  card,
  column,
  env,
  marked,
}: {
  card: InboxCard;
  column: ColumnName;
  env: CardEnvironment;
  marked: boolean;
}) {
  const tone = signTones[card.sign];
  const status = cardStatus(card, column, env.now, env.runnerConnected);
  const foot = cardFoot(card, column, env.now);
  const well = column === "implement" ? implementingWell(card, env.now, env.runnerConnected) : null;
  const bar = column === "implement" ? card.progress : null;
  const mergeFailed = column === "merge" && card.merge?.state === "failed";
  const signLabel =
    column === "merge" && card.merge?.state === "merging"
      ? "マージ中"
      : column === "merge" && card.merge?.state === "queued"
        ? "マージ待ち"
        : signWords[card.sign];
  const pendingElapsed =
    column === "pending" && card.sign !== "working" && card.stageChangedAt !== null
      ? formatElapsed(card.stageChangedAt, clock(env.now))
      : null;
  return (
    <>
      <div
        className={`text-[14px] leading-[21px] [overflow-wrap:anywhere] ${card.unread ? "font-bold" : "font-medium"}`}
      >
        {marked ? (
          <span className="mr-1.5 inline-block rounded-[3px] bg-accent px-1 text-[10px] leading-4 font-bold text-white align-[1px]">
            マーク
          </span>
        ) : null}
        {card.unread ? (
          <span aria-label="未読" className="mr-1.5 align-[2px] text-[9px] text-accent">
            ●
          </span>
        ) : null}
        <MarkdownInline source={card.title} />
      </div>
      {env.showProject ? (
        <div className="mt-[3px] flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] leading-[18px] text-muted">
          <span className="text-ink">
            <span
              aria-hidden="true"
              className="mr-[5px] inline-block h-[7px] w-[7px] rounded-[2px] align-[-1px]"
              style={{ background: env.colorOf(card.project.id) }}
            />
            {card.project.name}
          </span>
        </div>
      ) : null}
      <div className={`-mx-1 mt-2 rounded px-1.5 pt-1 pb-[5px] ${tone.well}`}>
        <div className={`flex min-w-0 items-baseline gap-[7px] ${tone.text}`}>
          <span
            role="img"
            aria-label={signLabel}
            className={`w-[1em] flex-none text-center font-mono font-bold ${tone.sign}`}
          >
            <SignMark sign={card.sign} motion={env.motion} schedule={env.schedule} />
          </span>
          <span
            className="min-w-0"
            style={clipStyle}
            title={card.statusDetail || status}
            {...(card.statusDetail ? { "aria-label": `${status} ${card.statusDetail}` } : {})}
          >
            {status}
          </span>
        </div>
        {well?.progress ? (
          <div
            className="mt-0.5 ml-[calc(1em+7px)] text-[12px] leading-[18px] text-muted"
            style={clipStyle}
            title={well.progress}
          >
            {well.progress}
          </div>
        ) : null}
        {bar === null ? null : (
          <div
            role="progressbar"
            aria-label="進捗"
            aria-valuenow={bar}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-[5px] mb-px ml-[calc(1em+7px)] h-[3px] overflow-hidden rounded-sm bg-[color-mix(in_srgb,currentColor_18%,white)]"
          >
            <span className="block h-full bg-doing" style={{ width: `${bar}%` }} />
          </div>
        )}
      </div>
      {column === "merge" && (foot || (card.scheduleTaskCount ?? 0) > 0) ? (
        <div className="mt-1.5 flex items-center gap-2 text-[12px] leading-[18px]">
          <div
            className={`min-w-0 flex-1 ${mergeFailed ? "text-wait" : "text-muted"}`}
            style={clipStyle}
            title={mergeFailed && card.merge?.state === "failed" ? card.merge.error : foot}
          >
            {foot}
          </div>
          <ScheduleCardMark card={card} timeZone={env.timeZone} now={env.now} />
        </div>
      ) : null}
      {column !== "merge" &&
      (foot ||
        column === "urgent" ||
        pendingElapsed ||
        (card.closedAt === null && (card.scheduleTaskCount ?? 0) > 0)) ? (
        <div className="mt-1.5 flex items-baseline gap-2.5 text-[12px] leading-[18px] text-muted">
          {column === "urgent" ? (
            <>
              <div className="min-w-0 flex-1">
                {card.pullRequests ? (
                  <div className="min-w-0" style={clipStyle} title={card.pullRequests}>
                    {card.pullRequests}
                  </div>
                ) : null}
                <div className="[overflow-wrap:anywhere]">
                  <span className={tone.sign}>{signWords[card.sign]}</span> {card.stage}
                </div>
              </div>
              <ScheduleCardMark card={card} timeZone={env.timeZone} now={env.now} />
              <span className="flex-none whitespace-nowrap">
                {formatElapsed(card.lastActivityAt, clock(env.now))}
              </span>
            </>
          ) : column === "done" ? (
            <>
              <div className="min-w-0 flex-1">
                {foot.split("\n").map((line) => (
                  <div key={line} className="min-w-0" style={clipStyle} title={line}>
                    {line}
                  </div>
                ))}
              </div>
              <ScheduleCardMark card={card} timeZone={env.timeZone} now={env.now} />
            </>
          ) : column === "pending" ? (
            <>
              <div
                className="min-w-0 flex-1"
                style={clipStyle}
                title={card.pullRequests ?? undefined}
              >
                {card.pullRequests}
              </div>
              <ScheduleCardMark card={card} timeZone={env.timeZone} now={env.now} />
              {pendingElapsed ? (
                <span className="flex-none whitespace-nowrap">{pendingElapsed}</span>
              ) : null}
            </>
          ) : column === "pr" ? (
            <>
              <span className="min-w-0 flex-1" style={clipStyle} title={foot}>
                {foot}
              </span>
              <ScheduleCardMark card={card} timeZone={env.timeZone} now={env.now} />
            </>
          ) : (
            <>
              <span
                className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${well ? footTones[well.footTone] : ""}`}
              >
                {foot.split("\n").map((line, index, lines) =>
                  line === card.pullRequests || index < lines.length - 1 ? (
                    <div key={index} className="min-w-0" style={clipStyle} title={line}>
                      {line}
                    </div>
                  ) : index === 0 ? (
                    line
                  ) : (
                    <span key={index}>{line}</span>
                  ),
                )}
              </span>
              <ScheduleCardMark card={card} timeZone={env.timeZone} now={env.now} />
            </>
          )}
        </div>
      ) : null}
    </>
  );
}

export function cardItem(card: InboxCard, column: ColumnName, env: CardEnvironment): BoardItem {
  const status = cardStatus(card, column, env.now, env.runnerConnected);
  const foot = cardFoot(card, column, env.now);
  const progress =
    column === "implement" ? implementingWell(card, env.now, env.runnerConnected).progress : null;
  return {
    line: {
      kind: "row",
      id: card.key,
      text: `${card.title}  ${status}`,
      target: { url: cardUrl(card) },
    },
    copy: [card.title, status, progress, foot].filter(Boolean).join("\n"),
    dashed: false,
    content: (marked) => <CardContent card={card} column={column} env={env} marked={marked} />,
    conversationId: card.id,
    closed: card.closedAt !== null,
    remainsUrgent: card.section === "decision",
  };
}

export function actionItem(id: string, text: string, action: string): BoardItem {
  return {
    line: { kind: "row", id, text, action },
    copy: text,
    dashed: true,
    content: () => <div className="text-muted">{text}</div>,
  };
}

export function boardColumns(
  data: InboxResponse,
  env: CardEnvironment,
  extras: { start?: BoardItem } = {},
): BoardColumnView[] {
  return data.columns.map(({ name, total, cards }) => {
    const items = cards.map((card) => cardItem(card, name, env));
    if (name === "done" && total > cards.length)
      items.push(
        actionItem("expand:done", `ほか ${total - cards.length} 件を表示する`, "board.expand"),
      );
    if (name === "reply" && extras.start) items.push(extras.start);
    return {
      name,
      label: columnLabels[name],
      count: total,
      hot: name === "urgent" && total > 0,
      empty: name === "reply" && extras.start ? null : `${columnLabels[name]}はありません`,
      items,
    };
  });
}
