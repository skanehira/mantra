import {
  EditorSelection,
  Facet,
  StateField,
  Text,
  type EditorState,
  type Range,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { GFM, parser } from "@lezer/markdown";
import type { Mermaid } from "mermaid";
import { BAND_BEFORE_END, BAND_END, type Band } from "../../buffer/band";
import { beginResize } from "../../buffer/image-item";

export type MermaidRender = (code: string) => Promise<string>;
export type MermaidBlock = {
  code: string;
  from: number;
  end: number;
  band?: Band | null;
  closesBand?: boolean;
  quoteCard?: boolean;
  quoteCardEnd?: boolean;
};
export type ModalDiagrams = { urls: string[]; index: number };
export type DiagramSize = { width: number; height: number };

export function diagramMaxWidth(natural: DiagramSize, maxHeight: number): number {
  return Math.min(natural.width, (maxHeight * natural.width) / natural.height);
}

function viewBoxSize(svg: Element): DiagramSize | null {
  const [, , width, height] = (svg.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function fitDiagram(svg: SVGSVGElement, windowHeight: number): void {
  const natural = viewBoxSize(svg);
  if (!natural) return;
  svg.style.width = "100%";
  svg.style.maxWidth = `${windowHeight > 0 ? diagramMaxWidth(natural, windowHeight / 2) : natural.width}px`;
}

export function diagramImageUrl(svg: string): string {
  const element = new DOMParser().parseFromString(svg, "text/html").querySelector("svg")!;
  const natural = viewBoxSize(element);
  if (natural) {
    element.setAttribute("width", String(natural.width));
    element.setAttribute("height", String(natural.height));
  }
  const source = new XMLSerializer().serializeToString(element);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
}

const markdown = parser.configure(GFM);
const DIAGRAM = "cm-mermaid";
const CONTAINER = /^[ \t>]*/;

let loaded: Promise<Mermaid> | null = null;
let sequence = 0;

export const renderWithMermaid: MermaidRender = async (code) => {
  loaded ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      suppressErrorRendering: true,
      theme: "neutral",
    });
    return mermaid;
  });
  const mermaid = await loaded;
  sequence += 1;
  const { svg } = await mermaid.render(`mantra-mermaid-${sequence}`, code);
  return svg;
};

export const mermaidRenderer = Facet.define<MermaidRender, MermaidRender>({
  combine: (values) => values[0] ?? renderWithMermaid,
});

const rendered = new WeakMap<MermaidRender, Map<string, Promise<string>>>();
const drawn = new WeakMap<MermaidRender, Map<string, string>>();

export function renderOnce(render: MermaidRender, code: string): Promise<string> {
  let cache = rendered.get(render);
  if (cache === undefined) {
    cache = new Map();
    rendered.set(render, cache);
  }
  let svg = cache.get(code);
  if (svg === undefined) {
    svg = render(code);
    cache.set(code, svg);
    svg.then(
      (value) => {
        let done = drawn.get(render);
        if (done === undefined) {
          done = new Map();
          drawn.set(render, done);
        }
        done.set(code, value);
      },
      () => {},
    );
  }
  return svg;
}

function diagramsOf(
  blocks: readonly MermaidBlock[],
  render: MermaidRender,
  chosen: (block: MermaidBlock) => boolean,
): ModalDiagrams | null {
  const list = blocks.flatMap((block) => {
    const svg = drawn.get(render)?.get(block.code);
    return svg === undefined ? [] : [{ block, svg }];
  });
  const index = list.findIndex(({ block }) => chosen(block));
  return index < 0 ? null : { urls: list.map(({ svg }) => diagramImageUrl(svg)), index };
}

