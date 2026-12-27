import { expect, it } from "vite-plus/test";
import { fileViewTransition, initialFileView } from "./file-view";

it("ファイル全体を見るで読み込み中になり、応答が届くとファイル全体になる", () => {
  const requested = fileViewTransition(initialFileView, { type: "request" });
  expect(requested).toEqual({
    state: { status: "loading", refetch: false },
    effects: [{ type: "fetch" }],
  });
  expect(fileViewTransition(requested.state, { type: "response" })).toEqual({
    state: { status: "file", refetch: false },
    effects: [],
  });
});

it("読み込み中に差分だけに戻すと、届いた応答を捨てて差分だけに戻る", () => {
  const loading = fileViewTransition(initialFileView, { type: "request" }).state;
  expect(fileViewTransition(loading, { type: "close" })).toEqual({
    state: initialFileView,
    effects: [{ type: "discard" }],
  });
});

it("ファイル全体の表示で外から更新が届くと、読み込み中になって求め直す", () => {
  const loading = fileViewTransition(initialFileView, { type: "request" }).state;
  const file = fileViewTransition(loading, { type: "response" }).state;
  expect(fileViewTransition(file, { type: "externalUpdate" })).toEqual({
    state: { status: "loading", refetch: false },
    effects: [{ type: "fetch" }],
  });
});

it("読み込み中に外から更新が届いたら、応答が届いたあとに 1 回だけ求め直す", () => {
  const loading = fileViewTransition(initialFileView, { type: "request" }).state;
  const queued = fileViewTransition(loading, { type: "externalUpdate" }).state;
  expect(queued).toEqual({ status: "loading", refetch: true });
  const again = fileViewTransition(queued, { type: "externalUpdate" }).state;
  expect(again).toEqual({ status: "loading", refetch: true });
  expect(fileViewTransition(again, { type: "response" })).toEqual({
    state: { status: "loading", refetch: false },
    effects: [{ type: "fetch" }],
  });
});

it("読み込み中に失敗すると、メッセージを出して読み込めなかったになる", () => {
  const loading = fileViewTransition(initialFileView, { type: "request" }).state;
  expect(fileViewTransition(loading, { type: "failure" })).toEqual({
    state: { status: "failed", refetch: false },
    effects: [{ type: "message", text: "ファイル全体を読み込めませんでした" }],
  });
});
