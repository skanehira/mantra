import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it } from "vite-plus/test";
import { conversationFixture, snapshot } from "../../phone/phone.test-support";
import { ConversationApiError } from "../../lib/conversation/api";
import type { ConversationApi } from "../../lib/conversation/types";
import { ConversationStore } from "../../lib/conversation/conversation-store";
import { ConversationSettings } from "./ConversationSettings";

function renderSettings(store: ConversationStore) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ConversationSettings store={store} />
    </SWRConfig>,
  );
}

afterEach(() => cleanup());

function settings(options: Partial<Pick<ConversationApi, "models">> = {}) {
  const data = snapshot({ title: "在庫の調査" });
  const fixture = conversationFixture(data);
  const store = new ConversationStore(
    "c1",
    { ...fixture.api, ...options },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  renderSettings(store);
  const field = screen.getByRole("textbox", { name: "題名" }) as HTMLInputElement;
  const button = screen.getByRole("button", { name: "変える" });
  return { data, fixture, store, field, button };
}

it("題名の欄に 100 文字を超える題名を打つと、「変える」を押せず、欄の下に理由が出る", async () => {
  const { field, button } = settings();

  await act(async () => fireEvent.change(field, { target: { value: "😀".repeat(101) } }));

  expect({
    disabled: (button as HTMLButtonElement).disabled,
    alert: screen.getByRole("alert").textContent,
  }).toEqual({
    disabled: true,
    alert: "題名は 100 文字までです。",
  });
});

it("ほかの端末で題名が変わると、書き換えていない欄は新しい題名になり、書き換えている欄は文字を保つ", async () => {
  const { data, store, field } = settings();

  data.conversation = { ...data.conversation, title: "決済 API のリトライ上限" };
  await act(() => store.refresh());
  const untouched = field.value;
  fireEvent.change(field, { target: { value: "手で直している題名" } });
  data.conversation = { ...data.conversation, title: "別の端末で付けた題名" };
  await act(() => store.refresh());

  expect({ untouched, editing: field.value }).toEqual({
    untouched: "決済 API のリトライ上限",
    editing: "手で直している題名",
  });
});

it.each([
  {
    case: "ランナーにつながらない応答",
    error: new ConversationApiError(
      503,
      "runner_unavailable",
      "AI を動かすプロセスにつながりません。",
    ),
    alert: "AI を動かすプロセスにつながりません。",
  },
  {
    case: "つながらない",
    error: new TypeError("Failed to fetch"),
    alert: "題名を変えられませんでした。",
  },
  {
    case: "読めない応答",
    error: new ConversationApiError(
      502,
      "network_error",
      "取得できませんでした。再読み込みしてください。",
    ),
    alert: "題名を変えられませんでした。",
  },
])(
  "題名の保存が $case で失敗すると、欄の文字を保ち、欄の下に $alert を出す",
  async ({ error, alert }) => {
    const { fixture, field, button } = settings();
    fixture.api.renameTitle.mockRejectedValueOnce(error);

    fireEvent.change(field, { target: { value: "決済 API のリトライ上限" } });
    await act(async () => fireEvent.click(button));

    expect({ text: field.value, alert: screen.getByRole("alert").textContent }).toEqual({
      text: "決済 API のリトライ上限",
      alert,
    });
  },
);

it("「変える」を押すと、題名の欄にフォーカスを移し、ダイアログのキーを受け続ける", async () => {
  const { field, button } = settings();
  fireEvent.change(field, { target: { value: "決済 API のリトライ上限" } });
  button.focus();

  await act(async () => fireEvent.click(button));

  expect(field).toHaveFocus();
});

it("題名を保存したあと会話の状態を読み直せなくても、失敗の文を出さずに保存中を抜け、欄と会話の題名は保存した題名になる", async () => {
  const { fixture, store, field, button } = settings();
  fixture.api.get.mockRejectedValueOnce(new TypeError("Failed to fetch"));

  fireEvent.change(field, { target: { value: "決済 API のリトライ上限" } });
  await act(async () => fireEvent.click(button));

  expect({
    requests: fixture.api.renameTitle.mock.calls,
    value: field.value,
    title: store.state.data?.conversation.title,
    readOnly: field.readOnly,
    alert: screen.queryByRole("alert"),
  }).toEqual({
    requests: [["c1", "決済 API のリトライ上限"]],
    value: "決済 API のリトライ上限",
    title: "決済 API のリトライ上限",
    readOnly: false,
    alert: null,
  });
});

it("題名を保存したあとの読み直しでほかの端末が付けた題名が届くと、欄と会話の題名はその題名になる", async () => {
  const { data, fixture, store, field, button } = settings();
  fixture.api.renameTitle.mockImplementationOnce(async (_id, title) => {
    data.conversation = { ...data.conversation, title: "別の端末で付けた題名" };
    return { title };
  });

  fireEvent.change(field, { target: { value: "決済 API のリトライ上限" } });
  await act(async () => fireEvent.click(button));

  expect({ value: field.value, title: store.state.data?.conversation.title }).toEqual({
    value: "別の端末で付けた題名",
    title: "別の端末で付けた題名",
  });
});

const cloudModels = [
  {
    id: "deepseek-v4.1-flash:1214",
    displayName: "deepseek-v4.1-flash:1214 (既定)",
    isDefault: true,
    apiProvider: "ollama-cloud" as const,
  },
  {
    id: "qwen3:cloud",
    displayName: "qwen3:cloud",
    isDefault: false,
    apiProvider: "ollama-cloud" as const,
  },
];
const available = [
  { id: "default" as const, available: true },
  { id: "ollama-cloud" as const, available: true },
  { id: "fireworks" as const, available: true },
];
const fireworksModel = "deepseek-v4p1-flash-1214-ultrafast";
const fireworksModels = [
  {
    id: fireworksModel,
    displayName: `${fireworksModel} (既定)`,
    isDefault: true,
    apiProvider: "fireworks" as const,
  },
];

it("Codex の会話では API プロバイダーが OpenAI の読み取り専用になり、モデル欄は出ない", async () => {
  const { data, store } = settings();
  data.conversation = { ...data.conversation, agent: "codex", apiProvider: null };
  await act(() => store.refresh());
  expect(screen.getByText("OpenAI").tagName).toBe("SPAN");
  expect(screen.queryByRole("combobox", { name: "API プロバイダー" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "モデル" })).toBeNull();
});

it("接続先だけを選び直すと送信先と回答の破棄を知らせ、引き継ぎの案内は出さない", async () => {
  const { data, store, fixture } = settings({
    models: async (agent) =>
      agent === "claude"
        ? { models: cloudModels, apiProviders: available }
        : { models: [], apiProviders: [] },
  });
  data.agentSwitchPreview = { handoff: true, discardsAnswers: true };
  await act(() => store.refresh());
  await waitFor(() => expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeEnabled());
  const select = screen.getByRole("combobox", { name: "API プロバイダー" });
  fireEvent.change(select, { target: { value: "ollama-cloud" } });
  expect(
    screen.getByText("次の指示と一緒に、これまでの発言やツールの結果も Ollama Cloud に送ります。"),
  ).toBeVisible();
  expect(
    screen.queryByText(
      "次の指示から、選んだエージェントを使います。会話の履歴と作業場所は残ります。",
    ),
  ).toBeNull();
  expect(
    screen.getByText("未回答の質問は履歴に残ります。書きかけの回答は破棄します。"),
  ).toBeVisible();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "切り替える" })));
  expect(fixture.api.switchAgent).toHaveBeenCalledWith(
    "c1",
    "claude",
    0,
    "ollama-cloud",
    "deepseek-v4.1-flash:1214",
  );
});

