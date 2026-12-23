import type { InlineContext } from "@lezer/markdown";
import { parseFolds } from "./markdown-fold";
import { BLOCK_PARENTS, linkParts, type MarkdownNode } from "./markdown-ranges";
import { markdown } from "./markdown-syntax";
import { pairHtmlTags, parseHtmlTag, tagTokens, type HtmlTagToken } from "./markdown-html";

export type WebLink = {
  from: number;
  to: number;
  url: string;
  labelFrom?: number;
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

const HTML_LINK_SCHEME = /^(?:https?:\/\/|mailto:)/i;

function htmlLinks(
  source: string,
  tree: ReturnType<typeof markdown.parse>,
  offset: number,
  links: WebLink[],
) {
  if (!/<a\b/i.test(source)) return;
  const contexts = new Map<object, { tokens: HtmlTagToken[]; end: number }>();
  const add = (key: object, tokens: HtmlTagToken[], end: number) => {
    const context = contexts.get(key) ?? { tokens: [], end };
    context.tokens.push(...tokens);
    contexts.set(key, context);
  };
  tree.iterate({
    enter(ref) {
      if (ref.name === "HTMLBlock") {
        const raw = source.slice(ref.from, ref.to);
        const tokens: HtmlTagToken[] = [];
        for (const range of tagTokens(raw)) {
          const tag = parseHtmlTag(raw.slice(range.from, range.to));
          if (tag)
            tokens.push({
              from: offset + ref.from + range.from,
              to: offset + ref.from + range.to,
              tag,
            });
        }
        add(ref.node, tokens, offset + ref.to);
        return false;
      }
      if (ref.name === "HTMLTag") {
        const raw = source.slice(ref.from, ref.to);
        const tag = parseHtmlTag(raw);
        if (tag) {
          let parent = ref.node.parent;
          while (parent && !BLOCK_PARENTS.has(parent.name)) parent = parent.parent;
          if (parent)
            add(
              parent,
              [{ from: offset + ref.from, to: offset + ref.to, tag }],
              offset + parent.to,
            );
        }
        return false;
      }
      return undefined;
    },
  });
  const htmlSet = new Set<WebLink>();
  for (const { tokens, end } of contexts.values()) {
    for (const pair of pairHtmlTags(tokens, end).pairs) {
      if (pair.tag.name !== "a" || !pair.close) continue;
      const href = pair.attrs.href ?? "";
      if (!HTML_LINK_SCHEME.test(href) || pair.innerFrom >= pair.innerTo) continue;
      if (/^https?:\/\//i.test(href) && !isWebUrl(href)) continue;
      for (let index = links.length - 1; index >= 0; index--) {
        const existing = links[index];
        if (pair.innerFrom <= existing.from && existing.to <= pair.innerTo) links.splice(index, 1);
      }
      const link = { from: pair.innerFrom, to: pair.innerTo, url: href };
      htmlSet.add(link);
      links.push(link);
    }
  }
  links.sort((a, b) => a.from - b.from || Number(htmlSet.has(b)) - Number(htmlSet.has(a)));
}

export function markdownLinks(
  source: string,
  {
    tree,
    plain = false,
    offset = 0,
    html = false,
  }: {
    tree?: ReturnType<typeof markdown.parse>;
    plain?: boolean;
    offset?: number;
    html?: boolean;
  } = {},
): WebLink[] {
  if (!/https?:\/\//i.test(source) && !(html && /<a\b/i.test(source))) return [];
  const text = withoutFoldTags(source);
  const parsed = tree && text === source ? tree : webMarkdown.parse(text);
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
  if (html && !plain) htmlLinks(text, parsed, offset, links);
  return links;
}
