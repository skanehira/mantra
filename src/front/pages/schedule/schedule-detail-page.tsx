import { useCallback, useRef, useState } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 画面を開いているあいだ配信を購読し、離れたら外す
import { useEffect } from "react";
import useSWR from "swr";
import type { ScheduleTaskView } from "../../../shared/schedule/api";
import {
  formatLocalShort,
  formatLocalTimeSeconds,
  formatRelativeUntil,
  nextOccurrence,
  storedTimingSchema,
  type StoredTiming,
} from "../../../shared/schedule/timing";
import type { ServerMessage } from "../../../shared/ws";
import type { BufferController } from "../../buffer/controller";
import { useTicks, type Schedule } from "../../components/working-line";
import {
  ScheduleApiError,
  type ScheduleApi,
  type ScheduleConversationOption,
  type ScheduleProject,
} from "../../lib/schedule/api";
import { Skeleton } from "../../shell/loading";
import {
  buildUpdateSend,
  buildCreateSend,
  conflictMessage,
  defaultNewValues,
  deletedMessage,
  editorOpen,
  editorReopenFromTask,
  editorTransition,
  editorValuesChanged,
  saveFailedMessage,
  sameEditorValues,
  validateEditorValues,
  type EditorEffect,
  type EditorSend,
  type EditorState,
  type EditorValues,
} from "./editor-state";
import { ScheduleEditor, isEditableKeyTarget } from "./schedule-editor";
import { ScheduleRecords } from "./schedule-records";

const defaultSchedule: Schedule = (callback, ms) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  return fallback;
}

function saveErrorMessage(error: unknown): string {
  if (error instanceof ScheduleApiError && error.status === 0) return saveFailedMessage;
  return errorMessage(error, saveFailedMessage);
}

function isNotFound(error: unknown): boolean {
  return error instanceof ScheduleApiError && error.status === 404;
}

function isConflict(error: unknown): boolean {
  return (
    error instanceof ScheduleApiError &&
    error.status === 409 &&
    error.details?.reason === "revision_mismatch"
  );
}

export function scheduleTargetDisabledReason(
  task: ScheduleTaskView,
  now: number,
  timeZone: string,
): string | null {
  if (task.runNowAvailableAt !== null && now < task.runNowAvailableAt)
    return `前の配達から 60 秒たっていません。${formatLocalTimeSeconds(task.runNowAvailableAt, timeZone)} 以降に実行できます。`;
  const target = task.target;
  if (target.projectRemoved) return "配達先のプロジェクトの登録が解除されています。";
  if (target.kind === "conversation" || target.conversationId !== null) {
    if (!target.conversationExists) return "配達先の会話が見つかりません。";
    if (target.conversationClosed) return "配達先の会話が閉じています。";
  }
  return null;
}

export function resumeDisabledReason(
  task: ScheduleTaskView,
  now: number,
  timeZone: string,
): string | null {
  if (task.status !== "paused" || task.lastError !== null) return null;
  const timing = storedTimingSchema.parse(task.timing) as StoredTiming;
  return nextOccurrenceOrNull(timing, now, timeZone) === null
    ? "次に実行する時刻がありません。時刻を変えてから再開してください。"
    : null;
}

function nextOccurrenceOrNull(timing: StoredTiming, now: number, timeZone: string) {
  return nextOccurrence(timing, now, timeZone);
}

