import { useCallback, useRef, useSyncExternalStore, useState } from "react";
// oxlint-disable-next-line no-restricted-imports -- バッファの操作と配信の購読を画面の表示期間に登録する
import { useEffect } from "react";
import useSWR from "swr";
import {
  agentNames,
  apiProviderKeyMissingMessage,
  cloudDefaultModels,
  ollamaDefaultModel,
  type AgentModels,
  type ApiProvider,
  type ModelInfo,
} from "../../../shared/agent";
import type { ProjectPatch, ProjectSettings } from "../../../shared/api/project";
import { allWorkspacesId } from "../../../shared/api/workspaces";
import type { ServerMessage } from "../../../shared/ws";
import type { BufferController, BufferSnapshot } from "../../buffer/controller";
import type { TimerPort } from "../../buffer/position-store";
import type { ActionContext } from "../../buffer/keymap/registry";
import type { FieldDef, SaveField } from "../../buffer/line";
import type { InboxStore } from "../../lib/inbox-store";
import type { ProjectSettingsApi } from "../../lib/project-settings-api";
import type { SettingsStore } from "../../lib/settings-store";
import type { WorkspaceStore } from "../../lib/workspaces/store";
import { useInitialProjectDetails, useProjectDetails } from "./project-details";
import type { SettingsSaves } from "./field-saves";
import {
  cloudAvailable,
  inheritValue,
  projectField,
  projectPatch,
  projectSettings,
  providerNotices,
} from "./project-setting-values";

const registerAction = "settings.project.register";
const removeAction = "settings.project.remove";
const usageAction = "settings.project.usage";
export const applyAllAction = "settings.agent.apply-to-all";
export const applyAllLabel = "すべてのプロジェクトで全体の設定を使う";
const registerTitle = "プロジェクトを登録する";
const removeTitle = "このプロジェクトの登録を解除する";
const usageTitle = "利用量を見る";

export type ProjectChoice = { id: string; name: string };

export type ProjectSectionOptions = {
  schedule: TimerPort["schedule"];
  workspaces: WorkspaceStore;
  saves?: SettingsSaves;
  api: ProjectSettingsApi;
  projects: InboxStore["projects"];
  registeredProjects: () => Promise<readonly ProjectChoice[]>;
  subscribeInbox: (receive: (message?: ServerMessage) => void) => () => void;
  subscribeSettings?: (receive: (message?: ServerMessage) => void) => () => void;
  projectForConversation?: (id: string) => string | undefined;
};

export type ProjectSection = {
  schedule: TimerPort["schedule"];
  colorIndex?: number;
  project?: ProjectSettings;
  fields: Record<string, FieldDef>;
  notes: string[];
  providerNotes?: string[];
  management: { action: string; label: string; danger?: boolean }[];
  problem?: string;
  loading: boolean;
  startAtProject: boolean;
  waitingForProject: boolean;
  missingProject?: { onHome: () => void; onReload: () => void };
  saves?: SettingsSaves;
  saveField?: (...args: Parameters<SaveField>) => Promise<ProjectSettings | void>;
  api?: ProjectSettingsApi;
  applyAllAction: string;
  applyAllLabel: string;
};

export const projectSettingsUrl = (id: string) => `/settings?project=${encodeURIComponent(id)}`;

const forProject = (action: string, id: string) => `${action}:${id}`;

type ModelChoices = {
  entries?: ModelInfo[];
  providers?: AgentModels["apiProviders"];
  editScope: string | undefined;
  pending: boolean;
  openToken: number;
  cancelPending(this: void): void;
  refresh(this: void): void;
  canEdit(this: void): boolean;
  resume(name: string, model: boolean): ReturnType<SettingsSaves["resume"]>;
};

