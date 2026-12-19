import { decodeNamedCharacterReference } from "decode-named-character-reference";
import { defaultSchema, type Schema } from "hast-util-sanitize";
import type { Element, ElementContent, Root as HastRoot } from "hast";
import { markdownLinks } from "./markdown-links";
import { highlightCode } from "./markdown-highlight";
import { strongestSymbol } from "../stock/marks";
import type {
  Content as MdastContent,
  Parent as MdastParent,
  PhrasingContent,
  Root as MdastRoot,
  Text as MdastText,
} from "mdast";

export type SourceToken = { text: string; start: number; end: number };
type ColoredToken = SourceToken & { highlight?: string };

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const ENTITY = /^&(?:#(?:[xX]([0-9a-fA-F]{1,6})|([0-9]{1,7}))|([A-Za-z][A-Za-z0-9]{1,31}));/;
const SPACE = /\s|^$/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}　-〿＀-￯]/u;

function decodeEntity(entity: string): string | null {
  const numeric = /^&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));$/.exec(entity);
  if (numeric) {
    const value = numeric[1] ? Number.parseInt(numeric[1], 16) : Number.parseInt(numeric[2], 10);
    if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff) return "�";
    if (value >= 0xd800 && value <= 0xdfff) return "�";
    return String.fromCodePoint(value);
  }
  const named = /^&([A-Za-z][A-Za-z0-9]{1,31});$/.exec(entity);
  return named ? decodeNamedCharacterReference(named[1]) || null : null;
}

