import { markdown } from "./markdown-syntax";

export type WebLink = { from: number; to: number; url: string };

export function linkAt(links: readonly WebLink[], position: number) {
  return links.find(({ from, to }) => from <= position && position < to);
}

const excluded = new Set([
  "Image", "LinkReference", "InlineCode", "FencedCode", "CodeBlock", "HTMLBlock", "HTMLTag",
  "EmphasisMark", "StrikethroughMark", "TableDelimiter",
]);

function isWebUrl(url: string) {
  return /^https?:\/\/[^/\\\s]/i.test(url) && !/\s/.test(url) && URL.canParse(url);
}

const brackets = new Map([["(",")"], ["[","]"], ["{","}"], ["（","）"], ["【","】"]]);
const closing = new Set(brackets.values());

function directLinks(text: string, offset: number, links: WebLink[]) {
  const scheme = /https?:\/\//gi;
  for (let match; (match = scheme.exec(text));) {
    const pending: string[] = [];
    let end = scheme.lastIndex;
    while (end < text.length) {
      const char = text[end];
      if (/[\s"'`<>「」『』“”‘’。、]/.test(char)) break;
      const close = brackets.get(char);
      if (close) pending.push(close);
      if (closing.has(char) && pending.pop() !== char) break;
      end++;
    }
    scheme.lastIndex = end;
    while (text[end-1] === "." || text[end-1] === ",") end--;
    const url = text.slice(match.index, end);
    if (isWebUrl(url)) links.push({ from: offset + match.index, to: offset + end, url });
  }
}

export function markdownLinks(
  text: string,
  { tree = markdown.parse(text), plain = false, offset = 0 }: {
    tree?: ReturnType<typeof markdown.parse>;
    plain?: boolean;
    offset?: number;
  } = {},
): WebLink[] {
  const links: WebLink[] = [];
  let start = 0;
  tree.iterate({
    enter(ref) {
      const named = ref.name === "Link";
      if (!named && ref.name !== "Autolink" && !excluded.has(ref.name)) return;
      directLinks(text.slice(start, ref.from), offset + start, links);
      start = ref.to;
      if ((!named && ref.name !== "Autolink") || (named && plain)) return false;
      const [open, close] = ref.node.getChildren("LinkMark");
      const destination = ref.node.getChildren("URL").find(node => !named || node.from >= close.to);
      if (!destination) return false;
      const angle = text[destination.from] === "<" ? 1 : 0;
      const from = destination.from + angle;
      const to = destination.to - angle;
      const url = text.slice(from, to);
      if (!isWebUrl(url)) return false;
      if (named && open.to < close.from)
        links.push({ from: offset + open.to, to: offset + close.from, url });
      links.push({ from: offset + from, to: offset + to, url });
      return false;
    }
  });
  directLinks(text.slice(start), offset + start, links);
  return links;
}
