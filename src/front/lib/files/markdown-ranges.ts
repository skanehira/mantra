import {
  decodeEntities,
  pairHtmlTags,
  parseHtmlTag,
  parsePx,
  tagTokens,
  type HtmlImageSpec,
  type HtmlTagToken,
  type ParsedHtmlTag,
} from "./markdown-html";
import { findEmoji, type SkipRange } from "./emoji";
import { markdown } from "./markdown-syntax";

type MarkdownTree = ReturnType<typeof markdown.parse>;
export type MarkdownNode = MarkdownTree["topNode"];
type DocLine = { number: number; from: number; to: number; text: string };
export type MarkdownDoc = {
  lineAt(this: void, pos: number): DocLine;
  line(this: void, number: number): DocLine;
  sliceString(this: void, from: number, to: number): string;
};
export type LinkSpan = { from: number; to: number };
export type InlineFormat =
  | "strong"
  | "emphasis"
  | "inline-code"
  | "strike"
  | "link"
  | "underline"
  | "sub"
  | "sup"
  | "kbd"
  | "html-code"
  | "quote"
  | "ruby"
  | "rt"
  | "rp";
export type LineFormat = "heading" | "code" | "rule" | "blank";
export type Align = "left" | "center" | "right";
export type MarkdownRange =
  | {
      kind: "hide";
      from: number;
      to: number;
      image?: MarkdownNode;
      text?: string;
      lineBreak?: boolean;
      htmlImage?: HtmlImageSpec;
    }
  | { kind: "cell-break"; from: number; to: number }
  | { kind: "mark"; from: number; to: number; format: InlineFormat }
  | {
      kind: "line";
      at: number;
      number: number;
      format: LineFormat;
      level?: number;
      quoted?: boolean;
      border?: boolean;
    }
  | { kind: "align"; from: number; to: number; align: Align }
  | { kind: "table"; node: MarkdownNode };

const formats: Record<string, InlineFormat> = {
  StrongEmphasis: "strong",
  Emphasis: "emphasis",
  InlineCode: "inline-code",
  Strikethrough: "strike",
};
const linkParents = new Set(["Link", "Image", "Autolink", "LinkReference"]);
const BLOCK_PARENT_NAMES = [
  "Paragraph",
  "Task",
  "TableCell",
  "ATXHeading1",
  "ATXHeading2",
  "ATXHeading3",
  "ATXHeading4",
  "ATXHeading5",
  "ATXHeading6",
  "SetextHeading1",
  "SetextHeading2",
];
export const BLOCK_PARENTS = new Set(BLOCK_PARENT_NAMES);
export const BLOCK_NAMES = new Set([
  ...BLOCK_PARENT_NAMES,
  "FencedCode",
  "CodeBlock",
  "Blockquote",
  "BulletList",
  "OrderedList",
  "Table",
  "HorizontalRule",
  "HTMLBlock",
]);
const FORMAT_TAGS: Record<string, InlineFormat | null> = {
  b: "strong",
  strong: "strong",
  i: "emphasis",
  em: "emphasis",
  s: "strike",
  strike: "strike",
  del: "strike",
  ins: "underline",
  sub: "sub",
  sup: "sup",
  kbd: "kbd",
  code: "html-code",
  tt: "html-code",
  samp: "html-code",
  var: "html-code",
  q: "quote",
  ruby: "ruby",
  rt: "rt",
  rp: "rp",
  a: "link",
  span: null,
};
const HEADING_TAGS: Record<string, number> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
};

export function linkParts(node: MarkdownNode) {
  const [opening, closing] = node.getChildren("LinkMark");
  const destination = node
    .getChildren("URL")
    .find((url) => node.name === "Autolink" || (closing && url.from >= closing.to));
  return { opening, closing, destination };
}

export function inQuote(node: MarkdownNode): boolean {
  for (let parent = node.parent; parent !== null; parent = parent.parent)
    if (parent.name === "Blockquote") return true;
  return false;
}

export function inCell(node: MarkdownNode): boolean {
  for (let parent = node.parent; parent; parent = parent.parent)
    if (parent.name === "TableCell") return true;
  return false;
}

export function isCellBreak(node: MarkdownNode, tag: string): boolean {
  return /^<br[ \t]*\/?>$/i.test(tag) && inCell(node);
}

export function plainDoc(text: string): MarkdownDoc {
  const starts = [0];
  for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", index + 1))
    starts.push(index + 1);
  const line = (number: number): DocLine => {
    const from = starts[number - 1];
    const next = starts[number];
    const to = next === undefined ? text.length : next - 1;
    return { number, from, to, text: text.slice(from, to) };
  };
  return {
    line,
    lineAt: (pos) => {
      let number = starts.length;
      while (number > 1 && starts[number - 1] > pos) number -= 1;
      return line(number);
    },
    sliceString: (from, to) => text.slice(from, to),
  };
}