const CHARACTER_REFERENCE = /&(?:#(?:[xX][0-9a-fA-F]{1,6}|[0-9]{1,7})|[A-Za-z][A-Za-z0-9]{1,31});/g;

export function decodeCharacterReferences(raw: string): string {
  return raw.replace(CHARACTER_REFERENCE, (entity) => decodeEntity(entity) ?? entity);
}

export function decodeSourceTokens(raw: string, base = 0): SourceToken[] {
  const tokens: SourceToken[] = [];
  let index = 0;
  while (index < raw.length) {
    const char = raw[index];
    if (char === "\\" && index + 1 < raw.length && ASCII_PUNCTUATION.test(raw[index + 1])) {
      const next = raw.codePointAt(index + 1)!;
      const length = next > 0xffff ? 2 : 1;
      const text = raw.slice(index + 1, index + 1 + length);
      for (let unit = 0; unit < text.length; unit++)
        tokens.push({ text: text[unit], start: base + index, end: base + index + 1 + length });
      index += 1 + length;
      continue;
    }
    if (char === "&") {
      const match = ENTITY.exec(raw.slice(index));
      if (match) {
        const decoded = decodeEntity(match[0]);
        if (decoded !== null) {
          for (let unit = 0; unit < decoded.length; unit++)
            tokens.push({
              text: decoded[unit],
              start: base + index,
              end: base + index + match[0].length,
            });
          index += match[0].length;
          continue;
        }
      }
    }
    if (char === "\r") {
      const length = raw[index + 1] === "\n" ? 2 : 1;
      tokens.push({ text: "\n", start: base + index, end: base + index + length });
      index += length;
      continue;
    }
    const codePoint = raw.codePointAt(index)!;
    const length = codePoint > 0xffff ? 2 : 1;
    for (let unit = 0; unit < length; unit++)
      tokens.push({
        text: raw[index + unit],
        start: base + index,
        end: base + index + length,
      });
    index += length;
  }
  return tokens;
}

export function decodeSourceText(raw: string, base = 0): { text: string; tokens: SourceToken[] } {
  const tokens = decodeSourceTokens(raw, base);
  return { text: tokens.map((token) => token.text).join(""), tokens };
}

export function mapTextTokens(
  source: string,
  start: number,
  end: number,
  value: string,
): SourceToken[] {
  if (start === end || !value) return value ? [{ text: value, start, end }] : [];
  const raw = source.slice(start, end);
  if (raw === value) {
    const tokens: SourceToken[] = [];
    for (let index = 0; index < value.length; index++) {
      const char = value[index];
      tokens.push({ text: char, start: start + index, end: start + index + 1 });
    }
    return tokens;
  }
  const tokens = decodeSourceTokens(raw, start);
  if (tokens.map((token) => token.text).join("") === value) return tokens;
  if (raw.length === value.length) {
    const tokens: SourceToken[] = [];
    for (let index = 0; index < value.length; index++)
      tokens.push({ text: value[index], start: start + index, end: start + index + 1 });
    return tokens;
  }
  const fallback: SourceToken[] = [];
  let cursor = start;
  for (let index = 0; index < value.length;) {
    const char = String.fromCodePoint(value.codePointAt(index)!);
    const at = source.indexOf(char, cursor);
    if (at < 0 || at + char.length > end) return [{ text: value, start, end }];
    for (let unit = 0; unit < char.length; unit++)
      fallback.push({ text: char[unit], start: at, end: at + char.length });
    cursor = at + char.length;
    index += char.length;
  }
  return fallback;
}

export function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

export function lineOfOffset(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

function flanking(before: string, after: string) {
  const space = { before: SPACE.test(before), after: SPACE.test(after) };
  const punct = { before: PUNCTUATION.test(before), after: PUNCTUATION.test(after) };
  const left = !space.after && (!punct.after || space.before || punct.before || CJK.test(before));
  const right = !space.before && (!punct.before || space.after || punct.after || CJK.test(after));
  return { left, right, punct };
}

type Delimiter = {
  index: number;
  length: number;
  char: string;
  canOpen: boolean;
  canClose: boolean;
};

function delimiters(
  value: string,
  offsets?: readonly ({ start: number; end: number } | undefined)[],
): Delimiter[] {
  const single = (index: number) => {
    const offset = offsets?.[index];
    return !offset || offset.end - offset.start === 1;
  };
  const found: Delimiter[] = [];
  for (let index = 0; index < value.length;) {
    const char = value[index];
    if (char !== "*" && char !== "_" && char !== "~") {
      index += 1;
      continue;
    }
    if (!single(index)) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (value[end] === char && single(end)) end += 1;
    const run = end - index;
    if (char === "~") {
      if (run === 2) {
        const { left, right } = flanking(value.slice(index - 1, index), value.slice(end, end + 1));
        found.push({ index, length: 2, char, canOpen: left, canClose: right });
      }
    } else {
      const length = Math.min(run, 2);
      const { left, right, punct } = flanking(
        value.slice(index - 1, index),
        value.slice(end, end + 1),
      );
      const canOpen = char === "_" ? left && (!right || punct.before) : left;
      const canClose = char === "_" ? right && (!left || punct.after) : right;
      found.push({ index, length, char, canOpen, canClose });
    }
    index = end;
  }
  return found;
}

type PositionedText = {
  value: string;
  offsets: ({ start: number; end: number } | undefined)[];
};

function offsetsOf(value: string, tokens: readonly SourceToken[]) {
  const offsets: ({ start: number; end: number } | undefined)[] = [];
  for (const token of tokens) {
    offsets.push({ start: token.start, end: token.end });
    if (offsets.length >= value.length) break;
  }
  while (offsets.length < value.length) offsets.push(undefined);
  return offsets.slice(0, value.length);
}

function pointAt(offset: number, lineStarts: readonly number[]) {
  const line = lineOfOffset(lineStarts, offset);
  return { offset, line: line + 1, column: offset - lineStarts[line] + 1 };
}

function positionedNode(
  type: "strong" | "emphasis" | "delete",
  children: PhrasingContent[],
  start: number,
  end: number,
  lineStarts: readonly number[],
) {
  return {
    type,
    children,
    position: { start: pointAt(start, lineStarts), end: pointAt(end, lineStarts) },
  } as PhrasingContent;
}

function textNode(
  value: string,
  start: number,
  end: number,
  lineStarts: readonly number[],
): MdastText {
  return {
    type: "text",
    value,
    position: { start: pointAt(start, lineStarts), end: pointAt(end, lineStarts) },
  };
}

function cjkInline(item: PositionedText, lineStarts: readonly number[]): PhrasingContent[] {
  const { value, offsets } = item;
  if (!/[*_~]/.test(value)) {
    const first = offsets[0];
    const last = offsets[value.length - 1];
    return first && last
      ? [textNode(value, first.start, last.end, lineStarts)]
      : [{ type: "text", value }];
  }
  const found = delimiters(value, offsets);
  const parts: PhrasingContent[] = [];
  let cursor = 0;
  const pushText = (to: number) => {
    if (to <= cursor) return;
    const from = offsets[cursor];
    const last = offsets[to - 1];
    parts.push(
      from && last
        ? textNode(value.slice(cursor, to), from.start, last.end, lineStarts)
        : { type: "text", value: value.slice(cursor, to) },
    );
    cursor = to;
  };
  for (let index = 0; index < found.length; index++) {
    const open = found[index];
    if (!open.canOpen || open.index < cursor) continue;
    let closeIndex = -1;
    for (let next = index + 1; next < found.length; next++) {
      const candidate = found[next];
      if (
        candidate.char !== open.char ||
        candidate.length !== open.length ||
        !candidate.canClose ||
        (open.char === "~" && candidate.length !== 2)
      )
        continue;
      closeIndex = next;
      break;
    }
    if (closeIndex < 0) continue;
    const close = found[closeIndex];
    const innerStart = open.index + open.length;
    if (innerStart >= close.index) continue;
    const startOffset = offsets[open.index];
    const endOffset = offsets[close.index + close.length - 1];
    if (!startOffset || !endOffset) continue;
    pushText(open.index);
    const inner = cjkInline(
      {
        value: value.slice(innerStart, close.index),
        offsets: offsets.slice(innerStart, close.index),
      },
      lineStarts,
    );
    const type = open.char === "~" ? "delete" : open.length === 2 ? "strong" : "emphasis";
    parts.push(positionedNode(type, inner, startOffset.start, endOffset.end, lineStarts));
    cursor = close.index + close.length;
    index = closeIndex;
  }
  pushText(value.length);
  return parts.length ? parts : [{ type: "text", value }];
}

export function remarkCjkEmphasis() {
  return (tree: MdastRoot, file: { value?: unknown }) => {
    const source = typeof file.value === "string" ? file.value : "";
    if (!source) return;
    const lineStarts = lineStartsOf(source);
    const visitChildren = (parent: MdastParent) => {
      for (let index = 0; index < parent.children.length; index++) {
        const child = parent.children[index];
        if (child.type === "text") {
          const text = child as MdastText;
          if (!/[*_~]/.test(text.value)) continue;
          const start = text.position?.start.offset;
          const end = text.position?.end.offset;
          if (start === undefined || end === undefined) continue;
          const tokens = mapTextTokens(source, start, end, text.value);
          const offsets = offsetsOf(text.value, tokens);
          const replacement = cjkInline({ value: text.value, offsets }, lineStarts);
          if (replacement.length === 1 && replacement[0].type === "text") continue;
          parent.children.splice(index, 1, ...replacement);
          index += replacement.length - 1;
        } else if ("children" in child) {
          visitChildren(child as MdastParent);
        }
      }
    };
    visitChildren(tree);
  };
}

type RawStyle = "strong" | "emphasis" | "delete";

function rawMarker(
  source: string,
  start: number,
  end: number,
  lineStarts: readonly number[],
): MdastText | null {
  if (start >= end) return null;
  return {
    type: "text",
    value: source.slice(start, end),
    position: { start: pointAt(start, lineStarts), end: pointAt(end, lineStarts) },
  } as MdastText;
}

function wrapRawStyles(
  children: MdastContent[],
  position: MdastParent["position"] | undefined,
  styles: readonly RawStyle[],
): MdastContent {
  let nodes = children;
  for (const style of [...styles].reverse()) {
    nodes = [
      {
        type: style,
        children: nodes,
        ...(position ? { position } : {}),
      } as MdastContent,
    ];
  }
  return nodes[0]!;
}

function transformRawChildren(
  node: MdastContent | MdastRoot,
  source: string,
  lineStarts: readonly number[],
  styles: readonly RawStyle[],
): void {
  if (!("children" in node) || !Array.isArray(node.children)) return;
  const parent = node as { children: MdastContent[] };
  for (let index = 0; index < parent.children.length; index++) {
    const child = parent.children[index]!;
    if (child.type === "strong" || child.type === "emphasis" || child.type === "delete") {
      const replacement = flattenRawEmphasis(child, source, lineStarts, styles);
      parent.children.splice(index, 1, ...replacement);
      index += replacement.length - 1;
    } else {
      transformRawChildren(child, source, lineStarts, styles);
    }
  }
}

function flattenRawEmphasis(
  node: { type: RawStyle; children: PhrasingContent[]; position?: MdastParent["position"] },
  source: string,
  lineStarts: readonly number[],
  styles: readonly RawStyle[],
): MdastContent[] {
  const nextStyles = [...styles, node.type];
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined || !node.children.length) {
    const marker =
      start === undefined || end === undefined ? null : rawMarker(source, start, end, lineStarts);
    return marker ? [marker] : [node as MdastContent];
  }
  const first = node.children[0]!;
  const last = node.children[node.children.length - 1]!;
  const contentStart = first.position?.start.offset;
  const contentEnd = last.position?.end.offset;
  const out: MdastContent[] = [];
  if (contentStart !== undefined && contentStart > start) {
    const marker = rawMarker(source, start, contentStart, lineStarts);
    if (marker) out.push(marker);
  }
  let group: MdastContent[] = [];
  const flushGroup = () => {
    if (!group.length) return;
    for (const child of group) transformRawChildren(child, source, lineStarts, nextStyles);
    const startPoint = group.find((child) => child.position?.start)?.position?.start;
    const endPoint = [...group].reverse().find((child) => child.position?.end)?.position?.end;
    out.push(
      wrapRawStyles(
        group,
        startPoint && endPoint ? { start: startPoint, end: endPoint } : undefined,
        nextStyles,
      ),
    );
    group = [];
  };
  for (const child of node.children) {
    if (child.type === "strong" || child.type === "emphasis" || child.type === "delete") {
      flushGroup();
      out.push(...flattenRawEmphasis(child, source, lineStarts, nextStyles));
    } else if (child.type === "html") {
      flushGroup();
      out.push(child as MdastContent);
    } else {
      group.push(child);
    }
  }
  flushGroup();
  if (contentEnd !== undefined && end > contentEnd) {
    const marker = rawMarker(source, contentEnd, end, lineStarts);
    if (marker) out.push(marker);
  }
  return out;
}

export function remarkRawEmphasis() {
  return (tree: MdastRoot, file: { value?: unknown }) => {
    const source = typeof file.value === "string" ? file.value : "";
    if (!source) return;
    transformRawChildren(tree, source, lineStartsOf(source), []);
  };
}

const DETAILS_TAG = /<\/?(?:details|summary)\b[^>]*>|<\/?(?:details|summary)\s*>/i;

function shiftPosition<
  T extends {
    position?: {
      start: { offset?: number; line: number; column: number };
      end: { offset?: number; line: number; column: number };
    };
  },
>(node: T, offsetDelta: number, lineDelta: number) {
  if (!node.position) return node;
  for (const point of [node.position.start, node.position.end]) {
    if (point.offset !== undefined) point.offset += offsetDelta;
    point.line += lineDelta;
  }
  return node;
}

export function remarkLiteralDetails(this: { parse?: (value: string) => MdastRoot }) {
  const parse = this.parse ? this.parse.bind(this) : undefined;
  return (tree: MdastRoot, file: { value?: unknown }) => {
    const source = typeof file.value === "string" ? file.value : "";
    const starts = lineStartsOf(source);
    const visitChildren = (parent: MdastParent) => {
      for (let index = 0; index < parent.children.length; index++) {
        const child = parent.children[index];
        if (child.type === "html") {
          const html = child as { value: string; position?: MdastText["position"] };
          const br = /^<br\b[^>]*\/?>$/i.exec(html.value.trim());
          if (br && !/^<br\s*\/?>$/i.test(br[0])) {
            parent.children[index] = {
              type: "text",
              value: html.value,
              position: html.position,
            } as MdastContent;
            continue;
          }
          if (!DETAILS_TAG.test(html.value)) continue;
          if (!html.value.includes("\n") || !parse) {
            parent.children[index] = {
              type: "text",
              value: html.value,
              position: html.position,
            } as MdastContent;
            continue;
          }
          const base = html.position?.start.offset ?? 0;
          const lines = html.value.split("\n");
          const replacement: MdastContent[] = [];
          let offset = base;
          let line = 0;
          let tagLines: { value: string; offset: number; line: number }[] = [];
          const flushTags = () => {
            if (!tagLines.length) return;
            const first = tagLines[0];
            const last = tagLines.at(-1)!;
            const value = tagLines.map((item) => item.value).join("\n");
            const lineOf = (at: number) => lineOfOffset(starts, at);
            replacement.push({
              type: "paragraph",
              children: [
                {
                  type: "text",
                  value,
                  position: {
                    start: {
                      offset: first.offset,
                      line: lineOf(first.offset) + 1,
                      column: 1,
                    },
                    end: {
                      offset: last.offset + last.value.length,
                      line: lineOf(last.offset + last.value.length) + 1,
                      column: 1,
                    },
                  },
                },
              ],
            });
            tagLines = [];
          };
          let markdown: { value: string; offset: number; line: number }[] = [];
          const flushMarkdown = () => {
            if (!markdown.length) return;
            flushTags();
            const text = markdown.map((item) => item.value).join("\n");
            const parsed = parse(text);
            for (const node of parsed.children) {
              shiftPosition(node, markdown[0].offset, lineOfOffset(starts, markdown[0].offset));
              replacement.push(node as MdastContent);
            }
            markdown = [];
          };
          for (let row = 0; row < lines.length; row++) {
            const value = lines[row];
            const lineOffset = offset;
            if (
              /^ {0,3}<\/?(?:details|summary)\b/i.test(value) ||
              /<\/?(?:details|summary)\b/i.test(value)
            ) {
              flushMarkdown();
              tagLines.push({ value, offset: lineOffset, line });
            } else {
              markdown.push({ value, offset: lineOffset, line });
            }
            offset += value.length + 1;
            line += 1;
          }
          flushMarkdown();
          flushTags();
          parent.children.splice(index, 1, ...replacement);
          index += replacement.length - 1;
          continue;
        }
        if ("children" in child) visitChildren(child as MdastParent);
      }
    };
    visitChildren(tree);
  };
}

const ALLOWED_TAGS = defaultSchema.tagNames?.filter(
  (tag) => tag !== "details" && tag !== "summary" && tag !== "picture" && tag !== "source",
);
const ALLOWED_ATTRIBUTES = defaultSchema.attributes?.["*"]?.filter(
  (attribute) => attribute !== "colSpan" && attribute !== "rowSpan",
);

export const markdownSanitizeSchema: Schema = {
  ...defaultSchema,
  tagNames: ALLOWED_TAGS,
  attributes: {
    ...defaultSchema.attributes,
    ...(ALLOWED_ATTRIBUTES ? { "*": ALLOWED_ATTRIBUTES } : {}),
    br: [],
    a: ["href", "title"],
    img: ["src", "alt", "title"],
    input: [
      ["disabled", true],
      ["type", "checkbox"],
      ["checked", true],
    ],
    code: [["className", /^language-[A-Za-z0-9_-]+$/]],
    li: [["className", "task-list-item"]],
    ul: [["className", "contains-task-list"]],
    ol: [["className", "contains-task-list"]],
    th: ["align"],
    td: ["align"],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https"],
    src: ["http", "https"],
  },
  clobber: ["ariaDescribedBy", "ariaLabelledBy", "id", "name"],
};

export type AnnotateContext = {
  source: string;
  baseOffset: number;
  lineOffset: number;
  linkMode?: "raw" | "label";
  hideActiveLine?: boolean;
  query?: string | null;
  quoteLine?: (line: number) => number | undefined;
  markOf?: (line: number) => string | undefined;
  plainText?: boolean;
  selection?: readonly { from: number; to: number }[];
  cursor?: number | null;
  cursorLine?: number | null;
  flashLines?: ReadonlySet<number>;
  quoteLines?: ReadonlyMap<
    number,
    { part: "head" | "body" | "more"; last: boolean; quoteKind?: string }
  >;
  targetRange?: { from: number; to: number } | null;
};

function markRanges(text: string, query: string | null | undefined): [number, number][] {
  if (!query) return [];
  const sensitive = query !== query.toLowerCase();
  const needle = sensitive ? query : query.toLowerCase();
  const haystack = sensitive ? text : text.toLowerCase();
  const ranges: [number, number][] = [];
  let found = haystack.indexOf(needle);
  while (found >= 0) {
    const end = found + needle.length;
    const previous = ranges.at(-1);
    if (previous && found < previous[1]) previous[1] = Math.max(previous[1], end);
    else ranges.push([found, end]);
    found = haystack.indexOf(needle, end);
  }
  return ranges;
}

function elementWithText(
  tagName: string,
  text: string,
  properties: Record<string, unknown>,
): Element {
  return {
    type: "element",
    tagName,
    properties: properties as Element["properties"],
    children: [{ type: "text", value: text }],
  };
}

function fencedCodeRange(
  source: string,
  start: number,
  end: number,
  value: string,
): SourceToken[] | null {
  const raw = source.slice(start, end);
  const lines = raw.split("\n");
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0] ?? "");
  if (!fence) return null;
  const marker = fence[1];
  let closing: number | null = null;
  for (let index = lines.length - 1; index >= 1; index--) {
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[index]);
    if (close && close[1][0] === marker[0] && close[1].length >= marker.length) {
      closing = index;
      break;
    }
  }
  const contentStart = start + lines[0].length + 1;
  const contentEnd = closing === null ? end : start + lines.slice(0, closing).join("\n").length + 1;
  const rawContent = source.slice(contentStart, contentEnd);
  if (rawContent === value) return mapTextTokens(source, contentStart, contentEnd, value);
  if (rawContent.startsWith(value))
    return mapTextTokens(source, contentStart, contentStart + value.length, value);
  if (value.startsWith(rawContent))
    return [
      ...mapTextTokens(source, contentStart, contentEnd, rawContent),
      ...Array.from({ length: value.length - rawContent.length }, (_, offset) => ({
        text: value[rawContent.length + offset],
        start: contentEnd + offset,
        end: contentEnd + offset + 1,
      })),
    ];
  return mapTextTokens(source, contentStart, contentEnd, value);
}

