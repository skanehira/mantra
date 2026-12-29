import {
  agentNames,
  cloudDefaultModels,
  defaultModelLabel,
  isCloudApiProvider,
  providerName,
  type Agent,
  type ApiProvider,
} from "../../../shared/agent";
import type {
  CreateScheduleTaskBody,
  PatchScheduleTaskBody,
  ScheduleTaskView,
} from "../../../shared/schedule/api";
import {
  validatePrompt,
  validateTitle,
  type ScheduleTargetInput,
} from "../../../shared/schedule/task";
import {
  formatLocalDateTime,
  formatOffsetIso,
  localToEpoch,
  parseOnceAt,
  publicTiming,
  validateTiming,
  type Timing,
} from "../../../shared/schedule/timing";

export type EditorStatus = "display" | "editing" | "saving" | "failed" | "conflict";
export type TimingKind =
  | "once"
  | "every_minutes"
  | "every_hours"
  | "daily"
  | "weekly"
  | "monthly"
  | "cron";

export type AgentResolvedProject = {
  resolvedAgent?: Agent;
  resolvedApiProvider?: ApiProvider | null;
  resolvedModel?: string | null;
};

export type TaskAgentGroupValues = {
  agent: Agent | null;
  apiProvider: ApiProvider | null;
  model: string | null;
};

export type EditorValues = {
  title: string;
  prompt: string;
  targetKind: "conversation" | "new_once" | "new";
  projectId: string;
  conversationId: string;
  agent: "" | Agent;
  apiProvider: "" | ApiProvider;
  model: string;
  timingKind: TimingKind;
  onceDate: string;
  onceTime: string;
  intervalAmount: string;
  time: string;
  weekdays: number[];
  monthlyDay: string;
  cron: string;
};

export type EditorState = {
  status: EditorStatus;
  values: EditorValues;
  saved: EditorValues;
  savedTask: ScheduleTaskView | null;
  message: string | null;
  validation: string | null;
};

export type EditorEvent =
  | { type: "open"; task: ScheduleTaskView | null; defaults: EditorValues }
  | { type: "reopen" }
  | { type: "close" }
  | { type: "navigateAway" }
  | { type: "historyBack" }
  | {
      type: "submit";
      validation: string | null;
      build: (values: EditorValues) => EditorSend | null;
    }
  | { type: "responseOk"; task: ScheduleTaskView; isNew: boolean }
  | { type: "responseConflict"; message: string }
  | { type: "responseFailure"; message: string }
  | { type: "externalUpdate"; task: ScheduleTaskView }
  | { type: "tick" }
  | { type: "resize" }
  | { type: "hidden" }
  | { type: "deleted" };

export type EditorSend =
  | { kind: "create"; body: CreateScheduleTaskBody }
  | { kind: "update"; body: PatchScheduleTaskBody };

export type EditorEffect =
  | { type: "none" }
  | { type: "send"; send: EditorSend }
  | { type: "close" }
  | { type: "navigate"; url: string; replace?: boolean; notify?: string }
  | { type: "notify"; message: string };

export const conflictMessage =
  "ほかでタスクが変わりました。最新を読み込んでから、もう一度編集してください。";
export const saveFailedMessage = "保存できませんでした。もう一度お試しください。";
export const deletedMessage = "定期タスクは削除されました";

export function defaultNewValues(options: {
  projectId: string;
  now: number;
  timeZone: string;
}): EditorValues {
  const at = options.now + 60 * 60 * 1000;
  const local = formatLocalDateTime(at, options.timeZone);
  const [date = "", time = "00:00"] = local.split(" ");
  return {
    title: "",
    prompt: "",
    targetKind: "new_once",
    projectId: options.projectId,
    conversationId: "",
    agent: "",
    apiProvider: "",
    model: "",
    timingKind: "once",
    onceDate: date,
    onceTime: time,
    intervalAmount: "15",
    time: "09:00",
    weekdays: [1, 2, 3, 4, 5],
    monthlyDay: "1",
    cron: "0 9 * * *",
  };
}

