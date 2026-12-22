import { expect, it } from "vite-plus/test";
import { outputRate } from "./output-rate";

it.each([
  {
    name: "確定した材料は、受けた時刻と今の時刻に関係なくトークン数とデコードの時間から求める",
    decode: { tokens: 100, ms: 1000, streaming: false },
    receivedAt: 5000,
    now: 9000,
    rate: 100,
  },
  {
    name: "確定した材料は、デコードの経過が 0 ミリ秒なら出さない",
    decode: { tokens: 100, ms: 0, streaming: false },
    receivedAt: 5000,
    now: 9000,
    rate: null,
  },
  {
    name: "確定した材料は、デコードの経過が 1 ミリ秒から出す",
    decode: { tokens: 1, ms: 1, streaming: false },
    receivedAt: 5000,
    now: 9000,
    rate: 1000,
  },
  {
    name: "生成中の材料は、デコードの経過が 999 ミリ秒では出さない",
    decode: { tokens: 50, ms: 999, streaming: true },
    receivedAt: 5000,
    now: 5000,
    rate: null,
  },
  {
    name: "生成中の材料は、デコードの経過が 1,000 ミリ秒ちょうどで出す",
    decode: { tokens: 50, ms: 999, streaming: true },
    receivedAt: 5000,
    now: 5001,
    rate: 50,
  },
  {
    name: "生成中の材料は、受けた時刻から今までの経過を足して割る",
    decode: { tokens: 150, ms: 500, streaming: true },
    receivedAt: 5000,
    now: 6000,
    rate: 100,
  },
  {
    name: "生成中の材料は、今の時刻が受けた時刻より前なら足さない",
    decode: { tokens: 100, ms: 1000, streaming: true },
    receivedAt: 5000,
    now: 4000,
    rate: 100,
  },
  {
    name: "トークン数が 0 のときは出さない",
    decode: { tokens: 0, ms: 1000, streaming: false },
    receivedAt: 5000,
    now: 6000,
    rate: null,
  },
  {
    name: "材料が無いときは出さない",
    decode: null,
    receivedAt: 5000,
    now: 6000,
    rate: null,
  },
  {
    name: "小数を切り捨てる (99.9 は 99)",
    decode: { tokens: 100, ms: 1001, streaming: false },
    receivedAt: 5000,
    now: 5000,
    rate: 99,
  },
  {
    name: "1 未満の値は 0 になる (0.4 は 0)",
    decode: { tokens: 1, ms: 2500, streaming: false },
    receivedAt: 5000,
    now: 5000,
    rate: 0,
  },
  {
    name: "割り切れる値を 1 小さくしない (1.1 秒で 110 は 100)",
    decode: { tokens: 110, ms: 1100, streaming: false },
    receivedAt: 5000,
    now: 5000,
    rate: 100,
  },
])("$name", ({ decode, receivedAt, now, rate }) => {
  expect(outputRate(decode, receivedAt, now)).toBe(rate);
});
