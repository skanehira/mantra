import { expect, it } from "vite-plus/test";
import {
  countOutputTokens,
  emptyOutputTokens,
  outputDecode,
  outputTokenTotal,
} from "./output-tokens";

it("メッセージの途中は文字数から見積もり、確定した数で置き換え、次のメッセージに足す", () => {
  const started = countOutputTokens(emptyOutputTokens, { kind: "message_start" }, 0);
  const written = countOutputTokens(started, { kind: "output_chars", characters: 10 }, 100);
  expect(outputTokenTotal(written)).toBe(3);
  const confirmed = countOutputTokens(written, { kind: "message_usage", outputTokens: 7 }, 500);
  expect(outputTokenTotal(confirmed)).toBe(7);
  const next = countOutputTokens(
    countOutputTokens(confirmed, { kind: "message_start" }, 600),
    { kind: "text_delta", text: "あ😀bc" },
    700,
  );
  expect(outputTokenTotal(next)).toBe(8);
});

it("最初のトークンを受けるまでは速さの材料が無く、受けた時刻からデコードの経過を測る", () => {
  const started = countOutputTokens(emptyOutputTokens, { kind: "message_start" }, 1000);
  expect(outputDecode(started, 1200)).toBeNull();
  const first = countOutputTokens(started, { kind: "text_delta", text: "" }, 1300);
  expect(outputDecode(first, 1400)).toBeNull();
  const written = countOutputTokens(first, { kind: "text_delta", text: "abcd" }, 1500);
  expect(outputDecode(written, 1700)).toEqual({ tokens: 1, ms: 200, streaming: true });
  const more = countOutputTokens(written, { kind: "output_chars", characters: 4 }, 1800);
  expect(outputDecode(more, 2500)).toEqual({ tokens: 2, ms: 1000, streaming: true });
});

it("メッセージが確定すると、デコードの終わりを確定した時刻にして確定した数を使う", () => {
  const written = countOutputTokens(
    countOutputTokens(emptyOutputTokens, { kind: "message_start" }, 1000),
    { kind: "text_delta", text: "あいうえお" },
    1500,
  );
  const confirmed = countOutputTokens(written, { kind: "message_usage", outputTokens: 12 }, 2500);
  expect(outputDecode(confirmed, 9000)).toEqual({ tokens: 12, ms: 1000, streaming: false });
  const closed = countOutputTokens(confirmed, { kind: "message_closed" }, 4000);
  expect(outputDecode(closed, 9000)).toEqual({ tokens: 12, ms: 1000, streaming: false });
});

it("確定した数が届かないメッセージは、主の発言かツールの呼び出しで見積もりを使って確定する", () => {
  const written = countOutputTokens(
    countOutputTokens(emptyOutputTokens, { kind: "message_start" }, 1000),
    { kind: "text_delta", text: "あいうえお" },
    1200,
  );
  const closed = countOutputTokens(written, { kind: "message_closed" }, 2200);
  expect(outputDecode(closed, 9000)).toEqual({ tokens: 2, ms: 1000, streaming: false });
});

it("次のメッセージが始まると、前のメッセージの数を合計に移し、デコードの材料を空にする", () => {
  const written = countOutputTokens(
    countOutputTokens(emptyOutputTokens, { kind: "message_start" }, 1000),
    { kind: "text_delta", text: "abcd" },
    1100,
  );
  const next = countOutputTokens(written, { kind: "message_start" }, 2000);
  expect(outputTokenTotal(next)).toBe(1);
  expect(outputDecode(next, 2100)).toBeNull();
});

it("最初のトークンの時刻より前の時刻では、デコードの経過を 0 にする", () => {
  const written = countOutputTokens(
    countOutputTokens(emptyOutputTokens, { kind: "message_start" }, 1000),
    { kind: "text_delta", text: "abcd" },
    1500,
  );
  expect(outputDecode(written, 1200)).toEqual({ tokens: 1, ms: 0, streaming: true });
});
