import { describe, expect, it } from "vite-plus/test";
import {
  editConversationInstruction,
  editConversationInstructions,
  editConversationTitle,
} from "./edit-conversation";

describe("編集の会話の題名", () => {
  it("タスクの題名に「 の編集」を付ける", () => {
    expect(editConversationTitle("デプロイの確認")).toBe("デプロイの確認 の編集");
  });

  it("題名が 96 文字のときはそのまま付けて 100 文字にする", () => {
    const title = "あ".repeat(96);
    const result = editConversationTitle(title);
    expect(Array.from(result)).toHaveLength(100);
    expect(result).toBe(`${title} の編集`);
  });

  it("題名が 97 文字以上のときは先頭 96 文字に「 の編集」を付ける", () => {
    const title = `${"あ".repeat(96)}い`;
    expect(editConversationTitle(title)).toBe(`${"あ".repeat(96)} の編集`);
  });

  it("Unicode コードポイントで数え、サロゲートペアを 2 文字に数えない", () => {
    const title = "😀".repeat(96);
    const result = editConversationTitle(title);
    expect(Array.from(result)).toHaveLength(100);
    expect(result).toBe(`${"😀".repeat(96)} の編集`);
    expect(editConversationTitle(`${"😀".repeat(96)}x`)).toBe(`${"😀".repeat(96)} の編集`);
  });
});

describe("編集の会話の追加の指示", () => {
  it("タスク 1 件の 1 文を題名と id から組み立てる", () => {
    expect(editConversationInstruction({ id: "t1", title: "デプロイの確認" })).toBe(
      "この会話は定期タスク「デプロイの確認」(id: t1) の編集のための会話です。タスクの内容は mcp__mantra__schedule_view、変更は mcp__mantra__schedule_edit で保存できます。",
    );
  });

  it("複数のタスクの 1 文をタスクごとに 1 文ずつ並べる", () => {
    expect(
      editConversationInstructions([
        { id: "t1", title: "デプロイの確認" },
        { id: "t2", title: "見張り" },
      ]),
    ).toBe(
      [
        "この会話は定期タスク「デプロイの確認」(id: t1) の編集のための会話です。タスクの内容は mcp__mantra__schedule_view、変更は mcp__mantra__schedule_edit で保存できます。",
        "この会話は定期タスク「見張り」(id: t2) の編集のための会話です。タスクの内容は mcp__mantra__schedule_view、変更は mcp__mantra__schedule_edit で保存できます。",
      ].join("\n"),
    );
  });

  it("タスクが無いときは空文字を返す", () => {
    expect(editConversationInstructions([])).toBe("");
  });
});
