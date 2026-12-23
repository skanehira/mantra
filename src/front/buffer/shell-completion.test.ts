import { describe, expect, it, vi } from "vite-plus/test";
import type {
  CommandShellTarget,
  ShellCommands,
  ShellDirectory,
} from "../../shared/api/command-shell";
import { shellCompletionWord } from "./command-shell";
import type { CompletionAnswer } from "./completion-window";
import {
  acceptShellCompletion,
  createShellCompletion,
  escapeShellName,
  shellCandidateSource,
  splitShellWord,
  unescapeShellWord,
  type ShellCompletionPort,
} from "./shell-completion";

const target: CommandShellTarget = {
  projectId: "p",
  conversationId: "c",
  worktreeId: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settle() {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function word(input: string, cursor = input.length) {
  const parsed = shellCompletionWord(input, cursor, ":");
  if (!parsed) throw new Error(`語が切り出せません: ${input}`);
  return parsed;
}

function port(overrides: Partial<ShellCompletionPort> = {}) {
  const commands = vi.fn<ShellCompletionPort["commands"]>(async () => ({
    names: [],
    truncated: false,
  }));
  const directory = vi.fn<ShellCompletionPort["directory"]>(async () => ({
    entries: [],
    truncated: false,
    status: "listed",
  }));
  const resolveTarget = vi.fn<ShellCompletionPort["resolveTarget"]>(async () => target);
  return {
    commands,
    directory,
    resolveTarget,
    port: { commands, directory, resolveTarget, ...overrides },
  };
}

describe("シェルコマンドの補完", () => {
  it("コマンド名は PATH の候補から大文字と小文字を区別せず先頭一致で絞り、名前の順に並べる", async () => {
    const pending = deferred<ShellCommands>();
    const f = port({ commands: vi.fn(() => pending.promise) });
    const completion = createShellCompletion(f.port);
    const first = word("!gi");
    completion.ensure(first);
    expect(completion.query(first)).toEqual({
      kind: "message",
      text: "候補を読み込んでいます…",
    });
    pending.resolve({ names: ["grep", "Git", "git", "vp"], truncated: false });
    await settle();
    expect(completion.query(first)).toEqual({
      kind: "items",
      items: [
        { insert: "Git", label: "Git", description: "" },
        { insert: "git", label: "git", description: "" },
      ],
    });
    expect(completion.query(word("!zz"))).toEqual({ kind: "items", items: [] });
    completion.ensure(first);
    expect(f.port.commands).toHaveBeenCalledTimes(1);
  });

  it("コマンド名が 5,000 件で切れているときは下の段に知らせる", async () => {
    const completion = createShellCompletion(
      port({
        commands: vi.fn(async () => ({ names: ["git"], truncated: true })),
      }).port,
    );
    const current = word("!gi");
    completion.ensure(current);
    await settle();
    expect(completion.query(current)).toEqual({
      kind: "items",
      items: [{ insert: "git", label: "git", description: "" }],
      note: "コマンドが多いため、名前の順の先頭 5,000 件から探しています",
    });
  });

  it("コマンド名の取得に失敗したら理由を出し、次の入力で読み直す", async () => {
    const first = deferred<ShellCommands>();
    const commands = vi
      .fn<ShellCompletionPort["commands"]>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ names: ["git"], truncated: false });
    const completion = createShellCompletion(port({ commands }).port);
    const current = word("!gi");
    completion.ensure(current);
    first.reject(new Error("壊れた"));
    await settle();
    expect(completion.query(current)).toEqual({
      kind: "message",
      text: "候補を読み込めませんでした: 壊れた",
    });
    completion.resetCommands();
    completion.ensure(current);
    await settle();
    expect(completion.query(current)).toEqual({
      kind: "items",
      items: [{ insert: "git", label: "git", description: "" }],
    });
    expect(commands).toHaveBeenCalledTimes(2);
  });

  it("実行先のファイル名とディレクトリ名を返し、ディレクトリは語を続け、空白と特殊文字をエスケープし、. で始まる名前は . で始めるときだけ出す", async () => {
    const pending = deferred<ShellDirectory>();
    const directory = vi.fn<ShellCompletionPort["directory"]>(() => pending.promise);
    const completion = createShellCompletion(port({ directory }).port);
    const current = word("!cat sr");
    completion.ensure(current);
    expect(completion.query(current)).toEqual({
      kind: "message",
      text: "候補を読み込んでいます…",
    });
    await settle();
    completion.ensure(current);
    await settle();
    expect(directory).toHaveBeenCalledWith(target, "");
    expect(completion.query(current)).toEqual({
      kind: "message",
      text: "候補を読み込んでいます…",
    });
    pending.resolve({
      entries: [
        { name: ".hidden", directory: false },
        { name: "docs", directory: true },
        { name: "my file.txt", directory: false },
        { name: "src", directory: true },
      ],
      truncated: false,
      status: "listed",
    });
    await settle();
    expect(completion.query(word("!cat s"))).toEqual({
      kind: "items",
      items: [{ insert: "src/", label: "src/", description: "", continues: true }],
    });
    expect(completion.query(word("!cat ."))).toEqual({
      kind: "items",
      items: [{ insert: ".hidden", label: ".hidden", description: "" }],
    });
    expect(completion.query(word("!cat my"))).toEqual({
      kind: "items",
      items: [{ insert: "my\\ file.txt", label: "my\\ file.txt", description: "" }],
    });
    expect(completion.query(word("!cat d"))).toEqual({
      kind: "items",
      items: [{ insert: "docs/", label: "docs/", description: "", continues: true }],
    });
  });

  it("探すディレクトリの名前は語のディレクトリ部分から \\ を外して送り、候補には打ったディレクトリまでの文字を含める", async () => {
    const directory = vi.fn<ShellCompletionPort["directory"]>(async () => ({
      entries: [{ name: "note.txt", directory: false }],
      truncated: false,
      status: "listed",
    }));
    const completion = createShellCompletion(port({ directory }).port);
    const current = word("!cat my\\ dir/no");
    completion.ensure(current);
    await settle();
    completion.ensure(current);
    await settle();
    expect(directory).toHaveBeenCalledWith(target, "my dir/");
    expect(completion.query(current)).toEqual({
      kind: "items",
      items: [{ insert: "my\\ dir/note.txt", label: "my\\ dir/note.txt", description: "" }],
    });
  });

  it("ディレクトリが無いときは候補を出さず、読めないときは探すディレクトリの名前を出す", async () => {
    const directory = vi
      .fn<ShellCompletionPort["directory"]>()
      .mockResolvedValueOnce({ entries: [], truncated: false, status: "missing" })
      .mockResolvedValueOnce({ entries: [], truncated: false, status: "unreadable" })
      .mockResolvedValueOnce({ entries: [], truncated: false, status: "unreadable" });
    const completion = createShellCompletion(port({ directory }).port);
    const missing = word("!cat nothing/");
    completion.ensure(missing);
    await settle();
    completion.ensure(missing);
    await settle();
    expect(completion.query(missing)).toEqual({ kind: "items", items: [] });
    const unreadable = word("!cat locked/");
    completion.ensure(unreadable);
    await settle();
    completion.ensure(unreadable);
    await settle();
    expect(completion.query(unreadable)).toEqual({
      kind: "message",
      text: "ディレクトリを読めません: locked/",
    });
    const root = word("!cat ");
    completion.ensure(root);
    await settle();
    completion.ensure(root);
    await settle();
    expect(completion.query(root)).toEqual({
      kind: "message",
      text: "ディレクトリを読めません: .",
    });
    completion.ensure(missing);
    expect(directory).toHaveBeenCalledTimes(3);
  });

  it("実行先の場所が見つからない 404 と 409 は専用の文を出し、ほかの失敗は理由を出して、失敗は覚えない", async () => {
    const directory = vi
      .fn<ShellCompletionPort["directory"]>()
      .mockRejectedValueOnce(Object.assign(new Error("ありません"), { status: 404 }))
      .mockRejectedValueOnce(Object.assign(new Error("消えました"), { status: 409 }))
      .mockRejectedValueOnce(new Error("壊れた"));
    const completion = createShellCompletion(port({ directory }).port);
    let current = word("!cat dir0/");
    let latest: CompletionAnswer | null = null;
    completion.subscribe(() => {
      completion.ensure(current);
      latest = completion.query(current);
    });
    for (const [index, expected] of [
      "実行先の場所が見つかりません",
      "実行先の場所が見つかりません",
      "候補を読み込めませんでした: 壊れた",
    ].entries()) {
      current = word(`!cat dir${index}/`);
      completion.ensure(current);
      await settle();
      await settle();
      expect(latest).toEqual({ kind: "message", text: expected });
    }
    expect(directory).toHaveBeenCalledTimes(3);
  });

  it("実行先が見つからないときはウィンドウに実行先の場所が見つかりませんを出す", async () => {
    const completion = createShellCompletion(port({ resolveTarget: vi.fn(async () => null) }).port);
    const current = word("!cat ");
    completion.ensure(current);
    await settle();
    expect(completion.query(current)).toEqual({
      kind: "message",
      text: "実行先の場所が見つかりません",
    });
  });

  it.each([
    ["-", "!cat -v", 1],
    ["=", "!cat a=b", 1],
    ['"', '!cat "a', 1],
    ["'", "!cat 'a", 1],
    ["`", "!cat `a", 1],
    ["$", "!cat $HOME", 1],
    ["先頭の -", "!-v", 0],
  ])("語が %s を含むときは候補の元を選ばない", (_case, input, index) => {
    expect(shellCandidateSource(word(input).word, index)).toBeNull();
  });

  it("補完の候補を入れると語の始まりからカーソルまでを置き換え、後ろの文字を残す", () => {
    const current = word("!cat he", 7);
    expect(acceptShellCompletion("!cat hello", current, "hello.txt", false)).toEqual({
      value: "!cat hello.txt llo",
      cursor: 15,
    });
    expect(acceptShellCompletion("!cat docs", word("!cat do"), "docs/", true)).toEqual({
      value: "!cat docs/cs",
      cursor: 10,
    });
  });

  it("空白や特殊文字を含む名前は \\ でエスケープし、外すと元に戻る", () => {
    for (const name of ["my file.txt", "a;b", "x&y|z", "(a)*?[b]#!~", "q\"'`$", "普通"]) {
      expect(unescapeShellWord(escapeShellName(name))).toBe(name);
    }
    expect(splitShellWord("src/my\\ file")).toEqual({
      directory: "src/",
      prefix: "my\\ file",
    });
  });
});
