import zlib from "node:zlib";
import { toolResultLineCount, type ConversationEvent } from "../events";
import { answerMessagePrefix } from "../recap/tool-questions";
import { shrinkToolInput } from "./tool-input";

export const eventContentCompressionLevel = 3;

export function compressEventContent(content: string): Buffer {
  return zlib.zstdCompressSync(Buffer.from(content, "utf8"), {
    params: { [zlib.constants.ZSTD_c_compressionLevel]: eventContentCompressionLevel },
  });
}

export function decompressEventContent(contentZ: Uint8Array): string {
  return zlib.zstdDecompressSync(contentZ).toString("utf8");
}

export type PreparedEvent = {
  payload: unknown;
  contentZ: Buffer | null;
};

function questionAnswerFlag(content: string): { question_answer?: true } {
  return content.startsWith(answerMessagePrefix) ? { question_answer: true } : {};
}

export function prepareEventForStorage(event: ConversationEvent): PreparedEvent {
  if (event.type === "tool_result") {
    const { content, ...rest } = event.payload;
    if (typeof content !== "string") return { payload: event.payload, contentZ: null };
    return {
      payload: { ...rest, lines: toolResultLineCount(content), ...questionAnswerFlag(content) },
      contentZ: compressEventContent(content),
    };
  }
  if (event.type === "tool_use") {
    return {
      payload: {
        ...event.payload,
        input: shrinkToolInput(event.payload.name, event.payload.input),
      },
      contentZ: null,
    };
  }
  return { payload: event.payload, contentZ: null };
}

export function storedToolResult(
  payload: Record<string, unknown>,
  content: string,
): { payload: Record<string, unknown>; contentZ: Buffer } {
  const { content: _content, ...rest } = payload;
  return {
    payload: { ...rest, lines: toolResultLineCount(content), ...questionAnswerFlag(content) },
    contentZ: compressEventContent(content),
  };
}
