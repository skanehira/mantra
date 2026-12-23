import { useId, useRef, useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import {
  agentNames,
  agentSchema,
  apiProviderSchema,
  claudeModelList,
  cloudDefaultModels,
  defaultModelFor,
  defaultModelLabel,
  effectiveApiProvider,
  isCloudApiProvider,
  ollamaDefaultModel,
  providerName,
  type ApiProvider,
  type Agent,
  type ModelInfo,
} from "../../../shared/agent";
import { agentHandoffLimit } from "../../../shared/conversation/agent-handoff";
import { agentFirstPromptMessage } from "../../../shared/conversation/agent-switch";
import type { ConversationStore } from "../../lib/conversation/conversation-store";
import { ConversationApiError } from "../../lib/conversation/api";
import {
  closedTitleField,
  titleFieldNotice,
  transitionTitleField,
  type TitleFieldEvent,
} from "../../lib/conversation/title-field";
import type { BufferController, FeatureModal } from "../../buffer/controller";
import { eventKey } from "../../buffer/keymap/notation";
import {
  cloudAvailable,
  cloudModelFallback,
  providerNotices,
} from "../settings/project-setting-values";

const heading = "会話の設定";
const inheritModel = "__inherit__";

type Choice = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  modelOverride: string | null;
  revision: number;
  projectDefaults?: boolean;
};

export function ConversationSettingsButton({
  store,
  controller,
  destination,
}: {
  store: ConversationStore;
  controller: BufferController;
  destination: string;
}) {
  const destinationId = useId();
  return (
    <button
      type="button"
      aria-label={heading}
      aria-describedby={destinationId}
      className="rounded border border-line px-2 py-1 hover:bg-ground"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={() => openConversationSettings(store, controller)}
    >
      <span className="@max-[28rem]:sr-only">
        <span id={destinationId}>{destination}</span> ·{" "}
      </span>
      {heading}
    </button>
  );
}

export function openConversationSettings(store: ConversationStore, controller: BufferController) {
  let dialog: HTMLElement | null = null;
  const close = () => controller.closeModal(modal);
  const modal: FeatureModal = {
    content: (
      <div
        className="absolute inset-0 z-20 flex items-start justify-center overflow-y-auto bg-ink/60 px-4 pt-[15vh]"
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <section
          role="dialog"
          aria-modal="true"
          aria-label={heading}
          tabIndex={-1}
          ref={(element) => {
            dialog = element;
            element?.focus();
          }}
          className="w-full max-w-[32rem] rounded-xl border border-line bg-surface shadow-lg outline-none"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-2">
            <h2 className="text-[15px] font-bold">{heading}</h2>
            <button type="button" className="px-2 py-1 text-sm text-accent" onClick={close}>
              閉じる
            </button>
          </div>
          <ConversationSettings store={store} />
        </section>
      </div>
    ),
    receiveKey(event) {
      if (event.isComposing) return;
      if (eventKey(event) === "<Esc>") {
        event.preventDefault();
        close();
      } else if (event.key === "Tab") {
        const controls = [
          ...(dialog?.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
            "input, button, select",
          ) ?? []),
        ].filter((control) => !control.disabled);
        if (!controls.length) return;
        const index = controls.findIndex((control) => control === document.activeElement);
        const step = event.shiftKey ? -1 : 1;
        const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0) : index + step;
        event.preventDefault();
        controls[(next + controls.length) % controls.length]!.focus();
      }
    },
  };
  controller.openModal(modal);
}

function modelCandidates(
  agent: Agent,
  provider: ApiProvider | null,
  models: { models: ModelInfo[] } | undefined,
  savedModel: string | null,
  savedProvider: ApiProvider | null,
): ModelInfo[] {
  if (agent === "claude" && (provider ?? "default") === "default") return [...claudeModelList];
  if (agent === "claude" && isCloudApiProvider(provider) && models === undefined) {
    const cloudSaved = savedProvider === provider ? savedModel : null;
    const fallback = cloudModelFallback(provider);
    return [
      fallback,
      ...(cloudSaved && cloudSaved !== fallback.id
        ? [{ id: cloudSaved, displayName: cloudSaved, isDefault: false, apiProvider: provider }]
        : []),
    ];
  }
  return models?.models ?? [];
}

