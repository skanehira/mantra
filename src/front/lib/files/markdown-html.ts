export type HtmlAttr = Record<string, string>;
export type HtmlImageSpec = {
  src: string;
  alt: string;
  width: number | null;
  height: number | null;
};
export type ParsedHtmlTag = {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: HtmlAttr;
};
export type HtmlTagToken = { from: number; to: number; tag: ParsedHtmlTag };
export type HtmlPair = {
  tag: ParsedHtmlTag;
  open: HtmlTagToken;
  close?: HtmlTagToken;
  attrs: HtmlAttr;
  innerFrom: number;
  innerTo: number;
};
export type HtmlPairResult = { pairs: HtmlPair[]; unpaired: HtmlTagToken[] };

export const ALLOWED_TAGS = new Set([
  "br",
  "b",
  "strong",
  "i",
  "em",
  "s",
  "strike",
  "del",
  "ins",
  "sub",
  "sup",
  "kbd",
  "code",
  "tt",
  "samp",
  "var",
  "q",
  "ruby",
  "rt",
  "rp",
  "a",
  "img",
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "details",
  "summary",
  "span",
]);

const FOLD_TAGS = new Set(["details", "summary"]);
const VOID_TAGS = new Set(["br", "img", "hr"]);
const TAG_ATTRS: Record<string, readonly string[]> = {
  a: ["href"],
  img: ["src", "alt", "width", "height"],
  p: ["align"],
  div: ["align"],
  details: ["open"],
  summary: ["open"],
};

const decoders = new WeakMap<Document, HTMLTextAreaElement>();

function decodeReference(doc: Document, reference: string): string {
  let area = decoders.get(doc);
  if (!area) {
    area = doc.createElement("textarea");
    decoders.set(doc, area);
  }
  area.innerHTML = reference;
  const decoded = area.value;
  if (decoded === reference) return reference;
  if (!reference.startsWith("&#") && decoded.length > 1 && decoded.endsWith(";")) return reference;
  return decoded;
}

export function decodeEntities(text: string): string {
  const doc = globalThis.document;
  if (!doc || !text.includes("&")) return text;
  return text.replace(/&(?:#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (reference) =>
    decodeReference(doc, reference),
  );
}

export function parsePx(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(value.trim());
  return match ? Number(match[1]) : null;
}

export function parseHtmlTag(raw: string): ParsedHtmlTag | null {
  if (!raw.startsWith("<") || !raw.endsWith(">") || raw.startsWith("<!--")) return null;
  const closing = /^<\s*\/\s*([a-zA-Z][a-zA-Z0-9-]*)\s*>$/.exec(raw);
  if (closing) {
    return { name: closing[1].toLowerCase(), closing: true, selfClosing: false, attrs: {} };
  }
  let at = 1;
  while (at < raw.length && /\s/.test(raw[at])) at += 1;
  const name = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(raw.slice(at))?.[0];
  if (!name) return null;
  at += name.length;
  const attrs: HtmlAttr = {};
  let selfClosing = false;
  while (at < raw.length - 1) {
    while (at < raw.length - 1 && /\s/.test(raw[at])) at += 1;
    if (raw[at] === "/") {
      selfClosing = true;
      at += 1;
      continue;
    }
    const attr = /^[^\s=/>]+/.exec(raw.slice(at, raw.length - 1))?.[0];
    if (!attr) {
      at += 1;
      continue;
    }
    at += attr.length;
    while (at < raw.length - 1 && /\s/.test(raw[at])) at += 1;
    let value = "";
    if (raw[at] === "=") {
      at += 1;
      while (at < raw.length - 1 && /\s/.test(raw[at])) at += 1;
      const quote = raw[at] === '"' || raw[at] === "'" ? raw[at] : null;
      if (quote) {
        at += 1;
        const end = raw.indexOf(quote, at);
        value = raw.slice(at, end < 0 ? raw.length - 1 : end);
        at = end < 0 ? raw.length - 1 : end + 1;
      } else {
        const end = raw.slice(at, raw.length - 1).search(/\s/);
        value = end < 0 ? raw.slice(at, raw.length - 1) : raw.slice(at, at + end);
        at += value.length;
      }
    }
    attrs[attr.toLowerCase()] = value;
  }
  return { name: name.toLowerCase(), closing: false, selfClosing, attrs };
}

export function tagTokens(source: string): { from: number; to: number }[] {
  const tokens: { from: number; to: number }[] = [];
  for (let at = 0; at < source.length; at += 1) {
    if (source[at] !== "<") continue;
    if (source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at + 4);
      if (end < 0) break;
      at = end + 2;
      continue;
    }
    const next = source[at + 1];
    if (!/[a-zA-Z/]/.test(next ?? "")) continue;
    let quote: string | null = null;
    let end = -1;
    for (let index = at + 1; index < source.length; index += 1) {
      const char = source[index];
      if (quote !== null) {
        if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === ">") {
        end = index;
        break;
      }
      if (char === "<") break;
    }
    if (end < 0) continue;
    const raw = source.slice(at, end + 1);
    if (parseHtmlTag(raw) !== null) {
      tokens.push({ from: at, to: end + 1 });
      at = end;
    }
  }
  return tokens;
}

