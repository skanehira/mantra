import { useCallback, useRef, useState } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 画面を開いているあいだ配信を購読し、離れたら外す
import { useEffect } from "react";
import useSWR from "swr";
import type { ScheduleTaskView } from "../../../shared/schedule/api";
import { storedTimingSchema, type StoredTiming } from "../../../shared/schedule/timing-schema";
import { nextOccurrence } from "../../../shared/schedule/occurrence";
import {
  formatLocalShort,
  formatLocalTimeSeconds,
  formatRelativeUntil,
} from "../../../shared/schedule/timing-format";
import type { ServerMessage } from "../../../shared/ws";
import type { BufferController } from "../../buffer/controller";
import { usePageKeys } from "../../buffer/page-keys";
import { useTicks, type Schedule } from "../../components/working-line";
import { ScheduleApiError, type ScheduleApi, type ScheduleProject } from "../../lib/schedule/api";
import { Skeleton } from "../../shell/loading";
import {
  EditConversation,
  type ScheduleConversationServices,
} from "../../components/schedule/EditConversation";
import { moveFocusBetweenColumns } from "../../components/schedule/focus-between-columns";
import { useWideLayout } from "../../components/schedule/use-wide-layout";
import {
  buildUpdateSend,
  buildCreateSend,
  conflictMessage,
  defaultNewValues,
  deletedMessage,
  editorActionMessages,
  editorOpen,
  editorReopenFromTask,
  editorTransition,
  editorValuesChanged,
  saveFailedMessage,
  sameEditorValues,
  sameTaskExceptEditConversation,
  validateEditorValues,
  type EditorEffect,
  type EditorSend,
  type EditorState,
  type EditorValues,
} from "./editor-state";
import type { StockSession } from "../../lib/stock/session";
import { ScheduleEditor } from "./schedule-editor";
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
  if (target.conversationId !== null) {
    if (!target.conversationExists) return "配達先の会話が見つかりません。";
    if (target.conversationEnded) return "配達先の会話が終了しています。";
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
  conversation,
  stockSession,
  schedule = defaultSchedule,
  now: nowOf,
}: {
  controller: BufferController;
  api: ScheduleApi;
  taskId: string;
  tab: "rules" | "records";
  subscribeChanges?: (topic: string, listener: (message?: ServerMessage) => void) => () => void;
  conversation?: ScheduleConversationServices;
  stockSession?: (id: string) => StockSession;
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
  const confirmBoxRef = useRef<HTMLDivElement | null>(null);
  const enterSaveRef = useRef<() => boolean>(() => false);
  const activeRef = useRef(true);
  const refreshGeneration = useRef(0);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const editorRef = useRef<EditorState | null>(null);
  const taskRef = useRef<ScheduleTaskView | null>(null);
  const timeZoneRef = useRef("UTC");
  const savingRef = useRef(false);
  const reloadingRef = useRef(false);
  const { wide, attach: attachRoot } = useWideLayout();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const conversationRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  useTicks(schedule, 30_000, true);
  const now = nowOf();
  const timeZone = timeZoneData ?? "UTC";

  let effectiveEditor = editorState;
  if (taskData && timeZoneData !== undefined && syncedTask !== taskData) {
    if (
      syncedTask !== null &&
      syncedTask.id === taskData.id &&
      editorState !== null &&
      sameTaskExceptEditConversation(syncedTask, taskData)
    ) {
      const linked = { ...editorState, savedTask: taskData };
      effectiveEditor = linked;
      setSyncedTask(taskData);
      setEditor(linked);
    } else {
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
    if (reloadingRef.current) return;
    reloadingRef.current = true;
    try {
      const latest = await api.get(taskId);
      setEditor(editorReopenFromTask(latest, timeZoneRef.current));
      await mutateTask(latest, { revalidate: false });
    } catch (error) {
      if (isNotFound(error)) applyDeleted();
      else controller.notify(errorMessage(error, "定期タスクを読み込めませんでした。"), "error");
    } finally {
      reloadingRef.current = false;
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
        await mutateTask(latest, { revalidate: false });
      } else {
        const updated = await api.patch(taskId, {
          expected_revision: currentTask.revision,
          active: action === "resume",
        });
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

  const page = usePageKeys({
    controller,
    view: "schedule-task",
    title: "定期タスク",
    url: `/schedule/${encodeURIComponent(taskId)}`,
    confirmation: {
      active: confirming,
      container: () => confirmBoxRef.current,
      answer: (key) => {
        if (key === "y") void deleteTask();
        else setConfirming(false);
      },
    },
    local: (_event, key) => (key === "<CR>" ? enterSaveRef.current() : false),
  });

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
  enterSaveRef.current = () => {
    if (!canSave || locked) return false;
    submit();
    return true;
  };
  const dirty = editor.status !== "display";
  const resumeReason = resumeDisabledReason(task, now, timeZone);
  const runDisabledReason = scheduleTargetDisabledReason(task, now, timeZone);
  const pauseOrResumeLabel = task.status === "paused" ? "再開" : "一時停止";
  const pauseDisabled = dirty || busy || (task.status === "paused" && resumeReason !== null);
  const runDisabled = dirty || busy || runDisabledReason !== null;
  const deleteDisabled = dirty || busy;
  const actionMessage =
    editorActionMessages[editor.status] ??
    (busy
      ? ""
      : task.status === "paused" && resumeReason
        ? resumeReason
        : (runDisabledReason ??
          (task.status === "active" && task.nextRunAt !== null
            ? task.nextRunAt <= now && task.lastError === null
              ? "配達待ち"
              : `次 ${formatLocalShort(task.nextRunAt, now, timeZone)} (${formatRelativeUntil(task.nextRunAt, now)})`
            : "")));
  const startEditConversation = async () => {
    if (starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const { conversationId } = await api.editConversation(taskId);
      const current = taskRef.current;
      if (current)
        await mutateTask({ ...current, editConversationId: conversationId }, { revalidate: false });
    } catch (error) {
      setStartError(errorMessage(error, "会話を始められませんでした。"));
    } finally {
      setStarting(false);
    }
  };
  const openEditConversation = async () => {
    const current = taskRef.current;
    if (!current) return;
    if (current.editConversationId !== null) {
      void controller.navigate(`/conversations/${encodeURIComponent(current.editConversationId)}`);
      return;
    }
    if (starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const { conversationId } = await api.editConversation(taskId);
      await mutateTask({ ...current, editConversationId: conversationId }, { revalidate: false });
      void controller.navigate(`/conversations/${encodeURIComponent(conversationId)}`);
    } catch (error) {
      setStartError(errorMessage(error, "会話を始められませんでした。"));
    } finally {
      setStarting(false);
    }
  };

  const statusNotices = (
    <>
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
    </>
  );
  const editorMessages = (
    <>
      {editor.status === "conflict" ? (
        <div
          role="alert"
          className="mb-3 flex items-center gap-3 rounded-md border border-wait bg-ground px-3 py-2 text-[13px]"
        >
          <span className="min-w-0 flex-1 text-wait">{editor.message ?? conflictMessage}</span>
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
    </>
  );
  const saveRow = dirty ? (
    <div className={`flex items-center gap-2 ${wide ? "" : "mt-4"}`}>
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
        aria-disabled={locked}
        className={`h-9 rounded-md border border-line px-4 text-[13px] ${
          locked ? "bg-raised text-muted cursor-not-allowed" : "bg-surface"
        }`}
        onClick={() => {
          const state = editorRef.current;
          if (!state || locked) return;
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
  ) : null;
  const actionRow = (
    <div
      className={`flex flex-wrap items-center gap-2 ${
        wide ? (dirty ? "mt-3" : "") : "mt-3 border-t border-line pt-3"
      }`}
    >
      {task.status !== "ended" ? (
        <button
          type="button"
          aria-disabled={pauseDisabled}
          className={`h-9 rounded-md border border-line px-4 text-[13px] ${
            pauseDisabled ? "bg-raised text-muted cursor-not-allowed" : "bg-surface"
          }`}
          onClick={() => {
            if (pauseDisabled) return;
            void runAction(task.status === "paused" ? "resume" : "pause");
          }}
        >
          {pauseOrResumeLabel}
        </button>
      ) : null}
      <button
        type="button"
        aria-disabled={runDisabled}
        className={`h-9 rounded-md border border-line px-4 text-[13px] ${
          runDisabled ? "bg-raised text-muted cursor-not-allowed" : "bg-surface"
        }`}
        onClick={() => {
          if (runDisabled) return;
          void runAction("run");
        }}
      >
        今すぐ実行
      </button>
      <span className="min-w-0 text-[12px] text-muted">{actionMessage}</span>
      <button
        type="button"
        aria-disabled={deleteDisabled}
        className={`ml-auto h-9 rounded-md border px-4 text-[13px] ${
          deleteDisabled
            ? "border-line bg-raised text-muted cursor-not-allowed"
            : "border-wait bg-surface text-wait"
        }`}
        onClick={() => {
          if (deleteDisabled) return;
          setConfirming(true);
        }}
      >
        削除する
      </button>
    </div>
  );
  const editorFields = (
    <ScheduleEditor
      api={api}
      values={editor.values}
      onChange={changeValues}
      validation={editor.validation}
      timeZone={timeZone}
      projects={projects}
      savedTask={editor.savedTask}
      locked={locked}
      now={nowOf}
      openUrl={(url) => controller.navigate(url)}
      projectsError={
        projectsError ? errorMessage(projectsError, "定期タスクを読み込めませんでした。") : null
      }
      onRetryProjects={() => void mutateProjects()}
    />
  );

  return (
    <div
      {...page.rootProps}
      onKeyDownCapture={(event) => {
        if (wide)
          moveFocusBetweenColumns(event, {
            controller,
            conversation: conversationRef.current,
            settings: settingsRef.current,
          });
      }}
      className={`min-h-0 flex-1 bg-ground p-4 text-[13px] leading-6 ${
        wide && tab === "rules" ? "flex flex-col overflow-y-auto" : "overflow-auto"
      }`}
      data-schedule-detail=""
    >
      <div
        ref={attachRoot}
        className={`mx-auto w-full ${wide ? "max-w-[72rem]" : "max-w-[52rem]"} rounded-xl border border-line bg-surface p-4 ${
          wide && tab === "rules" ? "flex flex-1 flex-col" : ""
        }`}
      >
        <button
          type="button"
          className="mb-2 self-start text-[12px] text-muted hover:underline"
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
          <div ref={confirmBoxRef} className="mt-3 rounded-md border border-line bg-raised p-3">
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
          <div
            className={
              wide
                ? "mt-4 grid flex-1 grid-cols-[minmax(0,1fr)_32rem] grid-rows-[minmax(min-content,1fr)] gap-4"
                : "mt-4"
            }
          >
            {wide ? (
              <div
                ref={conversationRef}
                className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line [contain:size]"
              >
                {conversation ? (
                  <EditConversation
                    controller={controller}
                    taskTitle={task.title}
                    conversationId={task.editConversationId}
                    services={conversation}
                    stockSession={stockSession}
                    onOpenConversation={(id) =>
                      void controller.navigate(`/conversations/${encodeURIComponent(id)}`)
                    }
                    onStartConversation={() => void startEditConversation()}
                    startError={startError}
                    starting={starting}
                  />
                ) : null}
              </div>
            ) : null}
            <div
              ref={settingsRef}
              data-schedule-settings=""
              className={`min-w-0 ${wide ? "grid grid-rows-[minmax(6rem,1fr)_auto]" : ""}`}
            >
              {wide ? (
                <>
                  <div className="min-h-0 overflow-y-auto [contain:size]">
                    {statusNotices}
                    {editorFields}
                  </div>
                  <div className="shrink-0 border-t border-line bg-surface pt-3">
                    {editorMessages}
                    {saveRow}
                    {actionRow}
                  </div>
                </>
              ) : (
                <>
                  {statusNotices}
                  {editorMessages}
                  {editorFields}
                  {saveRow}
                  {actionRow}
                  <div className="mt-3 flex flex-col items-start gap-2 border-t border-line pt-3">
                    <button
                      type="button"
                      aria-disabled={starting}
                      className={`h-9 rounded-md px-4 text-[13px] font-bold ${
                        starting ? "bg-raised text-muted" : "bg-accent text-surface"
                      }`}
                      onClick={() => {
                        if (!starting) void openEditConversation();
                      }}
                    >
                      AI と編集する
                    </button>
                    {startError ? (
                      <p role="alert" className="text-[13px] text-wait">
                        {startError}
                      </p>
                    ) : null}
                  </div>
                </>
              )}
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
  chatId: initialChatId = null,
  conversationServices,
  stockSession,
  startConversation,
  subscribeChanges,
  scheduleTaskForConversation,
  now: nowOf,
}: {
  controller: BufferController;
  api: ScheduleApi;
  initialProjectId?: string;
  chatId?: string | null;
  conversationServices?: ScheduleConversationServices;
  stockSession?: (id: string) => StockSession;
  startConversation?: (projectId: string) => Promise<string>;
  subscribeChanges?: (topic: string, listener: (message?: ServerMessage) => void) => () => void;
  scheduleTaskForConversation?: (conversationId: string) => Promise<ScheduleTaskView | null>;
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
  const [chat, setChat] = useState<string | null>(initialChatId);
  const [syncedChat, setSyncedChat] = useState<string | null>(initialChatId);
  if (initialChatId !== syncedChat) {
    setSyncedChat(initialChatId);
    setChat(initialChatId);
  }
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const { wide, attach: attachRoot } = useWideLayout();
  const conversationRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const navigatedRef = useRef(false);
  const enterCreateRef = useRef<() => boolean>(() => false);
  const editorRef = useRef<EditorState | null>(null);
  const timeZoneRef = useRef("UTC");
  const savingRef = useRef(false);
  const now = nowOf();
  const timeZone = timeZoneData ?? "UTC";
  const projects: ScheduleProject[] = projectsData ?? [];
  const loadError = zoneError ?? projectsError;
  const { data: chatProjectId } = useSWR(
    chat && conversationServices ? ["schedule-new-chat-project", chat] : null,
    async () => {
      const session = await conversationServices!.load(chat!);
      return session.snapshot().data?.conversation.projectId ?? null;
    },
    { shouldRetryOnError: false, revalidateOnFocus: false, revalidateIfStale: false },
  );
  let effectiveEditor = editorState;
  if (
    !initialized &&
    timeZoneData !== undefined &&
    projectsData !== undefined &&
    (!chat || chatProjectId !== undefined)
  ) {
    const preferred =
      chatProjectId && projectsData.some((project) => project.id === chatProjectId)
        ? chatProjectId
        : projectsData.some((project) => project.id === initialProjectId)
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
  if (
    chat &&
    chatProjectId &&
    effectiveEditor &&
    effectiveEditor.values.projectId !== chatProjectId
  ) {
    const aligned: EditorState = {
      ...effectiveEditor,
      values: { ...effectiveEditor.values, projectId: chatProjectId },
      saved: { ...effectiveEditor.saved, projectId: chatProjectId },
    };
    effectiveEditor = aligned;
    setEditor(aligned);
  }
  editorRef.current = effectiveEditor;
  timeZoneRef.current = timeZone;
  const page = usePageKeys({
    controller,
    view: "schedule-new",
    title: "定期タスク",
    url: "/schedule/new",
    local: (_event, key) => (key === "<CR>" ? enterCreateRef.current() : false),
  });
  useEffect(() => {
    if (!chat || !subscribeChanges || !scheduleTaskForConversation) return;
    const off = subscribeChanges("app", (message) => {
      if (message && message.type !== "schedule_changed") return;
      if (navigatedRef.current) return;
      void scheduleTaskForConversation(chat)
        .then((task) => {
          if (!task || navigatedRef.current) return;
          navigatedRef.current = true;
          void controller.navigate(`/schedule/${encodeURIComponent(task.id)}`);
        })
        .catch(() => undefined);
    });
    return off;
  }, [chat, subscribeChanges, scheduleTaskForConversation, controller]);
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
  const startNewConversation = async (mode: "wide" | "narrow") => {
    if (starting) return;
    const current = editorRef.current;
    if (!current) return;
    if (mode === "narrow" && chat) {
      void controller.replace(`/conversations/${encodeURIComponent(chat)}?schedule_new=1`);
      return;
    }
    const projectId = current.values.projectId;
    if (!projectId) {
      setStartError("プロジェクトを選んでください。");
      return;
    }
    if (!startConversation) {
      setStartError("会話を始められませんでした。");
      return;
    }
    setStarting(true);
    setStartError(null);
    try {
      const id = await startConversation(projectId);
      if (mode === "wide") {
        setChat(id);
        controller.replaceViewUrl(`/schedule/new?chat=${encodeURIComponent(id)}`);
      } else {
        void controller.replace(`/conversations/${encodeURIComponent(id)}?schedule_new=1`);
      }
    } catch (error) {
      setStartError(errorMessage(error, "会話を始められませんでした。"));
    } finally {
      setStarting(false);
    }
  };
  const submit = async () => {
    if (!canCreate || savingRef.current) return;
    const send = buildCreateSend(editor.values, timeZone, now, chat);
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
  enterCreateRef.current = () => {
    void submit();
    return true;
  };
  const failureMessage =
    editor.status === "failed" && editor.message ? (
      <p role="alert" className={`${wide ? "mb-3" : "mb-2"} text-[13px] text-wait`}>
        {editor.message}
      </p>
    ) : null;
  const editorFields = (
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
      savedTask={null}
      locked={locked}
      now={nowOf}
      openUrl={(url) => controller.navigate(url)}
      projectLocked={chat !== null}
    />
  );
  const createRow = (
    <div className={`flex items-center gap-2 ${wide ? "" : "mt-3 border-t border-line pt-3"}`}>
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
  );
  const settings = (
    <div
      ref={settingsRef}
      data-schedule-settings=""
      className={`min-w-0 ${wide ? "grid grid-rows-[minmax(6rem,1fr)_auto]" : ""}`}
    >
      {wide ? (
        <>
          <div className="min-h-0 overflow-y-auto [contain:size]">{editorFields}</div>
          <div className="shrink-0 border-t border-line bg-surface pt-3">
            {failureMessage}
            {createRow}
          </div>
        </>
      ) : (
        <>
          {failureMessage}
          {editorFields}
          <div className="mt-3 flex flex-col items-start gap-2">
            <button
              type="button"
              aria-disabled={starting}
              className={`h-9 rounded-md px-4 text-[13px] font-bold ${
                starting ? "bg-raised text-muted" : "bg-accent text-surface"
              }`}
              onClick={() => {
                if (!starting) void startNewConversation("narrow");
              }}
            >
              AI と話して作る
            </button>
            {startError ? (
              <p role="alert" className="text-[13px] text-wait">
                {startError}
              </p>
            ) : null}
          </div>
          {createRow}
        </>
      )}
    </div>
  );
  return (
    <div
      {...page.rootProps}
      onKeyDownCapture={(event) => {
        if (wide)
          moveFocusBetweenColumns(event, {
            controller,
            conversation: conversationRef.current,
            settings: settingsRef.current,
          });
      }}
      className={`min-h-0 flex-1 bg-ground p-5 text-[13px] leading-6 ${
        wide ? "flex flex-col overflow-y-auto" : "overflow-auto"
      }`}
      data-schedule-new=""
    >
      <div
        ref={attachRoot}
        className={`mx-auto w-full ${wide ? "max-w-[72rem]" : "max-w-[52rem]"} rounded-xl border border-line bg-surface p-4 ${
          wide ? "flex flex-1 flex-col" : ""
        }`}
      >
        <button
          type="button"
          className="mb-2 self-start text-[12px] text-muted hover:underline"
          onClick={() => controller.navigate("/schedule")}
        >
          ‹ 一覧へ戻る
        </button>
        <h1 className="text-[18px] font-bold">新しい定期タスク</h1>
        <p className="mt-1 text-[12px] text-muted">
          時刻になると、決めた指示を選んだ会話に届けます。
        </p>
        <div
          className={
            wide
              ? "mt-3 grid flex-1 grid-cols-[minmax(0,1fr)_32rem] grid-rows-[minmax(min-content,1fr)] gap-4"
              : "mt-3"
          }
        >
          {wide ? (
            <div
              ref={conversationRef}
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line [contain:size]"
            >
              {conversationServices && startConversation ? (
                <EditConversation
                  controller={controller}
                  taskTitle=""
                  conversationId={chat}
                  services={conversationServices}
                  stockSession={stockSession}
                  onOpenConversation={(id) =>
                    void controller.navigate(`/conversations/${encodeURIComponent(id)}`)
                  }
                  onStartConversation={() => void startNewConversation("wide")}
                  startError={startError}
                  starting={starting}
                />
              ) : null}
            </div>
          ) : null}
          {settings}
        </div>
      </div>
    </div>
  );
}

export function scheduleNewChatId(query: string | undefined): string | null {
  const value = new URLSearchParams(query).get("chat");
  return value || null;
}

export function scheduleTabFromQuery(query: string | undefined): "rules" | "records" {
  return new URLSearchParams(query).get("tab") === "records" ? "records" : "rules";
}

export function scheduleNewInitialProject(query: string | undefined): string | undefined {
  const value = new URLSearchParams(query).get("project");
  return value || undefined;
}
