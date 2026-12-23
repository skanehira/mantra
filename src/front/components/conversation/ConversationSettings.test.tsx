import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, expect, it } from "vite-plus/test";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { deferred } from "../../deferred.test-support";
import { conversationFixture, snapshot } from "../../phone/phone.test-support";
import { ConversationApiError } from "../../lib/conversation/api";
import type { ConversationApi } from "../../lib/conversation/types";
import { ConversationStore } from "../../lib/conversation/conversation-store";
import { ConversationSettings, openConversationSettings } from "./ConversationSettings";

function renderSettings(store: ConversationStore) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ConversationSettings store={store} />
    </SWRConfig>,
  );
}

afterEach(() => cleanup());

function makeStore(options: Partial<Pick<ConversationApi, "models">> = {}) {
  const data = snapshot({ title: "在庫の調査" });
  const fixture = conversationFixture(data);
  const store = new ConversationStore(
    "c1",
    { ...fixture.api, ...options },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  return { data, fixture, store };
}

function settings(options: Partial<Pick<ConversationApi, "models">> = {}) {
  const { data, fixture, store } = makeStore(options);
  renderSettings(store);
  const field = screen.getByRole("textbox", { name: "題名" }) as HTMLInputElement;
  const button = screen.getByRole("button", { name: "変える" });
  return { data, fixture, store, field, button };
}

function openDialog(store: ConversationStore) {
  const controller = new BufferController();
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Layout controller={controller} main={<div />} />
    </SWRConfig>,
  );
  act(() => {
    openConversationSettings(store, controller);
  });
  const dialog = screen.getByRole("dialog", { name: "会話の設定" });
  return { controller, dialog, inDialog: within(dialog) };
}

const press = async (key: string, init: KeyboardEventInit = {}) => {
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
  });
};

function openSelect(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
  return screen.getByRole("menu", { name: `${label}の選択肢` });
}

async function choose(label: string, option: string | RegExp) {
  const menu = openSelect(label);
  await act(async () => {
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: option }));
  });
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
  expect(screen.queryByRole("button", { name: "API プロバイダー" })).toBeNull();
  expect(screen.queryByRole("button", { name: "モデル" })).toBeNull();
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
  const menu = openSelect("API プロバイダー");
  const ollama = within(menu).getByRole("menuitemradio", { name: "Ollama Cloud" });
  await waitFor(() => expect(ollama).toBeEnabled());
  await act(async () => fireEvent.click(ollama));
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
  const model = screen.getByRole("button", { name: "モデル" });
  await choose("モデル", "sonnet");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(model).toHaveTextContent("sonnet");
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
  const menu = openSelect("API プロバイダー");
  const ollama = within(menu).getByRole("menuitemradio", { name: "Ollama Cloud" });
  await waitFor(() => expect(ollama).toBeEnabled());
  await act(async () => fireEvent.click(ollama));
  expect(
    await screen.findByText("既定のモデルを利用できません。別のモデルを選んでください。"),
  ).toBeVisible();
  const save = screen.getByRole("button", { name: "切り替える" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  const modelMenu = openSelect("モデル");
  expect(
    within(modelMenu)
      .getAllByRole("menuitemradio")
      .map((item) => item.getAttribute("value")),
  ).toEqual(["__inherit__", "qwen3:cloud"]);
  await act(async () =>
    fireEvent.click(within(modelMenu).getByRole("menuitemradio", { name: "qwen3:cloud" })),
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
  const menu = openSelect("API プロバイダー");
  expect(within(menu).getByRole("menuitemradio", { name: "Ollama Cloud" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "API プロバイダー" })).toBeEnabled();
});

it("利用可否の取得に失敗したときは Ollama Cloud を選べず、理由を出す", async () => {
  settings({
    models: async () => {
      throw new Error("つながりません");
    },
  });
  expect(await screen.findByText("接続先の利用可否を確認できませんでした。")).toBeVisible();
  const menu = openSelect("API プロバイダー");
  expect(within(menu).getByRole("menuitemradio", { name: "Ollama Cloud" })).toBeDisabled();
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
  const firstMenu = openSelect("モデル");
  expect(
    within(firstMenu).getByRole("menuitemradio", { name: "deepseek-v4.1-flash:1214 (既定)" }),
  ).toBeInTheDocument();
  view.unmount();
  fail = false;
  renderSettings(store);
  const secondMenu = openSelect("モデル");
  expect(
    await within(secondMenu).findByRole("menuitemradio", { name: "qwen3:cloud" }),
  ).toBeInTheDocument();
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
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent(long),
  );
  expect([...document.querySelectorAll("p")].some((element) => element.textContent === long)).toBe(
    true,
  );
});

