import { err, ok, type Result } from "neverthrow";
import type { ProjectWorkspaceMove } from "../../../../shared/api/workspaces";
import { workspaceNotFound } from "../../../../shared/api/workspaces";
import {
  agentModelsSchema,
  agentNames,
  apiProviderKeyMissingMessage,
  claudeModels,
  cloudDefaultModels,
  defaultModelFor,
  isCloudApiProvider,
  modelIdSchema,
  resolveProjectAgent,
  type Agent,
  type ApiProvider,
  type ResolvedAgent,
} from "../../../../shared/agent";
import type { ProjectPatchRequest, ProjectSettings } from "../../../../shared/api/project";
import {
  invalidProjectName,
  projectNameTaken,
  projectNotFound,
  validProjectName,
  type ProjectDependencies,
  type ProjectError,
  type ProjectRecord,
} from "../domain/project-settings";

const agentNullWithOtherFields: ProjectError = {
  code: "invalid_input",
  message:
    "エージェントを「全体の設定と同じ」にするときは、API プロバイダーとモデルを一緒に指定できません。",
};
const missingExpectations: ProjectError = {
  code: "invalid_input",
  message: "AI の設定を変更するときは、変更前の設定を確認してください。",
};
const staleSettings: ProjectError = {
  code: "conflict",
  message: "設定が変更されました。読み直してから選び直してください。",
};
const invalidModelDefault = {
  code: "invalid_input" as const,
  message: "既定のモデルを利用できません。別のモデルを選んでください。",
};
const invalidModel = {
  code: "invalid_input" as const,
  message: "選んだ接続先のモデルを指定してください。",
};

function comboError(agent: Agent, apiProvider: ApiProvider | null): ProjectError | null {
  if (agent === "codex" && apiProvider !== null)
    return {
      code: "invalid_input",
      message: "エージェントと API プロバイダーの組み合わせを確認してください。",
    };
  if (
    agent === "claude" &&
    apiProvider !== null &&
    apiProvider !== "default" &&
    !isCloudApiProvider(apiProvider)
  )
    return {
      code: "invalid_input",
      message: "エージェントと API プロバイダーの組み合わせを確認してください。",
    };
  return null;
}

function staticModelError(
  agent: Agent,
  apiProvider: ApiProvider | null,
  model: string | null,
): ProjectError | null {
  if (model === null) return null;
  if (!modelIdSchema.safeParse(model).success)
    return {
      code: "invalid_input",
      message:
        agent === "claude"
          ? "モデルは opus、sonnet、haiku、または未指定を表す null から選んでください。"
          : `${agentNames[agent]} のモデルの ID は英数字、ピリオド、アンダースコア、コロン、ハイフンで 1〜100 字にしてください。`,
    };
  if (
    agent === "claude" &&
    apiProvider === "default" &&
    !(claudeModels as readonly string[]).includes(model)
  )
    return {
      code: "invalid_input",
      message: "モデルは opus、sonnet、haiku、または未指定を表す null から選んでください。",
    };
  return null;
}

type NextValues = {
  agent: Agent | null;
  apiProvider: ApiProvider | null;
  model: string | null;
  modelApiProvider: ApiProvider | null;
  resolved: ResolvedAgent;
  patch: ProjectPatchRequest;
};

function nextValues(
  latest: ProjectRecord,
  defaults: ReturnType<ProjectDependencies["repository"]["defaultAgent"]>,
  input: ProjectPatchRequest,
  previous: ResolvedAgent,
): Result<NextValues, ProjectError> {
  const aiInput =
    input.agent !== undefined || input.apiProvider !== undefined || input.model !== undefined;
  if (!aiInput) {
    const resolved = resolveProjectAgent(
      {
        agent: latest.agent,
        apiProvider: latest.apiProvider,
        model: latest.model,
        modelApiProvider: latest.modelApiProvider,
      },
      defaults,
    );
    return ok({ ...pickValues(latest), resolved, patch: input });
  }
  if (input.agent === null && (input.apiProvider !== undefined || input.model !== undefined))
    return err(agentNullWithOtherFields);
  if (input.agent === null)
    return ok({
      agent: null,
      apiProvider: null,
      model: null,
      modelApiProvider: null,
      resolved: resolveProjectAgent(
        { agent: null, apiProvider: null, model: null, modelApiProvider: null },
        defaults,
      ),
      patch: { ...input, agent: null, apiProvider: null, model: null, modelApiProvider: null },
    });
  const storedAgent = input.agent !== undefined ? input.agent : latest.agent;
  const resolvedAgent = resolveProjectAgent(
    { agent: storedAgent, apiProvider: null, model: null, modelApiProvider: null },
    defaults,
  ).agent;
  const agentChanged = resolvedAgent !== previous.agent;
  if (resolvedAgent === "codex") {
    const model =
      input.model !== undefined
        ? input.model
        : (input.agent !== undefined && agentChanged) || input.apiProvider !== undefined
          ? null
          : latest.model;
    const next = {
      agent: storedAgent,
      apiProvider: null,
      model,
      modelApiProvider: null,
    };
    const resolved = resolveProjectAgent(next, defaults);
    if (input.apiProvider !== null && input.apiProvider !== undefined)
      return err(comboError(resolvedAgent, input.apiProvider)!);
    const staticError = staticModelError(resolvedAgent, null, model);
    if (staticError) return err(staticError);
    return ok({
      ...next,
      resolved,
      patch: { ...input, agent: storedAgent, apiProvider: null, model, modelApiProvider: null },
    });
  }
  const apiProvider =
    input.apiProvider !== undefined
      ? input.apiProvider
      : input.agent !== undefined && agentChanged
        ? null
        : latest.apiProvider;
  const resolvedForProvider = resolveProjectAgent(
    { agent: storedAgent, apiProvider, model: null, modelApiProvider: null },
    defaults,
  );
  const effectiveProvider = resolvedForProvider.apiProvider;
  const model =
    input.model !== undefined
      ? input.model
      : input.apiProvider !== undefined
        ? effectiveProvider !== previous.apiProvider
          ? defaultModelFor(resolvedAgent, effectiveProvider)
          : latest.model
        : input.agent !== undefined && agentChanged
          ? null
          : latest.model;
  const modelApiProvider = model !== null ? effectiveProvider : null;
  const next = { agent: storedAgent, apiProvider, model, modelApiProvider };
  const resolved = resolveProjectAgent(next, defaults);
  const staticError = staticModelError(resolvedAgent, effectiveProvider, model);
  if (staticError) return err(staticError);
  return ok({
    ...next,
    resolved,
    patch: { ...input, agent: storedAgent, apiProvider, model, modelApiProvider },
  });
}