it("モデルだけを替えると送信先の案内は出さず、選んだモデルを個別指定として送る", async () => {
  const { fixture } = settings();
  fireEvent.change(screen.getByRole("combobox", { name: "モデル" }), {
    target: { value: "sonnet" },
  });
  expect(screen.queryByText(/これまでの発言やツールの結果も/)).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "切り替える" })));
  expect(fixture.api.switchAgent).toHaveBeenCalledWith("c1", "claude", 0, "default", "sonnet");
});

it("Ollama Cloud で既定のモデルが一覧に無いときはモデルを選ぶまで切り替えを無効にし、接続先とモデルをまとめて送る", async () => {
  const { fixture } = settings({
    models: async (agent, apiProvider) =>
      agent === "claude"
        ? {
            models:
              apiProvider === "ollama-cloud"
                ? cloudModels.filter((model) => model.id !== "deepseek-v4.1-flash:1214")
                : [],
            apiProviders: available,
          }
        : { models: [], apiProviders: [] },
  });
  await waitFor(() => expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeEnabled());
  fireEvent.change(screen.getByRole("combobox", { name: "API プロバイダー" }), {
    target: { value: "ollama-cloud" },
  });
  expect(
    await screen.findByText("既定のモデルを利用できません。別のモデルを選んでください。"),
  ).toBeVisible();
  const save = screen.getByRole("button", { name: "切り替える" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  await act(async () =>
    fireEvent.change(screen.getByRole("combobox", { name: "モデル" }), {
      target: { value: "qwen3:cloud" },
    }),
  );
  expect(
    screen.queryByText("既定のモデルを利用できません。別のモデルを選んでください。"),
  ).toBeNull();
  expect(save.disabled).toBe(false);
  await act(async () => fireEvent.click(save));
  expect(fixture.api.switchAgent).toHaveBeenCalledWith(
    "c1",
    "claude",
    0,
    "ollama-cloud",
    "qwen3:cloud",
  );
});

it("キーのない環境では Ollama Cloud を選べず、理由を出し、デフォルトは選んだままにできる", async () => {
  settings({
    models: async () => ({
      models: [],
      apiProviders: [
        { id: "default", available: true },
        { id: "ollama-cloud", available: false },
      ],
    }),
  });
  await waitFor(() =>
    expect(screen.getByText(/Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY/)).toBeVisible(),
  );
  expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "API プロバイダー" })).toBeEnabled();
});