export function valuesFromTask(task: ScheduleTaskView, timeZone: string): EditorValues {
  const base = defaultNewValues({ projectId: task.target.projectId ?? "", now: 0, timeZone });
  const agent: EditorValues["agent"] =
    task.target.kind === "conversation" ? "" : (task.agent ?? "");
  let apiProvider: EditorValues["apiProvider"] = "";
  let model = "";
  if (agent === "claude") {
    const provider: ApiProvider = task.apiProvider ?? "default";
    apiProvider = provider;
    model = task.model ?? (isCloudApiProvider(provider) ? cloudDefaultModels[provider] : "");
  } else if (agent === "codex") {
    model = task.model ?? "";
  }
  const values: EditorValues = {
    ...base,
    title: task.title,
    prompt: task.prompt,
    targetKind: task.target.kind,
    projectId: task.target.projectId ?? "",
    conversationId: task.target.kind === "conversation" ? (task.target.conversationId ?? "") : "",
    agent,
    apiProvider,
    model,
  };
  const timing = task.timing;
  switch (timing.kind) {
    case "once": {
      const epoch = parseOnceAt(timing.at);
      if (epoch !== null) {
        const local = formatLocalDateTime(epoch, timeZone);
        const [date = "", time = "00:00"] = local.split(" ");
        values.timingKind = "once";
        values.onceDate = date;
        values.onceTime = time;
      }
      break;
    }
    case "every":
      values.timingKind = timing.unit === "minutes" ? "every_minutes" : "every_hours";
      values.intervalAmount = String(timing.amount);
      break;
    case "daily":
      values.timingKind = "daily";
      values.time = timing.time;
      break;
    case "weekly":
      values.timingKind = "weekly";
      values.weekdays = [...timing.weekdays].sort((a, b) => a - b);
      values.time = timing.time;
      break;
    case "monthly":
      values.timingKind = "monthly";
      values.monthlyDay = String(timing.day);
      values.time = timing.time;
      break;
    case "cron":
      values.timingKind = "cron";
      values.cron = timing.expression;
      break;
  }
  return values;
}

function normalizedValues(values: EditorValues): EditorValues {
  return { ...values, title: values.title.trim(), prompt: values.prompt.trim() };
}

export function sameEditorValues(left: EditorValues, right: EditorValues): boolean {
  return JSON.stringify(normalizedValues(left)) === JSON.stringify(normalizedValues(right));
}

export function timingFromValues(
  values: EditorValues,
  timeZone: string,
): { ok: true; timing: Timing } | { ok: false; message: string } {
  switch (values.timingKind) {
    case "once": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(values.onceDate))
        return { ok: false, message: "日付は YYYY-MM-DD の形で指定してください。" };
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(values.onceTime))
        return { ok: false, message: "時刻は HH:mm (00:00〜23:59) で指定してください。" };
      const [year, month, day] = values.onceDate.split("-").map(Number) as [number, number, number];
      const [hour, minute] = values.onceTime.split(":").map(Number) as [number, number];
      const epoch = localToEpoch(year, month, day, hour, minute, timeZone);
      if (epoch === null)
        return { ok: false, message: "その日時は存在しません。日付きを確かめてください。" };
      return { ok: true, timing: { kind: "once", at: formatOffsetIso(epoch, timeZone) } };
    }
    case "every_minutes":
    case "every_hours": {
      if (!/^\d+$/.test(values.intervalAmount))
        return { ok: false, message: "間隔の数は整数で指定してください。" };
      return {
        ok: true,
        timing: {
          kind: "every",
          amount: Number(values.intervalAmount),
          unit: values.timingKind === "every_minutes" ? "minutes" : "hours",
        },
      };
    }
    case "daily":
      return { ok: true, timing: { kind: "daily", time: values.time } };
    case "weekly":
      return {
        ok: true,
        timing: {
          kind: "weekly",
          weekdays: [...values.weekdays].sort((a, b) => a - b),
          time: values.time,
        },
      };
    case "monthly": {
      if (!/^\d+$/.test(values.monthlyDay))
        return { ok: false, message: "毎月の日は 1〜31 の整数で指定してください。" };
      return {
        ok: true,
        timing: { kind: "monthly", day: Number(values.monthlyDay), time: values.time },
      };
    }
    case "cron":
      return { ok: true, timing: { kind: "cron", expression: values.cron } };
  }
}

export function targetFromValues(values: EditorValues): ScheduleTargetInput | null {
  if (values.targetKind === "conversation")
    return values.conversationId
      ? { kind: "conversation", conversationId: values.conversationId }
      : null;
  return values.projectId ? { kind: values.targetKind, projectId: values.projectId } : null;
}

