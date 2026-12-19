export type AnsiSpan = { from: number; to: number; style: string };
export type AnsiLine = { text: string; ansi: AnsiSpan[] };

type Color = { kind: "palette"; index: number } | { kind: "rgb"; hex: string };
type StyleState = {
  fg: Color | null;
  bg: Color | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
};
type Cell = { text: string; style: string | null };

const basicColors = [
  "#1a1d24",
  "#a51f40",
  "#176b43",
  "#7d5200",
  "#3f4ad0",
  "#8b1f8a",
  "#0b657e",
  "#5c6474",
  "#5c6474",
  "#b3264a",
  "#166f44",
  "#835600",
  "#4753d6",
  "#9a2499",
  "#0b697f",
  "#374151",
] as const;
const ink = "#1a1d24";
const surface = "#ffffff";
const dimDark = "#e1e4ea";
const dimLight = "#5c6474";
const cubeLevels = [0, 95, 135, 175, 215, 255] as const;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function emptyState(): StyleState {
  return {
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false,
  };
}

function rgbHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0"))
    .join("")}`;
}

function paletteColor(index: number): Color | null {
  if (index < 0 || index > 255) return null;
  if (index < 16) return { kind: "palette", index };
  if (index < 232) {
    const value = index - 16;
    return {
      kind: "rgb",
      hex: rgbHex(
        cubeLevels[Math.floor(value / 36)]!,
        cubeLevels[Math.floor((value % 36) / 6)]!,
        cubeLevels[value % 6]!,
      ),
    };
  }
  const gray = 8 + 10 * (index - 232);
  return { kind: "rgb", hex: rgbHex(gray, gray, gray) };
}

function colorHex(color: Color, bold: boolean): string {
  if (color.kind === "rgb") return color.hex;
  const index = bold && color.index < 8 ? color.index + 8 : color.index;
  return basicColors[index]!;
}

function luminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  const [r, g, b] = channels.map((channel) => {
    const ratio = channel / 255;
    return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function applySgr(state: StyleState, params: string): void {
  const tokens = params === "" ? ["0"] : params.split(";");
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.includes(":")) continue;
    const code = token === "" ? 0 : Number(token);
    if (!Number.isInteger(code)) continue;
    if (code === 0) {
      Object.assign(state, emptyState());
    } else if (code === 1) state.bold = true;
    else if (code === 2) state.dim = true;
    else if (code === 22) {
      state.bold = false;
      state.dim = false;
    } else if (code === 3) state.italic = true;
    else if (code === 23) state.italic = false;
    else if (code === 4) state.underline = true;
    else if (code === 24) state.underline = false;
    else if (code === 7) state.inverse = true;
    else if (code === 27) state.inverse = false;
    else if (code >= 30 && code <= 37) state.fg = { kind: "palette", index: code - 30 };
    else if (code >= 90 && code <= 97) state.fg = { kind: "palette", index: code - 90 + 8 };
    else if (code === 39) state.fg = null;
    else if (code >= 40 && code <= 47) state.bg = { kind: "palette", index: code - 40 };
    else if (code >= 100 && code <= 107) state.bg = { kind: "palette", index: code - 100 + 8 };
    else if (code === 49) state.bg = null;
    else if (code === 38 || code === 48) {
      const next = tokens[index + 1];
      if (next === undefined || next.includes(":")) continue;
      if (next === "5") {
        const n = tokens[index + 2];
        const parsed = n === undefined || n.includes(":") || n === "" ? NaN : Number(n);
        const color = Number.isInteger(parsed) ? paletteColor(parsed) : null;
        if (color === null) continue;
        if (code === 38) state.fg = color;
        else state.bg = color;
        index += 2;
      } else if (next === "2") {
        const channels = tokens.slice(index + 2, index + 5);
        if (
          channels.length < 3 ||
          channels.some(
            (value) => value.includes(":") || value === "" || !Number.isInteger(Number(value)),
          )
        )
          continue;
        const [r, g, b] = channels.map(Number);
        if ([r!, g!, b!].some((value) => value < 0 || value > 255)) continue;
        const color: Color = { kind: "rgb", hex: rgbHex(r!, g!, b!) };
        if (code === 38) state.fg = color;
        else state.bg = color;
        index += 4;
      }
    }
  }
}

function currentStyle(state: StyleState): string | null {
  const hasColors = state.fg !== null || state.bg !== null || state.dim || state.inverse;
  if (!hasColors && !state.bold && !state.italic && !state.underline) return null;
  const bgResolved = state.bg === null ? null : colorHex(state.bg, false);
  const backgroundForDefault = bgResolved ?? surface;
  const bgLuminance = luminance(backgroundForDefault);
  const defaultFg = bgLuminance >= 0.2 ? ink : surface;
  let fg = state.fg === null ? defaultFg : colorHex(state.fg, state.bold);
  let bg = bgResolved;
  if (state.inverse) {
    const invertedBackground = bg ?? surface;
    const invertedForeground = fg;
    fg = invertedBackground;
    bg = invertedForeground;
  }
  if (state.dim) {
    const finalBackground = bg ?? backgroundForDefault;
    fg = luminance(finalBackground) >= 0.2 ? dimLight : dimDark;
  }
  const declarations: string[] = [];
  if (hasColors) declarations.push(`color:${fg}`);
  if (bg !== null) declarations.push(`background-color:${bg}`);
  if (state.bold) declarations.push("font-weight:700");
  if (state.italic) declarations.push("font-style:italic");
  if (state.underline) declarations.push("text-decoration:underline");
  return declarations.length ? declarations.join(";") : null;
}

function isZeroWidth(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if (cp >= 0x1f3fb && cp <= 0x1f3ff) return true;
  if (cp === 0xfe0e || cp === 0xfe0f) return true;
  return /[\p{M}\p{Cf}]/u.test(ch);
}

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f1e6 && cp <= 0x1f1ff) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function graphemeWidth(text: string): number {
  if (text.includes("‍") || /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣]/u.test(text))
    return 2;
  let width = 0;
  for (const ch of text) {
    if (isZeroWidth(ch)) continue;
    const cp = ch.codePointAt(0)!;
    width += isWide(cp) ? 2 : 1;
  }
  return width;
}

function finalizeLine(cells: readonly Cell[]): AnsiLine {
  let text = "";
  const ansi: AnsiSpan[] = [];
  let open: { from: number; to: number; style: string } | null = null;
  for (const cell of cells) {
    const from = text.length;
    text += cell.text;
    const to = text.length;
    if (cell.style === null) {
      if (open) {
        ansi.push(open);
        open = null;
      }
      continue;
    }
    if (open && open.style === cell.style) open.to = to;
    else {
      if (open) ansi.push(open);
      open = { from, to, style: cell.style };
    }
  }
  if (open) ansi.push(open);
  return { text, ansi };
}

export function parseAnsiOutput(output: string, options: { truncated?: boolean } = {}): AnsiLine[] {
  let raw = output;
  if (options.truncated) {
    const newline = raw.indexOf("\n");
    if (newline < 0) return [];
    raw = raw.slice(newline + 1);
  }
  const lines: AnsiLine[] = [];
  let cells: Cell[] = [];
  let cursor = 0;
  const state = emptyState();
  const write = (text: string, width: number) => {
    const style = currentStyle(state);
    if (width === 0 && cursor > 0 && cells[cursor - 1]) {
      cells[cursor - 1] = { ...cells[cursor - 1]!, text: cells[cursor - 1]!.text + text };
      return;
    }
    if (cursor < cells.length) cells[cursor] = { text, style };
    else cells.push({ text, style });
    cursor += 1;
  };
  const finish = () => {
    lines.push(finalizeLine(cells));
    cells = [];
    cursor = 0;
  };
  let index = 0;
  while (index < raw.length) {
    const code = raw.charCodeAt(index);
    if (code === 0x1b) {
      const next = raw.charCodeAt(index + 1);
      if (next === 0x5b) {
        let end = index + 2;
        while (end < raw.length) {
          const c = raw.charCodeAt(end);
          if (c >= 0x40 && c <= 0x7e) break;
          end += 1;
        }
        if (end >= raw.length) {
          index = raw.length;
          break;
        }
        const final = raw[end]!;
        if (final === "m") {
          const params = raw.slice(index + 2, end);
          if (/^[0-9;:]*$/.test(params)) applySgr(state, params);
        }
        index = end + 1;
        continue;
      }
      if (next === 0x5d) {
        let end = index + 2;
        while (end < raw.length) {
          if (raw.charCodeAt(end) === 0x07) {
            end += 1;
            break;
          }
          if (raw.charCodeAt(end) === 0x1b && raw.charCodeAt(end + 1) === 0x5c) {
            end += 2;
            break;
          }
          end += 1;
        }
        index = end;
        continue;
      }
      if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
        let end = index + 2;
        while (end < raw.length) {
          if (raw.charCodeAt(end) === 0x1b && raw.charCodeAt(end + 1) === 0x5c) {
            end += 2;
            break;
          }
          end += 1;
        }
        index = end;
        continue;
      }
      let end = index + 1;
      while (end < raw.length && raw.charCodeAt(end) >= 0x20 && raw.charCodeAt(end) <= 0x2f)
        end += 1;
      if (end < raw.length) end += 1;
      index = end;
      continue;
    }
    if (code === 0x0a) {
      finish();
      index += 1;
      continue;
    }
    if (code === 0x0d) {
      cursor = 0;
      index += 1;
      continue;
    }
    if (code === 0x08) {
      cursor = Math.max(0, cursor - 1);
      index += 1;
      continue;
    }
    if (code === 0x09) {
      let column = 0;
      for (let cell = 0; cell < cursor && cell < cells.length; cell += 1)
        column += graphemeWidth(cells[cell]!.text);
      const spaces = 8 - (column % 8);
      for (let count = 0; count < spaces; count += 1) write(" ", 1);
      index += 1;
      continue;
    }
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < raw.length) {
      const c = raw.charCodeAt(end);
      if (
        c === 0x1b ||
        c === 0x0a ||
        c === 0x0d ||
        c === 0x08 ||
        c === 0x09 ||
        c < 0x20 ||
        c === 0x7f ||
        (c >= 0x80 && c <= 0x9f)
      )
        break;
      end += 1;
    }
    for (const { segment } of graphemes.segment(raw.slice(index, end)))
      write(segment, graphemeWidth(segment));
    index = end;
  }
  if (cells.length > 0 || cursor > 0) finish();
  return lines;
}

export function hasVisibleOutput(lines: readonly AnsiLine[]): boolean {
  return lines.some((line) => line.text.replace(/[\s​-‍⁠﻿]/gu, "") !== "");
}
