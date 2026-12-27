import { expect, it } from "vite-plus/test";
import { backgroundModalTransition, initialBackgroundModal } from "./background-modal";

it("変更の行で開くと表示中になり、送ると送信中になり、応答が届くと表示中に戻って入力欄を閉じる", () => {
  const opened = backgroundModalTransition(initialBackgroundModal, { type: "open" });
  expect(opened).toEqual({ state: { status: "open" }, effects: [] });
  const sending = backgroundModalTransition(opened.state, { type: "request" });
  expect(sending).toEqual({ state: { status: "sending" }, effects: [{ type: "send" }] });
  expect(backgroundModalTransition(sending.state, { type: "response" })).toEqual({
    state: { status: "open" },
    effects: [{ type: "closeInput" }, { type: "reload" }],
  });
});

it("送信中に失敗すると、入力欄を開いたまま送れなかった文を出す", () => {
  const sending = backgroundModalTransition(
    backgroundModalTransition(initialBackgroundModal, { type: "open" }).state,
    { type: "request" },
  ).state;
  expect(backgroundModalTransition(sending, { type: "failure", message: "失敗しました" })).toEqual({
    state: { status: "open" },
    effects: [{ type: "error", text: "送れませんでした: 失敗しました" }],
  });
});

it("送信中は閉じられず、画面を離れると送信中の要求を切り離して閉じる", () => {
  const sending = backgroundModalTransition(
    backgroundModalTransition(initialBackgroundModal, { type: "open" }).state,
    { type: "request" },
  ).state;
  expect(backgroundModalTransition(sending, { type: "close" })).toEqual({
    state: sending,
    effects: [],
  });
  expect(backgroundModalTransition(sending, { type: "leaveScreen" })).toEqual({
    state: initialBackgroundModal,
    effects: [{ type: "closeModal" }, { type: "detach" }],
  });
});

it("表示中に変更の単位が一覧から消えたら閉じ、返信中になったら入力欄を閉じる", () => {
  const opened = backgroundModalTransition(initialBackgroundModal, { type: "open" }).state;
  expect(
    backgroundModalTransition(opened, {
      type: "externalUpdate",
      itemGone: true,
      replying: false,
    }),
  ).toEqual({
    state: initialBackgroundModal,
    effects: [{ type: "reload" }, { type: "closeModal" }],
  });
  expect(
    backgroundModalTransition(opened, {
      type: "externalUpdate",
      itemGone: false,
      replying: true,
    }),
  ).toEqual({
    state: opened,
    effects: [{ type: "reload" }, { type: "closeInput" }],
  });
});
