import type { OutputDecode } from "../../../shared/ws";

const streamingShortestMs = 1000;

export function outputRate(
  decode: OutputDecode | null,
  receivedAt: number,
  now: number,
): number | null {
  if (!decode || decode.tokens <= 0) return null;
  const elapsed = decode.streaming ? decode.ms + Math.max(0, now - receivedAt) : decode.ms;
  if (decode.streaming ? elapsed < streamingShortestMs : elapsed <= 0) return null;
  return Math.floor((decode.tokens * 1000) / elapsed);
}