function defaultModelValue(provider: ApiProvider): string {
  return isCloudApiProvider(provider) ? cloudDefaultModels[provider] : "";
}

export function changeAgent(
  values: EditorValues,
  agent: EditorValues["agent"],
  project?: AgentResolvedProject,
): EditorValues {
  if (agent === values.agent) return values;
  if (agent === "") return { ...values, agent: "", apiProvider: "", model: "" };
  if (agent === "codex") return { ...values, agent: "codex", apiProvider: "", model: "" };
  const provider: ApiProvider =
    project?.resolvedAgent === "claude" ? (project.resolvedApiProvider ?? "default") : "default";
  return { ...values, agent: "claude", apiProvider: provider, model: defaultModelValue(provider) };
}

export function changeApiProvider(values: EditorValues, provider: ApiProvider): EditorValues {
  if (provider === values.apiProvider) return values;
  return { ...values, apiProvider: provider, model: defaultModelValue(provider) };
}

export function changeModel(values: EditorValues, model: string): EditorValues {
  return { ...values, model };
}

export function resolvedProjectLabel(project: AgentResolvedProject | undefined): string | null {
  if (!project?.resolvedAgent) return null;
  const agent = project.resolvedAgent;
  const provider = agent === "codex" ? null : (project.resolvedApiProvider ?? "default");
  const model = project.resolvedModel ?? defaultModelLabel(agent, provider);
  return `プロジェクトの設定: ${agentNames[agent]} / ${providerName(agent, provider)} / ${model}`;
}

export function sendAgentGroup(values: EditorValues): TaskAgentGroupValues {
  if (values.agent === "") return { agent: null, apiProvider: null, model: null };
  if (values.agent === "codex")
    return { agent: "codex", apiProvider: null, model: values.model === "" ? null : values.model };
  return {
    agent: "claude",
    apiProvider: values.apiProvider === "" ? "default" : values.apiProvider,
    model: values.model === "" ? null : values.model,
  };
}

export function taskAgentGroup(task: ScheduleTaskView): TaskAgentGroupValues {
  if (task.target.kind === "conversation" || task.agent === null)
    return { agent: null, apiProvider: null, model: null };
  if (task.agent === "codex") return { agent: "codex", apiProvider: null, model: task.model };
  const apiProvider = task.apiProvider ?? "default";
  return {
    agent: "claude",
    apiProvider,
    model: task.model ?? (isCloudApiProvider(apiProvider) ? cloudDefaultModels[apiProvider] : null),
  };
}

export function showsNewConversationHint(
  savedTask: ScheduleTaskView | null,
  values: EditorValues,
): boolean {
  if (!savedTask) return false;
  if (savedTask.target.kind !== "new_once" || savedTask.target.conversationId === null)
    return false;
  if (values.targetKind !== "new_once") return false;
  const saved = taskAgentGroup(savedTask);
  const current = sendAgentGroup(values);
  return (
    saved.agent !== current.agent ||
    saved.apiProvider !== current.apiProvider ||
    saved.model !== current.model
  );
}

export function validateEditorValues(
  values: EditorValues,
  timeZone: string,
  now: number,
): { ok: true; timing: Timing; target: ScheduleTargetInput } | { ok: false; message: string } {
  const title = validateTitle(values.title);
  if (!title.ok) return { ok: false, message: title.message };
  const prompt = validatePrompt(values.prompt);
  if (!prompt.ok) return { ok: false, message: prompt.message };
  const timing = timingFromValues(values, timeZone);
  if (!timing.ok) return timing;
  const validatedTiming = validateTiming(timing.timing, now, timeZone);
  if (!validatedTiming.ok) return validatedTiming;
  const target = targetFromValues(values);
  if (!target) {
    if (values.targetKind === "conversation")
      return { ok: false, message: "配達先の会話を選んでください。" };
    return { ok: false, message: "プロジェクトを選んでください。" };
  }
  if (values.targetKind !== "conversation") {
    if (values.agent === "") {
      if (values.apiProvider !== "" || values.model !== "")
        return { ok: false, message: "エージェントを選んでください。" };
    } else if (values.agent === "claude") {
      if (
        values.apiProvider !== "default" &&
        values.apiProvider !== "ollama-cloud" &&
        values.apiProvider !== "fireworks"
      )
        return { ok: false, message: "API プロバイダーを選んでください。" };
    } else if (values.apiProvider !== "") {
      return { ok: false, message: "API プロバイダーは Codex では選べません。" };
    }
  }
  return { ok: true, timing: publicTiming(validatedTiming.timing), target };
}