it("利用可否の取得に失敗したときは Ollama Cloud を選べず、理由を出す", async () => {
  settings({
    models: async () => {
      throw new Error("つながりません");
    },
  });
  expect(await screen.findByText("接続先の利用可否を確認できませんでした。")).toBeVisible();
  expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeDisabled();
});

it("モデルの取得に失敗しても既定と保存済みの候補を残し、開き直すと取り直す", async () => {
  const data = snapshot({
    title: "在庫の調査",
    agent: "claude",
    apiProvider: "ollama-cloud",
    modelOverride: null,
  });
  const fixture = conversationFixture(data);
  let fail = true;
  const models = async (agent: "claude" | "codex", apiProvider?: "default" | "ollama-cloud") => {
    if (apiProvider === "ollama-cloud" && fail) throw new Error("一覧を読めませんでした");
    if (apiProvider === "ollama-cloud") return { models: cloudModels, apiProviders: available };
    if (agent === "claude") return { models: [], apiProviders: available };
    return { models: [], apiProviders: [] };
  };
  const store = new ConversationStore(
    "c1",
    { ...fixture.api, models },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  const view = renderSettings(store);
  await waitFor(() =>
    expect(screen.getByText(/Ollama Cloud のモデルの一覧を読み込めませんでした/)).toBeVisible(),
  );
  expect(
    screen.getByRole("option", { name: "deepseek-v4.1-flash:1214 (既定)" }),
  ).toBeInTheDocument();
  view.unmount();
  fail = false;
  renderSettings(store);
  expect(await screen.findByRole("option", { name: "qwen3:cloud" })).toBeInTheDocument();
});

it("長いモデル名は選択欄の下に全体を折り返して出し、保存できる", async () => {
  const long = "deepseek-v4.1-flash:1214-some-very-long-model-id";
  const data = snapshot({
    title: "在庫の調査",
    agent: "claude",
    apiProvider: "ollama-cloud",
    modelOverride: long,
    resolvedModel: long,
    inheritedModel: "deepseek-v4.1-flash:1214",
    inheritsProjectModel: false,
  });
  const fixture = conversationFixture(data);
  const store = new ConversationStore(
    "c1",
    {
      ...fixture.api,
      models: async (agent, apiProvider) =>
        agent === "claude"
          ? {
              models:
                apiProvider === "ollama-cloud"
                  ? [
                      {
                        id: long,
                        displayName: long,
                        isDefault: false,
                        apiProvider: "ollama-cloud" as const,
                      },
                    ]
                  : [],
              apiProviders: available,
            }
          : { models: [], apiProviders: [] },
    },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  renderSettings(store);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "モデル" })).toHaveValue(long));
  expect([...document.querySelectorAll("p")].some((element) => element.textContent === long)).toBe(
    true,
  );
});

it("保存に失敗すると理由を出し、もう一度操作できる状態に戻る", async () => {
  const { fixture } = settings();
  fixture.api.switchAgent.mockRejectedValueOnce(
    new ConversationApiError(409, "conflict", "AI の設定が変更されました。"),
  );
  fireEvent.change(screen.getByRole("combobox", { name: "モデル" }), {
    target: { value: "sonnet" },
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "切り替える" })));
  expect(await screen.findByRole("alert")).toHaveTextContent("AI の設定が変更されました。");
  fireEvent.change(screen.getByRole("combobox", { name: "モデル" }), {
    target: { value: "haiku" },
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "切り替える" })));
  expect(fixture.api.switchAgent).toHaveBeenLastCalledWith("c1", "claude", 0, "default", "haiku");
});

