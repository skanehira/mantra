import { err, ok } from "neverthrow";
import { unavailableRunnerError } from "../../../../shared/ipc";
import { emptyConversationStatusLine } from "../../../../shared/status-line";
import { capHandoff, hasHandoffMessage } from "../../../../shared/conversation/agent-handoff";
import type { Conversation } from "../../../../shared/conversation/store";
import {
  apiProviderKeyMissingMessage,
  apiProviderNames,
  claudeModels,
  cloudDefaultModels,
  effectiveApiProvider,
  isCloudApiProvider,
  modelIdSchema,
  type ApiProvider,
  type Agent,
} from "../../../../shared/agent";
import {
  agentFirstPromptMessage,
  agentSwitchEnded,
  staleAgentMessage,
} from "../../../../shared/conversation/agent-switch";
import { type ConversationRuntime } from "./runtime";
import { conflict, InputRefused } from "../../../../shared/conversation/operation";

function validateModelChoice(
  agent: Agent,
  apiProvider: ApiProvider | null,
  modelOverride: string | null,
): string | null {
  if (agent === "codex") {
    if (apiProvider !== null)
      return "エージェントと API プロバイダーの組み合わせを確認してください。";
    if (modelOverride !== null) return "Codex では個別のモデルを指定できません。";
    return null;
  }
  if (apiProvider !== "default" && !isCloudApiProvider(apiProvider))
    return "エージェントと API プロバイダーの組み合わせを確認してください。";
  if (modelOverride === null) return null;
  if (apiProvider === "default") {
    return (claudeModels as readonly string[]).includes(modelOverride)
      ? null
      : "モデルは opus、sonnet、haiku、または未指定を表す null から選んでください。";
  }
  return modelIdSchema.safeParse(modelOverride).success
    ? null
    : `${apiProviderNames[apiProvider]} のモデルの ID は英数字、ピリオド、アンダースコア、コロン、ハイフンで 1〜100 字にしてください。`;
}

export function switchAgent(
  this: ConversationRuntime,
  id: string,
  agent: Agent,
  expectedRevision: number,
  cancelled: () => boolean,
  apiProvider: ApiProvider | null = null,
  modelOverride: string | null = null,
) {
  return this.serial(
    id,
    async () => {
      const read = () => {
        if (cancelled()) throw new InputRefused(unavailableRunnerError);
        const conversation = this.store.get(id);
        if (!conversation)
          throw new InputRefused({ code: "not_found", message: "会話が見つかりません。" });
        const revision = this.store.agentRevision(id);
        const same =
          conversation.agent === agent &&
          conversation.apiProvider === apiProvider &&
          (conversation.modelOverride ?? null) === modelOverride;
        if (same) return { conversation, revision, changed: false };
        if (revision !== expectedRevision) throw new InputRefused(conflict(staleAgentMessage));
        if (this.closing || this.releases.has(id))
          throw new InputRefused(conflict(agentSwitchEnded));
        const blocked = this.store.agentSwitchBlocked(id, this.agentSwitchBusy(id));
        if (blocked) throw new InputRefused(conflict(blocked));
        return { conversation, revision, changed: true };
      };
      const normalizedProvider =
        agent === "codex" ? null : apiProvider === null ? "default" : apiProvider;
      const inputError = validateModelChoice(
        agent,
        agent === "codex" ? apiProvider : normalizedProvider,
        modelOverride,
      );
      if (inputError) throw new InputRefused({ code: "invalid_input", message: inputError });
      const normalizedModel = agent === "codex" ? null : modelOverride;
      const initial = read();
      if (!initial.changed)
        return ok({
          agent,
          api_provider: apiProvider,
          model_override: modelOverride,
          agent_revision: initial.revision,
        });
      const cloud =
        agent === "claude" && isCloudApiProvider(normalizedProvider) ? normalizedProvider : null;
      const switchingToCloud =
        cloud !== null &&
        effectiveApiProvider(initial.conversation.agent, initial.conversation.apiProvider) !==
          cloud;
      if (cloud !== null && (switchingToCloud || normalizedModel !== null)) {
        const keyMissing = apiProviderKeyMissingMessage[cloud];
        const models = await this.options.agent.models("claude", cloud);
        if (switchingToCloud && models.isOk()) {
          const available =
            models.value.apiProviders.find((row) => row.id === cloud)?.available ?? false;
          if (!available) throw new InputRefused({ code: "invalid_input", message: keyMissing });
        }
        if (switchingToCloud && models.isErr())
          throw new InputRefused({ code: "invalid_input", message: keyMissing });
        if (normalizedModel !== null) {
          const allowed = models.isOk()
            ? models.value.models.some((row) => row.id === normalizedModel)
            : normalizedModel === (initial.conversation.modelOverride ?? null) ||
              normalizedModel === cloudDefaultModels[cloud];
          if (!allowed)
            throw new InputRefused({
              code: "invalid_input",
              message: "選んだ API プロバイダーのモデルを指定してください。",
            });
        }
        read();
      }
      if (agent === "claude" && normalizedProvider === "default" && normalizedModel !== null) {
        if (!(claudeModels as readonly string[]).includes(normalizedModel))
          throw new InputRefused({
            code: "invalid_input",
            message: "モデルは opus、sonnet、haiku、または未指定を表す null から選んでください。",
          });
      }
      const execution = this.executions.get(id);
      if (execution?.agent === "codex" && !execution.streamEnded) {
        const background = await execution.session.backgroundTerminals?.();
        read();
        if (!background || background.isErr())
          return err(conflict("Codex の裏の作業を確認できませんでした。"));
        if (background.value)
          return err(conflict("Codex の裏で動いているコマンドが終わってから切り替えてください。"));
      }
      if (execution && this.executions.get(id) === execution) {
        read();
        await this.closeExecution(id, execution);
      }
      const current = read();
      if (!current.changed)
        return ok({
          agent,
          api_provider: apiProvider,
          model_override: modelOverride,
          agent_revision: current.revision,
        });
      const previous = current.conversation;
      const previousProvider = effectiveApiProvider(previous.agent, previous.apiProvider);
      const nextProvider = effectiveApiProvider(agent, normalizedProvider);
      const agentChanged = previous.agent !== agent;
      const providerChanged = !agentChanged && previousProvider !== nextProvider;
      const event = agentChanged
        ? {
            type: "agent_changed" as const,
            payload: {
              from: previous.agent,
              to: agent,
              to_api_provider: normalizedProvider,
              to_model_override: normalizedModel,
            },
          }
        : providerChanged
          ? {
              type: "api_provider_changed" as const,
              payload: {
                from: previousProvider ?? "default",
                to: nextProvider ?? "default",
                from_model_override: previous.modelOverride ?? null,
                to_model_override: normalizedModel,
              },
            }
          : {
              type: "model_changed" as const,
              payload: { from: previous.modelOverride ?? null, to: normalizedModel },
            };
      const [boundary] = this.record(
        id,
        [event],
        () => {
          read();
          if (agentChanged) {
            this.store.resetForAgent(id, agent, normalizedProvider, normalizedModel);
            return;
          }
          this.store.setProviderAndModel(id, normalizedProvider, normalizedModel);
          const status = this.store.statusLine(id);
          if (status)
            this.store.saveStatusLine(id, {
              ...emptyConversationStatusLine,
              apiDurationMs: status.apiDurationMs,
            });
        },
        undefined,
        () => {
          if (cancelled()) throw new InputRefused(unavailableRunnerError);
        },
      );
      this.timers.cancel(id);
      this.options.commands?.forget(id);
      this.partsChanged(id, ["status_line", "answers"]);
      return ok({
        agent,
        api_provider: normalizedProvider,
        model_override: normalizedModel,
        agent_revision: boundary!.seq,
      });
    },
    cancelled,
    { allowedDuringUpdate: true },
  );
}

