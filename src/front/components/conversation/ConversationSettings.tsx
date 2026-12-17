import { useId, useRef, useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import {
  agentNames,
  agentSchema,
  defaultProvider,
  dshUnavailable,
  apiProviderSchema,
  providerName,
  providerOptions,
  providerUnavailable,
  type ApiProvider,
  type Agent,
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

const heading = "会話の設定";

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
          className="w-full max-w-[32rem] rounded-lg border border-line bg-surface shadow-lg outline-none"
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

export function ConversationSettings({ store }: { store: ConversationStore }) {
  const { data } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [choice, setChoice] = useState<{
    agent: Agent;
    revision: number;
    apiProvider?: ApiProvider;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = choice?.revision === (data?.conversation.agentRevision ?? 0) ? choice : null;
  const selected = active?.agent ?? data?.conversation.agent ?? "claude";
  const editable = data && !data.conversation.agentSwitchBlocked;
  const { data: dshReady, error: readyError } = useSWR(
    editable ? ["dsh-ready", store.dshReady] : null,
    store.dshReady,
    {
      shouldRetryOnError: false,
    },
  );
  const ready = dshReady === true && !readyError;
  const {
    data: models,
    error: modelError,
    isLoading,
  } = useSWR(
    editable && selected === "dsh" && ready ? ["dsh-models", store.dshModels] : null,
    store.dshModels,
    { shouldRetryOnError: false },
  );
  if (!data) return null;
  const { agent, agentSwitchBlocked } = data.conversation;
  const revision = data.conversation.agentRevision ?? 0;
  const providers = modelError ? undefined : models?.apiProviders;
  const options = providerOptions(providers);
  const provider =
    selected === "dsh"
      ? (active?.apiProvider ??
        (agent === "dsh" ? data.conversation.apiProvider : null) ??
        defaultProvider(providers))
      : null;
  const different = selected !== agent || provider !== data.conversation.apiProvider;
  const disabled =
    !different ||
    saving ||
    (selected === "dsh" &&
      (!ready || isLoading || options.some((o) => o.value === provider && o.disabled)));
  const save = async () => {
    if (disabled || agentSwitchBlocked) return;
    setSaving(true);
    setError(null);
    try {
      await store.switchAgent(selected, revision, provider);
    } catch (failure) {
      setChoice(null);
      setError(
        failure instanceof Error ? failure.message : "エージェントを切り替えられませんでした。",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col text-sm">
      <ConversationTitleField store={store} saved={data.conversation.title} />
      <form
        className="flex flex-col gap-3 px-4 py-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="conversation-agent" className="font-bold">
            エージェント
          </label>
          {agentSwitchBlocked ? (
            <span id="conversation-agent">{agentNames[agent]}</span>
          ) : (
            <select
              id="conversation-agent"
              className="min-h-11 min-w-32 rounded-md border border-line bg-ground px-2 disabled:opacity-60"
              value={selected}
              disabled={saving}
              onChange={(event) => {
                setError(null);
                setChoice({ agent: agentSchema.parse(event.currentTarget.value), revision });
              }}
            >
              {agentSchema.options.map((value) => (
                <option key={value} value={value} disabled={value === "dsh" && !ready}>
                  {agentNames[value]}
                </option>
              ))}
            </select>
          )}
        </div>
        {editable && readyError ? (
          <p role="alert" className="text-wait">
            {readyError instanceof ConversationApiError
              ? readyError.message
              : "DeepSeek Harness の置き場所を確認できませんでした。"}
          </p>
        ) : editable && !ready ? (
          <p className="text-muted">
            {dshReady === false ? dshUnavailable : "DeepSeek Harness の置き場所を確認しています…"}
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="conversation-provider" className="font-bold">
            API プロバイダー
          </label>
          {selected === "dsh" && !agentSwitchBlocked ? (
            <select
              id="conversation-provider"
              className="min-h-11 min-w-0 max-w-[60%] rounded-md border border-line bg-ground px-2 disabled:opacity-60"
              value={provider ?? ""}
              disabled={saving || !ready || isLoading}
              onChange={(event) => {
                setError(null);
                setChoice({
                  agent: selected,
                  apiProvider: apiProviderSchema.parse(event.currentTarget.value),
                  revision,
                });
              }}
            >
              {options.map((option) => (
                <option key={option.value} value={option.value} disabled={option.disabled}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : (
            <span id="conversation-provider">{providerName(selected, provider)}</span>
          )}
        </div>
        {selected === "dsh" && !agentSwitchBlocked
          ? options
              .filter((o) => o.disabled)
              .map((o) => (
                <p key={o.value} className="text-wait">
                  {providerUnavailable(o.value)}
                </p>
              ))
          : null}
        {agentSwitchBlocked ? (
          <p className="text-muted">{agentSwitchBlocked}</p>
        ) : (
          <>
            {different && selected === agent ? (
              <p className="text-muted">
                次の指示から、選んだ接続先を使います。AI は同じ会話の文脈のまま続けます。
              </p>
            ) : different ? (
              <div className="space-y-2 leading-relaxed text-muted">
                <p>次の指示から、選んだエージェントを使います。会話の履歴と作業場所は残ります。</p>
                <p>
                  あなたと AI の直近の発言を、テキストで合計{" "}
                  {agentHandoffLimit.toLocaleString("ja-JP")} 文字まで自動で引き継ぎます。新しい AI
                  は必要に応じて、この会話の古い発言も検索できます。
                </p>
                {data.agentSwitchPreview?.handoff ? <p>{agentFirstPromptMessage}</p> : null}
              </div>
            ) : null}
            {different && data.agentSwitchPreview?.discardsAnswers ? (
              <p className="text-muted">
                未回答の質問は履歴に残ります。書きかけの回答は破棄します。
              </p>
            ) : null}
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={disabled}
                className="min-h-11 rounded-md bg-accent px-4 font-bold text-surface disabled:cursor-default disabled:opacity-50"
              >
                {saving ? "切り替え中…" : "切り替える"}
              </button>
            </div>
          </>
        )}
        {error ? (
          <p role="alert" className="text-wait">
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
      className="flex flex-col gap-1 border-b border-line px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor="conversation-title" className="font-bold">
        題名
      </label>
      <div className="flex gap-2">
        <input
          ref={input}
          id="conversation-title"
          value={field.text}
          readOnly={field.kind === "saving"}
          aria-describedby={notice ? "conversation-title-notice" : undefined}
          className="min-h-11 min-w-0 flex-1 rounded-md border border-line bg-ground px-2 read-only:opacity-60"
          onChange={(event) => dispatch({ type: "input", text: event.currentTarget.value })}
        />
        <button
          type="submit"
          disabled={!submittable}
          className="min-h-11 rounded-md bg-accent px-4 font-bold text-surface disabled:cursor-default disabled:opacity-50"
        >
          変える
        </button>
      </div>
      {notice ? (
        <p id="conversation-title-notice" role="alert" className="text-wait">
          {notice}
        </p>
      ) : null}
    </form>
  );
}
