import {
  EditorSelection,
  StateField,
  Transaction,
  type EditorState,
  type Extension,
  type Range,
} from "@codemirror/state";
import { getCM } from "@replit/codemirror-vim";
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";
import type { ConversationLine } from "../../lib/conversation/lines";
import { loadedSize, markdownImageBase, recordSize } from "../../lib/files/markdown-images";
import {
  markQuestionImageFailed,
  markQuestionImageLoaded,
  modalQuestionImages,
  questionImageDescriptions,
  questionImageOpener,
  type QuestionImage,
} from "../../lib/files/question-images";
import { runVisualMotion } from "../../buffer/keymap/apply-vim";
import {
  beginResize,
  externalVideoFrame,
  imageFrame,
  imageFrameTheme,
  isExternalVideoUrl,
} from "../../buffer/image-item";
import { imageRun, type ImageRun } from "../../buffer/line";
import { bufferChangeAnnotation, bufferField } from "../../buffer/state";

const IMAGE_ITEM = "cm-image-item";
const IMAGE_NUMBER = "cm-image-number";
const IMAGE_CURSOR = "cm-image-cursor";
const IMAGE_SELECTED = "cm-image-selected";
const RESULT_IMAGE_INDENT = 2;
const QUESTION_IMAGES = "cm-question-images";
const QUESTION_IMAGES_QUESTION = "cm-question-images-question";
const QUESTION_IMAGES_OPTION = "cm-question-images-option";
const QUESTION_IMAGES_LAST = "cm-question-images-last";
const QUESTION_IMAGE_FRAME = "cm-question-image-frame";
const QUESTION_IMAGE_HEIGHT_REM = 4;

type RowImageInfo = NonNullable<ConversationLine["image"]>;

class RowImage extends WidgetType {
  private readonly image: RowImageInfo;
  private readonly number: number;
  private readonly indent: number;

  constructor(image: RowImageInfo, number: number, indent: number) {
    super();
    this.image = image;
    this.number = number;
    this.indent = indent;
  }

  eq(other: RowImage): boolean {
    return (
      this.image.url === other.image.url &&
      this.image.alt === other.image.alt &&
      this.number === other.number &&
      this.indent === other.indent
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const item = imageFrame(
      document,
      this.image,
      () => {
        view.requestMeasure();
        view.plugin(imageRows)?.resized(item);
      },
      () => beginResize(view),
    );
    item.classList.add(IMAGE_ITEM);
    if (this.indent > 0) {
      item.style.fontFamily = "var(--font-mono)";
      item.style.fontSize = "12px";
      item.style.setProperty(
        "--image-indent",
        `calc(${this.indent}ch + var(--line-pad) - var(--image-pad))`,
      );
      item.style.setProperty("margin-left", "var(--image-indent)");
    }
    const number = document.createElement("span");
    number.className = IMAGE_NUMBER;
    number.textContent = String(this.number);
    item.append(number);
    item.addEventListener("click", () => {
      const line = view.state.doc.lineAt(view.posAtDOM(item));
      view.focus();
      view.dispatch({ selection: EditorSelection.single(line.from), userEvent: "select.pointer" });
    });
    return item;
  }
}

function questionFrame(view: EditorView, image: QuestionImage): HTMLElement {
  const document = view.dom.ownerDocument;
  if (isExternalVideoUrl(image.url)) {
    const frame = externalVideoFrame(document);
    frame.classList.add(QUESTION_IMAGE_FRAME);
    return frame;
  }
  const frame = imageFrame(
    document,
    image,
    (media) => {
      if (media) {
        recordSize(image.url, media);
        markQuestionImageLoaded(image.url);
        const size = loadedSize(image.url);
        if (size && size.height > 0)
          frame.style.width = `${(size.width / size.height) * QUESTION_IMAGE_HEIGHT_REM}rem`;
      } else {
        markQuestionImageFailed(image.url);
        frame.style.removeProperty("width");
      }
      view.requestMeasure();
    },
    () => beginResize(view),
  );
  frame.classList.add(QUESTION_IMAGE_FRAME);
  const size = loadedSize(image.url);
  if (size && size.height > 0)
    frame.style.width = `${(size.width / size.height) * QUESTION_IMAGE_HEIGHT_REM}rem`;
  const video = frame.querySelector("video");
  if (video) video.setAttribute("aria-label", image.alt);
  return frame;
}

class QuestionImageRow extends WidgetType {
  private readonly images: readonly QuestionImage[];
  private readonly optionImages: readonly QuestionImage[] | undefined;
  private readonly option: boolean;
  private readonly last: boolean;

