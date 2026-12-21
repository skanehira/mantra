import { describe, expect, it } from "vite-plus/test";
import { findEmoji } from "./emoji";

const shown = (text: string, skip: { from: number; to: number }[] = []) => {
  const matches = findEmoji(text, skip);
  let out = "";
  let at = 0;
  for (const match of matches) {
    out += text.slice(at, match.from) + match.emoji;
    at = match.to;
  }
  return out + text.slice(at);
};

describe("絵文字のショートコード", () => {
  it("行頭と半角の空白の後ろにある一覧の名前だけを絵文字にし、大文字と一覧に無い名前は文字のまま残す", () => {
    expect(shown(":tada: 完了")).toBe("🎉 完了");
    expect(shown("前 :tada: 後")).toBe("前 🎉 後");
    expect(shown("前\t:tada:")).toBe("前\t🎉");
    expect(shown(":TADA: と :not_emoji:")).toBe(":TADA: と :not_emoji:");
  });

  it("記号・日本語・全角の空白の後ろでは文字のまま残す", () => {
    expect(shown("(:tada:)")).toBe("(:tada:)");
    expect(shown("、:tada:")).toBe("、:tada:");
    expect(shown("日本語:tada:")).toBe("日本語:tada:");
    expect(shown("　:tada:")).toBe("　:tada:");
  });

  it("1 行の中で 1 回絵文字にした後は、前の文字に関係なく続くショートコードも絵文字にする", () => {
    expect(shown(":tada:,:+1:")).toBe("🎉,👍");
    expect(shown(":tada::+1:")).toBe("🎉👍");
    expect(shown(":tada:\n,:+1:")).toBe("🎉\n,:+1:");
  });

  it("飛ばす範囲の中のショートコードは絵文字にせず、絵文字にしたことにも数えない", () => {
    const code = "`:tada:`,:+1:";
    expect(shown(code, [{ from: 0, to: 8 }])).toBe("`:tada:`,:+1:");
    const escaped = "\\:tada: :+1:";
    expect(shown(escaped, [{ from: 0, to: 2 }])).toBe("\\:tada: 👍");
  });
});
