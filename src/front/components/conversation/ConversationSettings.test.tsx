import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { conversationFixture, snapshot } from "../../phone/phone.test-support";
import { ConversationApiError } from "../../lib/conversation/api";
import type { ConversationApi } from "../../lib/conversation/types";
import { ConversationStore } from "../../lib/conversation/conversation-store";
import { ConversationSettings } from "./ConversationSettings";

afterEach(() => cleanup());

function settings(options: Partial<Pick<ConversationApi, "dshReady" | "dshModels">> = {}) {
  const data = snapshot({ title: "在庫の調査" });
  const fixture = conversationFixture(data);
  const store = new ConversationStore(
    "c1",
    { ...fixture.api, ...options },
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  render(<ConversationSettings store={store} />);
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

it.each([
  ["claude", "Anthropic"],
  ["codex", "OpenAI"],
] as const)("%s の会話では API プロバイダーが読み取り専用になる", async (agent, label) => {
  const { data, store } = settings();
  data.conversation = { ...data.conversation, agent };
  await act(() => store.refresh());
  expect(screen.getByText(label).tagName).toBe("SPAN");
  expect(screen.queryByRole("combobox", { name: "API プロバイダー" })).toBeNull();
});

it("接続先だけを選び直すと会話の継続と回答の破棄を知らせ、引き継ぎの案内は出さない", async () => {
  const { data, store } = settings({ dshReady: async () => true });
  data.conversation = { ...data.conversation, agent: "dsh", apiProvider: "spark" };
  data.agentSwitchPreview = { handoff: true, discardsAnswers: true };
  await act(() => store.refresh());
  const select = screen.getByRole("combobox", { name: "API プロバイダー" });
  expect(select).toBeEnabled();
  fireEvent.change(select, { target: { value: "ollama-cloud" } });
  expect(
    screen.getByText("次の指示から、選んだ接続先を使います。AI は同じ会話の文脈のまま続けます。"),
  ).toBeVisible();
  expect(
    screen.queryByText(
      "次の指示から、選んだエージェントを使います。会話の履歴と作業場所は残ります。",
    ),
  ).toBeNull();
  const warning = screen.getByText("未回答の質問は履歴に残ります。書きかけの回答は破棄します。");
  expect(warning).toBeVisible();
  fireEvent.change(select, { target: { value: "spark" } });
  expect(warning).not.toBeInTheDocument();
});

it("選んでいる接続先が使えるときは、使えない別の接続先の理由を出さない", async () => {
  const { data, store } = settings({
    dshReady: async () => true,
    dshModels: async () => ({
      models: [{ id: "v4", displayName: "Spark V4", isDefault: true, apiProvider: "spark" }],
      apiProviders: [
        { id: "spark", available: true },
        { id: "ollama-cloud", available: true },
        { id: "deepseek-cloud", available: false },
      ],
    }),
  });
  data.conversation = { ...data.conversation, agent: "dsh", apiProvider: "ollama-cloud" };
  await act(() => store.refresh());
  await waitFor(() =>
    expect(screen.getByRole("option", { name: "DeepSeek Cloud (使えません)" })).toBeDisabled(),
  );
  expect(screen.queryByText(/を使えません。キーが未設定か/)).toBeNull();
});

it("選んでいる接続先が使えないときは、その理由を出す", async () => {
  const { data, store } = settings({
    dshReady: async () => true,
    dshModels: async () => ({
      models: [{ id: "v4", displayName: "Spark V4", isDefault: true, apiProvider: "spark" }],
      apiProviders: [
        { id: "spark", available: true },
        { id: "ollama-cloud", available: false },
        { id: "deepseek-cloud", available: true },
      ],
    }),
  });
  data.conversation = { ...data.conversation, agent: "dsh", apiProvider: "ollama-cloud" };
  await act(() => store.refresh());
  expect(
    await screen.findByText(
      "DeepSeek Harness で Ollama Cloud を使えません。キーが未設定か、DeepSeek Harness の設定にありません。",
    ),
  ).toBeVisible();
  expect(screen.queryByText(/DeepSeek Cloud を使えません|DGX Spark を使えません/)).toBeNull();
});

it("置き場所の確認中と失敗時は接続先を選べず、失敗の理由を見ながら別のエージェントを選べる", async () => {
  let fail!: (error: Error) => void;
  const { data, store } = settings({
    dshReady: () =>
      new Promise<boolean>((_, reject) => {
        fail = reject;
      }),
  });
  data.conversation = { ...data.conversation, agent: "dsh", apiProvider: "spark" };
  await act(() => store.refresh());
  const provider = screen.getByRole("combobox", { name: "API プロバイダー" });
  expect(provider).toBeDisabled();
  const message = "AI を動かすプロセスにつながりません。";
  await act(async () => fail(new ConversationApiError(503, "runner_unavailable", message)));
  expect(screen.getByRole("alert").textContent).toBe(message);
  expect(provider).toBeDisabled();
  fireEvent.change(screen.getByRole("combobox", { name: "エージェント" }), {
    target: { value: "codex" },
  });
  expect(screen.getByRole("button", { name: "切り替える" })).toBeEnabled();
});

it("置き場所が使えてモデル一覧だけを読めないときは DGX Spark を選んで保存できる", async () => {
  settings({
    dshReady: async () => true,
    dshModels: async () => {
      throw new Error("一覧を読めません");
    },
  });
  await waitFor(() =>
    expect(screen.getByRole("option", { name: "DeepSeek Harness" })).toBeEnabled(),
  );
  await act(async () =>
    fireEvent.change(screen.getByRole("combobox", { name: "エージェント" }), {
      target: { value: "dsh" },
    }),
  );
  expect(screen.getByRole("combobox", { name: "API プロバイダー" })).toHaveValue("spark");
  expect(screen.getByRole("button", { name: "切り替える" })).toBeEnabled();
});
