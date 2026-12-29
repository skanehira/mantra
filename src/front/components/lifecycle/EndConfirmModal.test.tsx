import { expect, it, vi } from "vite-plus/test";
import type { RemainingSummary } from "../../../shared/lifecycle";
import { remainingRows } from "../../lib/lifecycle/remaining-rows";
import { createEndConfirmModal } from "./EndConfirmModal";

const nothing: RemainingSummary = {
  runState: "idle",
  remaining: {
    uncommitted: { ok: true, items: [], more: 0 },
    unpushed: { ok: true, count: 0, upstream: true },
    stock: { questions: 0, instructions: 0 },
    runningThreads: [],
  },
  git: true,
};
const remaining = (patch: Partial<RemainingSummary["remaining"]>): RemainingSummary => ({
  ...nothing,
  remaining: { ...nothing.remaining, ...patch },
});
const thread = (title: string) => ({ id: title, title, runState: "working" as const });

it.each<{ label: string; summary: RemainingSummary; rows: [string, string][] }>([
  {
    label: "AI が回答を待っている",
    summary: { ...nothing, runState: "waiting_answer" },
    rows: [["AI の作業", "判断を待っています。完了にするか取り下げると止めます"]],
  },
  {
    label: "AI が許可を待っている",
    summary: { ...nothing, runState: "waiting_permission" },
    rows: [["AI の作業", "判断を待っています。完了にするか取り下げると止めます"]],
  },
  {
    label: "未コミットの変更が 1 件",
    summary: remaining({ uncommitted: { ok: true, items: ["src/a.ts"], more: 0 } }),
    rows: [["未コミットの変更", "1 件 (src/a.ts)"]],
  },
  {
    label: "未コミットの変更が返した 20 件より多い",
    summary: remaining({
      uncommitted: {
        ok: true,
        items: Array.from({ length: 20 }, (_, index) => `src/${index}.ts`),
        more: 3,
      },
    }),
    rows: [["未コミットの変更", "23 件 (src/0.ts ほか 22 件)"]],
  },
  {
    label: "未送信のストックが指示だけ",
    summary: remaining({ stock: { questions: 0, instructions: 2 } }),
    rows: [["未送信のストック", "指示 2 件"]],
  },
  {
    label: "未送信のストックが質問だけ",
    summary: remaining({ stock: { questions: 3, instructions: 0 } }),
    rows: [["未送信のストック", "質問 3 件"]],
  },
  {
    label: "動いているスレッドが 2 件",
    summary: remaining({ runningThreads: [thread("負荷の確認"), thread("命名の相談")] }),
    rows: [["動いているスレッド", "2 件 (負荷の確認 ほか 1 件)。完了にするか取り下げると止めます"]],
  },
])("残りのモーダルの行は、$label とき $rows になる", ({ summary, rows }) => {
  expect(remainingRows(summary)).toEqual(rows);
});

it("未 push のコミットを確かめられなかったとき、モーダルにその項目と理由が出る", () => {
  const summary = remaining({ unpushed: { ok: false, error: "fatal: bad object HEAD" } });
  expect(remainingRows(summary)).toEqual([
    ["未 push のコミット", "確かめられませんでした (fatal: bad object HEAD)"],
  ]);
});

it.each<{ label: string; init: KeyboardEventInit; pressed: string[] }>([
  { label: "Y (Shift+y)", init: { key: "Y", shiftKey: true }, pressed: ["cancel"] },
  { label: "Ctrl+y", init: { key: "y", ctrlKey: true }, pressed: ["cancel"] },
  { label: "Alt+y", init: { key: "y", altKey: true }, pressed: ["cancel"] },
  { label: "IME の変換中の y", init: { key: "y", isComposing: true }, pressed: ["cancel"] },
  { label: "Shift だけ", init: { key: "Shift", shiftKey: true }, pressed: [] },
])("完了・取り下げの確認のモーダルで $label を押すと $pressed になる", ({ init, pressed }) => {
  const calls: string[] = [];
  const modal = createEndConfirmModal({
    operation: "withdraw",
    title: "在庫の相談",
    summary: remaining({ stock: { questions: 1, instructions: 0 } }),
    confirm: () => calls.push("confirm"),
    cancel: () => calls.push("cancel"),
  });
  const event = new KeyboardEvent("keydown", { ...init, cancelable: true });
  const preventDefault = vi.spyOn(event, "preventDefault");

  modal.receiveKey(event);

  expect({ calls, prevented: preventDefault.mock.calls.length }).toEqual({
    calls: pressed,
    prevented: 1,
  });
});
