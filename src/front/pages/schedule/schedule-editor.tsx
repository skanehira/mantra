import { useId, type ReactNode } from "react";
import type { ScheduleTaskView } from "../../../shared/schedule/api";
import type { ScheduleConversationOption, ScheduleProject } from "../../lib/schedule/api";
import {
  changeTargetKind,
  changeTimingKind,
  type EditorValues,
  type TimingKind,
} from "./editor-state";

const inputClass =
  "h-9 w-full rounded-md border border-line bg-surface px-3 text-[13px] text-ink read-only:bg-raised read-only:text-muted";
const textareaClass =
  "w-full rounded-md border border-line bg-surface px-3 py-2 text-[13px] text-ink read-only:bg-raised read-only:text-muted";
const selectClass =
  "h-9 w-full appearance-none rounded-md border border-line bg-surface pl-3 pr-8 text-[13px] text-ink disabled:opacity-60";
const phoneInputClass =
  "h-11 w-full rounded-lg border border-line bg-ground px-3 text-[16px] text-ink read-only:bg-raised read-only:text-muted";
const phoneTextareaClass =
  "w-full rounded-lg border border-line bg-ground px-3 py-2 text-[16px] text-ink read-only:bg-raised read-only:text-muted";
const phoneSelectClass =
  "h-11 w-full appearance-none rounded-lg border border-line bg-ground pl-3 pr-8 text-[16px] text-ink disabled:opacity-60";

export function isEditableKeyTarget(event: { target: EventTarget | null }): boolean {
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export const targetKindLabels: Record<EditorValues["targetKind"], string> = {
  conversation: "既存の会話",
  new_once: "最初の実行で会話を作り、使い回す",
  new: "実行のたびに新しい会話を作る",
};

const timingKindLabels: Record<TimingKind, string> = {
  once: "1 回",
  every_minutes: "N 分ごと",
  every_hours: "N 時間ごと",
  daily: "毎日",
  weekly: "毎週",
  monthly: "毎月",
  cron: "cron",
};

const weekdayLabels = [
  [1, "月"],
  [2, "火"],
  [3, "水"],
  [4, "木"],
  [5, "金"],
  [6, "土"],
  [7, "日"],
] as const;

export function selectClassFor(phone: boolean) {
  return phone ? phoneSelectClass : selectClass;
}

export function SelectBox({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={`relative block ${className}`}>
      {children}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] leading-none text-muted"
      >
        ▾
      </span>
    </span>
  );
}

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <label className="block max-w-[36rem]">
      <span className="mb-1 block text-[12px] font-medium text-muted">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[12px] text-muted">{hint}</span> : null}
    </label>
  );
}

function LoadErrorNotice({
  message,
  onRetry,
  phone,
}: {
  message: string;
  onRetry?: () => void;
  phone: boolean;
}) {
  return (
    <span className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-wait">
      <span role="alert">{message}</span>
      {onRetry ? (
        <button
          type="button"
          className={`rounded border border-line bg-surface px-2 text-ink ${
            phone ? "h-11 text-[14px]" : "h-7"
          }`}
          onClick={onRetry}
        >
          再読み込み
        </button>
      ) : null}
    </span>
  );
}