it("保存に失敗すると理由を出し、もう一度操作できる状態に戻る", async () => {
  const { fixture } = settings();
  fixture.api.switchAgent.mockRejectedValueOnce(
    new ConversationApiError(409, "conflict", "AI の設定が変更されました。"),
  );
  await choose("モデル", "sonnet");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "切り替える" })));
  expect(await screen.findByRole("alert")).toHaveTextContent("AI の設定が変更されました。");
  await choose("モデル", "haiku");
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
  const model = screen.getByRole("button", { name: "モデル" });
  expect(model).toHaveTextContent("sonnet");
  await choose("モデル", "プロジェクトに従う (sonnet)");
  expect(model).toHaveTextContent("プロジェクトに従う (sonnet)");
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
  await choose("エージェント", "Codex");
  expect(screen.getByText("OpenAI")).toBeVisible();
  await choose("エージェント", "Claude Code");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent("qwen3:cloud"),
  );
  expect(screen.getByRole("button", { name: "API プロバイダー" })).toHaveTextContent(
    "Ollama Cloud",
  );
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
  await choose("エージェント", "Claude Code");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "API プロバイダー" })).toHaveTextContent(
      "Ollama Cloud",
    ),
  );
  expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent(
    "接続先の既定 (deepseek-v4.1-flash:1214)",
  );
  const save = screen.getByRole("button", { name: "切り替える" }) as HTMLButtonElement;
  await waitFor(() => expect(save.disabled).toBe(false));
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
  await choose("エージェント", "Claude Code");
  expect(screen.getByRole("button", { name: "API プロバイダー" })).toHaveTextContent("デフォルト");
  await act(async () => resolveProject(projectSettingsFixture));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "API プロバイダー" })).toHaveTextContent(
      "Ollama Cloud",
    ),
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
  const providerMenu = openSelect("API プロバイダー");
  const ollama = within(providerMenu).getByRole("menuitemradio", { name: "Ollama Cloud" });
  await waitFor(() => expect(ollama).toBeEnabled());
  await act(async () => fireEvent.click(ollama));
  await screen.findByText(/Ollama Cloud のモデルの一覧を読み込めませんでした/);
  const modelMenu = openSelect("モデル");
  expect(
    within(modelMenu).getByRole("menuitemradio", {
      name: "接続先の既定 (deepseek-v4.1-flash:1214)",
    }),
  ).toBeInTheDocument();
  expect(
    within(modelMenu).getByRole("menuitemradio", { name: "deepseek-v4.1-flash:1214 (既定)" }),
  ).toBeInTheDocument();
  expect(within(modelMenu).getAllByRole("menuitemradio")).toHaveLength(2);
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
  const providerMenu = openSelect("API プロバイダー");
  const fireworks = within(providerMenu).getByRole("menuitemradio", { name: "Fireworks" });
  await waitFor(() => expect(fireworks).toBeEnabled());
  await act(async () => fireEvent.click(fireworks));
  expect(
    screen.getByText("次の指示と一緒に、これまでの発言やツールの結果も Fireworks に送ります。"),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent(fireworksModel);
  const modelMenu = openSelect("モデル");
  await waitFor(() =>
    expect(
      within(modelMenu).getByRole("menuitemradio", { name: `${fireworksModel} (既定)` }),
    ).toBeInTheDocument(),
  );
  expect(
    within(modelMenu).getByRole("menuitemradio", { name: `接続先の既定 (${fireworksModel})` }),
  ).toBeInTheDocument();
  expect(within(modelMenu).getAllByRole("menuitemradio")).toHaveLength(2);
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
  const menu = openSelect("API プロバイダー");
  expect(within(menu).getByRole("menuitemradio", { name: "Fireworks" })).toBeDisabled();
  expect(within(menu).getByRole("menuitemradio", { name: "Ollama Cloud" })).toBeEnabled();
});

