import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { toolResultLineCount, type ConversationEvent } from "../events";
import { compactToolInput } from "./tool-input";

const contentCompressionLevel = 3;

export function compressToolResultContent(content: string): Buffer {
  return zstdCompressSync(Buffer.from(content, "utf8"), {
    params: { [constants.ZSTD_c_compressionLevel]: contentCompressionLevel },
  });
}

export function decompressToolResultContent(data: Uint8Array): string {
  return zstdDecompressSync(data).toString("utf8");
}

export function encodeEventForStorage(event: ConversationEvent): {
  payload: unknown;
  contentZ: Buffer | null;
} {
  if (event.type === "tool_use")
    return {
      payload: {
        ...event.payload,
        input: compactToolInput(event.payload.name, event.payload.input),
      },
      contentZ: null,
    };
  if (event.type === "tool_result") {
    const { content, ...rest } = event.payload;
    if (typeof content !== "string") return { payload: rest, contentZ: null };
    return {
      payload: { ...rest, lines: toolResultLineCount(content) },
      contentZ: compressToolResultContent(content),
    };
  }
  return { payload: event.payload, contentZ: null };
}

export function readToolResultContent(
  payload: unknown,
  contentZ: Uint8Array | null,
): string | null {
  if (contentZ) {
    try {
      return decompressToolResultContent(contentZ);
    } catch {
      return null;
    }
  }
  if (payload === null || typeof payload !== "object") return null;
  const content = (payload as { content?: unknown }).content;
  return typeof content === "string" ? content : null;
}
