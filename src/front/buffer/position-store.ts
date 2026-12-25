import { z } from "zod";
import { RIGHT_WIDTH } from "./right-width";
import type { RightState } from "./right-window";
const anchor = {
  id: z.string().optional(),
  seq: z.number().int().nonnegative().optional(),
  seqLine: z.number().int().nonnegative().optional(),
};
const positionSchema = z.object({
  line: z.number().int().nonnegative(),
  column: z.number().int().nonnegative(),
  topLine: z.number().int().nonnegative(),
  ...anchor,
});
const rightView = z.object({
  view: z.string(),
  target: z.string(),
  parent: z.string().optional(),
  task: z.object({ id: z.string(), conversationId: z.string() }).optional(),
});
const rightStateSchema = z.object({
  current: rightView.nullable(),
  stack: z.array(rightView),
});
const screenSchema = z.object({ active: z.string() });
const rawScreenSchema = z.object({ right: rightStateSchema.optional(), active: z.string() });
export type ScreenMemory = z.infer<typeof screenSchema>;
const jumpSchema = z.object({
  url: z.string(),
  entry: z.string().optional(),
  window: z.string(),
  windowKey: z.string().optional(),
  splitId: z.string().optional(),
  line: z.number().int().nonnegative(),
  ...anchor,
});
const sideFileSchema = z.object({ path: z.string() });
export type RememberedSideFile = z.infer<typeof sideFileSchema>;
const expansionSchema = z.object({ urgent: z.boolean(), projects: z.array(z.string()) });
export type TreeExpansion = z.infer<typeof expansionSchema>;
const rawSchema = z.object({
  positions: z.array(z.tuple([z.string(), positionSchema])),
  screens: z.array(z.tuple([z.string(), rawScreenSchema])).catch([]),
  right: rightStateSchema.optional(),
  active: z.string().optional(),
  commands: z.array(z.string()),
  jumps: z.array(jumpSchema),
  rightWidth: z.number().catch(RIGHT_WIDTH.base),
  treeOpen: z.boolean().catch(true),
  sideFiles: z.array(z.tuple([z.string(), sideFileSchema])).catch([]),
  sideRatio: z.number().catch(0.5),
  window: z.unknown().optional(),
});
type SavedData = Omit<z.infer<typeof rawSchema>, "screens" | "active"> & {
  screens: [string, ScreenMemory][];
};
export type SavedPosition = z.infer<typeof positionSchema>;
export type Jump = z.infer<typeof jumpSchema>;
export type StoragePort = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};
export type TimerPort = { schedule(fn: () => void, ms: number): () => void };
export class PositionStore {
  private data: SavedData = {
    positions: [],
    screens: [],
    commands: [],
    jumps: [],
    rightWidth: RIGHT_WIDTH.base,
    treeOpen: true,
    sideFiles: [],
    sideRatio: 0.5,
  };
  private legacyScreen: ScreenMemory | null = null;
  private legacyRights = new Map<string, RightState>();
  private cancelTimer: (() => void) | null = null;
  private storage?: StoragePort;
  private timers?: TimerPort;
  private key: string;
  private expansionKey: string;
  private expansionChanged = false;
  private treeExpansion: TreeExpansion = { urgent: true, projects: [] };
  constructor(
    storage?: StoragePort,
    timers?: TimerPort,
    workspace?: { id: string; reset: boolean; revision?: number },
  ) {
    this.key = workspace ? "mantra:positions:v1:" + workspace.id : "mantra:positions:v1";
    this.expansionKey = this.key + ":expansion";
    if (workspace?.revision) this.key += ":" + workspace.revision;
    try {
      const raw = storage?.getItem(this.expansionKey);
      if (raw) this.treeExpansion = expansionSchema.parse(JSON.parse(raw));
    } catch {
      this.treeExpansion = { urgent: true, projects: [] };
    }
    this.storage = storage;
    this.timers = timers;
    try {
      const raw = storage?.getItem(this.key);
      if (raw) {
        const saved: unknown = JSON.parse(raw);
        const result = rawSchema.safeParse(saved);
        if (result.success) {
          const parsed = result.data;
          const hasScreens = saved !== null && typeof saved === "object" && "screens" in saved;
          this.data = {
            positions: parsed.positions,
            screens: hasScreens
              ? parsed.screens.map(([key, value]): [string, ScreenMemory] => [
                  key,
                  { active: value.active },
                ])
              : [],
            ...(parsed.right === undefined ? {} : { right: parsed.right }),
            commands: parsed.commands,
            jumps: parsed.jumps,
            rightWidth: parsed.rightWidth,
            treeOpen: parsed.treeOpen,
            sideFiles: parsed.sideFiles,
            sideRatio: parsed.sideRatio,
            ...(parsed.window === undefined ? {} : { window: parsed.window }),
          };
          if (hasScreens) {
            for (const [key, value] of parsed.screens)
              if (value.right) this.legacyRights.set(key, value.right);
          } else if (parsed.active !== undefined) {
            this.legacyScreen = { active: parsed.active };
          }
        }
      }
      if (workspace) {
        this.data.treeOpen = storage?.getItem("mantra:tree-open") !== "false";
        if (workspace.reset) {
          this.data.screens = [];
          this.data.window = undefined;
          this.data.right = undefined;
          this.legacyScreen = null;
          this.legacyRights.clear();
        }
      }
    } catch {
      this.data = {
        positions: [],
        screens: [],
        commands: [],
        jumps: [],
        rightWidth: RIGHT_WIDTH.base,
        treeOpen: true,
        sideFiles: [],
        sideRatio: 0.5,
      };
    }
  }
  adoptLegacyScreen(key: string): void {
    if (this.legacyScreen) {
      const legacy = this.legacyScreen;
      this.legacyScreen = null;
      if (!this.screen(key)) this.setScreen(key, legacy);
    }
    if (this.data.right === undefined) {
      const legacyRight = this.legacyRights.get(key);
      if (legacyRight) this.data.right = legacyRight;
    }
    this.legacyRights.clear();
  }
  right(): RightState | null {
    return this.data.right ?? null;
  }
  setRight(state: RightState): void {
    this.data.right = state;
    this.changed();
  }
  screen(key: string): ScreenMemory | null {
    return this.data.screens.find(([name]) => name === key)?.[1] ?? null;
  }
  setScreen(key: string, memory: ScreenMemory): void {
    this.data.screens = [
      ...this.data.screens.filter(([name]) => name !== key),
      [key, memory] as [string, ScreenMemory],
    ].slice(-50);
    this.changed();
  }
  position(key: string): SavedPosition | null {
    return this.data.positions.find(([name]) => name === key)?.[1] ?? null;
  }
  setPosition(key: string, value: SavedPosition): void {
    this.data.positions = [
      ...this.data.positions.filter(([name]) => name !== key),
      [key, value] as [string, SavedPosition],
    ].slice(-200);
    this.changed();
  }
  rightWidth(): number {
    return this.data.rightWidth;
  }
  setRightWidth(width: number): void {
    this.data.rightWidth = width;
    this.changed();
  }
  sideFile(conversation: string): RememberedSideFile | null {
    return this.data.sideFiles.find(([id]) => id === conversation)?.[1] ?? null;
  }
  setSideFile(conversation: string, file: RememberedSideFile | null): void {
    const others = this.data.sideFiles.filter(([id]) => id !== conversation);
    this.data.sideFiles = (
      file ? [...others, [conversation, file] as [string, RememberedSideFile]] : others
    ).slice(-20);
    this.changed();
  }
  sideRatio(): number {
    return this.data.sideRatio;
  }
  setSideRatio(ratio: number): void {
    this.data.sideRatio = ratio;
    this.changed();
  }
  expansion(): TreeExpansion {
    return this.treeExpansion;
  }
  setExpansion(expansion: TreeExpansion) {
    this.treeExpansion = expansion;
    this.expansionChanged = true;
    this.changed();
  }
  treeOpen(): boolean {
    return this.data.treeOpen;
  }
  setTreeOpen(open: boolean): void {
    this.data.treeOpen = open;
    this.changed();
  }
  commands(): string[] {
    return [...this.data.commands];
  }
  addCommand(command: string): void {
    if (command.trim()) this.data.commands = [command, ...this.data.commands].slice(0, 50);
    this.changed();
  }
  jumps(): Jump[] {
    return [...this.data.jumps];
  }
  setJumps(jumps: Jump[]): void {
    this.data.jumps = jumps.slice(-50);
    this.changed();
  }
  windowLayout(): unknown {
    return this.data.window;
  }
  setWindowLayout(window: unknown): void {
    this.data.window = window;
    this.changed();
  }
  private changed(): void {
    if (!this.timers) return;
    this.cancelTimer?.();
    this.cancelTimer = this.timers.schedule(() => this.flush(), 300);
  }
  flush = (): void => {
    this.cancelTimer?.();
    this.cancelTimer = null;
    try {
      this.storage?.setItem(this.key, JSON.stringify(this.data));
      if (this.expansionChanged) {
        this.storage?.setItem(this.expansionKey, JSON.stringify(this.treeExpansion));
        this.expansionChanged = false;
      }
      if (this.key !== "mantra:positions:v1")
        this.storage?.setItem("mantra:tree-open", String(this.data.treeOpen));
    } catch {
      return;
    }
  };
}
