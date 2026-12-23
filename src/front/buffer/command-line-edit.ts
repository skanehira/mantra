export type EditResult = { value: string; cursor: number; deleted: string };
export type EditRegisters = {
  deleted: string;
  lastCommand: string | undefined;
  clipboard: string | null;
};

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

function boundary(value: string, at: number): number {
  const cursor = Math.max(0, Math.min(value.length, at));
  if (
    cursor > 0 &&
    cursor < value.length &&
    isLowSurrogate(value.charCodeAt(cursor)) &&
    isHighSurrogate(value.charCodeAt(cursor - 1))
  )
    return cursor - 1;
  return cursor;
}

function previousIndex(value: string, at: number): number {
  if (at <= 0) return 0;
  if (
    at >= 2 &&
    isLowSurrogate(value.charCodeAt(at - 1)) &&
    isHighSurrogate(value.charCodeAt(at - 2))
  )
    return at - 2;
  return at - 1;
}

function nextIndex(value: string, at: number): number {
  if (at >= value.length) return value.length;
  if (
    at + 1 < value.length &&
    isHighSurrogate(value.charCodeAt(at)) &&
    isLowSurrogate(value.charCodeAt(at + 1))
  )
    return at + 2;
  return at + 1;
}

type CharClass = "blank" | "word" | "wide" | "punct";

function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3041 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xa000 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

function classAt(value: string, at: number): CharClass {
  const code = value.codePointAt(at)!;
  const char = String.fromCodePoint(code);
  if (/\s/u.test(char)) return "blank";
  if (/[A-Za-z0-9_]/.test(char)) return "word";
  if (isWide(code)) return "wide";
  return "punct";
}

export function wordStartBefore(value: string, cursor: number): number {
  let at = boundary(value, cursor);
  while (at > 0) {
    const previous = previousIndex(value, at);
    if (classAt(value, previous) !== "blank") break;
    at = previous;
  }
  if (at === 0) return 0;
  const kind = classAt(value, previousIndex(value, at));
  while (at > 0) {
    const previous = previousIndex(value, at);
    if (classAt(value, previous) !== kind) break;
    at = previous;
  }
  return at;
}

export function deleteCharBefore(value: string, cursor: number): EditResult {
  const at = boundary(value, cursor);
  if (at === 0) return { value, cursor: 0, deleted: "" };
  const previous = previousIndex(value, at);
  return {
    value: value.slice(0, previous) + value.slice(at),
    cursor: previous,
    deleted: value.slice(previous, at),
  };
}

export function deleteCharAt(value: string, cursor: number): EditResult {
  const at = boundary(value, cursor);
  if (at >= value.length) return { value, cursor: at, deleted: "" };
  const next = nextIndex(value, at);
  return {
    value: value.slice(0, at) + value.slice(next),
    cursor: at,
    deleted: value.slice(at, next),
  };
}

export function deleteWordBefore(value: string, cursor: number): EditResult {
  const at = boundary(value, cursor);
  const start = wordStartBefore(value, at);
  return {
    value: value.slice(0, start) + value.slice(at),
    cursor: start,
    deleted: value.slice(start, at),
  };
}

export function deleteToStart(value: string, cursor: number): EditResult {
  const at = boundary(value, cursor);
  return {
    value: value.slice(at),
    cursor: 0,
    deleted: value.slice(0, at),
  };
}

export function insertAt(
  value: string,
  cursor: number,
  text: string,
): { value: string; cursor: number } {
  const at = boundary(value, cursor);
  return {
    value: value.slice(0, at) + text + value.slice(at),
    cursor: at + text.length,
  };
}

export function registerValue(name: string, registers: EditRegisters): string {
  if (name === '"') return registers.deleted;
  if (name === ":") return registers.lastCommand ?? "";
  if (name === "+" || name === "*") return registers.clipboard ?? "";
  return "";
}
