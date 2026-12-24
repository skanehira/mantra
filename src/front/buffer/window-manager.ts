import { screenMemoryKey } from "../lib/routes";
import {
  closeLeaf,
  layoutIds,
  layoutRects,
  moveLeaf,
  neighborOf,
  resizeLeaf,
  restoreLayout,
  saveLayout,
  singleLayout,
  splitLeaf,
  type LayoutDirection,
  type LayoutNode,
  type MoveEdge,
  type ResizeKind,
  type SplitDirection,
} from "./window-layout";
import type { Mode, PromptSpec } from "./controller";

export type SplitActive = "main" | "side" | "right" | "tree";
export type BottomRowWindow = SplitActive | "prompt";
export function bottomRowOwner({
  window,
  splitId,
  promptFromRight = false,
  rightOpen = true,
}: {
  window: BottomRowWindow;
  splitId: string;
  promptFromRight?: boolean;
  rightOpen?: boolean;
}): string {
  if (window === "right") return "right";
  if (window === "prompt" && promptFromRight && rightOpen) return "right";
  return splitId;
}
export type SplitPromptState = {
  spec: PromptSpec;
  promptId: number;
  draft: string;
  image: string | null;
  origin: string;
};
export type SplitWindowState = {
  id: string;
  url: string;
  entry?: string;
  active: SplitActive;
  mode: Mode;
  prompt: SplitPromptState | null;
};
export type SavedSplitWindow = {
  id: string;
  url: string;
  entry?: string;
  active: SplitActive;
};
export type SavedWindowLayout = {
  layout: unknown;
  focused: string;
  splits: SavedSplitWindow[];
};
export type WindowManagerSeed = { url: string; entry?: string; active?: SplitActive };

const isActive = (value: unknown): value is SplitActive =>
  value === "main" || value === "side" || value === "right" || value === "tree";

function readSaved(
  saved: unknown,
): { layout: LayoutNode; focused: string; splits: SavedSplitWindow[] } | null {
  if (!saved || typeof saved !== "object") return null;
  const raw = saved as { layout?: unknown; focused?: unknown; splits?: unknown };
  const layout = restoreLayout(raw.layout);
  if (!layout || typeof raw.focused !== "string" || !Array.isArray(raw.splits)) return null;
  const ids = layoutIds(layout);
  if (!ids.includes(raw.focused)) return null;
  const splits: SavedSplitWindow[] = [];
  for (const entry of raw.splits) {
    if (!entry || typeof entry !== "object") return null;
    const split = entry as { id?: unknown; url?: unknown; entry?: unknown; active?: unknown };
    if (
      typeof split.id !== "string" ||
      typeof split.url !== "string" ||
      (split.entry !== undefined && typeof split.entry !== "string") ||
      !isActive(split.active)
    )
      return null;
    splits.push({
      id: split.id,
      url: split.url,
      ...(split.entry === undefined ? {} : { entry: split.entry }),
      active: split.active,
    });
  }
  const byId = new Map(splits.map((split) => [split.id, split]));
  if (byId.size !== splits.length) return null;
  if (ids.some((id) => !byId.has(id))) return null;
  return { layout, focused: raw.focused, splits: ids.map((id) => byId.get(id)!) };
}

export class WindowManager {
  layout: LayoutNode;
  focused: string;
  private states = new Map<string, SplitWindowState>();
  private pending = new Map<string, number>();
  private pendingCounter = 0;
  private counter = 0;

  constructor(seed: WindowManagerSeed) {
    this.focused = "w1";
    this.counter = 1;
    this.layout = singleLayout(this.focused);
    this.states.set(this.focused, {
      id: this.focused,
      url: seed.url,
      ...(seed.entry === undefined ? {} : { entry: seed.entry }),
      active: seed.active ?? "main",
      mode: "NORMAL",
      prompt: null,
    });
  }

  static restore(saved: unknown, fallback: WindowManagerSeed): WindowManager {
    const parsed = readSaved(saved);
    if (!parsed) return new WindowManager(fallback);
    const manager = Object.create(WindowManager.prototype) as WindowManager;
    manager.layout = parsed.layout;
    manager.focused = parsed.focused;
    manager.states = new Map();
    manager.pending = new Map();
    manager.pendingCounter = 0;
    manager.counter = 0;
    for (const split of parsed.splits) {
      manager.states.set(split.id, {
        id: split.id,
        url: split.url,
        ...(split.entry === undefined ? {} : { entry: split.entry }),
        active: split.active,
        mode: "NORMAL",
        prompt: null,
      });
      const numeric = /^w(\d+)$/.exec(split.id);
      if (numeric) manager.counter = Math.max(manager.counter, Number(numeric[1]));
    }
    return manager;
  }

  private nextId(): string {
    let id = `w${++this.counter}`;
    while (this.states.has(id)) id = `w${++this.counter}`;
    return id;
  }

  ids(): string[] {
    return layoutIds(this.layout);
  }

  splits(): SplitWindowState[] {
    return this.ids().map((id) => this.states.get(id)!);
  }

  state(id: string): SplitWindowState | undefined {
    return this.states.get(id);
  }

  current(): SplitWindowState {
    return this.states.get(this.focused)!;
  }

  has(id: string): boolean {
    return this.states.has(id);
  }