function projectFields(
  project: ProjectSettings,
  models: ModelChoices,
  workspaces: ReturnType<WorkspaceStore["snapshot"]>,
  store: WorkspaceStore,
): Record<string, FieldDef> {
  const fields: Record<string, FieldDef> = {};
  for (const setting of projectSettings) {
    const shown =
      models.pending && setting.key === "model"
        ? {
            ...project,
            resolvedAgent: "claude" as const,
            resolvedApiProvider: "ollama-cloud" as const,
          }
        : project;
    const field = projectField(setting, shown, models.entries, models.providers);
    field.resumeSave = () => models.resume(field.name, setting.key === "model");
    if (models.pending && setting.key === "apiProvider") field.value = "ollama-cloud";
    if (models.pending && setting.key === "model") {
      field.value = "";
      field.options = field.options?.filter((option) => option.value !== inheritValue);
    }
    if (setting.key === "model") {
      field.onOpen = models.refresh;
      field.editScope = models.editScope;
      if (models.pending) field.openToken = models.openToken;
      field.onCancel = () => {
        if (models.pending) models.cancelPending();
      };
    }
    if (setting.key === "model" || setting.key === "agent" || setting.key === "apiProvider")
      field.canEdit = models.canEdit;
    fields[setting.key] = field;
  }
  fields.workspace = {
    label: "ワークスペース",
    name: "workspace:" + project.id,
    canEdit: () => !store.saving(),
    type: "choice",
    value: workspaces.spaces.find((space) => space.projectIds.includes(project.id))?.id ?? "",
    options: workspaces.spaces.map((space) => ({ value: space.id, label: space.name })),
    editable: true,
  };
  return fields;
}

function selectedProjectId(
  index: ReturnType<InboxStore["projects"]["snapshot"]>,
  requestedId: string | null,
): string | undefined {
  const listed = index.data?.projects;
  if (requestedId === null) return listed?.[0]?.id;
  if (!listed || index.error || listed.some((item) => item.id === requestedId)) return requestedId;
}

const savingModelSettings = new WeakMap<ProjectSettingsApi, Set<string>>();

type Removal = {
  isCurrent: () => boolean;
  confirmation: BufferSnapshot["confirmation"];
  cancel?: () => void;
};

function useProjectRemoval(
  controller: BufferController,
  { api, projects }: ProjectSectionOptions,
  selectedId: string | null,
  missing: boolean,
) {
  const pending = useRef<Removal | null>(null);
  useEffect(() => {
    if (missing) return;
    const clear = () => {
      const operation = pending.current;
      pending.current = null;
      operation?.cancel?.();
    };
    const recheck = () => {
      const operation = pending.current;
      if (
        operation &&
        (!operation.isCurrent() || controller.snapshot().confirmation !== operation.confirmation)
      )
        clear();
    };
    const unsubscribeController = controller.subscribe(recheck);
    const unsubscribeProjects = projects.subscribe(recheck);
    return () => {
      unsubscribeController();
      unsubscribeProjects();
      clear();
    };
  }, [controller, missing, projects, selectedId]);

  return useCallback(
    async ({ id, name }: ProjectSettings, context: ActionContext) => {
      const opening = controller.screenOpening();
      const interaction = controller.interactionRevision();
      const { promptId } = controller.snapshot();
      const currentRow = () => {
        const { id, line } = controller.windowPosition(context.window) ?? {};
        return id ?? line;
      };
      const row = currentRow();
      const isCurrent = () => {
        const state = controller.snapshot();
        return (
          controller.screenOpening() === opening &&
          state.active === context.window &&
          state.mode === "NORMAL" &&
          state.promptId === promptId &&
          !state.prompt &&
          state.command === null &&
          row !== undefined &&
          currentRow() === row &&
          selectedProjectId(projects.snapshot(), selectedId) === id
        );
      };
      const isStillWaiting = () => isCurrent() && controller.interactionRevision() === interaction;
      if (missing || !isCurrent() || controller.snapshot().confirmation) return;
      const operation: Removal = { isCurrent: isStillWaiting, confirmation: null };
      pending.current = operation;
      try {
        const { stopTargetCount } = await api.get(id);
        if (pending.current !== operation || !isStillWaiting()) return;
        const count =
          stopTargetCount > 0 ? ` AI を止める会話 ${stopTargetCount} 件があります。` : "";
        pending.current = null;
        const cancel = controller.confirm(
          `プロジェクト「${name}」の登録を解除しますか?${count} リポジトリのファイルは消しません。`,
          context,
          async () => {
            if (!isCurrent()) return;
            await api.remove(id);
            await projects.refresh();
          },
        );
        pending.current = { isCurrent, confirmation: controller.snapshot().confirmation, cancel };
      } catch (error) {
        if (pending.current === operation && isStillWaiting()) throw error;
      } finally {
        if (pending.current === operation) pending.current = null;
      }
    },
    [api, controller, missing, projects, selectedId],
  );
}

