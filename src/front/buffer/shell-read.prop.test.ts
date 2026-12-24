import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  decideShellRead,
  insertionError,
  maxResultLength,
  shellAppendPlan,
  tooLong,
  type ShellReadCurrent,
  type ShellReadTarget,
} from "./shell-read";

test.prop([fc.integer({ min: 0, max: 99_997 })])(
  "前置きと引用を戻した本文の UTF-16 でちょうど 10 万文字なら入り、超えると一切入らない",
  (size) => {
    const limit = { reserved: 99_997 - size };
    expect(insertionError(`${"x".repeat(size)}\n🐈`, "🐈", limit)).toBeNull();
    expect(insertionError(`${"x".repeat(size)}\n🐈!`, "🐈!", limit)).toBe(tooLong);
    expect(maxResultLength).toBe(100_000);
  },
);

test.prop([fc.integer({ min: 0, max: 99_995 })])(
  "本文に非 BMP 文字を含んでも 10 万文字は UTF-16 のコード単位で数える",
  (size) => {
    const body = `${"x".repeat(size)}🐈\n🐈`;
    const limit = { reserved: 99_995 - size };
    expect(insertionError(body, "🐈", limit)).toBeNull();
    expect(insertionError(`${body}!`, "🐈!", limit)).toBe(tooLong);
  },
);

const line = fc.string({ maxLength: 6 });
const lines = fc.array(line, { minLength: 1, maxLength: 5 });
const output = fc.array(line, { minLength: 1, maxLength: 4 });

test.prop([lines, output, fc.nat(10)])(
  "追記するとカーソルの行の下に出力の行が入り、前後の行はそのままで、カーソルは入れた最後の行の先頭に移る",
  (bodyLines, outputLines, rawLine) => {
    const body = bodyLines.join("\n");
    const cursorLine = rawLine % bodyLines.length;
    const text = outputLines.join("\n");
    const plan = shellAppendPlan(body, cursorLine, text);
    const applied = body.slice(0, plan.from) + plan.insert + body.slice(plan.from);
    const expectedLines = [
      ...bodyLines.slice(0, cursorLine + 1),
      ...outputLines,
      ...bodyLines.slice(cursorLine + 1),
    ];
    expect(applied).toBe(expectedLines.join("\n"));
    const lastLine = cursorLine + outputLines.length;
    const cursor = expectedLines.slice(0, lastLine).join("\n").length + (lastLine > 0 ? 1 : 0);
    expect(plan.cursor).toBe(cursor);
    expect(applied.slice(plan.cursor, plan.cursor + outputLines.at(-1)!.length)).toBe(
      outputLines.at(-1),
    );
  },
);

const started: ShellReadTarget = {
  splitId: "w1",
  promptId: 1,
  itemId: null,
  doc: {},
  body: "a",
  cursorLine: 0,
  limits: {},
};

test.prop([
  fc.integer({ min: -1, max: 2 }),
  fc.boolean(),
  fc.constantFrom("", " ", "x", "x\ny"),
  fc.boolean(),
  fc.boolean(),
  fc.boolean(),
])(
  "追記の判定は終了の結果・出力・版・上限・編集の許可の順に見て、最初に当てはまる結果を返す",
  (code, hasSignal, text, same, overLimit, allowed) => {
    const limits = overLimit ? { max: 0 } : {};
    const current: ShellReadCurrent = {
      ...started,
      body: "a",
      limits,
      allowChange: () => allowed,
    };
    const decision = decideShellRead({
      exit: { code, signal: hasSignal ? 2 : null },
      text,
      started: { ...started, limits },
      current: same ? current : null,
    });
    if (code !== 0 || hasSignal) expect(decision).toEqual({ kind: "keep" });
    else if (text.trim() === "")
      expect(decision).toEqual({ kind: "message", message: "出力がありません" });
    else if (!same)
      expect(decision).toEqual({
        kind: "message",
        message: "入力欄が変わったため追記しませんでした",
      });
    else if (overLimit)
      expect(decision).toEqual({
        kind: "message",
        message: "本文は 0 文字までです。出力を絞って実行してください",
      });
    else if (!allowed) expect(decision).toEqual({ kind: "blocked" });
    else {
      const plan = shellAppendPlan("a", 0, text);
      expect(decision).toEqual({ kind: "append", plan });
    }
  },
);
