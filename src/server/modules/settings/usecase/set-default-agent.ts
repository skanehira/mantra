import {
  agentModelsSchema,
  claudeModels,
  modelIdSchema,
  ollamaDefaultModel,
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
const ollamaKeyMissing: DefaultAgentError = {
  code: "invalid_input",
  message: "Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY を設定して再起動してください。",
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
  if (apiProvider !== "default" && apiProvider !== "ollama-cloud") return invalidCombo;
  if (apiProvider === "ollama-cloud") {
    if (model === null)
      return {
        code: "invalid_input" as const,
        message: "Ollama Cloud のモデルを指定してください。",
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
  if (agent === "claude" && apiProvider === "ollama-cloud") {
    const result = await parseModels(await deps.models("claude", "ollama-cloud"));
    if (result.ok) {
      const available =
        result.value.apiProviders.find((row) => row.id === "ollama-cloud")?.available ?? false;
      if (!available) return { ok: false, error: ollamaKeyMissing };
      if (model === ollamaDefaultModel) {
        if (!result.value.models.some((row) => row.id === ollamaDefaultModel))
          return { ok: false, error: defaultModelUnavailable };
      } else if (!result.value.models.some((row) => row.id === model))
        return { ok: false, error: modelUnavailable };
    } else if (result.response.status === 503) {
      return { ok: false, error: runnerUnavailable };
    } else {
      const stored = deps.storedDefaultAgent();
      const allowed =
        model === ollamaDefaultModel ||
        (stored.agent === "claude" &&
          stored.apiProvider === "ollama-cloud" &&
          stored.model === model);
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