type ApplyAll = {
  isCurrent: () => boolean;
  confirmation: BufferSnapshot["confirmation"];
  cancel?: () => void;
  count: number;
  context: ActionContext;
};

function useApplyAllProjects(controller: BufferController, options: ProjectSectionOptions) {
  const pending = useRef<ApplyAll | null>(null);
  const trigger = useRef<(context: ActionContext) => Promise<void>>(async () => {});
  useEffect(() => {
    const clear = () => {
      const operation = pending.current;
      pending.current = null;
      operation?.cancel?.();
    };
    const recheck = () => {
      const operation = pending.current;
      if (!operation) return;
      if (!operation.isCurrent() || controller.snapshot().confirmation !== operation.confirmation) {
        clear();
        return;
      }
      void options
        .registeredProjects()
        .then((registered) => {
          if (pending.current !== operation) return;
          if (registered.length === operation.count) return;
          clear();
          void trigger.current(operation.context);
        })
        .catch(() => {});
    };
    const unsubscribeController = controller.subscribe(recheck);
    const unsubscribeProjects = options.projects.subscribe(recheck);
    return () => {
      unsubscribeController();
      unsubscribeProjects();
      clear();
    };
  }, [controller, options]);

  const applyAll = useCallback(
    async (context: ActionContext) => {
      const opening = controller.screenOpening();
      const interaction = controller.interactionRevision();
      const { promptId } = controller.snapshot();
      const isCurrent = () => {
        const state = controller.snapshot();
        return (
          controller.screenOpening() === opening &&
          state.active === context.window &&
          state.mode === "NORMAL" &&
          state.promptId === promptId &&
          !state.prompt &&
          state.command === null
        );
      };
      const isStillWaiting = () => isCurrent() && controller.interactionRevision() === interaction;
      if (!isCurrent() || controller.snapshot().confirmation) return;
      const operation: ApplyAll = {
        isCurrent: isStillWaiting,
        confirmation: null,
        count: 0,
        context,
      };
      pending.current = operation;
      try {
        const registered = await options.registeredProjects();
        if (pending.current !== operation || !isStillWaiting() || registered.length === 0) return;
        const ids = registered.map((project) => project.id);
        operation.count = ids.length;
        pending.current = null;
        const cancel = controller.confirm(
          `${ids.length} 件のプロジェクトのエージェント・API プロバイダー・モデルを、全体の設定と同じにしますか?`,
          context,
          async () => {
            if (!isCurrent()) return;
            try {
              for (const id of ids) {
                const current = await options.api.get(id);
                await options.api.update(id, {
                  agent: null,
                  expectedAgent: current.agent,
                  expectedApiProvider: current.apiProvider,
                  expectedResolvedAgent: current.resolvedAgent,
                  expectedResolvedApiProvider: current.resolvedApiProvider,
                });
              }
            } finally {
              await options.projects.refresh();
            }
          },
        );
        pending.current = {
          isCurrent,
          confirmation: controller.snapshot().confirmation,
          cancel,
          count: ids.length,
          context,
        };
      } catch (error) {
        if (pending.current === operation && isStillWaiting()) throw error;
      } finally {
        if (pending.current === operation) pending.current = null;
      }
    },
    [controller, options],
  );
  trigger.current = applyAll;
  return applyAll;
}

