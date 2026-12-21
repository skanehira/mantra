import { markdown } from "./markdown-syntax";

type MarkdownTree = ReturnType<typeof markdown.parse>;
export type MarkdownNode = MarkdownTree["topNode"];
type DocLine = { number: number; from: number; to: number };
export type MarkdownDoc = {
  lineAt(this: void, pos: number): DocLine;
  line(this: void, number: number): DocLine;
  sliceString(this: void, from: number, to: number): string;
};
export type LinkSpan = { from: number; to: number };
export type InlineFormat = "strong" | "emphasis" | "inline-code" | "strike" | "link";
export type LineFormat = "heading" | "code" | "rule";
export type MarkdownRange =
  | { kind: "hide"; from: number; to: number; image?: MarkdownNode }
  | { kind: "cell-break"; from: number; to: number }
  | { kind: "mark"; from: number; to: number; format: InlineFormat }
  | {
      kind: "line";
      at: number;
      number: number;
      format: LineFormat;
      level?: number;
      quoted?: boolean;
    }
  | { kind: "table"; node: MarkdownNode };

const formats: Record<string, InlineFormat> = {
  StrongEmphasis: "strong",
  Emphasis: "emphasis",
  InlineCode: "inline-code",
  Strikethrough: "strike",
};
const linkParents = new Set(["Link", "Image", "Autolink", "LinkReference"]);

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
    return { number, from, to: next === undefined ? text.length : next - 1 };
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

export function markdownSpans(
  doc: MarkdownDoc,
  reveal: ReadonlySet<number>,
  from: number,
  to: number,
  tree: MarkdownTree = markdown.parse(doc.sliceString(from, to)),
  window?: { from: number; to: number },
  link?: LinkSpan | null,
): MarkdownRange[] {
  const ranges: MarkdownRange[] = [];
  const hide = (from: number, to: number, image?: MarkdownNode) => {
    for (let number = doc.lineAt(from).number; number <= doc.lineAt(to).number; number++) {
      const line = doc.line(number);
      const start = Math.max(line.from, from);
      const end = Math.min(line.to, to);
      const raw = link && link.from <= start && end <= link.to;
      if (!reveal.has(number) && start < end && !raw) {
        ranges.push(
          image
            ? { kind: "hide", from: start, to: end, image }
            : { kind: "hide", from: start, to: end },
        );
        image = undefined;
      }
    }
  };
  const mark = (from: number, to: number, format: InlineFormat) => {
    if (from < to) ranges.push({ kind: "mark", from, to, format });
  };

  const offset = from;
  tree.iterate({
    from: window ? window.from - offset : 0,
    to: window ? window.to - offset : tree.length,
    enter(ref) {
      const name = ref.name;
      const from = ref.from + offset;
      const to = ref.to + offset;
      if (name === "HTMLBlock") return false;
      if (name === "HTMLTag") {
        if (
          isCellBreak(ref.node, doc.sliceString(from, to)) &&
          !reveal.has(doc.lineAt(from).number)
        )
          ranges.push({ kind: "cell-break", from, to });
        return false;
      }
      if (name === "Table") ranges.push({ kind: "table", node: ref.node });
      const heading = /^(ATX|Setext)Heading([1-6])$/.exec(name);
      if (heading) {
        const line = doc.lineAt(from);
        ranges.push({
          kind: "line",
          at: line.from,
          number: line.number,
          format: "heading",
          level: Number(heading[2]),
        });
      } else if (name === "HeaderMark") {
        const line = doc.lineAt(from);
        const space = /^[ \t]*/.exec(doc.sliceString(to, line.to))?.[0].length ?? 0;
        hide(from, to + space);
      } else if (name === "Autolink") {
        for (const marker of ref.node.getChildren("LinkMark"))
          hide(marker.from + offset, marker.to + offset);
        const url = ref.node.getChild("URL");
        if (url) mark(url.from + offset, url.to + offset, "link");
        return false;
      } else if (name === "URL") {
        if (!linkParents.has(ref.node.parent?.name ?? "")) mark(from, to, "link");
      } else if (name === "Link" || name === "Image") {
        const [opening, closing] = ref.node
          .getChildren("LinkMark")
          .map((marker) => ({ from: marker.from + offset, to: marker.to + offset }));
        if (opening && closing) {
          if (name === "Image") {
            hide(from, to, ref.node);
            return false;
          }
          hide(from, opening.to);
          hide(closing.from, to);
          mark(opening.to, closing.from, "link");
        }
      } else if (name === "HorizontalRule") {
        const line = doc.lineAt(from);
        if (!reveal.has(line.number))
          ranges.push({
            kind: "line",
            at: line.from,
            number: line.number,
            format: "rule",
            quoted: inQuote(ref.node),
          });
        hide(from, to);
      } else if (name === "Escape") {
        hide(from, from + 1);
      } else if (["EmphasisMark", "StrikethroughMark", "CodeMark", "CodeInfo"].includes(name)) {
        hide(from, to);
      } else if (name === "CodeText") {
        for (let number = doc.lineAt(from).number; number <= doc.lineAt(to).number; number++) {
          const line = doc.line(number);
          ranges.push({ kind: "line", at: line.from, number, format: "code" });
        }
      } else if (Object.hasOwn(formats, name)) {
        mark(from, to, formats[name]);
      }
      return undefined;
    },
  });
  return ranges;
}
