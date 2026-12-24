import type {
  CommandShellTarget,
  ShellCommands,
  ShellComplete,
  ShellCompletionCandidate,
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
  complete(target: CommandShellTarget, text: string, signal?: AbortSignal): Promise<ShellComplete>;
};

export type ShellCompletionTimers = {
  after(ms: number, run: () => void): () => void;
};

export type ShellCompletionOptions = {
  timers?: ShellCompletionTimers;
};

export type ShellCompletion = {
  query(word: ShellWord): CompletionAnswer;
  ensure(word: ShellWord): void;
  clear(): void;
  resetCommands(): void;
  dispose(): void;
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

export type ShellCandidateSource = "commands" | "files" | "shell";

export function shellCandidateSource(word: string, index: number): ShellCandidateSource | null {
  if (word.includes("=") || /["'`$]/.test(word)) return null;
  if (index === 0) {
    if (word.startsWith("-")) return null;
    return word.includes("/") ? "files" : "commands";
  }
  return "shell";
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

export function escapeShellCandidate(text: string): string {
  let prefix = "";
  let rest = text;
  for (const candidate of ["~/", "./", "../", "/"]) {
    if (rest.startsWith(candidate)) {
      prefix = candidate;
      rest = rest.slice(candidate.length);
      break;
    }
  }
  return prefix + rest.split("/").map(escapeShellName).join("/");
}

export function shellZshItems(candidates: readonly ShellCompletionCandidate[]): CompletionItem[] {
  return candidates.map((candidate) => {
    const base = escapeShellCandidate(candidate.text);
    const insert = candidate.directory && !base.endsWith("/") ? `${base}/` : base;
    return {
      insert,
      label: insert,
      description: "",
      ...(candidate.directory ? { continues: true } : {}),
    };
  });
}

export function exactShellCandidate(
  answer: CompletionAnswer | null,
  word: ShellWord,
): CompletionItem | null {
  if (!answer || answer.kind !== "items" || answer.items.length !== 1) return null;
  const item = answer.items[0]!;
  if (item.continues === true || item.insert !== word.word) return null;
  return item;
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

type ZshState =
  | { key: string; kind: "waiting" }
  | { key: string; kind: "listed"; candidates: ShellCompletionCandidate[]; truncated: boolean }
  | { key: string; kind: "files" };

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

const defaultTimers: ShellCompletionTimers = {
  after(ms, run) {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

export function createShellCompletion(
  port: ShellCompletionPort,
  options: ShellCompletionOptions = {},
): ShellCompletion {
  const timers = options.timers ?? defaultTimers;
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
  let zshDisabled = false;
  let zsh: ZshState | null = null;
  let cancelZsh: (() => void) | null = null;

  const clearZsh = () => {
    cancelZsh?.();
    cancelZsh = null;
    zsh = null;
  };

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

  const ensureCommands = (word: ShellWord) => {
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
  };

  const queryCommands = (word: ShellWord): CompletionAnswer => {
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
  };

  const ensureFiles = (word: ShellWord) => {
    if (word.word.startsWith("-")) return;
    if (target === undefined) {
      ensureTarget();
      return;
    }
    if (target === null) return;
    const { directory } = splitShellWord(word.word);
    getListings()(unescapeShellWord(directory));
  };

  const queryFiles = (word: ShellWord): CompletionAnswer => {
    if (word.word.startsWith("-")) return { kind: "items", items: [] };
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

  const ensureZsh = (word: ShellWord) => {
    if (target === undefined) {
      ensureTarget();
      return;
    }
    if (target === null) return;
    const key = word.text;
    if (zsh?.key === key) return;
    clearZsh();
    const state: ZshState = { key, kind: "waiting" };
    zsh = state;
    const controller = new AbortController();
    let timerCancel: (() => void) | null = null;
    let settled = false;
    const cancel = () => {
      if (settled) return;
      settled = true;
      timerCancel?.();
      controller.abort();
      if (cancelZsh === cancel) cancelZsh = null;
    };
    cancelZsh = cancel;
    const run = () => {
      if (settled || zsh !== state) return;
      port.complete(target!, key, controller.signal).then(
        (result) => {
          if (settled || zsh !== state) return;
          settled = true;
          if (cancelZsh === cancel) cancelZsh = null;
          if (result.status === "listed") {
            zsh = {
              key,
              kind: "listed",
              candidates: result.candidates,
              truncated: result.truncated,
            };
            changed();
            return;
          }
          if (result.reason === "not_zsh") zshDisabled = true;
          zsh = { key, kind: "files" };
          ensureFiles(word);
          changed();
        },
        () => {
          if (settled || zsh !== state) return;
          settled = true;
          if (cancelZsh === cancel) cancelZsh = null;
          zsh = { key, kind: "files" };
          ensureFiles(word);
          changed();
        },
      );
    };
    timerCancel = timers.after(150, run);
  };

  const ensure = (word: ShellWord) => {
    const source = shellCandidateSource(word.word, word.index);
    if (!source) {
      clearZsh();
      return;
    }
    if (source === "commands") {
      clearZsh();
      ensureCommands(word);
      return;
    }
    if (source === "shell" && !zshDisabled) {
      ensureZsh(word);
      return;
    }
    clearZsh();
    ensureFiles(word);
  };

  const query = (word: ShellWord): CompletionAnswer => {
    const source = shellCandidateSource(word.word, word.index);
    if (!source) return { kind: "items", items: [] };
    if (source === "commands") return queryCommands(word);
    if (source === "shell" && !zshDisabled) {
      if (target === undefined) return { kind: "message", text: "候補を読み込んでいます…" };
      if (target === null) return { kind: "message", text: "実行先の場所が見つかりません" };
      if (zsh && zsh.key === word.text) {
        if (zsh.kind === "listed") {
          return {
            kind: "items",
            items: shellZshItems(zsh.candidates),
            ...(zsh.truncated ? { note: "候補が多いため、先頭 5,000 件から探しています" } : {}),
          };
        }
        if (zsh.kind === "files") return queryFiles(word);
      }
      return { kind: "message", text: "候補を読み込んでいます…" };
    }
    return queryFiles(word);
  };

  return {
    query,
    ensure,
    clear() {
      clearZsh();
    },
    resetCommands() {
      if (commands.kind === "failed") commands = { kind: "idle" };
    },
    dispose() {
      clearZsh();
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