it("（US-024）PC の会話の設定で j / k (と ↓ / ↑) で操作先を移り、選択欄の Enter で候補の一覧を開き、j / k (と ↓ / ↑) で選んで Enter で決められる", async () => {
  const { store, fixture } = makeStore();
  const { dialog, inDialog } = openDialog(store);
  const agent = inDialog.getByRole("button", { name: "エージェント" });
  const provider = inDialog.getByRole("button", { name: "API プロバイダー" });
  const model = inDialog.getByRole("button", { name: "モデル" });

  await press("j");
  expect(agent).toHaveFocus();
  await press("j");
  expect(provider).toHaveFocus();
  await press("ArrowDown");
  expect(model).toHaveFocus();
  await press("Enter");
  const modelMenu = inDialog.getByRole("menu", { name: "モデルの選択肢" });
  expect(
    within(modelMenu).getByRole("menuitemradio", { name: "接続先の既定 (Claude Code の既定)" }),
  ).toHaveFocus();
  await press("Escape");
  expect(inDialog.queryByRole("menu")).toBeNull();
  expect(model).toHaveFocus();
  await press("k");
  expect(provider).toHaveFocus();
  await press("ArrowUp");
  expect(agent).toHaveFocus();
  await press("k");
  expect(agent).toHaveFocus();

  await press("Enter");
  const menu = inDialog.getByRole("menu", { name: "エージェントの選択肢" });
  expect(within(menu).getByRole("menuitemradio", { name: "Claude Code" })).toHaveFocus();
  await press("j");
  expect(within(menu).getByRole("menuitemradio", { name: "Codex" })).toHaveFocus();
  await press("ArrowUp");
  expect(within(menu).getByRole("menuitemradio", { name: "Claude Code" })).toHaveFocus();
  await press("ArrowDown");
  expect(within(menu).getByRole("menuitemradio", { name: "Codex" })).toHaveFocus();
  await press("Enter");

  expect(inDialog.queryByRole("menu")).toBeNull();
  expect(agent).toHaveFocus();
  expect(agent).toHaveTextContent("Codex");
  expect(inDialog.getByRole("button", { name: "切り替える" })).toBeEnabled();
  expect(dialog).toBeVisible();

  const pending = deferred<Awaited<ReturnType<ConversationApi["switchAgent"]>>>();
  fixture.api.switchAgent.mockReturnValueOnce(pending.promise);
  const switchButton = inDialog.getByRole("button", { name: "切り替える" });
  await press("j");
  expect(switchButton).toHaveFocus();
  await press("Enter");
  expect(switchButton).toBeDisabled();
  await act(async () => {
    pending.resolve({ agent: "codex", apiProvider: null, modelOverride: null, agentRevision: 1 });
  });
  expect(fixture.api.switchAgent).toHaveBeenCalledWith("c1", "codex", 0, null, null);
});

it("（US-024）PC の会話の設定で候補の一覧を Esc で閉じると値は変わらず選択欄にフォーカスが戻り、一覧が閉じているときの Esc でダイアログを閉じ、Tab で 閉じる に移って Enter でもダイアログを閉じる", async () => {
  const { store } = makeStore();
  const { controller, inDialog } = openDialog(store);
  const agent = inDialog.getByRole("button", { name: "エージェント" });

  await press("j");
  await press("Enter");
  await press("j");
  expect(inDialog.getByRole("menuitemradio", { name: "Codex" })).toHaveFocus();
  await press("Escape");

  expect(inDialog.queryByRole("menu")).toBeNull();
  expect(agent).toHaveFocus();
  expect(agent).toHaveTextContent("Claude Code");
  await press("Escape");
  expect(screen.queryByRole("dialog", { name: "会話の設定" })).toBeNull();

  act(() => {
    openConversationSettings(store, controller);
  });
  const reopened = screen.getByRole("dialog", { name: "会話の設定" });
  const closeButton = within(reopened).getByRole("button", { name: "閉じる" });
  await press("Tab");
  expect(closeButton).toHaveFocus();
  await press("Enter");
  expect(screen.queryByRole("dialog", { name: "会話の設定" })).toBeNull();
});

