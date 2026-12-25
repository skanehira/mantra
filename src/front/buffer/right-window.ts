export type RightView = {
  view: string;
  target: string;
  parent?: string;
  task?: { id: string; conversationId: string };
};
export type RightState = { current: RightView | null; stack: RightView[] };
export type RightFileRange = { kind: "conversation" | "project"; id: string };
export type RightContext = { conversation: string | null; fileRange: RightFileRange | null };
export type RightGuide = { title: string; message: string };
export const projectFileTreeView = "project-file-tree";
export const isThreadRight = (view: RightView) =>
  view.view === "thread" || view.view === "stock-thread";
export const isStockItemRight = (view: RightView) => view.view === "stock-item";
export const isSubagentRight = (view: RightView) =>
  view.view === "subagents" || view.view === "subagent";
export const isCommandRight = (view: RightView) =>
  view.view === "commands" || view.view === "command";
const isFileTree = (view: RightView) =>
  view.view === "file-tree" || view.view === projectFileTreeView;
export const isTimelineView = (view: string): view is "timeline" | "timeline-task" =>
  view === "timeline" || view === "timeline-task";
const transient = (view: RightView) => isThreadRight(view) && !view.parent;
const sameView = (a: RightView, b: RightView) => a.view === b.view && a.target === b.target;
const identity = (view: RightView) => `${view.view}\u0000${view.target}`;
const conversationOf = (view: RightView): string | undefined => {
  switch (view.view) {
    case "timeline":
    case "timeline-task":
    case "stock-list":
    case "stock-thread-list":
    case "subagents":
    case "commands":
      return view.target;
    case "stock-item":
    case "thread":
    case "stock-thread":
      return view.parent;
    case "subagent":
    case "command": {
      const slash = view.target.indexOf("/");
      return slash > 0 ? view.target.slice(0, slash) : undefined;
    }
    default:
      return undefined;
  }
};
const conversationBound = (view: RightView) => conversationOf(view) !== undefined;
const displayName = (view: RightView): string | null => {
  if (isTimelineView(view.view)) return "タイムライン";
  if (view.view === "stock-list" || view.view === "stock-item") return "ストック";
  if (view.view === "stock-thread-list" || isThreadRight(view)) return "スレッド";
  if (isSubagentRight(view)) return "サブエージェント";
  if (isCommandRight(view)) return "コマンド";
  return null;
};
const listFor = (view: RightView, conversation: string): RightView => {
  if (isTimelineView(view.view)) return { view: "timeline", target: conversation };
  if (view.view === "stock-list" || view.view === "stock-item")
    return { view: "stock-list", target: conversation };
  if (view.view === "stock-thread-list" || isThreadRight(view))
    return { view: "stock-thread-list", target: conversation };
  if (isSubagentRight(view))
    return { view: "subagents", target: conversation, parent: conversation };
  if (isCommandRight(view)) return { view: "commands", target: conversation, parent: conversation };
  return view;
};
export function rightGuide(view: RightView, context: RightContext): RightGuide | null {
  if (isFileTree(view)) {
    if (context.fileRange) return null;
    return {
      title: "ファイル",
      message: "会話かプロジェクトを開くと、ファイルツリーを使えます。",
    };
  }
  if (!conversationBound(view) || context.conversation !== null) return null;
  const name = displayName(view);
  return name === null ? null : { title: name, message: `会話を開くと、${name}を使えます。` };
}
export class RightWindow {
  current: RightView | null;
  private revision = 0;
  private stack: RightView[];
  private known?: ReadonlySet<string>;
  constructor(state: RightState = { current: null, stack: [] }, known?: ReadonlySet<string>) {
    this.known = known;
    const restored = this.filtered(state);
    this.current = restored.current;
    this.stack = restored.stack;
  }
  private filtered(state: RightState): RightState {
    const exists = (view: RightView) =>
      !transient(view) && (!this.known || this.known.has(view.view));
    return {
      current: state.current && exists(state.current) ? state.current : null,
      stack: state.stack.filter(exists).slice(-20),
    };
  }
  restore(state: RightState): void {
    this.revision++;
    const restored = this.filtered(state);
    this.current = restored.current;
    this.stack = restored.stack;
  }
  openingRevision(): number {
    return this.revision;
  }
  open(next: RightView): void {
    this.revision++;
    if (this.current && sameView(this.current, next)) return;
    this.stack = this.stack.filter((value) => !sameView(value, next));
    if (this.current) this.stack = [...this.stack, this.current].slice(-20);
    this.current = next;
  }
  previous(): RightView | null {
    return this.stack.at(-1) ?? null;
  }
  back(): RightView | null {
    this.revision++;
    this.current = this.stack.pop() ?? null;
    return this.current;
  }
  close(): void {
    this.revision++;
    this.current = null;
    this.stack = [];
  }
  follow(context: RightContext): boolean {
    const transform = (view: RightView): RightView => {
      if (isFileTree(view)) {
        if (!context.fileRange) return view;
        const kind = context.fileRange.kind === "project" ? projectFileTreeView : "file-tree";
        if (view.view === kind && view.target === context.fileRange.id) return view;
        return { view: kind, target: context.fileRange.id };
      }
      if (!conversationBound(view) || context.conversation === null) return view;
      if (conversationOf(view) === context.conversation) return view;
      return listFor(view, context.conversation);
    };
    const previous = JSON.stringify({ current: this.current, stack: this.stack });
    const current = this.current && transform(this.current);
    const mapped = this.stack.map(transform);
    const seen = new Set<string>();
    if (current) seen.add(identity(current));
    const stack: RightView[] = [];
    for (let index = mapped.length - 1; index >= 0; index -= 1) {
      const view = mapped[index];
      const key = identity(view);
      if (seen.has(key)) continue;
      seen.add(key);
      stack.unshift(view);
    }
    const next = { current, stack };
    if (JSON.stringify(next) === previous) return false;
    this.revision++;
    this.current = current;
    this.stack = stack;
    return true;
  }
  state(): RightState {
    return {
      current: this.current && !transient(this.current) ? this.current : null,
      stack: this.stack.filter((view) => !transient(view)),
    };
  }
}
