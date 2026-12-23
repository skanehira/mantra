import { describe, expect, it } from "vite-plus/test";
import type { ProjectSettings } from "../../../shared/api/project";
import type { FieldValue } from "../../buffer/line";
import { displayValue } from "../../items/field-value";
import {
  projectField,
  projectPatch,
  projectSettings,
  providerNotices,
} from "./project-setting-values";

const project: ProjectSettings = {
  id: "p1",
  name: "shop-api",
  path: "/Users/me/src/shop-api",
  defaultBranch: "main",
  agent: "claude",
  apiProvider: null,
  model: "opus",
  modelApiProvider: "default",
  resolvedAgent: "claude",
  resolvedApiProvider: "default",
  resolvedModel: "opus",
  permissionMode: "bypassPermissions",
  settingsRevision: 0,
  stopTargetCount: 0,
};
const choices = (entries: [string, string][]) =>
  entries.map(([value, label]) => ({ value, label }));
const available = [
  { id: "default" as const, available: true },
  { id: "ollama-cloud" as const, available: true },
  { id: "fireworks" as const, available: true },
];
const fieldOf = (
  key: string,
  settings: ProjectSettings = project,
  models?: Parameters<typeof projectField>[2],
) =>
  projectField(
    projectSettings.find((entry) => entry.key === key)!,
    settings,
    models,
    available,
  );