export function ScheduleEditor({
  values,
  onChange,
  validation,
  timeZone,
  projects,
  conversations,
  savedTask,
  locked,
  now,
  openUrl,
  phone = false,
  projectsError = null,
  conversationsError = null,
  onRetryProjects,
  onRetryConversations,
}: {
  values: EditorValues;
  onChange: (values: EditorValues) => void;
  validation: string | null;
  timeZone: string;
  projects: ScheduleProject[];
  conversations: ScheduleConversationOption[];
  savedTask: ScheduleTaskView | null;
  locked: boolean;
  now: () => number;
  openUrl?: (url: string) => void;
  phone?: boolean;
  projectsError?: string | null;
  conversationsError?: string | null;
  onRetryProjects?: () => void;
  onRetryConversations?: () => void;
}) {
  const input = phone ? phoneInputClass : inputClass;
  const textarea = phone ? phoneTextareaClass : textareaClass;
  const ids = useId();
  const hasProjects = projects.length > 0;
  const project = projects.find((entry) => entry.id === values.projectId);
  const targetStatus = (() => {
    if (values.targetKind === "conversation") {
      const savedMatches =
        savedTask?.target.kind === "conversation" &&
        savedTask.target.conversationId === values.conversationId;
      if (savedMatches && savedTask) {
        const title = savedTask.target.conversationTitle;
        const status = !savedTask.target.conversationExists
          ? "見つかりません"
          : savedTask.target.conversationClosed
            ? "閉じています"
            : "開いています";
        return title ? `会話「${title}」は${status}` : `配達先の会話は${status}`;
      }
      const selected = conversations.find((entry) => entry.id === values.conversationId);
      return selected ? `会話「${selected.title}」は開いています` : null;
    }
    if (values.targetKind === "new_once") {
      const savedMatches =
        savedTask?.target.kind === "new_once" && savedTask.target.projectId === values.projectId;
      if (savedMatches && savedTask) {
        const conversationId = savedTask.target.conversationId;
        if (!conversationId) return "まだ会話を作っていません";
        const available =
          savedTask.target.conversationExists &&
          !savedTask.target.conversationClosed &&
          !savedTask.target.projectRemoved;
        const title = savedTask.target.conversationTitle ?? "会話が見つかりません";
        return (
          <button
            type="button"
            disabled={!available || !openUrl}
            onClick={() =>
              conversationId && openUrl?.(`/conversations/${encodeURIComponent(conversationId)}`)
            }
            className={`rounded border px-2 text-left text-[12px] ${
              available
                ? "border-line bg-surface text-accent"
                : "cursor-default border-line bg-raised text-muted"
            }`}
          >
            作った会話へ　{title}
          </button>
        );
      }
      return project?.name ?? null;
    }
    return project?.name ?? null;
  })();

  const set = (patch: Partial<EditorValues>) => onChange({ ...values, ...patch });

  return (
    <div className="flex flex-col gap-2">
      <Field label="定期タスクの名前">
        <input
          id={`${ids}-title`}
          aria-label="定期タスクの名前"
          data-1p-ignore=""
          value={values.title}
          readOnly={locked}
          maxLength={120}
          placeholder="例: デプロイの確認"
          className={input}
          onChange={(event) => set({ title: event.target.value })}
        />
      </Field>
      <Field label="指示">
        <textarea
          id={`${ids}-prompt`}
          aria-label="指示"
          data-1p-ignore=""
          rows={3}
          value={values.prompt}
          readOnly={locked}
          placeholder="時刻になったら AI に届ける指示を書きます"
          className={textarea}
          onChange={(event) => set({ prompt: event.target.value })}
        />
      </Field>
      <Field
        label="配達先"
        hint={
          targetStatus ? <span className="block text-[12px] text-muted">{targetStatus}</span> : null
        }
      >
        <SelectBox>
          <select
            className={selectClassFor(phone)}
            aria-label="配達先"
            value={values.targetKind}
            disabled={!hasProjects || locked}
            onChange={(event) =>
              onChange(
                changeTargetKind(
                  values,
                  event.target.value as EditorValues["targetKind"],
                  conversations,
                ),
              )
            }
          >
            <option value="conversation">{targetKindLabels.conversation}</option>
            <option value="new_once">{targetKindLabels.new_once}</option>
            <option value="new">{targetKindLabels.new}</option>
          </select>
        </SelectBox>
      </Field>
      <Field label="プロジェクト">
        <SelectBox>
          <select
            className={selectClassFor(phone)}
            aria-label="プロジェクト"
            value={values.projectId}
            disabled={!hasProjects || locked}
            onChange={(event) => {
              const projectId = event.target.value;
              onChange({
                ...values,
                projectId,
                conversationId: values.targetKind === "conversation" ? "" : values.conversationId,
              });
            }}
          >
            {hasProjects ? null : <option value="">プロジェクトがありません</option>}
            {projects.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </SelectBox>
        {projectsError ? (
          <LoadErrorNotice message={projectsError} onRetry={onRetryProjects} phone={phone} />
        ) : hasProjects ? null : (
          <span className="mt-1 block text-[12px] text-wait">
            プロジェクトがありません。先にプロジェクトを登録してください。
          </span>
        )}
      </Field>
      {values.targetKind === "conversation" ? (
        <Field label="会話">
          <SelectBox>
            <select
              className={selectClassFor(phone)}
              aria-label="会話"
              value={values.conversationId}
              disabled={!hasProjects || locked}
              onChange={(event) => set({ conversationId: event.target.value })}
            >
              <option value="">会話を選んでください</option>
              {savedTask?.target.kind === "conversation" &&
              savedTask.target.conversationId &&
              !conversations.some((entry) => entry.id === savedTask.target.conversationId) ? (
                <option value={savedTask.target.conversationId}>
                  {savedTask.target.conversationTitle ?? "会話が見つかりません"}
                </option>
              ) : null}
              {conversations.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.title}
                </option>
              ))}
            </select>
          </SelectBox>
          {conversationsError ? (
            <LoadErrorNotice
              message={conversationsError}
              onRetry={onRetryConversations}
              phone={phone}
            />
          ) : null}
        </Field>
      ) : null}
      <Field label="実行時刻" hint={`時刻は Mac のタイムゾーン (${timeZone}) で解釈します。`}>
        <div className="flex flex-wrap items-end gap-2">
          <SelectBox className="w-[11rem]">
            <select
              className={selectClassFor(phone)}
              aria-label="実行時刻の種類"
              value={values.timingKind}
              disabled={locked}
              onChange={(event) =>
                onChange(
                  changeTimingKind(values, event.target.value as TimingKind, now(), timeZone),
                )
              }
            >
              {(Object.keys(timingKindLabels) as TimingKind[]).map((kind) => (
                <option key={kind} value={kind}>
                  {timingKindLabels[kind]}
                </option>
              ))}
            </select>
          </SelectBox>
          {values.timingKind === "once" ? (
            <>
              <input
                aria-label="日付"
                data-1p-ignore=""
                value={values.onceDate}
                readOnly={locked}
                placeholder="YYYY-MM-DD"
                className={`${input} max-w-[10rem]`}
                onChange={(event) => set({ onceDate: event.target.value })}
              />
              <input
                aria-label="時刻"
                data-1p-ignore=""
                value={values.onceTime}
                readOnly={locked}
                placeholder="HH:mm"
                className={`${input} max-w-[7rem]`}
                onChange={(event) => set({ onceTime: event.target.value })}
              />
            </>
          ) : null}
          {values.timingKind === "every_minutes" || values.timingKind === "every_hours" ? (
            <>
              <input
                aria-label="間隔"
                data-1p-ignore=""
                inputMode="numeric"
                value={values.intervalAmount}
                readOnly={locked}
                className={`${input} max-w-[6rem]`}
                onChange={(event) => set({ intervalAmount: event.target.value })}
              />
              <SelectBox className="w-[7rem]">
                <select
                  className={selectClassFor(phone)}
                  aria-label="単位"
                  value={values.timingKind === "every_minutes" ? "minutes" : "hours"}
                  disabled={locked}
                  onChange={(event) =>
                    onChange({
                      ...values,
                      timingKind:
                        event.target.value === "minutes" ? "every_minutes" : "every_hours",
                    })
                  }
                >
                  <option value="minutes">分</option>
                  <option value="hours">時間</option>
                </select>
              </SelectBox>
            </>
          ) : null}
          {values.timingKind === "daily" ||
          values.timingKind === "weekly" ||
          values.timingKind === "monthly" ? (
            <input
              aria-label="時刻"
              data-1p-ignore=""
              value={values.time}
              readOnly={locked}
              placeholder="HH:mm"
              className={`${input} max-w-[7rem]`}
              onChange={(event) => set({ time: event.target.value })}
            />
          ) : null}
          {values.timingKind === "weekly" ? (
            <span className="flex gap-1" role="group" aria-label="曜日">
              {weekdayLabels.map(([value, label]) => {
                const checked = values.weekdays.includes(value);
                return (
                  <label
                    key={value}
                    className={`inline-flex ${phone ? "h-11 w-9" : "h-9 w-8"} items-center justify-center rounded-md border text-[13px] ${
                      checked ? "border-accent bg-sel text-accent" : "border-line"
                    } ${locked ? "opacity-60" : ""}`}
                  >
                    <input
                      type="checkbox"
                      className="sr-only"
                      aria-label={label}
                      checked={checked}
                      disabled={locked}
                      onChange={() =>
                        set({
                          weekdays: checked
                            ? values.weekdays.filter((day) => day !== value)
                            : [...values.weekdays, value].sort((a, b) => a - b),
                        })
                      }
                    />
                    {label}
                  </label>
                );
              })}
            </span>
          ) : null}
          {values.timingKind === "monthly" ? (
            <input
              aria-label="日"
              data-1p-ignore=""
              inputMode="numeric"
              value={values.monthlyDay}
              readOnly={locked}
              className={`${input} max-w-[5rem]`}
              onChange={(event) => set({ monthlyDay: event.target.value })}
            />
          ) : null}
          {values.timingKind === "cron" ? (
            <input
              aria-label="cron の式"
              data-1p-ignore=""
              value={values.cron}
              readOnly={locked}
              placeholder="0 9 * * *"
              className={`${input} max-w-[12rem] font-mono`}
              onChange={(event) => set({ cron: event.target.value })}
            />
          ) : null}
        </div>
      </Field>
      {validation ? (
        <p role="alert" className="text-[12px] text-wait">
          {validation}
        </p>
      ) : null}
    </div>
  );
}