export function findMermaid(doc: Text, first: number, last: number): MermaidBlock[] {
  const from = doc.line(first).from;
  const source = doc.sliceString(from, doc.line(last).to);
  if (!/mermaid/i.test(source)) return [];
  const blocks: MermaidBlock[] = [];
  markdown.parse(source).iterate({
    enter(ref) {
      if (ref.name !== "FencedCode") return undefined;
      const marks = ref.node.getChildren("CodeMark");
      const info = ref.node.getChild("CodeInfo");
      const language = info ? source.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
      if (marks.length === 2 && language.toLowerCase() === "mermaid") {
        const opening = doc.lineAt(from + marks[0].from);
        const closing = doc.lineAt(from + marks[1].from);
        const indent = from + marks[0].from - opening.from;
        const code: string[] = [];
        for (let number = opening.number + 1; number < closing.number; number += 1) {
          const text = doc.line(number).text;
          code.push(text.slice(CONTAINER.exec(text.slice(0, indent))?.[0].length ?? 0));
        }
        blocks.push({ code: code.join("\n"), from: from + ref.from, end: from + ref.to });
      }
      return false;
    },
  });
  return blocks;
}

class MermaidDiagram extends WidgetType {
  private readonly code: string;
  private readonly band: Band | null;
  private readonly closesBand: boolean;
  private readonly quoteCard: boolean;
  private readonly quoteCardEnd: boolean;

  constructor(
    code: string,
    band: Band | null,
    closesBand: boolean,
    quoteCard = false,
    quoteCardEnd = false,
  ) {
    super();
    this.code = code;
    this.band = band;
    this.closesBand = closesBand;
    this.quoteCard = quoteCard;
    this.quoteCardEnd = quoteCardEnd;
  }
  eq(other: MermaidDiagram): boolean {
    return (
      other.code === this.code &&
      other.band === this.band &&
      other.closesBand === this.closesBand &&
      other.quoteCard === this.quoteCard &&
      other.quoteCardEnd === this.quoteCardEnd
    );
  }
  get estimatedHeight(): number {
    return 160;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = view.dom.ownerDocument.createElement("div");
    box.className = [
      DIAGRAM,
      ...(this.band ? [`${DIAGRAM}-${this.band}`] : []),
      ...(this.closesBand ? [BAND_END] : []),
      ...(this.quoteCard ? ["cm-file-quote-block"] : []),
      ...(this.quoteCard && this.quoteCardEnd ? ["cm-file-quote-block-end"] : []),
    ].join(" ");
    box.addEventListener("click", () => {
      const line = view.state.doc.lineAt(view.posAtDOM(box));
      view.focus();
      view.dispatch({ selection: EditorSelection.single(line.from), userEvent: "select.pointer" });
    });
    box.textContent = "Mermaid の図を描いています";
    renderOnce(view.state.facet(mermaidRenderer), this.code).then(
      (svg) => {
        const finish = beginResize(view);
        box.innerHTML = svg;
        const diagram = box.querySelector("svg");
        if (diagram) fitDiagram(diagram, view.scrollDOM.clientHeight);
        view.requestMeasure();
        finish();
      },
      (error: unknown) => {
        const finish = beginResize(view);
        const reason = error instanceof Error ? error.message : String(error);
        box.textContent = `Mermaid の図を描けませんでした: ${reason}`;
        view.requestMeasure();
        finish();
      },
    );
    return box;
  }
}

function mermaidWidget(doc: Text, block: MermaidBlock): Range<Decoration>[] {
  const closesBand = block.closesBand === true;
  const closesCard = block.quoteCard === true && block.quoteCardEnd === true;
  const widget = Decoration.widget({
    widget: new MermaidDiagram(
      block.code,
      block.band ?? null,
      closesBand,
      block.quoteCard === true,
      closesCard,
    ),
    block: true,
    side: 1,
  }).range(block.end);
  const ranges: Range<Decoration>[] = [];
  if (closesBand)
    ranges.push(Decoration.line({ class: BAND_BEFORE_END }).range(doc.lineAt(block.end).from));
  if (closesCard)
    ranges.push(
      Decoration.line({ class: "cm-quote-before-block" }).range(doc.lineAt(block.end).from),
    );
  ranges.push(widget);
  return ranges;
}

