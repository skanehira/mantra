import { expect, it } from "vite-plus/test";
import { initialUnconsumedState, unconsumedTransition } from "./improvements-unconsumed-state";

it("画面を開くと未取得のまま数の要求を送り、応答が届くと取得済みになって数を出す", () => {
  const opened = unconsumedTransition(initialUnconsumedState, { type: "open" });
  expect(opened).toEqual({
    state: { status: "unfetched", issued: 1 },
    effects: [{ type: "request", request: 1 }],
  });
  expect(unconsumedTransition(opened.state, { type: "response", request: 1, count: 4 })).toEqual({
    state: { status: "fetched", issued: 1, count: 4 },
    effects: [],
  });
});

it("取得済みのとき開き直すと前の値を消して未取得になり、要求を送る", () => {
  const fetched = { status: "fetched" as const, issued: 1, count: 4 };
  expect(unconsumedTransition(fetched, { type: "reopen" })).toEqual({
    state: { status: "unfetched", issued: 2 },
    effects: [{ type: "request", request: 2 }],
  });
});

it("履歴で戻ると前の値を消して未取得になり、要求を送る", () => {
  const fetched = { status: "fetched" as const, issued: 1, count: 4 };
  expect(unconsumedTransition(fetched, { type: "historyBack" })).toEqual({
    state: { status: "unfetched", issued: 2 },
    effects: [{ type: "request", request: 2 }],
  });
});

it("取得済みのとき外から更新が届くと前の値を残したまま要求を送り、重なった古い応答は捨てる", () => {
  const fetched = { status: "fetched" as const, issued: 1, count: 4 };
  const updated = unconsumedTransition(fetched, { type: "externalUpdate" });
  expect(updated).toEqual({
    state: { status: "fetched", issued: 2, count: 4 },
    effects: [{ type: "request", request: 2 }],
  });
  expect(unconsumedTransition(updated.state, { type: "response", request: 1, count: 9 })).toEqual({
    state: updated.state,
    effects: [],
  });
  expect(unconsumedTransition(updated.state, { type: "response", request: 2, count: 7 })).toEqual({
    state: { status: "fetched", issued: 2, count: 7 },
    effects: [],
  });
});

it("取得済みのとき失敗が届いても前の値を残し、未取得のとき失敗が届いたら数を出さない", () => {
  const fetched = { status: "fetched" as const, issued: 1, count: 4 };
  expect(unconsumedTransition(fetched, { type: "failure" })).toEqual({
    state: fetched,
    effects: [],
  });
  const opened = unconsumedTransition(initialUnconsumedState, { type: "open" }).state;
  expect(unconsumedTransition(opened, { type: "failure" })).toEqual({
    state: opened,
    effects: [],
  });
});

it("ほかの画面へ移ると未取得になり、届いた応答は捨てる", () => {
  const fetched = { status: "fetched" as const, issued: 1, count: 4 };
  const left = unconsumedTransition(fetched, { type: "leave" });
  expect(left).toEqual({ state: { status: "unfetched", issued: 2 }, effects: [] });
  expect(unconsumedTransition(left.state, { type: "response", request: 1, count: 9 })).toEqual({
    state: left.state,
    effects: [],
  });
});
