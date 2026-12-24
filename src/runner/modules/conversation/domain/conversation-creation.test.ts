import { describe, expect, it } from "vite-plus/test";
import {
  conversationCreationRequestHash,
  parseCreateConversationInput,
} from "./conversation-creation";

describe("新しい会話を作る入力", () => {
  it("題名は 80 文字、最初の指示は 8,000 文字までをコードポイントで数えて受け付ける", () => {
    const title = "😀".repeat(80);
    const instruction = "あ".repeat(8_000);
    expect(parseCreateConversationInput({ title, instruction })).toEqual({
      ok: true,
      request: { title, instruction },
    });
  });

  it("題名が 80 文字を超えると、文字数と直し方を日本語で返す", () => {
    expect(parseCreateConversationInput({ title: "あ".repeat(81), instruction: "指示" })).toEqual({
      ok: false,
      message:
        "title は 80 文字以内にしてください (指定された題名は 81 文字です)。短い題名に変更してください。",
    });
  });

  it("最初の指示が 8,000 文字を超えると、文字数と直し方を日本語で返す", () => {
    expect(
      parseCreateConversationInput({ title: "題名", instruction: "あ".repeat(8_001) }),
    ).toEqual({
      ok: false,
      message:
        "instruction は 8,000 文字以内にしてください (指定された指示は 8001 文字です)。指示を分けるか、ファイルに書いて参照してください。",
    });
  });

  it.each([
    ["改行", "題名\n二行目"],
    ["行区切りの文字", "題名 二行目"],
  ])("題名に%sが含まれると受け付けない", (_name, title) => {
    const result = parseCreateConversationInput({ title, instruction: "指示" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("改行や制御文字を含めない");
  });

  it("題名か最初の指示が空白だけなら受け付けない", () => {
    expect(parseCreateConversationInput({ title: " 　 ", instruction: "指示" })).toEqual({
      ok: false,
      message: "title には空白だけでない 1〜80 文字の題名を指定してください。",
    });
    expect(parseCreateConversationInput({ title: "題名", instruction: "\n  \t" })).toEqual({
      ok: false,
      message: "instruction には空白だけでない最初の指示を指定してください。",
    });
  });

  it("題名と最初の指示以外の引数や型の違う値を受け付けない", () => {
    expect(
      parseCreateConversationInput({ title: "題名", instruction: "指示", project: "p" }),
    ).toEqual({
      ok: false,
      message:
        "指定できない引数が含まれています (project)。create_conversation の引数は title と instruction だけです。",
    });
    expect(parseCreateConversationInput({ instruction: "指示" })).toEqual({
      ok: false,
      message: "create_conversation の引数は title と instruction の 2 つを指定してください。",
    });
    expect(parseCreateConversationInput({ title: 1, instruction: "指示" })).toEqual({
      ok: false,
      message: "create_conversation の引数は title と instruction の 2 つを指定してください。",
    });
  });

  it("依頼のハッシュは題名と最初の指示を固定のキー順に直した値の SHA-256 にする", () => {
    expect(conversationCreationRequestHash({ title: "題名", instruction: "指示" })).toBe(
      "b5ffb6ad198b63f4ca5d2ecd68456f78237a55df8189c20316d021ad2477e6c8",
    );
    expect(conversationCreationRequestHash({ title: "題名", instruction: "別の指示" })).not.toBe(
      conversationCreationRequestHash({ title: "題名", instruction: "指示" }),
    );
    expect(conversationCreationRequestHash({ title: "別の題名", instruction: "指示" })).not.toBe(
      conversationCreationRequestHash({ title: "題名", instruction: "指示" }),
    );
  });
});