type HtmlBlockInfo = { node: MarkdownNode; from: number; to: number };
type HtmlContext = { node: MarkdownNode; tokens: HtmlTagToken[] };

function isFormatTag(tag: ParsedHtmlTag): boolean {
  return Object.hasOwn(FORMAT_TAGS, tag.name);
}

export function markdownSpans(
  doc: MarkdownDoc,
  reveal: ReadonlySet<number>,
  from: number,
  to: number,
  tree: MarkdownTree = markdown.parse(doc.sliceString(from, to)),
  window?: { from: number; to: number },
  link?: LinkSpan | null,
  pc = false,
): MarkdownRange[] {
  const ranges: MarkdownRange[] = [];
  const skip: SkipRange[] = [];
  const hide = (start: number, end: number, image?: MarkdownNode) => {
    for (let number = doc.lineAt(start).number; number <= doc.lineAt(end).number; number++) {
      const line = doc.line(number);
      const rangeFrom = Math.max(line.from, start);
      const rangeTo = Math.min(line.to, end);
      const raw = link && link.from <= rangeFrom && rangeTo <= link.to;
      if (!reveal.has(number) && rangeFrom < rangeTo && !raw) {
        ranges.push(
          image
            ? { kind: "hide", from: rangeFrom, to: rangeTo, image }
            : { kind: "hide", from: rangeFrom, to: rangeTo },
        );
        image = undefined;
      }
    }
  };
  const hideText = (start: number, end: number, text: string) => {
    const number = doc.lineAt(start).number;
    if (reveal.has(number) || start >= end) return;
    if (link && link.from <= start && end <= link.to) return;
    ranges.push({ kind: "hide", from: start, to: end, text });
  };
  const hideReplacement = (
    start: number,
    end: number,
    replacement: { lineBreak?: boolean; htmlImage?: HtmlImageSpec },
  ) => {
    if (start >= end) return;
    if (link && link.from <= start && end <= link.to) return;
    const firstLine = doc.lineAt(start).number;
    for (let number = firstLine; number <= doc.lineAt(end).number; number++) {
      const line = doc.line(number);
      const rangeFrom = Math.max(line.from, start);
      const rangeTo = Math.min(line.to, end);
      if (rangeFrom >= rangeTo || reveal.has(number)) continue;
      ranges.push(
        number === firstLine
          ? { kind: "hide", from: rangeFrom, to: rangeTo, ...replacement }
          : { kind: "hide", from: rangeFrom, to: rangeTo },
      );
    }
  };
  const hideHeadingSpaces = (line: DocLine) => {
    const spaces = /^ {1,3}/.exec(line.text)?.[0].length ?? 0;
    if (spaces > 0) hide(line.from, line.from + spaces);
  };
  const mark = (start: number, end: number, format: InlineFormat) => {
    if (start < end) ranges.push({ kind: "mark", from: start, to: end, format });
  };
  const htmlBlocks: HtmlBlockInfo[] = [];
  const htmlContexts = new Map<MarkdownNode, HtmlContext>();

  const offset = from;
  const collectTokens = (parent: MarkdownNode): HtmlTagToken[] => {
    const tokens: HtmlTagToken[] = [];
    tree.iterate({
      from: parent.from,
      to: parent.to,
      enter(ref) {
        if (ref.name !== "HTMLTag") return undefined;
        const start = ref.from + offset;
        const end = ref.to + offset;
        const tag = parseHtmlTag(doc.sliceString(start, end));
        if (tag) tokens.push({ from: start, to: end, tag });
        return false;
      },
    });
    return tokens;
  };
  tree.iterate({
    from: window ? window.from - offset : 0,
    to: window ? window.to - offset : tree.length,
    enter(ref) {
      const name = ref.name;
      const start = ref.from + offset;
      const end = ref.to + offset;
      if (name === "HTMLBlock") {
        if (pc) htmlBlocks.push({ node: ref.node, from: start, to: end });
        return false;
      }
      if (name === "HTMLTag") {
        if (!pc) {
          if (
            isCellBreak(ref.node, doc.sliceString(start, end)) &&
            !reveal.has(doc.lineAt(start).number)
          )
            ranges.push({ kind: "cell-break", from: start, to: end });
        } else {
          skip.push({ from: start, to: end });
          const tag = parseHtmlTag(doc.sliceString(start, end));
          if (tag !== null) {
            let parent = ref.node.parent;
            while (parent && !BLOCK_PARENTS.has(parent.name)) parent = parent.parent;
            if (parent && !htmlContexts.has(parent))
              htmlContexts.set(parent, { node: parent, tokens: collectTokens(parent) });
          }
        }
        return false;
      }
      if (name === "Entity") {
        if (pc) {
          const raw = doc.sliceString(start, end);
          const decoded = decodeEntities(raw);
          if (decoded !== raw) hideText(start, end, decoded);
        }
        return false;
      }
      if (pc && (name === "InlineCode" || name === "FencedCode" || name === "CodeBlock")) {
        skip.push({ from: start, to: end });
      }
      if (name === "Escape") {
        if (pc) skip.push({ from: start, to: end });
        hide(start, start + 1);
        return undefined;
      }
      if (name === "Table") ranges.push({ kind: "table", node: ref.node });
      const heading = /^(ATX|Setext)Heading([1-6])$/.exec(name);
      if (heading) {
        const level = Number(heading[2]);
        if (pc && heading[1] === "Setext") {
          const underline = ref.node.getChild("HeaderMark");
          const first = doc.lineAt(start).number;
          const underlineLine = underline
            ? doc.lineAt(underline.from + offset).number
            : doc.lineAt(Math.max(start, end - 1)).number + 1;
          const last = Math.max(first, underlineLine - 1);
          for (let number = first; number <= last; number++) {
            const line = doc.line(number);
            ranges.push({
              kind: "line",
              at: line.from,
              number,
              format: "heading",
              level,
              border: number === last && level <= 2,
            });
            hideHeadingSpaces(line);
          }
          if (!reveal.has(underlineLine)) {
            const line = doc.line(underlineLine);
            ranges.push({
              kind: "line",
              at: line.from,
              number: underlineLine,
              format: "blank",
            });
          }
        } else {
          const line = doc.lineAt(start);
          ranges.push({
            kind: "line",
            at: line.from,
            number: line.number,
            format: "heading",
            level,
            border: level <= 2,
          });
          if (pc) hideHeadingSpaces(line);
        }
      } else if (name === "HeaderMark") {
        const line = doc.lineAt(start);
        const space = /^[ \t]*/.exec(doc.sliceString(end, line.to))?.[0].length ?? 0;
        if (pc && ref.node.parent?.name.startsWith("ATXHeading")) {
          const marks = ref.node.parent.getChildren("HeaderMark");
          const closing = marks.length > 1 && marks[1].from === ref.from;
          if (closing) {
            const before = /[ \t]*$/.exec(doc.sliceString(line.from, start))?.[0].length ?? 0;
            hide(start - before, line.to);
            return undefined;
          }
        }
        hide(start, end + space);
      } else if (name === "Autolink") {
        for (const marker of ref.node.getChildren("LinkMark"))
          hide(marker.from + offset, marker.to + offset);
        const url = ref.node.getChild("URL");
        if (url) mark(url.from + offset, url.to + offset, "link");
        return false;
      } else if (name === "URL") {
        if (!linkParents.has(ref.node.parent?.name ?? "")) mark(start, end, "link");
      } else if (name === "Link" || name === "Image") {
        const [opening, closing] = ref.node
          .getChildren("LinkMark")
          .map((marker) => ({ from: marker.from + offset, to: marker.to + offset }));
        if (opening && closing) {
          if (name === "Image") {
            hide(start, end, ref.node);
            return false;
          }
          hide(start, opening.to);
          hide(closing.from, end);
          mark(opening.to, closing.from, "link");
        }
      } else if (name === "HorizontalRule") {
        const line = doc.lineAt(start);
        if (!reveal.has(line.number))
          ranges.push({
            kind: "line",
            at: line.from,
            number: line.number,
            format: "rule",
            quoted: inQuote(ref.node),
          });
        hide(start, end);
      } else if (["EmphasisMark", "StrikethroughMark", "CodeMark", "CodeInfo"].includes(name)) {
        hide(start, end);
      } else if (name === "CodeText") {
        for (let number = doc.lineAt(start).number; number <= doc.lineAt(end).number; number++) {
          const line = doc.line(number);
          ranges.push({ kind: "line", at: line.from, number, format: "code" });
        }
      } else if (Object.hasOwn(formats, name)) {
        mark(start, end, formats[name]);
      }
      return undefined;
    },
  });

  if (!pc) return ranges;

  const applyHtml = (context: HtmlContext, blockEnd: number) => {
    const visible: HtmlTagToken[] = [];
    let detailsDepth = 0;
    for (const token of context.tokens) {
      if (token.tag.name === "details") {
        if (token.tag.closing) detailsDepth = Math.max(0, detailsDepth - 1);
        else if (!token.tag.selfClosing) detailsDepth += 1;
        continue;
      }
      if (detailsDepth > 0) continue;
      visible.push(token);
    }
    const { pairs, unpaired } = pairHtmlTags(visible, blockEnd);
    void unpaired;
    for (const pair of pairs) {
      const name = pair.tag.name;
      const openLine = doc.lineAt(pair.open.from);
      if (name === "br") {
        hideReplacement(pair.open.from, pair.open.to, { lineBreak: true });
      } else if (name === "img") {
        const width = pair.attrs.width === undefined ? null : parsePx(pair.attrs.width);
        const height = pair.attrs.height === undefined ? null : parsePx(pair.attrs.height);
        hideReplacement(pair.open.from, pair.open.to, {
          htmlImage: {
            src: pair.attrs.src ?? "",
            alt: pair.attrs.alt ?? "",
            width,
            height,
          },
        });
      } else if (name === "hr") {
        if (!reveal.has(openLine.number)) {
          ranges.push({
            kind: "line",
            at: openLine.from,
            number: openLine.number,
            format: "rule",
            quoted: inQuote(context.node),
          });
          hide(pair.open.from, pair.open.to);
        }
      } else if (Object.hasOwn(HEADING_TAGS, name)) {
        const level = HEADING_TAGS[name];
        const lines: DocLine[] = [];
        for (
          let number = doc.lineAt(pair.innerFrom).number;
          number <= doc.lineAt(Math.max(pair.innerFrom, pair.innerTo)).number;
          number++
        ) {
          const line = doc.line(number);
          if (line.from < pair.innerTo && pair.innerFrom < line.to) lines.push(line);
        }
        if (lines.length === 0) lines.push(openLine);
        lines.forEach((line, index) => {
          ranges.push({
            kind: "line",
            at: line.from,
            number: line.number,
            format: "heading",
            level,
            border: index === lines.length - 1 && level <= 2,
          });
        });
        hide(pair.open.from, pair.open.to);
        if (pair.close) hide(pair.close.from, pair.close.to);
      } else if (name === "p" || name === "div") {
        hide(pair.open.from, pair.open.to);
        if (pair.close) hide(pair.close.from, pair.close.to);
        const align = pair.attrs.align;
        if (align === "left" || align === "center" || align === "right") {
          const first = doc.lineAt(pair.innerFrom);
          const last = doc.lineAt(Math.max(pair.innerFrom, pair.innerTo));
          for (let number = first.number; number <= last.number; number++) {
            const line = doc.line(number);
            ranges.push({ kind: "align", from: line.from, to: line.to, align });
          }
        }
      } else if (isFormatTag(pair.tag)) {
        hide(pair.open.from, pair.open.to);
        if (pair.close) hide(pair.close.from, pair.close.to);
        const format = FORMAT_TAGS[name];
        if (format) mark(pair.innerFrom, pair.innerTo, format);
      }
    }
  };

  for (const context of htmlContexts.values()) applyHtml(context, context.node.to + offset);
  for (const block of htmlBlocks) {
    const raw = doc.sliceString(block.from, block.to);
    const tokens: HtmlTagToken[] = [];
    const tagRanges = tagTokens(raw);
    for (const range of tagRanges) {
      const tag = parseHtmlTag(raw.slice(range.from, range.to));
      if (!tag) continue;
      const absolute = { from: block.from + range.from, to: block.from + range.to };
      skip.push(absolute);
      tokens.push({ ...absolute, tag });
    }
    applyHtml({ node: block.node, tokens }, block.to);
    let cursor = 0;
    for (const range of tagRanges) {
      const text = raw.slice(cursor, range.from);
      const base = block.from + cursor;
      for (const found of text.matchAll(/&(?:#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g)) {
        const rawRef = found[0];
        const decoded = decodeEntities(rawRef);
        if (decoded !== rawRef)
          hideText(base + found.index, base + found.index + rawRef.length, decoded);
      }
      cursor = range.to;
    }
    const tail = raw.slice(cursor);
    const base = block.from + cursor;
    for (const found of tail.matchAll(/&(?:#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g)) {
      const rawRef = found[0];
      const decoded = decodeEntities(rawRef);
      if (decoded !== rawRef)
        hideText(base + found.index, base + found.index + rawRef.length, decoded);
    }
  }

  const chunkText = doc.sliceString(from, to);
  const absoluteSkip = [
    ...skip,
    ...ranges.flatMap((range): SkipRange[] =>
      range.kind === "hide" ? [{ from: range.from, to: range.to }] : [],
    ),
  ];
  const relativeSkip = absoluteSkip.map((range) => ({
    from: range.from - from,
    to: range.to - from,
  }));
  if (link)
    relativeSkip.push({
      from: Math.max(0, link.from - from),
      to: Math.min(to - from, link.to - from),
    });
  for (const match of findEmoji(chunkText, relativeSkip)) {
    hideText(from + match.from, from + match.to, match.emoji);
  }
  return ranges;
}
