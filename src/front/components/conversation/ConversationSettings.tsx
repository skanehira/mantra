import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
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
import type { Snapshot } from "../../lib/conversation/types";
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
const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

type Choice = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  modelOverride: string | null;
  revision: number;
  projectDefaults?: boolean;
};

type SelectField = "agent" | "provider" | "model";
type SelectOption = { value: string; label: string; disabled?: boolean };
type SelectFieldDef = {
  id: string;
  label: string;
  value: string;
  valueLabel: string;
  options: SelectOption[];
  disabled: boolean;
};
type SettingsDialogBridge = {
  onClose: () => void;
  keyHandler: { current: ((event: KeyboardEvent) => void) | null };
  dismissOutside: { current: ((target: EventTarget | null) => void) | null };
};
const targetOrderJk = ["change-title", "agent", "provider", "model", "switch"] as const;
const targetOrderTab = [
  "close",
  "title",
  "change-title",
  "agent",
  "provider",
  "model",
  "switch",
] as const;
type SettingsTarget = (typeof targetOrderTab)[number];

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

const focusDialog = (element: HTMLElement | null) => element?.focus();

export function openConversationSettings(store: ConversationStore, controller: BufferController) {
  const close = () => controller.closeModal(modal);
  const keyHandler: SettingsDialogBridge["keyHandler"] = { current: null };
  const dismissOutside: SettingsDialogBridge["dismissOutside"] = { current: null };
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
          ref={focusDialog}
          onClickCapture={(event) => dismissOutside.current?.(event.target)}
          className="@container w-full max-w-[32rem] rounded-xl border border-line bg-surface shadow-lg outline-none"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2">
            <h2 className="text-[15px] font-bold">{heading}</h2>
            <span className="flex items-center gap-3 text-[12px] font-normal text-muted @max-[26rem]:hidden">
              <span>
                <span className="font-mono text-ink">j / k</span> 移動
              </span>
              <span>
                <span className="font-mono text-ink">Enter</span> 決める
              </span>
              <span>
                <span className="font-mono text-ink">Esc</span> 閉じる
              </span>
            </span>
            <button
              type="button"
              data-settings-target="close"
              className={`px-2 py-1 text-sm text-accent ${focusRing}`}
              onClick={close}
            >
              閉じる
            </button>
          </div>
          <ConversationSettings
            store={store}
            dialog={{ onClose: close, keyHandler, dismissOutside }}
          />
        </section>
      </div>
    ),
    receiveKey(event) {
      keyHandler.current?.(event);
    },
  };
  controller.openModal(modal);
}

function ensureMenuVisible(option: HTMLElement, select: HTMLElement | null) {
  const menu = option.closest<HTMLElement>('[role="menu"]');
  if (menu) {
    const menuBox = menu.getBoundingClientRect();
    const optionBox = option.getBoundingClientRect();
    if (optionBox.top < menuBox.top) menu.scrollTop -= menuBox.top - optionBox.top;
    else if (optionBox.bottom > menuBox.bottom) menu.scrollTop += optionBox.bottom - menuBox.bottom;
  }
  let scroller = select?.parentElement ?? option.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY))
    scroller = scroller.parentElement;
  if (!scroller) return;
  const view = scroller.getBoundingClientRect();
  const optionBox = option.getBoundingClientRect();
  const selectBox = select?.getBoundingClientRect();
  let delta = 0;
  if (optionBox.bottom > view.bottom) delta = optionBox.bottom - view.bottom;
  if (optionBox.top - delta < view.top) delta = optionBox.top - view.top;
  if (selectBox) {
    if (selectBox.top - delta < view.top) delta = selectBox.top - view.top;
    if (selectBox.bottom - delta > view.bottom) delta = selectBox.bottom - view.bottom;
  }
  if (delta !== 0) scroller.scrollTop += delta;
}

