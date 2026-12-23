import {
  agentNames,
  agentSchema,
  apiProviderKeyMissingMessage,
  apiProviderNames,
  claudeModelList,
  cloudDefaultModels,
  defaultModelLabel,
  isCloudApiProvider,
  providerName,
  type AgentModels,
  type CloudApiProvider,
  type ModelInfo,
} from "../../../shared/agent";
import type { ProjectPatch, ProjectSettings } from "../../../shared/api/project";
import type { FieldDef, FieldValue } from "../../buffer/line";

export type EditableProjectSetting = keyof ProjectPatch;

export const inheritValue = "inherit";

type Setting = {
  key: EditableProjectSetting | "path";
  field: (
    project: ProjectSettings,
    models: ModelInfo[] | undefined,
    providers: AgentModels["apiProviders"] | undefined,
  ) => Omit<FieldDef, "name">;
  toPatch?: (value: FieldValue) => unknown;
};

export const providerAvailabilityChecking = "接続先の利用可否を確認しています…";
export const providerAvailabilityFailed = "接続先の利用可否を確認できませんでした。";
const cloudProviders: readonly CloudApiProvider[] = ["ollama-cloud", "fireworks"];

export function providerNotices(
  providers: AgentModels["apiProviders"] | undefined,
  failed: boolean,
): string[] {
  if (!providers) return [failed ? providerAvailabilityFailed : providerAvailabilityChecking];
  return cloudProviders
    .filter((id) => !cloudAvailable(providers, id))
    .map((id) => apiProviderKeyMissingMessage[id]);
}

export function cloudAvailable(
  providers: AgentModels["apiProviders"] | undefined,
  id: CloudApiProvider,
): boolean {
  return providers?.find((provider) => provider.id === id)?.available === true;
}

export function cloudModelFallback(provider: CloudApiProvider): ModelInfo {
  return {
    id: cloudDefaultModels[provider],
    displayName: defaultModelLabel("claude", provider),
    isDefault: true,
    apiProvider: provider,
  };
}

const options = (entries: [string, string][]) =>
  entries.map(([value, label]) => ({ value, label }));

const inherit = (value: FieldValue) => (value === inheritValue ? null : value);

function modelProviderMatches(project: ProjectSettings): boolean {
  if (project.model === null) return false;
  if (project.resolvedAgent === "claude")
    return (project.modelApiProvider ?? "default") === project.resolvedApiProvider;
  return project.resolvedApiProvider === null;
}

function modelOptions(project: ProjectSettings, models: ModelInfo[] | undefined) {
  const saved = modelProviderMatches(project) ? project.model : null;
  const cloud =
    project.resolvedAgent === "claude" && isCloudApiProvider(project.resolvedApiProvider)
      ? project.resolvedApiProvider
      : null;
  const list =
    project.resolvedAgent === "claude" && project.resolvedApiProvider === "default"
      ? claudeModelList
      : cloud
        ? models
          ? models.filter((model) => model.apiProvider === cloud)
          : [cloudModelFallback(cloud)]
        : (models ?? []);
  const entries = list.map((model) => ({ value: model.id, label: model.displayName }));
  const found = saved !== null && list.some((model) => model.id === saved);
  if (saved !== null && !found)
    entries.push({
      value: saved,
      label: models ? `${saved} (新しい選択には使えません)` : saved,
      ...(models ? { disabled: true } : {}),
    });
  return entries;
}

export const projectSettings: readonly Setting[] = [
  {
    key: "agent",
    field: (project) => ({
      label: "エージェント",
      type: "choice",
      value: project.agent ?? inheritValue,
      options: [
        {
          value: inheritValue,
          label: `全体の設定と同じ (${agentNames[project.resolvedAgent]})`,
        },
        ...agentSchema.options.map((agent) => ({ value: agent, label: agentNames[agent] })),
      ],
      editable: true,
    }),
    toPatch: inherit,
  },
  {
    key: "apiProvider",
    field: (project, _models, providers) => {
      if (project.resolvedAgent === "codex")
        return {
          label: "API プロバイダー",
          type: "text",
          value: providerName("codex", null),
          editable: false,
        };
      return {
        label: "API プロバイダー",
        type: "choice",
        value: project.apiProvider ?? inheritValue,
        options: [
          {
            value: inheritValue,
            label: `全体の設定と同じ (${apiProviderNames[project.resolvedApiProvider ?? "default"]})`,
          },
          { value: "default", label: apiProviderNames.default },
          ...cloudProviders.map((id) => ({
            value: id,
            label: apiProviderNames[id],
            ...(cloudAvailable(providers, id) ? {} : { disabled: true }),
          })),
        ],
        editable: true,
      };
    },
    toPatch: inherit,
  },
  {
    key: "model",
    field: (project, models) => ({
      label: "モデル",
      type: "choice",
      value: modelProviderMatches(project) ? (project.model ?? inheritValue) : inheritValue,
      options: [
        {
          value: inheritValue,
          label: `全体の設定と同じ (${project.resolvedModel ?? defaultModelLabel(project.resolvedAgent, project.resolvedApiProvider)})`,
        },
        ...modelOptions(project, models),
      ],
      editable: true,
    }),
    toPatch: inherit,
  },
  {
    key: "permissionMode",
    field: (project) => ({
      label: "許可の扱い",
      type: "choice",
      value: project.permissionMode,
      options: options([
        ["bypassPermissions", "確認しない (bypassPermissions)"],
        ["acceptEdits", "編集だけ確認しない (acceptEdits)"],
        ["default", "毎回確認する (default)"],
      ]),
      editable: true,
    }),
  },
  {
    key: "name",
    field: (project) => ({ label: "名前", type: "text", value: project.name, editable: true }),
  },
  {
    key: "path",
    field: (project) => ({ label: "パス", type: "text", value: project.path, editable: false }),
  },
  {
    key: "defaultBranch",
    field: (project) => ({
      label: "既定ブランチ",
      type: "text",
      value: project.defaultBranch,
      editable: true,
    }),
  },
];

export function projectField(
  setting: Setting,
  project: ProjectSettings,
  models?: ModelInfo[],
  providers?: AgentModels["apiProviders"],
): FieldDef {
  return {
    name: `project.${project.id}.${setting.key}`,
    ...setting.field(project, models, providers),
  };
}

const fieldName = /^project\.(.+)\.([^.]+)$/;
export function fieldProjectId(name: string) {
  return fieldName.exec(name)?.[1];
}

export function projectPatch(
  name: string,
  value: FieldValue,
): { id: string; patch: ProjectPatch } | null {
  const match = fieldName.exec(name);
  const setting = projectSettings.find((entry) => entry.key === match?.[2]);
  if (!match || !setting || setting.key === "path") return null;
  const patch = { [setting.key]: setting.toPatch ? setting.toPatch(value) : value };
  return { id: match[1], patch: patch as ProjectPatch };
}
