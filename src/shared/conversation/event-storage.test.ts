import { describe, expect, it } from "vite-plus/test";
import { prepareEventForStorage, decompressEventContent, storedToolResult } from "./event-storage";
import { toolResultLineCount } from "../events";

describe("会話の記録の保存形式", () => {
  it("ツールの結果の本文は圧縮し、payload には行数だけを入れる", () => {
    const content = "一行目\r\n\r\n  三行目  \n\n";
    const prepared = prepareEventForStorage({
      type: "tool_result",
      payload: {
        tool_use_id: "t1",
        is_error: false,
        content,
        truncated: false,
        bytes: 10,
      },
    });
    expect(prepared.payload).toEqual({
      tool_use_id: "t1",
      is_error: false,
      lines: 2,
      truncated: false,
      bytes: 10,
    });
    expect(prepared.contentZ).toBeInstanceOf(Buffer);
    expect(decompressEventContent(prepared.contentZ!)).toBe(content);
  });

  it("ask_developer の成功した回答の結果には question_answer を入れて保存する", () => {
    const content = "開発者の回答:\nQ: 進める?\nA: 進める";
    const prepared = prepareEventForStorage({
      type: "tool_result",
      payload: {
        tool_use_id: "t1",
        is_error: false,
        content,
        truncated: false,
        bytes: content.length,
      },
    });
    expect(prepared.payload).toEqual({
      tool_use_id: "t1",
      is_error: false,
      lines: 3,
      question_answer: true,
      truncated: false,
      bytes: content.length,
    });
    expect(decompressEventContent(prepared.contentZ!)).toBe(content);
  });

  it("旧い記録を縮めるときも ask_developer の回答の結果には question_answer を入れる", () => {
    const content = "開発者の回答:\nQ: 進める?\nA: 進める";
    const stored = storedToolResult(
      { tool_use_id: "t1", is_error: false, content, truncated: false, bytes: 10 },
      content,
    );
    expect(stored.payload).toEqual({
      tool_use_id: "t1",
      is_error: false,
      lines: 3,
      question_answer: true,
      truncated: false,
      bytes: 10,
    });
  });

  it("本文が空の結果は 0 行として保存する", () => {
    const prepared = prepareEventForStorage({
      type: "tool_result",
      payload: { tool_use_id: "t1", is_error: false, content: "", truncated: false, bytes: 0 },
    });
    expect(prepared.payload).toEqual({
      tool_use_id: "t1",
      is_error: false,
      lines: 0,
      truncated: false,
      bytes: 0,
    });
    expect(decompressEventContent(prepared.contentZ!)).toBe("");
  });

  it("ツールの実行の入力を縮めて保存する", () => {
    const prepared = prepareEventForStorage({
      type: "tool_use",
      payload: {
        tool_use_id: "t1",
        name: "Bash",
        input: { command: "echo a\necho b", description: "調べる", timeout: 1000 },
        parent_tool_use_id: null,
      },
    });
    expect(prepared.payload).toEqual({
      tool_use_id: "t1",
      name: "Bash",
      input: { command: "echo a", description: "調べる" },
      parent_tool_use_id: null,
    });
    expect(prepared.contentZ).toBeNull();
  });

  it("ほかの記録は payload をそのまま保存する", () => {
    const payload = { text: "こんにちは", parent_tool_use_id: null };
    const prepared = prepareEventForStorage({
      type: "assistant_text",
      payload,
    });
    expect(prepared).toEqual({ payload, contentZ: null });
  });
});

describe("本文の行数", () => {
  it.each([
    ["", 0],
    ["\n\n  \n", 0],
    ["a", 1],
    ["a\n", 1],
    ["a\n\nb\n", 2],
    ["a\r\n\r\nb\r\n", 2],
    ["a\rb\r", 1],
    ["  a  \n\t\n b", 2],
  ])("%j は %d 行", (content, lines) => {
    expect(toolResultLineCount(content)).toBe(lines);
  });
});
