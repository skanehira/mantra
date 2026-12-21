import {
  agentNames,
  agentSchema,
  apiProviderNames,
  apiProviderKeyMissingMessage,
  claudeModelList,
  cloudDefaultModels,
  defaultModelLabel,
  isCloudApiProvider,
  ollamaDefaultModel,
  providerName,
  type AgentModels,
  type ApiProvider,
} from "../../shared/agent";
import type { DefaultAgentInput } from "../../shared/settings/default-agent";
import {
  cloudAvailable,
  cloudModelFallback,
  providerAvailabilityFailed,
  providerNotices,
} from "../components/settings/project-setting-values";
import useSWR from "swr";
import { useContext, useState, useSyncExternalStore } from "react";
import {
  harnessVersionParts,
  harnessVersionText,
  type HarnessView,
} from "../../shared/settings/harness";
import { defaultLeader } from "../../shared/settings/key-notation";
import { displayKeys } from "../buffer/keymap/notation";

import { keymapFields } from "../components/settings/keymap-fields";

import { BufferControllerContext } from "../buffer/controller";

import type { RefreshState } from "../components/settings/harness-refresh";
import { Frame } from "../buffer/Frame";
import type { SaveField } from "../buffer/line";
import { SettingsForm, type Group } from "../components/settings/SettingsForm";
import { createSkillCompletion } from "../components/settings/skill-completion";
import type { SettingsStore } from "../lib/settings-store";
import { restoreAction } from "../lib/settings-restore";
import type { ProjectChoice, ProjectSection } from "../components/settings/project-section";
import type { StartProject } from "../lib/conversation/start-modal";
import type { ListingResource } from "../lib/inbox-store";
import type { Route } from "../lib/routes";
import type { ProjectsResponse } from "../../shared/inbox/schema";
import { Skeleton } from "../shell/loading";
import { WindowError } from "../shell/ShellBoundary";

export const openKeymapAction = "settings.keymap-open";
export const resetKeymapAction = "settings.keymap-reset";
const harnessField = "settings.harness";
const improvementPrefix = "settings.improvement.";
const agentField = "settings.agent";
const apiProviderField = "settings.apiProvider";
const modelField = "settings.model";
const implementationSkillField = "settings.implementationSkill";
const refreshAction = "settings.refresh";
const refreshLabel = (state: RefreshState) =>
  state.kind === "pending" ? "ハーネスを更新中" : "ハーネスを更新する";

function harnessVersionRow(
  view: HarnessView,
  formatTime: (at: number) => string,
  state: RefreshState,
  blocked: boolean,
  update: () => void,
) {
  if (!view.repository) return harnessVersionText(view, formatTime);
  const { value, failure } = harnessVersionParts(view, formatTime);
  const pending = state.kind === "pending";
  const result =
    failure ??
    (state.kind === "done"
      ? state.result === "updated"
        ? "✓ 更新しました"
        : "✓ すでに最新版です"
      : null);
  const label = pending ? "更新中…" : "更新する";
  return (
    <div className="pr-inline">
      {value}
      {"  "}
      <button
        type="button"
        className="pr-btn"
        data-focus={refreshAction}
        disabled={blocked}
        aria-disabled={pending || blocked}
        aria-label={refreshLabel(state)}
        onClick={(e) => {
          if (!pending && !blocked && e.detail < 2) update();
        }}
      >
        <svg
          aria-hidden="true"
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5" />
        </svg>
        {label}
      </button>
      {result ? (
        <>
          <span>{"  "}</span>
          <span role="status" className={failure ? "text-wait" : "text-done"}>
            {result}
          </span>
        </>
      ) : null}
    </div>
  );
}

export function settingsProject(
  projects: Pick<ListingResource<ProjectsResponse>, "snapshot">,
  route: Route,
): StartProject | null {
  if (route.kind !== "settings") return null;
  const id = new URLSearchParams(route.query).get("project");
  const found = projects.snapshot().data?.projects.find((project) => project.id === id);
  return found ? { id: found.id, name: found.name } : null;
}