describe("設定の項目の値の欄", () => {
  it.each<{
    label: string;
    definition: Record<string, unknown>;
    shown: string;
    write: FieldValue;
    sent: unknown;
  }>([
    {
      label: "エージェント",
      definition: {
        type: "choice",
        options: choices([
          ["inherit", "全体の設定と同じ (Claude Code)"],
          ["claude", "Claude Code"],
          ["codex", "Codex"],
        ]),
        editable: true,
      },
      shown: "Claude Code",
      write: "inherit",
      sent: { agent: null },
    },
    {
      label: "API プロバイダー",
      definition: {
        type: "choice",
        options: [
          { value: "inherit", label: "全体の設定と同じ (デフォルト)" },
          { value: "default", label: "デフォルト" },
          { value: "ollama-cloud", label: "Ollama Cloud" },
          { value: "fireworks", label: "Fireworks" },
        ],
        editable: true,
      },
      shown: "全体の設定と同じ (デフォルト)",
      write: "inherit",
      sent: { apiProvider: null },
    },
    {
      label: "モデル",
      definition: {
        type: "choice",
        options: choices([
          ["inherit", "全体の設定と同じ (opus)"],
          ["opus", "opus"],
          ["sonnet", "sonnet"],
          ["haiku", "haiku"],
        ]),
        editable: true,
      },
      shown: "opus",
      write: "inherit",
      sent: { model: null },
    },
    {
      label: "許可の扱い",
      definition: {
        type: "choice",
        options: choices([
          ["bypassPermissions", "確認しない (bypassPermissions)"],
          ["acceptEdits", "編集だけ確認しない (acceptEdits)"],
          ["default", "毎回確認する (default)"],
        ]),
        editable: true,
      },
      shown: "確認しない (bypassPermissions)",
      write: "acceptEdits",
      sent: { permissionMode: "acceptEdits" },
    },
    {
      label: "名前",
      definition: { type: "text", editable: true },
      shown: "shop-api",
      write: "shop",
      sent: { name: "shop" },
    },
    {
      label: "パス",
      definition: { type: "text", editable: false },
      shown: "/Users/me/src/shop-api",
      write: "/tmp/other",
      sent: null,
    },
    {
      label: "既定ブランチ",
      definition: { type: "text", editable: true },
      shown: "main",
      write: "develop",
      sent: { defaultBranch: "develop" },
    },
  ])(
    "$label の欄の定義と、書いた値から API に送る値",
    ({ label, definition, shown, write, sent }) => {
      const setting = projectSettings.find(
        (entry) => projectField(entry, project, undefined, available).label === label,
      )!;
      const {
        name,
        value: _value,
        ...field
      } = projectField(setting, project, undefined, available);

      expect(field).toEqual({ label, ...definition });
      expect(displayValue(projectField(setting, project, undefined, available))).toBe(shown);
      expect(projectPatch(name, write)).toEqual(sent === null ? null : { id: "p1", patch: sent });
    },
  );

  it("エージェントや接続先を替えるときは、その項目だけを送り、後始末はサーバーに任せる", () => {
    expect(projectPatch("project.p1.agent", "codex")).toEqual({
      id: "p1",
      patch: { agent: "codex" },
    });
    expect(projectPatch("project.p1.apiProvider", "ollama-cloud")).toEqual({
      id: "p1",
      patch: { apiProvider: "ollama-cloud" },
    });
    expect(projectPatch("project.p1.apiProvider", "inherit")).toEqual({
      id: "p1",
      patch: { apiProvider: null },
    });
  });

  it("エージェント・API プロバイダー・モデルが「全体の設定と同じ」のプロジェクトでは、実際に使う値を添えて出す", () => {
    const inherited: ProjectSettings = {
      ...project,
      agent: null,
      apiProvider: null,
      model: null,
      modelApiProvider: null,
      resolvedAgent: "claude",
      resolvedApiProvider: "ollama-cloud",
      resolvedModel: "deepseek-v4.1-flash:1214",
    };
    expect([
      displayValue(fieldOf("agent", inherited)),
      displayValue(fieldOf("apiProvider", inherited)),
      displayValue(fieldOf("model", inherited)),
      displayValue(
        fieldOf("model", {
          ...inherited,
          resolvedApiProvider: "default",
          resolvedModel: null,
        }),
      ),
    ]).toEqual([
      "全体の設定と同じ (Claude Code)",
      "全体の設定と同じ (Ollama Cloud)",
      "全体の設定と同じ (deepseek-v4.1-flash:1214)",
      "全体の設定と同じ (Claude Code の既定)",
    ]);
  });

  it("Codex のプロジェクトでは API プロバイダーを OpenAI の読み取り専用で出し、モデルは Codex の候補を出す", () => {
    const codex: ProjectSettings = {
      ...project,
      agent: "codex",
      apiProvider: null,
      model: "gpt-x",
      modelApiProvider: null,
      resolvedAgent: "codex",
      resolvedApiProvider: null,
      resolvedModel: "gpt-x",
    };
    const provider = fieldOf("apiProvider", codex);
    expect({ editable: provider.editable, type: provider.type }).toEqual({
      editable: false,
      type: "text",
    });
    expect(displayValue(provider)).toBe("OpenAI");
    const model = projectField(
      projectSettings.find((entry) => entry.key === "model")!,
      codex,
      [{ id: "gpt-y", displayName: "GPT Y", isDefault: true, apiProvider: null }],
      available,
    );
    expect(model.options).toEqual([
      { value: "inherit", label: "全体の設定と同じ (gpt-x)" },
      { value: "gpt-y", label: "GPT Y" },
      { value: "gpt-x", label: "gpt-x (新しい選択には使えません)", disabled: true },
    ]);
    expect(model.value).toBe("gpt-x");
  });

  it("Claude Code の API プロバイダーは利用可否で Ollama Cloud を無効にし、モデルは選んだ接続先の候補だけを出す", () => {
    const cloud: ProjectSettings = {
      ...project,
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "sonnet",
      modelApiProvider: "default",
      resolvedAgent: "claude",
      resolvedApiProvider: "ollama-cloud",
      resolvedModel: "deepseek-v4.1-flash:1214",
    };
    const provider = projectField(
      projectSettings.find((entry) => entry.key === "apiProvider")!,
      cloud,
      undefined,
      [
        { id: "default", available: true },
        { id: "ollama-cloud", available: false },
        { id: "fireworks", available: true },
      ],
    );
    expect(provider.options).toEqual([
      { value: "inherit", label: "全体の設定と同じ (Ollama Cloud)" },
      { value: "default", label: "デフォルト" },
      { value: "ollama-cloud", label: "Ollama Cloud", disabled: true },
      { value: "fireworks", label: "Fireworks" },
    ]);
    const model = fieldOf("model", cloud, [
      {
        id: "deepseek-v4.1-flash:1214",
        displayName: "deepseek-v4.1-flash:1214 (既定)",
        isDefault: true,
        apiProvider: "ollama-cloud",
      },
    ]);
    expect(model.value).toBe("inherit");
    expect(model.options).toEqual([
      {
        value: "inherit",
        label: "全体の設定と同じ (deepseek-v4.1-flash:1214)",
      },
      {
        value: "deepseek-v4.1-flash:1214",
        label: "deepseek-v4.1-flash:1214 (既定)",
      },
    ]);
    const fallback = fieldOf("model", cloud);
    expect(fallback.options?.map(({ value }) => value)).toEqual([
      "inherit",
      "deepseek-v4.1-flash:1214",
    ]);
  });

  it("（US-097）Fireworks は利用可否で無効にし、選んだときのモデルの候補は固定の 1 件だけにする", () => {
    const fireworks: ProjectSettings = {
      ...project,
      agent: "claude",
      apiProvider: "fireworks",
      model: "deepseek-v4p1-flash-1214-ultrafast",
      modelApiProvider: "fireworks",
      resolvedAgent: "claude",
      resolvedApiProvider: "fireworks",
      resolvedModel: "deepseek-v4p1-flash-1214-ultrafast",
    };
    const provider = projectField(
      projectSettings.find((entry) => entry.key === "apiProvider")!,
      fireworks,
      undefined,
      [
        { id: "default", available: true },
        { id: "ollama-cloud", available: true },
        { id: "fireworks", available: false },
      ],
    );
    expect(provider.options).toEqual([
      { value: "inherit", label: "全体の設定と同じ (Fireworks)" },
      { value: "default", label: "デフォルト" },
      { value: "ollama-cloud", label: "Ollama Cloud" },
      { value: "fireworks", label: "Fireworks", disabled: true },
    ]);
    const fireworksRows = [
      {
        id: "deepseek-v4p1-flash-1214-ultrafast",
        displayName: "deepseek-v4p1-flash-1214-ultrafast (既定)",
        isDefault: true,
        apiProvider: "fireworks" as const,
      },
    ];
    for (const model of [fieldOf("model", fireworks, fireworksRows), fieldOf("model", fireworks)]) {
      expect(model.value).toBe("deepseek-v4p1-flash-1214-ultrafast");
      expect(model.options).toEqual([
        { value: "inherit", label: "全体の設定と同じ (deepseek-v4p1-flash-1214-ultrafast)" },
        {
          value: "deepseek-v4p1-flash-1214-ultrafast",
          label: "deepseek-v4p1-flash-1214-ultrafast (既定)",
        },
      ]);
    }
  });
});

describe("接続先の利用可否の案内", () => {
  const providers = (ollama: boolean, fireworks: boolean) => [
    { id: "default" as const, available: true },
    { id: "ollama-cloud" as const, available: ollama },
    { id: "fireworks" as const, available: fireworks },
  ];
  it("両方のキーが無いときは、Ollama Cloud と Fireworks の案内を、この順に 2 つ出す", () => {
    expect(providerNotices(providers(false, false), false)).toEqual([
      "Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY を設定して再起動してください。",
      "Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。",
    ]);
  });
});
