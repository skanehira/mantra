import { describe, expect, it } from "vite-plus/test";
import { readRecapReply } from "./timeline-recap";

const recap = {
  purpose: "注文 CSV の文字化けを直す",
  status: "書き出しの正常系が終わった",
  decisions: ["BOM 付きにする"],
  pending: [],
  next: ["BOM 付きのテストを書く"],
};
const reply = (patch: object = {}) => JSON.stringify({ recap, report: "- 正常系", ...patch });

describe("readRecapReply", () => {
  it("500 字ちょうどの文字列はそのまま残す", () => {
    expect(readRecapReply(reply({ report: "あ".repeat(500) }))?.report).toBe("あ".repeat(500));
  });

  it("サロゲートペアの文字も 1 字と数えて切る", () => {
    expect(readRecapReply(reply({ report: "𠮷".repeat(501) }))?.report).toBe(
      `${"𠮷".repeat(500)}…`,
    );
  });

  it.each([
    { label: "波かっこの中が JSON でない本文", text: "{ 進んだことはありません }" },
    { label: "概要の欠けた JSON", text: JSON.stringify({ report: "- 正常系" }) },
    { label: "配列でない決定事項", text: reply({ recap: { ...recap, decisions: "BOM 付き" } }) },
    { label: "文字列でない報告", text: reply({ report: 1 }) },
  ])("$label は返す形に合わない", ({ text }) => {
    expect(readRecapReply(text)).toBeNull();
  });
});