  constructor(
    images: readonly QuestionImage[],
    optionImages: readonly QuestionImage[] | undefined,
    option: boolean,
    last: boolean,
  ) {
    super();
    this.images = images;
    this.optionImages = optionImages;
    this.option = option;
    this.last = last;
  }

  eq(other: QuestionImageRow): boolean {
    return (
      this.option === other.option &&
      this.last === other.last &&
      sameQuestionImages(this.images, other.images) &&
      sameQuestionImages(this.optionImages, other.optionImages)
    );
  }

  get estimatedHeight(): number {
    return 84;
  }

  toDOM(view: EditorView): HTMLElement {
    const row = view.dom.ownerDocument.createElement("div");
    row.className = [
      QUESTION_IMAGES,
      this.option ? QUESTION_IMAGES_OPTION : QUESTION_IMAGES_QUESTION,
      ...(this.last ? [QUESTION_IMAGES_LAST] : []),
    ].join(" ");
    this.images.forEach((image) => {
      const frame = questionFrame(view, image);
      frame.addEventListener("click", () => {
        const line = view.state.doc.lineAt(view.posAtDOM(row));
        view.focus();
        view.dispatch({
          selection: EditorSelection.single(line.from),
          userEvent: "select.pointer",
        });
      });
      frame.addEventListener("dblclick", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const opener = view.state.facet(questionImageOpener);
        const shown = modalQuestionImages(this.optionImages ?? this.images);
        const index = shown.indexOf(image);
        if (opener && index >= 0)
          opener(
            shown.map(({ url }) => url),
            index,
            questionImageDescriptions(shown),
          );
      });
      row.append(frame);
    });
    return row;
  }
}

function sameQuestionImages(
  left: readonly QuestionImage[] | undefined,
  right: readonly QuestionImage[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.length === right.length &&
    left.every(
      (image, index) =>
        image.url === right[index]?.url &&
        image.alt === right[index]?.alt &&
        image.description === right[index]?.description,
    )
  );
}

function rows(state: EditorState) {
  const lines: ConversationLine[] = state.field(bufferField).lines;
  return Decoration.set(
    lines.flatMap(({ image, text, kind, questionImages }, index): Range<Decoration>[] => {
      const line = state.doc.line(index + 1);
      const attached = questionImages
        ? [
            Decoration.widget({
              widget: new QuestionImageRow(
                questionImages.images,
                questionImages.optionImages,
                kind === "menu",
                questionImages.last === true,
              ),
              block: true,
              side: 1,
            }).range(line.to),
          ]
        : [];
      const run = imageRun(lines, index);
      if (!image || !run) return attached;
      const result = text.endsWith(image.alt) && text.length > image.alt.length;
      const indent = index === run.start && result ? RESULT_IMAGE_INDENT : 0;
      return [
        ...attached,
        Decoration.replace({ widget: new RowImage(image, index - run.start + 1, indent) }).range(
          line.from,
          line.to,
        ),
        ...(index + 1 < run.end
          ? [Decoration.replace({}).range(line.to, state.doc.line(index + 2).from)]
          : []),
      ];
    }),
    true,
  );
}

const imageRowDecorations = StateField.define({
  create: rows,
  update: (current, { state, startState }) =>
    state.field(bufferField).lines === startState.field(bufferField).lines ? current : rows(state),
  provide: (field) => EditorView.decorations.from(field),
});

function lineOf(view: EditorView, element: Element): number {
  return view.state.doc.lineAt(view.posAtDOM(element)).number - 1;
}

function selectedSpans({ doc, selection }: EditorState): [number, number][] {
  if (selection.ranges.length === 1 && selection.main.empty) return [];
  return selection.ranges.map((range) => [
    doc.lineAt(range.from).number - 1,
    doc.lineAt(Math.max(range.from, range.to - 1)).number - 1,
  ]);
}