it("変更できない状態では現在値を表示し、理由を出す", async () => {
  const { data, store } = settings();
  data.conversation = {
    ...data.conversation,
    agent: "claude",
    apiProvider: "ollama-cloud",
    modelOverride: "deepseek-v4.1-flash:1214",
    resolvedModel: "deepseek-v4.1-flash:1214",
    agentSwitchBlocked: "AI の作業や回答待ちが終わると切り替えられます。",
  };
  await act(() => store.refresh());
  expect(screen.getByText("Claude Code")).toBeVisible();
  expect(screen.getByText("Ollama Cloud")).toBeVisible();
  expect(screen.getByText("deepseek-v4.1-flash:1214")).toBeVisible();
  expect(screen.getByText("AI の作業や回答待ちが終わると切り替えられます。")).toBeVisible();
  expect(screen.queryByRole("button", { name: "切り替える" })).toBeNull();
});

const projectSettingsFixture = {
  id: "p1",
  name: "shop-api",
  path: "/project",
  defaultBranch: "main",
  permissionMode: "bypassPermissions" as const,
  agent: null,
  apiProvider: null,
  model: null,
  modelApiProvider: null,
  resolvedAgent: "claude" as const,
  resolvedApiProvider: "ollama-cloud" as const,
  resolvedModel: "deepseek-v4.1-flash:1214",
  settingsRevision: 1,
  stopTargetCount: 0,
};
const claudeModels = async (agent: "claude" | "codex", apiProvider?: "default" | "ollama-cloud") =>
  agent === "claude"
    ? { models: apiProvider === "ollama-cloud" ? cloudModels : [], apiProviders: available }
    : { models: [], apiProviders: [] };

it("保存済みの個別モデルを解除する選択肢を選ぶと個別指定なしになり、null を送って保存できる", async () => {
  const data = snapshot({
    title: "在庫の調査",
    agent: "claude",
    apiProvider: "default",
    modelOverride: "sonnet",
    resolvedModel: "sonnet",
    inheritedModel: "sonnet",
    inheritsProjectModel: true,
  });
  const fixture = conversationFixture(data);
  const store = new ConversationStore(
    "c1",
    { ...fixture.api, models: claudeModels },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  renderSettings(store);
  await waitFor(() => expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeEnabled());
  const select = screen.getByRole("combobox", { name: "モデル" }) as HTMLSelectElement;
  expect(select.value).toBe("sonnet");
  fireEvent.change(select, { target: { value: "__inherit__" } });
  expect(select.value).toBe("__inherit__");
  const save = screen.getByRole("button", { name: "切り替える" }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  await act(async () => fireEvent.click(save));
  expect(fixture.api.switchAgent).toHaveBeenCalledWith("c1", "claude", 0, "default", null);
});

it("保存済みの Claude Code を選び直すと、保存した接続先とモデルに戻り保存できない", async () => {
  const data = snapshot({
    title: "在庫の調査",
    agent: "claude",
    apiProvider: "ollama-cloud",
    modelOverride: "qwen3:cloud",
    resolvedModel: "qwen3:cloud",
    inheritedModel: "deepseek-v4.1-flash:1214",
    inheritsProjectModel: false,
  });
  const fixture = conversationFixture(data);
  const store = new ConversationStore(
    "c1",
    { ...fixture.api, models: claudeModels },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  renderSettings(store);
  const agent = screen.getByRole("combobox", { name: "エージェント" });
  fireEvent.change(agent, { target: { value: "codex" } });
  expect(screen.getByText("OpenAI")).toBeVisible();
  fireEvent.change(agent, { target: { value: "claude" } });
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "モデル" })).toHaveValue("qwen3:cloud"),
  );
  expect(screen.getByRole("combobox", { name: "API プロバイダー" })).toHaveValue("ollama-cloud");
  expect((screen.getByRole("button", { name: "切り替える" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

it("Codex の会話で Claude Code を選ぶと、プロジェクトの接続先で始まり、個別指定なしで保存する", async () => {
  const data = snapshot({ title: "在庫の調査", agent: "codex", apiProvider: null });
  const fixture = conversationFixture(data);
  fixture.api.projectSettings.mockResolvedValue(projectSettingsFixture);
  const store = new ConversationStore(
    "c1",
    { ...fixture.api, models: claudeModels },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  renderSettings(store);
  await waitFor(() => expect(fixture.api.projectSettings).toHaveBeenCalledWith("p1"));
  fireEvent.change(screen.getByRole("combobox", { name: "エージェント" }), {
    target: { value: "claude" },
  });
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "API プロバイダー" })).toHaveValue("ollama-cloud"),
  );
  expect(screen.getByRole("combobox", { name: "モデル" })).toHaveValue("__inherit__");
  await waitFor(() => expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeEnabled());
  const save = screen.getByRole("button", { name: "切り替える" }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  await act(async () => fireEvent.click(save));
  expect(fixture.api.switchAgent).toHaveBeenCalledWith("c1", "claude", 0, "ollama-cloud", null);
});

it("Codex の会話でプロジェクトの読み込みが終わる前に Claude Code を選んでも、届いた接続先に切り替える", async () => {
  const data = snapshot({ title: "在庫の調査", agent: "codex", apiProvider: null });
  const fixture = conversationFixture(data);
  let resolveProject!: (value: typeof projectSettingsFixture) => void;
  fixture.api.projectSettings.mockReturnValue(
    new Promise((resolve) => {
      resolveProject = resolve;
    }),
  );
  const store = new ConversationStore(
    "c1",
    { ...fixture.api, models: claudeModels },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  renderSettings(store);
  fireEvent.change(screen.getByRole("combobox", { name: "エージェント" }), {
    target: { value: "claude" },
  });
  expect(screen.getByRole("combobox", { name: "API プロバイダー" })).toHaveValue("default");
  await act(async () => resolveProject(projectSettingsFixture));
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "API プロバイダー" })).toHaveValue("ollama-cloud"),
  );
});