type MermaidChunk = readonly MermaidBlock[];
type MermaidState = { chunks: readonly MermaidChunk[]; decorations: DecorationSet };

const mermaidChunksOf = Facet.define<(state: EditorState) => readonly MermaidChunk[]>();

function mermaidState(state: EditorState, chunks: readonly MermaidChunk[]): MermaidState {
  return {
    chunks,
    decorations: Decoration.set(
      chunks.flat().flatMap((block) => mermaidWidget(state.doc, block)),
      true,
    ),
  };
}

const diagramFit = ViewPlugin.fromClass(
  class {
    height = -1;
    update(update: ViewUpdate) {
      if (!update.geometryChanged) return;
      update.view.requestMeasure({
        key: this,
        read: (view) => view.scrollDOM.clientHeight,
        write: (height, view) => {
          if (height === this.height) return;
          this.height = height;
          for (const svg of view.contentDOM.querySelectorAll<SVGSVGElement>(`.${DIAGRAM} > svg`))
            fitDiagram(svg, height);
          view.requestMeasure();
        },
      });
    }
  },
);

export function mermaidField(
  build: (state: EditorState) => readonly MermaidChunk[],
  changed: (tr: Transaction) => boolean = (tr) => tr.docChanged,
) {
  const field = StateField.define<MermaidState>({
    create: (state) => mermaidState(state, build(state)),
    update: (value, tr) => (changed(tr) ? mermaidState(tr.state, build(tr.state)) : value),
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });
  return [field, mermaidChunksOf.of((state) => state.field(field).chunks), diagramFit];
}

function blockAt(
  state: EditorState,
  found: (block: MermaidBlock) => boolean,
): ModalDiagrams | null {
  for (const chunksOf of state.facet(mermaidChunksOf))
    for (const chunk of chunksOf(state)) {
      const block = chunk.find(found);
      if (block) return diagramsOf(chunk, state.facet(mermaidRenderer), (item) => item === block);
    }
  return null;
}

export function diagramsAtCursor(view: EditorView): ModalDiagrams | null {
  const { doc, selection } = view.state;
  const line = doc.lineAt(selection.main.head);
  return blockAt(view.state, (block) => block.from <= line.to && line.from <= block.end);
}

export function isMermaidDiagram(target: Element): boolean {
  return target.closest(`.${DIAGRAM}`) !== null;
}

export function diagramsAtElement(view: EditorView, target: Element): ModalDiagrams | null {
  const box = target.closest(`.${DIAGRAM}`);
  if (!box) return null;
  const { doc } = view.state;
  const line = doc.lineAt(view.posAtDOM(box)).number;
  return blockAt(view.state, (block) => doc.lineAt(block.end).number === line);
}

export const mermaidTheme = {
  ".cm-mermaid": { padding: "8px 0", overflowX: "auto", color: "var(--color-muted)" },
  ".cm-mermaid svg": { maxWidth: "100%", height: "auto" },
  ".cm-mermaid-ai, .cm-mermaid-you": { marginLeft: "8px", paddingLeft: "16px" },
  ".cm-mermaid-ai": {
    boxShadow: "inset 3px 0 0 color-mix(in srgb, var(--color-ink) 28%, transparent)",
  },
  ".cm-mermaid-you": {
    marginRight: "16px",
    backgroundColor: "var(--color-raised)",
    boxShadow: "inset 3px 0 0 var(--color-accent)",
  },
  [`.cm-mermaid-you.${BAND_END}`]: { borderBottomRightRadius: "8px" },
};

export function mermaidBlocks(source: string): MermaidBlock[] {
  const doc = Text.of(source.split("\n"));
  return findMermaid(doc, 1, doc.lines);
}

export function diagramsInSource(
  source: string,
  render: MermaidRender,
  chosen: (block: MermaidBlock) => boolean,
): ModalDiagrams | null {
  return diagramsOf(mermaidBlocks(source), render, chosen);
}
