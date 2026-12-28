import { expect, it } from "vite-plus/test";
import { inputTransition, initialInput } from "./improvement-input";

it("閉じている入力欄は、却下の理由なら却下の入力中、コメントならコメントの入力中になる", () => {
  expect(inputTransition(initialInput, { type: "open", kind: "reject", targetId: "i1" })).toEqual({
    state: { status: "rejecting", targetId: "i1", error: null },
    effects: [{ type: "focusInput" }],
  });
  expect(inputTransition(initialInput, { type: "open", kind: "comment", targetId: "c1" })).toEqual({
    state: { status: "commenting", targetId: "c1", error: null },
    effects: [{ type: "focusInput" }],
  });
});

it("別の改善案や別の変更の単位を開くと、前の入力欄を閉じて書いた文を捨てる", () => {
  const opened = inputTransition(initialInput, {
    type: "open",
    kind: "reject",
    targetId: "i1",
  });
  expect(inputTransition(opened.state, { type: "open", kind: "reject", targetId: "i2" })).toEqual({
    state: { status: "rejecting", targetId: "i2", error: null },
    effects: [{ type: "clear" }, { type: "focusInput" }],
  });
  expect(inputTransition(opened.state, { type: "open", kind: "reject", targetId: "i1" })).toEqual({
    state: opened.state,
    effects: [],
  });
});

it("送信中は同じ種類の入力欄を開かず、応答が届くと閉じて結果を知らせる", () => {
  const opened = inputTransition(initialInput, {
    type: "open",
    kind: "comment",
    targetId: "c1",
  });
  const sending = inputTransition(opened.state, { type: "request" });
  expect(sending).toEqual({
    state: { status: "sending", kind: "comment", targetId: "c1", error: null },
    effects: [{ type: "send", kind: "comment", targetId: "c1" }],
  });
  expect(inputTransition(sending.state, { type: "open", kind: "comment", targetId: "c2" })).toEqual(
    { state: sending.state, effects: [] },
  );
  expect(inputTransition(sending.state, { type: "response" })).toEqual({
    state: initialInput,
    effects: [{ type: "clear" }, { type: "commented", targetId: "c1" }],
  });
  const rejecting = inputTransition(
    inputTransition(initialInput, { type: "open", kind: "reject", targetId: "i1" }).state,
    { type: "request" },
  ).state;
  expect(inputTransition(rejecting, { type: "response" })).toEqual({
    state: initialInput,
    effects: [{ type: "clear" }, { type: "rejected", targetId: "i1" }],
  });
});

it("送信の失敗は、入力欄を開いたまま書いた文を残して文を出す", () => {
  const sending = inputTransition(
    inputTransition(initialInput, { type: "open", kind: "reject", targetId: "i1" }).state,
    { type: "request" },
  ).state;
  expect(
    inputTransition(sending, { type: "failure", message: "改善案を最新の内容に合わせています" }),
  ).toEqual({
    state: {
      status: "rejecting",
      targetId: "i1",
      error: "送れませんでした: 改善案を最新の内容に合わせています",
    },
    effects: [],
  });
});

it("外から更新が届いて操作できなくなると、入力欄を閉じて知らせる", () => {
  const opened = inputTransition(initialInput, {
    type: "open",
    kind: "reject",
    targetId: "i1",
  }).state;
  expect(
    inputTransition(opened, { type: "externalUpdate", operable: false, replying: false }),
  ).toEqual({
    state: initialInput,
    effects: [
      { type: "reload" },
      { type: "message", text: "ほかの端末で操作されました" },
      { type: "clear" },
    ],
  });
  expect(
    inputTransition(opened, { type: "externalUpdate", operable: false, replying: true }),
  ).toEqual({
    state: initialInput,
    effects: [
      { type: "reload" },
      { type: "message", text: "AI が返信しています" },
      { type: "clear" },
    ],
  });
});