function pickValues(record: ProjectRecord) {
  return {
    agent: record.agent,
    apiProvider: record.apiProvider,
    model: record.model,
    modelApiProvider: record.modelApiProvider,
  };
}

async function validateModelAvailability(
  next: NextValues,
  previous: ResolvedAgent,
  deps: ProjectDependencies,
): Promise<ProjectError | null> {
  const { resolved } = next;
  if (resolved.agent === "claude" && isCloudApiProvider(resolved.apiProvider)) {
    const cloud = resolved.apiProvider;
    const defaultModel = cloudDefaultModels[cloud];
    const response = await deps.models("claude", cloud);
    const parsed = response.ok
      ? agentModelsSchema.safeParse(await response.json().catch(() => null)).data
      : undefined;
    if (parsed) {
      const available = parsed.apiProviders.find((row) => row.id === cloud)?.available ?? false;
      if (!available)
        return { code: "invalid_input", message: apiProviderKeyMissingMessage[cloud] };
      if (next.model === defaultModel) {
        if (!parsed.models.some((row) => row.id === defaultModel)) return invalidModelDefault;
      } else if (next.model !== null && !parsed.models.some((row) => row.id === next.model))
        return invalidModel;
      return null;
    }
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 503) {
      const message =
        (body as { error?: { message?: string } } | null)?.error?.message ??
        "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。";
      return { code: "runner_unavailable", message };
    }
    const previousModelAllowed =
      previous.agent === "claude" &&
      previous.apiProvider === cloud &&
      next.model === previous.model;
    if (next.model === defaultModel || previousModelAllowed) return null;
    return invalidModel;
  }
  if (resolved.agent === "codex" && next.model !== null) {
    const response = await deps.models("codex");
    if (response.ok) {
      const parsed = agentModelsSchema.safeParse(await response.json().catch(() => null)).data;
      if (parsed) {
        if (!parsed.models.some((row) => row.id === next.model))
          return { code: "invalid_input", message: "Codex のモデルの一覧から選んでください。" };
        return null;
      }
    } else if (response.status === 503) {
      const body: unknown = await response.json().catch(() => null);
      const message =
        (body as { error?: { message?: string } } | null)?.error?.message ??
        "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。";
      return { code: "runner_unavailable", message };
    }
    const previousModelAllowed = previous.agent === "codex" && next.model === previous.model;
    return previousModelAllowed
      ? null
      : { code: "invalid_input", message: "Codex のモデルの一覧から選んでください。" };
  }
  return null;
}

