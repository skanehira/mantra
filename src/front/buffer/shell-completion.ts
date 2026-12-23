import type {
  CommandShellTarget,
  ShellCommands,
  ShellDirectory,
  ShellDirectoryEntry,
} from "../../shared/api/command-shell";
import type { CompletionAnswer, CompletionItem } from "./completion-window";
import type { ShellWord } from "./command-shell";
import {
  createDirectoryListings,
  matchDirectoryEntries,
  type DirectoryLookupFunction,
} from "./directory-listings";

export type ShellCompletionPort = {
  resolveTarget(): Promise<CommandShellTarget | null>;
  commands(): Promise<ShellCommands>;
  directory(target: CommandShellTarget, path: string): Promise<ShellDirectory>;
};

export type ShellCompletion = {
  query(word: ShellWord): CompletionAnswer;
  ensure(word: ShellWord): void;
  resetCommands(): void;
  subscribe(listener: () => void): () => void;
  snapshot(): number;
};

export class ShellTargetMissingError extends Error {}

const shellSpecials = new Set([
  "\\",
  '"',
  "'",
  "`",
  "$",
  ";",
  "&",
  "|",
  "<",
  ">",
  "(",
  ")",
  "*",
  "?",
  "[",
  "]",
  "#",
  "!",
  "~",
]);

export function escapeShellName(name: string): string {
  let escaped = "";
  for (const char of name)
    escaped += shellSpecials.has(char) || /\s/u.test(char) ? `\\${char}` : char;
  return escaped;
}

export function unescapeShellWord(word: string): string {
  let plain = "";
  for (let index = 0; index < word.length; index += 1) {
    if (word[index] === "\\" && index + 1 < word.length) {
      index += 1;
      plain += word[index];
    } else plain += word[index];
  }
  return plain;
}

export function splitShellWord(word: string): { directory: string; prefix: string } {
  const slash = word.lastIndexOf("/");
  return slash < 0
    ? { directory: "", prefix: word }
    : { directory: word.slice(0, slash + 1), prefix: word.slice(slash + 1) };
}

export type ShellCandidateSource = "commands" | "files";

export function shellCandidateSource(word: string, index: number): ShellCandidateSource | null {
  if (word.startsWith("-") || word.includes("=") || /["'`$]/.test(word)) return null;
  if (index === 0 && !word.includes("/")) return "commands";
  return "files";
}

const byName = (a: string, b: string) => {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left !== right) return left < right ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

export function matchShellCommands(names: readonly string[], prefix: string): string[] {
  if (prefix === "") return [];
  const lower = prefix.toLowerCase();
  return names.filter((name) => name.toLowerCase().startsWith(lower)).toSorted(byName);
}

export function shellFileItems(
  directory: string,
  entries: readonly ShellDirectoryEntry[],
  prefix: string,
): CompletionItem[] {
  return matchDirectoryEntries(entries, unescapeShellWord(prefix)).map((entry) => {
    const insert = `${directory}${escapeShellName(entry.name)}${entry.directory ? "/" : ""}`;
    return {
      insert,
      label: insert,
      description: "",
      ...(entry.directory ? { continues: true } : {}),
    };
  });
}

export function acceptShellCompletion(
  input: string,
  word: ShellWord,
  insert: string,
  continues: boolean,
): { value: string; cursor: number } {
  const before = input.slice(0, word.start);
  const after = input.slice(word.cursor);
  if (continues) return { value: before + insert + after, cursor: word.start + insert.length };
  const space = /^[ \t]/.test(after) ? "" : " ";
  return {
    value: before + insert + space + after,
    cursor: word.start + insert.length + space.length,
  };
}

type CommandsState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; data: ShellCommands }
  | { kind: "failed"; message: string };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function isMissingTarget(error: unknown): boolean {
  if (error instanceof ShellTargetMissingError) return true;
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error.status === 404 || error.status === 409)
  );
}

export function createShellCompletion(port: ShellCompletionPort): ShellCompletion {
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  let target: CommandShellTarget | null | undefined;
  let resolving: Promise<void> | null = null;
  let commands: CommandsState = { kind: "idle" };
  let listings: DirectoryLookupFunction<ShellDirectory> | null = null;

  const ensureTarget = () => {
    if (target !== undefined || resolving) return;
    resolving = port.resolveTarget().then(
      (value) => {
        target = value;
        resolving = null;
        changed();
      },
      () => {
        target = null;
        resolving = null;
        changed();
      },
    );
  };

  const getListings = () => {
    listings ??= createDirectoryListings<ShellDirectory>(async (directory) => {
      if (target === undefined || target === null) throw new ShellTargetMissingError();
      return port.directory(target, directory);
    }, changed);
    return listings;
  };

  const ensure = (word: ShellWord) => {
    const source = shellCandidateSource(word.word, word.index);
    if (!source) return;
    if (source === "commands") {
      if (word.word === "" || commands.kind !== "idle") return;
      commands = { kind: "loading" };
      port.commands().then(
        (data) => {
          commands = { kind: "ready", data };
          changed();
        },
        (error: unknown) => {
          commands = { kind: "failed", message: messageOf(error) };
          changed();
        },
      );
      return;
    }
    if (target === undefined) {
      ensureTarget();
      return;
    }
    if (target === null) return;
    const { directory } = splitShellWord(word.word);
    getListings()(unescapeShellWord(directory));
  };

  const query = (word: ShellWord): CompletionAnswer => {
    const source = shellCandidateSource(word.word, word.index);
    if (!source) return { kind: "items", items: [] };
    if (source === "commands") {
      if (word.word === "") return { kind: "items", items: [] };
      if (commands.kind === "failed")
        return { kind: "message", text: `候補を読み込めませんでした: ${commands.message}` };
      if (commands.kind !== "ready") return { kind: "message", text: "候補を読み込んでいます…" };
      return {
        kind: "items",
        items: matchShellCommands(commands.data.names, word.word).map((name) => ({
          insert: name,
          label: name,
          description: "",
        })),
        ...(commands.data.truncated
          ? { note: "コマンドが多いため、名前の順の先頭 5,000 件から探しています" }
          : {}),
      };
    }
    if (target === undefined) return { kind: "message", text: "候補を読み込んでいます…" };
    if (target === null) return { kind: "message", text: "実行先の場所が見つかりません" };
    const { directory, prefix } = splitShellWord(word.word);
    const requestPath = unescapeShellWord(directory);
    const state = getListings().peek(requestPath);
    if (!state || state.kind === "loading")
      return { kind: "message", text: "候補を読み込んでいます…" };
    if (state.kind === "failed") {
      if (isMissingTarget(state.error))
        return { kind: "message", text: "実行先の場所が見つかりません" };
      return {
        kind: "message",
        text: `候補を読み込めませんでした: ${messageOf(state.error)}`,
      };
    }
    const { listing } = state;
    if (listing.status === "missing") return { kind: "items", items: [] };
    if (listing.status === "unreadable")
      return { kind: "message", text: `ディレクトリを読めません: ${requestPath || "."}` };
    return {
      kind: "items",
      items: shellFileItems(directory, listing.entries, prefix),
      ...(listing.truncated
        ? { note: "項目が多いため、名前の順の先頭 5,000 件から探しています" }
        : {}),
    };
  };

  return {
    query,
    ensure,
    resetCommands() {
      if (commands.kind === "failed") commands = { kind: "idle" };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => version,
  };
}
