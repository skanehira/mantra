import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { conversationFixture, snapshot } from "../../phone/phone.test-support";
import { ConversationApiError } from "../../lib/conversation/api";
import { ConversationStore } from "../../lib/conversation/conversation-store";
import { ConversationSettings } from "./ConversationSettings";

afterEach(() => cleanup());

function settings() {
  const data = snapshot({ title: "在庫の調査" });
  const fixture = conversationFixture(data);
  const store = new ConversationStore(
    "c1",
    fixture.api,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { initial: structuredClone(data) },
  );
  render(<ConversationSettings store={store} />);
  const field = screen.getByRole("textbox", { name: "題名" }) as HTMLInputElement;
  const button = screen.getByRole("button", { name: "変える" });
  return { data, fixture, store, field, button };
}

it("題名の欄に 100 文字を超える題名を打つと、「変える」を押せず、欄の下に理由が出る", () => {
  const { field, button } = settings();

  fireEvent.change(field, { target: { value: "😀".repeat(101) } });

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