export function buildCreateSend(
  values: EditorValues,
  timeZone: string,
  now: number,
): { kind: "create"; body: CreateScheduleTaskBody } | null {
  const validated = validateEditorValues(values, timeZone, now);
  if (!validated.ok) return null;
  const body: CreateScheduleTaskBody = {
    title: values.title.trim(),
    prompt: values.prompt.trim(),
    timing: validated.timing,
    target: validated.target,
  };
  if (validated.target.kind !== "conversation" && values.agent !== "") {
    const group = sendAgentGroup(values);
    body.agent = group.agent;
    body.apiProvider = group.apiProvider;
    body.model = group.model;
  }
  return { kind: "create", body };
}

export function buildUpdateSend(
  values: EditorValues,
  saved: EditorValues,
  savedTask: ScheduleTaskView,
  timeZone: string,
  now: number,
): { kind: "update"; body: PatchScheduleTaskBody } | null {
  const validated = validateEditorValues(values, timeZone, now);
  if (!validated.ok) return null;
  const patch: PatchScheduleTaskBody = { expected_revision: savedTask.revision };
  let changed = false;
  if (values.title.trim() !== saved.title.trim()) {
    patch.title = values.title.trim();
    changed = true;
  }
  if (values.prompt.trim() !== saved.prompt.trim()) {
    patch.prompt = values.prompt.trim();
    changed = true;
  }
  const savedTiming = timingFromValues(saved, timeZone);
  if (
    !savedTiming.ok ||
    JSON.stringify(validated.timing) !== JSON.stringify(publicTiming(savedTiming.timing))
  ) {
    patch.timing = validated.timing;
    changed = true;
  }
  const savedTarget = targetFromValues(saved);
  if (!savedTarget || JSON.stringify(validated.target) !== JSON.stringify(savedTarget)) {
    patch.target = validated.target;
    changed = true;
  }
  const savedGroup = taskAgentGroup(savedTask);
  const currentGroup = sendAgentGroup(values);
  const groupNeedsSend =
    values.targetKind === "conversation"
      ? savedGroup.agent !== null
      : currentGroup.agent !== savedGroup.agent ||
        currentGroup.apiProvider !== savedGroup.apiProvider ||
        currentGroup.model !== savedGroup.model;
  if (groupNeedsSend) {
    patch.agent = currentGroup.agent;
    patch.apiProvider = currentGroup.apiProvider;
    patch.model = currentGroup.model;
    changed = true;
  }
  if (!changed) return null;
  return { kind: "update", body: patch };
}