function selectRowLine(view: EditorView, line: number): void {
  const vim = getCM(view)?.state.vim;
  if (!vim?.visualMode) {
    view.dispatch({ selection: EditorSelection.single(view.state.doc.line(line + 1).from) });
    return;
  }
  const { ch } = vim.sel.head;
  runVisualMotion(view, () => ({ line, ch }));
}

const VERTICAL_MOTIONS: ReadonlySet<string> = new Set(["moveByLines", "moveByDisplayLines"]);

function verticalMotion(view: EditorView): boolean {
  const motion: unknown = getCM(view)?.state.vim?.lastMotion;
  return typeof motion === "function" && VERTICAL_MOTIONS.has(motion.name);
}

type RowEntry = { from: number; run: ImageRun };

function rowEntry(view: EditorView, transaction: Transaction): RowEntry | null {
  if (transaction.annotation(Transaction.userEvent) !== undefined || !verticalMotion(view))
    return null;
  const { state, startState } = transaction;
  const lines = state.field(bufferField).lines;
  const run = imageRun(lines, state.doc.lineAt(state.selection.main.head).number - 1);
  const from = startState.selection.main.head;
  const before = startState.doc.lineAt(from).number - 1;
  return run && (before < run.start || before >= run.end) ? { from, run } : null;
}

class ImageRows {
  private readonly view: EditorView;
  private followed = false;
  private reveal = false;
  private entry: RowEntry | null = null;
  private row: Element | null = null;
  private width = 0;
  private force = false;

  constructor(view: EditorView) {
    this.view = view;
  }

  update(update: ViewUpdate): void {
    for (const transaction of update.transactions) {
      if (!transaction.selection) continue;
      this.followed = transaction.annotation(bufferChangeAnnotation) === true;
      this.reveal = !this.followed;
      this.entry = this.followed ? null : rowEntry(this.view, transaction);
    }
  }

  resized(item: Element): void {
    if (!this.followed && item.closest(".cm-line") === this.row) this.scrollToCursor(true);
  }

  sync(update: ViewUpdate): void {
    const { state } = this.view;
    const { main } = state.selection;
    const cursor = state.doc.lineAt(main.head).number - 1;
    const selected = selectedSpans(state);
    let row: Element | null = null;
    for (const item of this.view.contentDOM.querySelectorAll(`.${IMAGE_ITEM}`)) {
      const line = lineOf(this.view, item);
      item.classList.toggle(IMAGE_CURSOR, line === cursor);
      item.classList.toggle(
        IMAGE_SELECTED,
        selected.some(([first, last]) => line >= first && line <= last),
      );
      if (line === cursor) row = item.closest(".cm-line");
    }
    const redrawn = row !== null && row !== this.row;
    this.row = row;
    const entry = this.entry;
    this.entry = null;
    if (entry) this.placeEntry(entry);
    else if (this.reveal || (redrawn && !this.followed)) this.scrollToCursor(true);
    else if (update.geometryChanged && !this.followed) this.scrollToCursor(false);
    this.reveal = false;
  }

  private placeEntry({ from, run }: RowEntry): void {
    this.view.requestMeasure({
      read: (view) => {
        const x = view.coordsAtPos(from)?.left;
        const items = [...view.contentDOM.querySelectorAll(`.${IMAGE_ITEM}`)]
          .map((element) => ({
            line: lineOf(view, element),
            rect: element.getBoundingClientRect(),
            row: element.closest(".cm-line"),
          }))
          .filter(({ line }) => line >= run.start && line < run.end);
        const row = items[0]?.row;
        if (x === undefined || !row) return null;
        const left = row.getBoundingClientRect().left + row.clientLeft;
        const right = left + row.clientWidth;
        const shown = items.filter(({ rect }) => rect.right > left && rect.left < right);
        const distance = ({ rect }: { rect: DOMRect }) =>
          x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
        return (shown.length ? shown : items).reduce((best, item) =>
          distance(item) < distance(best) ? item : best,
        ).line;
      },
      write: (line, view) => {
        const { doc, selection } = view.state;
        const cursor = doc.lineAt(selection.main.head).number - 1;
        if (line === null || line === cursor || line >= doc.lines) this.scrollToCursor(true);
        else queueMicrotask(() => selectRowLine(view, line));
      },
    });
  }

