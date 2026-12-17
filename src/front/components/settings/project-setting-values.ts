import {
  apiProviderNames,
  apiProviderSchema,
  providerName,
  providerOptions,
  type AgentModels,
  claudeModelList,
  agentNames,
  agentSchema,
  type ModelInfo,
} from "../../../shared/agent";
import type { ProjectPatch, ProjectSettings } from "../../../shared/api/project";
import type { FieldDef, FieldValue } from "../../buffer/line";

export type EditableProjectSetting = Exclude<keyof ProjectPatch, "flowPaused">;

export const inheritValue = "inherit";

type Setting = {
  key: EditableProjectSetting | "path";
  field: (project: ProjectSettings, models: ModelInfo[] | undefined) => Omit<FieldDef, "name">;
  toPatch?: (value: FieldValue) => unknown;
};

const options = (entries: [string, string][]) =>
  entries.map(([value, label]) => ({ value, label }));

const inherit = (value: FieldValue) => (value === inheritValue ? null : value);

export const projectSettings: readonly Setting[] = [
  {
    key: "agent",
    field: (project) => ({
      label: "エージェント",
      type: "choice",
      value: project.agent ?? inheritValue,
      options: options([
        [inheritValue, `全体の設定と同じ (${agentNames[project.resolvedAgent]})`],
        ...agentSchema.options.map((agent): [string, string] => [agent, agentNames[agent]]),
      ]),
      editable: true,
    }),
    toPatch: inherit,
  },
  {
    key: "apiProvider",
    field: (project) =>
      project.resolvedAgent === "dsh"
        ? {
            label: "API プロバイダー",
            type: "choice",
            value: project.apiProvider ?? inheritValue,
            options: [
              { value: inheritValue, label: "全体の設定と同じ" },
              ...apiProviderSchema.options.map((value) => ({
                value,
                label: apiProviderNames[value],
              })),
            ],
            editable: true,
          }
        : {
            label: "API プロバイダー",
            type: "text",
            value: providerName(project.resolvedAgent, project.resolvedApiProvider),
            editable: false,
          },
    toPatch: inherit,
  },
  {
    key: "model",
    field: (project, models) => ({
      label: "モデル",
      type: "choice",
      value: project.model ?? inheritValue,
      options: options([
        [inheritValue, "全体の設定と同じ"],
        ["", `${agentNames[project.resolvedAgent]} の既定`],
        ...(project.resolvedAgent === "claude"
          ? claudeModelList
          : (models ?? []).filter((m) => m.apiProvider === project.resolvedApiProvider)
        ).map((model): [string, string] => [model.id, model.displayName]),
        ...(project.resolvedAgent !== "claude" && models === undefined && project.model
          ? [[project.model, project.model] as [string, string]]
          : []),
      ]),
      editable: true,
    }),
    toPatch: (value) => (value === inheritValue || value === "" ? null : value),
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
    key: "autoStages",
    field: (project) => ({
      label: "自動で処理する段階",
      type: "multi",
      value: project.autoStages,
      options: options([
        ["triage", "精査"],
        ["design", "設計"],
        ["impl", "実装"],
      ]),
      editable: true,
    }),
  },
  {
    key: "implConcurrency",
    field: (project) => ({
      label: "実装の同時実行",
      type: "number",
      value: project.implConcurrency,
      min: 1,
      max: 20,
      unit: "件まで",
      editable: true,
    }),
  },
  {
    key: "confirmBeforeMergeDefault",
    field: (project) => ({
      label: "merge",
      type: "choice",
      value: String(project.confirmBeforeMergeDefault),
      options: options([
        ["false", "自動"],
        ["true", "確認する"],
      ]),
      editable: true,
    }),
    toPatch: (value) => value === "true",
  },
  {
    key: "designMergeMode",
    field: (project) => ({
      label: "設計書の反映のしかた",
      type: "choice",
      value: project.designMergeMode,
      options: options([
        ["direct", "直接"],
        ["pr", "PR"],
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
    key: "usesGithub",
    field: (project) => ({
      label: "GitHub を使う",
      type: "toggle",
      value: project.usesGithub,
      options: options([
        ["true", "使う"],
        ["false", "使わない"],
      ]),
      editable: true,
    }),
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
  dshReady = false,
): FieldDef {
  const field: FieldDef = {
    name: `project.${project.id}.${setting.key}`,
    ...setting.field(project, models),
  };
  if (setting.key === "agent" && !dshReady)
    field.options = field.options?.map((item) =>
      item.value === "dsh" ? { ...item, disabled: true } : item,
    );
  if (setting.key === "apiProvider" && project.resolvedAgent === "dsh")
    field.options = [
      { value: inheritValue, label: "全体の設定と同じ" },
      ...providerOptions(providers),
    ];
  return field;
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
  return {
    id: match[1],
    patch: (setting.key === "agent"
      ? value === inheritValue
        ? { agent: null }
        : { ...patch, model: null, ...(value === "dsh" ? {} : { apiProvider: null }) }
      : setting.key === "apiProvider"
        ? { ...patch, model: null }
        : patch) as ProjectPatch,
  };
}