export async function updateProject(
  id: string,
  request: ProjectPatchRequest,
  deps: ProjectDependencies,
): Promise<Result<ProjectSettings, ProjectError>> {
  const {
    expectedAgent,
    expectedApiProvider,
    expectedResolvedAgent,
    expectedResolvedApiProvider,
    ...input
  } = request;
  const aiInput =
    input.agent !== undefined || input.apiProvider !== undefined || input.model !== undefined;
  if (
    aiInput &&
    (expectedAgent === undefined ||
      expectedApiProvider === undefined ||
      expectedResolvedAgent === undefined ||
      expectedResolvedApiProvider === undefined)
  )
    return err(missingExpectations);
  const first = deps.repository.find(id);
  if (first?.removedAt !== null) return err(projectNotFound);
  let inputError: ProjectError | undefined;
  if (input.name !== undefined && !validProjectName(input.name)) inputError = invalidProjectName;
  else if (input.agent === null && (input.apiProvider !== undefined || input.model !== undefined))
    inputError = agentNullWithOtherFields;
  const hasUpdate = Object.keys(input).length > 0;
  if (!hasUpdate && expectedAgent === undefined && expectedApiProvider === undefined)
    return ok(deps.repository.settings(first));
  const validateBranch = !inputError && input.defaultBranch !== undefined;
  let agentSupport: Result<void, ProjectError> | undefined;
  let validatedKey = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    const project = deps.repository.find(id);
    if (project?.removedAt !== null) return err(projectNotFound);
    const defaultBranch = input.defaultBranch ?? project.defaultBranch;
    const validBranch = !validateBranch || (await deps.git.hasBranch(project.path, defaultBranch));
    const defaultsNow = deps.repository.defaultAgent();
    const previousNow = resolveProjectAgent(
      {
        agent: project.agent,
        apiProvider: project.apiProvider,
        model: project.model,
        modelApiProvider: project.modelApiProvider,
      },
      defaultsNow,
    );
    if (
      aiInput &&
      (project.agent !== expectedAgent ||
        project.apiProvider !== expectedApiProvider ||
        previousNow.agent !== expectedResolvedAgent ||
        previousNow.apiProvider !== expectedResolvedApiProvider)
    )
      return err(staleSettings);
    if (inputError) return err(inputError);
    const planned = nextValues(project, defaultsNow, input, previousNow);
    if (planned.isErr()) return err(planned.error);
    const key = JSON.stringify([
      planned.value.resolved.agent,
      planned.value.resolved.apiProvider,
      planned.value.model,
    ]);
    if (aiInput && key !== validatedKey) {
      const failure = await validateModelAvailability(planned.value, previousNow, deps);
      if (failure) return err(failure);
      validatedKey = key;
    }
    if (planned.value.resolved.agent === "codex" && previousNow.agent !== "codex") {
      if (agentSupport === undefined) {
        agentSupport = await deps.verifyAgentSupport();
        if (agentSupport.isErr()) {
          const latest = deps.repository.find(id);
          if (latest && aiInput) {
            const defaults = deps.repository.defaultAgent();
            const previous = resolveProjectAgent(
              {
                agent: latest.agent,
                apiProvider: latest.apiProvider,
                model: latest.model,
                modelApiProvider: latest.modelApiProvider,
              },
              defaults,
            );
            if (
              latest.agent !== expectedAgent ||
              latest.apiProvider !== expectedApiProvider ||
              previous.agent !== expectedResolvedAgent ||
              previous.apiProvider !== expectedResolvedApiProvider
            )
              return err(staleSettings);
          }
          return err(agentSupport.error);
        }
      }
    }
    const result = deps.transaction((): Result<ProjectSettings, ProjectError> | "retry" => {
      const latest = deps.repository.find(id);
      if (latest?.removedAt !== null) return err(projectNotFound);
      const defaults = deps.repository.defaultAgent();
      const previous = resolveProjectAgent(
        {
          agent: latest.agent,
          apiProvider: latest.apiProvider,
          model: latest.model,
          modelApiProvider: latest.modelApiProvider,
        },
        defaults,
      );
      if (
        aiInput &&
        (latest.agent !== expectedAgent ||
          latest.apiProvider !== expectedApiProvider ||
          previous.agent !== expectedResolvedAgent ||
          previous.apiProvider !== expectedResolvedApiProvider)
      )
        return err(staleSettings);
      const next = nextValues(latest, defaults, input, previous);
      if (next.isErr()) return err(next.error);
      const nextKey = JSON.stringify([
        next.value.resolved.agent,
        next.value.resolved.apiProvider,
        next.value.model,
      ]);
      if (aiInput && nextKey !== validatedKey) return "retry";
      const updated = { ...latest, ...next.value.patch };
      if (validateBranch && updated.defaultBranch !== defaultBranch) return "retry";
      if (input.name !== undefined && deps.repository.nameTaken(input.name, id))
        return err(projectNameTaken);
      if (!validBranch)
        return err({
          code: "invalid_input",
          message: "指定された既定ブランチが手元にも origin にもありません。",
        });
      const saved = hasUpdate ? deps.repository.update(id, next.value.patch) : latest;
      return ok(deps.repository.settings(saved));
    });
    if (result === "retry") continue;
    if (result.isErr()) return err(result.error);
    if (hasUpdate) await deps.changed(id, false);
    return result;
  }
  return err(staleSettings);
}

export async function moveProject(
  id: string,
  { workspaceId, expectedWorkspaceId }: ProjectWorkspaceMove,
  deps: ProjectDependencies,
) {
  const result = deps.transaction((): Result<ProjectSettings, ProjectError> => {
    const current = deps.repository.find(id);
    if (current?.removedAt !== null) return err(projectNotFound);
    if (!deps.workspaces.exists(workspaceId)) return err(workspaceNotFound);
    if (current.workspaceId !== expectedWorkspaceId)
      return err({ code: "conflict", message: "所属が変更されました。選び直してください。" });
    return ok(deps.repository.settings(deps.repository.update(id, { workspaceId })));
  });
  if (result.isOk())
    await deps.changed(id, workspaceId === expectedWorkspaceId ? false : undefined);
  return result;
}