export function allowedAttrs(tag: ParsedHtmlTag): HtmlAttr {
  if (tag.closing || FOLD_TAGS.has(tag.name)) return {};
  const allowed = TAG_ATTRS[tag.name] ?? [];
  const result: HtmlAttr = {};
  for (const [name, raw] of Object.entries(tag.attrs)) {
    if (!allowed.includes(name)) continue;
    if ((tag.name === "p" || tag.name === "div") && name === "align") {
      if (raw === "left" || raw === "center" || raw === "right") result[name] = raw;
      continue;
    }
    if (tag.name === "img" && (name === "width" || name === "height")) {
      if (parsePx(raw) !== null) result[name] = raw;
      continue;
    }
    if (name === "open") {
      result[name] = "";
      continue;
    }
    result[name] = decodeEntities(raw);
  }
  return result;
}

export function pairHtmlTags(tokens: readonly HtmlTagToken[], blockEnd: number): HtmlPairResult {
  const pairs: HtmlPair[] = [];
  const unpaired: HtmlTagToken[] = [];
  const stack: HtmlTagToken[] = [];
  const emit = (open: HtmlTagToken, close?: HtmlTagToken) => {
    pairs.push({
      tag: open.tag,
      open,
      ...(close ? { close } : {}),
      attrs: allowedAttrs(open.tag),
      innerFrom: open.to,
      innerTo: close ? close.from : blockEnd,
    });
  };
  for (const token of tokens) {
    const { tag } = token;
    if (tag.closing) {
      const top = stack.at(-1);
      if (top && top.tag.name === tag.name) {
        stack.pop();
        emit(top, token);
      } else unpaired.push(token);
      continue;
    }
    if (!ALLOWED_RENDERED.has(tag.name)) {
      unpaired.push(token);
      continue;
    }
    if (tag.name === "br" && Object.keys(tag.attrs).length > 0) {
      unpaired.push(token);
      continue;
    }
    if (VOID_TAGS.has(tag.name)) {
      emit(token);
      continue;
    }
    if (tag.selfClosing) {
      unpaired.push(token);
      continue;
    }
    stack.push(token);
  }
  for (const open of stack) {
    const attrs = allowedAttrs(open.tag);
    if ((open.tag.name === "p" || open.tag.name === "div") && attrs.align !== undefined) emit(open);
    else unpaired.push(open);
  }
  return { pairs, unpaired };
}

const ALLOWED_RENDERED = new Set([...ALLOWED_TAGS].filter((name) => !FOLD_TAGS.has(name)));