export function editorTransition(
  state: EditorState,
  event: EditorEvent,
  timeZone = "UTC",
): { state: EditorState; effect: EditorEffect } {
  const noop = { state, effect: { type: "none" } as EditorEffect };
  switch (event.type) {
    case "open":
      if (state.status !== "display") return noop;
      {
        const saved = event.task ? valuesFromTask(event.task, timeZone) : event.defaults;
        const values = event.task ? saved : event.defaults;
        return {
          state: {
            status: "display",
            values,
            saved,
            savedTask: event.task,
            message: null,
            validation: null,
          },
          effect: { type: "none" },
        };
      }
    case "reopen":
    case "tick":
    case "resize":
    case "hidden":
    case "close":
      return noop;
    case "navigateAway":
    case "historyBack":
      return { state, effect: { type: "close" } };
    case "submit": {
      if (state.status !== "editing" && state.status !== "failed") return noop;
      if (event.validation !== null)
        return {
          state: { ...state, validation: event.validation },
          effect: { type: "none" },
        };
      if (sameEditorValues(state.values, state.saved))
        return {
          state: {
            ...state,
            status: "display",
            values: state.saved,
            message: null,
            validation: null,
          },
          effect: { type: "none" },
        };
      const send = event.build(state.values);
      if (!send)
        return {
          state: {
            ...state,
            status: "display",
            values: state.saved,
            message: null,
            validation: null,
          },
          effect: { type: "none" },
        };
      return {
        state: { ...state, status: "saving", message: null, validation: null },
        effect: { type: "send", send },
      };
    }
    case "responseOk":
      if (state.status !== "saving") return noop;
      {
        const saved = valuesFromTask(event.task, timeZone);
        const next: EditorState = {
          status: "display",
          values: saved,
          saved,
          savedTask: event.task,
          message: null,
          validation: null,
        };
        return {
          state: next,
          effect: event.isNew
            ? { type: "navigate", url: `/schedule/${encodeURIComponent(event.task.id)}` }
            : { type: "none" },
        };
      }
    case "responseConflict":
      if (state.status !== "saving") return noop;
      return {
        state: { ...state, status: "conflict", message: event.message, validation: null },
        effect: { type: "none" },
      };
    case "responseFailure":
      if (state.status !== "saving") return noop;
      return {
        state: { ...state, status: "failed", message: event.message, validation: null },
        effect: { type: "none" },
      };
    case "externalUpdate": {
      const saved = valuesFromTask(event.task, timeZone);
      if (state.status === "display")
        return {
          state: { ...state, saved, values: saved, savedTask: event.task, validation: null },
          effect: { type: "none" },
        };
      if (state.status === "editing" || state.status === "failed")
        return {
          state: {
            ...state,
            status: "conflict",
            saved,
            savedTask: event.task,
            message: conflictMessage,
            validation: null,
          },
          effect: { type: "none" },
        };
      return {
        state: { ...state, saved, savedTask: event.task },
        effect: { type: "none" },
      };
    }
    case "deleted":
      return {
        state,
        effect: { type: "navigate", url: "/schedule", notify: deletedMessage },
      };
  }
}

export function editorValuesChanged(
  state: EditorState,
  values: EditorValues,
  validation: string | null,
): EditorState {
  if (state.status === "saving" || state.status === "conflict") return state;
  if (sameEditorValues(values, state.saved))
    return { ...state, status: "display", values, message: null, validation: null };
  return {
    ...state,
    status: "editing",
    values,
    message: null,
    validation,
  };
}

export function editorReopenFromTask(task: ScheduleTaskView, timeZone: string): EditorState {
  const saved = valuesFromTask(task, timeZone);
  return {
    status: "display",
    values: saved,
    saved,
    savedTask: task,
    message: null,
    validation: null,
  };
}

export function editorOpen(
  task: ScheduleTaskView | null,
  defaults: EditorValues,
  timeZone: string,
): EditorState {
  const saved = task ? valuesFromTask(task, timeZone) : defaults;
  return {
    status: "display",
    values: saved,
    saved,
    savedTask: task,
    message: null,
    validation: null,
  };
}

export function changeTimingKind(
  values: EditorValues,
  kind: TimingKind,
  now: number,
  timeZone: string,
): EditorValues {
  if (kind === values.timingKind) return values;
  if (kind === "every_minutes" || kind === "every_hours") {
    const preserve = values.timingKind === "every_minutes" || values.timingKind === "every_hours";
    return { ...values, timingKind: kind, intervalAmount: preserve ? values.intervalAmount : "15" };
  }
  if (kind === "once") {
    const local = formatLocalDateTime(now + 60 * 60 * 1000, timeZone);
    const [date = "", time = "00:00"] = local.split(" ");
    return { ...values, timingKind: kind, onceDate: date, onceTime: time };
  }
  if (kind === "daily") return { ...values, timingKind: kind, time: "09:00" };
  if (kind === "weekly")
    return { ...values, timingKind: kind, time: "09:00", weekdays: [1, 2, 3, 4, 5] };
  if (kind === "monthly") return { ...values, timingKind: kind, time: "09:00", monthlyDay: "1" };
  return { ...values, timingKind: kind, cron: "0 9 * * *" };
}

export function changeTargetKind(
  values: EditorValues,
  kind: EditorValues["targetKind"],
  conversations: readonly { id: string }[],
): EditorValues {
  if (kind === values.targetKind) return values;
  if (kind === "conversation") {
    const exists = conversations.some((conversation) => conversation.id === values.conversationId);
    return {
      ...values,
      targetKind: kind,
      conversationId: exists ? values.conversationId : "",
      agent: "",
      apiProvider: "",
      model: "",
    };
  }
  return { ...values, targetKind: kind };
}
