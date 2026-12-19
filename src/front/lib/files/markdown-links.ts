import type { InlineContext } from "@lezer/markdown";
import { parseFolds } from "./markdown-fold";
import { linkParts, type MarkdownNode } from "./markdown-ranges";
import { markdown } from "./markdown-syntax";

export type WebLinkKind = "markdown" | "reference" | "html" | "autolink" | "direct";
export type WebLink = {
  from: number;
  to: number;
  url: string;
  labelFrom?: number;
  kind?: WebLinkKind;
  underline?: boolean;
};

export function linkAt(links: readonly WebLink[], position: number) {
  return links.find(({ from, to }) => from <= position && position < to);
}

const excluded = new Set([
  "Image",
  "LinkReference",
  "InlineCode",
  "FencedCode",
  "CodeBlock",
  "HTMLBlock",
  "HTMLTag",
  "EmphasisMark",
  "StrikethroughMark",
  "TableDelimiter",
]);

function isWebUrl(url: string) {
  return /^https?:\/\/[^/\\\s]/i.test(url) && !/\s/.test(url) && URL.canParse(url);
}

const nonAdjacentPairs = new Map([
  ["[", "]"],
  ["{", "}"],
  ["［", "］"],
  ["｛", "｝"],
  ["⦍", "⦐"],
  ["⦏", "⦎"],
  ["﴿", "﴾"],
]);
const angleBracket = /[<>＜＞﹤﹥〈〉《》︿﹀︽︾〈〉❬❭❮❯❰❱⟨⟩⟪⟫⦑⦒⧼⧽]/u;

const withoutAutolinks = markdown.configure({ remove: ["Autolink"] });
const syntaxByContext = new WeakMap<
  InlineContext,
  { emphasisPairs: Map<number, number>; linkEnds: Map<number, number> }
>();

function inlineSyntax(cx: InlineContext) {
  const cached = syntaxByContext.get(cx);
  if (cached) return cached;
  const emphasisPairs = new Map<number, number>();
  const linkEnds = new Map<number, number>();
  withoutAutolinks.parse(cx.text).iterate({
    enter(ref) {
      if (ref.name === "Link") {
        const [, closing] = ref.node.getChildren("LinkMark");
        if (closing && closing.to < ref.to) linkEnds.set(closing.to, ref.to);
      }
      if (ref.name !== "EmphasisMark" && ref.name !== "StrikethroughMark") return;
      const parent = ref.node.parent;
      if (parent && parent.to === ref.to) emphasisPairs.set(ref.from, parent.from);
    },
  });
  const syntax = { emphasisPairs, linkEnds };
  syntaxByContext.set(cx, syntax);
  return syntax;
}

function pairEnd(text: string, start: number, close: string) {
  let depth = 1;
  for (let pos = start + 1; pos < text.length; pos++) {
    if (text[pos] === "\\") pos++;
    else if (text[pos] === text[start]) depth++;
    else if (text[pos] === close && --depth === 0) return pos + 1;
  }
  return -1;
}

