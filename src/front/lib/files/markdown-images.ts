import {
  EditorSelection,
  Facet,
  StateField,
  type EditorState,
  type Text,
  type Transaction,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { imageResized } from "../../buffer/image-item";
import type { Band } from "../../buffer/band";
import { allowedAttrs, parseHtmlTag, parsePx, tagTokens } from "./markdown-html";
import { inCell, linkParts } from "./markdown-ranges";
import { markdown } from "./markdown-syntax";

const INLINE_IMAGE = "cm-md-image";
const CELL_IMAGE = "cm-md-cell-image";

export type ImageBase = { conversation: string; file?: string } | { project: string; file: string };
export type MarkdownImage = {
  alt: string;
  url: string | null;
  from: number;
  to: number;
  cell: boolean;
  width?: number | null;
  height?: number | null;
};

const WEB = /^https?:\/\//i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function decodeOnce(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function folder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

export function imageUrl(location: string, base: ImageBase | null): string | null {
  if (WEB.test(location)) return location;
  if (!location || SCHEME.test(location)) return null;
  const path = decodeOnce(location);
  if (path.startsWith("/") || path.startsWith("~/"))
    return `/api/local-images?path=${encodeURIComponent(path)}`;
  if (!base) return null;
  const relative = normalize(base.file ? `${folder(base.file)}/${path}` : path);
  if (base.file?.startsWith("/"))
    return `/api/local-images?path=${encodeURIComponent(`/${relative}`)}`;
  const scope =
    "project" in base
      ? `projects/${encodeURIComponent(base.project)}`
      : `conversations/${encodeURIComponent(base.conversation)}`;
  return `/api/${scope}/files/image?path=${encodeURIComponent(relative)}`;
}

type MarkdownTree = ReturnType<typeof markdown.parse>;
type SyntaxNode = MarkdownTree["topNode"];

export function imageLabel(alt: string): string {
  return `[画像: ${alt.replace(/\s+/g, " ")}]`;
}

export function hasImageSyntax(source: string): boolean {
  return source.includes("![") || /<img\b/i.test(source);
}

export function imageOf(
  node: SyntaxNode,
  slice: (from: number, to: number) => string,
  base: ImageBase | null,
): { alt: string; url: string | null } {
  const { opening, closing, destination } = linkParts(node);
  return {
    alt: opening && closing ? slice(opening.to, closing.from) : "",
    url: destination
      ? imageUrl(slice(destination.from, destination.to).replace(/^<(.*)>$/, "$1"), base)
      : null,
  };
}

function htmlImageOf(raw: string, base: ImageBase | null): MarkdownImage | null {
  const tag = parseHtmlTag(raw);
  if (!tag || tag.closing || tag.name !== "img") return null;
  const attrs = allowedAttrs(tag);
  const image: MarkdownImage = {
    alt: attrs.alt ?? "",
    url: imageUrl(attrs.src ?? "", base),
    from: 0,
    to: 0,
    cell: false,
  };
  if (attrs.width !== undefined) image.width = parsePx(attrs.width);
  if (attrs.height !== undefined) image.height = parsePx(attrs.height);
  return image;
}

export function findImages(
  source: string,
  base: ImageBase | null,
  tree?: MarkdownTree,
  html = false,
): MarkdownImage[] {
  if (!source.includes("![") && !(html && /<img\b/i.test(source))) return [];
  const images: MarkdownImage[] = [];
  const slice = (from: number, to: number) => source.slice(from, to);
  (tree ?? markdown.parse(source)).iterate({
    enter(ref) {
      if (ref.name === "Image") {
        images.push({
          ...imageOf(ref.node, slice, base),
          from: ref.from,
          to: ref.to,
          cell: inCell(ref.node),
        });
        return false;
      }
      if (ref.name === "HTMLTag") {
        if (!html) return false;
        const image = htmlImageOf(source.slice(ref.from, ref.to), base);
        if (image) images.push({ ...image, from: ref.from, to: ref.to, cell: inCell(ref.node) });
        return false;
      }
      if (ref.name === "HTMLBlock") {
        if (!html) return false;
        const raw = source.slice(ref.from, ref.to);
        for (const range of tagTokens(raw)) {
          const image = htmlImageOf(raw.slice(range.from, range.to), base);
          if (image)
            images.push({
              ...image,
              from: ref.from + range.from,
              to: ref.from + range.to,
              cell: false,
            });
        }
        return false;
      }
      return undefined;
    },
  });
  return images;
}

export const markdownImageBase = Facet.define<ImageBase, ImageBase | null>({
  combine: (values) => values[0] ?? null,
});

type Size = { width: number; height: number };
const sizes = new Map<string, Size>();
const failedInView = new WeakMap<EditorView, Set<string>>();

export function recordSize(url: string, image: HTMLImageElement): void {
  sizes.set(url, { width: image.naturalWidth, height: image.naturalHeight });
}

function failedImages(view: EditorView): Set<string> {
  let failed = failedInView.get(view);
  if (!failed) {
    failed = new Set();
    failedInView.set(view, failed);
  }
  return failed;
}

function resizedIn(view: EditorView): void {
  for (const resized of view.state.facet(imageResized)) resized(view);
}

export function loadedSize(url: string): Size | undefined {
  return sizes.get(url);
}

export type FontSizes = { line: number; root: number };

export function cellImageWidth(url: string, fonts: FontSizes): number | null {
  const size = sizes.get(url);
  if (!size) return null;
  return size.width / fonts.line;
}

function imageElement(
  document: Document,
  url: string,
  alt: string,
  width: number | null,
  height: number | null,
): HTMLImageElement {
  const image = document.createElement("img");
  image.alt = alt;
  if (WEB.test(url)) image.setAttribute("referrerpolicy", "no-referrer");
  if (width !== null) image.style.maxWidth = `min(100%, ${width}px)`;
  if (height !== null) image.style.maxHeight = `${height}px`;
  image.src = url;
  return image;
}

function placeCursorAt(view: EditorView, box: HTMLElement): void {
  const position = view.posAtDOM(box);
  view.focus();
  view.dispatch({ selection: EditorSelection.single(position), userEvent: "select.pointer" });
}

abstract class ImageWidget extends WidgetType {
  protected readonly url: string | null;
  protected readonly alt: string;
  protected readonly width: number | null;
  protected readonly height: number | null;
  protected readonly cell: boolean;
  protected readonly loaded: (view: EditorView) => void;

  constructor(
    url: string | null,
    alt: string,
    cell: boolean,
    width: number | null,
    height: number | null,
    loaded: (view: EditorView) => void,
  ) {
    super();
    this.url = url;
    this.alt = alt;
    this.cell = cell;
    this.width = width;
    this.height = height;
    this.loaded = loaded;
  }
  eq(other: ImageWidget): boolean {
    return (
      other.cell === this.cell &&
      other.url === this.url &&
      other.alt === this.alt &&
      other.width === this.width &&
      other.height === this.height
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const box = document.createElement("span");
    box.className = this.cell ? CELL_IMAGE : INLINE_IMAGE;
    box.addEventListener("click", (event) => {
      if (event.detail > 1) return;
      placeCursorAt(view, box);
    });
    const alt = () => {
      const label = document.createElement("span");
      label.textContent = this.alt;
      return label;
    };
    const url = this.url;
    if (url === null) {
      if (this.alt !== "") box.append(alt());
      return box;
    }
    const failed = failedImages(view);
    if (failed.has(url)) {
      if (this.alt !== "") box.append(alt());
      return box;
    }
    const image = imageElement(document, url, this.alt, this.width, this.height);
    if (sizes.has(url)) {
      box.append(image);
      return box;
    }
    const label = this.alt === "" ? null : alt();
    if (label) box.append(label);
    image.style.display = "none";
    image.addEventListener(
      "load",
      () => {
        recordSize(url, image);
        label?.remove();
        image.style.removeProperty("display");
        this.loaded(view);
        resizedIn(view);
        view.requestMeasure();
      },
      { once: true },
    );
    image.addEventListener(
      "error",
      () => {
        failed.add(url);
        image.remove();
        resizedIn(view);
        view.requestMeasure();
      },
      { once: true },
    );
    box.append(image);
    return box;
  }
}

export class CellImage extends ImageWidget {
  constructor(
    url: string | null,
    alt: string,
    loaded: (view: EditorView) => void,
    width: number | null = null,
    height: number | null = null,
  ) {
    super(url, alt, true, width, height, loaded);
  }
}

export class InlineImage extends ImageWidget {
  constructor(
    url: string | null,
    alt: string,
    options: {
      width?: number | null;
      height?: number | null;
      loaded?: (view: EditorView) => void;
    } = {},
  ) {
    super(
      url,
      alt,
      false,
      options.width ?? null,
      options.height ?? null,
      options.loaded ?? (() => {}),
    );
  }
}

type ShownImage = MarkdownImage & { url: string; line: number };
export type ImageChunk = { from: number; to: number; images: ShownImage[] };
type ImageState = { chunks: ImageChunk[]; decorations: DecorationSet };

function chunkAt(chunks: readonly ImageChunk[], pos: number): ImageChunk | undefined {
  return chunks.find((chunk) => chunk.from <= pos && pos <= chunk.to);
}

type ImageRange = { from: number; to: number; tree?: MarkdownTree };

function imageChunk(doc: Text, { from, to, tree }: ImageRange, base: ImageBase | null): ImageChunk {
  const images = findImages(doc.sliceString(from, to), base, tree, true).flatMap(
    (image): ShownImage[] =>
      image.url === null
        ? []
        : [
            {
              ...image,
              url: image.url,
              from: image.from + from,
              to: image.to + from,
              line: doc.lineAt(image.from + from).number,
            },
          ],
  );
  return { from, to, images };
}

export type ImageSpan = {
  from: number;
  to: number;
  band?: Band | null;
  bandEnd?: number;
  ranges?: ImageRange[];
};

function imageState(state: EditorState, spans: readonly ImageSpan[]): ImageState {
  const base = state.facet(markdownImageBase);
  const chunks: ImageChunk[] = [];
  for (const { from, to, ranges: parts = [{ from, to }] } of spans) {
    const chunk = {
      from,
      to,
      images: parts.flatMap((part) => imageChunk(state.doc, part, base).images),
    };
    if (chunk.images.length === 0) continue;
    chunks.push(chunk);
  }
  return { chunks, decorations: Decoration.set([], true) };
}

const imageChunksOf = Facet.define<(state: EditorState) => ImageChunk[]>();

export type ImageSpans = (state: EditorState) => ImageSpan[];

export function markdownImageField(spans: ImageSpans, changed: (tr: Transaction) => boolean) {
  const field = StateField.define<ImageState>({
    create: (state) => imageState(state, spans(state)),
    update: (value, tr) =>
      changed(tr) || tr.startState.facet(markdownImageBase) !== tr.state.facet(markdownImageBase)
        ? imageState(tr.state, spans(tr.state))
        : value,
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });
  return [field, imageChunksOf.of((state) => state.field(field).chunks)];
}

export type ModalImages = { urls: string[]; index: number };

function modalList(view: EditorView, chunk: ImageChunk): ShownImage[] {
  const failed = failedImages(view);
  return chunk.images.filter(({ url }) => !failed.has(url));
}

function chunksAt(state: EditorState, pos: number): ImageChunk | undefined {
  for (const chunks of state.facet(imageChunksOf)) {
    const chunk = chunkAt(chunks(state), pos);
    if (chunk) return chunk;
  }
  return undefined;
}

export function imagesAtCursor(view: EditorView): ModalImages | null {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const chunk = chunksAt(state, line.from);
  if (!chunk) return null;
  const list = modalList(view, chunk);
  const index = list.findIndex((image) => image.line === line.number);
  return index < 0 ? null : { urls: list.map(({ url }) => url), index };
}

export function isMarkdownImage(target: Element): boolean {
  return target.closest(`.${INLINE_IMAGE}, .${CELL_IMAGE}`) !== null;
}

function clickedImage(view: EditorView, target: Element): ShownImage | undefined {
  const element = target.closest<HTMLElement>(`.${INLINE_IMAGE}, .${CELL_IMAGE}`);
  if (!element) return undefined;
  const from = view.posAtDOM(element);
  return chunksAt(view.state, from)?.images.find((image) => image.from === from);
}

export function imagesAtElement(view: EditorView, target: Element): ModalImages | null {
  const image = clickedImage(view, target);
  const chunk = image && chunksAt(view.state, image.from);
  if (!chunk) return null;
  const list = modalList(view, chunk);
  const index = image ? list.indexOf(image) : -1;
  return index < 0 ? null : { urls: list.map(({ url }) => url), index };
}

export const markdownImageTheme = {
  [`.${INLINE_IMAGE}, .${CELL_IMAGE}`]: {
    display: "inline",
    verticalAlign: "baseline",
  },
  [`.${INLINE_IMAGE} > img, .${CELL_IMAGE} > img`]: {
    display: "inline",
    maxWidth: "100%",
    height: "auto",
    verticalAlign: "baseline",
  },
};