export function ScheduleDetailPage({
  controller,
  api,
  taskId,
  tab,
  subscribeChanges,
  schedule = defaultSchedule,
  now: nowOf,
}: {
  controller: Pick<BufferController, "navigate" | "notify">;
  api: ScheduleApi;
  taskId: string;
  tab: "rules" | "records";
  subscribeChanges?: (topic: string, listener: (message?: ServerMessage) => void) => () => void;
  schedule?: Schedule;
  now: () => number;
}) {
  const {
    data: taskData,
    error: taskError,
    mutate: mutateTask,
  } = useSWR(["schedule-task", taskId], () => api.get(taskId), { shouldRetryOnError: false });
  const {
    data: timeZoneData,
    error: zoneError,
    mutate: mutateZone,
  } = useSWR(["schedule-time-zone"], () => api.timeZone(), {
    shouldRetryOnError: false,
  });
  const {
    data: projectsData,
    error: projectsError,
    mutate: mutateProjects,
  } = useSWR(["schedule-projects"], () => api.projects(), { shouldRetryOnError: false });
  const [editorState, setEditor] = useState<EditorState | null>(null);
  const [syncedTask, setSyncedTask] = useState<ScheduleTaskView | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const activeRef = useRef(true);
  const refreshGeneration = useRef(0);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const editorRef = useRef<EditorState | null>(null);
  const taskRef = useRef<ScheduleTaskView | null>(null);
  const timeZoneRef = useRef("UTC");
  const savingRef = useRef(false);
  useTicks(schedule, 30_000, true);
  const now = nowOf();
  const timeZone = timeZoneData ?? "UTC";

  let effectiveEditor = editorState;
  if (taskData && timeZoneData !== undefined && syncedTask !== taskData) {
    const next =
      syncedTask === null || syncedTask.id !== taskData.id
        ? editorOpen(taskData, defaultNewValues({ projectId: "", now, timeZone }), timeZone)
        : editorTransition(
            editorState ?? editorReopenFromTask(taskData, timeZone),
            { type: "externalUpdate", task: taskData },
            timeZone,
          ).state;
    effectiveEditor = next;
    setSyncedTask(taskData);
    setEditor(next);
  }
  editorRef.current = effectiveEditor;
  taskRef.current = taskData ?? null;
  timeZoneRef.current = timeZone;

  const projectList = projectsData ?? [];
  const taskProjectId = taskData?.target.projectId;
  const taskProjectName = taskData?.target.projectName;
  const projects =
    taskProjectId && taskProjectName && !projectList.some((project) => project.id === taskProjectId)
      ? [...projectList, { id: taskProjectId, name: taskProjectName }]
      : projectList;
  const projectId = editorState?.values.projectId ?? taskData?.target.projectId ?? "";
  const {
    data: conversationsData,
    error: conversationsError,
    mutate: mutateConversations,
  } = useSWR(
    projectId ? ["schedule-conversations", projectId] : null,
    () => api.conversations(projectId),
    { shouldRetryOnError: false },
  );
  const conversations: ScheduleConversationOption[] = conversationsData ?? [];

  const applyEffect = useCallback(
    (effect: EditorEffect) => {
      if (effect.type === "navigate") {
        void controller.navigate(effect.url);
        if (effect.notify) controller.notify(effect.notify);
      } else if (effect.type === "notify") {
        controller.notify(effect.message);
      }
    },
    [controller],
  );

  const applyDeleted = useCallback(() => {
    const state = editorRef.current;
    applyEffect(
      state
        ? editorTransition(state, { type: "deleted" }, timeZoneRef.current).effect
        : { type: "navigate", url: "/schedule", notify: deletedMessage },
    );
  }, [applyEffect]);

  const refreshTask = useCallback(async () => {
    const current = ++refreshGeneration.current;
    try {
      const next = await api.get(taskId);
      if (!activeRef.current || current !== refreshGeneration.current) return;
      await mutateTask(next, { revalidate: false });
    } catch (error) {
      if (!activeRef.current || current !== refreshGeneration.current) return;
      if (isNotFound(error)) applyDeleted();
    }
  }, [api, taskId, mutateTask, applyDeleted]);

  useEffect(() => {
    activeRef.current = true;
    const off = subscribeChanges?.("app", (message) => {
      if (!message || message.type === "schedule_changed") void refreshTask();
    });
    return () => {
      activeRef.current = false;
      refreshGeneration.current++;
      off?.();
    };
  }, [refreshTask, subscribeChanges]);

  const runSend = async (send: EditorSend, isNew: boolean) => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      const saved =
        send.kind === "create" ? await api.create(send.body) : await api.patch(taskId, send.body);
      const current = editorRef.current;
      if (current) {
        const transition = editorTransition(
          current,
          { type: "responseOk", task: saved, isNew },
          timeZoneRef.current,
        );
        setEditor(transition.state);
        applyEffect(transition.effect);
      }
      await mutateTask(saved, { revalidate: false });
    } catch (error) {
      const current = editorRef.current;
      if (!current) return;
      const transition = editorTransition(
        current,
        isConflict(error)
          ? { type: "responseConflict", message: conflictMessage }
          : { type: "responseFailure", message: saveErrorMessage(error) },
        timeZoneRef.current,
      );
      setEditor(transition.state);
    } finally {
      savingRef.current = false;
    }
  };

  const submit = () => {
    const state = editorRef.current;
    const currentTask = taskRef.current;
    if (!state || !currentTask || (state.status !== "editing" && state.status !== "failed")) return;
    const validation = validateEditorValues(state.values, timeZoneRef.current, now);
    const validationText = validation.ok ? null : validation.message;
    const transition = editorTransition(
      state,
      {
        type: "submit",
        validation: validationText,
        build: (values) =>
          buildUpdateSend(values, state.saved, currentTask, timeZoneRef.current, now),
      },
      timeZoneRef.current,
    );
    setEditor(transition.state);
    if (transition.effect.type === "send") void runSend(transition.effect.send, false);
  };

  const changeValues = (values: EditorValues) => {
    const state = editorRef.current;
    if (!state) return;
    const validation = validateEditorValues(values, timeZoneRef.current, now);
    setEditor(editorValuesChanged(state, values, validation.ok ? null : validation.message));
  };

  const reloadLatest = async () => {
    try {
      const latest = await api.get(taskId);
      setEditor(editorReopenFromTask(latest, timeZoneRef.current));
      await mutateTask(latest, { revalidate: false });
    } catch (error) {
      if (isNotFound(error)) applyDeleted();
      else controller.notify(errorMessage(error, "定期タスクを読み込めませんでした。"), "error");
    }
  };

  const runAction = async (action: "pause" | "resume" | "run") => {
    const currentTask = taskRef.current;
    const state = editorRef.current;
    if (!currentTask || !state || state.status !== "display" || busy) return;
    setBusy(true);
    try {
      if (action === "run") {
        await api.run(taskId, currentTask.revision);
        const latest = await api.get(taskId);
        setEditor(editorReopenFromTask(latest, timeZoneRef.current));
        await mutateTask(latest, { revalidate: false });
      } else {
        const updated = await api.patch(taskId, {
          expected_revision: currentTask.revision,
          active: action === "resume",
        });
        setEditor(editorReopenFromTask(updated, timeZoneRef.current));
        await mutateTask(updated, { revalidate: false });
      }
    } catch (error) {
      if (isNotFound(error)) {
        applyDeleted();
        return;
      }
      controller.notify(errorMessage(error, "操作に失敗しました。"), "error");
      if (isConflict(error) || action === "run") void refreshTask();
    } finally {
      setBusy(false);
    }
  };

  const deleteTask = async () => {
    const currentTask = taskRef.current;
    if (!currentTask || busy) return;
    setBusy(true);
    try {
      await api.remove(taskId, currentTask.revision);
      setConfirming(false);
      void controller.navigate("/schedule");
      controller.notify("定期タスクを削除しました");
    } catch (error) {
      setConfirming(false);
      if (isNotFound(error)) {
        applyDeleted();
        return;
      }
      controller.notify(errorMessage(error, "削除できませんでした。"), "error");
      if (isConflict(error)) void refreshTask();
    } finally {
      setBusy(false);
    }
  };

  const selectTab = (next: "rules" | "records") => {
    if (next === tab) return;
    const base = `/schedule/${encodeURIComponent(taskId)}`;
    void controller.navigate(next === "records" ? `${base}?tab=records` : base);
  };

  if (taskData === undefined && isNotFound(taskError))
    return (
      <div className="min-h-0 flex-1 overflow-auto bg-ground p-4 text-[13px]">
        <div className="mx-auto max-w-[52rem] rounded-xl border border-line bg-surface p-5">
          <p>定期タスクが見つかりません。</p>
          <button
            type="button"
            className="mt-3 h-9 rounded-md border border-line bg-surface px-4"
            onClick={() => controller.navigate("/schedule")}
          >
            一覧へ戻る
          </button>
        </div>
      </div>
    );
  if (taskData === undefined && taskError)
    return (
      <div className="min-h-0 flex-1 overflow-auto bg-ground p-4 text-[13px]">
        <div className="mx-auto max-w-[52rem] rounded-xl border border-line bg-surface p-5">
          <p role="alert" className="text-wait">
            {errorMessage(taskError, "定期タスクを読み込めませんでした。")}
          </p>
          <button
            type="button"
            className="mt-3 h-9 rounded-md border border-line bg-surface px-4"
            onClick={() => {
              void mutateTask();
              void mutateProjects();
              void mutateZone();
            }}
          >
            再読み込み
          </button>
        </div>
      </div>
    );
  if (projectsError || zoneError)
    return (
      <div className="min-h-0 flex-1 overflow-auto bg-ground p-4 text-[13px]">
        <div className="mx-auto max-w-[52rem] rounded-xl border border-line bg-surface p-5">
          <p role="alert" className="text-wait">
            {errorMessage(projectsError ?? zoneError, "定期タスクを読み込めませんでした。")}
          </p>
          <button
            type="button"
            className="mt-3 h-9 rounded-md border border-line bg-surface px-4"
            onClick={() => {
              void mutateProjects();
              void mutateZone();
            }}
          >
            再読み込み
          </button>
        </div>
      </div>
    );
  if (taskData === undefined || timeZoneData === undefined || !effectiveEditor)
    return (
      <div
        className="min-h-0 flex-1 overflow-auto bg-ground p-4"
        aria-label="定期タスクを読み込み中"
      >
        <Skeleton side="main" />
      </div>
    );
  const task = taskData;
  const editor = effectiveEditor;

  const locked = editor.status === "saving" || editor.status === "conflict";
  const validation = validateEditorValues(editor.values, timeZone, now);
  const canSave =
    (editor.status === "editing" || editor.status === "failed") &&
    validation.ok &&
    !sameEditorValues(editor.values, editor.saved);
  const dirty = editor.status !== "display";
  const resumeReason = resumeDisabledReason(task, now, timeZone);
  const runDisabledReason = scheduleTargetDisabledReason(task, now, timeZone);
  const pauseOrResumeLabel = task.status === "paused" ? "再開" : "一時停止";

  return (
    <div
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-auto bg-ground p-4 text-[13px] leading-6"
      data-schedule-detail=""
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (
          confirming &&
          (event.key === "y" || event.key === "Y" || event.key === "n" || event.key === "N") &&
          (event.metaKey || event.ctrlKey || event.altKey || isEditableKeyTarget(event))
        )
          return;
        if (confirming && (event.key === "y" || event.key === "Y")) {
          event.preventDefault();
          void deleteTask();
          return;
        }
        if (confirming && (event.key === "n" || event.key === "N")) {
          event.preventDefault();
          setConfirming(false);
          return;
        }
        if (event.key !== "Enter") return;
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          tag === "BUTTON" ||
          tag === "A"
        )
          return;
        if (canSave && !locked) {
          event.preventDefault();
          submit();
        }
      }}
    >
      <div className="mx-auto max-w-[52rem] rounded-xl border border-line bg-surface p-4">
        <button
          type="button"
          className="mb-2 text-[12px] text-muted hover:underline"
          onClick={() => controller.navigate("/schedule")}
        >
          ‹ 一覧へ戻る
        </button>
        <div className="flex items-start gap-3">
          <h1 className="min-w-0 flex-1 text-[18px] leading-7 font-bold wrap-anywhere">
            {task.title}
          </h1>
          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[12px] ${
              task.status === "active" ? "border-accent text-accent" : "border-line text-muted"
            }`}
          >
            {task.status === "active" ? "有効" : task.status === "paused" ? "一時停止" : "終了"}
          </span>
        </div>
        <div
          className="mt-3 flex gap-1 border-b border-line"
          role="tablist"
          aria-label="定期タスクの表示"
        >
          {(
            [
              ["rules", "ルール"],
              ["records", "記録"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              ref={(element) => {
                tabRefs.current[value] = element;
              }}
              type="button"
              role="tab"
              aria-selected={tab === value}
              tabIndex={tab === value ? 0 : -1}
              className={`-mb-px border-b-2 px-3 py-2 text-[13px] ${
                tab === value
                  ? "border-accent font-bold text-accent"
                  : "border-transparent text-muted"
              }`}
              onClick={() => selectTab(value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                  event.preventDefault();
                  const next = value === "rules" ? "records" : "rules";
                  selectTab(next);
                  tabRefs.current[next]?.focus();
                }
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {confirming ? (
          <div className="mt-3 rounded-md border border-line bg-raised p-3">
            <p className="text-[13px]">
              定期タスク「{task.title}」と配達の記録を削除しますか? 会話と届いた指示は残ります。
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                autoFocus
                className="h-9 rounded-md border border-line bg-surface px-4 text-[13px]"
                onClick={() => setConfirming(false)}
              >
                いいえ (n)
              </button>
              <button
                type="button"
                className="h-9 rounded-md bg-wait px-4 text-[13px] font-bold text-surface"
                onClick={() => void deleteTask()}
              >
                はい (y)
              </button>
            </div>
          </div>
        ) : null}
        {tab === "records" ? (
          <ScheduleRecords
            taskId={taskId}
            api={api}
            timeZone={timeZone}
            subscribeChanges={subscribeChanges}
            openUrl={(url) => controller.navigate(url)}
          />
        ) : (
          <div className="mt-4">
            {task.status === "paused" ? (
              <p className="mb-3 rounded-md border border-line bg-raised px-3 py-2 text-[13px]">
                一時停止中です。再開すると次の回から配達します。
              </p>
            ) : null}
            {task.status === "ended" ? (
              <p className="mb-3 rounded-md border border-line bg-raised px-3 py-2 text-[13px]">
                終了しました。時刻を変えると有効に戻ります。
              </p>
            ) : null}
            {task.lastError ? (
              <p
                role="alert"
                className="mb-3 rounded-md border border-wait bg-ground px-3 py-2 text-[13px] text-wait"
              >
                配達できません: {task.lastError}
              </p>
            ) : null}
            {editor.status === "conflict" ? (
              <div
                role="alert"
                className="mb-3 flex items-center gap-3 rounded-md border border-wait bg-ground px-3 py-2 text-[13px]"
              >
                <span className="min-w-0 flex-1 text-wait">
                  {editor.message ?? conflictMessage}
                </span>
                <button
                  type="button"
                  className="h-8 shrink-0 rounded-md border border-line bg-surface px-3"
                  onClick={() => void reloadLatest()}
                >
                  最新を読み込む
                </button>
              </div>
            ) : null}
            {editor.status === "failed" && editor.message ? (
              <p role="alert" className="mb-3 text-[13px] text-wait">
                {editor.message}
              </p>
            ) : null}
            <ScheduleEditor
              api={api}
              values={editor.values}
              onChange={changeValues}
              validation={editor.validation}
              timeZone={timeZone}
              projects={projects}
              conversations={conversations}
              savedTask={editor.savedTask}
              locked={locked}
              now={nowOf}
              openUrl={(url) => controller.navigate(url)}
              projectsError={
                projectsError
                  ? errorMessage(projectsError, "定期タスクを読み込めませんでした。")
                  : null
              }
              conversationsError={
                conversationsError
                  ? errorMessage(conversationsError, "定期タスクを読み込めませんでした。")
                  : null
              }
              onRetryProjects={() => void mutateProjects()}
              onRetryConversations={() => void mutateConversations()}
            />
            {dirty ? (
              <div className="mt-4 flex items-center gap-2">
                <button
                  type="button"
                  aria-disabled={!canSave || locked}
                  className={`h-9 rounded-md px-4 text-[13px] font-bold ${
                    canSave && !locked ? "bg-accent text-surface" : "bg-raised text-muted"
                  }`}
                  onClick={() => {
                    if (canSave && !locked) submit();
                  }}
                >
                  保存する
                </button>
                <button
                  type="button"
                  className="h-9 rounded-md border border-line bg-surface px-4 text-[13px]"
                  onClick={() => {
                    const state = editorRef.current;
                    if (!state) return;
                    setEditor({
                      ...state,
                      status: "display",
                      values: state.saved,
                      message: null,
                      validation: null,
                    });
                  }}
                >
                  変更を取り消す
                </button>
              </div>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
              {task.status !== "ended" ? (
                <button
                  type="button"
                  aria-disabled={
                    dirty || busy || (task.status === "paused" && resumeReason !== null)
                  }
                  className={`h-9 rounded-md border border-line bg-surface px-4 text-[13px] ${
                    dirty || busy || (task.status === "paused" && resumeReason !== null)
                      ? "text-muted"
                      : ""
                  }`}
                  onClick={() => {
                    if (dirty || busy) return;
                    if (task.status === "paused" && resumeReason !== null) return;
                    void runAction(task.status === "paused" ? "resume" : "pause");
                  }}
                >
                  {pauseOrResumeLabel}
                </button>
              ) : null}
              <button
                type="button"
                aria-disabled={dirty || busy || runDisabledReason !== null}
                className={`h-9 rounded-md border border-line bg-surface px-4 text-[13px] ${
                  dirty || busy || runDisabledReason !== null ? "text-muted" : ""
                }`}
                onClick={() => {
                  if (dirty || busy || runDisabledReason !== null) return;
                  void runAction("run");
                }}
              >
                今すぐ実行
              </button>
              <span className="min-w-0 text-[12px] text-muted">
                {dirty
                  ? "保存するか変更を取り消してから操作してください"
                  : task.status === "paused" && resumeReason
                    ? resumeReason
                    : (runDisabledReason ??
                      (task.status === "active" && task.nextRunAt !== null
                        ? task.nextRunAt <= now && task.lastError === null
                          ? "配達待ち"
                          : `次 ${formatLocalShort(task.nextRunAt, now, timeZone)} (${formatRelativeUntil(task.nextRunAt, now)})`
                        : ""))}
              </span>
              <button
                type="button"
                aria-disabled={dirty || busy}
                className={`ml-auto h-9 rounded-md border border-wait px-4 text-[13px] text-wait ${
                  dirty || busy ? "opacity-60" : ""
                }`}
                onClick={() => {
                  if (dirty || busy) return;
                  setConfirming(true);
                }}
              >
                削除する
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function ScheduleNewPage({
  controller,
  api,
  initialProjectId,
  now: nowOf,
}: {
  controller: Pick<BufferController, "navigate" | "notify">;
  api: ScheduleApi;
  initialProjectId?: string;
  now: () => number;
}) {
  const {
    data: timeZoneData,
    error: zoneError,
    mutate: mutateZone,
  } = useSWR(["schedule-time-zone"], () => api.timeZone(), { shouldRetryOnError: false });
  const {
    data: projectsData,
    error: projectsError,
    mutate: mutateProjects,
  } = useSWR(["schedule-projects"], () => api.projects(), { shouldRetryOnError: false });
  const [editorState, setEditor] = useState<EditorState | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [busy, setBusy] = useState(false);
  const editorRef = useRef<EditorState | null>(null);
  const timeZoneRef = useRef("UTC");
  const savingRef = useRef(false);
  const now = nowOf();
  const timeZone = timeZoneData ?? "UTC";
  const projects: ScheduleProject[] = projectsData ?? [];
  const loadError = zoneError ?? projectsError;
  let effectiveEditor = editorState;
  if (!initialized && timeZoneData !== undefined && projectsData !== undefined) {
    const preferred = projectsData.some((project) => project.id === initialProjectId)
      ? initialProjectId!
      : (projectsData[0]?.id ?? "");
    const next = editorOpen(
      null,
      defaultNewValues({ projectId: preferred, now, timeZone: timeZoneData }),
      timeZoneData,
    );
    effectiveEditor = next;
    setInitialized(true);
    setEditor(next);
  }
  editorRef.current = effectiveEditor;
  timeZoneRef.current = timeZone;
  const projectId = effectiveEditor?.values.projectId ?? "";
  const {
    data: conversationsData,
    error: conversationsError,
    mutate: mutateConversations,
  } = useSWR(
    projectId ? ["schedule-conversations", projectId] : null,
    () => api.conversations(projectId),
    { shouldRetryOnError: false },
  );
  const conversations: ScheduleConversationOption[] = conversationsData ?? [];
  if (loadError)
    return (
      <div className="min-h-0 flex-1 overflow-auto bg-ground p-5 text-[13px]">
        <p role="alert" className="text-wait">
          {errorMessage(loadError, "定期タスクを読み込めませんでした。")}
        </p>
        <button
          type="button"
          className="mt-3 h-9 rounded-md border border-line bg-surface px-4"
          onClick={() => {
            void mutateZone();
            void mutateProjects();
          }}
        >
          再読み込み
        </button>
      </div>
    );
  if (!effectiveEditor)
    return (
      <div
        className="min-h-0 flex-1 overflow-auto bg-ground p-5"
        aria-label="定期タスクを読み込み中"
      >
        <Skeleton side="main" />
      </div>
    );
  const editor = effectiveEditor;
  const validation = validateEditorValues(editor.values, timeZone, now);
  const locked = editor.status === "saving" || editor.status === "conflict";
  const canCreate = validation.ok && !locked;
  const submit = async () => {
    if (!canCreate || savingRef.current) return;
    const send = buildCreateSend(editor.values, timeZone, now);
    if (!send) return;
    savingRef.current = true;
    setBusy(true);
    const transition = editorTransition(
      editor,
      {
        type: "submit",
        validation: null,
        build: () => send,
      },
      timeZone,
    );
    setEditor(transition.state);
    if (transition.effect.type !== "send") {
      savingRef.current = false;
      setBusy(false);
      return;
    }
    try {
      const created = await api.create(send.body);
      const done = editorTransition(
        transition.state,
        { type: "responseOk", task: created, isNew: true },
        timeZone,
      );
      setEditor(done.state);
      if (done.effect.type === "navigate") void controller.navigate(done.effect.url);
    } catch (error) {
      const failed = editorTransition(
        transition.state,
        isConflict(error)
          ? { type: "responseConflict", message: conflictMessage }
          : { type: "responseFailure", message: saveErrorMessage(error) },
        timeZone,
      );
      setEditor(failed.state);
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };
  return (
    <div
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-auto bg-ground p-5 text-[13px] leading-6"
      data-schedule-new=""
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.key !== "Enter") return;
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          tag === "BUTTON" ||
          tag === "A"
        )
          return;
        event.preventDefault();
        void submit();
      }}
    >
      <div className="mx-auto max-w-[52rem] rounded-xl border border-line bg-surface p-4">
        <button
          type="button"
          className="mb-2 text-[12px] text-muted hover:underline"
          onClick={() => controller.navigate("/schedule")}
        >
          ‹ 一覧へ戻る
        </button>
        <h1 className="text-[18px] font-bold">新しい定期タスク</h1>
        <p className="mt-1 text-[12px] text-muted">
          時刻になると、決めた指示を選んだ会話に届けます。
        </p>
        {editor.status === "failed" && editor.message ? (
          <p role="alert" className="mt-2 text-[13px] text-wait">
            {editor.message}
          </p>
        ) : null}
        <div className="mt-3">
          <ScheduleEditor
            api={api}
            values={editor.values}
            onChange={(values) => {
              const current = editorRef.current;
              if (!current) return;
              const checked = validateEditorValues(values, timeZoneRef.current, now);
              setEditor(editorValuesChanged(current, values, checked.ok ? null : checked.message));
            }}
            validation={editor.validation}
            timeZone={timeZone}
            projects={projects}
            conversations={conversations}
            savedTask={null}
            locked={locked}
            now={nowOf}
            openUrl={(url) => controller.navigate(url)}
            conversationsError={
              conversationsError
                ? errorMessage(conversationsError, "定期タスクを読み込めませんでした。")
                : null
            }
            onRetryConversations={() => void mutateConversations()}
          />
        </div>
        <div className="mt-3 flex items-center gap-2 border-t border-line pt-3">
          <button
            type="button"
            aria-disabled={!canCreate || busy}
            className={`h-9 rounded-md px-4 text-[13px] font-bold ${
              canCreate && !busy ? "bg-accent text-surface" : "bg-raised text-muted"
            }`}
            onClick={() => void submit()}
          >
            作成する
          </button>
          <button
            type="button"
            className="h-9 rounded-md border border-line bg-surface px-4 text-[13px]"
            onClick={() => controller.navigate("/schedule")}
          >
            やめる
          </button>
        </div>
      </div>
    </div>
  );
}

export function scheduleTabFromQuery(query: string | undefined): "rules" | "records" {
  return new URLSearchParams(query).get("tab") === "records" ? "records" : "rules";
}

export function scheduleNewInitialProject(query: string | undefined): string | undefined {
  const value = new URLSearchParams(query).get("project");
  return value || undefined;
}
