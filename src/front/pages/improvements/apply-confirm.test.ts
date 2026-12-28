import { expect, it } from "vite-plus/test";
import { confirmMessage, confirmTransition, initialConfirm } from "./apply-confirm";

it("反映の確認の文は、採用した件数と取り消せないことを伝える", () => {
  expect(confirmMessage(1)).toBe("採用した 1 件の改善案をまとめて反映しますか? 取り消せません。");
  expect(confirmMessage(3)).toBe("採用した 3 件の改善案をまとめて反映しますか? 取り消せません。");
});

it("反映の確認は、採用した変更が 0 件なら出さず、確認中に y 以外で消え、y で送る", () => {
  expect(confirmTransition(initialConfirm, { type: "request", adoptedCount: 0 })).toEqual({
    state: initialConfirm,
    effects: [],
  });
  const confirming = confirmTransition(initialConfirm, { type: "request", adoptedCount: 1 });
  expect(confirming).toEqual({ state: { status: "confirming" }, effects: [] });
  expect(confirmTransition(confirming.state, { type: "close" })).toEqual({
    state: initialConfirm,
    effects: [{ type: "focusApply" }],
  });
  expect(confirmTransition(confirming.state, { type: "request", adoptedCount: 1 })).toEqual({
    state: { status: "sending" },
    effects: [{ type: "send" }],
  });
});