export function useProjectSelection(
  { api, projects }: ProjectSectionOptions,
  selectedId: string | null,
) {
  const index = useSyncExternalStore(projects.subscribe, projects.snapshot);
  const id = selectedProjectId(index, selectedId);
  const details = useProjectDetails(api, id);
  return { id, index, details };
}

const projectOnly = ({
  project_ids,
  conversation_ids,
}: Extract<ServerMessage, { type: "changed" }>["payload"]) =>
  !!project_ids?.length && !conversation_ids?.length;

export function useRegisteredProjects({
  registeredProjects,
  subscribeInbox,
}: ProjectSectionOptions): readonly ProjectChoice[] | string {
  const { data, error, mutate } = useSWR("registered-projects", registeredProjects);
  useEffect(
    () =>
      subscribeInbox((message) => {
        if (!message || (message.type === "changed" && projectOnly(message.payload))) void mutate();
      }),
    [mutate, subscribeInbox],
  );
  return data ?? (error ? "プロジェクトの一覧を読めませんでした" : "読み込み中");
}

export function useProjectSection(
  options: ProjectSectionOptions,
  controller: BufferController,
  _store: SettingsStore,
  selectedId: string | null,
  { id, index, details }: ReturnType<typeof useProjectSelection>,
): ProjectSection {
  const { api, projects, subscribeInbox, workspaces } = options;
  const membership = useSyncExternalStore(workspaces.subscribe, workspaces.snapshot);
  const [operation] = useState(() => workspaces.operation());
  const [pendingCloudId, setPendingCloudId] = useState<string | null>(null);
  const [cloudEmptyId, setCloudEmptyId] = useState<string | null>(null);
  const [cloudOpenToken, setCloudOpenToken] = useState(0);
  const [pendingCloudModels, setPendingCloudModels] = useState<ModelInfo[] | null>(null);
  const { data, error, modelEditScope, refresh: refreshProject, update: updateProject } = details;
  useInitialProjectDetails(id, refreshProject);
  const detailMissing = data?.project === null;
  const missing = selectedId !== null && (!id || detailMissing);
  const project = missing ? undefined : (data?.project ?? undefined);
  const agent = project?.resolvedAgent;
  const apiProvider = project?.resolvedApiProvider ?? null;
  const {
    data: availability,
    error: availabilityError,
    mutate: refreshAvailability,
  } = useSWR(agent === "claude" ? (["agent-models-availability", "claude"] as const) : null, () =>
    api.models("claude"),
  );
  const pendingCloud = project !== undefined && pendingCloudId === project.id;
  const modelProvider = pendingCloud ? "ollama-cloud" : apiProvider;
  const {
    data: models,
    error: modelError,
    mutate: refreshModels,
  } = useSWR(
    agent ? (["agent-models", agent, modelProvider ?? "none"] as const) : null,
    ([, selectedAgent, selectedProvider]) =>
      api.models(
        selectedAgent,
        selectedProvider === "none" ? undefined : (selectedProvider as ApiProvider),
      ),
  );
  const listErrorPrefix = `${agentNames[agent ?? "codex"]} のモデルの一覧を読めませんでした:`;
  const modelListError =
    modelError instanceof Error && !(agent === "claude" && modelProvider === "default")
      ? modelError.message.startsWith(listErrorPrefix)
        ? modelError.message
        : `${listErrorPrefix} ${modelError.message}`
      : undefined;
  const confirmRemoval = useProjectRemoval(
    controller,
    options,
    selectedId,
    detailMissing || missing,
  );
  const applyAll = useApplyAllProjects(controller, options);
  useEffect(() => {
    if (!id) return;
    const stopInbox = subscribeInbox((message) => {
      if (!message || (message.type === "changed" && message.payload.project_ids?.includes(id)))
        void refreshProject(id);
    });
    return stopInbox;
  }, [id, refreshProject, subscribeInbox]);
  const subscribeSettings = options.subscribeSettings;
  useEffect(() => {
    if (!id || !subscribeSettings) return;
    return subscribeSettings((message) => {
      if (message?.type === "settings_changed") void refreshProject(id, "display-settings");
    });
  }, [id, refreshProject, subscribeSettings]);

  useEffect(() => {
    const act = (
      name: string,
      label: string,
      run: Parameters<BufferController["actions"]["register"]>[0]["run"],
    ) =>
      controller.actions.register({
        name,
        label,
        group: "そのほか",
        where: "設定",
        views: ["settings"],
        run,
      });
    const remove = [
      act(applyAllAction, applyAllLabel, (context) => applyAll(context)),
      act(registerAction, registerTitle, () => controller.options.workspace?.register()),
    ];
    if (project) {
      const { id } = project;
      remove.push(
        act(usageAction, usageTitle, () => controller.navigate("/usage")),
        act(forProject(removeAction, id), removeTitle, (context) =>
          confirmRemoval(project, context),
        ),
      );
    }
    return () => remove.forEach((unregister) => unregister());
  }, [applyAll, confirmRemoval, controller, project, projects, selectedId]);

  const saveField = useCallback<NonNullable<ProjectSection["saveField"]>>(
    async (name, value, editScope) => {
      if (name.startsWith("workspace:")) {
        const id = name.slice("workspace:".length);
        const shown = membership.selected;
        const current = membership.spaces.find((space) => space.projectIds.includes(id));
        if (
          typeof value !== "string" ||
          !shown?.projectIds.includes(id) ||
          !current ||
          value === current.id
        )
          return;
        const sent = await workspaces.move(
          shown.id === allWorkspacesId ? allWorkspacesId : value,
          async () => {
            await api.update(id, { workspaceId: value, expectedWorkspaceId: current.id });
            return id;
          },
          operation,
          shown.id,
        );
        if (!sent) throw new Error(workspaces.savingNotice());
        return;
      }
      if (
        project &&
        name === `project.${project.id}.agent` &&
        value === (project.agent ?? inheritValue)
      )
        return;
      if (
        project &&
        name === `project.${project.id}.apiProvider` &&
        value === (project.apiProvider ?? inheritValue) &&
        !pendingCloud
      )
        return;
      if (project && name === `project.${project.id}.apiProvider` && value === "fireworks") {
        const cloud = await api.models("claude", "fireworks");
        if (!cloudAvailable(cloud.apiProviders, "fireworks"))
          throw new Error(apiProviderKeyMissingMessage.fireworks);
      }
      if (project && name === `project.${project.id}.apiProvider` && value === "ollama-cloud") {
        const cloud = await api.models("claude", "ollama-cloud");
        if (!cloudAvailable(cloud.apiProviders, "ollama-cloud"))
          throw new Error(apiProviderKeyMissingMessage["ollama-cloud"]);
        if (!cloud.models.some((model) => model.id === ollamaDefaultModel)) {
          if (cloud.models.length === 0) {
            setPendingCloudId(null);
            setCloudEmptyId(project.id);
            return;
          }
          await refreshModels(cloud, { revalidate: false });
          setPendingCloudModels(cloud.models);
          setPendingCloudId(project.id);
          setCloudEmptyId(null);
          setCloudOpenToken((token) => token + 1);
          throw new Error("既定のモデルを利用できません。別のモデルを選んでください。");
        }
        setPendingCloudId(null);
        setPendingCloudModels(null);
        setCloudEmptyId(null);
      }
      const target: { id: string; patch: ProjectPatch } | null =
        project && pendingCloud && name === `project.${project.id}.model`
          ? {
              id: project.id,
              patch:
                value === inheritValue
                  ? { apiProvider: null, model: null }
                  : { apiProvider: "ollama-cloud", model: String(value) },
            }
          : project && name === `project.${project.id}.apiProvider` && value === "fireworks"
            ? {
                id: project.id,
                patch: { apiProvider: "fireworks", model: cloudDefaultModels.fireworks },
              }
            : projectPatch(name, value);
      if (!target) return;
      if (name.endsWith(".agent") || (name.endsWith(".apiProvider") && value !== "ollama-cloud")) {
        setPendingCloudId(null);
        setPendingCloudModels(null);
        setCloudEmptyId(null);
      }
      const { id, patch } = target;
      if (selectedId !== null && selectedProjectId(projects.snapshot(), selectedId) !== id)
        throw new Error("プロジェクトが見つかりません");
      const aiUpdate =
        patch.model !== undefined || patch.agent !== undefined || patch.apiProvider !== undefined;
      const modelOnly =
        patch.model !== undefined && patch.agent === undefined && patch.apiProvider === undefined;
      if (!aiUpdate) {
        return updateProject(id, patch);
      }
      const saving = savingModelSettings.get(api) ?? new Set<string>();
      if (saving.has(id)) throw new Error("エージェントかモデルを保存しています");
      savingModelSettings.set(api, saving);
      saving.add(id);
      try {
        const saved = await updateProject(id, patch, modelOnly ? editScope : undefined);
        if (pendingCloud) setPendingCloudId(null);
        setPendingCloudModels(null);
        setCloudEmptyId(null);
        return saved;
      } finally {
        saving.delete(id);
      }
    },
    [
      api,
      projects,
      selectedId,
      project,
      updateProject,
      workspaces,
      operation,
      membership,
      pendingCloud,
    ],
  );

  const listingError = index.error?.message;
  const detailError =
    (data?.project === null ? data.missingMessage : undefined) ??
    (error instanceof Error ? error.message : undefined);
  const problem = detailError ?? (!index.data ? listingError : undefined);
  const waiting = !problem && !project && (!index.data || id !== undefined);
  return {
    schedule: options.schedule,
    colorIndex: project
      ? index.data?.projects.find((candidate) => candidate.id === project.id)?.colorIndex
      : undefined,
    project,
    problem,
    loading: waiting,
    management: project
      ? [
          { action: usageAction, label: usageTitle },
          { action: registerAction, label: registerTitle },
          { action: forProject(removeAction, project.id), label: removeTitle, danger: true },
        ]
      : [{ action: registerAction, label: registerTitle }],
    providerNotes:
      agent === "claude"
        ? providerNotices(availability?.apiProviders, availabilityError !== undefined)
        : [],
    notes: [
      ...(data?.modelConfirmationFailed
        ? ["エージェントを確認できませんでした。モデルを選び直してください。"]
        : []),
      ...(pendingCloud
        ? ["既定のモデルを利用できません。別のモデルを選んでください。"]
        : project !== undefined && cloudEmptyId === project.id
          ? ["Ollama Cloud で使えるモデルがありません。設定を開き直してください。"]
          : []),
      ...(modelListError ? [modelListError, "設定を開き直すと読み込み直します。"] : []),
    ],
    saves: options.saves,
    fields: project
      ? projectFields(
          project,
          {
            providers: availabilityError ? undefined : availability?.apiProviders,
            entries:
              pendingCloud && pendingCloudModels
                ? pendingCloudModels
                : modelError
                  ? undefined
                  : models?.models,
            editScope: modelEditScope,
            pending: pendingCloud,
            openToken: cloudOpenToken,
            cancelPending: () => {
              setPendingCloudId(null);
              setPendingCloudModels(null);
            },
            refresh: () => {
              void refreshModels().catch(() => undefined);
              void refreshAvailability().catch(() => undefined);
            },
            canEdit: () =>
              !savingModelSettings.get(api)?.has(project.id) &&
              !options.saves?.savingModel(project.id),
            resume: (name, model) =>
              options.saves?.resume(name, details.applySaved, () => {
                if (model) void refreshProject(project.id);
              }),
          },
          membership,
          workspaces,
        )
      : {},
    startAtProject: selectedId !== null,
    saveField,
    api,
    applyAllAction,
    applyAllLabel,
    waitingForProject: selectedId !== null && waiting,
    ...(missing || (!project && problem)
      ? {
          missingProject: {
            onHome: () => void controller.navigate("/"),
            onReload: () => {
              void projects.refresh();
              if (id) void refreshProject(id).catch(() => undefined);
            },
          },
        }
      : {}),
  };
}
