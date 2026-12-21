import {
  agentModelsSchema,
  apiProviderKeyMissingMessage,
  apiProviderNames,
  claudeModels,
  cloudDefaultModels,
  isCloudApiProvider,
  modelIdSchema,
  type Agent,
  type ApiProvider,
} from "../../../../shared/agent";
import type { DefaultAgent, DefaultAgentInput } from "../../../../shared/settings/default-agent";
import type { SettingsDependencies } from "../domain/ports";

export type DefaultAgentError = {
  code: "invalid_input" | "runner_unavailable";
  message: string;
};

const invalidCombo: DefaultAgentError = {
  code: "invalid_input",
  message: "エージェントと API プロバイダーの組み合わせを確認してください。",
};
const runnerUnavailable: DefaultAgentError = {
  code: "runner_unavailable",
  message: "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。",
};
const modelUnavailable: DefaultAgentError = {
  code: "invalid_input",
  message: "選んだ接続先のモデルを指定してください。",
};
const defaultModelUnavailable: DefaultAgentError = {
  code: "invalid_input",
  message: "既定のモデルを利用できません。別のモデルを選んでください。",
};

function staticError(agent: Agent, apiProvider: ApiProvider | null, model: string | null) {
  if (agent === "codex") {
    if (apiProvider !== null) return invalidCombo;
    if (model !== null && !modelIdSchema.safeParse(model).success)
      return {
        code: "invalid_input" as const,
        message:
          "Codex のモデルの ID は英数字、ピリオド、アンダースコア、コロン、ハイフンで 1〜100 字にしてください。",
      };
    return null;
  }
  if (apiProvider !== "default" && !isCloudApiProvider(apiProvider)) return invalidCombo;
  if (isCloudApiProvider(apiProvider)) {
    if (model === null)
      return {
        code: "invalid_input" as const,
        message: `${apiProviderNames[apiProvider]} のモデルを指定してください。`,
      };
  } else if (model !== null && !(claudeModels as readonly string[]).includes(model))
    return {
      code: "invalid_input" as const,
      message: "モデルは opus、sonnet、haiku、または未指定を表す null から選んでください。",
    };
  if (model !== null && !modelIdSchema.safeParse(model).success)
    return {
      code: "invalid_input" as const,
      message:
        "モデルの ID は英数字、ピリオド、アンダースコア、コロン、ハイフンで 1〜100 字にしてください。",
    };
  return null;
}

async function parseModels(response: Response) {
  if (!response.ok) return { ok: false as const, response };
  const parsed = agentModelsSchema.safeParse(await response.json().catch(() => null));
  return parsed.success
    ? { ok: true as const, value: parsed.data }
    : { ok: false as const, response };
}

export async function setDefaultAgent(
  input: DefaultAgentInput,
  deps: Pick<
    SettingsDependencies,
    | "putDefaultAgent"
    | "changed"
    | "inboxChanged"
    | "registeredProjectIds"
    | "models"
    | "storedDefaultAgent"
  >,
): Promise<{ ok: true; value: DefaultAgent } | { ok: false; error: DefaultAgentError }> {
  const { agent, apiProvider } = input;
  const model = input.model === "" ? null : input.model;
  const staticFailure = staticError(agent, apiProvider, model);
  if (staticFailure) return { ok: false, error: staticFailure };
  const saved: DefaultAgent = { agent, apiProvider, model };
  if (agent === "claude" && isCloudApiProvider(apiProvider)) {
    const defaultModel = cloudDefaultModels[apiProvider];
    const result = await parseModels(await deps.models("claude", apiProvider));
    if (result.ok) {
      const available =
        result.value.apiProviders.find((row) => row.id === apiProvider)?.available ?? false;
      if (!available)
        return {
          ok: false,
          error: { code: "invalid_input", message: apiProviderKeyMissingMessage[apiProvider] },
        };
      if (model === defaultModel) {
        if (!result.value.models.some((row) => row.id === defaultModel))
          return { ok: false, error: defaultModelUnavailable };
      } else if (!result.value.models.some((row) => row.id === model))
        return { ok: false, error: modelUnavailable };
    } else if (result.response.status === 503) {
      return { ok: false, error: runnerUnavailable };
    } else {
      const stored = deps.storedDefaultAgent();
      const allowed =
        model === defaultModel ||
        (stored.agent === "claude" && stored.apiProvider === apiProvider && stored.model === model);
      if (!allowed) return { ok: false, error: modelUnavailable };
    }
  }
  if (agent === "codex" && model !== null) {
    const result = await parseModels(await deps.models("codex"));
    if (result.ok) {
      if (!result.value.models.some((row) => row.id === model))
        return {
          ok: false,
          error: { code: "invalid_input", message: "Codex のモデルの一覧から選んでください。" },
        };
    } else if (result.response.status === 503) {
      return { ok: false, error: runnerUnavailable };
    } else {
      const stored = deps.storedDefaultAgent();
      const allowed = stored.agent === "codex" && stored.model === model;
      if (!allowed)
        return {
          ok: false,
          error: { code: "invalid_input", message: "Codex のモデルの一覧から選んでください。" },
        };
    }
  }
  deps.putDefaultAgent(saved);
  deps.changed();
  deps.inboxChanged(deps.registeredProjectIds());
  return { ok: true, value: saved };
}