it("（US-024）PC の会話の設定で候補の一覧が開いているとき、Tab と Shift+Tab は選ばずに一覧を閉じて次の / 前の移動先へ移り、一覧と選択欄の外を押すと選ばずに閉じる", async () => {
  const { store } = makeStore();
  const { inDialog } = openDialog(store);
  const agent = inDialog.getByRole("button", { name: "エージェント" });
  const provider = inDialog.getByRole("button", { name: "API プロバイダー" });
  const title = inDialog.getByRole("textbox", { name: "題名" });

  await press("j");
  expect(agent).toHaveFocus();
  await press("Enter");
  await press("j");
  expect(inDialog.getByRole("menuitemradio", { name: "Codex" })).toHaveFocus();
  await press("Tab");

  expect(inDialog.queryByRole("menu")).toBeNull();
  expect(agent).toHaveTextContent("Claude Code");
  expect(provider).toHaveFocus();

  await press("k");
  expect(agent).toHaveFocus();
  await press("Enter");
  await press("j");
  await press("Tab", { shiftKey: true });

  expect(inDialog.queryByRole("menu")).toBeNull();
  expect(agent).toHaveTextContent("Claude Code");
  expect(title).toHaveFocus();

  await press("Tab");
  expect(agent).toHaveFocus();
  await press("Enter");
  await press("j");
  await act(async () => fireEvent.click(provider));

  expect(inDialog.queryByRole("menu", { name: "エージェントの選択肢" })).toBeNull();
  expect(agent).toHaveTextContent("Claude Code");
  expect(inDialog.getByRole("menu", { name: "API プロバイダーの選択肢" })).toBeVisible();
});

it("（US-024）PC の会話の設定の候補の一覧で j / k は選べない候補を飛ばして端で止まる", async () => {
  const { store } = makeStore({
    models: async (agent) =>
      agent === "claude"
        ? {
            models: [],
            apiProviders: [
              { id: "default", available: true },
              { id: "ollama-cloud", available: false },
              { id: "fireworks", available: true },
            ],
          }
        : { models: [], apiProviders: [] },
  });
  const { inDialog } = openDialog(store);
  await press("j");
  await press("j");
  const provider = inDialog.getByRole("button", { name: "API プロバイダー" });
  expect(provider).toHaveFocus();
  await press("Enter");
  const menu = inDialog.getByRole("menu", { name: "API プロバイダーの選択肢" });
  const ollama = within(menu).getByRole("menuitemradio", { name: "Ollama Cloud" });
  await waitFor(() => expect(ollama).toBeDisabled());
  expect(within(menu).getByRole("menuitemradio", { name: "デフォルト" })).toHaveFocus();

  await press("j");
  expect(within(menu).getByRole("menuitemradio", { name: "Fireworks" })).toHaveFocus();
  await press("j");
  expect(within(menu).getByRole("menuitemradio", { name: "Fireworks" })).toHaveFocus();
  await press("k");
  expect(within(menu).getByRole("menuitemradio", { name: "デフォルト" })).toHaveFocus();
});

it("（US-024）PC の会話の設定で題名の欄にフォーカスがあるとき、j / k は欄の文字として入り、日本語変換の確定の Enter は変換に使われ、操作先の移動や題名の保存にならない", async () => {
  const { store, fixture } = makeStore();
  const { inDialog } = openDialog(store);
  const field = inDialog.getByRole("textbox", { name: "題名" }) as HTMLInputElement;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
  const user = userEvent.setup();
  await user.type(field, "jk");

  expect(field.value).toBe("在庫の調査jk");
  expect(field).toHaveFocus();
  fireEvent.change(field, { target: { value: "決済 API のリトライ上限" } });
  let composingPassed = false;
  let enterPassed = false;
  await act(async () => {
    composingPassed = fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    enterPassed = fireEvent.keyDown(field, { key: "Enter" });
  });
  expect({
    composingPassed,
    enterPassed,
    focused: document.activeElement === field,
    requests: fixture.api.renameTitle.mock.calls,
  }).toEqual({ composingPassed: true, enterPassed: true, focused: true, requests: [] });
});