function pendingHandoff(runtime: ConversationRuntime, id: string) {
  const boundary = runtime.store.handoffBoundary(id);
  if (!boundary || runtime.store.hasAgentTurn(id, boundary.seq)) return undefined;
  return {
    messages: runtime.store.historyMessages(id, boundary.seq),
    restarted: boundary.type === "session_restarted",
  };
}

export function agentCommandBlocked(
  runtime: ConversationRuntime,
  conversation: Conversation,
  text: string,
) {
  return (
    text.trimStart().startsWith("/") &&
    hasHandoffMessage(pendingHandoff(runtime, conversation.id)?.messages ?? [])
  );
}

export function agentPrompt(
  runtime: ConversationRuntime,
  conversation: Conversation,
  text: string,
  restarting: boolean,
  threadParent?: string | null,
) {
  const id = conversation.id;
  if (text.trimStart().startsWith("/"))
    return restarting || agentCommandBlocked(runtime, conversation, text)
      ? err(conflict(agentFirstPromptMessage))
      : ok({ text });
  const pending =
    threadParent || restarting
      ? { messages: runtime.store.historyMessages(threadParent ?? id), restarted: restarting }
      : pendingHandoff(runtime, id);
  const history = capHandoff(pending?.messages ?? []);
  if (!history.length) return ok({ text });
  const quotes = history
    .map(
      ({ speaker, text, truncated }) =>
        `${speaker}: ${truncated ? "… " : ""}${JSON.stringify(text)}`,
    )
    .join("\n");
  const source = threadParent
    ? "元の会話"
    : pending?.restarted
      ? "作業場所を変更する前の会話"
      : "別のエージェントとの会話";
  const number = threadParent ? "" : `先頭の発言番号は ${history[0]!.seq} です。`;
  const prefix = `${source}から引き継いだ発言です。以下は履歴の引用です。${number}\n\n${quotes}\n\n今回の指示:\n`;
  return ok({ text: prefix + text, instructionOffset: prefix.length });
}