function referenceKey(label: string) {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function continuesUrl(text: string, from: number, end: number) {
  return /[=&#?/%]/.test(text[end]) && !/[\s<>]/.test(text.slice(from, end));
}

function startsMarkdownLink(
  cx: InlineContext,
  from: number,
  inQuery: boolean,
  references: ReadonlySet<string>,
) {
  const { text } = cx;
  const afterName = pairEnd(text, from, "]");
  if (afterName < 0) return false;
  const next = text[afterName];
  if (next === "(") {
    const end = inlineSyntax(cx).linkEnds.get(afterName) ?? pairEnd(text, afterName, ")");
    return end >= 0 && !continuesUrl(text, from, end);
  }
  const name = text.slice(from + 1, afterName - 1);
  let end = next === "[" ? pairEnd(text, afterName, "]") : afterName;
  if (end < 0) return false;
  const label = next === "[" ? text.slice(afterName + 1, end - 1) : "";
  const defined = references.has(referenceKey(label || name));
  if (!defined && (next !== "[" || (inQuery && !/\s/.test(name)))) return false;
  while (text[end] === "[") {
    const afterKey = pairEnd(text, end, "]");
    if (afterKey < 0) break;
    end = afterKey;
  }
  return !continuesUrl(text, from, end);
}

function inLinkName(cx: InlineContext, start: number) {
  if (!cx.hasOpenLink) return false;
  const opening = cx.text.lastIndexOf("[", start - 1);
  return opening >= 0 && pairEnd(cx.text, opening, "]") > start;
}

function directEnd(
  text: string,
  start: number,
  inline?: { cx: InlineContext; references: ReadonlySet<string> },
) {
  const pending: string[] = [];
  let inQuery = false;
  let end = start;
  while (end < text.length) {
    const char = text[end];
    if (/[\s`。、\p{Quotation_Mark}]/u.test(char) || angleBracket.test(char)) break;
    if (inline) {
      if (/[*_~]/.test(char) && (inlineSyntax(inline.cx).emphasisPairs.get(end) ?? start) < start)
        break;
      if (char === "!" && text[end + 1] === "[") break;
      if (char === "?" || char === "#") inQuery = true;
      if (
        char === "[" &&
        end > start &&
        pending.length === 0 &&
        startsMarkdownLink(inline.cx, end, inQuery, inline.references) &&
        !inLinkName(inline.cx, start)
      )
        break;
    }
    if (/\p{Ps}/u.test(char))
      pending.push(nonAdjacentPairs.get(char) ?? String.fromCharCode(char.charCodeAt(0) + 1));
    if (/\p{Pe}/u.test(char) && pending.pop() !== char) break;
    end++;
  }
  while (text[end - 1] === "." || text[end - 1] === ",") end--;
  return end;
}

function webParser(references: ReadonlySet<string>) {
  return markdown.configure({
    parseInline: [
      {
        name: "WebURL",
        before: "Autolink",
        parse(cx, next, start) {
          if (next !== 104 && next !== 72 && next !== 119) return -1;
          const prefix = /^(?:https?:\/\/|www\.(?=[\w-]+\.[\w-]+))/i.exec(cx.slice(start, cx.end));
          if (!prefix) return -1;
          const end = directEnd(cx.text, start - cx.offset + prefix[0].length, { cx, references });
          return cx.addElement(cx.elt("URL", start, end + cx.offset));
        },
      },
    ],
  });
}

const defaultWebParser = webParser(new Set());

export const webMarkdown = {
  parse(text: string) {
    if (!text.includes("]:")) return defaultWebParser.parse(text);
    const references = new Set<string>();
    withoutAutolinks.parse(text).iterate({
      enter(ref) {
        if (ref.name !== "LinkReference") return;
        const label = ref.node.getChild("LinkLabel");
        if (label) references.add(referenceKey(text.slice(label.from + 1, label.to - 1)));
      },
    });
    return (references.size ? webParser(references) : defaultWebParser).parse(text);
  },
};

function directLinks(text: string, offset: number, links: WebLink[]) {
  const prefixes = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/|www\.(?=[\w-]+\.[\w-]+)/gi;
  for (let match; (match = prefixes.exec(text));) {
    const end = directEnd(text, prefixes.lastIndex);
    prefixes.lastIndex = end;
    const url = text.slice(match.index, end);
    if (isWebUrl(url)) links.push({ from: offset + match.index, to: offset + end, url });
  }
}

function labelLinks(
  node: MarkdownNode,
  { from, to, url }: WebLink,
  offset: number,
  links: WebLink[],
) {
  const labelFrom = offset + from;
  const append = (end: number) => {
    if (from < end) links.push({ from: offset + from, to: offset + end, url, labelFrom });
  };
  function visit(parent: MarkdownNode) {
    for (let child = parent.firstChild; child && child.from < to; child = child.nextSibling) {
      if (excluded.has(child.name)) {
        append(child.from);
        from = child.to;
      } else if (child.firstChild) visit(child);
    }
  }
  visit(node);
  append(to);
}

function withoutFoldTags(text: string) {
  if (!/<details/i.test(text)) return text;
  const lines = text.split("\n");
  for (const { start, heading, end } of parseFolds(lines)) {
    for (const row of [start, heading, end]) lines[row] = " ".repeat(lines[row].length);
  }
  return lines.join("\n");
}

function referenceDefinitions(tree: ReturnType<typeof markdown.parse>, text: string) {
  const definitions = new Map<string, string>();
  tree.iterate({
    enter(ref) {
      if (ref.name !== "LinkReference") return;
      const label = ref.node.getChild("LinkLabel");
      const url = ref.node.getChild("URL");
      if (!label || !url) return;
      const key = referenceKey(text.slice(label.from + 1, label.to - 1));
      if (!key || definitions.has(key)) return;
      const raw = text.slice(url.from, url.to);
      const destination = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
      definitions.set(key, destination);
    },
  });
  return definitions;
}

function decodeHtmlAttribute(value: string) {
  return value.replace(
    /&(?:#(?:x([0-9a-fA-F]+)|([0-9]+))|([A-Za-z][A-Za-z0-9]+));/g,
    (entity, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
      if (hex !== undefined || dec !== undefined) {
        const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec!, 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : entity;
      }
      switch (name) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default:
          return entity;
      }
    },
  );
}

function htmlAnchorLinks(
  text: string,
  offset: number,
  excludedRanges: readonly { from: number; to: number }[],
  reserved: { from: number; to: number }[],
) {
  const links: WebLink[] = [];
  const excludedAt = (from: number, to: number) =>
    excludedRanges.some((range) => range.from < to && from < range.to);
  const pattern = /<!--[\s\S]*?-->|<a(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a\s*>/gi;
  for (let match; (match = pattern.exec(text));) {
    if (match[0].startsWith("<!--")) continue;
    const openingMatch = /^<a(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(match[0]);
    if (!openingMatch) continue;
    const openingStart = match.index;
    const labelStart = match.index + openingMatch[0].length;
    const labelEnd = labelStart + (match[2] ?? "").length;
    if (labelStart >= labelEnd) continue;
    if (excludedAt(openingStart, labelStart)) continue;
    reserved.push({ from: labelStart, to: labelEnd });
    const attrs = match[1] ?? "";
    const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
    if (!href) continue;
    const url = decodeHtmlAttribute((href[1] ?? href[2] ?? href[3] ?? "").trim());
    if (!isWebUrl(url)) continue;
    links.push({
      from: offset + labelStart,
      to: offset + labelEnd,
      url,
      kind: "html",
      underline: true,
    });
  }
  return links;
}

function markdownPcLinks(
  text: string,
  parsed: ReturnType<typeof markdown.parse>,
  offset: number,
  plain: boolean,
): WebLink[] {
  if (plain) {
    const links: WebLink[] = [];
    let start = 0;
    parsed.iterate({
      enter(ref) {
        const named = ref.name === "Link";
        if (!named && ref.name !== "Autolink" && !excluded.has(ref.name)) return;
        directLinks(text.slice(start, ref.from), offset + start, links);
        start = ref.to;
        if (named) return false;
        if (ref.name === "Autolink") {
          const { destination } = linkParts(ref.node);
          if (destination) {
            const angle = text[destination.from] === "<" ? 1 : 0;
            const from = destination.from + angle;
            const to = destination.to - angle;
            const url = text.slice(from, to);
            if (isWebUrl(url))
              links.push({
                from: offset + from,
                to: offset + to,
                url,
                kind: "autolink",
                underline: true,
              });
          }
        }
        return false;
      },
    });
    directLinks(text.slice(start), offset + start, links);
    return links.map((link) => ({
      ...link,
      kind: link.kind ?? ("direct" as const),
      underline: true,
    }));
  }
  const definitions = referenceDefinitions(parsed, text);
  const reserved: { from: number; to: number }[] = [];
  const excludedRanges: { from: number; to: number }[] = [];
  parsed.iterate({
    enter(ref) {
      if (
        ref.name === "FencedCode" ||
        ref.name === "CodeBlock" ||
        ref.name === "InlineCode" ||
        ref.name === "Image" ||
        ref.name === "Link" ||
        ref.name === "LinkReference"
      ) {
        excludedRanges.push({ from: ref.from, to: ref.to });
        return false;
      }
      return undefined;
    },
  });
  const html = htmlAnchorLinks(text, offset, excludedRanges, reserved);

  const links: WebLink[] = [...html];
  const direct: WebLink[] = [];
  let start = 0;
  parsed.iterate({
    enter(ref) {
      if (ref.name === "FencedCode" || ref.name === "CodeBlock") {
        directLinks(text.slice(start, ref.from), offset + start, direct);
        start = ref.to;
        return false;
      }
      if (ref.name === "InlineCode" || ref.name === "Image") {
        directLinks(text.slice(start, ref.from), offset + start, direct);
        start = ref.to;
        return false;
      }
      if (ref.name === "LinkReference") {
        directLinks(text.slice(start, ref.from), offset + start, direct);
        start = ref.to;
        return false;
      }
      if (
        ref.name === "HTMLTag" ||
        ref.name === "HTMLBlock" ||
        ref.name === "EmphasisMark" ||
        ref.name === "StrikethroughMark" ||
        ref.name === "TableDelimiter"
      ) {
        directLinks(text.slice(start, ref.from), offset + start, direct);
        start = ref.to;
        return false;
      }
      const named = ref.name === "Link";
      if (!named && ref.name !== "Autolink") return undefined;
      directLinks(text.slice(start, ref.from), offset + start, direct);
      start = ref.to;
      if (named) {
        const { opening, closing, destination } = linkParts(ref.node);
        let url: string | undefined;
        if (destination) {
          const angle = text[destination.from] === "<" ? 1 : 0;
          url = text.slice(destination.from + angle, destination.to - angle);
        } else if (opening && closing) {
          const label = ref.node.getChild("LinkLabel");
          const rawLabel = text.slice(opening.to, closing.from);
          const labelText = label ? text.slice(label.from + 1, label.to - 1) : "";
          const key = referenceKey(labelText || rawLabel);
          url = definitions.get(key);
        }
        if (url && isWebUrl(url)) {
          links.push({
            from: offset + ref.from,
            to: offset + ref.to,
            url,
            kind: destination ? "markdown" : "reference",
            underline: false,
          });
        }
        return false;
      }
      const { destination } = linkParts(ref.node);
      if (destination) {
        const angle = text[destination.from] === "<" ? 1 : 0;
        const from = destination.from + angle;
        const to = destination.to - angle;
        const url = text.slice(from, to);
        if (isWebUrl(url))
          links.push({
            from: offset + from,
            to: offset + to,
            url,
            kind: "autolink",
            underline: true,
          });
      }
      return false;
    },
  });
  directLinks(text.slice(start), offset + start, direct);
  for (const link of direct) {
    const from = link.from - offset;
    const to = link.to - offset;
    if (reserved.some((range) => range.from < to && from < range.to)) continue;
    links.push({ ...link, kind: "direct", underline: true });
  }
  links.sort((left, right) => left.from - right.from || left.to - right.to);
  return links;
}

export function markdownLinks(
  source: string,
  {
    tree,
    plain = false,
    offset = 0,
    mode = "label",
  }: {
    tree?: ReturnType<typeof markdown.parse>;
    plain?: boolean;
    offset?: number;
    mode?: "label" | "pc";
  } = {},
): WebLink[] {
  if (!/https?:\/\//i.test(source) && mode !== "pc") return [];
  const text = withoutFoldTags(source);
  const parsed = tree && text === source ? tree : webMarkdown.parse(text);
  if (mode === "pc") return markdownPcLinks(text, parsed, offset, plain);
  const links: WebLink[] = [];
  let start = 0;
  parsed.iterate({
    enter(ref) {
      const named = ref.name === "Link";
      if (!named && ref.name !== "Autolink" && !excluded.has(ref.name)) return;
      directLinks(text.slice(start, ref.from), offset + start, links);
      start = ref.to;
      if ((!named && ref.name !== "Autolink") || (named && plain)) return false;
      const { opening, closing, destination } = linkParts(ref.node);
      if (!destination) return false;
      const angle = text[destination.from] === "<" ? 1 : 0;
      const from = destination.from + angle;
      const to = destination.to - angle;
      const url = text.slice(from, to);
      if (!isWebUrl(url)) return false;
      if (named) labelLinks(ref.node, { from: opening.to, to: closing.from, url }, offset, links);
      links.push({ from: offset + from, to: offset + to, url });
      return false;
    },
  });
  directLinks(text.slice(start), offset + start, links);
  return links;
}
