import {
  agentModelsSchema,
  agentNames,
  claudeModels,
  dshUnavailable,
  invalidProvider,
  providerUnavailable,
} from "../../../../shared/agent";
import type { DefaultAgent, DefaultAgentInput } from "../../../../shared/settings/default-agent";
import type { SettingsDependencies } from "../domain/ports";

export type DefaultAgentError = {
  code: "invalid_input" | "runner_unavailable";
  message: string;
};

export async function setDefaultAgent(
  input: DefaultAgentInput,
  deps: Pick<
    SettingsDependencies,
    | "putDefaultAgent"
    | "changed"
    | "inboxChanged"
    | "notifyFlow"
    | "registeredProjectIds"
    | "dshStatus"
    | "models"
  >,
): Promise<{ ok: true; value: DefaultAgent } | { ok: false; error: DefaultAgentError }> {
  const { agent, apiProvider } = input;
  const model = input.model === "" ? null : input.model;
  if ((agent === "dsh") !== (apiProvider !== null))
    return { ok: false, error: { code: "invalid_input", message: invalidProvider } };
  if (model !== null) {
    const valid =
      agent === "claude"
        ? claudeModels.some((entry) => entry === model)
        : /^[A-Za-z0-9._:-]{1,100}$/.test(model);
    if (!valid)
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message:
            agent === "claude"
              ? "モデルは opus、sonnet、haiku、または未指定を表す null から選んでください。"
              : `${agentNames[agent]} のモデルの ID は英数字、ピリオド、アンダースコア、コロン、ハイフンで 1〜100 字にしてください。`,
        },
      };
  }
  if (agent === "dsh") {
    const ready = await deps.dshStatus();
    if (ready.isErr()) return { ok: false, error: ready.error };
    if (ready.value.status !== "ready")
      return { ok: false, error: { code: "invalid_input", message: dshUnavailable } };
    const response = await deps.models("dsh");
    const parsed = response.ok
      ? agentModelsSchema.safeParse(await response.json().catch(() => null)).data
      : undefined;
    const models = parsed;
    if (
      models &&
      apiProvider &&
      !models.apiProviders.some((p) => p.id === apiProvider && p.available)
    )
      return {
        ok: false,
        error: { code: "invalid_input", message: providerUnavailable(apiProvider) },
      };
    if (
      models &&
      model !== null &&
      !models.models.some((entry) => entry.apiProvider === apiProvider && entry.id === model)
    )
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: "選んだ API プロバイダーのモデルを指定してください。",
        },
      };
  }
  const saved: DefaultAgent = { agent, apiProvider, model };
  deps.putDefaultAgent(saved);
  deps.changed();
  deps.inboxChanged(deps.registeredProjectIds());
  await deps.notifyFlow();
  return { ok: true, value: saved };
}
