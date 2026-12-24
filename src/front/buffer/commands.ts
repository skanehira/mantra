import type { ActionRegistry, KeymapEntry } from "./keymap/registry";
import type { CompletionItem } from "./completion-window";
import { normalizeKeys, parseKeys, sourceKeys } from "../../shared/settings/key-notation";
import {
  emptyShellCommandMessage,
  longShellCommandMessage,
  maxShellCommandBytes,
} from "../../shared/api/command-shell";

export type ShellCommandLine =
  | { kind: "command"; command: string; read: boolean }
  | { kind: "error"; message: string };

export function isShellCommandLine(input: string, prefix?: string): boolean {
  return (
    (prefix === undefined || prefix === ":") && (input.startsWith("!") || input.startsWith("r!"))
  );
}

export function shellCommandLine(input: string): ShellCommandLine | null {
  const body = input.startsWith(":") ? input.slice(1) : input;
  const read = body.startsWith("r!");
  if (!read && !body.startsWith("!")) return null;
  const command = body.slice(read ? 2 : 1);
  if (command.trim() === "") return { kind: "error", message: emptyShellCommandMessage };
  if (new TextEncoder().encode(command).length > maxShellCommandBytes)
    return { kind: "error", message: longShellCommandMessage };
  return { kind: "command", command, read };
}
export type CommandInfo = { name: string; label: string; where?: string };
export type CommandDef = CommandInfo & {
  run(args: string[], raw: string): void | Promise<void>;
  complete?: (arg: string) => CompletionItem[];
};
export class CommandRetry extends Error {
  readonly run: () => Promise<void>;
  constructor(message: string, run: () => Promise<void>) {
    super(message);
    this.run = run;
  }
}
export class CommandRegistry {
  private readonly currentSplit?: () => string | undefined;
  constructor(currentSplit?: () => string | undefined) {
    this.currentSplit = currentSplit;
  }
  private commands = new Map<string, CommandDef>();
  private scoped = new Map<string, Map<string, CommandDef>>();
  private listeners = new Set<() => void>();
  private help = new Map<string, CommandInfo>();
  private current: CommandInfo[] = [];
  register(command: CommandDef, splitId?: string): () => void {
    if (splitId === undefined) {
      this.commands.set(command.name, command);
      this.emit();
      return () => {
        if (this.commands.get(command.name) === command) {
          this.commands.delete(command.name);
          this.emit();
        }
      };
    }
    const own = this.scoped.get(splitId) ?? new Map<string, CommandDef>();
    own.set(command.name, command);
    this.scoped.set(splitId, own);
    this.emit();
    return () => {
      if (own.get(command.name) !== command) return;
      own.delete(command.name);
      if (own.size === 0) this.scoped.delete(splitId);
      this.emit();
    };
  }
  declareHelp(commands: readonly CommandInfo[]): () => void {
    commands.forEach((command) => this.help.set(command.name, command));
    this.emit();
    return () => {
      commands.forEach((command) => {
        if (this.help.get(command.name) === command) this.help.delete(command.name);
      });
      this.emit();
    };
  }
  get(name: string): CommandDef | undefined {
    const split = this.currentSplit?.();
    return (
      (split === undefined ? undefined : this.scoped.get(split)?.get(name)) ??
      this.commands.get(name)
    );
  }
  all(): CommandInfo[] {
    return this.current;
  }
  snapshot = (): CommandInfo[] => this.current;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  refresh(): void {
    this.emit();
  }
  private emit(): void {
    const split = this.currentSplit?.();
    const own = split === undefined ? undefined : this.scoped.get(split);
    const commands = own?.size ? new Map([...this.commands, ...own]) : this.commands;
    this.current = [...new Map<string, CommandInfo>([...this.help, ...commands]).values()];
    this.listeners.forEach((listener) => listener());
  }
}
export type CommandEnvironment = {
  actions: ActionRegistry;
  commands: CommandRegistry;
  notify(message: string, kind?: "error" | "info"): void;
  save(entry: KeymapEntry): Promise<void>;
  quit(): void;
  jump?(line: number): void;
  shell?(command: string, read: boolean): void | Promise<void>;
};
export async function executeCommand(input: string, env: CommandEnvironment): Promise<void> {
  const shell = shellCommandLine(input);
  if (shell) {
    if (shell.kind === "error") {
      env.notify(shell.message, "error");
      return;
    }
    if (!env.shell) {
      env.notify("シェルコマンドを実行できません", "error");
      return;
    }
    await env.shell(shell.command, shell.read);
    return;
  }
  const [name, ...args] = input.trim().replace(/^:/, "").split(/\s+/);
  if (/^\d+$/.test(name)) {
    env.jump?.(Math.max(0, Number(name) - 1));
    return;
  }
  if (name === "q") {
    env.quit();
    return;
  }
  if (["map", "unmap", "tmap", "tunmap"].includes(name)) {
    const [keys, target] = args;
    const remove = name === "unmap" || name === "tunmap";
    if (!keys || args.length !== (remove ? 1 : 2) || (!remove && !target)) {
      env.notify(`使い方: :${name} <キー>${remove ? "" : " <動作の名前か Vim のキー列>"}`, "error");
      return;
    }
    if (!parseKeys(keys, remove ? "stored" : "new")) {
      env.notify(`キーの書き方が読めません: ${keys}`, "error");
      return;
    }
    const context = name.startsWith("t") ? "terminal" : "normal";
    let to: KeymapEntry["to"] = null;
    if (!remove) {
      if (env.actions.describe(target) && (context !== "terminal" || target === "terminal.normal"))
        to = { action: target };
      else if (context === "normal" && parseKeys(target)) to = { keys: normalizeKeys(target) };
      else {
        env.notify(`動作がありません: ${target}`, "error");
        return;
      }
      if (/^[a-zA-Z_][\w-]*(?:\.[a-zA-Z_][\w-]*)+$/.test(target) && !env.actions.describe(target)) {
        env.notify(`動作がありません: ${target}`, "error");
        return;
      }
    }
    await env.save({ keys: sourceKeys(keys), context, to });
    return;
  }
  const command = env.commands.get(name);
  if (command) {
    const raw = input
      .trimStart()
      .replace(/^:/, "")
      .slice(name.length + 1);
    await command.run(args, raw);
    return;
  }
  env.notify(`コマンド :${name} はありません。:h で一覧を見られます`, "error");
}