function SettingsSelect({
  field,
  id,
  label,
  valueLabel,
  options,
  current,
  open,
  disabled,
  onToggle,
  onChoose,
  containerRef,
}: {
  field: SelectField;
  id: string;
  label: string;
  valueLabel: string;
  options: readonly SelectOption[];
  current: string;
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  onChoose: (value: string) => void;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="relative" ref={containerRef} data-settings-select={field}>
      <button
        type="button"
        id={id}
        data-settings-target={field}
        aria-label={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={onToggle}
        className={`flex h-11 w-full items-center justify-between rounded-lg border border-line bg-ground px-3 text-left text-[14px] disabled:opacity-60 ${focusRing}`}
      >
        <span className="min-w-0 truncate">{valueLabel}</span>
        <span aria-hidden="true" className="ml-2 shrink-0 text-muted">
          ⌄
        </span>
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={`${label}の選択肢`}
          className="absolute z-10 mt-1 max-h-[min(38vh,190px)] w-full overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-[0_5px_16px_#141f471c]"
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              value={option.value}
              aria-checked={current === option.value}
              disabled={option.disabled === true}
              onClick={() => onChoose(option.value)}
              className={`flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-[14px] focus:bg-[#edf0ff] focus:outline-none disabled:opacity-50 ${
                current === option.value ? "font-bold text-accent" : ""
              }`}
            >
              <span aria-hidden="true" className="w-4 shrink-0 text-center">
                {current === option.value ? "✓" : ""}
              </span>
              <span className="min-w-0">{option.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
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

export function ConversationSettings({
  store,
  dialog,
}: {
  store: ConversationStore;
  dialog?: SettingsDialogBridge;
}) {
  const { data } = useSyncExternalStore(store.subscribe, store.snapshot);
  if (!data) return null;
  return <ConversationSettingsBody store={store} dialog={dialog} data={data} />;
}

function ConversationSettingsBody({
  store,
  dialog,
  data,
}: {
  store: ConversationStore;
  dialog?: SettingsDialogBridge;
  data: Snapshot;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ field: SelectField; focused: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const agentContainer = useRef<HTMLDivElement>(null);
  const providerContainer = useRef<HTMLDivElement>(null);
  const modelContainer = useRef<HTMLDivElement>(null);
  const conversation = data.conversation;
  const revision = conversation.agentRevision ?? 0;
  const active = choice?.revision === revision ? choice : null;
  const savedAgent = conversation.agent ?? "claude";
  const savedProvider = effectiveApiProvider(savedAgent, conversation.apiProvider ?? null);
  const savedModel = conversation.modelOverride ?? null;
  const editable = !conversation.agentSwitchBlocked;
  const { data: project } = useSWR(
    editable && savedAgent === "codex"
      ? (["conversation-project", conversation.projectId] as const)
      : null,
    () => store.projectSettings(conversation.projectId),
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
    editable ? (["conversation-availability", conversation.id] as const) : null,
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
    editable && (selectedAgent === "codex" || wantsModels)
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

  const selectFields: Record<SelectField, SelectFieldDef | null> = {
    agent: agentSwitchBlocked
      ? null
      : {
          id: "conversation-agent",
          label: "エージェント",
          value: selectedAgent,
          valueLabel: agentNames[selectedAgent],
          options: agentSchema.options.map((value) => ({ value, label: agentNames[value] })),
          disabled: saving,
        },
    provider:
      selectedAgent === "claude" && !agentSwitchBlocked
        ? {
            id: "conversation-provider",
            label: "API プロバイダー",
            value: currentProvider,
            valueLabel: providerName("claude", currentProvider),
            options: [
              { value: "default", label: providerName("claude", "default") },
              ...(["ollama-cloud", "fireworks"] as const).map((id) => ({
                value: id,
                label: providerName("claude", id),
                disabled: !cloudAvailable(availability?.apiProviders, id) && savedProvider !== id,
              })),
            ],
            disabled: saving || (availabilityFailed && switchingToCloud),
          }
        : null,
    model:
      selectedAgent === "claude" && !agentSwitchBlocked
        ? {
            id: "conversation-model",
            label: "モデル",
            value: effectiveModel,
            valueLabel:
              effectiveModel === inheritModel
                ? inheritLabel
                : (modelOptions.find((option) => option.value === effectiveModel)?.label ??
                  effectiveModel),
            options: [
              { value: inheritModel, label: inheritLabel },
              ...modelOptions.map((option) => ({
                value: option.value,
                label: option.label,
                disabled: "disabled" in option && option.disabled === true,
              })),
            ],
            disabled: saving,
          }
        : null,
  };
  const containerFor = (field: SelectField): RefObject<HTMLDivElement | null> =>
    field === "agent" ? agentContainer : field === "provider" ? providerContainer : modelContainer;
  const dialogElement = () => rootRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
  const targetElement = (target: SettingsTarget) =>
    dialogElement()?.querySelector<HTMLElement>(`[data-settings-target="${target}"]`) ?? null;
  const isEnabled = (element: HTMLElement | null): element is HTMLElement =>
    element !== null && !(element as HTMLButtonElement).disabled;
  const enabledTargets = (order: readonly SettingsTarget[]) =>
    order.flatMap((id) => {
      const element = targetElement(id);
      return isEnabled(element) ? [{ id, element }] : [];
    });
  const focusElement = (element: HTMLElement | null) => {
    if (!element) return;
    element.focus();
    element.scrollIntoView?.({ block: "nearest" });
  };
  const activeTarget = (): SettingsTarget | null => {
    const activeElement = document.activeElement;
    for (const id of targetOrderTab) {
      const element = targetElement(id);
      if (element && element === activeElement) return id;
    }
    return null;
  };
  const openMenu = (field: SelectField) => {
    const def = selectFields[field];
    if (!def || def.disabled) return;
    const enabled = def.options.filter((option) => !option.disabled);
    if (!enabled.length) return;
    const focused = enabled.some((option) => option.value === def.value)
      ? def.value
      : enabled[0]!.value;
    setMenu({ field, focused });
  };
  const toggleMenu = (field: SelectField) => {
    if (menu?.field === field) setMenu(null);
    else openMenu(field);
  };
  const applySelection = (field: SelectField, value: string) => {
    setError(null);
    if (field === "agent") {
      const agent = agentSchema.parse(value);
      if (agent === selectedAgent) return;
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
        ...(fromCodexToClaude && project === undefined ? { projectDefaults: true } : {}),
      });
      return;
    }
    if (field === "provider") {
      const provider = apiProviderSchema.parse(value);
      if (provider === currentProvider) return;
      changeProvider(provider);
      return;
    }
    if (value === effectiveModel) return;
    setChoice({
      agent: selectedAgent,
      apiProvider: currentProvider,
      modelOverride: value === inheritModel ? null : value,
      revision,
    });
  };
  const choose = (field: SelectField, value: string) => {
    setMenu(null);
    applySelection(field, value);
    focusElement(targetElement(field));
  };
  const closeMenuFocusSelect = (field: SelectField) => {
    setMenu(null);
    focusElement(targetElement(field));
  };
  const moveCandidate = (field: SelectField, step: number) => {
    const def = selectFields[field];
    if (!def || !menu) return;
    const enabled = def.options.filter((option) => !option.disabled);
    if (!enabled.length) return;
    const index = enabled.findIndex((option) => option.value === menu.focused);
    const next =
      index < 0
        ? step > 0
          ? 0
          : enabled.length - 1
        : Math.max(0, Math.min(enabled.length - 1, index + step));
    if (enabled[next]!.value !== menu.focused) setMenu({ field, focused: enabled[next]!.value });
  };
  const chooseFocused = (field: SelectField) => {
    const def = selectFields[field];
    if (!def || !menu) return;
    const option = def.options.find((item) => item.value === menu.focused && !item.disabled);
    if (!option) return;
    setMenu(null);
    applySelection(field, option.value);
    focusElement(targetElement(field));
  };
  const moveJk = (from: SettingsTarget | null, step: number) => {
    const targets = enabledTargets(targetOrderJk);
    if (!targets.length) return;
    if (from === null || from === "close") {
      focusElement((step > 0 ? targets[0] : targets[targets.length - 1])!.element);
      return;
    }
    const index = targets.findIndex((target) => target.id === from);
    if (index < 0) {
      focusElement((step > 0 ? targets[0] : targets[targets.length - 1])!.element);
      return;
    }
    const next = Math.max(0, Math.min(targets.length - 1, index + step));
    focusElement(targets[next]!.element);
  };
  const moveTab = (from: SettingsTarget | null, step: number) => {
    const targets = enabledTargets(targetOrderTab);
    if (!targets.length) return;
    const index = from === null ? -1 : targets.findIndex((target) => target.id === from);
    if (index < 0) {
      focusElement((step > 0 ? targets[0] : targets[targets.length - 1])!.element);
      return;
    }
    const next = (index + step + targets.length) % targets.length;
    focusElement(targets[next]!.element);
  };
  const activateTarget = (target: SettingsTarget) => {
    if (target === "close") {
      dialog?.onClose();
      return;
    }
    if (target === "change-title" || target === "switch") {
      targetElement(target)?.click();
      return;
    }
    if (target === "agent" || target === "provider" || target === "model") openMenu(target);
  };
  function handleKey(event: KeyboardEvent) {
    if (event.isComposing) return;
    const key = eventKey(event);
    if (key === null) return;
    const activeElement = document.activeElement;
    if (menu) {
      if (key === "j" || key === "<Down>" || key === "k" || key === "<Up>") {
        event.preventDefault();
        moveCandidate(menu.field, key === "j" || key === "<Down>" ? 1 : -1);
        return;
      }
      if (key === "<CR>") {
        event.preventDefault();
        chooseFocused(menu.field);
        return;
      }
      if (key === "<Esc>") {
        event.preventDefault();
        closeMenuFocusSelect(menu.field);
        return;
      }
      if (key === "<Tab>" || key === "<S-Tab>") {
        event.preventDefault();
        const field = menu.field;
        setMenu(null);
        moveTab(field, key === "<Tab>" ? 1 : -1);
        return;
      }
      event.preventDefault();
      return;
    }
    const titleElement = targetElement("title");
    if (titleElement && activeElement === titleElement) {
      if (key === "<Esc>") {
        event.preventDefault();
        dialog?.onClose();
        return;
      }
      if (key === "<Tab>" || key === "<S-Tab>") {
        event.preventDefault();
        moveTab("title", key === "<Tab>" ? 1 : -1);
        return;
      }
      return;
    }
    const active = activeTarget();
    if (key === "j" || key === "<Down>" || key === "k" || key === "<Up>") {
      event.preventDefault();
      moveJk(active, key === "j" || key === "<Down>" ? 1 : -1);
      return;
    }
    if (key === "<CR>") {
      event.preventDefault();
      if (active !== null && active !== "title") activateTarget(active);
      return;
    }
    if (key === "<Esc>") {
      event.preventDefault();
      dialog?.onClose();
      return;
    }
    if (key === "<Tab>" || key === "<S-Tab>") {
      event.preventDefault();
      moveTab(active, key === "<Tab>" ? 1 : -1);
      return;
    }
    event.preventDefault();
  }
  const dismissOutside = (target: EventTarget | null) => {
    setMenu((current) => {
      if (!current) return current;
      const container = containerFor(current.field).current;
      if (target instanceof Node && container?.contains(target)) return current;
      return null;
    });
  };
  useLayoutEffect(() => {
    if (!dialog) return;
    dialog.keyHandler.current = handleKey;
    dialog.dismissOutside.current = dismissOutside;
    return () => {
      dialog.keyHandler.current = null;
      dialog.dismissOutside.current = null;
    };
  });
  useLayoutEffect(() => {
    if (!menu) return;
    const def = selectFields[menu.field];
    if (!def || def.disabled) {
      setMenu(null);
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement.getAttribute("role") === "menuitemradio"
      )
        document.activeElement.blur();
      return;
    }
    const enabled = def.options.filter((option) => !option.disabled);
    if (!enabled.length) {
      setMenu(null);
      focusElement(targetElement(menu.field));
      return;
    }
    if (!enabled.some((option) => option.value === menu.focused)) {
      const next = enabled.find((option) => option.value === def.value) ?? enabled[0]!;
      setMenu({ field: menu.field, focused: next.value });
      return;
    }
    const container = containerFor(menu.field).current;
    const option = Array.from(
      container?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
    ).find((element) => element.value === menu.focused && !element.disabled);
    if (!option) return;
    if (document.activeElement !== option) {
      option.focus();
      ensureMenuVisible(option, targetElement(menu.field));
    }
  });

  const agentField = selectFields.agent;
  const providerField = selectFields.provider;
  const modelField = selectFields.model;
  return (
    <div
      className="flex flex-col text-sm"
      ref={rootRef}
      onClickCapture={dialog ? undefined : (event) => dismissOutside(event.target)}
    >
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
            {agentField ? (
              <SettingsSelect
                field="agent"
                id={agentField.id}
                label={agentField.label}
                valueLabel={agentField.valueLabel}
                options={agentField.options}
                current={agentField.value}
                open={menu?.field === "agent"}
                disabled={agentField.disabled}
                onToggle={() => toggleMenu("agent")}
                onChoose={(value) => choose("agent", value)}
                containerRef={agentContainer}
              />
            ) : (
              <span id="conversation-agent" className="min-h-11 py-2 text-[14px]">
                {agentNames[selectedAgent]}
              </span>
            )}
          </div>
          <div>
            <label htmlFor="conversation-provider" className="mb-1 block text-[13px] font-bold">
              API プロバイダー
            </label>
            {providerField ? (
              <SettingsSelect
                field="provider"
                id={providerField.id}
                label={providerField.label}
                valueLabel={providerField.valueLabel}
                options={providerField.options}
                current={providerField.value}
                open={menu?.field === "provider"}
                disabled={providerField.disabled}
                onToggle={() => toggleMenu("provider")}
                onChoose={(value) => choose("provider", value)}
                containerRef={providerContainer}
              />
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
              {modelField ? (
                <SettingsSelect
                  field="model"
                  id={modelField.id}
                  label={modelField.label}
                  valueLabel={modelField.valueLabel}
                  options={modelField.options}
                  current={modelField.value}
                  open={menu?.field === "model"}
                  disabled={modelField.disabled}
                  onToggle={() => toggleMenu("model")}
                  onChoose={(value) => choose("model", value)}
                  containerRef={modelContainer}
                />
              ) : (
                <span
                  id="conversation-model"
                  className="min-h-11 py-2 text-[14px] [overflow-wrap:anywhere]"
                >
                  {modelLabel(selectedModel)}
                </span>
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
              data-settings-target="switch"
              disabled={disabled}
              className={`mt-4 h-11 w-full rounded-md bg-accent text-[14px] font-bold text-surface disabled:cursor-default disabled:bg-raised disabled:text-muted ${focusRing}`}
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
          data-settings-target="title"
          value={field.text}
          readOnly={field.kind === "saving"}
          aria-describedby={notice ? "conversation-title-notice" : undefined}
          className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-ground px-3 text-[15px] read-only:opacity-60"
          onChange={(event) => dispatch({ type: "input", text: event.currentTarget.value })}
        />
        <button
          type="submit"
          data-settings-target="change-title"
          disabled={!submittable}
          className={`h-11 shrink-0 rounded-md border border-line bg-surface px-4 text-[14px] font-bold text-accent disabled:cursor-default disabled:border-transparent disabled:bg-raised disabled:text-muted ${focusRing}`}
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