export function ConversationSettings({ store }: { store: ConversationStore }) {
  const { data } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const conversation = data?.conversation;
  const revision = conversation?.agentRevision ?? 0;
  const active = choice?.revision === revision ? choice : null;
  const savedAgent = conversation?.agent ?? "claude";
  const savedProvider = effectiveApiProvider(savedAgent, conversation?.apiProvider ?? null);
  const savedModel = conversation?.modelOverride ?? null;
  const editable = data !== undefined && !conversation?.agentSwitchBlocked;
  const { data: project } = useSWR(
    editable && conversation && savedAgent === "codex"
      ? (["conversation-project", conversation.projectId] as const)
      : null,
    () => store.projectSettings(conversation!.projectId),
    { shouldRetryOnError: false },
  );
  const projectProvider: ApiProvider =
    project?.resolvedAgent === "claude" ? (project.resolvedApiProvider ?? "default") : "default";
  const selectedAgent = active?.agent ?? savedAgent;
  const selectedProvider =
    selectedAgent === "codex"
      ? null
      : active !== null
        ? active.projectDefaults
          ? projectProvider
          : active.apiProvider
        : savedProvider;
  const selectedModel =
    selectedAgent === "codex" ? null : active !== null ? active.modelOverride : savedModel;
  const {
    data: availability,
    error: availabilityError,
    mutate: refreshAvailability,
  } = useSWR(
    editable && conversation ? (["conversation-availability", conversation.id] as const) : null,
    () => store.models("claude"),
    { shouldRetryOnError: false },
  );
  const wantsModels =
    editable && selectedAgent === "claude" ? selectedProvider !== "default" : false;
  const {
    data: models,
    error: modelsError,
    mutate: refreshModels,
  } = useSWR(
    editable && conversation && (selectedAgent === "codex" || wantsModels)
      ? ([
          "conversation-models",
          conversation.id,
          selectedAgent,
          selectedProvider ?? "none",
        ] as const)
      : null,
    () => store.models(selectedAgent, selectedProvider ?? undefined),
    { shouldRetryOnError: false },
  );
  if (!data || !conversation) return null;
  const { agentSwitchBlocked } = conversation;
  const currentProvider = selectedProvider ?? "default";
  const cloudModelsLoaded = models !== undefined && !modelsError;
  const defaultMissing =
    selectedAgent === "claude" &&
    currentProvider === "ollama-cloud" &&
    cloudModelsLoaded &&
    !models!.models.some((model) => model.id === ollamaDefaultModel);
  const switchingToCloud =
    selectedAgent === "claude" &&
    isCloudApiProvider(currentProvider) &&
    savedProvider !== currentProvider;
  const currentDefaultModel = isCloudApiProvider(currentProvider)
    ? cloudDefaultModels[currentProvider]
    : null;
  const list = modelCandidates(selectedAgent, selectedProvider, models, savedModel, savedProvider);
  const modelInherits =
    selectedAgent === savedAgent &&
    effectiveApiProvider(selectedAgent, selectedProvider) === savedProvider;
  const inheritLabel = modelInherits
    ? conversation.inheritsProjectModel
      ? `プロジェクトに従う (${conversation.inheritedModel ?? defaultModelLabel(selectedAgent, selectedProvider)})`
      : `接続先の既定 (${conversation.inheritedModel ?? defaultModelLabel(selectedAgent, selectedProvider)})`
    : `接続先の既定 (${
        defaultModelFor(selectedAgent, selectedProvider) ??
        defaultModelLabel(selectedAgent, selectedProvider)
      })`;
  const modelOptions = list.map((model) => ({ value: model.id, label: model.displayName }));
  if (
    selectedModel !== null &&
    selectedModel !== currentDefaultModel &&
    !modelOptions.some((option) => option.value === selectedModel)
  )
    modelOptions.push({
      value: selectedModel,
      label: cloudModelsLoaded ? `${selectedModel} (新しい選択には使えません)` : selectedModel,
      ...(cloudModelsLoaded ? { disabled: true } : {}),
    });
  const effectiveModel = selectedModel ?? inheritModel;
  const different =
    selectedAgent !== savedAgent ||
    (selectedAgent === "claude" ? currentProvider : null) !==
      (savedAgent === "claude" ? savedProvider : null) ||
    (selectedAgent === "claude" ? selectedModel : null) !==
      (savedAgent === "claude" ? savedModel : null);
  const providerChanged =
    selectedAgent === savedAgent && selectedAgent === "claude" && currentProvider !== savedProvider;
  const defaultModelNeedsChoice =
    defaultMissing && (selectedModel === null || selectedModel === ollamaDefaultModel);
  const availabilityFailed = availabilityError !== undefined && availability === undefined;
  const disabled =
    !different ||
    saving ||
    (switchingToCloud &&
      isCloudApiProvider(currentProvider) &&
      !cloudAvailable(availability?.apiProviders, currentProvider)) ||
    (switchingToCloud && availabilityFailed) ||
    defaultModelNeedsChoice;
  const changeProvider = (provider: ApiProvider) => {
    setError(null);
    let modelOverride: string | null;
    if (selectedAgent === savedAgent && provider === savedProvider) modelOverride = savedModel;
    else if (provider === "default") modelOverride = null;
    else modelOverride = cloudDefaultModels[provider];
    setChoice({
      agent: selectedAgent,
      apiProvider: provider,
      modelOverride,
      revision,
    });
  };
  const save = async () => {
    if (disabled || agentSwitchBlocked) return;
    setSaving(true);
    setError(null);
    try {
      await store.switchAgent(
        selectedAgent,
        revision,
        selectedAgent === "claude" ? currentProvider : null,
        selectedAgent === "claude" ? selectedModel : null,
      );
    } catch (failure) {
      setChoice(null);
      setError(
        failure instanceof Error ? failure.message : "エージェントを切り替えられませんでした。",
      );
    } finally {
      setSaving(false);
    }
    void refreshAvailability().catch(() => {});
    void refreshModels().catch(() => {});
  };
  const modelLabel = (model: string | null) => {
    if (model !== null) return model;
    return conversation.resolvedModel ?? defaultModelLabel(selectedAgent, selectedProvider);
  };
  return (
    <div className="flex flex-col text-sm">
      <ConversationTitleField store={store} saved={conversation.title} />
      <form
        className="mx-auto w-full max-w-[32rem] px-4 py-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h3 className="text-[12px] font-bold text-muted">AI の設定</h3>
        <div className="mt-2 space-y-3">
          <div>
            <label htmlFor="conversation-agent" className="mb-1 block text-[13px] font-bold">
              エージェント
            </label>
            {agentSwitchBlocked ? (
              <span id="conversation-agent" className="min-h-11 py-2 text-[14px]">
                {agentNames[selectedAgent]}
              </span>
            ) : (
              <select
                id="conversation-agent"
                className="h-11 w-full rounded-lg border border-line bg-ground px-3 text-[14px] disabled:opacity-60"
                value={selectedAgent}
                disabled={saving}
                onChange={(event) => {
                  setError(null);
                  const agent = agentSchema.parse(event.currentTarget.value);
                  if (agent === savedAgent) {
                    setChoice(null);
                    return;
                  }
                  const fromCodexToClaude = agent === "claude" && savedAgent === "codex";
                  setChoice({
                    agent,
                    apiProvider:
                      agent === "claude"
                        ? fromCodexToClaude && project === undefined
                          ? "default"
                          : fromCodexToClaude
                            ? projectProvider
                            : "default"
                        : null,
                    modelOverride: null,
                    revision,
                    ...(fromCodexToClaude && project === undefined
                      ? { projectDefaults: true }
                      : {}),
                  });
                }}
              >
                {agentSchema.options.map((value) => (
                  <option key={value} value={value}>
                    {agentNames[value]}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div>
            <label htmlFor="conversation-provider" className="mb-1 block text-[13px] font-bold">
              API プロバイダー
            </label>
            {selectedAgent === "claude" && !agentSwitchBlocked ? (
              <select
                id="conversation-provider"
                className="h-11 w-full rounded-lg border border-line bg-ground px-3 text-[14px] disabled:opacity-60"
                value={currentProvider}
                disabled={saving || (availabilityFailed && switchingToCloud)}
                onChange={(event) => {
                  changeProvider(apiProviderSchema.parse(event.currentTarget.value));
                }}
              >
                <option value="default">{providerName("claude", "default")}</option>
                {(["ollama-cloud", "fireworks"] as const).map((id) => (
                  <option
                    key={id}
                    value={id}
                    disabled={
                      !cloudAvailable(availability?.apiProviders, id) && savedProvider !== id
                    }
                  >
                    {providerName("claude", id)}
                  </option>
                ))}
              </select>
            ) : (
              <span id="conversation-provider" className="min-h-11 py-2 text-[14px]">
                {providerName(selectedAgent, selectedProvider)}
              </span>
            )}
            {selectedAgent === "claude" && !agentSwitchBlocked
              ? providerNotices(availability?.apiProviders, availabilityFailed).map((notice) => (
                  <p key={notice} className="mt-1 text-wait">
                    {notice}
                  </p>
                ))
              : null}
          </div>
          {selectedAgent === "claude" ? (
            <div>
              <label htmlFor="conversation-model" className="mb-1 block text-[13px] font-bold">
                モデル
              </label>
              {agentSwitchBlocked ? (
                <span
                  id="conversation-model"
                  className="min-h-11 py-2 text-[14px] [overflow-wrap:anywhere]"
                >
                  {modelLabel(selectedModel)}
                </span>
              ) : (
                <select
                  id="conversation-model"
                  className="h-11 w-full rounded-lg border border-line bg-ground px-3 text-[14px] disabled:opacity-60"
                  value={effectiveModel}
                  disabled={
                    saving || (wantsModels && modelsError !== undefined && switchingToCloud)
                  }
                  onChange={(event) => {
                    setError(null);
                    const value = event.currentTarget.value;
                    setChoice({
                      agent: selectedAgent,
                      apiProvider: currentProvider,
                      modelOverride: value === inheritModel ? null : value,
                      revision,
                    });
                  }}
                >
                  {defaultModelNeedsChoice ? (
                    <option value="" disabled>
                      モデルを選んでください
                    </option>
                  ) : null}
                  <option value={inheritModel}>{inheritLabel}</option>
                  {modelOptions.map((option) => (
                    <option
                      key={option.value}
                      value={option.value}
                      disabled={"disabled" in option && option.disabled === true}
                    >
                      {option.label}
                    </option>
                  ))}
                </select>
              )}
              {selectedModel !== null && selectedModel.length > 20 && !agentSwitchBlocked ? (
                <p className="mt-1 text-[12px] leading-5 text-muted [overflow-wrap:anywhere]">
                  {selectedModel}
                </p>
              ) : null}
              {selectedAgent === "claude" &&
              !agentSwitchBlocked &&
              currentProvider === "ollama-cloud" &&
              defaultModelNeedsChoice ? (
                <p className="mt-1 text-wait">
                  既定のモデルを利用できません。別のモデルを選んでください。
                </p>
              ) : null}
              {selectedAgent === "claude" &&
              !agentSwitchBlocked &&
              modelsError !== undefined &&
              isCloudApiProvider(currentProvider) ? (
                <>
                  <p className="mt-1 text-wait">
                    {providerName("claude", currentProvider)} のモデルの一覧を読み込めませんでした:{" "}
                    {modelsError instanceof Error ? modelsError.message : "取得できませんでした"}
                  </p>
                  <p className="mt-1 text-wait">設定を開き直すと読み込み直します。</p>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
        {agentSwitchBlocked ? (
          <p className="mt-3 text-[13px] text-muted">{agentSwitchBlocked}</p>
        ) : (
          <>
            {different && selectedAgent !== savedAgent ? (
              <div className="mt-3 space-y-1 text-[13px] leading-5 text-muted">
                <p>次の指示から、選んだエージェントを使います。会話の履歴と作業場所は残ります。</p>
                <p>
                  あなたと AI の直近の発言を、テキストで合計{" "}
                  {agentHandoffLimit.toLocaleString("ja-JP")} 文字まで自動で引き継ぎます。新しい AI
                  は必要に応じて、この会話の古い発言も検索できます。
                </p>
                {data.agentSwitchPreview?.handoff ? <p>{agentFirstPromptMessage}</p> : null}
              </div>
            ) : different && providerChanged ? (
              <p className="mt-3 text-[13px] leading-5 text-muted">
                {isCloudApiProvider(currentProvider)
                  ? `次の指示と一緒に、これまでの発言やツールの結果も ${providerName("claude", currentProvider)} に送ります。`
                  : "次の指示と一緒に、これまでの発言やツールの結果もデフォルトの接続先に送ります。"}
              </p>
            ) : null}
            {different && data.agentSwitchPreview?.discardsAnswers ? (
              <p className="mt-3 text-[13px] leading-5 text-muted">
                未回答の質問は履歴に残ります。書きかけの回答は破棄します。
              </p>
            ) : null}
            <button
              type="submit"
              disabled={disabled}
              className="mt-4 h-11 w-full rounded-md bg-accent text-[14px] font-bold text-surface disabled:cursor-default disabled:bg-raised disabled:text-muted"
            >
              {saving ? "切り替え中…" : "切り替える"}
            </button>
          </>
        )}
        {error ? (
          <p role="alert" className="mt-3 text-wait">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}

function ConversationTitleField({ store, saved }: { store: ConversationStore; saved: string }) {
  const [field, setField] = useState(
    () => transitionTitleField(closedTitleField, { type: "open", saved }).state,
  );
  const input = useRef<HTMLInputElement>(null);
  if (field.kind !== "closed" && field.saved !== saved)
    setField(transitionTitleField(field, { type: "update", saved }).state);
  if (field.kind === "closed") return null;
  const dispatch = (event: TitleFieldEvent) =>
    setField((current) => transitionTitleField(current, event).state);
  const submittable = transitionTitleField(field, { type: "submit" }).effects.length > 0;
  const submit = () => {
    const { state, effects } = transitionTitleField(field, { type: "submit" });
    setField(state);
    if (effects.length) input.current?.focus();
    for (const effect of effects)
      store.renameTitle(effect.title).then(
        (title) => dispatch({ type: "response", saved: title }),
        (failure: unknown) =>
          dispatch({
            type: "failure",
            message:
              failure instanceof ConversationApiError && failure.code !== "network_error"
                ? failure.message
                : null,
          }),
      );
  };
  const notice = titleFieldNotice(field);
  return (
    <form
      className="mx-auto w-full max-w-[32rem] space-y-1 border-b border-line px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor="conversation-title" className="block text-[13px] font-bold">
        題名
      </label>
      <div className="flex gap-2">
        <input
          data-1p-ignore=""
          ref={input}
          id="conversation-title"
          value={field.text}
          readOnly={field.kind === "saving"}
          aria-describedby={notice ? "conversation-title-notice" : undefined}
          className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-ground px-3 text-[15px] read-only:opacity-60"
          onChange={(event) => dispatch({ type: "input", text: event.currentTarget.value })}
        />
        <button
          type="submit"
          disabled={!submittable}
          className="h-11 shrink-0 rounded-md border border-line bg-surface px-4 text-[14px] font-bold text-accent disabled:cursor-default disabled:border-transparent disabled:bg-raised disabled:text-muted"
        >
          変える
        </button>
      </div>
      {notice ? (
        <p id="conversation-title-notice" role="alert" className="text-[13px] text-wait">
          {notice}
        </p>
      ) : null}
    </form>
  );
}
