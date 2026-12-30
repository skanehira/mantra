import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export type BufferSide =
  | "tree"
  | "list"
  | "table"
  | "main"
  | "side"
  | "right"
  | "schedule-conversation";

export type SideMetrics = {
  fontSize: number;
  lineHeight: number;
  markWidth: number;
};

const METRICS: Record<BufferSide, SideMetrics> = {
  tree: { fontSize: 13, lineHeight: 26, markWidth: 16 },
  list: { fontSize: 14, lineHeight: 26, markWidth: 24 },
  table: { fontSize: 14, lineHeight: 26, markWidth: 20 },
  main: { fontSize: 15, lineHeight: 24, markWidth: 20 },
  side: { fontSize: 15, lineHeight: 24, markWidth: 20 },
  right: { fontSize: 13, lineHeight: 22, markWidth: 16 },
  "schedule-conversation": { fontSize: 15, lineHeight: 24, markWidth: 20 },
};

export function sideMetrics(side: BufferSide): SideMetrics {
  return METRICS[side];
}

export const CODE_LINE_FONT_SIZE = 13;
export const QUOTE_BODY_FONT_SIZE = 13;

export const KIND_CLASS = "cm-kind-";
export const BAND_YOU = "cm-band-you";
export const BAND_AI = "cm-band-ai";
export const BAND_FIRST = "cm-band-first";
export const BAND_TOP = "cm-band-top";
export const AI_BULLET = "cm-ai-bullet";
export const LINE_MARK = "cm-line-mark";
export const LINE_MARK_WIDGET = "cm-line-mark-widget";
export const MENU = "cm-menu";
export const MENU_BUTTON = "cm-menu-button";
export const MENU_BUTTON_MAIN = "cm-menu-button-main";
export const MENU_BUTTON_DANGER = "cm-menu-button-danger";
export const MENU_BUTTON_DONE = "cm-menu-button-done";
export const MENU_CURSOR = "cm-menu-cursor";
export const MENU_SELECTED = "cm-menu-selected";
export const MENU_ON_CURSOR = "cm-menu-on-cursor";
export const MENU_NUMBER = "cm-menu-number";
export const MENU_GAP = "cm-menu-gap";
export const MENU_NAME = "cm-menu-name";
export const MENU_MAIN = "cm-menu-main";
export const MENU_DANGER = "cm-menu-danger";
export const MENU_DONE = "cm-menu-done";
export const MENU_DESCRIPTION = "cm-menu-description";
export const MENU_PLAIN = "cm-menu-plain";
export const MENU_PLAIN_CURSOR = "cm-menu-plain-cursor";
export const MENU_PLAIN_LAST = "cm-menu-plain-last";
export const MENU_PLAIN_QUESTION = "cm-menu-plain-question";
export const MENU_PLAIN_NUMBER = "cm-menu-plain-number";
export const MENU_PLAIN_NAME = "cm-menu-plain-name";
export const MENU_PLAIN_DESCRIPTION = "cm-menu-plain-description";
export const MENU_PLAIN_DESCRIPTION_BLOCK = "cm-menu-plain-description-block";
export const COLUMN = "cm-column";
export const COLUMN_HANG = "cm-hang";
export const TOOL_ELBOW = "cm-tool-elbow";
export const TONE_CLASS = "cm-tone-";
export const STRONG = "cm-strong";
export const LINK_CLASS = "cm-link";
export const MARK_GUTTER = "cm-mark-gutter";
export const VISUAL_CHAR = "cm-buffer-visual-char";
export const STEADY_CURSOR = "cm-buffer-steady-cursor";
export const CONCEALED_CURSOR = "cm-buffer-concealed-cursor";
export const CURSOR_LETTER = "--cm-buffer-cursor-letter";
export const MARK_CURSOR = "cm-buffer-mark-cursor";
export const BAR_CURSOR = "cm-buffer-bar-cursor";
export const VISUAL_SELECTION = "cm-buffer-visual-selection";
export const VISUAL_LINE_END_CURSOR = "cm-buffer-visual-line-end-cursor";
export const QUOTE_LINE = "cm-quote-line";
export const QUOTE_FIRST = "cm-quote-first";
export const QUOTE_LAST = "cm-quote-last";
export const QUOTE_HEAD = "cm-quote-head";
export const QUOTE_MORE = "cm-quote-more";
export const QUOTE_SOURCE = "cm-quote-source";
export const QUOTE_ACT = "cm-quote-act";
export const QUOTE_BUTTON = "cm-quote-button";
export const QUOTE_STALE = "cm-quote-stale";
export const CLICKABLE = "cm-clickable";
export const QUOTE_FLASH = "cm-quote-flash";
export const SEARCH_HIGHLIGHT = "cm-search-highlight";
export const ADD_STRONG = "cm-add-strong";
export const DEL_STRONG = "cm-del-strong";
export const PROGRESS_BAR = "cm-progress-bar";

