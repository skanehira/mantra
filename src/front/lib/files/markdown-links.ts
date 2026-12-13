import type { InlineContext } from "@lezer/markdown";
import { linkParts, type MarkdownNode } from "./markdown-ranges";
import { markdown } from "./markdown-syntax";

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
const emphasisByContext = new WeakMap<InlineContext, Map<number, number>>();

function emphasisPairs(cx: InlineContext) {
  const cached = emphasisByContext.get(cx);
  if (cached) return cached;
  const pairs = new Map<number, number>();
  withoutAutolinks.parse(cx.text).iterate({
    enter(ref) {
      if (ref.name !== "EmphasisMark" && ref.name !== "StrikethroughMark") return;
      const parent = ref.node.parent;
      if (parent && parent.to === ref.to) pairs.set(ref.from, parent.from);
    },
  });
  emphasisByContext.set(cx, pairs);
  return pairs;
}

function startsMarkdownLink(text: string, inQuery: boolean) {
  let depth = 1;
  for (let pos = 1; pos < text.length && text[pos] !== "\n"; pos++) {
    if (text[pos] === "[") depth++;
    if (text[pos] !== "]") continue;
    depth--;
    if (depth > 0) continue;
    const suffix = text.slice(pos + 1);
    if (!suffix.startsWith("(") && !suffix.startsWith("[")) return false;
    return (
      !inQuery ||
      /^\[https?:\/\//i.test(text) ||
      /^\(\s*<?(?:[a-z][a-z\d+.-]*:|\.{1,2}\/)/i.test(suffix)
    );
  }
  return false;
}

function directEnd(text: string, start: number, inline?: InlineContext) {
  const pending: string[] = [];
  let inQuery = false;
  let end = start;
  while (end < text.length) {
    const char = text[end];
    if (/[\s`。、\p{Quotation_Mark}]/u.test(char) || angleBracket.test(char)) break;
    if (inline) {
      if (/[*_~]/.test(char) && (emphasisPairs(inline).get(end) ?? start) < start) break;
      if (char === "!" && text[end + 1] === "[") break;
      if (char === "?" || char === "#") inQuery = true;
      if (
        char === "[" &&
        end > start &&
        pending.length === 0 &&
        startsMarkdownLink(text.slice(end), inQuery)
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

export const webMarkdown = markdown.configure({
  parseInline: [
    {
      name: "WebURL",
      before: "Autolink",
      parse(cx, next, start) {
        if (next !== 104 && next !== 72 && next !== 119) return -1;
        const prefix = /^(?:https?:\/\/|www\.(?=[\w-]+\.[\w-]+))/i.exec(cx.slice(start, cx.end));
        if (!prefix) return -1;
        const end = directEnd(cx.text, start - cx.offset + prefix[0].length, cx);
        return cx.addElement(cx.elt("URL", start, end + cx.offset));
      },
    },
  ],
});

function directLinks(text: string, offset: number, links: WebLink[]) {
  const scheme = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\//gi;
  for (let match; (match = scheme.exec(text));) {
    const end = directEnd(text, scheme.lastIndex);
    scheme.lastIndex = end;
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

export function markdownLinks(
  text: string,
  {
    tree,
    plain = false,
    offset = 0,
  }: {
    tree?: ReturnType<typeof markdown.parse>;
    plain?: boolean;
    offset?: number;
  } = {},
): WebLink[] {
  if (!/https?:\/\//i.test(text)) return [];
  const links: WebLink[] = [];
  let start = 0;
  (tree ?? webMarkdown.parse(text)).iterate({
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
