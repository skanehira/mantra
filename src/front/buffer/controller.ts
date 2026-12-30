import { describeDynamicAction } from "../lib/keymap-actions";
import {
  changedTarget,
  planChange,
  type KeymapChange,
  type KeymapPlan,
} from "../components/settings/keymap-fields";
import type { ChangeDesc } from "@codemirror/state";
import { createContext, type ReactNode } from "react";
import {
  ActionRegistry,
  type ActionContext,
  type ActionDef,
  type KeymapConfig,
  type KeymapEntry,
  type SelectedQuote,
  type KeymapPort,
} from "./keymap/registry";
import { defaultLeader, normalizeKeys } from "../../shared/settings/key-notation";
import { defaultKeymap } from "./keymap/defaults";
import { resolveKeymap } from "./keymap/resolve";
import { CommandRegistry, CommandRetry, executeCommand } from "./commands";
import { PositionStore, type Jump, type SavedPosition, type ScreenMemory } from "./position-store";
import {
  RightWindow,
  rightGuide,
  type RightContext,
  type RightFileRange,
  type RightView,
} from "./right-window";
import {
  WindowManager,
  bottomRowOwner,
  type SplitActive,
  type SplitPromptState,
  type BottomRowWindow,
} from "./window-manager";
import type {
  LayoutDirection,
  LayoutNode,
  MoveEdge,
  ResizeKind,
  SplitDirection,
} from "./window-layout";
import { stepRightWidth } from "./right-width";
import { mainViews, opensMainView, parseRoute, screenMemoryKey, type Route } from "../lib/routes";
import { fileRange } from "../lib/files/scope";
import { JumpHistory } from "./jump-history";
import { imageRun, type LineInfo, type LineKind, type OpenTarget } from "./line";
import { numberedMenu, stepMenu, type OuterMenu } from "./menu";
import { findSeqLine } from "./seq-index";
import type { ClipboardPort } from "./clipboard";
import type { CompletionSpec } from "./completion-window";
import {
  closedCommandShell,
  commandShellDisconnected,
  commandShellOutputTooLong,
  commandShellRemoved,
  commandShellTargetMissing,
  commandShellUnreadable,
  transition,
  type CommandShellEvent,
  type CommandShellState,
} from "./command-shell";
import { CommandShellOutput } from "./shell-output";
import {
  decideShellRead,
  shellReadChanged,
  shellReadNotInput,
  type ShellAppendPlan,
  type ShellLimits,
  type ShellReadCurrent,
  type ShellReadTarget,
} from "./shell-read";
import type { ShellPort } from "../lib/shell/workspace";
import type {
  CommandShellInput,
  CommandShellOutput as CommandShellFrame,
  CommandShellTarget,
} from "../../shared/api/command-shell";
import { eventKey, parseKeys } from "./keymap/notation";
import type { ImeEngine } from "../ime/engine";
import { clearsMessage, type MessageOwner } from "../shell/messages";
import type { LocalNotification } from "../lib/notifications";
import type { FlashRange } from "./flash";

type KeymapSaveResult =
  | Exclude<KeymapPlan, { kind: "save" | "confirm" }>
  | (Extract<KeymapPlan, { kind: "confirm" }> & { base: KeymapConfig })
  | { kind: "saved" }
  | { kind: "cancel" }
  | { kind: "stale"; message: string };

export const NOTIFICATIONS_SIDE = "notifications";
export const SIDE_FILE = "side";
export const SCHEDULE_CONVERSATION_SIDE = "schedule-conversation";
export const scheduleConversationHost = (splitId: string): string =>
  `${splitId}:${SCHEDULE_CONVERSATION_SIDE}`;
export const SplitWindowContext = createContext<string | null>(null);
const conversationSplitViews = ["conversation", "side-file", "side-markdown-file"];
export type SideWindowControls = { close(): void; only(fromSide: boolean): void };
export function windowId(side: string): string {
  return side === "list" || side === "table" ? "main" : side;
}
export type LayoutChangeKind = "resize" | "move";

export type ShellReadHandle = {
  snapshot(): ShellReadTarget | null;
  current(): ShellReadCurrent | null;
  append(plan: ShellAppendPlan): boolean;
  focus(): void;
};
export type PastedImage = { id: string; url: string; loading?: true };
export type PromptSpec = {
  shell?: ShellLimits;
  itemId?: string;
  label: string;
  registration?: () => ReactNode;
  embedded?: true;
  target: string;
  verb: string;
  initialText?: string;
  allowEmpty?: boolean;
  emptyMessage?: string;
  scope?: string;
  draftBinding?:
    | { kind: "message" }
    | { kind: "finish"; currentText(): string }
    | { kind: "queue"; itemId: string };
  closeWithRight?: boolean;
  completion?: CompletionSpec;
  singleLine?: boolean;
  unsent?: string;
  allowChange?(text: string, edits: ChangeDesc): boolean;
  change?(text: string, edits?: ChangeDesc): void;
  quote?: string[];
  quoteHeading?: string;
  modal?: true;
  preventClose?: () => boolean;
  discardOnClose?: boolean;
  images?: number;
  pastedImages?: PastedImage[];
  stock?: boolean;
  imageTogether?: boolean;
  removeImage?(id: string): void;
  clearImages?(): void | Promise<void>;
  submit(text: string): void | boolean | Promise<void | boolean>;
  close(this: void, text: string): void;
  interrupt?(text: string): void | boolean | Promise<void | boolean>;
  interruptVerb?: string;
  escHint?: string;
  prev?(this: void, text: string): void | Promise<void>;
  prevHint?: string;
  next?(this: void, text: string): void | Promise<void>;
  paste?(images: File[]): void;
};
export function promptCloseHint(spec: Pick<PromptSpec, "discardOnClose" | "escHint">): string {
  return (
    spec.escHint ?? (spec.discardOnClose ? "閉じる (書きかけは捨てる)" : "閉じる (書きかけは残る)")
  );
}
export type PlaceOptions = {
  preserveFocus?: boolean;
  select?: boolean;
  firstCharacter?: boolean;
  returnToId?: string;
  restore?: boolean;
};
export type WindowHandle = {
  focusControl?(id: string): boolean;
  focus(): void;
  cancelVimSearch?(): void;
  lines(): LineInfo[];
  markdownLink?(): string | undefined;
  markdownImages?(): {
    urls: string[];
    index: number;
    descriptions?: (string | undefined)[];
  } | null;
  markdownDiagrams?(): { urls: string[]; index: number } | null;
  position(): SavedPosition;
  selectionLines?(): [number, number] | undefined;
  selectedQuote?(): SelectedQuote | undefined;
  place(position: SavedPosition, options?: PlaceOptions): void;
  toggleFold?(): boolean;
  markLines?(line: number): number[];
  moveCursor?(line: number): void;
  view: string;
  name: string;
  posKey: string;
  restorePosition?: boolean;
  historyKey?: string;
  url: string;
  entry?: string;
  opening?: number;
  temporary?: boolean;
  identity?: object;
  ready?(): boolean;
  contains?(target: EventTarget | null): boolean;
  scrollCursor(): void;
  holdScroll?(): () => void;
  flush?(): void;
  flash?(range: FlashRange | null): void;
  directFocus?: boolean;
  items?: ItemKeyTarget;
};
export type ItemKeyTarget = {
  acceptsKey?(this: void, token: string): boolean;
  clearPending?(): void;
  beforeOpen?(): boolean;
  visual(): boolean;
  builtin(key: string, count: number | undefined): boolean;
  escape(): void;
  exitVisual(): void;
  openField(): boolean;
  editField(): boolean;
  stepField(delta: number): boolean;
  search(query: string, direction: 1 | -1, preview: boolean): boolean;
  endSearch(): void;
};
export type BoardMarksStatus = { count: number; targetLabel: string | null };
export type ItemSearch = { query: string; direction: 1 | -1 };
export type RecordTarget = { seq: number; seqLine?: number };
export type RecordOpener = (
  seq: number,
  seqLine?: number,
) => RecordTarget | undefined | Promise<RecordTarget | undefined>;
export type Mode =
  | "NORMAL"
  | "INSERT"
  | "REPLACE"
  | "VISUAL"
  | "VISUAL LINE"
  | "VISUAL BLOCK"
  | "COMMAND"
  | "TERMINAL"
  | "IMAGE";
export type BufferSnapshot = {
  version: number;
  active: string;
  mode: Mode;
  prefix: string;
  prefixChoices: readonly KeymapEntry[];
  number: string;
  command: string | null;
  commandId: number;
  commandPrefix?: ":" | "/" | "?";
  commandOwner: string | null;
  commandFocused: boolean;
  prompt: PromptSpec | null;
  promptId: number;
  promptImage: string | null;
  confirmation: {
    text: string;
    context: ActionContext;
    choicesInText?: boolean;
    workspaceDetails?: ReactNode;
  } | null;
  confirmationOwner: string | null;
  notice: { message: string; kind: "error" | "info" } | null;
  noticeOwner: string | null;
  field?: "text" | "choice" | null;
  editingSetting?: string;
  imageModal: ImageModal | null;
  modal: FeatureModal | null;
  commandShell: CommandShellState | null;
  modalInsert: boolean;
  ime: "off" | "on" | "ascii";
  treeOpen: boolean;
  workspaceMenu?: boolean;
  workspaceMode?: "NORMAL" | "INSERT";
  splitId: string;
  layout: LayoutNode;
  splits: readonly { id: string; url: string; entry?: string; pending?: boolean }[];
  boardMarks: BoardMarksStatus | null;
  resize: "split" | "right" | null;
  rightWidth: number;
};
export type ImageModal = {
  urls: readonly string[];
  index: number;
  kind?: "diagram";
  descriptions?: readonly (string | undefined)[];
};
export type FeatureModal = {
  content: ReactNode;
  receiveKey(this: void, event: KeyboardEvent): void;
};
export type ReturnPoint = { side: string; position?: SavedPosition; line?: LineInfo };
export type FieldDraft = {
  name: string;
  text: string;
  start: number;
  end: number;
  background?: boolean;
};
export const linkViews = [
  "conversation",
  "thread",
  "stock-thread",
  "subagent",
  "markdown-file",
  "project-markdown-file",
  "side-markdown-file",
];
export type ControllerOptions = {
  shell?: ShellPort;
  shellTimers?: import("./shell-completion").ShellCompletionTimers;
  resumeField?: FieldDraft & { interaction: number };
  workspace?: { name: string; picker: ReactNode; register: () => void; moveButton?: ReactNode };
  positions?: PositionStore;
  rightViews?: ReadonlySet<string>;
  keymap?: KeymapPort;
  url?: string;
  entry?: string;
  restoringPosition?: boolean;
  newEntry?(url: string): string | undefined;
  navigate?(url: string, entry?: string, replace?: boolean): void | Promise<void>;
  replaceViewUrl?(url: string, entry?: string, splitId?: string): void;
  openTarget?(this: void, target: OpenTarget, context: ActionContext): boolean;
  openLink?(url: string): void;
  back?(): boolean;
  switchMainView?(direction: number): boolean;
  prompt?(): PromptSpec | undefined;
  clipboard?: ClipboardPort;
  openMarked?(this: void, context: ActionContext): boolean;
  notify?(message: string, kind: "error" | "info"): void;
  notifyScoped?(message: string, kind: "error" | "info", owner: MessageOwner): void;
  ime?: ImeEngine;
  notifyTab?(local: LocalNotification, content: TabNotification): void;
  sideFileRestorable?(conversationId: string, splitId: string): boolean;
  terminalDestination?(terminalId: string): string | null;
  conversationRoot?(conversationId: string): string;
  now?(): number;
};
export type HeldKey = Pick<KeyboardEventInit, "key" | "code" | "ctrlKey" | "shiftKey" | "altKey">;
export type KeyHold = { end(deliver: boolean): void; take(): HeldKey[]; waiting(): boolean };
type KeyOrigin = { point: ReturnPoint; ready: () => void };
export type KeyDelivery = {
  deliver(key: HeldKey): void;
  focusInField(): boolean;
  afterRender(run: () => void): void;
};
type KeyFocus = "nowhere" | "rebuilt-without-lines" | "elsewhere";
function holdsKey(switching: boolean, held: boolean, focus: KeyFocus): boolean {
  return held || (switching && focus !== "elsewhere");
}
const HOLD_LIMIT_MS = 1000;
const DIAGRAM_STEP = 64;
const TYPING_MODES: readonly Mode[] = ["INSERT", "COMMAND", "TERMINAL"];
function initialActive(active: string | undefined, right: boolean, treeOpen: boolean): string {
  if (active === "right") return right ? "right" : "main";
  if (active === "tree") return treeOpen ? "tree" : "main";
  if (active === "side" || active === "main") return active;
  return "main";
}
const hasLines = (handle: WindowHandle) => handle.ready?.() !== false;
const heldKey = (event: KeyboardEvent): HeldKey => ({
  key: event.key,
  code: event.code,
  ctrlKey: event.ctrlKey,
  shiftKey: event.shiftKey,
  altKey: event.altKey,
});
const passesThrough = (event: KeyboardEvent) =>
  event.metaKey || event.isComposing || ["Shift", "Control", "Alt"].includes(event.key);
export type TabNotification = {
  title: string;
  body: string;
  level: "info" | "error";
  url: string | null;
};
type ActionInterceptor = {
  menuTarget?: string;
  views: readonly string[];
  splitId?: string;
  run(context: ActionContext): boolean | Promise<boolean>;
};
type WindowRegistration = { handle: WindowHandle; initialized: boolean };
type SavedWindowState = {
  active: string;
  mode: Mode;
  prefix: string;
  prefixChoices: readonly KeymapEntry[];
  number: string;
  prompt: PromptSpec | null;
  promptId: number;
  promptImage: string | null;
  promptDraft: string;
  promptOrigin: string;
};
type ScheduleConversationScope = {
  active: "schedule-conversation" | "prompt";
  mode: Mode;
  prefix: string;
  prefixChoices: readonly KeymapEntry[];
  number: string;
  prompt: PromptSpec | null;
  promptId: number;
  promptImage: string | null;
  promptDraft: string;
  promptOrigin: string;
};
export type OuterButton = { open(this: void): void | Promise<void> };
type OuterMenuRegistration = { view: string; menu: () => OuterMenu<OuterButton> };
const noOuterMenu: OuterMenu<OuterButton> = { before: [], after: [] };
type PendingJump = {
  opening: number;
  jump: Jump;
  target?: object;
  interaction: number;
  splitId: string;
};
type Switching = { started: number; windows: ReadonlyMap<string, WindowRegistration> };
type KeyWait = { delivered: number };

const composing = "入力欄と検索欄の日本語入力 (読みの入力中、変換中)";
const converting = "入力欄と検索欄の日本語入力 (変換中)";
const imeActions: [string, string, string][] = [
  ["prompt.ime.toggle", "日本語入力のオンとオフを切り替える", "入力欄 (Insert)・検索欄"],
  ["prompt.ime.ascii", "ASCII モードに入る・出る", "入力欄と検索欄の日本語入力 (日本語入力がオン)"],
  ["prompt.ime.convert", "変換を始める。変換中は次の候補を選ぶ", composing],
  ["prompt.ime.commit", "確定する", composing],
  ["prompt.ime.cancel", "変換中は読みに戻す。読みの入力中は未確定の文字を捨てる", composing],
  ...(
    [
      ["prompt.ime.next", "次の候補を選ぶ"],
      ["prompt.ime.prev", "前の候補を選ぶ"],
    ] as const
  ).map(([name, label]): [string, string, string] => [
    name,
    label,
    "入力欄と検索欄の日本語入力 (変換中、自動の候補が出ている読みの入力中)",
  ]),
  [
    "prompt.ime.completion.cancel",
    "未確定の文字を捨て、欄に残る",
    "入力欄と検索欄の日本語入力 (自動の候補を選んでいる読みの入力中)",
  ],
  ["prompt.ime.segment.next", "注目する文節を右へ移す", converting],
  ["prompt.ime.segment.prev", "注目する文節を左へ移す", converting],
  ["prompt.ime.expand", "注目する文節を伸ばす", converting],
  ["prompt.ime.shrink", "注目する文節を縮める", converting],
  ["prompt.ime.katakana", "カタカナで確定する", composing],
  ["prompt.ime.alphabet", "打ったローマ字を英字のまま確定する", composing],
  ["prompt.ime.backspace", "読みの末尾を 1 文字消す", composing],
  ["prompt.ime.clear", "未確定の文字をすべて捨てる", composing],
];

