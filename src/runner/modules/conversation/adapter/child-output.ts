import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

export function readChildOutput(input: Readable, onError: (error: Error) => void) {
  input.on("error", onError);
  const lines = createInterface({ input });
  lines.on("error", onError);
  return lines;
}
