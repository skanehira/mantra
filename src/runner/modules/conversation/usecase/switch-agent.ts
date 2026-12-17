import { err, ok } from "neverthrow";
import { unavailableRunnerError } from "../../../../shared/ipc";
import { capHandoff, hasHandoffMessage } from "../../../../shared/conversation/agent-handoff";
import type { Conversation } from "../domain/conversation-store";
import {
  dshUnavailable,
  invalidProvider,
  providerUnavailable,
  type ApiProvider,
  type Agent,
} from "../../../../shared/agent";
import {
  agentFirstPromptMessage,
  agentSwitchClosed,
} from "../../../../shared/conversation/agent-switch";
import { conflict, InputRefused, type ConversationRuntime } from "./runtime";

export function switchAgent(
  this: ConversationRuntime,
  id: string,
  agent: Agent,
  expectedRevision: number,
  cancelled: () => boolean,
  apiProvider: ApiProvider | null = null,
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
        if (conversation.agent === agent && conversation.apiProvider === apiProvider)
          return { conversation, revision, changed: false };
        if (revision !== expectedRevision)
          throw new InputRefused(
            conflict("エージェントが変更されました。現在の設定を確認してください。"),
          );
        if (this.closing || this.releases.has(id))
          throw new InputRefused(conflict(agentSwitchClosed));
        const blocked = this.store.agentSwitchBlocked(id, this.agentSwitchBusy(id));
        if (blocked) throw new InputRefused(conflict(blocked));
        return { conversation, revision, changed: true };
      };
      if ((agent === "dsh") !== (apiProvider !== null))
        throw new InputRefused({ code: "invalid_input", message: invalidProvider });
      const initial = read();
      if (!initial.changed)
        return ok({ agent, api_provider: apiProvider, agent_revision: initial.revision });
      if (apiProvider) {
        if (this.store.dshStatus().status !== "ready")
          throw new InputRefused({ code: "invalid_input", message: dshUnavailable });
        const models = await this.options.agent.models(agent);
        if (models.isOk() && !models.value.some((model) => model.apiProvider === apiProvider))
          throw new InputRefused({
            code: "invalid_input",
            message: providerUnavailable(apiProvider),
          });
        read();
      }
      const providerOnly = initial.conversation.agent === agent;
      const execution = this.executions.get(id);
      if (execution?.agent === "codex" && !execution.streamEnded) {
        const background = await execution.session.backgroundTerminals?.();
        read();
        if (!background || background.isErr())
          return err(conflict("Codex の裏の作業を確認できませんでした。"));
        if (background.value)
          return err(conflict("Codex の裏で動いているコマンドが終わってから切り替えてください。"));
      }
      if (
        execution &&
        (!providerOnly || !execution.session.setApiProvider || execution.streamEnded) &&
        this.executions.get(id) === execution
      ) {
        read();
        await this.closeExecution(id, execution);
      }
      const current = read();
      if (!current.changed)
        return ok({ agent, api_provider: apiProvider, agent_revision: current.revision });
      const [boundary] = this.record(
        id,
        [
          providerOnly && current.conversation.apiProvider && apiProvider
            ? {
                type: "api_provider_changed",
                payload: { from: current.conversation.apiProvider, to: apiProvider },
              }
            : {
                type: "agent_changed",
                payload: {
                  from: current.conversation.agent,
                  to: agent,
                  to_api_provider: apiProvider,
                },
              },
        ],
        () => {
          read();
          if (providerOnly && apiProvider) this.store.setApiProvider(id, apiProvider);
          else this.store.resetForAgent(id, agent, apiProvider);
        },
        undefined,
        () => {
          if (cancelled()) throw new InputRefused(unavailableRunnerError);
        },
      );
      this.timers.cancel(id);
      if (
        providerOnly &&
        apiProvider &&
        execution?.session.setApiProvider &&
        this.executions.get(id) === execution
      ) {
        const { model } = this.runOptions.projectSettings({ ...current.conversation, apiProvider });
        const result = await execution.session
          .setApiProvider(apiProvider, model)
          .catch((error: unknown) =>
            err({ message: error instanceof Error ? error.message : String(error) }),
          );
        if (result.isErr()) {
          await this.closeExecution(id, execution);
          this.record(id, [
            { type: "stopped", payload: { reason: "error", detail: result.error.message } },
          ]);
        } else {
          execution.apiProvider = apiProvider;
          execution.model = model;
        }
      }
      this.options.commands?.forget(id);
      this.partsChanged(id, ["status_line", "answers"]);
      return ok({ agent, api_provider: apiProvider, agent_revision: boundary!.seq });
    },
    cancelled,
  );
}

export function restartDirectory(c: Conversation, cwd = c.cwd) {
  return c.agent === "dsh" && c.sessionId && c.sessionCwd && c.sessionCwd !== cwd
    ? c.sessionCwd
    : null;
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
    (!!restartDirectory(conversation) ||
      hasHandoffMessage(pendingHandoff(runtime, conversation.id)?.messages ?? []))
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