export class BufferController {
  readonly actions = new ActionRegistry(describeDynamicAction, () => this.activeSplitScope());
  readonly commands = new CommandRegistry(() => this.activeSplitScope());
  readonly positions: PositionStore;
  readonly right: RightWindow;
  readonly jumps: JumpHistory;
  readonly options: ControllerOptions;
  readonly splitWindows: WindowManager;
  rightClosed = false;
  private lastRightContext: RightContext | null = null;
  private state: BufferSnapshot;
  private listeners = new Set<() => void>();
  private windows = new Map<string, WindowRegistration>();
  private scheduleScopes = new Map<string, ScheduleConversationScope>();
  private scheduleConversations = new Map<string, string>();
  private pageWindowStates = new Map<string, SavedWindowState>();
  private scheduleFocused: string | null = null;
  private schedulePromptRenderers = new Map<string, (spec: PromptSpec) => ReactNode>();
  private boardMarks = new Map<string, BoardMarksStatus>();
  private splitPrompts = new Map<string, () => PromptSpec | undefined>();
  private promptUpdates = new Map<string, (text: string, cursorToEnd?: boolean) => void>();
  private promptFocuses = new Map<string, (insert: boolean) => void>();
  private promptImagesFocuses = new Map<string, () => void>();
  private promptLabels = new Map<string, () => void>();
  private promptFlushes = new Map<string, () => void>();
  private settingsViews = new Map<
    string,
    { tab: "global" | "project"; projectId: string | null }
  >();
  private splitRevisionValue = 0;
  private shellVersion = 0;
  private rowMetrics: { row: number; tree: number } | null = null;
  private layoutResize: ((change: () => void, kind: LayoutChangeKind) => void) | null = null;
  private pendingScreen: { key: string; splitId: string } | null = null;
  private deferRestore = false;
  private splitOpenings = new Map<string, number>();
  private sideControls = new Map<string, SideWindowControls>();
  private lastConversationSide = "main";
  private configured: KeymapConfig = { version: 1, entries: [] };
  private bindings = resolveKeymap(defaultKeymap, []);
  private visualActions = this.visualActionNames();
  private visualActionNames() {
    return new Set(
      [...defaultKeymap, ...this.configured.entries].flatMap(({ context, to }) =>
        context === "visual" && to && "action" in to ? [to.action] : [],
      ),
    );
  }
  private inputWindow?: WindowHandle;
  private inputResets = new Set<() => void>();
  onInputReset(listener: () => void): () => void {
    this.inputResets.add(listener);
    return () => {
      this.inputResets.delete(listener);
    };
  }
  private resetInput(): void {
    this.numberedLines = undefined;
    this.state = { ...this.state, prefix: "", prefixChoices: [], number: "" };
    this.windows.forEach(({ handle }) => handle.items?.clearPending?.());
    this.inputResets.forEach((reset) => reset());
  }
  private keymapListeners = new Set<() => void>();
  onKeymapChange(listener: () => void): () => void {
    this.keymapListeners.add(listener);
    return () => {
      this.keymapListeners.delete(listener);
    };
  }
  get leader(): string {
    return normalizeKeys(this.configured.leader ?? defaultLeader);
  }
  private keymapVersion = 0;
  private keymapLoaded = false;
  private keymapWrite = Promise.resolve();
  private waitingCommands = new Set<(before: KeymapConfig, after: KeymapConfig) => void>();
  private confirmed: (() => void | Promise<void>) | undefined;
  private interceptors = new Map<string, Set<ActionInterceptor>>();
  private windowPrompts = new Map<string, () => PromptSpec | undefined>();
  private recordOpeners = new Map<string, RecordOpener>();
  private unfoldedLineSources = new Map<string, () => readonly LineInfo[]>();
  private pending = new Map<string, number>();
  private outerMenus = new Map<string, OuterMenuRegistration>();
  private commandRevision = 0;
  private commandText = "";
  private readonly pausedCommands = new Map<string, string>();
  private keymapInputRevision = 0;
  private keymapConfirmation?: () => void;
  private commandRetry: { input: string; run: () => Promise<void> } | null = null;
  private itemSearch: {
    side: string;
    direction: 1 | -1;
    owner?: ItemKeyTarget;
    splitId?: string;
  } | null = null;
  private commandFocus: (() => void) | null = null;
  private contextSplits = new WeakMap<ActionContext, string>();
  lastSearch: ItemSearch | null = null;
  private commandOrigin = "main";
  private promptOrigin = "main";
  private rightUnavailable = false;
  private promptDraft = "";
  private shellReads = new Map<string, ShellReadHandle>();
  private commandShellRead: { handle: ShellReadHandle; started: ShellReadTarget } | null = null;
  private commandSplitId: string | null = null;
  private commandShellRevision = 0;
  private commandShellConnection: {
    send: (frame: CommandShellInput) => void;
    close: () => void;
  } | null = null;
  private commandShellConnectionSent = false;
  private commandShellFilter: CommandShellOutput | null = null;
  private commandShellOrigin = "main";
  private commandShellScroller: {
    line(delta: 1 | -1): void;
    page(delta: 1 | -1): void;
    edge(which: "home" | "end"): void;
  } | null = null;
  private outputWindowForActive(active: string): string {
    return bottomRowOwner({
      window: active as BottomRowWindow,
      splitId: this.splitWindows.focused,
      promptFromRight: this.promptOrigin === "right",
      rightOpen: !this.rightClosed,
    });
  }
  private outputWindowForContext(context: ActionContext): string {
    return bottomRowOwner({
      window: context.window as BottomRowWindow,
      splitId: this.contextSplits.get(context) ?? this.splitWindows.focused,
      promptFromRight: this.promptOrigin === "right",
      rightOpen: !this.rightClosed,
    });
  }
  registerCommandFocus(focus: () => void): () => void {
    this.commandFocus = focus;
    return () => {
      if (this.commandFocus === focus) this.commandFocus = null;
    };
  }
  private focusCommandLine(active?: string): void {
    if (this.state.command === null) return;
    this.update({
      ...(active === undefined ? {} : { active }),
      commandFocused: true,
      mode: "COMMAND",
    });
    this.commandFocus?.();
  }
  private commandOwnedBy(side: string): boolean {
    if (this.state.command === null) return false;
    const owner = this.state.commandOwner;
    if (side === "right") return owner === "right";
    if (side === "tree") return false;
    if (side === "prompt") {
      const promptOwner =
        this.promptOrigin === "right" && !this.rightClosed ? "right" : this.splitWindows.focused;
      return owner === promptOwner;
    }
    return owner === this.splitWindows.focused;
  }
  clearCommandFocus(): void {
    if (!this.state.commandFocused) return;
    this.update({ commandFocused: false, mode: this.splitWindows.current().mode });
  }
  syncCommandFocus(): void {
    if (this.state.command === null) return;
    const owner = this.state.commandOwner;
    if (owner === "right") {
      if (!this.rightClosed) this.focus("right");
      return;
    }
    if (owner === null || !this.splitWindows.has(owner)) return;
    if (owner !== this.splitWindows.focused) {
      this.focusSplit(owner);
      return;
    }
    this.focusCommandLine();
  }
  commandOwnsWindow(side: string, splitId?: string | null): boolean {
    if (this.state.command === null) return false;
    if (splitId !== null && splitId !== undefined && (side === "main" || side === "side"))
      return this.state.commandOwner === splitId;
    return this.commandOwnedBy(side);
  }
  private closeRightRow(restoreFocus = this.state.commandFocused): void {
    if (this.state.command !== null && this.state.commandOwner === "right")
      this.closeCommand(restoreFocus);
    if (this.state.confirmation && this.state.confirmationOwner === "right")
      this.dismissConfirmation();
    if (this.state.notice && this.state.noticeOwner === "right") this.update({ notice: null });
  }
  private closeRowsForSplit(splitId: string, right = false): void {
    if (this.state.command !== null && this.state.commandOwner === splitId)
      this.closeCommand(false);
    if (this.state.notice && this.state.noticeOwner === splitId) this.update({ notice: null });
    if (this.state.confirmation && this.state.confirmationOwner === splitId)
      this.dismissConfirmation();
    if (right) this.closeRightRow(false);
  }
  private closeCommandOnScreenChange(splitId: string): void {
    if (this.state.command !== null && this.state.commandOwner === splitId)
      this.closeCommand(false);
    this.closeRightRow(false);
  }
  private rightDisplay(): string {
    return JSON.stringify({ current: this.right.current, state: this.right.state() });
  }
  registerShellRead(handle: ShellReadHandle, splitId = this.splitWindows.focused) {
    this.shellReads.set(splitId, handle);
    return () => {
      if (this.shellReads.get(splitId) === handle) this.shellReads.delete(splitId);
    };
  }
  private opening = 0;
  private readonly leaving = new Set<() => void>();
  private interaction = 0;
  private restoration: PendingJump | null = null;
  private imageReturn: ReturnPoint | null = null;
  private modalScroller: { element: HTMLElement; verticalOnly: boolean } | null = null;
  private modalReturn: ReturnPoint | null = null;
  private treeResize: ((change: () => void) => void) | null = null;
  private switching: Switching | null = null;
  private held: HeldKey[] = [];
  private heldOrigin: KeyOrigin | null = null;
  private deliveringKeys = false;
  private waiting: KeyWait | null = null;
  private readonly keyHolds = new Set<{ escape?: () => void }>();
  private operations: Promise<void>[] = [];
  private keyDelivery: KeyDelivery | null = null;
  constructor(options: ControllerOptions = {}) {
    this.options = { ...options };
    this.positions = options.positions ?? new PositionStore();
    const initialScreen = screenMemoryKey(options.url ?? "/");
    this.positions.adoptLegacyScreen(initialScreen);
    this.splitWindows = WindowManager.restore(this.positions.windowLayout(), {
      url: options.url ?? "/",
      ...(options.entry === undefined ? {} : { entry: options.entry }),
    });
    const legacyLayout = this.positions.windowLayout() === undefined;
    const restored = this.splitWindows.openInitial(options.url ?? "/", options.entry);
    if (restored.reset) this.positions.setWindowLayout(this.splitWindows.save());
    if (legacyLayout) {
      const jumps = this.positions.jumps();
      if (jumps.some((jump) => jump.splitId === undefined))
        this.positions.setJumps(
          jumps.map((jump) =>
            jump.splitId === undefined ? { ...jump, splitId: this.splitWindows.focused } : jump,
          ),
        );
    }
    const activeSplit = this.splitWindows.current();
    this.options.url = activeSplit.url;
    this.options.entry = activeSplit.entry;
    const memory = this.positions.screen(initialScreen);
    const savedRight = this.positions.right();
    this.right = new RightWindow(savedRight ?? { current: null, stack: [] }, options.rightViews);
    this.jumps = new JumpHistory(this.positions);
    const treeOpen = this.positions.treeOpen();
    const active = initialActive(memory?.active, !!this.right.current, treeOpen);
    this.splitWindows.setActive(activeSplit.id, active as SplitActive);
    this.state = {
      version: 0,
      active,
      mode: "NORMAL",
      prefix: "",
      prefixChoices: [],
      number: "",
      command: null,
      commandId: 0,
      commandOwner: null,
      commandFocused: false,
      prompt: null,
      promptId: 0,
      promptImage: null,
      confirmation: null,
      confirmationOwner: null,
      notice: null,
      noticeOwner: null,
      imageModal: null,
      modal: null,
      commandShell: null,
      modalInsert: false,
      ime: "off",
      treeOpen,
      splitId: activeSplit.id,
      layout: this.splitWindows.layout,
      splits: this.splitSnapshot(),
      boardMarks: null,
      resize: null,
      rightWidth: this.positions.rightWidth(),
    };
    this.lastRightContext = {
      conversation: this.activeConversation(),
      fileRange: this.activeFileRange(),
    };
    if (
      this.right.follow(this.lastRightContext) ||
      JSON.stringify(savedRight ?? { current: null, stack: [] }) !==
        JSON.stringify(this.right.state())
    ) {
      this.positions.setRight(this.right.state());
    }
    this.actions.register({
      name: "link.open",
      label: "カーソルの下のリンクを開く",
      group: "開く・戻る",
      where: "会話・スレッド・サブエージェント・Markdown ファイル",
      views: linkViews,
      run: ({ window, selection }) => {
        if (selection) return;
        const url = this.window(window)?.markdownLink?.();
        if (url) this.options.openLink?.(url);
      },
    });
    this.actions.register({
      name: "question.image.open",
      label: "質問と選択肢の画像を開く",
      group: "開く・戻る",
      where: "質問と選択肢の行",
      views: ["conversation", "stock-thread"],
      run: ({ window }) => {
        this.currentLine(window)?.openQuestionImages?.();
      },
    });
    const builtins: [string, string, string, () => void][] = [
      ["open", "開く・実行する", "開く・戻る", () => this.open()],
      ["back", "戻る", "開く・戻る", () => this.back()],
      [
        "view.prev",
        "前の表示",
        "開く・戻る",
        () => {
          if (this.state.active === "main" && this.options.switchMainView?.(-1)) return;
          if (this.state.active === "right") this.previousRight();
        },
      ],
      [
        "jump.back",
        "ジャンプを戻る",
        "開く・戻る",
        () => {
          void this.jumpBack();
        },
      ],
      [
        "right.close",
        "右を閉じる",
        "ウィンドウ",
        () => (this.closeSideFile() ? undefined : this.closeRight()),
      ],
      ["tree.toggle", "ツリーを開く・閉じる", "ウィンドウ", () => this.toggleTree()],
      ["cmdline", "コマンド", "そのほか", () => this.openCommand()],
      [
        "prompt.open",
        "入力欄を開く",
        "会話",
        () => {
          const line = this.currentLine();
          if (line?.kind === "field") {
            this.window(this.state.active)?.items?.editField();
            return;
          }
          if (line?.editLabel && line.action) return this.run(line.action);
          const prompt = this.windowPrompts.get(this.context().view);
          const splitPrompt = this.splitPrompts.get(this.promptHostKey());
          const spec = prompt ? prompt() : splitPrompt ? splitPrompt() : this.options.prompt?.();
          if (spec) this.openPrompt(spec);
        },
      ],
      ["win.left", "左へ移る (分割ウィンドウかウィンドウ)", "ウィンドウ", () => this.move(-1)],
      ["win.right", "右へ移る (分割ウィンドウかウィンドウ)", "ウィンドウ", () => this.move(1)],
      ["win.down", "下の分割ウィンドウか入力欄へ移る", "ウィンドウ", () => this.moveDown()],
      ["win.up", "上の分割ウィンドウか主のウィンドウへ移る", "ウィンドウ", () => this.moveUp()],
      ["win.close", "操作中のウィンドウを閉じる", "ウィンドウ", () => this.closeActiveWindow()],
      ["terminal.normal", "Normal モードへ戻る", "そのほか", () => this.update({ mode: "NORMAL" })],
      ["field.increment", "値の欄の数を増やす・次の選択肢", "そのほか", () => this.stepField(1)],
      ["field.decrement", "値の欄の数を減らす・前の選択肢", "そのほか", () => this.stepField(-1)],
    ];
    for (const [name, label, direction] of [
      ["menu.prev", "並びの左のボタンへ", -1],
      ["menu.next", "並びの右のボタンへ", 1],
    ] as const)
      this.actions.register({
        name,
        label,
        group: "そのほか",
        where: "メニューの行",
        lines: ["menu"],
        run: () => this.stepMenu(direction),
      });
    for (const [name, label, direction] of [
      ["image.row.prev", "画像の並びの左の画像を選ぶ", -1],
      ["image.row.next", "画像の並びの右の画像を選ぶ", 1],
    ] as const)
      this.actions.register({
        name,
        label,
        group: "会話",
        where: "画像の行",
        lines: ["image"],
        run: () => this.stepImageRow(direction),
      });
    for (const [name, label, group, run] of builtins)
      this.actions.register({
        name,
        label,
        group: group as "開く・戻る" | "ウィンドウ" | "会話" | "そのほか",
        where: name.startsWith("field.") ? "設定と部品のウィンドウの値の欄" : "共通",
        fromPrompt: name.startsWith("win.") || name === "cmdline",
        run,
      });
    this.actions.register({
      name: "win.only",
      label: "会話の横のファイルを閉じる (横のファイルでは画面いっぱいに開く)",
      group: "ウィンドウ",
      where: "会話、会話の横のファイル",
      fromPrompt: true,
      views: conversationSplitViews,
      run: () => this.focusedSideControls()?.only(this.state.active === SIDE_FILE),
    });
    const windowActions: [string, string, string, () => void][] = [
      [
        "win.resize",
        "ウィンドウの大きさを変えるモードに入る",
        "分割ウィンドウ・右のウィンドウ",
        () => this.enterResize(),
      ],
      ["win.resize.narrow", "幅を狭める", "リサイズモード", () => this.resizeWindow("narrow")],
      ["win.resize.widen", "幅を広げる", "リサイズモード", () => this.resizeWindow("widen")],
      ["win.resize.shorter", "高さを狭める", "リサイズモード", () => this.resizeWindow("shorter")],
      ["win.resize.taller", "高さを広げる", "リサイズモード", () => this.resizeWindow("taller")],
      ["win.resize.leave", "リサイズモードを終わる", "リサイズモード", () => this.leaveResize()],
      [
        "win.move.left",
        "操作中の分割ウィンドウを画面の左端へ移す",
        "分割ウィンドウ・入力欄",
        () => this.moveSplitWindow("left"),
      ],
      [
        "win.move.right",
        "操作中の分割ウィンドウを画面の右端へ移す",
        "分割ウィンドウ・入力欄",
        () => this.moveSplitWindow("right"),
      ],
      [
        "win.move.up",
        "操作中の分割ウィンドウを画面の上端へ移す",
        "分割ウィンドウ・入力欄",
        () => this.moveSplitWindow("up"),
      ],
      [
        "win.move.down",
        "操作中の分割ウィンドウを画面の下端へ移す",
        "分割ウィンドウ・入力欄",
        () => this.moveSplitWindow("down"),
      ],
    ];
    for (const [name, label, where, run] of windowActions)
      this.actions.register({
        name,
        label,
        group: "ウィンドウ",
        where,
        fromPrompt: true,
        run,
      });
    const promptActions: [string, string, string, (() => unknown) | undefined][] = [
      [
        "prompt.submit",
        "送る",
        "入力欄 (Normal。開いた機能が改行を入れない欄にしたときは Insert も)",
        () => this.submitPrompt(this.promptDraft),
      ],
      [
        "prompt.interrupt",
        "すぐ送る",
        "入力欄 (Insert、Normal)",
        () => this.submitPrompt(this.promptDraft, true),
      ],
      [
        "prompt.prev",
        "前の項目を入力欄に出す",
        "入力欄 (Insert、Normal。カーソルが先頭の行にあるとき)",
        () => this.movePrompt("prev"),
      ],
      [
        "prompt.next",
        "次の項目を入力欄に出す",
        "入力欄 (Insert、Normal。カーソルが末尾の行にあるとき)",
        () => this.movePrompt("next"),
      ],
      ...(
        [
          ["prompt.completion.next", "次の候補を選ぶ"],
          ["prompt.completion.prev", "前の候補を選ぶ"],
          ["prompt.completion.accept", "選んでいる候補を入れる"],
          ["prompt.completion.close", "補完のウィンドウを閉じる"],
        ] as const
      ).map(([name, label]): [string, string, string, undefined] => [
        name,
        label,
        name === "prompt.completion.close"
          ? "入力欄と本文の全体の語の欄の補完 (案内だけのときも含む)"
          : "入力欄と本文の全体の語の欄の補完 (候補が 1 件以上並んでいるとき)",
        undefined,
      ]),
      ...imeActions.map(([name, label, where]): [string, string, string, undefined] => [
        name,
        label,
        where,
        undefined,
      ]),
    ];
    for (const [name, label, where, run] of promptActions)
      this.actions.register({
        name,
        label,
        group: "会話",
        where,
        run: async () => {
          if (!this.state.prompt || !run) this.notify("入力欄で使うキーです", "error");
          else await run();
        },
      });
    const imageActions: [string, string, () => void][] = [
      ["prompt.image.prev", "左の画像を選ぶ", () => this.selectPromptImage(-1)],
      ["prompt.image.next", "右の画像を選ぶ", () => this.selectPromptImage(1)],
      [
        "prompt.image.delete",
        "選んだ画像を外す",
        () => {
          if (this.state.promptImage !== null)
            this.state.prompt?.removeImage?.(this.state.promptImage);
        },
      ],
      [
        "prompt.image.open",
        "選んだ画像をモーダルに出す",
        () => {
          const images = this.state.prompt?.pastedImages ?? [];
          const index = images.findIndex(({ id }) => id === this.state.promptImage);
          if (index >= 0)
            this.openImageModal(
              images.map(({ url }) => url),
              index,
            );
        },
      ],
      ["prompt.image.leave", "本文の Normal へ戻る", () => this.focus("prompt")],
      ["prompt.image.insert", "本文の Insert へ戻る", () => this.focus("prompt", true)],
    ];
    for (const [name, label, run] of imageActions)
      this.actions.register({
        name,
        label,
        group: "会話",
        where: "入力欄の画像の段",
        fromPrompt: true,
        run: () => {
          if (this.state.promptImage !== null) run();
        },
      });
    this.actions.register({
      name: "prompt.image.focus",
      label: "画像の段へ移る",
      group: "会話",
      where: "入力欄 (Normal)",
      fromPrompt: true,
      run: () => {
        if (this.state.active === "prompt" && this.state.promptImage === null)
          this.enterPromptImages();
      },
    });
    const modalActions: [string, string, () => void][] = [
      ["image.next", "次の画像か図を出す", () => this.stepImage(1)],
      ["image.prev", "前の画像か図を出す", () => this.stepImage(-1)],
      ["image.down", "スクロールできる図を下へ動かす", () => this.scrollModal(0, DIAGRAM_STEP)],
      ["image.up", "スクロールできる図を上へ動かす", () => this.scrollModal(0, -DIAGRAM_STEP)],
      ["image.left", "スクロールできる図を左へ動かす", () => this.scrollModal(-DIAGRAM_STEP, 0)],
      ["image.right", "スクロールできる図を右へ動かす", () => this.scrollModal(DIAGRAM_STEP, 0)],
      ["image.close", "画像のモーダルを閉じる", () => this.closeImageModal()],
    ];
    for (const [name, label, run] of modalActions)
      this.actions.register({
        name,
        label,
        group: "会話",
        where: "画像のモーダル",
        fromPrompt: true,
        run: () => {
          if (this.state.imageModal) run();
        },
      });
    this.actions.subscribe(() => {
      this.rebuildKeymap();
      this.update({});
    });
  }
  snapshot = (): BufferSnapshot => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  splitSnapshot(): readonly { id: string; url: string; entry?: string; pending?: boolean }[] {
    return this.splitWindows.splits().map((split) => ({
      id: split.id,
      url: split.url,
      ...(split.entry === undefined ? {} : { entry: split.entry }),
      ...(this.splitWindows.isPending(split.id) ? { pending: true } : {}),
    }));
  }
  private shellCache: {
    version: number;
    splitId: string;
    layout: LayoutNode;
    splits: readonly { id: string; url: string; entry?: string; pending?: boolean }[];
  } | null = null;
  splitShell = (): {
    splitId: string;
    layout: LayoutNode;
    splits: readonly { id: string; url: string; entry?: string; pending?: boolean }[];
  } => {
    const previous = this.shellCache;
    if (previous && previous.version === this.shellVersion) return previous;
    this.shellCache = {
      version: this.shellVersion,
      splitId: this.splitWindows.focused,
      layout: this.splitWindows.layout,
      splits: this.splitSnapshot(),
    };
    return this.shellCache;
  };
  splitRevision(): number {
    return this.splitRevisionValue;
  }
  private splitModeActive(active: string): boolean {
    return active === "main" || active === "side" || active === "right" || active === "prompt";
  }
  private syncSplitRuntime(previous: BufferSnapshot, next: BufferSnapshot): void {
    const splitId = this.splitWindows.focused;
    this.splitWindows.setActive(splitId, this.memoryActive(next.active) as SplitActive);
    if (!next.commandFocused && this.splitModeActive(next.active))
      this.splitWindows.setMode(splitId, next.mode);
    if (previous.prompt !== next.prompt) {
      if (next.prompt === null) this.splitWindows.closePrompt(splitId);
      else
        this.splitWindows.openPrompt(splitId, {
          spec: next.prompt,
          promptId: next.promptId,
          draft: this.promptDraft,
          image: next.promptImage,
          origin: this.promptOrigin,
        });
    } else if (previous.promptImage !== next.promptImage) {
      this.splitWindows.setPromptImage(splitId, next.promptImage);
    }
  }
  private storedActiveFrom(active: string): string {
    return active === "main" || active === SIDE_FILE || active === "right" || active === "tree"
      ? active
      : "main";
  }
  private memoryActive(active: string): string {
    if (active !== "prompt") return this.storedActiveFrom(active);
    const origin = this.promptOrigin;
    return origin === "main" || origin === SIDE_FILE || origin === "right" ? origin : "main";
  }
  update(patch: Partial<BufferSnapshot>, recordUser = true): void {
    if (patch.active === "main" || patch.active === SIDE_FILE)
      this.lastConversationSide = patch.active;
    const previous = this.state;
    const before = previous.commandFocused ? "command" : previous.active;
    const leavesPromptImages =
      patch.active !== undefined && patch.active !== "prompt" && this.state.promptImage !== null;
    const hasNotice = Object.prototype.hasOwnProperty.call(patch, "notice");
    const noticeOwner = hasNotice
      ? patch.notice === null
        ? null
        : (patch.noticeOwner ?? this.outputWindowForActive(patch.active ?? this.state.active))
      : this.state.noticeOwner;
    const next: BufferSnapshot = {
      ...this.state,
      ...(leavesPromptImages
        ? { promptImage: null, ...(this.state.mode === "IMAGE" ? { mode: "NORMAL" } : {}) }
        : {}),
      ...patch,
      noticeOwner,
      splitId: this.splitWindows.focused,
      layout: this.splitWindows.layout,
      splits: this.splitSnapshot(),
      boardMarks: this.boardMarks.get(`${this.splitWindows.focused}:main`) ?? null,
      rightWidth: this.positions.rightWidth(),
      version: this.state.version + 1,
    };
    const overlayOpened =
      (previous.command === null && next.command !== null) ||
      (previous.confirmation === null && next.confirmation !== null) ||
      (previous.modal === null && next.modal !== null) ||
      (previous.imageModal === null && next.imageModal !== null) ||
      (previous.commandShell === null && next.commandShell !== null);
    if (previous.resize !== null && (overlayOpened || next.active !== previous.active))
      next.resize = null;
    this.state = next;
    if (this.scheduleFocused !== null) {
      const scope = this.ensureScheduleScope(this.scheduleFocused);
      scope.active = next.active === "prompt" ? "prompt" : SCHEDULE_CONVERSATION_SIDE;
      scope.mode = next.mode;
      scope.prefix = next.prefix;
      scope.prefixChoices = next.prefixChoices;
      scope.number = next.number;
      scope.prompt = next.prompt;
      scope.promptId = next.promptId;
      scope.promptImage = next.promptImage;
      scope.promptDraft = this.promptDraft;
      scope.promptOrigin = this.promptOrigin;
    } else {
      this.syncSplitRuntime(previous, this.state);
    }
    const after = this.state.commandFocused ? "command" : this.state.active;
    if (!previous.number && this.state.number)
      this.numberedLines = this.busy(after) ? [] : this.window(after)?.lines();
    if (!this.state.number) this.numberedLines = undefined;
    if (recordUser && before !== after) this.recordInteraction();
    const handle = this.windowCanTakeFocus() ? this.window(after) : undefined;
    const prior = this.inputWindow;
    if (handle || before !== after) this.inputWindow = handle;
    const replaced =
      handle &&
      prior &&
      ((handle.identity ?? handle) !== (prior.identity ?? prior) || handle.view !== prior.view);
    if (
      before !== after ||
      (previous.field ?? null) !== (this.state.field ?? null) ||
      previous.promptImage !== this.state.promptImage ||
      previous.imageModal !== this.state.imageModal ||
      previous.modal !== this.state.modal ||
      (previous.commandShell === null) !== (this.state.commandShell === null) ||
      (previous.active === "prompt" && previous.prompt !== null && !this.state.prompt)
    ) {
      this.changeKeymapInput();
      this.resetInput();
    } else if (replaced || previous.confirmation !== this.state.confirmation) {
      if (replaced && !this.keymapConfirmation) this.changeKeymapInput();
      this.resetInput();
    } else if (previous.mode !== this.state.mode || previous.promptId !== this.state.promptId) {
      this.changeKeymapInput();
    }
    this.listeners.forEach((listener) => listener());
    this.queueDelivery();
  }
  recordInteraction = (): void => {
    this.interaction += 1;
  };
  interactionRevision(): number {
    return this.interaction;
  }
  entries(): KeymapEntry[] {
    return this.bindings;
  }
  get savedEntries(): readonly KeymapEntry[] {
    return this.configured.entries;
  }
  bindingSnapshot = (): KeymapEntry[] => this.bindings;
  completionAction(keys: string): string | undefined {
    return this.contextAction("prompt-completion", keys);
  }
  imeAction(keys: string): string | undefined {
    return this.contextAction("prompt-ime", keys);
  }
  contextAction(context: KeymapEntry["context"], keys: string): string | undefined {
    const entry = this.bindings.find(
      (binding) => binding.context === context && binding.keys === keys,
    );
    return entry?.to && "action" in entry.to ? entry.to.action : undefined;
  }
  private interceptorMatches(interceptor: ActionInterceptor, view: string): boolean {
    return (
      interceptor.views.includes(view) &&
      (interceptor.splitId === undefined || interceptor.splitId === this.splitWindows.focused)
    );
  }
  private menuTarget(name: string, view: string): string | undefined {
    const interceptor = [...(this.interceptors.get(name) ?? [])].find((item) =>
      this.interceptorMatches(item, view),
    );
    if (interceptor) return interceptor.menuTarget;
    const action = this.actions.get(name);
    if (!action?.views || action.views.includes(view)) return action?.menuTarget;
  }
  private numberedLines?: LineInfo[];
  private prefixTargets = new Set<string>();
  private prefixView = "";
  private currentMenu(line: LineInfo | undefined, view: string, side: string): boolean {
    const target = line?.menuTarget;
    if (target && (!line.action || target !== this.menuTarget(line.action, view))) return false;
    if (!this.numberedLines) return true;
    const numbered = numberedMenu(
      this.numberedLines,
      Number(this.state.number),
      this.outerMenu(side, view),
    );
    return (numbered && "line" in numbered ? numbered.line.menuTarget : undefined) === target;
  }
  registerOuterMenu(side: string, view: string, menu: () => OuterMenu<OuterButton>): () => void {
    const registration = { view, menu };
    this.outerMenus.set(side, registration);
    return () => {
      if (this.outerMenus.get(side) === registration) this.outerMenus.delete(side);
    };
  }
  private outerMenu(side: string, view: string | undefined): OuterMenu<OuterButton> {
    const registration = this.outerMenus.get(side);
    return registration && registration.view === view ? registration.menu() : noOuterMenu;
  }
  pressOuter(side: string, button: OuterButton): void {
    if (!this.window(side) || this.busy(side) || this.state.confirmation) return;
    this.focusFromPointer(side);
    this.runOuter(side, button);
  }
  private runOuter(side: string, button: OuterButton): void {
    void this.track(
      this.runMenu(side, () =>
        Promise.resolve()
          .then(button.open)
          .catch((error: unknown) => {
            this.notify(error instanceof Error ? error.message : "開けませんでした", "error");
          }),
      ),
    );
  }
  private bindingTarget(view: string, entry: KeymapEntry): string | undefined {
    const { to } = entry;
    let target: string | undefined;
    if (to && "action" in to) {
      if (to.action === "open") {
        if (this.busy(this.state.active)) return;
        const handle = this.window(this.state.active);
        const numbered =
          handle && this.state.number
            ? numberedMenu(
                handle.lines(),
                Number(this.state.number),
                this.outerMenu(this.state.active, handle.view),
              )
            : undefined;
        const line =
          numbered === undefined
            ? this.currentLine()
            : numbered && "line" in numbered
              ? numbered.line
              : undefined;
        if (!this.currentMenu(line, view, this.state.active)) return;
        target = line?.menuTarget;
      } else {
        target = this.menuTarget(to.action, view);
        if (
          target &&
          (this.busy(this.state.active) ||
            !this.windowLines().some((line) => line.menuTarget === target))
        )
          return;
      }
    }
    return JSON.stringify([view, entry.context, entry.keys, to, target]);
  }
  private matchesTarget(view: string, item: KeymapEntry): boolean {
    const target = this.bindingTarget(view, item);
    return target !== undefined && (!this.state.prefix || this.prefixTargets.has(target));
  }
  prefixChoices(): KeymapEntry[] {
    return this.state.prefixChoices.filter((item) => {
      const { context, to } = item;
      return (
        (context === "normal" || context === "visual") &&
        to &&
        ("keys" in to || this.canRun(to.action, this.prefixView)) &&
        this.matchesTarget(this.prefixView, item)
      );
    });
  }
  waitForKey(view: string, prefix: string, prefixChoices: KeymapEntry[]): void {
    this.prefixView = view;
    this.prefixTargets = new Set(
      prefixChoices.flatMap((item) => this.bindingTarget(view, item) ?? []),
    );
    this.update({ prefix, prefixChoices });
  }
  matchInputKeys(
    context: KeymapEntry["context"],
    view: string,
    keys: string,
    prompt = false,
    lineKind?: LineKind,
  ) {
    const current = this.matchKeys(context, view, keys, prompt, lineKind);
    const matches = current.matches.filter((item) => this.matchesTarget(view, item));
    const stale =
      !matches.length &&
      (current.matches.length > 0 ||
        (!!this.state.prefix &&
          this.state.prefixChoices.some(
            (item) => item.context === context && item.keys.startsWith(keys),
          )));
    return { matches, exact: this.preferredBinding(matches, keys), stale };
  }
  matchKeys(
    context: KeymapEntry["context"],
    view: string,
    keys: string,
    prompt = false,
    lineKind?: LineKind,
  ): { matches: KeymapEntry[]; exact: KeymapEntry | undefined } {
    const lines = (entry: KeymapEntry) =>
      entry.to && "action" in entry.to ? this.actions.describe(entry.to.action)?.lines : undefined;
    const matches = this.bindings.filter((entry) => {
      if (entry.context !== context || entry.to === null || !entry.keys.startsWith(keys))
        return false;
      if ("keys" in entry.to) return true;
      const kinds = lines(entry);
      if (kinds && (lineKind === undefined || !kinds.includes(lineKind))) return false;
      return this.canRun(entry.to.action, view, prompt);
    });
    return { matches, exact: this.preferredBinding(matches, keys) };
  }
  preferredBinding(matches: readonly KeymapEntry[], keys: string): KeymapEntry | undefined {
    const visual = matches.some(
      (entry) => entry.context === "visual" && entry.keys.startsWith(keys),
    );
    const exact = matches.filter(
      (entry) => entry.keys === keys && (!visual || entry.context === "visual"),
    );
    return (
      exact.find(({ to }) => to && "action" in to && this.actions.describe(to.action)?.lines) ??
      exact[0]
    );
  }
  private adoptKeymap(config: KeymapConfig): void {
    this.keymapLoaded = true;
    const { entries, leader = defaultLeader } = config;
    const previous = this.configured;
    this.configured = { version: 1, leader, entries };
    if (
      leader === (previous.leader ?? defaultLeader) &&
      JSON.stringify(entries) === JSON.stringify(previous.entries)
    )
      return;
    this.resetInput();
    this.rebuildKeymap();
    this.keymapListeners.forEach((listener) => listener());
    this.update({});
  }
  private rebuildKeymap(): void {
    this.visualActions = this.visualActionNames();
    this.bindings = this.resolveConfigured(this.configured.entries, "skip").filter(
      (entry) =>
        !["terminal", "image-modal", "prompt-images"].includes(entry.context) ||
        !parseKeys(entry.keys)?.some((token) => /^<(?:[CA]-)*M-/.test(token)),
    );
    for (const entry of defaultKeymap) {
      if (
        entry.keys === "<Esc>" &&
        (entry.context === "image-modal" ||
          entry.context === "prompt-images" ||
          entry.context === "window-resize") &&
        !this.contextAction(entry.context, entry.keys)
      )
        this.bindings.push(entry);
    }
  }
  private resolveConfigured(
    configured: KeymapEntry[],
    unknownActions: "append" | "skip",
  ): KeymapEntry[] {
    return resolveKeymap(
      defaultKeymap,
      configured,
      (name) => this.actions.describe(name),
      unknownActions,
      this.leader,
    );
  }
  start(): () => void {
    const port = this.options.keymap;
    let active = true;
    let generation = 0;
    const reload = async () => {
      const request = ++generation;
      const version = this.keymapVersion;
      try {
        const config = await port!.load();
        if (active && request === generation && version === this.keymapVersion)
          this.adoptKeymap(config);
      } catch (error) {
        if (active && request === generation && version === this.keymapVersion)
          this.notify(
            error instanceof Error ? error.message : "キーの設定を読み込めませんでした",
            "error",
          );
      }
    };
    const unsubscribe = port?.subscribe(() => {
      void reload();
    });
    if (port) void reload();
    const shellLeave = this.options.shell?.onLeave(() =>
      this.applyCommandShellEvent({ type: "hidden", leaving: true }),
    );
    return () => {
      active = false;
      unsubscribe?.();
      shellLeave?.();
      this.positions.flush();
    };
  }
  notify = (message: string, kind: "error" | "info" = "info", owner?: MessageOwner): void => {
    if (owner && this.options.notifyScoped) this.options.notifyScoped(message, kind, owner);
    else this.options.notify?.(message, kind);
    this.update({ notice: { message, kind } });
  };
  private undoSequence = 0;
  private undoClaim = 0;
  reserveUndo(): number {
    return ++this.undoSequence;
  }
  claimUndo(order = this.reserveUndo()): number {
    this.undoClaim = Math.max(this.undoClaim, order);
    return order;
  }
  latestUndo(claim: number): boolean {
    return claim === this.undoClaim;
  }
  dismissNotice(message: string): void {
    if (this.state.notice?.message === message) this.update({ notice: null });
  }
  clearMessage(event: Pick<KeyboardEvent, "key" | "isComposing">): void {
    if (
      this.state.notice &&
      !this.state.imageModal &&
      !this.state.modal &&
      !this.state.commandShell &&
      clearsMessage(event)
    )
      this.update({ notice: null });
  }
  private windowKey(side: string, splitId = this.splitWindows.focused): string {
    return side === "main" || side === SIDE_FILE || side === SCHEDULE_CONVERSATION_SIDE
      ? `${splitId}:${side}`
      : side;
  }
  private window(side: string, splitId = this.splitWindows.focused): WindowHandle | undefined {
    return this.windows.get(this.windowKey(side, splitId))?.handle;
  }
  private scheduleHostSplit(hostKey: string): string | null {
    const suffix = `:${SCHEDULE_CONVERSATION_SIDE}`;
    if (!hostKey.endsWith(suffix)) return null;
    const splitId = hostKey.slice(0, -suffix.length);
    return this.splitWindows.has(splitId) ? splitId : null;
  }
  private activeSplitScope(): string {
    if (this.scheduleFocused !== null) return scheduleConversationHost(this.scheduleFocused);
    const splitId = this.splitWindows.focused;
    return this.scheduleConversations.has(splitId) ? scheduleConversationHost(splitId) : splitId;
  }
  private promptHostKey(): string {
    return this.activeSplitScope();
  }
  private ensureScheduleScope(splitId: string): ScheduleConversationScope {
    let scope = this.scheduleScopes.get(splitId);
    if (!scope) {
      scope = {
        active: SCHEDULE_CONVERSATION_SIDE,
        mode: "NORMAL",
        prefix: "",
        prefixChoices: [],
        number: "",
        prompt: null,
        promptId: 0,
        promptImage: null,
        promptDraft: "",
        promptOrigin: SCHEDULE_CONVERSATION_SIDE,
      };
      this.scheduleScopes.set(splitId, scope);
    }
    return scope;
  }
  private captureWindowState(): SavedWindowState {
    return {
      active: this.state.active,
      mode: this.state.mode,
      prefix: this.state.prefix,
      prefixChoices: this.state.prefixChoices,
      number: this.state.number,
      prompt: this.state.prompt,
      promptId: this.state.promptId,
      promptImage: this.state.promptImage,
      promptDraft: this.promptDraft,
      promptOrigin: this.promptOrigin,
    };
  }
  private enterScheduleScope(splitId: string): void {
    if (this.scheduleFocused === splitId) return;
    if (this.scheduleFocused !== null) this.leaveScheduleScope();
    this.pageWindowStates.set(splitId, this.captureWindowState());
    const scope = this.ensureScheduleScope(splitId);
    this.scheduleFocused = splitId;
    this.promptDraft = scope.promptDraft;
    this.promptOrigin = scope.promptOrigin;
    this.update(
      {
        active: scope.active,
        mode: scope.mode,
        prefix: scope.prefix,
        prefixChoices: scope.prefixChoices,
        number: scope.number,
        prompt: scope.prompt,
        promptId: scope.promptId,
        promptImage: scope.promptImage,
      },
      false,
    );
  }
  private leaveScheduleScope(): void {
    const splitId = this.scheduleFocused;
    if (splitId === null) return;
    const scope = this.ensureScheduleScope(splitId);
    scope.active = this.state.active === "prompt" ? "prompt" : SCHEDULE_CONVERSATION_SIDE;
    scope.mode = this.state.mode;
    scope.prefix = this.state.prefix;
    scope.prefixChoices = this.state.prefixChoices;
    scope.number = this.state.number;
    scope.prompt = this.state.prompt;
    scope.promptId = this.state.promptId;
    scope.promptImage = this.state.promptImage;
    scope.promptDraft = this.promptDraft;
    scope.promptOrigin = this.promptOrigin;
    const saved = this.pageWindowStates.get(splitId) ?? {
      active: "main",
      mode: "NORMAL" as Mode,
      prefix: "",
      prefixChoices: [],
      number: "",
      prompt: null,
      promptId: 0,
      promptImage: null,
      promptDraft: "",
      promptOrigin: "main",
    };
    this.pageWindowStates.delete(splitId);
    this.scheduleFocused = null;
    this.promptDraft = saved.promptDraft;
    this.promptOrigin = saved.promptOrigin;
    this.update(
      {
        active: saved.active,
        mode: saved.mode,
        prefix: saved.prefix,
        prefixChoices: saved.prefixChoices,
        number: saved.number,
        prompt: saved.prompt,
        promptId: saved.promptId,
        promptImage: saved.promptImage,
      },
      false,
    );
  }
  registerSchedulePromptRenderer(
    splitId: string,
    renderer: (spec: PromptSpec) => ReactNode,
  ): () => void {
    this.schedulePromptRenderers.set(splitId, renderer);
    return () => {
      if (this.schedulePromptRenderers.get(splitId) === renderer)
        this.schedulePromptRenderers.delete(splitId);
    };
  }
  scheduleConversationPrompt(splitId: string, conversationId: string | null): PromptSpec | null {
    if (conversationId === null) return null;
    const prompt =
      this.scheduleFocused === splitId && this.state.prompt
        ? this.state.prompt
        : (this.scheduleScopes.get(splitId)?.prompt ?? null);
    if (!prompt) return null;
    return prompt.scope === undefined || prompt.scope === conversationId ? prompt : null;
  }
  schedulePromptId(splitId: string): number {
    if (this.scheduleFocused === splitId && this.state.prompt) return this.state.promptId;
    return this.scheduleScopes.get(splitId)?.promptId ?? 0;
  }
  schedulePromptImage(splitId: string): string | null {
    if (this.scheduleFocused === splitId) return this.state.promptImage;
    return this.scheduleScopes.get(splitId)?.promptImage ?? null;
  }
  schedulePromptActive(splitId: string): boolean {
    return (
      this.scheduleFocused === splitId &&
      this.state.active === "prompt" &&
      this.state.prompt !== null
    );
  }
  scheduleConversationFocused(): boolean {
    return this.scheduleFocused !== null;
  }
  leaveScheduleConversation(): void {
    this.leaveScheduleScope();
  }
  clearScheduleConversation(splitId: string): void {
    if (this.scheduleFocused === splitId) this.leaveScheduleScope();
    const scope = this.scheduleScopes.get(splitId);
    if (!scope) return;
    this.scheduleScopes.delete(splitId);
    if (scope.prompt) scope.prompt.close(scope.promptDraft);
  }
  focusScheduleConversation(splitId: string, insert = false): void {
    const scope = this.ensureScheduleScope(splitId);
    this.enterScheduleScope(splitId);
    if (scope.active === "prompt" && this.state.prompt) this.focus("prompt", insert);
    else this.focus(SCHEDULE_CONVERSATION_SIDE, insert);
  }
  isActiveHost(hostKey: string): boolean {
    const scheduleSplit = this.scheduleHostSplit(hostKey);
    if (scheduleSplit !== null) return this.scheduleFocused === scheduleSplit;
    return hostKey === this.splitWindows.focused;
  }
  hostActive(hostKey: string): string {
    const scheduleSplit = this.scheduleHostSplit(hostKey);
    if (scheduleSplit !== null) {
      if (this.scheduleFocused === scheduleSplit) return this.state.active;
      return this.scheduleScopes.get(scheduleSplit)?.active ?? "main";
    }
    if (hostKey === this.splitWindows.focused) return this.state.active;
    return "main";
  }
  promptStateFor(hostKey: string, scope?: string): { prompt: PromptSpec; promptId: number } | null {
    const scheduleSplit = this.scheduleHostSplit(hostKey);
    if (scheduleSplit !== null) {
      if (this.scheduleFocused === scheduleSplit && this.state.prompt) {
        const prompt = this.state.prompt;
        if (scope !== undefined && prompt.scope !== scope) return null;
        return { prompt, promptId: this.state.promptId };
      }
      const stored = this.scheduleScopes.get(scheduleSplit);
      if (!stored?.prompt) return null;
      if (scope !== undefined && stored.prompt.scope !== scope) return null;
      return { prompt: stored.prompt, promptId: stored.promptId };
    }
    if (hostKey === this.splitWindows.focused) {
      return this.state.prompt
        ? { prompt: this.state.prompt, promptId: this.state.promptId }
        : null;
    }
    const stored = this.splitWindows.state(hostKey)?.prompt;
    return stored ? { prompt: stored.spec, promptId: stored.promptId } : null;
  }
  focusHostPrompt(hostKey: string): void {
    const scheduleSplit = this.scheduleHostSplit(hostKey);
    if (scheduleSplit !== null) {
      this.enterScheduleScope(scheduleSplit);
      if (this.state.prompt) this.focus("prompt");
      return;
    }
    if (hostKey !== this.splitWindows.focused) this.focusSplit(hostKey);
    this.focus("prompt");
  }
  windowOf(target: EventTarget | null): { splitId: string | null; side: string } | null {
    for (const [key, { handle }] of this.windows) {
      if (!handle.contains?.(target)) continue;
      if (key === "right" || key === "tree") return { splitId: null, side: key };
      const colon = key.lastIndexOf(":");
      if (colon > 0) return { splitId: key.slice(0, colon), side: key.slice(colon + 1) };
      return { splitId: null, side: key };
    }
    return null;
  }
  splitPromptsFor(splitId: string): SplitPromptState | null {
    const scheduleSplit = this.scheduleHostSplit(splitId);
    if (scheduleSplit !== null) {
      const state = this.promptStateFor(splitId);
      if (!state) return null;
      const scope = this.ensureScheduleScope(scheduleSplit);
      return {
        spec: state.prompt,
        promptId: state.promptId,
        draft: scope.promptDraft,
        image: scope.promptImage,
        origin: scope.promptOrigin,
      };
    }
    return this.splitWindows.state(splitId)?.prompt ?? null;
  }
  private focusOverlay(): "command" | "modal" | "workspace" | null {
    const {
      command,
      commandFocused,
      modal,
      imageModal,
      commandShell,
      workspaceMenu,
      workspaceMode,
    } = this.state;
    if (command !== null && commandFocused) return "command";
    if (modal || imageModal || commandShell) return "modal";
    if (workspaceMenu || workspaceMode) return "workspace";
    return null;
  }
  private windowCanTakeFocus(): boolean {
    return this.focusOverlay() === null && this.state.active !== "prompt";
  }
  focusedPlace(): string {
    return this.focusOverlay() ?? (this.state.confirmation ? "confirmation" : this.state.active);
  }
  restoreWindowFocus(origin?: string): void {
    if (origin && (this.window(origin) || (origin === "prompt" && this.state.prompt)))
      this.restoreInputFocus(origin);
    else if (this.state.active === "prompt" && this.state.prompt) this.focus("prompt");
    else if (this.windowCanTakeFocus()) this.focus(this.state.active);
  }
  flushSettings(): void {
    const main = this.window("main");
    if (main?.view === "settings") main.flush?.();
  }
  resumableField(): FieldDraft | undefined {
    const draft = this.options.resumeField;
    if (!draft) return;
    if (
      draft.interaction === this.interaction &&
      this.state.active === "main" &&
      this.windowCanTakeFocus()
    )
      return draft;
    return { ...draft, background: true };
  }
  setBoardMarks(splitId: string, status: BoardMarksStatus | null): void {
    const key = `${splitId}:main`;
    if (status === null) {
      if (!this.boardMarks.delete(key)) return;
    } else {
      const previous = this.boardMarks.get(key);
      if (previous?.count === status.count && previous.targetLabel === status.targetLabel) return;
      this.boardMarks.set(key, status);
    }
    this.update({});
  }
  registerWindow(
    side: string,
    handle: WindowHandle,
    initialize?: () => void,
    splitId?: string,
  ): () => void {
    const key = this.windowKey(side, splitId);
    const ownSplit =
      side === "main" || side === SIDE_FILE || side === SCHEDULE_CONVERSATION_SIDE
        ? (splitId ?? this.splitWindows.focused)
        : null;
    const current = ownSplit === null || ownSplit === this.splitWindows.focused;
    const registration = { handle, initialized: false };
    this.windows.set(key, registration);
    if (side === "right") this.rightUnavailable = false;
    const stored =
      handle.temporary || handle.restorePosition === false
        ? null
        : this.positions.position(handle.posKey);
    initialize?.();
    if (stored) handle.place(stored, { restore: true });
    registration.initialized = true;
    if (current) this.restoreWindow(side, ownSplit ?? this.splitWindows.focused);
    if (current && this.state.active === side && this.windowCanTakeFocus()) this.focus(side);
    else if (
      current &&
      side === "main" &&
      this.windowCanTakeFocus() &&
      this.state.active !== "main" &&
      this.window(this.state.active)
    )
      this.focus(this.state.active);
    this.update({});
    return () => {
      if (!handle.temporary) {
        this.positions.setPosition(handle.posKey, handle.position());
        this.positions.flush();
      }
      if (this.windows.get(key) === registration) this.windows.delete(key);
    };
  }
  discardStaleKeys(side: string): void {
    this.update({ prefix: "", number: "" });
    this.window(side)?.flush?.();
  }
  windowChanged(side: string, handle: WindowHandle, splitId?: string): void {
    const id = splitId ?? this.splitWindows.focused;
    if (this.windows.get(this.windowKey(side, id))?.handle !== handle) return;
    this.restoreWindow(side, id);
    if (id === this.splitWindows.focused) this.queueDelivery();
  }
  private activePromptCallback<T>(map: Map<string, T>): T | undefined {
    return map.get(this.promptHostKey());
  }
  registerPromptUpdate(
    update: (text: string, cursorToEnd?: boolean) => void,
    splitId = this.splitWindows.focused,
  ): () => void {
    this.promptUpdates.set(splitId, update);
    return () => {
      if (this.promptUpdates.get(splitId) === update) this.promptUpdates.delete(splitId);
    };
  }
  registerPromptFocus(
    focus: (insert: boolean) => void,
    splitId = this.splitWindows.focused,
  ): () => void {
    this.promptFocuses.set(splitId, focus);
    return () => {
      if (this.promptFocuses.get(splitId) === focus) this.promptFocuses.delete(splitId);
    };
  }
  registerPromptImagesFocus(focus: () => void, splitId = this.splitWindows.focused): () => void {
    this.promptImagesFocuses.set(splitId, focus);
    return () => {
      if (this.promptImagesFocuses.get(splitId) === focus) this.promptImagesFocuses.delete(splitId);
    };
  }
  registerSplitPrompt(splitId: string, provider: () => PromptSpec | undefined): () => void {
    this.splitPrompts.set(splitId, provider);
    return () => {
      if (this.splitPrompts.get(splitId) === provider) this.splitPrompts.delete(splitId);
    };
  }
  cancelVimSearch(view: string): void {
    const active = this.window(this.state.active);
    if (active?.view === view) active.cancelVimSearch?.();
  }
  private currentScreenKey(): string {
    return screenMemoryKey(this.options.url ?? "/");
  }
  private storedActive(): string {
    return this.memoryActive(this.state.active);
  }
  private routeConversation(): string | null {
    const route = parseRoute(this.options.url ?? "/");
    if (route.kind === "conversation" && route.id && (!route.view || mainViews.has(route.view)))
      return route.id;
    if (route.kind === "terminal" && route.id)
      return this.options.terminalDestination?.(route.id) ?? null;
    return null;
  }
  activeConversation(): string | null {
    return (
      this.routeConversation() ?? this.scheduleConversations.get(this.splitWindows.focused) ?? null
    );
  }
  registerScheduleConversation(splitId: string, conversationId: string): () => void {
    this.scheduleConversations.set(splitId, conversationId);
    this.followRight();
    this.update({});
    return () => {
      if (this.scheduleConversations.get(splitId) !== conversationId) return;
      this.scheduleConversations.delete(splitId);
      this.followRight();
      this.update({});
    };
  }
  embeddedConversationHost(conversationId?: string): string | null {
    const splitId = this.splitWindows.focused;
    const registered = this.scheduleConversations.get(splitId);
    if (registered === undefined || (conversationId !== undefined && registered !== conversationId))
      return null;
    return scheduleConversationHost(splitId);
  }
  activeFileRange(): RightFileRange | null {
    const url = this.options.url ?? "/";
    const range = fileRange(url);
    if (range?.kind === "project") return range;
    if (range?.kind === "conversation")
      return { kind: "conversation", id: this.options.conversationRoot?.(range.id) ?? range.id };
    const route = parseRoute(url);
    if (route.kind === "terminal" && route.id) {
      const destination = this.options.terminalDestination?.(route.id);
      if (!destination) return null;
      return {
        kind: "conversation",
        id: this.options.conversationRoot?.(destination) ?? destination,
      };
    }
    return null;
  }
  private followRight(): boolean {
    const context: RightContext = {
      conversation: this.activeConversation(),
      fileRange: this.activeFileRange(),
    };
    const previous = this.lastRightContext;
    const oldView = this.right.current;
    const oldGuide = oldView && previous ? rightGuide(oldView, previous) : null;
    const changed = this.right.follow(context);
    this.lastRightContext = context;
    if (changed) {
      this.positions.setRight(this.right.state());
      if (this.right.current) this.rightClosed = false;
    }
    const newView = this.right.current;
    const newGuide = newView ? rightGuide(newView, context) : null;
    const guideChanged = JSON.stringify(oldGuide) !== JSON.stringify(newGuide);
    const contentChanged = JSON.stringify(oldView) !== JSON.stringify(newView) || guideChanged;
    if (contentChanged && this.state) this.closeRightRow(false);
    return changed || guideChanged;
  }
  syncRight(): void {
    if (this.followRight()) this.update({});
  }
  private writeScreen(patch: Partial<ScreenMemory>, splitId = this.splitWindows.focused): void {
    const key =
      splitId === this.splitWindows.focused
        ? this.currentScreenKey()
        : screenMemoryKey(this.splitWindows.state(splitId)?.url ?? "/");
    if (
      this.pendingScreen &&
      this.pendingScreen.splitId === splitId &&
      this.pendingScreen.key === key
    )
      return;
    const current = this.positions.screen(key) ?? {
      active: splitId === this.splitWindows.focused ? this.storedActive() : "main",
    };
    this.positions.setScreen(key, { ...current, ...patch });
  }
  rememberActive(side: string, splitId = this.splitWindows.focused): void {
    if (side === SCHEDULE_CONVERSATION_SIDE) {
      if (splitId !== this.splitWindows.focused) return;
      this.enterScheduleScope(splitId);
      return;
    }
    if (side === "prompt") return;
    if (this.scheduleFocused !== null) this.leaveScheduleScope();
    if (side !== "main" && side !== SIDE_FILE && side !== "right") return;
    this.writeScreen({ active: side }, splitId);
    this.splitWindows.setActive(splitId, side === SIDE_FILE ? "side" : (side as SplitActive));
  }
  applyScreen(url: string, active: string): void {
    this.pendingScreen = null;
    const resolved = active === "right" && !this.right.current ? "main" : active;
    this.positions.setScreen(screenMemoryKey(url), { active: resolved });
    this.splitWindows.setActive(this.splitWindows.focused, resolved as SplitActive);
    this.closeRightRow();
    this.followRight();
    this.rightClosed = this.right.current === null;
    const promptActive = this.state.active === "prompt" && this.state.prompt !== null;
    this.update({ active: promptActive ? "prompt" : resolved }, false);
  }
  focus(side: string, insert = false): void {
    if (side === SCHEDULE_CONVERSATION_SIDE) {
      const splitId = this.splitWindows.focused;
      const target = this.window(side, splitId);
      if (!target) return;
      this.enterScheduleScope(splitId);
      this.leavePromptImages();
      target.focus();
      const leavingCommand = this.state.commandFocused;
      this.update({
        active: side,
        commandFocused: false,
        ...(leavingCommand ? { mode: this.splitWindows.current().mode } : {}),
      });
      return;
    }
    if (this.commandOwnedBy(side)) {
      if (side === "right") this.rememberActive("right");
      this.focusCommandLine(side);
      return;
    }
    if (side === "prompt") {
      if (!this.state.prompt) return;
      this.leavePromptImages();
      this.activePromptCallback(this.promptFocuses)?.(insert);
    } else {
      const target = this.window(side);
      if (!target) return;
      this.leavePromptImages();
      target.focus();
    }
    this.rememberActive(side);
    const leavingCommand = this.state.commandFocused;
    this.update({
      active: side,
      commandFocused: false,
      ...(leavingCommand ? { mode: this.splitWindows.current().mode } : {}),
    });
  }
  focusWindow(splitId: string, side: string): void {
    if (splitId !== this.splitWindows.focused) this.focusSplit(splitId, side);
    else this.focus(side);
  }
  private resolveSplitActive(stored: string | undefined): string {
    if (stored === "side") {
      const route = parseRoute(this.options.url ?? "/");
      const splitId = this.splitWindows.focused;
      const restorable =
        this.focusedSideControls() !== undefined ||
        (route.kind === "conversation" &&
          !route.view &&
          !!route.id &&
          this.options.sideFileRestorable?.(route.id, splitId) === true);
      return restorable &&
        route.kind === "conversation" &&
        !route.view &&
        route.id &&
        this.positions.sideFile(route.id) !== null
        ? SIDE_FILE
        : "main";
    }
    if (stored === "right") return this.right.current ? "right" : "main";
    return "main";
  }
  private persistCurrentSplit(): void {
    if (this.scheduleFocused !== null) return;
    const splitId = this.splitWindows.focused;
    const remembered = this.positions.screen(this.currentScreenKey())?.active;
    const active =
      this.state.active === "tree" ? (remembered ?? "main") : this.memoryActive(this.state.active);
    this.writeScreen({ active });
    this.splitWindows.setActive(splitId, active as SplitActive);
    if (!this.state.commandFocused && this.splitModeActive(this.state.active))
      this.splitWindows.setMode(splitId, this.state.mode);
    if (this.state.prompt) {
      this.splitWindows.setPromptDraft(splitId, this.promptDraft);
      this.splitWindows.setPromptImage(splitId, this.state.promptImage);
    }
  }
  private persistSplits(): void {
    this.positions.setWindowLayout(this.splitWindows.save());
  }
  private loadSplitRuntime(id: string, forcedSide?: string): void {
    this.pendingScreen = null;
    this.deferRestore = false;
    const target = this.splitWindows.state(id);
    if (!target) return;
    this.options.url = target.url;
    this.options.entry = target.entry;
    this.options.resumeField = undefined;
    const memory = this.positions.screen(screenMemoryKey(target.url));
    this.followRight();
    this.rightClosed = this.right.current === null;
    const resolved = this.resolveSplitActive(memory?.active ?? target.active);
    const ownsCommand = this.state.command !== null && this.state.commandOwner === id;
    const active = ownsCommand ? resolved : (forcedSide ?? resolved);
    const prompt = target.prompt;
    this.promptDraft = prompt?.draft ?? "";
    this.promptOrigin = prompt?.origin ?? "main";
    const mode = ownsCommand ? "COMMAND" : target.mode;
    this.resetInput();
    this.update(
      {
        splitId: id,
        active,
        mode,
        commandFocused: ownsCommand,
        prompt: prompt?.spec ?? null,
        promptId: prompt?.promptId ?? this.state.promptId,
        promptImage: prompt?.image ?? null,
      },
      false,
    );
    if (prompt) this.promptUpdates.get(id)?.(prompt.draft);
    this.focusDom(active);
    const pending = this.restoration;
    if (pending && pending.splitId === id) this.restoreWindow(pending.jump.window, id, true);
  }
  private refreshSplitScoped(): void {
    this.actions.refresh();
    this.commands.refresh();
  }
  private focusDom(active: string): void {
    if (this.state.commandFocused) {
      this.commandFocus?.();
      return;
    }
    if (
      this.state.modal ||
      this.state.imageModal ||
      this.state.commandShell ||
      this.state.workspaceMenu ||
      this.state.workspaceMode
    )
      return;
    if (active === "prompt") {
      if (this.state.prompt) this.activePromptCallback(this.promptFocuses)?.(false);
      return;
    }
    this.window(active)?.focus();
  }
  focusSplit(id: string, forcedSide?: string, replaceAddress = true): boolean {
    if (!this.splitWindows.has(id)) return false;
    if (id === this.splitWindows.focused) {
      if (forcedSide) this.focus(forcedSide);
      return true;
    }
    if (this.scheduleFocused !== null) this.leaveScheduleScope();
    this.leaveResize();
    if (this.state.prompt && this.promptOrigin === "right")
      this.closeSplitPrompt(this.splitWindows.focused);
    this.persistCurrentSplit();
    this.closeRightRow(false);
    this.splitWindows.focus(id);
    this.splitRevisionValue++;
    this.shellVersion++;
    this.loadSplitRuntime(id, forcedSide);
    this.refreshSplitScoped();
    const target = this.splitWindows.current();
    if (forcedSide && !this.state.commandFocused)
      this.writeScreen({ active: this.storedActiveFrom(forcedSide) }, id);
    if (replaceAddress) {
      this.options.replaceViewUrl?.(target.url, target.entry, id);
      this.persistSplits();
    }
    return true;
  }
  resolveScreenActive(active: string, route: Route): string {
    if (active === "main") return "main";
    if (active === "right") return this.right.current ? "right" : "main";
    if (active === "tree") return this.state.treeOpen ? "tree" : "main";
    if (active === "side") {
      const available =
        route.kind === "conversation" &&
        !route.view &&
        !!route.id &&
        this.positions.sideFile(route.id) !== null;
      return available ? SIDE_FILE : "main";
    }
    return "main";
  }
  private closePendingSplits(keep?: string): void {
    const pending = this.splitWindows
      .ids()
      .filter((id) => id !== keep && this.splitWindows.isPending(id));
    if (!pending.length) return;
    this.leaveResize();
    const focused = this.splitWindows.focused;
    let closedFocused = false;
    for (const id of pending) {
      if (this.restoration?.splitId === id) this.restoration = null;
      this.positions.setJumps(this.positions.jumps().filter((jump) => jump.splitId !== id));
      this.closeSplitPrompt(id, false);
      if (!this.splitWindows.close(id)) continue;
      this.closeRowsForSplit(id, id === focused);
      if (id === focused) closedFocused = true;
    }
    this.splitRevisionValue++;
    this.shellVersion++;
    if (closedFocused) {
      this.loadSplitRuntime(this.splitWindows.focused);
      const next = this.splitWindows.current();
      this.options.replaceViewUrl?.(next.url, next.entry, next.id);
    }
    this.persistSplits();
    this.refreshSplitScoped();
    this.update({}, false);
  }
  finishSplitPending(splitId: string, token?: number): void {
    if (!this.splitWindows.clearPending(splitId, token)) return;
    if (splitId === this.splitWindows.focused) this.syncRight();
    this.shellVersion++;
    this.update({}, false);
  }
  setSplitUrlForConfirmation(splitId: string, url: string, entry?: string): void {
    const state = this.splitWindows.state(splitId);
    if (!state) return;
    if (url !== state.url || entry !== state.entry) this.closeCommandOnScreenChange(splitId);
    if (splitId === this.splitWindows.focused) {
      const changed = url !== state.url || entry !== state.entry;
      this.options.url = url;
      this.options.entry = entry;
      this.pendingScreen = changed ? { key: screenMemoryKey(url), splitId } : null;
      this.deferRestore = changed;
    }
    this.splitWindows.setUrl(splitId, url, entry);
    this.persistSplits();
  }
  private resolveSplitScreenActive(stored: string, route: Route): string {
    if (stored === "main") return "main";
    if (stored === "right") return this.right.current ? "right" : "main";
    if (stored === "side") {
      const available =
        route.kind === "conversation" &&
        !route.view &&
        !!route.id &&
        this.positions.sideFile(route.id) !== null;
      return available ? SIDE_FILE : "main";
    }
    return "main";
  }
  completeBackgroundSplit(splitId: string, url: string, preferMemory: boolean): void {
    const state = this.splitWindows.state(splitId);
    if (!state || splitId === this.splitWindows.focused) return;
    const route = parseRoute(url);
    const memory = this.positions.screen(screenMemoryKey(url));
    const opensMain = !preferMemory && opensMainView(route);
    const active = opensMain
      ? "main"
      : this.resolveSplitScreenActive(memory?.active ?? state.active, route);
    this.positions.setScreen(screenMemoryKey(url), { active });
    if (url !== state.url) {
      if (this.state.command !== null && this.state.commandOwner === splitId)
        this.closeCommand(false);
      this.splitWindows.setUrl(splitId, url);
    }
    this.splitWindows.setActive(splitId, active as SplitActive);
    this.splitWindows.clearPending(splitId);
    this.splitRevisionValue++;
    this.shellVersion++;
    this.persistSplits();
    this.update({}, false);
  }
  async openExistingInNewSplit(
    direction: SplitDirection,
    url: string,
    { openUrl = false }: { openUrl?: boolean } = {},
  ): Promise<"current" | "focused" | "opened"> {
    const key = screenMemoryKey(url);
    const owner = this.splitWindows.findScreen(key);
    if (owner) {
      const focused = owner === this.splitWindows.focused;
      const state = this.splitWindows.state(owner);
      const move = openUrl && state?.url !== url;
      if (!move) {
        if (focused) return "current";
        this.focusSplit(owner);
        return "focused";
      }
      await this.navigateInSplit(owner, url);
      return focused ? "current" : "focused";
    }
    const memory = this.positions.screen(key);
    await this.openInNewSplit(direction, url, memory ? "existing" : "conversation");
    return "opened";
  }
  async openInNewSplit(
    direction: SplitDirection,
    url: string,
    inherit: "conversation" | "terminal" | "none" | "existing",
    entry?: string,
  ): Promise<void> {
    this.leaveResize();
    this.closePendingSplits();
    this.pendingScreen = null;
    this.deferRestore = false;
    if (this.state.prompt && this.promptOrigin === "right")
      this.closeSplitPrompt(this.splitWindows.focused);
    this.persistCurrentSplit();
    this.closeRightRow(false);
    const created = this.splitWindows.split(direction, url, entry);
    const confirmation = this.splitWindows.markPending(created.id);
    this.splitRevisionValue++;
    this.shellVersion++;
    const route = parseRoute(url);
    const memory = inherit === "none" ? null : this.positions.screen(screenMemoryKey(url));
    const active =
      memory && memory.active !== "tree"
        ? this.resolveSplitScreenActive(memory.active, route)
        : "main";
    this.options.url = url;
    this.options.entry = entry;
    this.positions.setScreen(screenMemoryKey(url), { active });
    this.followRight();
    this.rightClosed = this.right.current === null;
    this.promptDraft = "";
    this.promptOrigin = "main";
    this.resetInput();
    this.update(
      {
        splitId: created.id,
        active,
        mode: "NORMAL",
        commandFocused: false,
        prompt: null,
        promptImage: null,
      },
      false,
    );
    this.persistSplits();
    this.refreshSplitScoped();
    try {
      const result = this.options.navigate?.(url, entry);
      if (result) await result;
    } finally {
      this.finishSplitPending(created.id, confirmation);
    }
  }
  private closeSplitPrompt(splitId: string, restoreFocus = true): void {
    const prompt = this.splitWindows.state(splitId)?.prompt;
    if (splitId === this.splitWindows.focused) {
      this.closePrompt(undefined, undefined, restoreFocus);
      return;
    }
    if (!prompt) return;
    this.promptFlushes.get(splitId)?.();
    this.splitWindows.closePrompt(splitId);
    prompt.spec.close(prompt.draft);
  }
  closeSplitWindow(): boolean {
    const ids = this.splitWindows.ids();
    if (ids.length <= 1) return false;
    this.leaveResize();
    const target = this.splitWindows.focused;
    this.persistCurrentSplit();
    this.closeSplitPrompt(target, false);
    const jumps = this.positions.jumps().filter((jump) => jump.splitId !== target);
    this.positions.setJumps(jumps);
    if (this.restoration?.splitId === target) this.restoration = null;
    const closed = this.splitWindows.close(target);
    if (!closed) return false;
    this.closeRowsForSplit(target, true);
    this.splitRevisionValue++;
    this.shellVersion++;
    this.loadSplitRuntime(closed.nextFocus);
    this.refreshSplitScoped();
    const next = this.splitWindows.current();
    this.options.replaceViewUrl?.(next.url, next.entry, next.id);
    this.persistSplits();
    return true;
  }
  closeActiveWindow(): void {
    const sideControls = this.focusedSideControls();
    if (this.state.active === SIDE_FILE && sideControls) {
      sideControls.close();
      return;
    }
    const rightPrompt =
      this.state.active === "prompt" && this.promptOrigin === "right" && !this.rightClosed;
    if (this.state.active === "right" || rightPrompt) {
      this.closeRight();
      return;
    }
    if (!this.closeSplitWindow()) this.notify("最後の分割ウィンドウは閉じられません", "error");
  }
  hasNeighbor(direction: LayoutDirection, splitId = this.splitWindows.focused): boolean {
    return this.splitWindows.neighbor(splitId, direction) !== null;
  }
  private neighborSplit(direction: LayoutDirection): string | null {
    return this.splitWindows.neighbor(this.splitWindows.focused, direction);
  }
  setRowMetrics(row: number | null, tree: number): void {
    this.rowMetrics = row === null ? null : { row, tree };
  }
  registerLayoutResize(apply: (change: () => void, kind: LayoutChangeKind) => void): () => void {
    this.layoutResize = apply;
    return () => {
      if (this.layoutResize === apply) this.layoutResize = null;
    };
  }
  setRightWidth(width: number): void {
    this.positions.setRightWidth(width);
    this.update({});
  }
  leaveResize(): void {
    if (this.state.resize === null) return;
    this.update({ resize: null, prefix: "", number: "", prefixChoices: [] }, false);
  }
  private withHeldLayout(change: () => void, kind: LayoutChangeKind = "resize"): void {
    if (this.layoutResize) this.layoutResize(change, kind);
    else change();
  }
  private restoreFocusAfterLayout(): void {
    if (!this.keyDelivery) return;
    if (this.state.active === "prompt") {
      if (this.state.promptImage !== null) this.activePromptCallback(this.promptImagesFocuses)?.();
      else this.activePromptCallback(this.promptFocuses)?.(this.state.mode === "INSERT");
      return;
    }
    this.window(this.state.active)?.focus();
  }
  private isSettingsScreen(): boolean {
    const view = this.window("main")?.view;
    if (view === "settings" || view === "keymap") return true;
    return parseRoute(this.options.url ?? "/").kind === "settings";
  }
  private enterResize(): void {
    if (this.focusOverlay() !== null || this.state.confirmation) return;
    const active = this.state.active;
    if (active === "prompt") return;
    if (active === "tree" || active === NOTIFICATIONS_SIDE) {
      this.notify("分割ウィンドウか右のウィンドウにフォーカスがあるときに使えます", "error");
      return;
    }
    if (active === "main" && this.isSettingsScreen()) {
      this.notify("設定の画面では大きさを変えられません", "error");
      return;
    }
    if (this.state.mode !== "NORMAL") return;
    if (active === "right") {
      if (!this.rightShown()) return;
      this.update({ resize: "right", prefix: "", number: "", prefixChoices: [] });
      return;
    }
    if (active !== "main" && active !== SIDE_FILE) return;
    if (this.splitWindows.ids().length < 2) {
      this.notify("分割ウィンドウが 1 つなので、大きさを変えられません", "error");
      return;
    }
    this.update({ resize: "split", prefix: "", number: "", prefixChoices: [] });
  }
  private resizeWindow(kind: ResizeKind): void {
    const target = this.state.resize;
    if (target === null) return;
    if (target === "right") {
      const direction = kind === "widen" ? 1 : kind === "narrow" ? -1 : 0;
      if (direction === 0 || !this.rowMetrics) return;
      const next = stepRightWidth(
        this.positions.rightWidth(),
        direction,
        this.rowMetrics.row,
        this.rowMetrics.tree,
        this.sideWindowShown(),
      );
      if (next === null) return;
      this.withHeldLayout(() => {
        this.positions.setRightWidth(next);
        this.update({});
      });
      return;
    }
    this.withHeldLayout(() => {
      if (!this.splitWindows.resize(kind)) return;
      this.shellVersion++;
      this.persistSplits();
      this.update({}, false);
    });
  }
  private moveSplitWindow(edge: MoveEdge): void {
    const active = this.state.active;
    if (this.focusOverlay() !== null || this.state.confirmation) return;
    if (active === "tree" || active === NOTIFICATIONS_SIDE || active === "right") return;
    if (active === "prompt" && this.promptOpenedFrom() === "right") return;
    if (active !== "main" && active !== SIDE_FILE && active !== "prompt") return;
    if (active === "main" && this.isSettingsScreen()) return;
    if (active === "prompt" && this.state.mode !== "NORMAL" && this.state.mode !== "IMAGE") return;
    if (this.splitWindows.ids().length < 2) return;
    let moved = false;
    this.withHeldLayout(() => {
      if (!this.splitWindows.move(edge)) return;
      moved = true;
      this.shellVersion++;
      this.persistSplits();
      this.update({ resize: null, prefix: "", number: "", prefixChoices: [] }, false);
    }, "move");
    if (moved) this.restoreFocusAfterLayout();
  }
  resizeKey(token: string): void {
    if (this.state.resize === null) return;
    if (token === "<Esc>") {
      this.leaveResize();
      return;
    }
    const entries = this.bindings.filter(
      (entry) =>
        entry.context === "window-resize" &&
        entry.to !== null &&
        "action" in entry.to &&
        this.canRun(entry.to.action, "", false),
    );
    const exact = entries.find((entry) => entry.keys === token);
    if (exact?.to && "action" in exact.to) {
      void this.run(exact.to.action);
    }
  }
  private enterPromptImages(): void {
    const images = this.state.prompt?.pastedImages ?? [];
    if (!images.length) return;
    this.update({ promptImage: images[images.length - 1].id, mode: "IMAGE", prefix: "" });
    this.activePromptCallback(this.promptImagesFocuses)?.();
  }
  private leavePromptImages(): void {
    if (this.state.promptImage !== null) this.update({ promptImage: null, mode: "NORMAL" });
  }
  private selectPromptImage(step: number): void {
    const images = this.state.prompt?.pastedImages ?? [];
    const index = images.findIndex(({ id }) => id === this.state.promptImage);
    if (index < 0) return;
    this.update({ promptImage: images[Math.max(0, Math.min(index + step, images.length - 1))].id });
  }
  receivePromptImageKey = (event: KeyboardEvent): void => {
    if (this.state.promptImage === null || this.state.confirmation || event.metaKey) return;
    this.receiveContextKey("prompt-images", event);
  };
  receiveImageModalKey = (event: KeyboardEvent): boolean => {
    if (!this.state.imageModal || event.metaKey) return false;
    this.receiveContextKey("image-modal", event);
    return true;
  };
  receiveModalKey = (event: KeyboardEvent): boolean => {
    const { modal, notice } = this.state;
    if (!modal || event.metaKey) return false;
    if (this.state.prompt?.modal === true) return false;
    modal.receiveKey(event);
    const closed = this.state.modal !== modal;
    const replaced = this.state.notice !== notice;
    if (notice && !closed && !replaced && clearsMessage(event)) this.update({ notice: null });
    return true;
  };
  bindingKey(event: KeyboardEvent): string | null {
    const token = eventKey(event);
    if (token === "" && this.state.prefix) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.resetInput();
      this.update({});
    }
    return token || null;
  }
  private receiveContextKey(context: KeymapEntry["context"], event: KeyboardEvent): void {
    event.preventDefault();
    if (event.isComposing) return;
    const token = this.bindingKey(event);
    if (!token) return;
    const keys = token === "<Esc>" ? token : `${this.state.prefix}${token}`;
    const entries = this.bindings.filter(
      (entry) =>
        entry.context === context &&
        entry.to !== null &&
        "action" in entry.to &&
        this.canRun(entry.to.action, "", true),
    );
    const exact = entries.find((entry) => entry.keys === keys);
    if (exact?.to && "action" in exact.to) {
      this.update({ prefix: "" });
      void this.run(exact.to.action);
      return;
    }
    const choices = entries.filter((entry) => entry.keys.startsWith(keys));
    this.update({ prefix: choices.length ? keys : "", prefixChoices: choices });
  }
  move(direction: number): void {
    if (direction < 0) this.moveLeft();
    else this.moveRight();
  }
  private moveLeft(): void {
    const active = this.state.active;
    if (active === "prompt" && this.promptOrigin === "right") {
      this.moveLeftFromRight();
      return;
    }
    if (active === "prompt" || active === "main") {
      const neighbor = this.neighborSplit("left");
      if (neighbor) {
        this.focusSplit(neighbor);
        return;
      }
      if (this.state.treeOpen && this.window("tree")) this.focus("tree");
      else if (active === "prompt") this.focus("main");
      return;
    }
    if (active === SIDE_FILE) {
      this.focus("main");
      return;
    }
    if (active === "right") {
      this.moveLeftFromRight();
      return;
    }
  }
  private moveLeftFromRight(): void {
    if (this.sideWindowShown()) this.focus(SIDE_FILE);
    else this.focus("main");
  }
  private moveRight(): void {
    const active = this.state.active;
    if (active === "tree") {
      this.focusSplit(this.splitWindows.leftmostTop(), "main");
      return;
    }
    if (active === "prompt" && this.promptOrigin === "right") return;
    if (active === "prompt" || active === "main") {
      if (this.sideWindowShown()) {
        this.focus(SIDE_FILE);
        return;
      }
      const neighbor = this.neighborSplit("right");
      if (neighbor) {
        this.focusSplit(neighbor);
        return;
      }
      if (this.rightShown()) this.focus("right");
      else if (active === "prompt") this.focus("main");
      return;
    }
    if (active === SIDE_FILE) {
      this.moveRightFromWindow();
      return;
    }
  }
  private rightShown(): boolean {
    return this.right.current !== null || this.window("right") !== undefined;
  }
  private moveRightFromWindow(): void {
    const neighbor = this.neighborSplit("right");
    if (neighbor) {
      this.focusSplit(neighbor);
      return;
    }
    if (this.rightShown()) this.focus("right");
  }
  private moveDown(): void {
    const active = this.state.active;
    if (active === "prompt" && this.promptOrigin === "right") {
      if (this.state.promptImage === null) this.enterPromptImages();
      return;
    }
    const source = active;
    if (source !== "tree") {
      const neighbor = this.neighborSplit("down");
      if (neighbor) {
        this.focusSplit(neighbor);
        return;
      }
    }
    if (active === "prompt") {
      if (this.state.promptImage === null) this.enterPromptImages();
      return;
    }
    this.focus("prompt");
  }
  private moveUp(): void {
    const active = this.state.active;
    const source = active === "prompt" && this.promptOrigin === "right" ? "right" : active;
    if (source !== "tree") {
      const neighbor = this.neighborSplit("up");
      if (neighbor) {
        this.focusSplit(neighbor);
        return;
      }
    }
    if (this.state.promptImage !== null) {
      this.focus("prompt");
      return;
    }
    this.focus(
      this.lastConversationSide === SIDE_FILE && this.window(SIDE_FILE) ? SIDE_FILE : "main",
    );
  }
  currentLine(side = this.state.active): LineInfo | undefined {
    const window = this.window(side);
    return window?.lines()[window.position().line];
  }
  placeRecord(
    side: string,
    seq: number,
    seqLine: number,
    column: number,
  ): boolean | Promise<boolean> {
    const line = this.openRecordLine(side, seq, seqLine);
    if (line instanceof Promise)
      return line.then((resolved) => {
        if (resolved === null) return false;
        this.place(side, resolved, column);
        return true;
      });
    if (line === null) return false;
    this.place(side, line, column);
    return true;
  }
  private openRecordLine(
    side: string,
    seq: number,
    seqLine?: number,
  ): number | null | Promise<number | null> {
    const window = this.window(side);
    const opened = window && this.recordOpeners.get(window.view)?.(seq, seqLine);
    if (opened instanceof Promise) {
      return opened.then((target) => {
        this.window(side)?.flush?.();
        return target
          ? findSeqLine(this.windowLines(side), target.seq, target.seqLine)
          : findSeqLine(this.windowLines(side), seq, seqLine);
      });
    }
    if (opened) window?.flush?.();
    return opened
      ? findSeqLine(this.windowLines(side), opened.seq, opened.seqLine)
      : findSeqLine(this.windowLines(side), seq, seqLine);
  }
  windowPosition(side: string): SavedPosition | undefined {
    return this.window(side)?.position();
  }
  currentColumn(side = this.state.active): number {
    return this.window(side)?.position().column ?? 0;
  }
  place(side: string, line: number, column: number): void {
    this.window(side)?.place({ line, column, topLine: line });
  }
  flashLines(side: string, range: FlashRange | null): void {
    this.window(side)?.flash?.(range);
  }
  context(side = this.state.active): ActionContext {
    const window = this.window(side);
    const range = window?.selectionLines?.();
    const selectedLines =
      range && window ? window.lines().slice(range[0], range[1] + 1) : undefined;
    const quote = window?.selectedQuote?.();
    const context: ActionContext = {
      window: side,
      view: window?.view ?? "",
      line: window?.position().line ?? 0,
      ...(quote === undefined ? {} : { quote }),
      ...(range && selectedLines
        ? {
            selectedLines,
            ...(window?.items
              ? {
                  selection: {
                    mode: "line" as const,
                    ranges: selectedLines.map((line, index) => ({
                      line: range[0] + index,
                      from: 0,
                      to: line.text.length,
                    })),
                  },
                }
              : {}),
          }
        : {}),
    };
    this.contextSplits.set(context, this.splitWindows.focused);
    return context;
  }
  windowLines(side = this.state.active): readonly LineInfo[] {
    return this.window(side)?.lines() ?? [];
  }
  flushWindow(side = this.state.active): void {
    this.window(side)?.flush?.();
  }
  registerWindowPrompt(view: string, prompt: () => PromptSpec | undefined): () => void {
    this.windowPrompts.set(view, prompt);
    return () => {
      if (this.windowPrompts.get(view) === prompt) this.windowPrompts.delete(view);
    };
  }
  registerRecordOpener(view: string, open: RecordOpener): () => void {
    this.recordOpeners.set(view, open);
    return () => {
      if (this.recordOpeners.get(view) === open) this.recordOpeners.delete(view);
    };
  }
  registerUnfoldedLines(view: string, lines: () => readonly LineInfo[]): () => void {
    this.unfoldedLineSources.set(view, lines);
    return () => {
      if (this.unfoldedLineSources.get(view) === lines) this.unfoldedLineSources.delete(view);
    };
  }
  unfoldedLines(view: string): readonly LineInfo[] {
    return this.unfoldedLineSources.get(view)?.() ?? [];
  }
  registerActionInterceptor(name: string, interceptor: ActionInterceptor): () => void {
    const entries = this.interceptors.get(name) ?? new Set<ActionInterceptor>();
    entries.add(interceptor);
    this.interceptors.set(name, entries);
    this.update({});
    return () => {
      entries.delete(interceptor);
      if (!entries.size) this.interceptors.delete(name);
      this.update({});
    };
  }
  private runnable(
    action: ActionDef | undefined,
    name: string,
    view: string,
    prompt: boolean,
    marks: boolean,
  ): boolean {
    const conversationOpen = this.activeConversation() !== null;
    const screenConversationOpen = this.routeConversation() !== null;
    const projectOpen = this.projectOpen();
    const marked =
      action !== undefined &&
      (!marks || !action.requiresConversation || conversationOpen) &&
      (!marks || !action.requiresConversationOrProject || screenConversationOpen || projectOpen);
    return (
      marked &&
      action !== undefined &&
      (!prompt || action.fromPrompt === true || name === "cmdline") &&
      (!action.views || action.views.includes(view))
    );
  }
  canRun(name: string, view: string, prompt = false): boolean {
    return (
      (!prompt &&
        [...(this.interceptors.get(name) ?? [])].some((entry) =>
          this.interceptorMatches(entry, view),
        )) ||
      this.runnable(this.actions.get(name), name, view, prompt, true)
    );
  }
  private projectOpen(): boolean {
    const route = parseRoute(this.options.url ?? "/");
    return route.kind === "project" && !!route.id;
  }
  run(name: string, context = this.context()): Promise<void> {
    const invoke = () => this.runAction(name, context);
    return this.track(
      this.menuTarget(name, context.view) === undefined
        ? invoke()
        : this.runMenu(context.window, invoke),
    );
  }
  runMenu(side: string, run: () => Promise<void>): Promise<void> {
    return this.busy(side) ? Promise.resolve() : this.withPending(side, run);
  }
  private async withPending(side: string, run: () => Promise<void>): Promise<void> {
    this.pending.set(side, (this.pending.get(side) ?? 0) + 1);
    this.update({});
    try {
      await run();
    } finally {
      const remaining = this.pending.get(side)! - 1;
      if (remaining) this.pending.set(side, remaining);
      else this.pending.delete(side);
      this.update({});
    }
  }
  private track(operation: Promise<void>): Promise<void> {
    if (this.deliveringKeys) this.operations.push(operation);
    return operation;
  }
  private async runAction(name: string, context: ActionContext): Promise<void> {
    const action = this.actions.get(name);
    const fromPrompt = this.state.active === "prompt";
    const interceptors = this.interceptors.get(name);
    const allowed =
      (!fromPrompt &&
        !!interceptors &&
        [...interceptors].some((entry) => this.interceptorMatches(entry, context.view))) ||
      this.runnable(action, name, context.view, fromPrompt, false);
    if (!allowed) return;
    await this.perform(async () => {
      if (!fromPrompt && interceptors)
        for (const interceptor of interceptors)
          if (
            this.interceptorMatches(interceptor, context.view) &&
            (await interceptor.run(context))
          )
            return;
      if (!action || (action.views && !action.views.includes(context.view))) return;
      if (action.confirm) this.confirm(action.confirm, context, () => action.run(context));
      else await action.run(context);
    });
  }
  private async perform(run: () => void | Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.notify(error instanceof Error ? error.message : "操作に失敗しました", "error");
    }
  }
  confirm(
    text: string,
    context: ActionContext,
    run: () => void | Promise<void>,
    choicesInText?: boolean,
    workspaceDetails?: ReactNode,
  ): () => void {
    if (
      this.state.workspaceMenu ||
      (!workspaceDetails &&
        (this.state.workspaceMode ||
          (this.state.active === "prompt" && this.state.prompt?.registration)))
    )
      return () => {};
    this.changeKeymapInput();
    const owner = this.outputWindowForContext(context);
    if (this.state.command !== null && this.state.commandOwner === owner) this.closeCommand();
    const confirmation = { text, context, choicesInText, workspaceDetails };
    this.confirmed = run;
    this.update({ confirmation, confirmationOwner: owner });
    return () => {
      if (this.state.confirmation === confirmation) this.dismissConfirmation();
    };
  }
  dismissConfirmation(): void {
    if (!this.state.confirmation) return;
    this.confirmed = undefined;
    this.keymapConfirmation = undefined;
    this.update({ confirmation: null, confirmationOwner: null });
  }
  answer(
    event: Pick<KeyboardEvent, "key" | "isComposing" | "ctrlKey" | "altKey" | "metaKey"> & {
      repeat?: boolean;
    },
  ): boolean {
    const confirmation = this.state.confirmation;
    const run = this.confirmed;
    if (!confirmation || !run) return false;
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return true;
    this.dismissConfirmation();
    this.restoreInputFocus(confirmation.context.window);
    if (
      event.key === "y" &&
      !event.repeat &&
      !event.isComposing &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      void this.withPending(confirmation.context.window, () => this.perform(run));
    }
    return true;
  }
  focusFromPointer(side: string, splitId = this.splitWindows.focused): void {
    this.resetInput();
    if (splitId !== this.splitWindows.focused) this.focusSplit(splitId, side);
    else this.focus(side);
  }
  openFromPointer(
    side: string,
    line: number,
    buttonOpen?: () => void | Promise<void>,
    splitId?: string,
  ): void {
    const handle = this.windows.get(this.windowKey(side, splitId))?.handle;
    if (!handle || this.busy(side) || this.state.confirmation) return;
    this.focusFromPointer(side, splitId);
    if (handle.position().line !== line) handle.moveCursor?.(line);
    if (buttonOpen) {
      this.update({ number: "" });
      this.runOpen(side, buttonOpen);
      return;
    }
    this.open();
  }
  private runOpen(side: string, open: () => void | Promise<void>): void {
    void this.track(
      this.runMenu(side, () =>
        Promise.resolve()
          .then(open)
          .catch((error: unknown) => {
            this.notify(error instanceof Error ? error.message : "開けませんでした", "error");
          }),
      ),
    );
  }
  open(options: { keepCursor?: boolean } = {}): void {
    const side = this.state.active;
    const handle = this.window(side);
    if (!handle || this.busy(side)) return;
    const lines = handle.lines();
    const number = this.state.number;
    const numbered = number
      ? numberedMenu(lines, Number(number), this.outerMenu(side, handle.view))
      : { line: lines[handle.position().line], index: handle.position().line };
    const chosen = numbered && "line" in numbered ? numbered : null;
    const current = this.currentMenu(chosen?.line, handle.view, side);
    this.update({ number: "" });
    if (!current) return;
    if (numbered && "outer" in numbered) {
      this.runOuter(side, numbered.outer);
      return;
    }
    if (number && !chosen) {
      this.notify(`${number} 番の操作は、この画面にありません`, "error");
      return;
    }
    if (!chosen?.line) return;
    if (!number && chosen.line.kind === "field") {
      handle.items?.openField();
      return;
    }
    const source = this.context(side);
    if (
      !number &&
      this.options.openMarked?.({ ...source, markLines: handle.markLines?.(source.line) })
    )
      return;
    if (!number && handle.toggleFold?.()) return;
    if (number && !options.keepCursor && handle.position().line !== chosen.index)
      handle.moveCursor?.(chosen.index);
    const { line } = chosen;
    if (line.open) {
      const open = line.open;
      this.runOpen(side, open);
    } else if (line.action) {
      const name = line.action;
      const context = this.context(side);
      if (number)
        context.selectedLines = source.selectedLines ?? lines.slice(source.line, source.line + 1);
      if (this.actions.get(name)?.confirm) void this.run(name, context);
      else void this.track(this.runMenu(side, () => this.runAction(name, context)));
    } else if (line.target) {
      if (this.options.openTarget?.(line.target, this.context(side))) return;
      this.pushJump(side, handle.position().line);
      void this.navigate(line.target.url);
    } else if (!number && line.kind !== "menu") {
      const images = handle.markdownImages?.();
      if (images) {
        this.openImageModal(images.urls, images.index, "image", images.descriptions);
        return;
      }
      const diagrams = handle.markdownDiagrams?.();
      if (diagrams) this.openImageModal(diagrams.urls, diagrams.index, "diagram");
    }
  }
  private stepMenu(direction: 1 | -1): void {
    const handle = this.window(this.state.active);
    if (!handle) return;
    const line = handle.position().line;
    const next = stepMenu(handle.lines(), line, direction);
    if (next !== line) handle.moveCursor?.(next);
  }
  private stepImageRow(direction: 1 | -1): void {
    const handle = this.window(this.state.active);
    if (!handle) return;
    const line = handle.position().line;
    const run = imageRun(handle.lines(), line);
    if (!run) return;
    const next = Math.max(run.start, Math.min(run.end - 1, line + direction));
    if (next !== line) handle.moveCursor?.(next);
  }
  private stepField(delta: number): void {
    const count = Number(this.state.number) || 1;
    if (this.state.number) this.update({ number: "" });
    this.window(this.state.active)?.items?.stepField(delta * count);
  }
  receiveItemKey(event: KeyboardEvent, side: string, view: string, target: ItemKeyTarget): void {
    const consume = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (this.answer(event)) {
      consume();
      return;
    }
    if (event.isComposing || event.defaultPrevented) return;
    if (this.state.resize !== null) {
      if (event.metaKey) return;
      const token = this.bindingKey(event);
      if (!token) return;
      consume();
      this.resizeKey(token);
      return;
    }
    const token = this.bindingKey(event);
    if (!token) return;
    const { prefix, number } = this.state;
    if (!prefix && /^\d$/.test(token) && (number !== "" || token !== "0")) {
      consume();
      this.update({ number: number + token });
      return;
    }
    const full = `${prefix}${token}`;
    const visual = target.visual();
    const inVisual: ReturnType<typeof this.matchInputKeys> = visual
      ? this.matchInputKeys("visual", view, full)
      : { matches: [], exact: undefined, stale: false };
    const inNormal = this.matchInputKeys(
      "normal",
      view,
      full,
      false,
      visual ? undefined : this.currentLine(side)?.kind,
    );
    const normal = inNormal.matches.filter(({ to, keys }) => {
      if (target.acceptsKey && !parseKeys(keys)?.every(target.acceptsKey)) return false;
      if (!visual || !to || !("action" in to)) return true;
      if (this.visualActions.has(to.action)) return false;
      if (to.action !== "open" || number) return true;
      const line = this.currentLine(side);
      return !line?.action || !!line.open || !this.visualActions.has(line.action);
    });
    const exact = this.preferredBinding([...inVisual.matches, ...normal], full);
    if (token === "<Esc>" && (prefix || !exact)) {
      consume();
      this.update({ prefix: "", number: "", notice: null });
      target.escape();
      return;
    }
    if (exact?.to) {
      consume();
      this.update({ prefix: "" });
      if ("keys" in exact.to) {
        this.feedItemKeys(parseKeys(exact.to.keys) ?? [], target);
        return;
      }
      const action = exact.to.action;
      if (action === "open") {
        if (!number && target.beforeOpen?.()) return;
        this.open({ keepCursor: visual });
        if (visual) target.exitVisual();
        return;
      }
      const ranged = visual && inVisual.exact !== undefined && this.actions.describe(action)?.range;
      const selected = { ...this.context(side), view };
      const quoting = action === "stock.question" || action === "stock.instruct";
      const count = this.state.number ? { count: Number(this.state.number) } : {};
      if (visual && (!ranged || quoting)) target.exitVisual();
      if (!action.startsWith("field.")) this.update({ number: "" });
      void this.run(
        action,
        ranged || quoting ? selected : { ...this.context(side), view, ...count },
      );
      return;
    }
    if (inVisual.matches.length + normal.length > 0 || full === this.leader || full === "<C-w>") {
      consume();
      this.waitForKey(view, full, [
        ...new Set(
          this.bindings.flatMap((entry) => {
            if (
              normal.includes(entry) &&
              !inVisual.matches.some((other) => other.keys.startsWith(entry.keys))
            )
              return [entry];
            const selected = inVisual.matches.find(
              (other) =>
                other.keys === entry.keys &&
                other.to &&
                "action" in other.to &&
                entry.to &&
                "action" in entry.to &&
                entry.to.action === other.to.action,
            );
            if (selected) return [selected];
            return inVisual.matches.includes(entry) ? [entry] : [];
          }),
        ),
      ]);
      return;
    }
    if (inNormal.stale || inVisual.stale) {
      consume();
      this.discardStaleKeys(side);
      return;
    }
    this.update({ prefix: "" });
    if (
      prefix.startsWith(this.leader) ||
      prefix.startsWith(defaultLeader) ||
      prefix.startsWith("<C-w>")
    ) {
      consume();
      return;
    }
    if (this.feedItemKeys([...(prefix ? (parseKeys(prefix) ?? []) : []), token], target)) consume();
  }
  private feedItemKeys(keys: string[], target: ItemKeyTarget): boolean {
    let handled = false;
    for (const key of keys) {
      const count = this.state.number ? Number(this.state.number) : undefined;
      if (target.builtin(key, count)) handled = true;
    }
    return handled;
  }
  private searchTarget(side: string, splitId?: string) {
    return side === "prompt" ? undefined : this.window(side, splitId)?.items;
  }
  openItemSearch(side: string, direction: 1 | -1): void {
    if (!this.startCommand(direction === 1 ? "/" : "?")) return;
    const splitId = side === "main" || side === SIDE_FILE ? this.splitWindows.focused : undefined;
    this.itemSearch = { side, direction, owner: this.searchTarget(side, splitId), splitId };
    if (this.commandText) this.commandInput(this.commandText);
  }
  private currentItemSearch() {
    const search = this.itemSearch;
    return search?.owner && search.owner === this.searchTarget(search.side, search.splitId)
      ? search
      : null;
  }
  searchingItems(side: string, splitId?: string): boolean {
    const search = this.currentItemSearch();
    if (!search || search.side !== side) return false;
    if (side !== "main" && side !== SIDE_FILE) return true;
    return (search.splitId ?? this.splitWindows.focused) === (splitId ?? this.splitWindows.focused);
  }
  commandInput(value: string): void {
    this.commandText = value;
    const search = this.currentItemSearch();
    search?.owner?.search(value, search.direction, true);
  }
  busy(side: string): boolean {
    return this.pending.has(side);
  }
  returnPoint(): ReturnPoint {
    const side = this.state.active;
    const handle = side === "prompt" ? undefined : this.window(side);
    const position = handle?.position();
    return { side, ...(position ? { position, line: handle!.lines()[position.line] } : {}) };
  }
  openImageModal(
    urls: readonly string[],
    index: number,
    kind: "image" | "diagram" = "image",
    descriptions?: readonly (string | undefined)[],
  ): void {
    if (this.state.confirmation || this.state.modal || this.state.commandShell) return;
    this.imageReturn = this.returnPoint();
    const stored = descriptions
      ? descriptions.some((description) => description !== undefined)
        ? [...descriptions]
        : undefined
      : undefined;
    this.update({
      imageModal: {
        urls: [...urls],
        index,
        ...(kind === "diagram" ? { kind } : {}),
        ...(stored ? { descriptions: stored } : {}),
      },
    });
  }
  setModalScroller(element: HTMLElement | null, verticalOnly = false): void {
    this.modalScroller = element ? { element, verticalOnly } : null;
  }
  private scrollModal(left: number, top: number): void {
    const scroller = this.modalScroller;
    if (!scroller) return;
    if (!scroller.verticalOnly) scroller.element.scrollLeft += left;
    scroller.element.scrollTop += top;
  }
  openModal(modal: FeatureModal, back = this.returnPoint()): boolean {
    if (
      this.state.confirmation ||
      this.state.imageModal ||
      this.state.modal ||
      this.state.commandShell
    )
      return false;
    this.modalReturn = back;
    this.update({ modal, modalInsert: false });
    return true;
  }
  setModalInsert(modal: FeatureModal, insert: boolean): void {
    if (this.state.modal === modal && this.state.modalInsert !== insert)
      this.update({ modalInsert: insert });
  }
  closeModal(modal: FeatureModal, restore = true): void {
    if (this.state.modal !== modal) return;
    const back = this.modalReturn;
    this.modalReturn = null;
    this.update({ modal: null, modalInsert: false });
    if (restore) this.returnTo(back);
  }
  private stepImage(step: number): void {
    const modal = this.state.imageModal;
    if (!modal) return;
    const index = Math.max(0, Math.min(modal.index + step, modal.urls.length - 1));
    if (index !== modal.index) this.update({ imageModal: { ...modal, index } });
  }
  closeImageModal(): void {
    if (!this.state.imageModal) return;
    const back = this.imageReturn;
    this.imageReturn = null;
    this.update({ imageModal: null });
    this.returnTo(back);
  }
  private returnTo(back: ReturnPoint | null): void {
    if (back?.side === "prompt") {
      if (!this.state.prompt) this.focusMain();
      else if (this.state.promptImage !== null)
        this.activePromptCallback(this.promptImagesFocuses)?.();
      return;
    }
    if (back && this.closedTree(back.side)) {
      this.focusMain();
      return;
    }
    const handle = back && this.window(back.side);
    if (!back?.position || !handle) return;
    this.focus(back.side);
    const { line, column, topLine } = back.position;
    const same = (info: LineInfo | undefined) =>
      info !== undefined &&
      info.id === back.line?.id &&
      info.seq === back.line?.seq &&
      info.seqLine === back.line?.seqLine &&
      info.text === back.line?.text;
    const lines = handle.lines();
    const found = same(lines[line]) ? line : lines.findIndex(same);
    handle.place(
      found < 0 ? back.position : { line: found, column, topLine: topLine + found - line },
      { returnToId: back.position.id },
    );
  }
  openCommand(initial?: string): void {
    this.startCommand(":", initial);
  }
  private startCommand(prefix: ":" | "/" | "?", initial?: string): boolean {
    if (this.state.commandShell !== null) return false;
    const owner = this.outputWindowForActive(this.state.active);
    if (this.state.command !== null && this.state.commandOwner === owner) {
      this.focusCommandLine();
      return false;
    }
    if (this.state.command !== null) this.closeCommand(false);
    this.currentItemSearch()?.owner?.endSearch();
    this.commandRetry = null;
    this.itemSearch = null;
    this.commandOrigin = this.state.active;
    this.commandSplitId = this.splitWindows.focused;
    this.commandText = initial ?? this.pausedCommands.get(prefix) ?? "";
    this.pausedCommands.delete(prefix);
    this.update({
      command: this.commandText,
      commandId: ++this.commandRevision,
      mode: "COMMAND",
      prefix: "",
      commandPrefix: prefix,
      commandOwner: owner,
      commandFocused: true,
    });
    return true;
  }
  pauseCommand(): void {
    if (this.state.command === null) return;
    if (this.state.commandOwner !== this.outputWindowForActive(this.state.active)) return;
    const restoreFocus = this.state.commandFocused;
    this.pausedCommands.set(this.state.commandPrefix ?? ":", this.commandText);
    this.closeCommand(false);
    if (restoreFocus) this.focus(this.state.active);
  }
  closeCommand(restoreFocus = true): void {
    this.commandRevision++;
    this.commandRetry = null;
    const item = this.currentItemSearch();
    this.itemSearch = null;
    item?.owner?.endSearch();
    this.update({
      command: null,
      commandOwner: null,
      commandFocused: false,
      mode: "NORMAL",
    });
    if (restoreFocus) this.restoreInputFocus(this.commandOrigin);
  }
  async command(input: string): Promise<void> {
    if (this.itemSearch) {
      const item = this.currentItemSearch();
      this.itemSearch = null;
      this.closeCommand();
      if (!item) return;
      if (input === "") item.owner?.endSearch();
      else {
        this.lastSearch = { query: input, direction: item.direction };
        item.owner?.search(input, item.direction, false);
      }
      return;
    }
    const retry = this.commandRetry?.input === input ? this.commandRetry.run : null;
    this.positions.addCommand(input);
    this.closeCommand();
    const revision = this.commandRevision;
    const right = this.right.openingRevision();
    const promptId = this.state.promptId;
    try {
      if (retry) {
        await retry();
        return;
      }
      await executeCommand(input, {
        actions: this.actions,
        commands: this.commands,
        notify: this.notify,
        quit: () => {
          if (this.closeSideFile()) return;
          const rightPrompt =
            this.state.active === "prompt" && this.promptOrigin === "right" && !this.rightClosed;
          if (this.state.active === "right" || rightPrompt) {
            this.closeRight();
            return;
          }
          if (this.splitWindows.ids().length >= 2) {
            this.closeSplitWindow();
            return;
          }
          if (this.right.current) this.closeRight();
          else this.back();
        },
        jump: (line) =>
          this.window(this.state.active)?.place(
            { line, column: 0, topLine: line },
            { select: true, firstCharacter: true },
          ),
        save: (entry) => this.proposeKeymap(entry, this.context(this.commandOrigin)),
        shell: (command, read) => this.openCommandShell(command, read),
      });
    } catch (error) {
      if (error instanceof CommandRetry) {
        if (
          this.commandRevision !== revision ||
          this.right.openingRevision() !== right ||
          this.state.promptId !== promptId
        )
          return;
        this.openCommand(input);
        this.commandRetry = { input, run: error.run };
      }
      this.notify(error instanceof Error ? error.message : "コマンドの実行に失敗しました", "error");
    }
  }
  openCommandShell(command: string, read = false): void {
    if (this.state.commandShell !== null) return;
    if (this.state.confirmation || this.state.imageModal || this.state.modal) return;
    let target: { handle: ShellReadHandle; started: ShellReadTarget } | null = null;
    if (read) {
      const splitId = this.commandSplitId ?? this.splitWindows.focused;
      this.refreshFinishText(splitId);
      const handle = this.shellReads.get(splitId) ?? this.shellReads.get(this.splitWindows.focused);
      const started =
        this.commandOrigin === "prompt" && this.state.prompt !== null
          ? (handle?.snapshot() ?? null)
          : null;
      if (!handle || !started) {
        this.notify(shellReadNotInput, "error");
        return;
      }
      target = { handle, started };
    }
    this.commandShellOrigin = this.commandOrigin;
    this.commandShellRevision += 1;
    this.commandShellConnectionSent = false;
    this.commandShellConnection = null;
    this.commandShellFilter = new CommandShellOutput();
    this.commandShellRead = target;
    this.applyCommandShellEvent({ type: "open", command, read });
  }
  measureCommandShell(size: { cols: number; rows: number }): void {
    const state = this.state.commandShell;
    if (!state || state.phase !== "starting") return;
    const cols = Math.max(2, Math.min(500, size.cols));
    const rows = Math.max(1, Math.min(200, size.rows));
    const next = { ...state, cols, rows };
    this.update({ commandShell: next });
    if (!this.commandShellConnectionSent) void this.connectCommandShell();
  }
  resizeCommandShell(size: { cols: number; rows: number }): void {
    const state = this.state.commandShell;
    if (!state || state.phase === "closed") return;
    const cols = Math.max(2, Math.min(500, size.cols));
    const rows = Math.max(1, Math.min(200, size.rows));
    if (cols === state.cols && rows === state.rows) return;
    const result = transition(state, { type: "resize", cols, rows });
    let next = result.state;
    if (!this.commandShellConnectionSent && next.phase === "starting")
      next = { ...next, pendingResize: false };
    this.update({ commandShell: next });
    if (next.phase === "running") this.commandShellConnection?.send({ type: "resize", cols, rows });
  }
  setCommandShellScroller(
    scroller: {
      line(delta: 1 | -1): void;
      page(delta: 1 | -1): void;
      edge(which: "home" | "end"): void;
    } | null,
  ): void {
    this.commandShellScroller = scroller;
  }
  closeCommandShellFromGround(): void {
    if (this.state.commandShell === null) return;
    this.applyCommandShellEvent({ type: "close" });
  }
  receiveCommandShellKey = (event: KeyboardEvent): boolean => {
    const state = this.state.commandShell;
    if (!state || event.metaKey) return false;
    event.preventDefault();
    if (event.isComposing) return true;
    const key = event.key;
    if (event.ctrlKey && (key === "c" || key === "C")) {
      if (state.phase === "starting" || state.phase === "running")
        this.applyCommandShellEvent({ type: "request" });
      return true;
    }
    if (key === "Escape" || (event.ctrlKey && key === "[")) {
      if (!event.repeat) this.applyCommandShellEvent({ type: "close" });
      return true;
    }
    if (key === "Enter") {
      if (!event.repeat && (state.phase === "result" || state.phase === "failure"))
        this.applyCommandShellEvent({ type: "close" });
      return true;
    }
    if (key === "ArrowUp" || key === "k") this.commandShellScroller?.line(-1);
    else if (key === "ArrowDown" || key === "j") this.commandShellScroller?.line(1);
    else if (key === "PageUp") this.commandShellScroller?.page(-1);
    else if (key === "PageDown") this.commandShellScroller?.page(1);
    else if (key === "Home") this.commandShellScroller?.edge("home");
    else if (key === "End") this.commandShellScroller?.edge("end");
    return true;
  };
  private async connectCommandShell(): Promise<void> {
    const port = this.options.shell;
    const revision = this.commandShellRevision;
    this.commandShellConnectionSent = true;
    if (!port) {
      this.applyCommandShellEvent({ type: "failure", reason: commandShellTargetMissing });
      return;
    }
    let target: CommandShellTarget | null;
    try {
      target = await port.resolveTarget();
    } catch {
      target = null;
    }
    if (revision !== this.commandShellRevision) return;
    const current = this.state.commandShell;
    if (!current || current.phase !== "starting") return;
    if (!target) {
      this.applyCommandShellEvent({ type: "failure", reason: commandShellTargetMissing });
      return;
    }
    const connection = port.connect(
      { ...target, command: current.command, cols: current.cols, rows: current.rows },
      {
        frame: (frame) => this.receiveCommandShellFrame(revision, frame),
        close: () => this.commandShellClosed(revision),
      },
    );
    if (revision !== this.commandShellRevision) {
      connection.close();
      return;
    }
    this.commandShellConnection = connection;
  }
  private receiveCommandShellFrame(revision: number, frame: CommandShellFrame): void {
    if (revision !== this.commandShellRevision) return;
    if (!this.state.commandShell) return;
    if (frame.type === "started") {
      this.applyCommandShellEvent({
        type: "response",
        kind: "started",
        shell: frame.shell,
        cwd: frame.cwd,
      });
      this.flushCommandShellPending();
      return;
    }
    if (frame.type === "output") {
      const filter = this.commandShellFilter;
      if (!filter) return;
      const appended = filter.write(frame.data);
      if (filter.error === commandShellOutputTooLong)
        this.applyCommandShellEvent({ type: "response", kind: "overflow" });
      else if (filter.error === commandShellUnreadable)
        this.applyCommandShellEvent({ type: "response", kind: "unreadable" });
      else if (filter.error) this.applyCommandShellEvent({ type: "failure", reason: filter.error });
      else this.applyCommandShellEvent({ type: "response", kind: "output", data: appended });
      return;
    }
    if (frame.type === "exit") {
      this.applyCommandShellEvent({
        type: "response",
        kind: "exit",
        code: frame.code,
        signal: frame.signal,
      });
      return;
    }
    if (frame.message === commandShellRemoved) this.applyCommandShellEvent({ type: "removed" });
    else this.applyCommandShellEvent({ type: "failure", reason: frame.message });
  }
  private flushCommandShellPending(): void {
    const state = this.state.commandShell;
    if (!state || state.phase !== "running") return;
    let next = state;
    if (next.pendingInterrupt) {
      this.commandShellConnection?.send({ type: "interrupt" });
      next = { ...next, pendingInterrupt: false };
    }
    if (next.pendingResize) {
      this.commandShellConnection?.send({ type: "resize", cols: next.cols, rows: next.rows });
      next = { ...next, pendingResize: false };
    }
    if (next !== state) this.update({ commandShell: next });
  }
  private commandShellClosed(revision: number): void {
    if (revision !== this.commandShellRevision) return;
    const state = this.state.commandShell;
    if (!state || (state.phase !== "starting" && state.phase !== "running")) return;
    this.commandShellConnection = null;
    this.applyCommandShellEvent({ type: "failure", reason: commandShellDisconnected });
  }
  private applyCommandShellEvent(event: CommandShellEvent): void {
    const current = this.state.commandShell;
    if (!current && event.type !== "open") return;
    const result = transition(current ?? closedCommandShell(), event);
    if (result.state.phase === "closed") this.update({ commandShell: null });
    else this.update({ commandShell: result.state });
    const effect = result.effect;
    if (effect === "abort" || effect === "return") {
      this.closeCommandShellConnection();
      this.commandShellRead = null;
      this.restoreInputFocus(this.commandShellOrigin);
    } else if (effect === "read") {
      this.closeCommandShellConnection();
      if (event.type === "response" && event.kind === "exit")
        this.finishShellRead(event.code, event.signal);
    } else if (effect === "discard" || effect === "fail") {
      this.closeCommandShellConnection();
      this.commandShellRead = null;
    }
    if (effect === "send" && event.type === "request")
      this.commandShellConnection?.send({ type: "interrupt" });
    if (effect === "resize" && result.state.phase === "running")
      this.commandShellConnection?.send({
        type: "resize",
        cols: result.state.cols,
        rows: result.state.rows,
      });
  }
  private finishShellRead(code: number, signal: number | null): void {
    const read = this.commandShellRead;
    this.commandShellRead = null;
    const filter = this.commandShellFilter;
    this.commandShellFilter = null;
    if (!read) {
      this.restoreInputFocus(this.commandShellOrigin);
      return;
    }
    const current = read.handle.current();
    const decision = decideShellRead({
      exit: { code, signal },
      text: filter?.appendText ?? "",
      started: read.started,
      current,
    });
    if (decision.kind === "message") {
      this.restoreInputFocus(this.commandShellOrigin);
      this.notify(decision.message, "error");
      return;
    }
    if (decision.kind === "blocked") {
      this.restoreInputFocus(this.commandShellOrigin);
      return;
    }
    if (decision.kind === "append") {
      const applied = read.handle.append(decision.plan);
      this.restoreInputFocus(this.commandShellOrigin);
      if (!applied) this.notify(shellReadChanged, "error");
      return;
    }
    this.restoreInputFocus(this.commandShellOrigin);
  }
  private closeCommandShellConnection(): void {
    this.commandShellRevision += 1;
    const connection = this.commandShellConnection;
    this.commandShellConnection = null;
    connection?.close();
  }
  changeKeymapInput(): void {
    this.keymapInputRevision++;
    this.keymapConfirmation?.();
  }
  private keymapOrigin() {
    const opening = this.screenOpening();
    const input = this.keymapInputRevision;
    return () =>
      this.screenOpening() === opening &&
      this.keymapInputRevision === input &&
      !this.state.commandFocused;
  }
  private async proposeKeymap(
    entry: KeymapEntry,
    context: ActionContext,
    base = this.keymapLoaded ? this.configured : undefined,
    approved: string[] = [],
  ): Promise<void> {
    const active = this.keymapOrigin();
    const result = await this.saveKeymap({ kind: "command", entry }, base, approved, active);
    if (!active()) return;
    if (result.kind === "confirm") {
      this.keymapConfirmation = this.confirm(
        result.message + " (y: 新しい割り当て / n: 今のまま)",
        context,
        () => this.proposeKeymap(entry, context, result.base, result.approved),
        true,
      );
    } else if (result.kind === "saved") this.notify("キーの割り当てを保存しました");
    else if (result.kind !== "cancel") this.notify(result.message, "error");
  }
  confirmKeymapReset(context: ActionContext): void {
    const base = this.configured;
    const plan = planChange(base, { kind: "reset" }, this.actions);
    if (plan.kind !== "confirm") return;
    this.keymapConfirmation = this.confirm(
      "キーの割り当てを既定に戻しますか?",
      context,
      async () => {
        const active = this.keymapOrigin();
        const result = await this.saveKeymap({ kind: "reset" }, base, plan.approved, active);
        if (!active()) return;
        if (result.kind === "stale") this.confirmKeymapReset(context);
        if (result.kind === "error") this.notify(result.message, "error");
      },
    );
  }
  saveKeymap(
    change: KeymapChange,
    initial?: KeymapConfig,
    approved: string[] = [],
    active: () => boolean = () => true,
    onSending?: (sending: boolean) => void,
  ): Promise<KeymapSaveResult> {
    const followLocalWrite = (before: KeymapConfig, after: KeymapConfig) => {
      if (initial && !changedTarget(initial, before, change, this.actions)) initial = after;
    };
    if (change.kind === "command" && !approved.length) this.waitingCommands.add(followLocalWrite);
    const save = async (): Promise<KeymapSaveResult> => {
      this.waitingCommands.delete(followLocalWrite);
      const port = this.options.keymap;
      if (!port) throw new Error("キーの設定はまだ保存できません");
      if (port.replace && port.loadLatest) this.keymapVersion++;
      const base = initial ?? (await port.load());
      for (;;) {
        const latest = port.replace ? await port.loadLatest?.() : undefined;
        const current =
          latest ?? (port.replace ? await port.load() : this.keymapLoaded ? this.configured : base);
        this.adoptKeymap(current);
        if (!active()) return { kind: "cancel" };
        if (changedTarget(base, current, change, this.actions)) {
          return {
            kind: "stale",
            message: "別の端末で変更されました。最新の値でやり直してください",
          };
        }
        const plan = planChange(current, change, this.actions, approved);
        if (plan.kind === "error") return plan;
        if (plan.kind === "confirm") return { ...plan, base };
        if (plan.config === current) return { kind: "saved" };
        const { entries, leader } = plan.config;
        onSending?.(true);
        if (port.replace) {
          const saved =
            current.leader === undefined &&
            leader === defaultLeader &&
            latest?.revision === undefined
              ? await port.replace(entries)
              : await port.replace(entries, latest?.revision, leader);
          if (saved === null) {
            onSending?.(false);
            continue;
          }
          this.adoptKeymap(saved);
        } else {
          for (const addition of entries.slice(current.entries.length)) await port.save(addition);
          this.adoptKeymap(plan.config);
        }
        this.waitingCommands.forEach((follow) => follow(current, this.configured));
        this.keymapVersion++;
        return { kind: "saved" };
      }
    };
    const result = this.keymapWrite.then(save);
    this.keymapWrite = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  syncPromptSource(
    previous: string,
    next: string,
    preserve = false,
    splitId = this.promptHostKey(),
  ): void {
    if (previous === next || this.promptText(splitId) === next) return;
    if (!preserve && this.promptText(splitId) === previous)
      this.replacePromptText(next, false, splitId);
  }
  refreshFinishText(splitId = this.promptHostKey()): boolean {
    const prompt = this.promptStateFor(splitId)?.prompt ?? null;
    const binding = prompt?.draftBinding;
    if (binding?.kind !== "finish") return false;
    const text = binding.currentText();
    if (text === this.promptText(splitId)) return false;
    this.replacePromptText(text, true, splitId);
    return true;
  }
  replacePromptText(text: string, cursorToEnd = false, splitId = this.promptHostKey()): void {
    const scheduleSplit = this.scheduleHostSplit(splitId);
    if (scheduleSplit !== null) {
      const scope = this.ensureScheduleScope(scheduleSplit);
      scope.promptDraft = text;
      if (this.scheduleFocused === scheduleSplit) this.promptDraft = text;
      this.promptUpdates.get(splitId)?.(text, cursorToEnd);
      return;
    }
    if (splitId === this.splitWindows.focused) {
      this.promptDraft = text;
    }
    this.splitWindows.setPromptDraft(splitId, text);
    this.promptUpdates.get(splitId)?.(text, cursorToEnd);
  }
  showPromptItem(patch: Partial<PromptSpec>, text: string, splitId = this.promptHostKey()): void {
    const scheduleSplit = this.scheduleHostSplit(splitId);
    if (scheduleSplit !== null) {
      const scope = this.ensureScheduleScope(scheduleSplit);
      if (!scope.prompt) return;
      scope.prompt = { ...scope.prompt, ...patch };
      scope.promptDraft = text;
      if (this.scheduleFocused === scheduleSplit) {
        if (this.state.promptImage !== null) this.focus("prompt");
        this.promptDraft = text;
        this.update({ prompt: scope.prompt });
        this.activePromptCallback(this.promptUpdates)?.(text, true);
      } else this.update({});
      return;
    }
    if (splitId !== this.splitWindows.focused) {
      const prompt = this.splitWindows.state(splitId)?.prompt;
      if (!prompt) return;
      this.splitWindows.setPromptSpec(splitId, { ...prompt.spec, ...patch });
      this.splitWindows.setPromptDraft(splitId, text);
      this.promptUpdates.get(splitId)?.(text, true);
      this.update({});
      return;
    }
    if (!this.state.prompt) return;
    if (this.state.promptImage !== null) this.focus("prompt");
    this.update({ prompt: { ...this.state.prompt, ...patch } });
    this.promptDraft = text;
    this.splitWindows.setPromptDraft(this.splitWindows.focused, text);
    this.activePromptCallback(this.promptUpdates)?.(text, true);
  }
  flushPrompt(): void {
    this.activePromptCallback(this.promptFlushes)?.();
  }
  registerPromptFlush(flush: () => void, splitId = this.splitWindows.focused): () => void {
    this.promptFlushes.set(splitId, flush);
    return () => {
      if (this.promptFlushes.get(splitId) === flush) this.promptFlushes.delete(splitId);
    };
  }
  registerPromptLabel(changed: () => void, splitId = this.splitWindows.focused): () => void {
    this.promptLabels.set(splitId, changed);
    return () => {
      if (this.promptLabels.get(splitId) === changed) this.promptLabels.delete(splitId);
    };
  }
  patchPrompt(patch: Partial<PromptSpec>, splitId = this.promptHostKey()): void {
    const scheduleSplit = this.scheduleHostSplit(splitId);
    if (scheduleSplit !== null) {
      const scope = this.ensureScheduleScope(scheduleSplit);
      const prompt = scope.prompt;
      if (!prompt) return;
      if (patch.label !== undefined && patch.label !== prompt.label)
        this.promptLabels.get(splitId)?.();
      const images = patch.pastedImages;
      if (
        scope.promptImage !== null &&
        images &&
        !images.some(({ id }) => id === scope.promptImage)
      ) {
        const index = prompt.pastedImages?.findIndex(({ id }) => id === scope.promptImage) ?? 0;
        const next = images[Math.min(Math.max(index, 0), images.length - 1)];
        scope.promptImage = next?.id ?? null;
      }
      scope.prompt = { ...prompt, ...patch };
      if (this.scheduleFocused === scheduleSplit)
        this.update({ prompt: scope.prompt, promptImage: scope.promptImage });
      else this.update({});
      return;
    }
    if (splitId !== this.splitWindows.focused) {
      const stored = this.splitWindows.state(splitId)?.prompt;
      if (!stored) return;
      const spec = stored.spec;
      if (patch.label !== undefined && patch.label !== spec.label)
        this.promptLabels.get(splitId)?.();
      const selected = stored.image;
      const images = patch.pastedImages;
      if (selected !== null && images && !images.some(({ id }) => id === selected)) {
        const index = spec.pastedImages?.findIndex(({ id }) => id === selected) ?? 0;
        const next = images[Math.min(Math.max(index, 0), images.length - 1)];
        this.splitWindows.setPromptImage(splitId, next?.id ?? null);
      }
      this.splitWindows.setPromptSpec(splitId, { ...spec, ...patch });
      this.update({});
      return;
    }
    const prompt = this.state.prompt;
    if (!prompt) return;
    if (patch.label !== undefined && patch.label !== prompt.label)
      this.activePromptCallback(this.promptLabels)?.();
    const selected = this.state.promptImage;
    const images = patch.pastedImages;
    if (selected === null || !images || images.some(({ id }) => id === selected)) {
      this.update({ prompt: { ...prompt, ...patch } });
      return;
    }
    const index = prompt.pastedImages?.findIndex(({ id }) => id === selected) ?? 0;
    const next = images[Math.min(Math.max(index, 0), images.length - 1)];
    this.update({ prompt: { ...prompt, ...patch }, promptImage: next?.id ?? null });
    if (!next) this.focus("prompt");
  }
  promptText(splitId = this.promptHostKey()): string {
    const scheduleSplit = this.scheduleHostSplit(splitId);
    if (scheduleSplit !== null) {
      if (this.scheduleFocused === scheduleSplit) return this.promptDraft;
      return this.scheduleScopes.get(scheduleSplit)?.promptDraft ?? "";
    }
    if (splitId === this.splitWindows.focused) return this.promptDraft;
    return this.splitWindows.state(splitId)?.prompt?.draft ?? "";
  }
  promptOpenedFrom(): string | null {
    return this.state.prompt ? this.promptOrigin : null;
  }
  setPromptDraft(text: string, splitId = this.promptHostKey()): void {
    const scheduleSplit = this.scheduleHostSplit(splitId);
    if (scheduleSplit !== null) {
      const scope = this.ensureScheduleScope(scheduleSplit);
      scope.promptDraft = text;
      if (this.scheduleFocused === scheduleSplit) {
        this.promptDraft = text;
        if (this.state.prompt?.registration) this.update({});
      }
      return;
    }
    if (splitId === this.splitWindows.focused) this.promptDraft = text;
    this.splitWindows.setPromptDraft(splitId, text);
    if (splitId === this.splitWindows.focused && this.state.prompt?.registration) this.update({});
  }
  private openSchedulePrompt(splitId: string, spec: PromptSpec): void {
    if (spec.registration) this.dismissConfirmation();
    this.enterScheduleScope(splitId);
    if (this.state.prompt) this.closePrompt(undefined, undefined, false, splitId);
    const scope = this.ensureScheduleScope(splitId);
    const wrapped: PromptSpec = { ...spec, embedded: true };
    wrapped.registration = () => this.schedulePromptRenderers.get(splitId)?.(wrapped) ?? null;
    scope.prompt = wrapped;
    scope.promptId += 1;
    scope.promptDraft = spec.initialText ?? "";
    scope.promptImage = null;
    scope.promptOrigin = SCHEDULE_CONVERSATION_SIDE;
    scope.active = "prompt";
    scope.mode = "INSERT";
    this.promptDraft = scope.promptDraft;
    this.promptOrigin = SCHEDULE_CONVERSATION_SIDE;
    this.update({
      prompt: wrapped,
      promptId: scope.promptId,
      promptImage: null,
      mode: "INSERT",
      active: "prompt",
    });
  }
  openPrompt(spec: PromptSpec, origin?: string, splitId = this.promptHostKey()): void {
    const scheduleSplit = this.scheduleHostSplit(splitId);
    if (scheduleSplit !== null) {
      this.openSchedulePrompt(scheduleSplit, spec);
      return;
    }
    if (spec.registration) this.dismissConfirmation();
    if (splitId === this.splitWindows.focused) {
      this.flushPrompt();
      const openedFrom =
        origin ?? (this.state.active === "prompt" ? this.promptOrigin : this.state.active);
      this.closePrompt(undefined, undefined, true, splitId);
      this.promptOrigin = openedFrom;
      this.promptDraft = spec.initialText ?? "";
      this.update({
        prompt: spec,
        promptId: this.state.promptId + 1,
        promptImage: null,
        mode: "INSERT",
        active: "prompt",
      });
      for (const { handle } of this.windows.values()) handle.scrollCursor();
      return;
    }
    const openedFrom = origin ?? "main";
    this.promptFlushes.get(splitId)?.();
    const promptId = this.state.promptId + 1;
    this.update({ promptId });
    this.splitWindows.openPrompt(splitId, {
      spec,
      promptId,
      draft: spec.initialText ?? "",
      image: null,
      origin: openedFrom,
    });
    this.splitWindows.setMode(splitId, "INSERT");
  }
  holdScroll(sides: readonly string[]): () => void {
    const restores = [...this.windows]
      .filter(([key]) => {
        const side = key.includes(":") ? key.slice(key.lastIndexOf(":") + 1) : key;
        return sides.includes(windowId(side));
      })
      .flatMap(([, { handle }]) => (handle.holdScroll ? [handle.holdScroll()] : []));
    return () => {
      for (const restore of restores) restore();
    };
  }
  closePrompt(
    given?: string,
    origin?: { side: string; id?: string },
    restoreFocus = true,
    splitId = this.splitWindows.focused,
  ): void {
    const scopeSplit =
      this.scheduleHostSplit(splitId) ??
      (splitId === this.splitWindows.focused &&
      (this.scheduleFocused === splitId || this.scheduleConversations.has(splitId))
        ? splitId
        : null);
    if (
      scopeSplit !== null &&
      (splitId === this.splitWindows.focused || splitId === scheduleConversationHost(scopeSplit))
    ) {
      if (this.scheduleFocused === scopeSplit) {
        const spec = this.state.prompt;
        if (!spec) return;
        if (spec.preventClose?.()) return;
        const before = this.promptDraft;
        this.flushPrompt();
        const text = given === undefined || this.promptDraft !== before ? this.promptDraft : given;
        this.update({ prompt: null, promptImage: null, mode: "NORMAL", workspaceMode: undefined });
        spec.close(text);
        if (!restoreFocus) return;
        if (origin?.id && this.window(origin.side)?.focusControl?.(origin.id)) return;
        this.restoreInputFocus(origin?.side ?? this.promptOrigin);
        return;
      }
      const scope = this.scheduleScopes.get(scopeSplit);
      const spec = scope?.prompt;
      if (!scope || !spec) return;
      if (spec.preventClose?.()) return;
      const text = given === undefined ? scope.promptDraft : given;
      scope.prompt = null;
      scope.promptId += 1;
      scope.active = SCHEDULE_CONVERSATION_SIDE;
      scope.mode = "NORMAL";
      spec.close(text);
      this.update({});
      return;
    }
    if (splitId !== this.splitWindows.focused) {
      this.closeSplitPrompt(splitId, restoreFocus);
      return;
    }
    const spec = this.state.prompt;
    if (!spec) return;
    if (spec.preventClose?.()) return;
    const before = this.promptDraft;
    this.flushPrompt();
    const text = given === undefined || this.promptDraft !== before ? this.promptDraft : given;
    this.update({ prompt: null, promptImage: null, mode: "NORMAL", workspaceMode: undefined });
    spec.close(text);
    if (!restoreFocus) return;
    if (origin?.id && this.window(origin.side)?.focusControl?.(origin.id)) return;
    this.restoreInputFocus(origin?.side ?? this.promptOrigin);
  }
  async submitPrompt(text: string, interrupt = false): Promise<boolean> {
    const spec = this.state.prompt;
    const promptId = this.state.promptId;
    if (!spec) return false;
    if (!spec.allowEmpty && text.trim() === "") {
      this.notify(spec.emptyMessage ?? "内容が空です。書いてから送ってください", "error");
      return false;
    }
    try {
      const close =
        interrupt && spec.interrupt ? await spec.interrupt(text) : await spec.submit(text);
      if (close === false || !this.state.prompt || this.state.promptId !== promptId) return true;
      this.flushPrompt();
      if (this.promptDraft !== text) return true;
      this.update({ prompt: null, promptImage: null, mode: "NORMAL", workspaceMode: undefined });
      this.restoreInputFocus(this.promptOrigin);
      return true;
    } catch (error) {
      this.notify(error instanceof Error ? error.message : "送れませんでした", "error");
      return false;
    }
  }
  async movePrompt(direction: "prev" | "next", text = this.promptDraft): Promise<void> {
    try {
      await this.state.prompt?.[direction]?.(text);
    } catch (error) {
      this.notify(error instanceof Error ? error.message : "移れませんでした", "error");
    }
  }
  openRight(view: RightView, { focus = true }: { focus?: boolean } = {}): void {
    if (focus) this.changeKeymapInput();
    this.cancelWindowRestoration("right");
    const before = this.rightDisplay();
    this.rightClosed = false;
    this.right.open(view);
    this.positions.setRight(this.right.state());
    if (this.rightDisplay() !== before) this.closeRightRow();
    if (focus) {
      this.rememberActive("right");
      this.update({ active: "right" });
      this.focus("right");
    } else this.update({});
  }
  registerTreeResize(resize: (change: () => void) => void): () => void {
    this.treeResize = resize;
    return () => {
      if (this.treeResize === resize) this.treeResize = null;
    };
  }
  toggleTree(): void {
    const open = !this.state.treeOpen;
    const change = () => {
      this.positions.setTreeOpen(open);
      this.update({ treeOpen: open });
    };
    if (this.treeResize) this.treeResize(change);
    else change();
    if (this.state.active === "tree") this.focusMain();
  }
  private closedTree(side: string): boolean {
    return side === "tree" && !this.state.treeOpen;
  }
  private closePromptOnRightClose(): void {
    const prompt = this.state.prompt;
    if (!prompt || this.promptOrigin !== "right") return;
    if (prompt.closeWithRight) this.closePrompt();
  }
  closeRight(): void {
    this.leaveResize();
    this.cancelWindowRestoration("right");
    this.rightClosed = true;
    this.right.close();
    this.positions.setRight(this.right.state());
    this.closePromptOnRightClose();
    this.closeRightRow(false);
    this.update({});
    if (this.state.active === "prompt" && this.state.prompt) {
      this.writeScreen({ active: "main" });
      return;
    }
    this.focusMain();
  }
  focusMainFromRight(): void {
    this.rightUnavailable = true;
    this.cancelWindowRestoration("right");
    if (this.state.active !== "right") return;
    this.rememberActive("main");
    this.update({ active: "main" });
    this.restoreWindowFocus();
  }
  private restoreInputFocus(origin: string): void {
    if (this.closedTree(origin) || (origin === "right" && this.rightClosed)) {
      this.focusMain();
      return;
    }
    if (origin === SIDE_FILE) {
      const route = parseRoute(this.options.url ?? "/");
      if (
        route.kind !== "conversation" ||
        route.view ||
        !route.id ||
        this.positions.sideFile(route.id) === null
      ) {
        this.focusMain();
        return;
      }
    }
    if (origin !== "right" || !this.rightUnavailable) {
      this.focus(origin);
      return;
    }
    const active = this.state.active;
    if (active !== "right" && this.window(active)) this.focus(active);
    else this.focusMain();
  }
  private focusMain(): void {
    if (this.window("main")) this.focus("main");
    else {
      this.rememberActive("main");
      this.update({ active: "main" });
    }
  }
  previousRight(): void {
    this.cancelWindowRestoration("right");
    const before = this.rightDisplay();
    this.right.back();
    this.positions.setRight(this.right.state());
    const changed = this.rightDisplay() !== before;
    if (!this.right.current) {
      this.leaveResize();
      this.rightClosed = true;
      this.closePromptOnRightClose();
      if (changed) this.closeRightRow(false);
      this.update({});
      if (this.state.active === "prompt" && this.state.prompt) this.writeScreen({ active: "main" });
      else this.focusMain();
      return;
    }
    if (changed) this.closeRightRow();
    this.update({});
  }
  private closeSideFile(): boolean {
    const sideControls = this.focusedSideControls();
    if (this.state.active !== SIDE_FILE || !sideControls) return false;
    sideControls.close();
    return true;
  }
  private focusedSideControls(): SideWindowControls | undefined {
    const route = parseRoute(this.options.url ?? "/");
    return route.kind === "conversation" && route.id ? this.sideControls.get(route.id) : undefined;
  }
  registerSideWindow(conversation: string, controls: SideWindowControls): () => void {
    this.sideControls.set(conversation, controls);
    this.update({});
    return () => {
      if (this.sideControls.get(conversation) !== controls) return;
      this.sideControls.delete(conversation);
      this.update({});
    };
  }
  activate(side: string): void {
    if (this.window(side)) {
      this.focus(side);
      return;
    }
    this.rememberActive(side);
    this.update({ active: side });
  }
  sideWindowShown(): boolean {
    return this.focusedSideControls() !== undefined;
  }
  private back(): void {
    if (this.closeSideFile()) return;
    if (this.state.active === "right") {
      this.previousRight();
      return;
    }
    if (!this.options.back?.()) this.notify("これより前の画面はありません");
  }
  screenOpening(): number {
    return this.opening;
  }
  splitOpening(splitId = this.splitWindows.focused): number {
    return this.splitOpenings.get(splitId) ?? 0;
  }
  splitUrl(splitId = this.splitWindows.focused): string {
    return this.splitWindows.state(splitId)?.url ?? this.options.url ?? "/";
  }
  splitEntry(splitId = this.splitWindows.focused): string | undefined {
    return this.splitWindows.state(splitId)?.entry;
  }
  setSettingsView(
    splitId: string,
    view: { tab: "global" | "project"; projectId: string | null },
  ): void {
    const previous = this.settingsViews.get(splitId);
    if (previous && previous.tab === view.tab && previous.projectId === view.projectId) return;
    this.settingsViews.set(splitId, view);
  }
  clearSettingsView(splitId: string): void {
    this.settingsViews.delete(splitId);
  }
  settingsView(splitId = this.splitWindows.focused) {
    return this.settingsViews.get(splitId);
  }
  onLeave(listener: () => void): () => void {
    this.leaving.add(listener);
    return () => {
      this.leaving.delete(listener);
    };
  }
  beginNavigation(): void {
    if (this.state.commandShell !== null) this.applyCommandShellEvent({ type: "navigate" });
    if (this.heldOrigin) this.discardHeldKeys();
    this.leaving.forEach((listener) => listener());
  }
  changeScreen(
    url: string,
    entry?: string,
    restoringPosition = false,
    jump: Jump | null = null,
  ): boolean {
    if (this.scheduleFocused !== null) this.leaveScheduleScope();
    const target = this.splitWindows.targetForScreen(url);
    const targetState = this.splitWindows.state(target.id);
    const same = !!targetState && targetState.url === url && targetState.entry === entry;
    if (target.other) {
      if (same) {
        this.focusSplit(target.id, undefined, false);
        this.options.restoringPosition = restoringPosition;
        this.restoration = jump ? this.pendingJump(jump) : null;
        this.options.replaceViewUrl?.(url, entry, target.id);
        this.persistSplits();
        return false;
      }
      this.focusSplit(target.id, undefined, false);
    } else if (same) {
      this.options.restoringPosition = restoringPosition;
      this.restoration = jump ? this.pendingJump(jump) : null;
      this.update({});
      return false;
    }
    const splitId = this.splitWindows.focused;
    const split = this.splitWindows.current();
    this.leaveResize();
    this.closePendingSplits(splitId);
    if (this.splitWindows.isPending(splitId)) this.splitWindows.markPending(splitId);
    this.beginNavigation();
    if (url !== split.url || entry !== split.entry) {
      if (this.state.active === "main" && this.windowCanTakeFocus()) {
        this.resetInput();
        this.update({});
      }
      this.commandRevision++;
      this.commandRetry = null;
      this.pausedCommands.clear();
      this.options.resumeField = undefined;
      if (this.state.workspaceMenu) this.update({ workspaceMenu: false, workspaceMode: undefined });
      this.closeCommandOnScreenChange(splitId);
      this.closePrompt();
      this.dismissConfirmation();
      if (this.state.imageModal) {
        this.imageReturn = null;
        this.update({ imageModal: null });
      }
      if (this.state.modal) {
        this.modalReturn = null;
        this.update({ modal: null, modalInsert: false });
      }
    }
    this.opening += 1;
    this.splitOpenings.set(splitId, this.opening);
    this.expireWaiting();
    this.expireSwitching();
    this.switching = { started: this.now(), windows: new Map(this.windows) };
    this.waiting = null;
    const changed = url !== split.url || entry !== split.entry;
    this.pendingScreen = changed ? { key: screenMemoryKey(url), splitId } : null;
    this.deferRestore = changed;
    this.splitWindows.setUrl(splitId, url, entry);
    this.options.url = url;
    this.options.entry = entry;
    this.options.restoringPosition = restoringPosition;
    this.restoration = jump ? this.pendingJump(jump) : null;
    this.followRight();
    this.persistSplits();
    return true;
  }
  finishScreenOpen(): void {
    this.pendingScreen = null;
    this.deferRestore = false;
  }
  restoreHistoryUrl(url: string, entry: string | undefined, recordedSplitId?: string): void {
    const targetId = this.splitWindows.historyTarget(url, recordedSplitId);
    if (targetId !== this.splitWindows.focused) this.focusSplit(targetId, undefined, false);
    this.changeScreen(url, entry, true);
  }
  private settlePending(result: void | Promise<void>, url: string): void | Promise<void> {
    const clear = () => {
      if (this.pendingScreen?.key === screenMemoryKey(url)) this.pendingScreen = null;
      this.deferRestore = false;
    };
    if (result instanceof Promise) {
      void result.finally(clear);
      return result;
    }
    clear();
    return result;
  }
  navigate(
    url: string,
    entry = this.options.newEntry?.(url),
    restoringPosition = false,
  ): void | Promise<void> {
    if (!this.changeScreen(url, entry, restoringPosition)) return;
    return this.settlePending(
      entry === undefined ? this.options.navigate?.(url) : this.options.navigate?.(url, entry),
      url,
    );
  }
  replace(url: string, entry?: string): void | Promise<void> {
    if (!this.changeScreen(url, entry)) return;
    return this.settlePending(this.options.navigate?.(url, entry, true), url);
  }
  navigateInSplit(
    splitId: string,
    url: string,
    entry = this.options.newEntry?.(url),
  ): void | Promise<void> {
    if (!this.splitWindows.has(splitId)) return;
    if (splitId !== this.splitWindows.focused) this.focusSplit(splitId, undefined, false);
    if (!this.changeScreen(url, entry, false)) return;
    return this.settlePending(
      entry === undefined ? this.options.navigate?.(url) : this.options.navigate?.(url, entry),
      url,
    );
  }
  replaceViewUrl(url: string): void {
    if (this.options.url === url) return;
    this.leaveResize();
    this.options.url = url;
    if (this.pendingScreen === null) {
      this.splitWindows.setUrl(this.splitWindows.focused, url, this.options.entry);
      this.persistSplits();
    }
    this.followRight();
    this.options.replaceViewUrl?.(url, this.options.entry);
  }
  replaceViewUrlInSplit(splitId: string, url: string): void {
    if (splitId === this.splitWindows.focused) {
      this.replaceViewUrl(url);
      return;
    }
    this.leaveResize();
    this.splitWindows.setUrl(splitId, url);
    this.persistSplits();
    this.shellVersion++;
    this.update({});
  }
  pushJump(side: string, line: number, record?: { seq: number }): void {
    const handle = this.window(side);
    if (handle?.temporary) return;
    const info: Pick<LineInfo, "id" | "seq" | "seqLine"> | undefined =
      record ?? (handle?.directFocus ? handle.position() : handle?.lines()[line]);
    this.jumps.push({
      url: this.options.url ?? "/",
      ...(this.options.entry === undefined ? {} : { entry: this.options.entry }),
      window: side,
      splitId: this.splitWindows.focused,
      line,
      ...(handle?.historyKey === undefined ? {} : { windowKey: handle.historyKey }),
      ...(info?.id ? { id: info.id } : {}),
      ...(info?.seq === undefined ? {} : { seq: info.seq }),
      ...(info?.seqLine === undefined ? {} : { seqLine: info.seqLine }),
    });
  }
  pushScreenJump(side: string): void {
    this.jumps.push({
      url: this.options.url ?? "/",
      ...(this.options.entry === undefined ? {} : { entry: this.options.entry }),
      window: side,
      splitId: this.splitWindows.focused,
      line: 0,
    });
  }
  restoreRowOnOpen(side: "main" | "tree", id: string): void {
    this.restoration = this.pendingJump({
      window: side,
      url: this.options.url ?? "/",
      entry: this.options.entry,
      id,
      line: 0,
    });
  }
  private pendingJump(jump: Jump, splitId = this.splitWindows.focused): PendingJump | null {
    if (this.closedTree(jump.window)) return null;
    const handle = jump.window === "main" ? undefined : this.window(jump.window, splitId);
    return {
      opening: this.opening,
      jump,
      target: handle?.identity ?? handle,
      interaction: this.interaction,
      splitId,
    };
  }
  private cancelWindowRestoration(side: string): void {
    if (this.restoration?.jump.window === side) this.restoration = null;
  }
  private restoreWindow(
    side: string,
    splitId = this.splitWindows.focused,
    keepFocus = false,
  ): void {
    const focused = splitId === this.splitWindows.focused;
    if (focused && this.deferRestore) return;
    const pending = this.restoration;
    const registration = this.windows.get(this.windowKey(side, splitId));
    if (!pending || !registration || pending.splitId !== splitId) return;
    const { handle, initialized } = registration;
    const { jump, opening, target } = pending;
    if (
      opening !== this.opening ||
      !initialized ||
      handle.temporary ||
      (handle.opening !== undefined && handle.opening !== opening) ||
      jump.window !== side ||
      (jump.windowKey !== undefined && jump.windowKey !== handle.historyKey) ||
      (target !== undefined
        ? target !== (handle.identity ?? handle)
        : jump.url !== handle.url || jump.entry !== handle.entry)
    )
      return;
    const preserveFocus =
      keepFocus || !focused || (pending.interaction !== this.interaction && this.held.length === 0);
    if (handle.ready?.() === false) {
      if (
        focused &&
        side === "tree" &&
        !preserveFocus &&
        this.held.length === 0 &&
        this.windowCanTakeFocus() &&
        this.state.active !== side
      )
        this.update({ active: side }, false);
      return;
    }
    this.restoration = null;
    const byId = jump.id ? handle.lines().findIndex((line) => line.id === jump.id) : -1;
    let bySeq: number | null = null;
    if (byId < 0 && jump.seq !== undefined) {
      if (side === "main") {
        const opened = this.openRecordLine(side, jump.seq, jump.seqLine);
        if (opened instanceof Promise) {
          void opened.then((resolved) => {
            if (resolved !== null) handle.place({ line: resolved, column: 0, topLine: resolved });
          });
          bySeq = findSeqLine(handle.lines(), jump.seq, jump.seqLine);
        } else bySeq = opened;
      } else bySeq = findSeqLine(handle.lines(), jump.seq, jump.seqLine);
    }
    const line = byId >= 0 ? byId : (bySeq ?? jump.line);
    if (!preserveFocus && this.held.length === 0 && this.windowCanTakeFocus()) this.focus(side);
    handle.place(
      {
        line,
        column: 0,
        topLine: line,
        ...(handle.directFocus ? { id: jump.id } : {}),
      },
      { preserveFocus },
    );
  }
  registerKeyDelivery(delivery: KeyDelivery): () => void {
    this.keyDelivery = delivery;
    if (this.heldOrigin) this.queueDelivery();
    return () => {
      if (this.keyDelivery === delivery) this.keyDelivery = null;
    };
  }
  holdKeys(escape?: () => void, restored?: KeyOrigin & { keys: HeldKey[] }): KeyHold {
    if (restored) {
      this.held = restored.keys;
      this.heldOrigin = restored;
    }
    const hold = { escape };
    this.keyHolds.add(hold);
    return {
      waiting: () => !this.originReady(),
      take: () => {
        if (!this.keyHolds.delete(hold)) return [];
        const keys = this.held;
        this.discardHeldKeys();
        return keys;
      },
      end: (deliver) => {
        if (!this.keyHolds.delete(hold)) return;
        if (deliver) this.queueDelivery();
        else this.discardHeldKeys();
      },
    };
  }
  holdKey(event: KeyboardEvent, focusNowhere: boolean): boolean {
    if (this.deliveringKeys || passesThrough(event)) return false;
    if (this.keyHolds.size) {
      if (event.key === "Escape" || (event.ctrlKey && event.key === "[")) {
        const cancel = [...this.keyHolds].find((hold) => hold.escape)?.escape;
        if (cancel) cancel();
        else this.discardHeldKeys();
      } else this.held.push(heldKey(event));
      return true;
    }
    this.expireWaiting();
    this.expireSwitching();
    const focus = focusNowhere ? "nowhere" : this.keyFocus(event.target);
    if (!holdsKey(this.switching !== null, this.held.length > 0, focus)) return false;
    this.held.push(heldKey(event));
    return true;
  }
  discardHeldKeys(): void {
    this.held = [];
    if (this.heldOrigin) queueMicrotask(this.heldOrigin.ready);
    this.heldOrigin = null;
  }
  private now(): number {
    return this.options.now?.() ?? 0;
  }
  private expireSwitching(): void {
    if (this.switching && this.now() - this.switching.started >= HOLD_LIMIT_MS) {
      this.switching = null;
      this.held = [];
    }
  }
  private expireWaiting(): void {
    if (this.waiting && this.now() - this.waiting.delivered >= HOLD_LIMIT_MS) {
      this.waiting = null;
      this.held = [];
    }
  }
  private rebuilt(side: string): boolean {
    const key = this.windowKey(side);
    return this.switching !== null && this.windows.get(key) !== this.switching.windows.get(key);
  }
  private keyFocus(target: EventTarget | null): KeyFocus {
    for (const [side, { handle }] of this.windows)
      if (handle.contains?.(target))
        return this.rebuilt(side) && !hasLines(handle) ? "rebuilt-without-lines" : "elsewhere";
    return "elsewhere";
  }
  private queueDelivery(): void {
    queueMicrotask(() => {
      if (this.waiting === null) this.deliverHeld();
    });
  }
  private atDeliveryPoint(): boolean {
    const side =
      this.state.active === "prompt"
        ? this.scheduleFocused !== null
          ? SCHEDULE_CONVERSATION_SIDE
          : "main"
        : this.state.active;
    const registration = this.windows.get(this.windowKey(side));
    return (
      this.rebuilt("main") &&
      registration !== undefined &&
      (!this.rebuilt(side) || hasLines(registration.handle))
    );
  }
  private originReady(): boolean {
    if (!this.heldOrigin || !this.held.length) return true;
    const { side } = this.heldOrigin.point;
    if (side !== "main" && side !== "tree") return true;
    const handle = this.window(side);
    return !!this.keyDelivery && !!handle && !handle.temporary && hasLines(handle);
  }
  private restoreHeldOrigin(): boolean {
    if (!this.heldOrigin) return true;
    const { side, line, position } = this.heldOrigin.point;
    this.heldOrigin = null;
    const handle = this.window(side);
    if (!handle || !position || !this.windowCanTakeFocus()) {
      this.discardHeldKeys();
      return false;
    }
    const lines = handle.lines();
    if (handle.directFocus) {
      handle.place(position);
      if (!position.id || handle.position().id !== position.id) {
        this.discardHeldKeys();
        return false;
      }
      this.focus(side);
      return true;
    }
    const index = line?.id
      ? lines.findIndex(
          (item) => item.id === line.id && (line.group === undefined || item.group === line.group),
        )
      : line?.seq !== undefined
        ? findSeqLine(lines, line.seq, line.seqLine)
        : -1;
    if (index === null || index < 0) {
      this.discardHeldKeys();
      return false;
    }
    this.focus(side);
    handle.place({ ...position, line: index, topLine: position.topLine + index - position.line });
    return true;
  }
  private deliverHeld(): void {
    if (!this.originReady()) return;
    this.heldOrigin?.ready();
    if (this.keyHolds.size) return;
    this.expireSwitching();
    if (this.switching && !this.atDeliveryPoint()) return;
    this.switching = null;
    if (this.receivesTyping()) this.held = [];
    if (!this.held.length) this.heldOrigin = null;
    if (!this.restoreHeldOrigin()) return;
    const key = this.held.shift();
    if (key === undefined) return;
    const wait = { delivered: this.now() };
    this.waiting = wait;
    this.deliveringKeys = true;
    try {
      this.keyDelivery?.deliver(key);
    } finally {
      this.deliveringKeys = false;
    }
    void Promise.allSettled(this.operations.splice(0)).then(() =>
      this.keyDelivery?.afterRender(() => this.continueDelivery(wait)),
    );
  }
  private continueDelivery(wait: KeyWait): void {
    if (this.waiting !== wait) return;
    this.expireWaiting();
    this.waiting = null;
    this.deliverHeld();
  }
  private receivesTyping(): boolean {
    const { mode, confirmation, modal, imageModal } = this.state;
    return (
      !!this.state.workspaceMenu ||
      !!this.state.workspaceMode ||
      TYPING_MODES.includes(mode) ||
      this.keyDelivery?.focusInField() === true ||
      confirmation !== null ||
      modal !== null ||
      imageModal !== null
    );
  }
  async jumpBack(): Promise<void> {
    let opening = this.opening;
    let pending: PendingJump | null = null;
    let discarded = false;
    const interaction = this.interaction;
    await this.jumps.back(
      this.options.url ?? "/",
      {
        open: (url, jump) => {
          discarded = this.closedTree(jump.window);
          const changed = this.changeScreen(url, jump.entry, true, jump);
          opening = this.opening;
          pending = this.restoration;
          if (!changed) return;
          return this.settlePending(
            jump.entry === undefined
              ? this.options.navigate?.(url)
              : this.options.navigate?.(url, jump.entry),
            url,
          );
        },
        place: (jump) => {
          if (this.opening !== opening || (pending !== null && this.restoration !== pending))
            return;
          if (discarded || this.closedTree(jump.window)) {
            if (this.interaction === interaction) this.focusMain();
            return;
          }
          if (pending === null) this.restoration = this.pendingJump(jump);
          this.restoreWindow(jump.window);
        },
      },
      this.options.entry,
      this.splitWindows.focused,
    );
  }
}
export const BufferControllerContext = createContext<BufferController | null>(null);
export const ScreenOpeningContext = createContext<number | undefined>(undefined);