export function SettingsPage({
  store,
  formatTime,
  projectSection,
  projectChoices = [],
}: {
  store: SettingsStore;
  formatTime: (at: number) => string;
  projectSection?: ProjectSection;
  projectChoices?: readonly ProjectChoice[] | string;
}) {
  const controller = useContext(BufferControllerContext)!;
  const { actions } = controller;
  const leader = useSyncExternalStore(controller.subscribe, () => controller.leader);
  useSyncExternalStore(actions.subscribe, actions.snapshot);
  const settings = useSyncExternalStore(store.subscribe, store.snapshot);
  const refresh = useSyncExternalStore(store.subscribeHarness, store.refreshState);
  const saving = useSyncExternalStore(store.subscribe, store.savingHarness);
  const editing = useSyncExternalStore(
    controller.subscribe,
    () => controller.snapshot().editingSetting === harnessField,
  );
  const [aiModelsOpen, setAiModelsOpen] = useState(false);
  const [pendingCloud, setPendingCloud] = useState(false);
  const [cloudEmpty, setCloudEmpty] = useState(false);
  const [cloudOpenToken, setCloudOpenToken] = useState(0);
  const [pendingCloudModels, setPendingCloudModels] = useState<AgentModels | null>(null);
  const aiDefaultSettings = settings?.defaultAgent;
  const aiAgent = aiDefaultSettings?.agent;
  const aiProvider =
    aiAgent === "claude"
      ? pendingCloud
        ? "ollama-cloud"
        : (aiDefaultSettings?.apiProvider ?? "default")
      : undefined;
  const settingsApi = projectSection?.api;
  const {
    data: aiAvailability,
    error: aiAvailabilityError,
    mutate: refreshAvailability,
  } = useSWR(
    settingsApi && aiAgent === "claude" ? (["default-agent-availability"] as const) : null,
    () => settingsApi!.models("claude"),
    { shouldRetryOnError: false },
  );
  const modelListWanted =
    aiModelsOpen || pendingCloud || (aiAgent === "claude" && isCloudApiProvider(aiProvider));
  const {
    data: aiModels,
    error: aiModelsError,
    mutate: refreshAiModels,
  } = useSWR(
    settingsApi && modelListWanted && aiAgent
      ? (["default-agent-models", aiAgent, aiProvider ?? "none"] as const)
      : null,
    ([, selectedAgent, selectedProvider]) =>
      settingsApi!.models(
        selectedAgent,
        selectedProvider === "none" ? undefined : (selectedProvider as ApiProvider),
      ),
    { shouldRetryOnError: false },
  );
  const openAiModels = () => {
    setAiModelsOpen(true);
    void refreshAiModels().catch(() => {});
  };
  const refreshAiAvailability = () => {
    void refreshAvailability().catch(() => {});
  };
  const [savingAi, setSavingAi] = useState<ReadonlySet<string>>(() => new Set());
  const aiCanEdit = () => savingAi.size === 0;
  const saveField: SaveField = async (name, value, editScope, draft) => {
    const aiField = name === agentField || name === apiProviderField || name === modelField;
    if (aiField) setSavingAi((current) => new Set(current).add(name));
    try {
      return await saveFieldValue(name, value, editScope, draft);
    } finally {
      if (aiField)
        setSavingAi((current) => {
          const next = new Set(current);
          next.delete(name);
          return next;
        });
    }
  };
  const saveFieldValue: SaveField = async (name, value, editScope, draft) => {
    const send = async () => {
      if (settings && (name === agentField || name === apiProviderField || name === modelField)) {
        const saved = settings.defaultAgent;
        if (name === agentField) {
          const agent = agentSchema.parse(value);
          setPendingCloud(false);
          setPendingCloudModels(null);
          setCloudEmpty(false);
          if (agent === saved.agent) return;
          const input: DefaultAgentInput =
            agent === "codex"
              ? { agent, apiProvider: null, model: null }
              : { agent, apiProvider: "default", model: null };
          return store.saveDefaultAgent(input);
        }
        if (name === apiProviderField) {
          const provider = String(value) as ApiProvider;
          if (provider === "default") {
            setPendingCloud(false);
            setPendingCloudModels(null);
            setCloudEmpty(false);
            if ((saved.apiProvider ?? "default") === "default") return;
            return store.saveDefaultAgent({ ...saved, apiProvider: "default", model: null });
          }
          if (saved.apiProvider === provider && !pendingCloud) return;
          if (!settingsApi) throw new Error(providerAvailabilityFailed);
          const cloud = await settingsApi.models("claude", provider).catch(() => null);
          if (!cloud) throw new Error(providerAvailabilityFailed);
          if (!cloudAvailable(cloud.apiProviders, provider))
            throw new Error(apiProviderKeyMissingMessage[provider]);
          if (provider === "fireworks") {
            setPendingCloud(false);
            setPendingCloudModels(null);
            setCloudEmpty(false);
            return store.saveDefaultAgent({
              agent: "claude",
              apiProvider: "fireworks",
              model: cloudDefaultModels.fireworks,
            });
          }
          if (!cloud.models.some((model) => model.id === ollamaDefaultModel)) {
            if (cloud.models.length === 0) {
              setPendingCloud(false);
              setPendingCloudModels(null);
              setCloudEmpty(true);
              return;
            }
            await refreshAiModels(cloud, { revalidate: false });
            setPendingCloudModels(cloud);
            setPendingCloud(true);
            setCloudEmpty(false);
            setCloudOpenToken((token) => token + 1);
            throw new Error("既定のモデルを利用できません。別のモデルを選んでください。");
          }
          setPendingCloud(false);
          setPendingCloudModels(null);
          setCloudEmpty(false);
          return store.saveDefaultAgent({
            agent: "claude",
            apiProvider: "ollama-cloud",
            model: ollamaDefaultModel,
          });
        }
        if (pendingCloud) {
          const input: DefaultAgentInput = {
            agent: "claude",
            apiProvider: "ollama-cloud",
            model: value === "" ? null : String(value),
          };
          await store.saveDefaultAgent(input);
          setPendingCloud(false);
          setPendingCloudModels(null);
          setCloudEmpty(false);
          return;
        }
        return store.saveDefaultAgent({
          ...saved,
          model: value === "" ? null : String(value),
        });
      }
      if (name === harnessField) return store.saveHarness(String(value).trim() || null);
      if (name === implementationSkillField) {
        const skill = String(value);
        return store.saveImplementationSkill(skill.trim() === "" ? null : skill);
      }
      if (name.startsWith(improvementPrefix) && settings) {
        const saved = settings.improvement;
        const key = name.slice(improvementPrefix.length);
        return store.saveImprovement({
          enabled: key === "enabled" ? value === true || value === "true" : saved.enabled,
          personalRepository:
            key === "personalRepository" ? String(value).trim() : saved.personalRepository,
          personalPaths: key === "personalPaths" ? String(value).trim() : saved.personalPaths,
        });
      }
      if (!projectSection?.saveField) throw new Error("この欄は書き換えられません");
      return projectSection.saveField(name, value, editScope);
    };
    if (projectSection?.saves && !name.startsWith("workspace:"))
      return projectSection.saves.write(name, value, editScope, send, draft);
    await send();
  };
  if (!settings || projectSection?.waitingForProject)
    return (
      <Frame title="設定" side="main">
        <Skeleton side="main" />
      </Frame>
    );
  if (projectSection?.missingProject && projectSection.startAtProject)
    return (
      <Frame title="設定" side="main">
        <WindowError
          message={
            projectSection.problem ?? "プロジェクトが見つかりません。一覧から選び直してください。"
          }
          {...projectSection.missingProject}
        />
      </Frame>
    );
  const { backup, keymap } = settings;
  const days = backup.items.filter((item) => item.kind === "daily").length;
  const detail =
    backup.lastError !== null
      ? `失敗${backup.lastAt === null ? "" : " " + formatTime(backup.lastAt)} ${backup.lastError}`
      : backup.lastAt === null || !backup.items.length
        ? "まだありません"
        : `${formatTime(backup.lastAt)}、${days} 日分`;
  const run = (action: string) => {
    if (controller.busy("main")) return;
    if (action === openKeymapAction || action === "settings.project.usage")
      controller.pushJump("main", 0);
    void controller.runMenu("main", () => controller.run(action));
  };
  function actionRow(action: string, label: string, danger = false) {
    return {
      label,
      content: (
        <button
          type="button"
          className={"pr-btn pr-action" + (danger ? " pr-danger" : "")}
          data-focus={action}
          onClick={() => run(action)}
        >
          {label}
        </button>
      ),
    };
  }
  const aiDefault = settings.defaultAgent;
  const modelListPrefix = `${agentNames[aiDefault.agent]} のモデルの一覧を読めませんでした:`;
  const modelListError =
    aiModelsError instanceof Error && !(aiDefault.agent === "claude" && aiProvider === "default")
      ? aiModelsError.message.startsWith(modelListPrefix)
        ? aiModelsError.message
        : `${modelListPrefix} ${aiModelsError.message}`
      : undefined;
  type ModelOption = { value: string; label: string; disabled?: boolean };
  const aiModelOptions: ModelOption[] = ((): ModelOption[] => {
    if (aiDefault.agent === "codex")
      return [
        { value: "", label: "Codex の既定" },
        ...(aiModels && !aiModelsError
          ? aiModels.models.map((model) => ({ value: model.id, label: model.displayName }))
          : aiDefault.model !== null && aiDefault.model !== ""
            ? [{ value: aiDefault.model, label: aiDefault.model }]
            : []),
      ];
    if (isCloudApiProvider(aiProvider)) {
      const source = pendingCloud && pendingCloudModels ? pendingCloudModels : aiModels;
      const list = source && !aiModelsError ? source.models : undefined;
      const savedModel = aiDefault.apiProvider === aiProvider ? (aiDefault.model ?? null) : null;
      if (list) {
        const options: ModelOption[] = list.map((model) => ({
          value: model.id,
          label: model.displayName,
        }));
        if (savedModel !== null && !list.some((model) => model.id === savedModel))
          options.push({
            value: savedModel,
            label: `${savedModel} (新しい選択には使えません)`,
            disabled: true,
          });
        return options;
      }
      const fallbackModel = cloudModelFallback(aiProvider);
      const fallback: ModelOption[] = [
        { value: fallbackModel.id, label: fallbackModel.displayName },
      ];
      if (savedModel !== null && savedModel !== fallbackModel.id)
        fallback.push({ value: savedModel, label: savedModel });
      return fallback;
    }
    return [
      { value: "", label: defaultModelLabel("claude", "default") },
      ...claudeModelList.map((model) => ({ value: model.id, label: model.displayName })),
    ];
  })();
  const applyAllDisabled =
    typeof projectChoices === "string" || projectChoices.length === 0 || !projectSection;
  const applyAllAction = projectSection?.applyAllAction ?? "";
  const applyAllLabel = projectSection?.applyAllLabel ?? "";
  const notices = providerNotices(aiAvailability?.apiProviders, aiAvailabilityError !== undefined);
  const aiGroup: Group = {
    heading: "AI の実行",
    description:
      "次に始める会話と改善処理が、新しい値で動きます。改善処理では、ほかの接続先の会話の内容や差分も、ここで選んだ接続先に送ります。",
    rows: [
      {
        label: "エージェント",
        field: {
          name: agentField,
          label: "エージェント",
          type: "choice",
          value: aiDefault.agent,
          options: agentSchema.options.map((agent) => ({
            value: agent,
            label: agentNames[agent],
          })),
          onOpen: openAiModels,
          canEdit: aiCanEdit,
          editable: true,
        },
      },
      {
        label: "API プロバイダー",
        field:
          aiDefault.agent === "claude"
            ? {
                name: apiProviderField,
                label: "API プロバイダー",
                type: "choice",
                value: pendingCloud ? "ollama-cloud" : (aiDefault.apiProvider ?? "default"),
                options: [
                  { value: "default", label: apiProviderNames.default },
                  ...(["ollama-cloud", "fireworks"] as const).map((id) => ({
                    value: id,
                    label: apiProviderNames[id],
                    disabled: !cloudAvailable(aiAvailability?.apiProviders, id),
                  })),
                ],
                onOpen: () => {
                  refreshAiAvailability();
                  openAiModels();
                },
                canEdit: aiCanEdit,
                editable: true,
              }
            : {
                name: apiProviderField,
                label: "API プロバイダー",
                type: "text",
                value: providerName("codex", null),
                editable: false,
              },
        ...(aiDefault.agent === "claude" && notices.length > 0
          ? {
              content: (
                <>
                  {notices.map((notice) => (
                    <p key={notice} className="text-wait">
                      {notice}
                    </p>
                  ))}
                </>
              ),
            }
          : {}),
      },
      {
        label: "モデル",
        field: {
          name: modelField,
          label: "モデル",
          type: "choice",
          value: pendingCloud ? "" : (aiDefault.model ?? ""),
          options: aiModelOptions,
          onOpen: openAiModels,
          onCancel: () => setPendingCloud(false),
          canEdit: aiCanEdit,
          ...(pendingCloud ? { openToken: cloudOpenToken } : {}),
          editable: true,
        },
        ...(pendingCloud
          ? {
              content: (
                <p className="text-wait">
                  既定のモデルを利用できません。別のモデルを選んでください。
                </p>
              ),
            }
          : cloudEmpty
            ? {
                content: (
                  <p className="text-wait">
                    Ollama Cloud で使えるモデルがありません。設定を開き直してください。
                  </p>
                ),
              }
            : modelListError
              ? {
                  content: (
                    <>
                      <p className="text-wait">{modelListError}</p>
                      <p className="text-wait">設定を開き直すと読み込み直します。</p>
                    </>
                  ),
                }
              : {}),
      },
      {
        label: applyAllLabel,
        content: (
          <button
            type="button"
            className="pr-btn pr-action"
            data-focus={applyAllAction}
            disabled={applyAllDisabled}
            onClick={() => run(applyAllAction)}
          >
            {applyAllLabel}
          </button>
        ),
      },
    ],
  };
  const global: Group[] = [
    ...(projectSection ? [aiGroup] : []),
    {
      heading: "設計から実装へ",
      description: "設計が終わったあと、別の会話で実装を始めるときに使うスキルです。",
      rows: [
        {
          label: "実装スキル",
          field: {
            name: implementationSkillField,
            label: "実装スキル",
            type: "text",
            value: settings.implementationSkill ?? "",
            editable: true,
            allowEmpty: true,
            emptyLabel: "未設定",
            completion: () =>
              createSkillCompletion(() => {
                if (!settingsApi)
                  return Promise.reject(new Error("スキルの候補を読み込めませんでした"));
                return settingsApi.skillCandidates(projectSection?.project?.id);
              }),
          },
        },
      ],
    },
    {
      heading: "ハーネス",
      description: "AI が使うスキルと作業手順を管理します。",
      rows: [
        {
          label: "リポジトリ",
          field: {
            name: harnessField,
            label: "リポジトリ",
            type: "text",
            value: settings.harness.repository ?? "",
            editable: true,
            allowEmpty: true,
            emptyLabel: "未設定",
            resumeSave: () => projectSection?.saves?.resume(harnessField),
          },
        },
        {
          label: "ハーネスの版",
          keywords: settings.harness.repository ? refreshLabel(refresh) : "",
          pendingAction: refresh.kind === "pending" ? refreshAction : undefined,
          content: harnessVersionRow(
            settings.harness,
            formatTime,
            refresh,
            editing || saving,
            () => void store.updateHarness(editing),
          ),
        },
      ],
    },
    {
      heading: "改善",
      description: "閉じた会話から教訓を拾い、ハーネスと規約を直す改善案を作ります。",
      rows: [
        {
          label: "改善",
          field: {
            name: `${improvementPrefix}enabled`,
            label: "改善",
            type: "toggle",
            value: settings.improvement.enabled,
            options: [
              { value: "true", label: "動かす" },
              { value: "false", label: "止める" },
            ],
            editable: true,
          },
          content: (
            <span>
              毎日 04:00 (最終:{" "}
              {settings.improvement.state.lastFullStartedAt === null
                ? "まだありません"
                : formatTime(settings.improvement.state.lastFullStartedAt)}
              )
              {settings.improvement.state.lastError ? (
                <span className="ml-2 text-wait">
                  最後の回の失敗: {settings.improvement.state.lastError}
                </span>
              ) : null}
            </span>
          ),
        },
        {
          label: "個人の指示のリポジトリ",
          field: {
            name: `${improvementPrefix}personalRepository`,
            label: "個人の指示のリポジトリ",
            type: "text",
            value: settings.improvement.personalRepository,
            editable: true,
            allowEmpty: true,
            emptyLabel: "未設定",
          },
        },
        {
          label: "個人の指示の対象のパス",
          field: {
            name: `${improvementPrefix}personalPaths`,
            label: "個人の指示の対象のパス",
            type: "text",
            value: settings.improvement.personalPaths,
            editable: true,
            allowEmpty: true,
            emptyLabel: "リポジトリ全体",
          },
        },
      ],
    },
    {
      heading: "バックアップ",
      description: "会話を過去の状態に戻せます。",
      rows: [
        { label: "自動バックアップ", content: "毎日 " + backup.schedule },
        { label: "前回の保存", content: detail },
        actionRow(restoreAction, "バックアップから復元する"),
      ],
    },
    {
      heading: "キーの割り当て",
      description: "実際にキーを押して操作を登録します。",
      rows: [
        { label: "プレフィックス", content: displayKeys(keymap.leader ?? defaultLeader) },
        { label: "変更した項目", content: keymapFields(keymap, actions).count + " 件" },
        actionRow(openKeymapAction, "キーの割り当てを開く"),
      ],
    },
  ];
  const fields = projectSection?.fields ?? {};
  const field = (id: string) => ({
    label: fields[id].label,
    field: fields[id],
    keywords:
      fields[id].type === "multi"
        ? fields[id].options?.map((option) => option.label).join(" ")
        : undefined,
    content:
      id === "apiProvider"
        ? projectSection?.providerNotes?.map((note) => (
            <p key={note} className="text-wait">
              {note}
            </p>
          ))
        : id === "model"
          ? projectSection?.notes.map((note) => (
              <p className="text-wait" key={note}>
                {note}
              </p>
            ))
          : undefined,
  });
  const management =
    projectSection?.management.map((item) => actionRow(item.action, item.label, item.danger)) ?? [];
  const project: Group[] = projectSection?.project
    ? [
        {
          heading: "AI の実行",
          description: "次に開始または再開する会話に適用します。",
          rows: ["agent", "apiProvider", "model", "permissionMode"].map(field),
        },
        {
          heading: "プロジェクト",
          description: "登録先とリポジトリの情報です。",
          rows: ["name", "workspace", "path", "defaultBranch"].map(field),
        },
        { heading: "プロジェクトの管理", description: "", rows: management },
      ]
    : projectSection?.missingProject
      ? [
          {
            heading: "プロジェクト",
            description: "",
            rows: [
              {
                label: "読み込み失敗",
                keywords: "一覧へ戻る 再読み込み",
                content: (
                  <WindowError
                    focusPrefix="settings.project"
                    message={projectSection.problem!}
                    {...projectSection.missingProject}
                  />
                ),
              },
            ],
          },
        ]
      : [
          {
            heading: "プロジェクト",
            description: projectSection?.loading
              ? "プロジェクトを読み込み中"
              : "プロジェクトはまだありません",
            rows: projectSection?.loading ? [] : management,
          },
        ];
  return (
    <Frame
      title="設定"
      side="main"
      aside={
        <span className="pr-hint">
          {["h", "l"]
            .filter((key) => key !== leader)
            .map((key) => (
              <kbd key={key}>{key}</kbd>
            ))}
          <span>タブ切り替え</span>
          {["j", "k"]
            .filter((key) => key !== leader)
            .map((key) => (
              <kbd key={key}>{key}</kbd>
            ))}
          <span>移動</span>
          <kbd>Tab</kbd>
          <span>次の項目</span>
          <kbd>Enter</kbd>決定
        </span>
      }
    >
      <SettingsForm
        controller={controller}
        global={global}
        project={project}
        section={projectSection}
        save={saveField}
      />
    </Frame>
  );
}