function createBufferTheme(side: BufferSide, conversation: boolean): Extension {
  const metrics = sideMetrics(side);
  const linePad = side === "tree" || side === "right" ? "4px" : "8px";
  const lineEnd = side === "tree" ? "8px" : side === "right" ? "12px" : "16px";
  const activeLine = `&.cm-focused > .cm-scroller:not(.${VISUAL_CHAR}) .cm-line.cm-activeLine`;
  const basePad = conversation ? "0" : linePad;
  const baseEnd = conversation ? "0" : lineEnd;
  const bandMark = {
    position: "absolute",
    left: "0",
    top: "0",
    paddingTop: "inherit",
    color: "var(--color-muted)",
    lineHeight: "var(--mark-line-height, inherit)",
    pointerEvents: "none",
    userSelect: "none",
  } as const;
  const youBandFirst = `.cm-line.${BAND_YOU}.${BAND_FIRST}:not(.${QUOTE_LINE}):not(.${LINE_MARK})`;
  const aiBandBullet = `.cm-line.${BAND_AI}.${AI_BULLET}:not(.${LINE_MARK})`;
  const outsideCodeBox = ":not(.cm-file-code-line):not(.cm-file-code-pad)";
  const onCodeBox = (base: string) =>
    `${base}.cm-file-code-line::after, ${base}.cm-file-code-pad::after`;
  return EditorView.theme({
    "&": {
      flex: "1",
      minHeight: "0",
      // CodeMirror のパネルやツールチップの z-index を編集器の中に閉じ込め、補完と日本語入力の候補のウィンドウより手前に出ないようにする
      isolation: "isolate",
      color: "var(--color-ink)",
      backgroundColor: "transparent",
      fontSize: `${metrics.fontSize}px`,
      "--md-body-size": `${metrics.fontSize}px`,
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": {
      fontFamily: "var(--font-sans)",
      lineHeight: `${metrics.lineHeight}px`,
      padding: "4px 0 24px",
    },
    ".cm-content": {
      containerType: "inline-size",
      minWidth: "0",
      flexBasis: "0",
      maxWidth: side === "list" || side === "table" ? "64rem" : "none",
      padding: "0",
      caretColor: "transparent",
      "--line-pad": basePad,
      "--line-end": baseEnd,
    },
    ".cm-line": {
      "--line-pad": basePad,
      "--line-end": baseEnd,
      padding: `0 ${baseEnd} 0 ${basePad}`,
      borderRadius: "6px",
      ...(conversation ? { marginLeft: "3px", marginRight: "3px" } : {}),
    },
    [`.cm-line.${KIND_CLASS}add, .cm-line.${KIND_CLASS}del`]: { borderRadius: "0" },
    ...(side === "tree"
      ? { [`.cm-line.${KIND_CLASS}heading`]: { color: "var(--color-muted)", fontSize: "12px" } }
      : {
          [`.cm-line.${KIND_CLASS}heading`]: {
            fontSize: "13px",
            fontWeight: "700",
            borderBottom: "1px solid var(--color-line)",
            borderRadius: "0",
            paddingBottom: "2px",
          },
        }),
    [`.cm-line.${MENU}`]: {
      paddingTop: "4px",
      backgroundColor: "transparent",
      borderRadius: "0",
      ...(conversation ? { paddingLeft: "10px" } : {}),
    },
    [`.${MENU_BUTTON}`]: {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      maxWidth: "100%",
      boxSizing: "border-box",
      verticalAlign: "top",
      margin: "4px 8px 4px 0",
      padding: "4px 10px",
      border: "1px solid var(--color-line)",
      borderRadius: "6px",
      backgroundColor: "var(--color-surface)",
      color: "var(--color-ink)",
      fontSize: "13px",
      fontWeight: "500",
      cursor: "pointer",
    },
    [`.${MENU_NUMBER}`]: {
      flex: "none",
      width: "1.4rem",
      boxSizing: "border-box",
      border: "1px solid var(--color-line)",
      borderRadius: "4px",
      textAlign: "center",
      fontFamily: "var(--font-mono)",
      fontSize: "11px",
      lineHeight: "16px",
      color: "var(--color-muted)",
    },
    [`.${MENU_GAP}`]: { fontSize: "0", marginLeft: "8px" },
    [`.${MENU_NAME}`]: { minWidth: "0", overflowWrap: "anywhere", textAlign: "center" },
    [`.${MENU_BUTTON_DONE}`]: { borderColor: "var(--color-accent)" },
    [`.${MENU_NAME}.${MENU_DONE}`]: { color: "var(--color-accent)" },
    [`.${MENU_NAME}.${MENU_DANGER}`]: { color: "var(--color-wait)" },
    [`.${MENU_NAME}.${MENU_DONE}::before`]: { content: '"✓ "' },
    [`.${MENU_BUTTON}.${MENU_SELECTED}`]: { backgroundColor: "var(--color-sel)" },
    [`&.cm-focused .${MENU_CURSOR}`]: {
      borderColor: "var(--color-accent)",
      outline: "2px solid var(--color-accent)",
      outlineOffset: "2px",
    },
    [`&.cm-focused .${MENU_CURSOR}:not(.${MENU_BUTTON_MAIN})`]: {
      backgroundColor: "var(--color-sel)",
    },
    [`.${MENU_BUTTON}.${MENU_BUTTON_MAIN}`]: {
      backgroundColor: "var(--color-accent)",
      borderColor: "var(--color-accent)",
      color: "var(--color-surface)",
      fontWeight: "700",
    },
    [`.${MENU_BUTTON}.${MENU_BUTTON_MAIN}.${MENU_BUTTON_DANGER}`]: {
      backgroundColor: "var(--color-wait)",
      borderColor: "var(--color-wait)",
    },
    [`.${MENU_BUTTON_MAIN} .${MENU_NAME}`]: { color: "var(--color-surface)" },
    [`.${MENU_BUTTON_MAIN} .${MENU_NUMBER}`]: {
      borderColor: "var(--color-surface)",
      color: "var(--color-surface)",
    },
    [`.${MENU_BUTTON}.${MENU_BUTTON_MAIN}.${MENU_SELECTED}`]: {
      backgroundColor: "var(--color-sel)",
      borderColor: "var(--color-accent)",
      color: "var(--color-ink)",
    },
    [`.${MENU_BUTTON_MAIN}.${MENU_SELECTED} .${MENU_NAME}`]: { color: "inherit" },
    [`.${MENU_BUTTON_MAIN}.${MENU_SELECTED} .${MENU_NAME}.${MENU_DANGER}`]: {
      color: "var(--color-wait)",
    },
    [`.${MENU_BUTTON_MAIN}.${MENU_SELECTED} .${MENU_NUMBER}`]: {
      borderColor: "var(--color-line)",
      color: "var(--color-muted)",
    },
    [`.${MENU_DESCRIPTION}`]: {
      display: "none",
      padding: `0 ${side === "tree" ? "8px" : side === "right" ? "12px" : "16px"} 4px ${linePad}`,
      fontSize: "12px",
      lineHeight: "20px",
      color: "var(--color-muted)",
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
    },
    [`&.cm-focused .${MENU_DESCRIPTION}`]: { display: "block" },
    [`&.cm-focused > .cm-scroller.${MENU_ON_CURSOR} > .cm-vimCursorLayer`]: { display: "none" },
    [`.cm-line.${KIND_CLASS}colhead`]: {
      borderBottom: "1px solid var(--color-line)",
      borderRadius: "0",
    },
    [`.cm-line.${COLUMN_HANG}`]: {
      paddingLeft: "calc(4rem + 12px)",
      textIndent: "calc(-4rem - 8px)",
    },
    [`.cm-line.${COLUMN_HANG} > span`]: { textIndent: "0" },
    ...(conversation
      ? {
          [`.cm-line.${BAND_YOU}, .cm-line.${BAND_AI}`]: {
            borderRadius: "0",
            "--line-pad": "10px",
            paddingLeft: "10px",
            marginLeft: "3px",
            marginRight: "3px",
            position: "relative",
          },
          [`.cm-line.${BAND_YOU}`]: {
            backgroundColor: "var(--color-raised)",
            backgroundClip: "padding-box",
            paddingRight: "12px",
            "--line-end": "12px",
          },
          [`.cm-line.${BAND_AI}`]: {
            paddingRight: "0",
            "--line-end": "0px",
          },
          [`.cm-line.${BAND_TOP}`]: { borderTop: "12px solid transparent" },
          [`.cm-line.${KIND_CLASS}speaker`]: {
            fontSize: "12px",
            lineHeight: "18px",
            color: "var(--color-muted)",
            paddingTop: "12px",
            paddingBottom: "2px",
            backgroundColor: "transparent",
          },
          [`${youBandFirst}${outsideCodeBox}::before`]: {
            ...bandMark,
            content: '"›"',
            fontWeight: "500",
          },
          [`${aiBandBullet}${outsideCodeBox}::before`]: { ...bandMark, content: '"•"' },
          [onCodeBox(youBandFirst)]: {
            ...bandMark,
            content: '"›"',
            fontWeight: "500",
          },
          [onCodeBox(aiBandBullet)]: { ...bandMark, content: '"•"' },
          [`.cm-line.${LINE_MARK}`]: { position: "relative" },
          [`.cm-line.${LINE_MARK}::before`]: {
            content: "attr(data-mark)",
            position: "absolute",
            left: "0",
            top: "0",
            paddingTop: "inherit",
            color: "var(--color-accent)",
            fontWeight: "700",
            fontSize: "12px",
            lineHeight: "var(--mark-line-height, inherit)",
            pointerEvents: "none",
            userSelect: "none",
          },
          [`.cm-line.${LINE_MARK}.cm-file-code-line:not(.${QUOTE_LINE})::before, .cm-line.${LINE_MARK}.cm-file-code-pad:not(.${QUOTE_LINE})::before`]:
            {
              content: '""',
              left: "var(--code-box-left, var(--line-pad, 0px))",
            },
          [`.cm-line.${LINE_MARK}.cm-file-code-line:not(.${QUOTE_LINE})::after, .cm-line.${LINE_MARK}.cm-file-code-pad:not(.${QUOTE_LINE})::after`]:
            {
              content: "attr(data-mark)",
              position: "absolute",
              left: "0",
              top: "0",
              paddingTop: "inherit",
              color: "var(--color-accent)",
              fontWeight: "700",
              fontSize: "12px",
              lineHeight: "var(--mark-line-height, inherit)",
              pointerEvents: "none",
              userSelect: "none",
            },
          [`.${LINE_MARK_WIDGET}`]: {
            position: "absolute",
            left: "0",
            top: "0",
            paddingTop: "inherit",
            color: "var(--color-accent)",
            fontWeight: "700",
            fontSize: "12px",
            lineHeight: "var(--mark-line-height, inherit)",
            pointerEvents: "none",
            userSelect: "none",
          },
        }
      : {
          [`.cm-line.${BAND_YOU}, .cm-line.${BAND_AI}`]: {
            borderRadius: "0",
            "--line-pad": "12px",
            paddingLeft: "12px",
            marginLeft: "8px",
          },
          [`.cm-line.${BAND_YOU}`]: {
            backgroundColor: "var(--color-raised)",
            boxShadow: "inset 3px 0 0 var(--color-accent)",
            marginRight: "16px",
          },
          [`.cm-line.${BAND_AI}`]: {
            boxShadow: "inset 3px 0 0 color-mix(in srgb, var(--color-ink) 28%, transparent)",
          },
        }),
    [`.cm-line.${KIND_CLASS}skeleton`]: {
      backgroundImage: "linear-gradient(var(--color-raised), var(--color-raised))",
      backgroundSize: "60% 12px",
      backgroundRepeat: "no-repeat",
      backgroundPosition: "8px center",
      animation: "buffer-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite",
    },
    [`.cm-line.${KIND_CLASS}ask`]: { fontWeight: "700" },
    [`.cm-line.${KIND_CLASS}tool`]: {
      fontFamily: "var(--font-mono)",
      fontSize: "12px",
      color: "var(--color-muted)",
      textIndent: "5ch hanging",
    },
    [`.${TOOL_ELBOW}`]: { display: "inline-block", width: "1ch", textIndent: "0" },
    [`.cm-line.${KIND_CLASS}note`]: { fontSize: "13px", color: "var(--color-muted)" },
    [`.cm-line.${LINK_CLASS}`]: {
      color: "var(--color-accent)",
      textDecoration: "underline",
      textUnderlineOffset: "2px",
      whiteSpace: "normal",
      overflowWrap: "anywhere",
    },
    [`.cm-line.${KIND_CLASS}separator`]: {
      color: "var(--color-accent)",
      fontSize: "12px",
      fontWeight: "500",
    },
    [`.${PROGRESS_BAR}`]: {
      display: "block",
      height: "3px",
      maxWidth: "24rem",
      margin: `4px ${lineEnd} 0 ${linePad}`,
      borderRadius: "2px",
      overflow: "hidden",
      backgroundColor: "color-mix(in srgb, var(--color-doing) 18%, white)",
    },
    [`.${PROGRESS_BAR} > span`]: {
      display: "block",
      height: "100%",
      backgroundColor: "var(--color-doing)",
    },
    [`.cm-line.${KIND_CLASS}add`]: {
      fontFamily: "var(--font-mono)",
      fontSize: "12px",
      backgroundColor: "var(--color-add)",
    },
    [`.cm-line.${KIND_CLASS}del`]: {
      fontFamily: "var(--font-mono)",
      fontSize: "12px",
      backgroundColor: "var(--color-del)",
    },
    [`.cm-line.${KIND_CLASS}code`]: {
      fontFamily: "var(--font-mono)",
      fontSize: `${CODE_LINE_FONT_SIZE}px`,
      whiteSpace: "pre",
    },
    [`.cm-line.${KIND_CLASS}code-wrap`]: {
      fontFamily: "var(--font-mono)",
      fontSize: `${CODE_LINE_FONT_SIZE}px`,
    },
    [`.cm-line.${KIND_CLASS}tree`]: {
      fontFamily: "var(--font-mono)",
      fontSize: "13px",
      whiteSpace: "pre",
    },
    [`.cm-line.${KIND_CLASS}queued`]: { color: "var(--color-muted)" },
    [`.cm-line.${KIND_CLASS}output`]: {
      fontFamily: "var(--font-mono)",
      fontSize: "13px",
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
    },
    [".cm-working"]: {
      color: "var(--color-doing)",
      fontVariantNumeric: "tabular-nums",
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
      padding: conversation
        ? "0"
        : `0 ${side === "tree" ? "8px" : side === "right" ? "12px" : "16px"} 0 ${linePad}`,
      ...(conversation ? { margin: "0 3px" } : {}),
      lineHeight: `${metrics.lineHeight}px`,
    },
    [`.cm-line.${KIND_CLASS}row`]: { whiteSpace: "pre" },
    [`.cm-line.${KIND_CLASS}section`]: { whiteSpace: "pre", fontSize: "13px", fontWeight: "700" },
    [`.cm-line.${KIND_CLASS}section > span:nth-child(2)`]: {
      fontFamily: "var(--font-mono)",
      fontSize: "12px",
      fontWeight: "400",
      color: "var(--color-muted)",
    },
    [`.cm-line.${STRONG}`]: { fontWeight: "700" },
    [`.cm-line.${TONE_CLASS}wait`]: { color: "var(--color-wait)" },
    [`.cm-line.${TONE_CLASS}doing`]: { color: "var(--color-doing)" },
    [`.cm-line.${TONE_CLASS}done`]: { color: "var(--color-done)" },
    [`.cm-line.${TONE_CLASS}muted`]: { color: "var(--color-muted)" },
    [`.${COLUMN}.${TONE_CLASS}wait`]: { color: "var(--color-wait)" },
    [`.${COLUMN}.${TONE_CLASS}doing`]: { color: "var(--color-doing)" },
    [`.${COLUMN}.${TONE_CLASS}done`]: { color: "var(--color-done)" },
    [`.${COLUMN}.${TONE_CLASS}muted`]: { color: "var(--color-muted)" },
    [`.${COLUMN}`]: {
      display: "inline-block",
      verticalAlign: "bottom",
      whiteSpace: "pre",
      overflow: "hidden",
      textOverflow: "ellipsis",
    },
    ".cm-gutters": {
      backgroundColor: "transparent",
      border: "none",
      color: "var(--color-muted)",
      fontFamily: "var(--font-mono)",
      fontSize: "12px",
    },
    [`.${MARK_GUTTER} .cm-gutterElement`]: {
      width: `${metrics.markWidth}px`,
      textAlign: "center",
      color: "var(--color-accent)",
      fontWeight: "700",
      fontSize: side === "list" ? "8px" : "12px",
    },
    ".cm-activeLine": { backgroundColor: "transparent" },
    [activeLine]: { backgroundColor: "var(--color-cursor-line)", backgroundClip: "content-box" },
    [`${activeLine}.${KIND_CLASS}output`]: {
      backgroundColor: "color-mix(in srgb, var(--color-ink) 6%, transparent)",
    },
    [`&:has(.cm-line.${KIND_CLASS}output) .cm-selectionLayer .cm-selectionBackground`]: {
      backgroundColor: "color-mix(in srgb, var(--color-accent) 15%, transparent) !important",
    },
    [`&:has(.cm-line.${KIND_CLASS}output):not(:has(.cm-scroller.${VISUAL_CHAR})) .cm-line.${KIND_CLASS}output span[style*='background-color']::selection`]:
      {
        backgroundColor: "color-mix(in srgb, var(--color-accent) 15%, transparent) !important",
      },
    [`&:has(.cm-line.${KIND_CLASS}output):not(:has(.cm-scroller.${VISUAL_CHAR})) .cm-line.${KIND_CLASS}output span[style*='background-color'] ::selection`]:
      {
        backgroundColor: "color-mix(in srgb, var(--color-accent) 15%, transparent) !important",
      },
    [`.cm-line.${KIND_CLASS}output .cm-searchMatch`]: {
      backgroundColor: "color-mix(in srgb, var(--color-accent) 15%, transparent)",
    },
    [`.${SEARCH_HIGHLIGHT}`]: {
      backgroundColor: "color-mix(in srgb, var(--color-accent) 25%, transparent)",
    },
    [`.${ADD_STRONG}`]: { backgroundColor: "var(--color-add-strong)" },
    [`.${DEL_STRONG}`]: { backgroundColor: "var(--color-del-strong)" },
    "&:not(.cm-focused) .cm-cursorLayer": { display: "none" },
    [`${activeLine}.${MENU}`]: { backgroundColor: "transparent" },
    [`${activeLine}.${BAND_YOU}`]: {
      backgroundColor: "var(--color-cursor-line-band)",
      backgroundClip: conversation ? "padding-box" : "border-box",
    },
    [`.cm-line.${BAND_YOU}.${QUOTE_LINE}`]: {
      "--quote-fill": "var(--color-ground)",
      "--line-pad": `calc(24px - ${QUOTE_BODY_FONT_SIZE}px)`,
      paddingLeft: "24px",
      paddingRight: "24px",
      position: "relative",
      isolation: "isolate",
      backgroundImage: "none !important",
    },
    [`.cm-line.${BAND_YOU}.${QUOTE_LINE}::before`]: {
      content: '""',
      position: "absolute",
      inset: "0 12px",
      zIndex: "-1",
      pointerEvents: "none",
      backgroundColor: "var(--quote-fill)",
    },
    [`.cm-line.${BAND_YOU}.${QUOTE_LINE}.${QUOTE_FIRST}`]: { paddingTop: "5px" },
    [`.cm-line.${BAND_YOU}.${QUOTE_LINE}.${QUOTE_FIRST}::before`]: {
      top: "4px",
      borderTopLeftRadius: "6px",
      borderTopRightRadius: "6px",
    },
    [`.cm-line.${BAND_YOU}.${QUOTE_LINE}.${QUOTE_LAST}`]: { paddingBottom: "5px" },
    [`.cm-line.${BAND_YOU}.${QUOTE_LINE}.${QUOTE_LAST}::before`]: {
      bottom: "4px",
      borderBottomLeftRadius: "6px",
      borderBottomRightRadius: "6px",
    },
    [`.cm-line.${QUOTE_LINE}:not(.${QUOTE_HEAD})::after`]: {
      content: '""',
      position: "absolute",
      left: "14px",
      top: "0",
      bottom: "0",
      width: "2px",
      backgroundColor: "var(--color-line)",
      pointerEvents: "none",
    },
    [`.cm-line.${QUOTE_LINE}.${QUOTE_FIRST}:not(.${QUOTE_HEAD})::after`]: { top: "8px" },
    [`.cm-line.${QUOTE_LINE}.${QUOTE_LAST}::after`]: { bottom: "4px" },
    [`.cm-line.${QUOTE_LINE}.${QUOTE_LAST}.cm-quote-before-block`]: { paddingBottom: "0" },
    [`.cm-line.${QUOTE_LINE}.${QUOTE_LAST}.cm-quote-before-block::before`]: {
      bottom: "0",
      borderBottomLeftRadius: "0",
      borderBottomRightRadius: "0",
    },
    [`.cm-line.${QUOTE_LINE}.${QUOTE_LAST}.cm-quote-before-block::after`]: { bottom: "0" },
    [`.cm-line.${QUOTE_LINE}:not(.${QUOTE_HEAD}):not(.${QUOTE_MORE})`]: {
      fontSize: `${QUOTE_BODY_FONT_SIZE}px`,
      "--md-body-size": `${QUOTE_BODY_FONT_SIZE}px`,
      "--mark-line-height": "22px",
      lineHeight: "22px",
      color: "var(--color-muted)",
    },
    [`.cm-line.${QUOTE_HEAD}`]: {
      fontSize: "12px",
      color: "var(--color-muted)",
      position: "relative",
    },
    [`.cm-line.${QUOTE_MORE}`]: { fontSize: "12px", color: "var(--color-muted)" },
    [`.cm-line.${QUOTE_SOURCE}`]: {
      fontFamily: "var(--font-mono)",
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
    },
    [`.${QUOTE_HEAD} .${QUOTE_SOURCE}`]: { fontFamily: "var(--font-mono)" },
    [`.cm-line.${BAND_YOU}.${QUOTE_LINE}.${QUOTE_ACT}`]: { paddingRight: "112px" },
    [`.cm-line.${QUOTE_LINE}.${QUOTE_ACT}.cm-file-blank`]: {
      height: "22px",
      lineHeight: "22px",
      overflow: "visible",
    },
    [`.${QUOTE_BUTTON}`]: {
      position: "absolute",
      right: "20px",
      top: "2px",
      cursor: "pointer",
      fontSize: "12px",
      lineHeight: "16px",
      color: "var(--color-accent)",
      fontWeight: "700",
      border: "1px solid var(--color-accent)",
      borderRadius: "4px",
      padding: "0 6px",
      backgroundColor: "var(--color-surface)",
    },
    [`.${QUOTE_HEAD} .${QUOTE_BUTTON}`]: { top: "7px" },
    [`.cm-line.${QUOTE_LINE}.${QUOTE_FIRST} .${QUOTE_BUTTON}`]: { top: "7px" },
    [`.${QUOTE_MORE} .${QUOTE_BUTTON}`]: { top: "3px" },
    [`.${QUOTE_STALE}`]: { color: "var(--color-wait)", marginLeft: "1em" },
    [`${activeLine}.${QUOTE_LINE}`]: { "--quote-fill": "var(--color-sel)" },
    [`.cm-line.${QUOTE_FLASH}:not(.${BAND_YOU}.${QUOTE_LINE})`]: {
      backgroundColor: "var(--color-sel) !important",
      backgroundClip: "border-box !important",
    },
    [`.cm-line.${BAND_YOU}.${QUOTE_LINE}.${QUOTE_FLASH}`]: { "--quote-fill": "var(--color-sel)" },
    [`.cm-line.${KIND_CLASS}image`]: {
      containerType: "inline-size",
      whiteSpace: "nowrap",
      overflowX: "auto",
      overflowY: "hidden",
      "--image-pad": "16px",
      padding: conversation ? "4px 0 8px 16px" : "4px 0 8px var(--image-pad)",
      ...(conversation ? { marginLeft: "3px", marginRight: "3px" } : {}),
      lineHeight: "0",
    },
    [`.cm-line.${KIND_CLASS}image::-webkit-scrollbar`]: { display: "block", height: "8px" },
    [`.cm-line.${KIND_CLASS}image::-webkit-scrollbar-thumb`]: {
      backgroundColor: "var(--color-line)",
      borderRadius: "4px",
    },
    [`&.cm-focused > .cm-scroller.${STEADY_CURSOR} > .cm-vimCursorLayer`]: {
      animationName: "none !important",
    },
    [`.${VISUAL_CHAR} > .cm-selectionLayer`]: { display: "none" },
    [`.${VISUAL_SELECTION}`]: { backgroundColor: "var(--color-sel)" },
    [`.cm-line.${KIND_CLASS}output .${VISUAL_SELECTION}`]: {
      backgroundColor: "color-mix(in srgb, var(--color-accent) 15%, transparent)",
    },
    [`.${VISUAL_SELECTION} .cm-searchMatch`]: { backgroundColor: "transparent" },
    [`.${VISUAL_CHAR}:has(.${VISUAL_LINE_END_CURSOR}) > .cm-vimCursorLayer .cm-cursor-primary`]: {
      visibility: "hidden",
    },
    [`&.cm-focused .${VISUAL_LINE_END_CURSOR}`]: {
      backgroundColor: "var(--color-accent)",
      color: "var(--color-surface)",
      borderRadius: "2px",
    },
    [`&.cm-focused .${VISUAL_LINE_END_CURSOR} *`]: {
      color: "inherit !important",
    },
    [`&.cm-focused .${VISUAL_LINE_END_CURSOR} .${VISUAL_SELECTION}`]: {
      backgroundColor: "transparent",
    },
    ".cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "var(--color-sel) !important",
    },
    ".cm-fat-cursor": {
      background: "var(--color-accent) !important",
      color: "var(--color-surface) !important",
      borderRadius: "2px",
    },
    "&:not(.cm-focused) .cm-fat-cursor": {
      background: "none !important",
      outline: "none !important",
      color: "inherit !important",
    },
    [`.${CONCEALED_CURSOR} > .cm-vimCursorLayer .cm-cursor-primary`]: {
      color: "transparent !important",
    },
    [`.${MARK_CURSOR} > .cm-vimCursorLayer .cm-cursor-primary`]: { visibility: "hidden" },
    [`.${BAR_CURSOR} > .cm-vimCursorLayer .cm-cursor-primary`]: {
      width: "2px !important",
      minWidth: "2px",
      padding: "0",
      overflow: "hidden",
      color: "transparent !important",
      backgroundColor: "var(--color-accent)",
    },
    [`&.cm-focused > .cm-scroller.${CONCEALED_CURSOR} > .cm-vimCursorLayer .cm-cursor-primary::after`]:
      {
        content: `var(${CURSOR_LETTER})`,
        position: "absolute",
        top: "0",
        left: "0",
        height: "100%",
        background: "inherit",
        borderRadius: "inherit",
        color: "var(--color-surface)",
      },
    [`.cm-line.${MENU_PLAIN}`]: {
      paddingTop: "0",
      paddingBottom: "0",
      lineHeight: "22px",
      borderRadius: "0",
      backgroundColor: "transparent",
      position: "relative",
      ...(conversation
        ? { paddingLeft: "10px", paddingRight: "0", marginLeft: "3px", marginRight: "3px" }
        : {}),
    },
    [`.cm-line.${MENU_PLAIN}.${MENU_PLAIN_LAST}`]: { paddingBottom: "12px" },
    [`.cm-line.${MENU_PLAIN}.${MENU_PLAIN_QUESTION}`]: {
      whiteSpace: "normal",
      overflow: "visible",
      textOverflow: "clip",
      paddingBottom: "4px",
    },
    [`.cm-line.${MENU_PLAIN}.${MENU_PLAIN_QUESTION}.${MENU_PLAIN_LAST}`]: { paddingBottom: "12px" },
    [`.cm-line.${MENU_PLAIN} .${MENU_PLAIN_NUMBER}`]: {
      fontFamily: "var(--font-mono)",
      fontSize: "12px",
      color: "var(--color-muted)",
    },
    [`.cm-line.${MENU_PLAIN} .${MENU_PLAIN_NAME}`]: {
      fontSize: "13px",
      textAlign: "left",
      minWidth: "0",
      overflowWrap: "anywhere",
    },
    [`.cm-line.${MENU_PLAIN} .${MENU_PLAIN_NAME}.${MENU_MAIN}`]: {
      color: "var(--color-accent)",
      fontWeight: "700",
    },
    [`.cm-line.${MENU_PLAIN} .${MENU_PLAIN_DESCRIPTION}`]: {
      fontSize: "12px",
      color: "var(--color-muted)",
    },
    [`.cm-line.${MENU_PLAIN} .${MENU_PLAIN_DESCRIPTION_BLOCK}`]: {
      display: "block",
      maxWidth: "46rem",
      whiteSpace: "normal",
      overflowWrap: "anywhere",
      boxSizing: "border-box",
    },
    [`${activeLine}.${MENU_PLAIN}.${MENU_PLAIN_CURSOR}`]: {
      backgroundColor: "var(--color-sel)",
    },
    [`${activeLine}.${MENU_PLAIN}.${MENU_PLAIN_CURSOR}::before`]: {
      content: '"›"',
      position: "absolute",
      left: conversation ? "0" : "-8px",
      top: "0",
      color: "var(--color-accent)",
      fontWeight: "700",
    },
    ".cm-vim-panel": {
      backgroundColor: "var(--color-surface)",
      borderTop: "1px solid var(--color-line)",
      fontFamily: "var(--font-mono)",
      fontSize: "12px",
    },
    ".cm-vim-panel input": { fontFamily: "var(--font-mono)" },
  });
}

const BUFFER_THEMES = new Map<string, Extension>();

export function bufferTheme(side: BufferSide, conversation = false): Extension {
  const key = `${side}:${conversation ? "conversation" : "plain"}`;
  let theme = BUFFER_THEMES.get(key);
  if (!theme) {
    theme = createBufferTheme(side, conversation);
    BUFFER_THEMES.set(key, theme);
  }
  return theme;
}

export function toneClass(tone: "wait" | "doing" | "done" | "muted"): string {
  return `${TONE_CLASS}${tone}`;
}