  openInitial(url: string, entry?: string): { reset: boolean } {
    const owner = this.findScreen(screenMemoryKey(url));
    if (owner) {
      this.focus(owner);
      this.setUrl(owner, url, entry);
      return { reset: false };
    }
    const id = this.nextId();
    this.focused = id;
    this.layout = singleLayout(id);
    this.pending.clear();
    this.states = new Map([
      [
        id,
        {
          id,
          url,
          ...(entry === undefined ? {} : { entry }),
          active: "main",
          mode: "NORMAL",
          prompt: null,
        },
      ],
    ]);
    return { reset: true };
  }

  findScreen(screenKey: string, exceptId?: string): string | null {
    for (const split of this.splits()) {
      if (split.id !== exceptId && screenMemoryKey(split.url) === screenKey) return split.id;
    }
    return null;
  }

  targetForScreen(url: string): { id: string; other: boolean } {
    const owner = this.findScreen(screenMemoryKey(url));
    if (owner && owner !== this.focused) return { id: owner, other: true };
    return { id: this.focused, other: false };
  }

  historyTarget(url: string, recordedId?: string): string {
    const owner = this.findScreen(screenMemoryKey(url));
    if (owner) return owner;
    if (recordedId && this.states.has(recordedId)) return recordedId;
    return this.focused;
  }

  split(direction: SplitDirection, url: string, entry?: string): SplitWindowState {
    const id = this.nextId();
    this.layout = splitLeaf(this.layout, this.focused, id, direction);
    const state: SplitWindowState = {
      id,
      url,
      ...(entry === undefined ? {} : { entry }),
      active: "main",
      mode: "NORMAL",
      prompt: null,
    };
    this.states.set(id, state);
    this.focused = id;
    return state;
  }

  close(id: string): { closed: SplitWindowState; nextFocus: string } | null {
    const closed = this.states.get(id);
    if (!closed) return null;
    const ids = this.ids();
    if (ids.length <= 1) return null;
    const index = ids.indexOf(id);
    const nextFocus = ids[index + 1] ?? ids[index - 1];
    this.layout = closeLeaf(this.layout, id)!;
    this.states.delete(id);
    this.pending.delete(id);
    if (this.focused === id) this.focused = nextFocus;
    return { closed, nextFocus };
  }

  markPending(id: string): number {
    const token = ++this.pendingCounter;
    if (this.states.has(id)) this.pending.set(id, token);
    return token;
  }

  isPending(id: string, token?: number): boolean {
    const current = this.pending.get(id);
    if (current === undefined) return false;
    return token === undefined || current === token;
  }

  clearPending(id: string, token?: number): boolean {
    const current = this.pending.get(id);
    if (current === undefined) return false;
    if (token !== undefined && current !== token) return false;
    this.pending.delete(id);
    return true;
  }

  focus(id: string): SplitWindowState | null {
    const state = this.states.get(id);
    if (!state) return null;
    this.focused = id;
    return state;
  }

  setUrl(id: string, url: string, entry?: string): void {
    const state = this.states.get(id);
    if (!state) return;
    state.url = url;
    if (entry === undefined) delete state.entry;
    else state.entry = entry;
  }

  setActive(id: string, active: SplitActive): void {
    const state = this.states.get(id);
    if (state) state.active = active;
  }

  setMode(id: string, mode: Mode): void {
    const state = this.states.get(id);
    if (state) state.mode = mode;
  }

  openPrompt(id: string, prompt: SplitPromptState): void {
    const state = this.states.get(id);
    if (state) state.prompt = prompt;
  }

  closePrompt(id: string): void {
    const state = this.states.get(id);
    if (state) state.prompt = null;
  }

  setPromptSpec(id: string, spec: PromptSpec): void {
    const prompt = this.states.get(id)?.prompt;
    if (prompt) prompt.spec = spec;
  }

  setPromptDraft(id: string, draft: string): void {
    const prompt = this.states.get(id)?.prompt;
    if (prompt) prompt.draft = draft;
  }

  setPromptImage(id: string, image: string | null): void {
    const prompt = this.states.get(id)?.prompt;
    if (prompt) prompt.image = image;
  }

  neighbor(id: string, direction: LayoutDirection): string | null {
    return neighborOf(this.layout, id, direction);
  }

  resize(kind: ResizeKind): boolean {
    const result = resizeLeaf(this.layout, this.focused, kind);
    if (!result.changed) return false;
    this.layout = result.node;
    return true;
  }

  move(edge: MoveEdge): boolean {
    const next = moveLeaf(this.layout, this.focused, edge);
    if (next === this.layout) return false;
    this.layout = next;
    return true;
  }

  leftmostTop(): string {
    const rects = layoutRects(this.layout);
    let best = this.ids()[0];
    let bestLeft = Infinity;
    let bestTop = Infinity;
    for (const [id, rect] of rects) {
      if (
        rect.left < bestLeft - 1e-9 ||
        (Math.abs(rect.left - bestLeft) <= 1e-9 && rect.top < bestTop - 1e-9)
      ) {
        best = id;
        bestLeft = rect.left;
        bestTop = rect.top;
      }
    }
    return best;
  }

  save(): SavedWindowLayout {
    return {
      layout: saveLayout(this.layout),
      focused: this.focused,
      splits: this.splits().map((split) => ({
        id: split.id,
        url: split.url,
        ...(split.entry === undefined ? {} : { entry: split.entry }),
        active: split.active,
      })),
    };
  }
}
