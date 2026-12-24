import { describe, expect, it, vi } from "vite-plus/test";
import {
  decideShellRead,
  insertionError,
  maxResultLength,
  shellAppendPlan,
  shellReadChanged,
  shellReadNoOutput,
  tooLong,
  type ShellReadCurrent,
  type ShellReadTarget,
} from "./shell-read";

const started: ShellReadTarget = {
  splitId: "w1",
  promptId: 1,
  itemId: "i1",
  doc: {},
  body: "a\nb",
  cursorLine: 0,
  limits: {},
};

function current(overrides: Partial<ShellReadCurrent> = {}): ShellReadCurrent {
  return { ...started, allowChange: () => true, ...overrides };
}

describe(":r! で追記する位置", () => {
  it("カーソルの行の下に出力を新しい行として入れ、カーソルを入れた最後の行の先頭に置く", () => {
    expect(shellAppendPlan("a\nb", 0, "x\ny")).toEqual({ from: 2, insert: "x\ny\n", cursor: 4 });
    expect(shellAppendPlan("a\nb\nc", 1, "x")).toEqual({ from: 4, insert: "x\n", cursor: 4 });
  });

  it("最終行にいるときは末尾の改行と出力を足し、カーソルを入れた最後の行の先頭に置く", () => {
    expect(shellAppendPlan("a", 0, "x\ny")).toEqual({ from: 1, insert: "\nx\ny", cursor: 4 });
    expect(shellAppendPlan("a", 0, "x")).toEqual({ from: 1, insert: "\nx", cursor: 2 });
  });

  it("入力欄が空のときは空の 1 行目の下に入れ、先頭の行は空のまま残す", () => {
    expect(shellAppendPlan("", 0, "x\ny")).toEqual({ from: 0, insert: "\nx\ny", cursor: 3 });
  });
});

describe(":r! で追記するかの判定", () => {
  it("終了コードが 0 以外かシグナルで終わったときは追記せず、結果の画面を残す", () => {
    for (const exit of [
      { code: 2, signal: null },
      { code: 0, signal: 2 },
    ])
      expect(decideShellRead({ exit, text: "x", started, current: current() })).toEqual({
        kind: "keep",
      });
  });

  it("出力が空か空白だけのときは追記先が変わっていても出力がありませんと知らせる", () => {
    for (const text of ["", " \n\t"])
      expect(
        decideShellRead({ exit: { code: 0, signal: null }, text, started, current: null }),
      ).toEqual({ kind: "message", message: shellReadNoOutput });
  });

  it.each([
    ["欄", { splitId: "w2" }],
    ["項目", { promptId: 2 }],
    ["項目 ID", { itemId: "i2" }],
    ["本文", { doc: {} }],
    ["共有下書き", { draftText: "更新" }],
  ] as const)(
    "欄・項目・本文の版のうち%sが変わったときは追記せず理由を知らせる",
    (_case, change) => {
      expect(
        decideShellRead({
          exit: { code: 0, signal: null },
          text: "x",
          started,
          current: current(change),
        }),
      ).toEqual({ kind: "message", message: shellReadChanged });
      expect(
        decideShellRead({ exit: { code: 0, signal: null }, text: "x", started, current: null }),
      ).toEqual({ kind: "message", message: shellReadChanged });
    },
  );

  it("追記後の本文で欄の上限ちょうどなら追記し、1 つ超えたら追記せず上限の理由を知らせる", () => {
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "c",
        started: { ...started, body: "ab", limits: { max: 4 } },
        current: current({ body: "ab", limits: { max: 4 } }),
      }),
    ).toEqual({ kind: "append", plan: { from: 2, insert: "\nc", cursor: 3 } });
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "c",
        started: { ...started, body: "ab", limits: { max: 3 } },
        current: current({ body: "ab", limits: { max: 3 } }),
      }),
    ).toEqual({
      kind: "message",
      message: "本文は 3 文字までです。出力を絞って実行してください",
    });
  });

  it("前置きと引用を戻した本文と合わせて上限を超えるときは追記せず上限の理由を知らせる", () => {
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "x",
        started: { ...started, body: "a", limits: { reserved: maxResultLength - 1 } },
        current: current({ body: "a", limits: { reserved: maxResultLength - 1 } }),
      }),
    ).toEqual({ kind: "message", message: tooLong });
  });

  it("1 行の欄では改行を含む出力も改行を入れようとするときも上限を超えるものとして扱う", () => {
    const limits = { max: 60, singleLine: true };
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "x\ny",
        started: { ...started, body: "", limits },
        current: current({ body: "", limits }),
      }),
    ).toEqual({
      kind: "message",
      message: "1 行 60 文字までです。出力を絞って実行してください",
    });
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "b",
        started: { ...started, body: "a", limits },
        current: current({ body: "a", limits }),
      }),
    ).toEqual({
      kind: "message",
      message: "1 行 60 文字までです。出力を絞って実行してください",
    });
  });

  it("編集が許可されていないときは追記せず、欄の理由に任せる", () => {
    const allowChange = vi.fn(() => false);
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "x",
        started,
        current: current({ allowChange }),
      }),
    ).toEqual({ kind: "blocked" });
    expect(allowChange).toHaveBeenCalledWith("a\nx\nb", { from: 2, insert: "x\n" });
  });

  it("版が同じで上限内で編集が許可されているときは追記する", () => {
    const allowChange = vi.fn(() => true);
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "x\ny",
        started,
        current: current({ allowChange }),
      }),
    ).toEqual({
      kind: "append",
      plan: { from: 2, insert: "x\ny\n", cursor: 4 },
    });
    expect(allowChange).toHaveBeenCalledWith("a\nx\ny\nb", { from: 2, insert: "x\ny\n" });
  });

  it("上限の確認は版の確認より後、編集の許可の確認より前に行う", () => {
    const allowChange = vi.fn(() => true);
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "x",
        started: { ...started, body: "a", limits: { max: 0 } },
        current: current({ body: "a", limits: { max: 0 }, allowChange }),
      }),
    ).toEqual({
      kind: "message",
      message: "本文は 0 文字までです。出力を絞って実行してください",
    });
    expect(allowChange).not.toHaveBeenCalled();
    expect(
      decideShellRead({
        exit: { code: 0, signal: null },
        text: "x",
        started: { ...started, body: "a", limits: { max: 0 } },
        current: current({ splitId: "w2", body: "a", limits: { max: 0 }, allowChange }),
      }),
    ).toEqual({ kind: "message", message: shellReadChanged });
  });
});

