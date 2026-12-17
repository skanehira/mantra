import { expect, it } from "vite-plus/test";
import { DshMapping, mapTool } from "./dsh-mapping";

it.each([
  ["read", { file_path: "README", offset: 4 }, { name: "Read", input: { file_path: "README" } }],
  [
    "grep",
    { pattern: "TODO", path: "src", glob: "*.ts" },
    { name: "Grep", input: { pattern: "TODO", path: "src" } },
  ],
  ["glob", { pattern: "*.ts", path: "." }, { name: "Glob", input: { pattern: "*.ts" } }],
  ["read_image", { file_path: "a.png" }, { name: "read_image", input: { file_path: "a.png" } }],
  ["apply_patch", { patch: "diff" }, { name: "apply_patch", input: { patch: "diff" } }],
] as const)("dsh の %s を会話に記録する名前と引数に写す", (name, input, expected) => {
  expect(mapTool(name, input)).toEqual(expected);
});

it("tool_call_update の画像のブロックを tool_result の images に写し、読めない画像は omittedImages に数える", () => {
  const mapping = new DshMapping("model");
  mapping.update({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "read_image",
    rawInput: {},
  });
  const png = Buffer.from("png");
  const result = mapping.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "completed",
    content: [
      { type: "content", content: { type: "text", text: "<path>a.png</path>" } },
      {
        type: "content",
        content: { type: "image", data: png.toString("base64"), mimeType: "image/png" },
      },
      { type: "content", content: { type: "image", data: "not-base64!!", mimeType: "image/png" } },
      {
        type: "content",
        content: { type: "image", data: png.toString("base64"), mimeType: "image/svg+xml" },
      },
      { type: "content", content: { type: "image", data: "", mimeType: "image/png" } },
      { type: "content", content: { type: "text", text: "done" } },
    ],
  });
  expect(result).toEqual({
    kind: "tool_result",
    uuid: "c1:result",
    toolUseId: "c1",
    parentToolUseId: null,
    isError: false,
    content: "<path>a.png</path>done",
    images: [{ mediaType: "image/png", data: png }],
    omittedImages: 3,
    diff: null,
  });
});

it("画像を含まない tool_call_update は従来どおり content だけを写す", () => {
  const mapping = new DshMapping("model");
  mapping.update({
    sessionUpdate: "tool_call",
    toolCallId: "b1",
    title: "bash",
    rawInput: { command: "ls" },
  });
  expect(
    mapping.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "b1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "ok" } }],
    }),
  ).toEqual({
    kind: "tool_result",
    uuid: "b1:result",
    toolUseId: "b1",
    parentToolUseId: null,
    isError: false,
    content: "ok",
    images: [],
    omittedImages: 0,
    diff: null,
  });
});
