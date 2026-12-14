import { expect, it } from "vite-plus/test";
import { validateTitle } from "./title";

const empty = { ok: false, message: "題名を入力してください。" };
const tooLong = { ok: false, message: "題名は 100 文字までです。" };
const multiline = { ok: false, message: "題名は 1 行で入力してください。" };

it.each([
  {
    case: "前後の空白",
    input: "  決済 API のリトライ上限\t",
    result: { ok: true, title: "決済 API のリトライ上限" },
  },
  { case: "空白だけ", input: " 　 ", result: empty },
  {
    case: "コードポイントで 100 文字",
    input: "😀".repeat(100),
    result: { ok: true, title: "😀".repeat(100) },
  },
  { case: "コードポイントで 101 文字", input: "😀".repeat(101), result: tooLong },
  { case: "途中の改行", input: "決済\nリトライ", result: multiline },
  { case: "途中の U+2029", input: "決済\u2029リトライ", result: multiline },
  { case: "途中の制御文字", input: "決済\u0007リトライ", result: multiline },
  { case: "途中の C1 制御文字", input: "決済\u0085リトライ", result: multiline },
  { case: "101 文字で改行を含む", input: `決済\n${"a".repeat(99)}`, result: tooLong },
])("開発者が付ける題名が $case のとき、検査の結果は $result になる", ({ input, result }) => {
  expect(validateTitle(input)).toEqual(result);
});