describe("出力の追記の上限", () => {
  it("合計は追記したあとの本文について数え、10 万文字は UTF-16 のコード単位で数える", () => {
    expect(insertionError(`${"x".repeat(99_997)}\n🐈`, "🐈", {})).toBeNull();
    expect(insertionError(`${"x".repeat(99_997)}\n🐈!`, "🐈!", {})).toBe(tooLong);
    expect(insertionError(`${"x".repeat(99_997)}\n🐈`, "🐈", { reserved: 0 })).toBeNull();
    expect(insertionError(`${"x".repeat(99_997)}\n🐈`, "🐈", { reserved: 1 })).toBe(tooLong);
  });

  it("欄の上限は Unicode コードポイントで数える", () => {
    const max = 10_000;
    const body = "あ".repeat(max - 2) + "\n";
    expect(insertionError(body + "🐈", "🐈", { max })).toBeNull();
    expect(insertionError(body + "🐈!", "🐈!", { max })).toBe(
      "本文は " + max.toLocaleString("ja-JP") + " 文字までです。出力を絞って実行してください",
    );
  });

  it("却下の理由と返信と失敗の会話の上限は 500 文字と 2,000 文字までとする", () => {
    for (const max of [500, 2000]) {
      expect(insertionError("\n" + "あ".repeat(max - 1), "あ", { max })).toBeNull();
      expect(insertionError("\n" + "あ".repeat(max), "あ", { max })).toBe(
        "本文は " + max.toLocaleString("ja-JP") + " 文字までです。出力を絞って実行してください",
      );
    }
  });

  it("1 行の欄は改行を入れようとするときと上限を超えるときを断り、空白だけの出力は出力がありませんとする", () => {
    for (const text of ["a", "a\nb", "a".repeat(61)])
      expect(insertionError("\n" + text, text, { max: 60, singleLine: true })).toBe(
        "1 行 60 文字までです。出力を絞って実行してください",
      );
    expect(insertionError("指示\n", " \n\t", {})).toBe("出力がありません");
  });
});