  private scrollToCursor(always: boolean): void {
    this.force ||= always;
    this.view.requestMeasure({
      key: this,
      read: (view) => {
        const always = this.force;
        this.force = false;
        const width = view.contentDOM.clientWidth;
        const resized = width !== this.width;
        this.width = width;
        const cursor = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
        const item = [...view.contentDOM.querySelectorAll(`.${IMAGE_ITEM}`)].find(
          (element) => lineOf(view, element) === cursor,
        );
        const row = item?.closest(".cm-line");
        if (!item || !(row instanceof HTMLElement) || !(always || resized)) return null;
        const pad = parseFloat(getComputedStyle(row).paddingLeft) || 0;
        const lead = parseFloat(getComputedStyle(item).marginLeft) || 0;
        const box = row.getBoundingClientRect();
        const left = box.left + row.clientLeft + pad + lead;
        const right = box.left + row.clientLeft + row.clientWidth - pad;
        const rect = item.getBoundingClientRect();
        const shift =
          rect.left < left || rect.width > right - left
            ? rect.left - left
            : rect.right > right
              ? rect.right - right
              : 0;
        return shift === 0 ? null : { row, shift };
      },
      write: (target) => {
        if (target) target.row.scrollLeft += target.shift;
      },
    });
  }
}

const imageRows = ViewPlugin.fromClass(ImageRows);

export const toolImageDisplay = [
  imageRowDecorations,
  imageRows,
  EditorView.updateListener.of((update) => update.view.plugin(imageRows)?.sync(update)),
  EditorView.theme({
    ...imageFrameTheme,
    [`.${IMAGE_NUMBER}`]: {
      position: "absolute",
      top: "0",
      left: "0",
      padding: "0 4px",
      borderBottomRightRadius: "4px",
      backgroundColor: "var(--color-raised)",
      color: "var(--color-ink)",
      fontFamily: "var(--font-mono)",
      fontSize: "11px",
      lineHeight: "16px",
    },
    [`.${IMAGE_SELECTED}`]: { outline: "2px solid var(--color-sel)", outlineOffset: "-1px" },
    [`&.cm-focused .${IMAGE_CURSOR}`]: {
      outline: "2px solid var(--color-accent)",
      outlineOffset: "-1px",
    },
    [`.${QUESTION_IMAGES}`]: {
      display: "block",
      marginLeft: "3px",
      marginRight: "3px",
      padding: "2px 16px 8px 10px",
      whiteSpace: "nowrap",
      overflowX: "auto",
      overflowY: "hidden",
      lineHeight: "0",
      containerType: "inline-size",
    },
    [`.${QUESTION_IMAGES}::-webkit-scrollbar`]: { display: "block", height: "8px" },
    [`.${QUESTION_IMAGES}::-webkit-scrollbar-thumb`]: {
      backgroundColor: "var(--color-line)",
      borderRadius: "4px",
    },
    [`.${QUESTION_IMAGES_QUESTION}`]: { paddingBottom: "8px" },
    [`.${QUESTION_IMAGES_OPTION}`]: {
      paddingLeft: "calc(10px + 1.4rem)",
      paddingBottom: "4px",
    },
    [`.${QUESTION_IMAGES_OPTION}.${QUESTION_IMAGES_LAST}`]: { paddingBottom: "12px" },
    [`.${QUESTION_IMAGE_FRAME}`]: {
      height: "4rem",
      minWidth: "44px",
      maxWidth: "100%",
      boxSizing: "border-box",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "var(--color-ground)",
      verticalAlign: "top",
    },
    [`.${QUESTION_IMAGE_FRAME} > img, .${QUESTION_IMAGE_FRAME} > video`]: {
      display: "block",
      width: "auto",
      height: "auto",
      maxWidth: "100%",
      maxHeight: "4rem",
      objectFit: "contain",
    },
    [`.${QUESTION_IMAGE_FRAME}:last-of-type`]: { marginRight: "8px" },
    [`.${QUESTION_IMAGE_FRAME}.cm-image-missing`]: {
      minWidth: "6rem",
      padding: "0 12px",
      justifyContent: "flex-start",
    },
  }),
];

const displays = new Map<string, Extension>();

export function conversationDisplay(conversation: string): Extension {
  let display = displays.get(conversation);
  if (!display) {
    display = [toolImageDisplay, markdownImageBase.of({ conversation })];
    displays.set(conversation, display);
  }
  return display;
}