it("モデル一覧の取得に失敗しても、別の接続先で保存したモデルを Ollama Cloud の候補に出さない", async () => {
  const data = snapshot({
    title: "在庫の調査",
    agent: "claude",
    apiProvider: "default",
    modelOverride: "sonnet",
    resolvedModel: "sonnet",
    inheritedModel: "sonnet",
    inheritsProjectModel: true,
  });
  const fixture = conversationFixture(data);
  const store = new ConversationStore(
    "c1",
    {
      ...fixture.api,
      models: async (agent, apiProvider) => {
        if (agent === "claude" && apiProvider === "ollama-cloud")
          throw new Error("一覧を読めませんでした");
        return { models: [], apiProviders: available };
      },
    },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  renderSettings(store);
  await waitFor(() => expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeEnabled());
  fireEvent.change(screen.getByRole("combobox", { name: "API プロバイダー" }), {
    target: { value: "ollama-cloud" },
  });
  await screen.findByText(/Ollama Cloud のモデルの一覧を読み込めませんでした/);
  expect(
    [...screen.getByRole("combobox", { name: "モデル" }).querySelectorAll("option")].map(
      (option) => option.textContent,
    ),
  ).toEqual(["接続先の既定 (deepseek-v4.1-flash:1214)", "deepseek-v4.1-flash:1214 (既定)"]);
});

it("（US-097）会話の接続先を Fireworks に選び直すと、Fireworks の固定のモデルを選び、送信先を知らせて接続先とモデルをまとめて送る", async () => {
  const { fixture } = settings({
    models: async (agent, apiProvider) =>
      agent === "claude"
        ? {
            models: apiProvider === "fireworks" ? fireworksModels : [],
            apiProviders: [
              { id: "default" as const, available: true },
              { id: "ollama-cloud" as const, available: false },
              { id: "fireworks" as const, available: true },
            ],
          }
        : { models: [], apiProviders: [] },
  });
  await waitFor(() => expect(screen.getByRole("option", { name: "Fireworks" })).toBeEnabled());
  fireEvent.change(screen.getByRole("combobox", { name: "API プロバイダー" }), {
    target: { value: "fireworks" },
  });
  expect(
    screen.getByText("次の指示と一緒に、これまでの発言やツールの結果も Fireworks に送ります。"),
  ).toBeVisible();
  expect(screen.getByRole("combobox", { name: "モデル" })).toHaveValue(fireworksModel);
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("option")
        .map((option) => option.textContent)
        .filter((text) => text?.includes("deepseek")),
    ).toEqual([`接続先の既定 (${fireworksModel})`, `${fireworksModel} (既定)`]),
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "切り替える" })));
  expect(fixture.api.switchAgent).toHaveBeenCalledWith(
    "c1",
    "claude",
    0,
    "fireworks",
    fireworksModel,
  );
});

it("（US-097）FIREWORKS_API_KEY の無い環境では会話の接続先に Fireworks を選べず、キーの案内を出す", async () => {
  settings({
    models: async () => ({
      models: [],
      apiProviders: [
        { id: "default", available: true },
        { id: "ollama-cloud", available: true },
        { id: "fireworks", available: false },
      ],
    }),
  });
  expect(
    await screen.findByText(
      "Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。",
    ),
  ).toBeVisible();
  expect(screen.getByRole("option", { name: "Fireworks" })).toBeDisabled();
  expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeEnabled();
});