function indentedCodeTokens(
  source: string,
  start: number,
  end: number,
  value: string,
): SourceToken[] {
  const tokens: SourceToken[] = [];
  let output = 0;
  let offset = start;
  while (offset < end && output < value.length) {
    let lineEnd = source.indexOf("\n", offset);
    if (lineEnd < 0 || lineEnd > end) lineEnd = end;
    const line = source.slice(offset, lineEnd);
    const indent = /^ {0,4}/.exec(line)?.[0].length ?? 0;
    for (let index = indent; index < line.length && output < value.length; index++) {
      tokens.push({ text: line[index], start: offset + index, end: offset + index + 1 });
      output++;
    }
    if (lineEnd < end && output < value.length) {
      tokens.push({ text: "\n", start: lineEnd, end: lineEnd + 1 });
      output++;
    }
    offset = lineEnd + 1;
  }
  while (output < value.length) {
    tokens.push({ text: value[output], start: end, end });
    output++;
  }
  return tokens;
}

function codeTokens(
  source: string,
  blockStart: number,
  blockEnd: number,
  value: string,
): SourceToken[] {
  return (
    fencedCodeRange(source, blockStart, blockEnd, value) ??
    indentedCodeTokens(source, blockStart, blockEnd, value)
  );
}

export function rehypeAnnotate(context: AnnotateContext) {
  const { source, baseOffset, lineOffset } = context;
  const starts = lineStartsOf(source);
  const markedLines = new Set<number>();
  const absoluteStarts = starts.map((value) => value + baseOffset);
  const links = markdownLinks(source, { mode: context.linkMode === "raw" ? "pc" : "label" }).map(
    (link) => ({
      ...link,
      from: link.from + baseOffset,
      to: link.to + baseOffset,
    }),
  );

  return (tree: HastRoot) => {
    const lineOf = (absolute: number) => lineOfOffset(absoluteStarts, absolute) + lineOffset;
    const lineStartOf = (absolute: number) =>
      absoluteStarts[lineOfOffset(absoluteStarts, absolute)];
    const linkAt = (offset: number) =>
      links.find((link) => link.from <= offset && offset < link.to);
    const selectedToken = (start: number, end: number) =>
      context.selection?.some((range) => range.from <= start && start < range.to) === true ||
      (start === end &&
        context.selection?.some((range) => range.from <= start && start <= range.to) === true);
    const spanElements = (
      tokens: ColoredToken[],
      markForLine: (line: number) => string | undefined,
    ): ElementContent[] => {
      const result: ElementContent[] = [];
      const line = lineOf(tokens[0].start);
      const prefix = [0];
      for (const token of tokens) prefix.push(prefix.at(-1)! + token.text.length);
      const searchRanges = markRanges(tokens.map((token) => token.text).join(""), context.query);
      let index = 0;
      while (index < tokens.length) {
        const first = tokens[index];
        let last = index;
        const oneToOne = (token: SourceToken) => token.end - token.start === token.text.length;
        if (oneToOne(first)) {
          while (
            last + 1 < tokens.length &&
            oneToOne(tokens[last + 1]) &&
            tokens[last + 1].start === tokens[last].end &&
            tokens[last + 1].highlight === first.highlight &&
            selectedToken(tokens[last + 1].start, tokens[last + 1].end) ===
              selectedToken(first.start, first.end)
          )
            last++;
        }
        const chosen = tokens.slice(index, last + 1);
        const value = chosen.map((token) => token.text).join("");
        const start = chosen[0].start;
        const end = chosen.at(-1)!.end;
        const lineStart = lineStartOf(start);
        const properties: Record<string, unknown> = {
          dataSourceStart: start,
          dataSourceEnd: end,
          dataSourceLine: line,
          dataCol: start - lineStart,
        };
        if (chosen.some((token) => !oneToOne(token))) properties.dataColEnd = end - lineStart;
        const quoted = context.quoteLine?.(line);
        if (quoted !== undefined) properties.dataQuoteLine = quoted;
        if (!markedLines.has(line)) {
          markedLines.add(line);
          const mark = markForLine(line);
          if (mark) {
            properties.dataMark = mark;
            properties.className = ["md-marked"];
          }
        }
        const extraClasses: string[] = ["cm-line"];
        if (context.cursorLine === line && !context.hideActiveLine)
          extraClasses.push("cm-activeLine");
        const quoteLine = context.quoteLines?.get(line);
        if (quoteLine) {
          extraClasses.push("cm-quote-line", "cm-file-quote");
          if (quoteLine.part === "head") extraClasses.push("cm-quote-head", "cm-quote-first");
          if (quoteLine.last) extraClasses.push("cm-quote-last");
          if (quoteLine.part === "more") extraClasses.push("cm-quote-more");
          if (quoteLine.part === "body" && quoteLine.quoteKind !== "conversation")
            extraClasses.push("cm-quote-source");
        }
        if (context.flashLines?.has(line)) extraClasses.push("cm-quote-flash");
        if (first.highlight) extraClasses.push(first.highlight);
        if (context.targetRange && start < context.targetRange.to && end > context.targetRange.from)
          extraClasses.push("phone-quote-target");
        if (selectedToken(start, end)) extraClasses.push("md-selected");
        if (extraClasses.length) {
          const existing = properties.className;
          properties.className = [
            ...(Array.isArray(existing)
              ? existing.map(String)
              : typeof existing === "string"
                ? existing.split(" ")
                : []),
            ...extraClasses,
          ].filter(Boolean);
        }
        if (context.cursorLine === line) properties.dataCursorLine = "true";
        const chunkStart = prefix[index];
        const chunkEnd = prefix[last + 1];
        const ranges = searchRanges
          .map(([from, to]): [number, number] => [
            Math.max(from, chunkStart) - chunkStart,
            Math.min(to, chunkEnd) - chunkStart,
          ])
          .filter(([from, to]) => from < to);
        if (!ranges.length) {
          result.push(elementWithText("span", value, properties));
        } else {
          let cursor = 0;
          for (const [from, to] of ranges) {
            if (from > cursor) {
              const partStart = start + cursor;
              result.push(
                elementWithText("span", value.slice(cursor, from), {
                  ...properties,
                  ...(oneToOne(first)
                    ? {
                        dataSourceStart: partStart,
                        dataSourceEnd: partStart + (from - cursor),
                        dataCol: partStart - lineStart,
                      }
                    : {}),
                }),
              );
            }
            const existing = properties.className;
            const existingClasses = Array.isArray(existing)
              ? existing.map(String)
              : typeof existing === "string"
                ? [existing]
                : [];
            result.push(
              elementWithText("mark", value.slice(from, to), {
                ...properties,
                className: [
                  "bg-sel",
                  "text-inherit",
                  ...(existingClasses.includes("md-selected") ? ["md-selected"] : []),
                ],
                ...(oneToOne(first)
                  ? {
                      dataSourceStart: start + from,
                      dataSourceEnd: start + to,
                      dataCol: start + from - lineStart,
                    }
                  : {}),
              }),
            );
            cursor = to;
          }
          if (cursor < value.length)
            result.push(
              elementWithText("span", value.slice(cursor), {
                ...properties,
                ...(oneToOne(first)
                  ? {
                      dataSourceStart: start + cursor,
                      dataSourceEnd: end,
                      dataCol: start + cursor - lineStart,
                    }
                  : {}),
              }),
            );
        }
        index = last + 1;
      }
      return result;
    };

    const makeSpans = (
      tokens: ColoredToken[],
      insideLink: boolean,
      markForLine: (line: number) => string | undefined = (line) => context.markOf?.(line),
    ): ElementContent[] => {
      const result: ElementContent[] = [];
      const byLine: ColoredToken[][] = [];
      for (const token of tokens) {
        const line = lineOf(token.start);
        const group = byLine.at(-1);
        if (group && lineOf(group[0].start) === line) group.push(token);
        else byLine.push([token]);
      }
      for (const lineTokens of byLine) {
        const segments: { link?: (typeof links)[number]; tokens: ColoredToken[] }[] = [];
        for (const token of lineTokens) {
          const link = insideLink ? undefined : linkAt(token.start);
          const last = segments.at(-1);
          if (last && last.link?.from === link?.from && last.link?.to === link?.to)
            last.tokens.push(token);
          else segments.push({ link, tokens: [token] });
        }
        for (const segment of segments) {
          const children = spanElements(segment.tokens, markForLine);
          if (segment.link)
            result.push({
              type: "element",
              tagName: "a",
              properties: { href: segment.link.url },
              children,
            });
          else result.push(...children);
        }
      }
      return result;
    };

    const annotateText = (
      text: { value: string; position?: MdastText["position"] },
      parent: Element | null,
      grandparent: Element | null,
      insideLink: boolean,
    ): ElementContent[] | null => {
      if (context.plainText) return null;
      const value = text.value;
      if (!value.trim()) return null;
      const blockCode = parent?.tagName === "code" && grandparent?.tagName === "pre";
      const displayValue = blockCode && value.endsWith("\n") ? value.slice(0, -1) : value;
      if (!displayValue.trim()) return null;
      const language = (() => {
        if (!blockCode) return null;
        const raw: unknown = parent?.properties?.className;
        const classes: string[] = Array.isArray(raw)
          ? (raw as unknown[]).map(String)
          : typeof raw === "string"
            ? raw.split(/\s+/)
            : [];
        return classes.find((name) => name.startsWith("language-"))?.slice(9) ?? null;
      })();
      const highlight = blockCode ? highlightCode(displayValue, language) : [];
      const colors = highlight.length
        ? (() => {
            const list: (string | undefined)[] = Array.from(
              { length: displayValue.length },
              () => undefined,
            );
            for (const span of highlight) {
              for (
                let at = Math.max(0, span.from);
                at < Math.min(displayValue.length, span.to);
                at++
              )
                list[at] = span.className;
            }
            return list;
          })()
        : null;
      const rawStart = text.position?.start.offset;
      const rawEnd = text.position?.end.offset;
      if (rawStart !== undefined && rawEnd !== undefined) {
        let adjustedEnd = rawEnd;
        if (blockCode && value.endsWith("\n") && source[rawEnd - 1] === "\n")
          adjustedEnd = rawEnd - 1;
        let colorCursor = 0;
        const tokens = mapTextTokens(source, rawStart, adjustedEnd, displayValue).map((token) => {
          const color = colors?.[colorCursor];
          colorCursor += token.text.length;
          const tokenStart = token.start + baseOffset;
          const tokenEnd = token.end + baseOffset;
          return {
            text: token.text,
            start: tokenStart,
            end: tokenEnd,
            ...(color === undefined ? {} : { highlight: color }),
          };
        });
        const markForLine =
          parent?.tagName === "th"
            ? (line: number) =>
                strongestSymbol([context.markOf?.(line), context.markOf?.(line + 1)])
            : (line: number) => context.markOf?.(line);
        return makeSpans(tokens, insideLink, markForLine);
      }
      if (parent?.tagName === "code") {
        const block = grandparent?.tagName === "pre" ? grandparent : parent;
        let blockStart = block.position?.start.offset;
        let blockEnd = block.position?.end.offset;
        if (blockStart !== undefined && blockEnd !== undefined) {
          blockStart += baseOffset;
          blockEnd += baseOffset;
          let colorCursor = 0;
          return makeSpans(
            codeTokens(source, blockStart - baseOffset, blockEnd - baseOffset, displayValue).map(
              (token) => {
                const color = colors?.[colorCursor];
                colorCursor += token.text.length;
                return {
                  text: token.text,
                  start: token.start + baseOffset,
                  end: token.end + baseOffset,
                  ...(color === undefined ? {} : { highlight: color }),
                };
              },
            ),
            true,
          );
        }
      }
      return null;
    };

    const autolinkAnchor = (element: Element): boolean => {
      const href = typeof element.properties?.href === "string" ? element.properties.href : "";
      const start = element.position?.start.offset;
      const end = element.position?.end.offset;
      const raw =
        start !== undefined && end !== undefined ? source.slice(start, end).trimStart() : "";
      if (!href) return true;
      if (/^(?:https?:\/\/|www\.)/i.test(raw)) return true;
      if (/^<https?:\/\//i.test(raw)) return true;
      if (element.children.length === 1 && element.children[0].type === "text") {
        const text = element.children[0].value.trim();
        if (
          text === href ||
          `http://${text}` === href ||
          `https://${text}` === href ||
          /^(?:https?:\/\/|www\.)/i.test(text)
        )
          return true;
      }
      return false;
    };

    const mergeText = (parent: { children: HastRoot["children"] }) => {
      const next: HastRoot["children"] = [];
      for (const child of parent.children) {
        if (child.type === "element") mergeText(child);
        const last = next.at(-1);
        if (
          last?.type === "text" &&
          child.type === "text" &&
          last.position?.end.offset !== undefined &&
          child.position?.start.offset === last.position.end.offset &&
          source.slice(last.position.start.offset, child.position.end.offset) ===
            `${last.value}${child.value}`
        ) {
          next[next.length - 1] = {
            type: "text",
            value: `${last.value}${child.value}`,
            position: { start: last.position.start, end: child.position.end },
          };
          continue;
        }
        next.push(child);
      }
      parent.children = next;
    };

    const assignMissingPositions = (
      parent: { children: HastRoot["children"] },
      start: number,
      end: number,
    ): number => {
      const point = (offset: number) => {
        const line = lineOfOffset(starts, Math.max(0, Math.min(offset, source.length)));
        return {
          line: line + 1,
          column: offset - starts[line] + 1,
          offset,
        };
      };
      let cursor = start;
      for (const child of parent.children) {
        if (child.type === "text") {
          if (child.position) {
            cursor = Math.max(cursor, child.position.end.offset ?? cursor);
            continue;
          }
          if (!child.value.trim()) continue;
          const at = source.indexOf(child.value, Math.max(0, cursor));
          if (at >= 0 && at + child.value.length <= source.length) {
            child.position = {
              start: point(at),
              end: point(at + child.value.length),
            };
            cursor = at + child.value.length;
          }
          continue;
        }
        if (child.type === "element") {
          if (child.position) {
            const childStart = child.position.start.offset ?? start;
            const childEnd = child.position.end.offset ?? end;
            assignMissingPositions(child, childStart, childEnd);
            cursor = Math.max(cursor, childEnd);
          } else {
            cursor = assignMissingPositions(child, cursor, end);
          }
        }
      }
      return cursor;
    };

    const unwrapAutolinks = (parent: { children: HastRoot["children"] }) => {
      const next: HastRoot["children"] = [];
      for (const child of parent.children) {
        if (child.type === "element") {
          if (child.tagName === "a" && autolinkAnchor(child)) {
            unwrapAutolinks(child);
            next.push(...child.children);
            continue;
          }
          unwrapAutolinks(child);
        }
        next.push(child);
      }
      parent.children = next;
    };

    const activeBlockTags = new Set([
      "p",
      "li",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "pre",
      "blockquote",
      "td",
      "th",
      "tr",
      "table",
      "ul",
      "ol",
      "div",
    ]);
    const inlineTextTags = new Set([
      "p",
      "li",
      "td",
      "th",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "strong",
      "em",
      "del",
      "a",
      "span",
      "code",
    ]);
    const textWithOffset = (from: number, to: number): ElementContent | null => {
      if (from >= to) return null;
      const value = source.slice(from, to);
      if (!value) return null;
      const point = (offset: number) => {
        const line = lineOfOffset(starts, offset);
        return { line: line + 1, column: offset - starts[line]! + 1, offset };
      };
      return { type: "text", value, position: { start: point(from), end: point(to) } };
    };
    const annotateElement = (element: Element, parent: Element | null, insideLink: boolean) => {
      const rawStart = element.position?.start.offset;
      const rawEnd = element.position?.end.offset;
      let rawLink = false;
      if (
        context.linkMode === "raw" &&
        element.tagName === "a" &&
        rawStart !== undefined &&
        rawEnd !== undefined &&
        source[rawStart] === "["
      ) {
        rawLink = true;
        let labelStart = rawStart + 1;
        let labelEnd = rawStart + 1;
        const bounds = (node: ElementContent) => {
          const start = node.position?.start.offset;
          const end = node.position?.end.offset;
          if (start !== undefined) labelStart = Math.max(rawStart + 1, Math.min(labelStart, start));
          if (end !== undefined) labelEnd = Math.max(labelEnd, end);
          if (node.type === "element") for (const child of node.children) bounds(child);
        };
        for (const child of element.children) bounds(child);
        const prefix = textWithOffset(rawStart, labelStart);
        const suffix = textWithOffset(labelEnd, rawEnd);
        element.tagName = "span";
        element.properties = { className: ["md-link-raw"] };
        element.children = [
          ...(prefix ? [prefix] : []),
          ...element.children,
          ...(suffix ? [suffix] : []),
        ];
      }
      if (rawStart !== undefined) {
        const start = rawStart + baseOffset;
        const end = (rawEnd ?? rawStart + 1) + baseOffset;
        element.properties = {
          dataSourceStart: start,
          dataSourceEnd: end,
          ...element.properties,
        };
        const line = lineOf(start);
        if (
          context.cursorLine !== undefined &&
          context.cursorLine !== null &&
          activeBlockTags.has(element.tagName)
        ) {
          const lastLine = lineOf(Math.max(start, end - 1));
          if (line <= context.cursorLine && context.cursorLine <= lastLine) {
            element.properties = { ...element.properties, dataActiveLine: "true" };
          }
        }
        if (element.tagName === "img" || element.tagName === "br" || element.tagName === "input") {
          const quoted = context.quoteLine?.(line);
          const lineStart = lineStartOf(start);
          element.properties = {
            dataSourceLine: line,
            dataCol: start - lineStart,
            dataColEnd: end - lineStart,
            ...(quoted === undefined ? {} : { dataQuoteLine: quoted }),
            ...element.properties,
          };
        }
        if (element.tagName === "tr" || element.tagName === "pre") {
          const quoted = context.quoteLine?.(line);
          if (quoted !== undefined)
            element.properties = { dataQuoteLine: quoted, ...element.properties };
        }
        if (element.tagName === "pre") {
          const endLine = lineOf(Math.max(start, end - 1));
          for (let at = line; at <= endLine; at++) {
            const mark = context.markOf?.(at);
            if (!mark) continue;
            element.properties = {
              dataMark: mark,
              ...element.properties,
              className: [
                "md-marked",
                ...(Array.isArray(element.properties.className)
                  ? element.properties.className
                  : []),
              ],
            };
            break;
          }
        }
      }
      const childInsideLink =
        rawLink ||
        insideLink ||
        (element.tagName === "a" && typeof element.properties?.href === "string");
      const hasBlockChild = element.children.some(
        (child) =>
          child.type === "element" &&
          [
            "p",
            "ul",
            "ol",
            "table",
            "pre",
            "blockquote",
            "div",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
          ].includes(child.tagName),
      );
      const children: ElementContent[] = [];
      for (const child of element.children) {
        if (child.type === "text") {
          const spans = annotateText(child, element, parent, childInsideLink);
          if (spans) {
            children.push(...spans);
            continue;
          }
          if (
            !child.value.trim() &&
            child.value.includes("\n") &&
            (!inlineTextTags.has(element.tagName) || (element.tagName === "li" && hasBlockChild))
          )
            continue;
          children.push(child);
          continue;
        }
        if (child.type === "element") {
          annotateElement(child, element, childInsideLink);
          children.push(child);
        } else {
          children.push(child);
        }
      }
      const hoisted: ElementContent[] = [];
      for (const child of children) {
        if (
          child.type === "element" &&
          ["del", "strong", "em"].includes(child.tagName) &&
          child.children.length === 1 &&
          child.children[0]?.type === "element" &&
          child.children[0].tagName === "a"
        ) {
          const anchor = child.children[0];
          hoisted.push({
            type: "element",
            tagName: "a",
            properties: anchor.properties,
            children: [{ ...child, children: anchor.children }],
          });
          continue;
        }
        hoisted.push(child);
      }
      element.children = hoisted;
    };

    unwrapAutolinks(tree);
    assignMissingPositions(tree, 0, source.length);
    mergeText(tree);
    const rootChildren: HastRoot["children"] = [];
    for (const child of tree.children) {
      if (child.type === "element") {
        annotateElement(child, null, false);
        rootChildren.push(child);
        continue;
      }
      if (child.type === "text" && child.value.trim() === "") continue;
      rootChildren.push(child);
    }
    tree.children = rootChildren;
  };
}

const AUTOLINK_LITERAL = new Set(["emailAutolink", "protocolAutolink", "wwwAutolink"]);

export function remarkDisableAutolinkLiteral(this: {
  data(): { micromarkExtensions?: unknown[] };
}) {
  const data = this.data();
  for (const extension of data.micromarkExtensions ?? []) {
    const text = (extension as { text?: Record<string | number, unknown> }).text;
    if (!text) continue;
    for (const key of Object.keys(text)) {
      const value = text[key];
      const items = Array.isArray(value) ? value : [value];
      const kept = items.filter(
        (item) => !AUTOLINK_LITERAL.has((item as { name?: string } | null)?.name ?? ""),
      );
      if (kept.length === items.length) continue;
      if (kept.length === 0) delete text[key];
      else text[key] = kept.length === 1 ? kept[0] : kept;
    }
  }
}

export function remarkPlugins() {
  return [remarkCjkEmphasis, remarkLiteralDetails, remarkDisableAutolinkLiteral];
}
