import { useCallback, useRef, useState } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 画面を開いているあいだ配信を購読し、離れたら外す
import { useEffect } from "react";
import useSWR from "swr";
import type { ScheduleTaskView } from "../../../shared/schedule/api";
import { storedTimingSchema, type StoredTiming } from "../../../shared/schedule/timing-schema";
import { nextOccurrence } from "../../../shared/schedule/occurrence";
import { formatLocalTimeSeconds } from "../../../shared/schedule/timing-format";
import type { ServerMessage } from "../../../shared/ws";
import { useTicks, type Schedule } from "../../components/working-line";
import { ScheduleApiError, type ScheduleApi, type ScheduleProject } from "../../lib/schedule/api";
import {
  buildCreateSend,
  buildUpdateSend,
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
} from "../../pages/schedule/editor-state";
import { ScheduleEditor, SelectBox, selectClassFor } from "../../pages/schedule/schedule-editor";
import { scheduleSecondLine } from "../../pages/schedule/schedule-page";
import { ScheduleRecords } from "../../pages/schedule/schedule-records";
import { TopBar } from "../parts";
import type { PhoneNavigation } from "../routes";

export type PhoneScheduleServices = {
  api: ScheduleApi;
  subscribe: (topic: string, listener: (message?: ServerMessage) => void) => () => void;
  timeZone: () => string;
  now: () => number;
  schedule: Schedule;
  notify: (text: string) => void;
  startConversation: (projectId: string) => Promise<string>;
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

function useScheduleList(services: PhoneScheduleServices) {
  const {
    data: tasks,
    error,
    mutate,
  } = useSWR(["phone-schedule-list"], () => services.api.list(), { shouldRetryOnError: false });
  useEffect(() => {
    const off = services.subscribe("app", (message) => {
      if (!message || message.type === "schedule_changed") void mutate();
    });
    return () => off();
  }, [mutate, services]);
  const load = useCallback(() => mutate(), [mutate]);
  return {
    tasks: tasks ?? null,
    error: error ? errorMessage(error, "定期タスクを読み込めませんでした。") : null,
    load,
  };
}

export function ScheduleListScreen({
  services,
  navigation,
}: {
  services: PhoneScheduleServices;
  navigation: Pick<PhoneNavigation, "open">;
}) {
  const { tasks, error, load } = useScheduleList(services);
  const [filter, setFilter] = useState<"all" | "active" | "paused" | "ended">("active");
  const [query, setQuery] = useState("");
  useTicks(services.schedule, 30_000, true);
  const now = services.now();
  const timeZone = services.timeZone();
  const all = tasks ?? [];
  const filtered = all.filter((task) => {
    if (filter !== "all" && task.status !== filter) return false;
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return task.title.toLowerCase().includes(needle) || task.prompt.toLowerCase().includes(needle);
  });
  return (
    <>
      <TopBar
        title="定期タスク"
        actions={
          <button
            type="button"
            className="h-11 px-3 text-[13px] font-bold text-accent"
            onClick={() => navigation.open("/schedule/new")}
          >
            新規
          </button>
        }
      />
      <div className="flex gap-2 border-b border-line bg-surface px-3 py-2">
        <SelectBox className="w-[7.5rem] shrink-0">
          <select
            className={selectClassFor(true)}
            aria-label="状態"
            value={filter}
            onChange={(event) => setFilter(event.target.value as typeof filter)}
          >
            <option value="all">すべて</option>
            <option value="active">有効</option>
            <option value="paused">一時停止</option>
            <option value="ended">終了</option>
          </select>
        </SelectBox>
        <input
          aria-label="定期タスクを検索"
          data-1p-ignore=""
          placeholder="題名と指示で検索"
          value={query}
          className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-ground px-3 text-[16px]"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto" data-phone-schedule-list="">
        {error ? (
          <div role="alert" className="px-4 py-4 text-[15px] text-wait">
            <p>{error}</p>
            <button
              type="button"
              className="mt-2 min-h-11 rounded-lg border border-line bg-surface px-4"
              onClick={() => void load()}
            >
              再読み込み
            </button>
          </div>
        ) : tasks === null ? (
          <p role="status" className="px-4 py-6 text-[14px] text-muted">
            読み込み中
          </p>
        ) : filtered.length === 0 ? (
          <p className="px-4 py-6 text-[14px] text-muted">
            {all.length === 0 || (filter === "all" && !query.trim())
              ? "定期タスクはありません"
              : "条件に合う定期タスクはありません"}
          </p>
        ) : (
          filtered.map((task) => {
            const second = scheduleSecondLine(task, now, timeZone);
            return (
              <button
                key={task.id}
                type="button"
                onClick={() => navigation.open(`/schedule/${encodeURIComponent(task.id)}`)}
                className="block min-h-[56px] w-full border-b border-line px-4 py-2 text-left active:bg-raised"
              >
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium">
                    {task.title}
                  </span>
                  {task.target.projectName ? (
                    <span className="max-w-[40%] shrink-0 truncate text-[12px] text-muted">
                      {task.target.projectName}
                    </span>
                  ) : null}
                </span>
                <span className="block truncate text-[12px] text-muted">
                  {second.text}
                  {second.error ? (
                    <span className="text-wait"> · 配達できません: {second.error}</span>
                  ) : null}
                </span>
              </button>
            );
          })
        )}
      </div>
    </>
  );
}

function PhoneStatusBanner({ task }: { task: ScheduleTaskView }) {
  if (task.status === "paused")
    return (
      <p className="mb-3 rounded-lg border border-line bg-raised px-3 py-2 text-[13px]">
        一時停止中です。
      </p>
    );
  if (task.status === "ended")
    return (
      <p className="mb-3 rounded-lg border border-line bg-raised px-3 py-2 text-[13px]">
        終了しました。時刻を変えると有効に戻ります。
      </p>
    );
  return null;
}

export function ScheduleDetailScreen({
  id,
  tab,
  services,
  navigation,
}: {
  id: string;
  tab: "rules" | "records";
  services: PhoneScheduleServices;
  navigation: Pick<PhoneNavigation, "open" | "back" | "replace" | "returnToTab">;
}) {
  const {
    data: taskData,
    error: taskError,
    mutate: mutateTask,
  } = useSWR(["phone-schedule-task", id], () => services.api.get(id), {
    shouldRetryOnError: false,
  });
  const {
    data: projectsData,
    error: projectsError,
    mutate: mutateProjects,
  } = useSWR(["phone-schedule-projects"], () => services.api.projects(), {
    shouldRetryOnError: false,
  });
  const [editorState, setEditor] = useState<EditorState | null>(null);
  const [syncedTask, setSyncedTask] = useState<ScheduleTaskView | null>(null);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const activeRef = useRef(true);
  const refreshGeneration = useRef(0);
  const editorRef = useRef<EditorState | null>(null);
  const taskRef = useRef<ScheduleTaskView | null>(null);
  const savingRef = useRef(false);
  const reloadingRef = useRef(false);
  const timeZone = services.timeZone();
  useTicks(services.schedule, 30_000, true);
  const now = services.now();

  let effectiveEditor = editorState;
  if (taskData && syncedTask !== taskData) {
    const next =
      syncedTask === null || syncedTask.id !== taskData.id
        ? editorOpen(taskData, defaultNewValues({ projectId: "", now, timeZone }), timeZone)
        : editorState && sameTaskExceptEditConversation(syncedTask, taskData)
          ? { ...editorState, savedTask: taskData }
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

  const projectList = projectsData ?? [];
  const targetProjectId = taskData?.target.projectId;
  const targetProjectName = taskData?.target.projectName;
  const projects: ScheduleProject[] =
    targetProjectId &&
    targetProjectName &&
    !projectList.some((project) => project.id === targetProjectId)
      ? [...projectList, { id: targetProjectId, name: targetProjectName }]
      : projectList;

  const applyEffect = useCallback(
    (effect: EditorEffect) => {
      if (effect.type === "navigate") {
        navigation.replace(effect.url);
        if (effect.notify) services.notify(effect.notify);
      } else if (effect.type === "notify") {
        services.notify(effect.message);
      }
    },
    [navigation, services],
  );

  const applyDeleted = useCallback(() => {
    const state = editorRef.current;
    const effect = state
      ? editorTransition(state, { type: "deleted" }, services.timeZone()).effect
      : { type: "navigate", url: "/schedule", notify: deletedMessage };
    if (effect.type !== "navigate") return;
    navigation.returnToTab("schedule");
    if (effect.notify) services.notify(effect.notify);
  }, [navigation, services]);

  const refreshTask = useCallback(async () => {
    const current = ++refreshGeneration.current;
    try {
      const next = await services.api.get(id);
      if (!activeRef.current || current !== refreshGeneration.current) return;
      await mutateTask(next, { revalidate: false });
    } catch (error) {
      if (!activeRef.current || current !== refreshGeneration.current) return;
      if (isNotFound(error)) applyDeleted();
      else services.notify(errorMessage(error, "定期タスクを読み込めませんでした。"));
    }
  }, [applyDeleted, id, mutateTask, services]);

  useEffect(() => {
    activeRef.current = true;
    const off = services.subscribe("app", (message) => {
      if (!message || message.type === "schedule_changed") void refreshTask();
    });
    return () => {
      activeRef.current = false;
      refreshGeneration.current++;
      off();
    };
  }, [refreshTask, services]);

  const runSend = async (send: EditorSend) => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      const saved =
        send.kind === "create"
          ? await services.api.create(send.body)
          : await services.api.patch(id, send.body);
      const current = editorRef.current;
      if (current) {
        const transition = editorTransition(
          current,
          { type: "responseOk", task: saved, isNew: false },
          services.timeZone(),
        );
        setEditor(transition.state);
        applyEffect(transition.effect);
      }
      await mutateTask(saved, { revalidate: false });
    } catch (error) {
      const current = editorRef.current;
      if (!current) return;
      setEditor(
        editorTransition(
          current,
          isConflict(error)
            ? { type: "responseConflict", message: conflictMessage }
            : { type: "responseFailure", message: saveErrorMessage(error) },
          services.timeZone(),
        ).state,
      );
    } finally {
      savingRef.current = false;
    }
  };

  const submit = () => {
    const state = editorRef.current;
    const currentTask = taskRef.current;
    if (!state || !currentTask || (state.status !== "editing" && state.status !== "failed")) return;
    const validation = validateEditorValues(state.values, services.timeZone(), now);
    const transition = editorTransition(
      state,
      {
        type: "submit",
        validation: validation.ok ? null : validation.message,
        build: (values) =>
          buildUpdateSend(values, state.saved, currentTask, services.timeZone(), now),
      },
      services.timeZone(),
    );
    setEditor(transition.state);
    if (transition.effect.type === "send") void runSend(transition.effect.send);
  };

  const changeValues = (values: EditorValues) => {
    const state = editorRef.current;
    if (!state) return;
    const validation = validateEditorValues(values, services.timeZone(), now);
    setEditor(editorValuesChanged(state, values, validation.ok ? null : validation.message));
  };

  const reloadLatest = async () => {
    if (reloadingRef.current) return;
    reloadingRef.current = true;
    try {
      const latest = await services.api.get(id);
      setEditor(editorReopenFromTask(latest, services.timeZone()));
      await mutateTask(latest, { revalidate: false });
    } catch (error) {
      if (isNotFound(error)) applyDeleted();
      else services.notify(errorMessage(error, "定期タスクを読み込めませんでした。"));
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
        await services.api.run(id, currentTask.revision);
        const latest = await services.api.get(id);
        await mutateTask(latest, { revalidate: false });
      } else {
        const updated = await services.api.patch(id, {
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
      services.notify(errorMessage(error, "操作に失敗しました。"));
      if (isConflict(error) || action === "run") void refreshTask();
    } finally {
      setBusy(false);
    }
  };

  const openEditConversation = async () => {
    const current = taskRef.current;
    if (!current) return;
    if (current.editConversationId !== null) {
      navigation.open(`/conversations/${encodeURIComponent(current.editConversationId)}`);
      return;
    }
    if (starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const { conversationId } = await services.api.editConversation(id);
      await mutateTask({ ...current, editConversationId: conversationId }, { revalidate: false });
      navigation.open(`/conversations/${encodeURIComponent(conversationId)}`);
    } catch (error) {
      setStartError(errorMessage(error, "会話を始められませんでした。"));
    } finally {
      setStarting(false);
    }
  };

  const deleteTask = async () => {
    const currentTask = taskRef.current;
    if (!currentTask || busy) return;
    setBusy(true);
    try {
      await services.api.remove(id, currentTask.revision);
      navigation.returnToTab("schedule");
      services.notify("定期タスクを削除しました");
    } catch (error) {
      if (isNotFound(error)) {
        applyDeleted();
        return;
      }
      services.notify(errorMessage(error, "削除できませんでした。"));
      if (isConflict(error)) void refreshTask();
    } finally {
      setBusy(false);
    }
  };

  if (taskData === undefined && isNotFound(taskError))
    return (
      <>
        <TopBar title="定期タスク" onBack={navigation.back} />
        <div className="px-4 py-6 text-[15px]">
          <p>定期タスクが見つかりません。</p>
          <button
            type="button"
            className="mt-3 h-11 rounded-lg border border-line px-4"
            onClick={() => navigation.returnToTab("schedule")}
          >
            一覧へ戻る
          </button>
        </div>
      </>
    );
  if (taskData === undefined && taskError)
    return (
      <>
        <TopBar title="定期タスク" onBack={navigation.back} />
        <div className="px-4 py-6 text-[15px]">
          <p role="alert" className="text-wait">
            {errorMessage(taskError, "定期タスクを読み込めませんでした。")}
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              className="h-11 rounded-lg border border-line px-4"
              onClick={() => navigation.returnToTab("schedule")}
            >
              一覧へ戻る
            </button>
            <button
              type="button"
              className="h-11 rounded-lg border border-line px-4"
              onClick={() => void mutateTask()}
            >
              再読み込み
            </button>
          </div>
        </div>
      </>
    );
  if (projectsError)
    return (
      <>
        <TopBar title="定期タスク" onBack={navigation.back} />
        <div className="flex flex-col items-start gap-3 px-4 py-6">
          <p role="alert" className="text-[15px] text-wait">
            {errorMessage(projectsError, "定期タスクを読み込めませんでした。")}
          </p>
          <button
            type="button"
            className="h-11 rounded-lg border border-line bg-surface px-4 text-[15px] text-accent"
            onClick={() => void mutateProjects()}
          >
            再読み込み
          </button>
        </div>
      </>
    );
  if (taskData === undefined || !effectiveEditor)
    return (
      <>
        <TopBar title="定期タスク" onBack={navigation.back} />
        <p role="status" className="px-4 py-6 text-[14px] text-muted">
          読み込み中
        </p>
      </>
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
  const runReason =
    task.runNowAvailableAt !== null && now < task.runNowAvailableAt
      ? `前の配達から 60 秒たっていません。${formatLocalTimeSeconds(task.runNowAvailableAt, timeZone)} 以降に実行できます。`
      : task.target.projectRemoved
        ? "配達先のプロジェクトの登録が解除されています。"
        : task.target.conversationId !== null && !task.target.conversationExists
          ? "配達先の会話が見つかりません。"
          : task.target.conversationId !== null && task.target.conversationEnded
            ? "配達先の会話が終了しています。"
            : null;
  const timing = storedTimingSchema.parse(task.timing) as StoredTiming;
  const resumeReason =
    task.status === "paused" &&
    task.lastError === null &&
    nextOccurrence(timing, now, timeZone) === null
      ? "次に実行する時刻がありません。時刻を変えてから再開してください。"
      : null;
  const pauseDisabled = dirty || busy || (task.status === "paused" && resumeReason !== null);
  const runDisabled = dirty || busy || runReason !== null;
  const deleteDisabled = dirty || busy;
  const actionMessage =
    editorActionMessages[editor.status] ?? (busy ? null : (runReason ?? resumeReason));
  const base = `/schedule/${encodeURIComponent(id)}`;
  return (
    <>
      <TopBar title="定期タスク" sub={task.title} onBack={navigation.back} />
      <div
        className="flex border-b border-line bg-surface"
        role="tablist"
        aria-label="定期タスクの表示"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "rules"}
          onClick={() => navigation.open(base)}
          className={`min-h-[44px] flex-1 border-b-2 text-[15px] ${
            tab === "rules"
              ? "border-accent font-bold text-accent"
              : "border-transparent text-muted"
          }`}
        >
          ルール
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "records"}
          onClick={() => navigation.open(`${base}?tab=records`)}
          className={`min-h-[44px] flex-1 border-b-2 text-[15px] ${
            tab === "records"
              ? "border-accent font-bold text-accent"
              : "border-transparent text-muted"
          }`}
        >
          記録
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-[15px] leading-6">
        {tab === "records" ? (
          <ScheduleRecords
            taskId={id}
            api={services.api}
            timeZone={timeZone}
            subscribeChanges={services.subscribe}
            openUrl={(url) => navigation.open(url)}
            phone
          />
        ) : (
          <>
            <PhoneStatusBanner task={task} />
            {task.lastError ? (
              <p
                role="alert"
                className="mb-3 rounded-lg border border-wait bg-ground px-3 py-2 text-[13px] text-wait"
              >
                配達できません: {task.lastError}
              </p>
            ) : null}
            {editor.status === "conflict" ? (
              <div
                role="alert"
                className="mb-3 rounded-lg border border-wait bg-ground px-3 py-2 text-[13px]"
              >
                <p className="text-wait">{editor.message ?? conflictMessage}</p>
                <button
                  type="button"
                  className="mt-2 min-h-11 rounded-lg border border-line bg-surface px-4 text-[15px]"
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
              api={services.api}
              values={editor.values}
              onChange={changeValues}
              validation={editor.validation}
              timeZone={timeZone}
              projects={projects}
              savedTask={editor.savedTask}
              locked={locked}
              now={() => services.now()}
              openUrl={(url) => navigation.open(url)}
              phone
              projectsError={
                projectsError
                  ? errorMessage(projectsError, "定期タスクを読み込めませんでした。")
                  : null
              }
              onRetryProjects={() => void mutateProjects()}
            />
            {dirty ? (
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  aria-disabled={!canSave || locked}
                  className={`h-11 flex-1 rounded-lg text-[15px] font-bold ${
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
                  className={`h-11 flex-1 rounded-lg border border-line text-[15px] ${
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
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
              {task.status !== "ended" ? (
                <button
                  type="button"
                  aria-disabled={pauseDisabled}
                  className={`h-11 rounded-lg border px-4 text-[15px] ${
                    pauseDisabled
                      ? "border-line bg-raised text-muted cursor-not-allowed"
                      : "border-line bg-surface"
                  }`}
                  onClick={() => {
                    if (pauseDisabled) return;
                    void runAction(task.status === "paused" ? "resume" : "pause");
                  }}
                >
                  {task.status === "paused" ? "再開" : "一時停止"}
                </button>
              ) : null}
              <button
                type="button"
                aria-disabled={runDisabled}
                className={`h-11 rounded-lg border px-4 text-[15px] ${
                  runDisabled
                    ? "border-line bg-raised text-muted cursor-not-allowed"
                    : "border-line bg-surface"
                }`}
                onClick={() => {
                  if (runDisabled) return;
                  void runAction("run");
                }}
              >
                今すぐ実行
              </button>
              <button
                type="button"
                aria-disabled={deleteDisabled}
                className={`ml-auto h-11 rounded-lg border px-4 text-[15px] ${
                  deleteDisabled
                    ? "border-line bg-raised text-muted cursor-not-allowed"
                    : "border-wait bg-surface text-wait"
                }`}
                onClick={() => {
                  if (deleteDisabled) return;
                  void deleteTask();
                }}
              >
                削除する
              </button>
            </div>
            {actionMessage ? <p className="mt-2 text-[12px] text-muted">{actionMessage}</p> : null}
            <div className="mt-4 flex flex-col items-start gap-2 border-t border-line pt-3">
              <button
                type="button"
                aria-disabled={starting}
                className={`h-11 min-h-[44px] rounded-lg px-4 text-[15px] font-bold ${
                  starting ? "bg-raised text-muted" : "bg-accent text-surface"
                }`}
                onClick={() => {
                  if (!starting) void openEditConversation();
                }}
              >
                AI と編集する
              </button>
              <p className="text-[12px] text-muted">
                話して頼むと、AI がタスクを変えて保存します。少しの直しは上の欄で直接できます。
              </p>
              {startError ? (
                <p role="alert" className="text-[13px] text-wait">
                  {startError}
                </p>
              ) : null}
            </div>
          </>
        )}
      </div>
    </>
  );
}

export function ScheduleNewScreen({
  services,
  navigation,
}: {
  services: PhoneScheduleServices;
  navigation: Pick<PhoneNavigation, "open" | "back" | "replace">;
}) {
  const {
    data: projectsData,
    error: projectsError,
    mutate: mutateProjects,
  } = useSWR(["phone-schedule-projects"], () => services.api.projects(), {
    shouldRetryOnError: false,
  });
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const editorRef = useRef<EditorState | null>(null);
  const savingRef = useRef(false);
  const timeZone = services.timeZone();
  const now = services.now();
  let effectiveEditor = editorState;
  if (!initialized && projectsData !== undefined) {
    const next = editorOpen(
      null,
      defaultNewValues({ projectId: projectsData[0]?.id ?? "", now, timeZone }),
      timeZone,
    );
    effectiveEditor = next;
    setInitialized(true);
    setEditorState(next);
  }
  editorRef.current = effectiveEditor;
  const projects: ScheduleProject[] = projectsData ?? [];
  if (projectsError)
    return (
      <>
        <TopBar title="新しい定期タスク" onBack={navigation.back} />
        <div className="flex flex-col items-start gap-3 px-4 py-6">
          <p role="alert" className="text-[15px] text-wait">
            {errorMessage(projectsError, "定期タスクを読み込めませんでした。")}
          </p>
          <button
            type="button"
            className="h-11 rounded-lg border border-line bg-surface px-4 text-[15px] text-accent"
            onClick={() => void mutateProjects()}
          >
            再読み込み
          </button>
        </div>
      </>
    );
  if (!effectiveEditor)
    return (
      <>
        <TopBar title="新しい定期タスク" onBack={navigation.back} />
        <p role="status" className="px-4 py-6 text-[14px] text-muted">
          読み込み中
        </p>
      </>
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
      { type: "submit", validation: null, build: () => send },
      timeZone,
    );
    setEditorState(transition.state);
    if (transition.effect.type !== "send") {
      savingRef.current = false;
      setBusy(false);
      return;
    }
    try {
      const created = await services.api.create(send.body);
      const done = editorTransition(
        transition.state,
        { type: "responseOk", task: created, isNew: true },
        timeZone,
      );
      setEditorState(done.state);
      if (done.effect.type === "navigate") navigation.open(done.effect.url);
    } catch (caught) {
      setEditorState(
        editorTransition(
          transition.state,
          isConflict(caught)
            ? { type: "responseConflict", message: conflictMessage }
            : { type: "responseFailure", message: saveErrorMessage(caught) },
          timeZone,
        ).state,
      );
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };
  const startNewConversation = async () => {
    if (starting) return;
    const current = editorRef.current;
    if (!current) return;
    const projectId = current.values.projectId;
    if (!projectId) {
      setStartError("プロジェクトを選んでください。");
      return;
    }
    setStarting(true);
    setStartError(null);
    try {
      const id = await services.startConversation(projectId);
      navigation.replace(`/conversations/${encodeURIComponent(id)}?schedule_new=1`);
    } catch (error) {
      setStartError(errorMessage(error, "会話を始められませんでした。"));
    } finally {
      setStarting(false);
    }
  };
  return (
    <>
      <TopBar
        title="新しい定期タスク"
        sub="時刻になったら指示を届けます"
        onBack={navigation.back}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-[15px] leading-6">
        {editor.status === "failed" && editor.message ? (
          <p role="alert" className="mb-2 text-[13px] text-wait">
            {editor.message}
          </p>
        ) : null}
        <ScheduleEditor
          api={services.api}
          values={editor.values}
          onChange={(values) => {
            const current = editorRef.current;
            if (!current) return;
            const checked = validateEditorValues(values, services.timeZone(), services.now());
            setEditorState(
              editorValuesChanged(current, values, checked.ok ? null : checked.message),
            );
          }}
          validation={editor.validation}
          timeZone={timeZone}
          projects={projects}
          savedTask={null}
          locked={locked}
          now={() => services.now()}
          openUrl={(url) => navigation.open(url)}
          phone
        />
        <div className="mt-3 flex flex-col items-start gap-2">
          <button
            type="button"
            aria-disabled={starting}
            className={`h-11 min-h-[44px] rounded-lg px-4 text-[15px] font-bold ${
              starting ? "bg-raised text-muted" : "bg-accent text-surface"
            }`}
            onClick={() => {
              if (!starting) void startNewConversation();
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
      </div>
      <div className="flex shrink-0 gap-2 border-t border-line bg-surface p-3">
        <button
          type="button"
          aria-disabled={!canCreate || busy}
          className={`h-12 flex-1 rounded-lg font-bold ${
            canCreate && !busy ? "bg-accent text-surface" : "bg-raised text-muted"
          }`}
          onClick={() => void submit()}
        >
          作成する
        </button>
        <button
          type="button"
          className="h-12 flex-1 rounded-lg border border-line bg-surface"
          onClick={() => navigation.back()}
        >
          やめる
        </button>
      </div>
    </>
  );
}
