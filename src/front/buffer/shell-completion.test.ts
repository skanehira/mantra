import { describe, expect, it, vi } from "vite-plus/test";
import type {
  CommandShellTarget,
  ShellCommands,
  ShellComplete,
  ShellDirectory,
} from "../../shared/api/command-shell";
import { shellCompletionWord } from "./command-shell";
import type { CompletionAnswer } from "./completion-window";
import {
  acceptShellCompletion,
  createShellCompletion,
  escapeShellCandidate,
  escapeShellName,
  exactShellCandidate,
  shellCandidateSource,
  shellZshItems,
  splitShellWord,
  unescapeShellWord,
  type ShellCompletionPort,
  type ShellCompletionTimers,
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
  const complete = vi.fn<ShellCompletionPort["complete"]>(async () => ({
    status: "unavailable" as const,
    reason: "not_zsh" as const,
  }));
  return {
    commands,
    directory,
    resolveTarget,
    complete,
    port: { commands, directory, resolveTarget, complete, ...overrides },
  };
}

function manualTimers() {
  const queue: { run: () => void; cancelled: boolean }[] = [];
  const timers: ShellCompletionTimers = {
    after(_ms, run) {
      const entry = { run, cancelled: false };
      queue.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  return {
    timers,
    async fire() {
      for (let round = 0; round < 8; round += 1) {
        const ready = queue.splice(0);
        const active = ready.filter((entry) => !entry.cancelled);
        if (!active.length) break;
        for (const entry of active) entry.run();
        await settle();
      }
    },
    pending: () => queue.filter((entry) => !entry.cancelled).length,
  };
}

function make(overrides: Partial<ShellCompletionPort> = {}) {
  const f = port(overrides);
  const t = manualTimers();
  const completion = createShellCompletion(f.port, { timers: t.timers });
  return { ...f, timers: t, completion };
}

async function loadFiles(f: ReturnType<typeof make>, current: ReturnType<typeof word>) {
  f.completion.ensure(current);
  await settle();
  f.completion.ensure(current);
  await settle();
  await f.timers.fire();
  await settle();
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

  it("シェルが zsh でないときは実行先のファイル名とディレクトリ名に落ち、ディレクトリは語を続け、空白と特殊文字をエスケープし、. で始まる名前は . で始めるときだけ出す", async () => {
    const pending = deferred<ShellDirectory>();
    const directory = vi.fn<ShellCompletionPort["directory"]>(() => pending.promise);
    const f = make({ directory });
    const current = word("!cat sr");
    f.completion.ensure(current);
    await settle();
    f.completion.ensure(current);
    await settle();
    expect(f.completion.query(current)).toEqual({
      kind: "message",
      text: "候補を読み込んでいます…",
    });
    await f.timers.fire();
    expect(f.complete).toHaveBeenCalledWith(target, "cat sr", expect.anything());
    expect(directory).toHaveBeenCalledWith(target, "");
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
    expect(f.completion.query(word("!cat s"))).toEqual({
      kind: "items",
      items: [{ insert: "src/", label: "src/", description: "", continues: true }],
    });
    expect(f.completion.query(word("!cat ."))).toEqual({
      kind: "items",
      items: [{ insert: ".hidden", label: ".hidden", description: "" }],
    });
    expect(f.completion.query(word("!cat my"))).toEqual({
      kind: "items",
      items: [{ insert: "my\\ file.txt", label: "my\\ file.txt", description: "" }],
    });
    expect(f.completion.query(word("!cat d"))).toEqual({
      kind: "items",
      items: [{ insert: "docs/", label: "docs/", description: "", continues: true }],
    });
    f.completion.ensure(word("!cat do"));
    await settle();
    await f.timers.fire();
    expect(f.complete).toHaveBeenCalledTimes(1);
  });

  it("探すディレクトリの名前は語のディレクトリ部分から \\ を外して送り、候補には打ったディレクトリまでの文字を含める", async () => {
    const directory = vi.fn<ShellCompletionPort["directory"]>(async () => ({
      entries: [{ name: "note.txt", directory: false }],
      truncated: false,
      status: "listed",
    }));
    const f = make({ directory });
    const current = word("!cat my\\ dir/no");
    await loadFiles(f, current);
    expect(directory).toHaveBeenCalledWith(target, "my dir/");
    expect(f.completion.query(current)).toEqual({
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
    const f = make({ directory });
    const missing = word("!cat nothing/");
    await loadFiles(f, missing);
    expect(f.completion.query(missing)).toEqual({ kind: "items", items: [] });
    const unreadable = word("!cat locked/");
    f.completion.ensure(unreadable);
    await settle();
    await f.timers.fire();
    await settle();
    expect(f.completion.query(unreadable)).toEqual({
      kind: "message",
      text: "ディレクトリを読めません: locked/",
    });
    const root = word("!cat ");
    f.completion.ensure(root);
    await settle();
    await f.timers.fire();
    await settle();
    expect(f.completion.query(root)).toEqual({
      kind: "message",
      text: "ディレクトリを読めません: .",
    });
    f.completion.ensure(missing);
    await settle();
    await f.timers.fire();
    expect(directory).toHaveBeenCalledTimes(3);
  });

  it("実行先の場所が見つからない 404 と 409 は専用の文を出し、ほかの失敗は理由を出して、失敗は覚えない", async () => {
    const directory = vi
      .fn<ShellCompletionPort["directory"]>()
      .mockRejectedValueOnce(Object.assign(new Error("ありません"), { status: 404 }))
      .mockRejectedValueOnce(Object.assign(new Error("消えました"), { status: 409 }))
      .mockRejectedValueOnce(new Error("壊れた"));
    const f = make({ directory });
    let current = word("!cat dir0/");
    let latest: CompletionAnswer | null = null;
    f.completion.subscribe(() => {
      latest = f.completion.query(current);
    });
    f.completion.ensure(current);
    await settle();
    for (const [index, expected] of [
      "実行先の場所が見つかりません",
      "実行先の場所が見つかりません",
      "候補を読み込めませんでした: 壊れた",
    ].entries()) {
      current = word(`!cat dir${index}/`);
      f.completion.ensure(current);
      await settle();
      await f.timers.fire();
      await settle();
      expect(latest).toEqual({ kind: "message", text: expected });
    }
    expect(directory).toHaveBeenCalledTimes(3);
  });

  it("実行先が見つからないときはウィンドウに実行先の場所が見つかりませんを出す", async () => {
    const f = make({ resolveTarget: vi.fn(async () => null) });
    const current = word("!cat ");
    f.completion.ensure(current);
    await settle();
    expect(f.completion.query(current)).toEqual({
      kind: "message",
      text: "実行先の場所が見つかりません",
    });
    expect(f.complete).not.toHaveBeenCalled();
  });

  it("2 つ目以降の語は zsh の補完に頼み、150ms 待つあいだも読み込み中の案内を出し、zsh が返した順に並べる", async () => {
    const pending = deferred<ShellComplete>();
    const complete = vi.fn<ShellCompletionPort["complete"]>(() => pending.promise);
    const f = make({ complete });
    const current = word("!git p");
    f.completion.ensure(current);
    await settle();
    f.completion.ensure(current);
    await settle();
    expect(f.completion.query(current)).toEqual({
      kind: "message",
      text: "候補を読み込んでいます…",
    });
    expect(complete).not.toHaveBeenCalled();
    await f.timers.fire();
    expect(complete).toHaveBeenCalledWith(target, "git p", expect.anything());
    pending.resolve({
      status: "listed",
      candidates: [
        { text: "pull", directory: false },
        { text: "push", directory: false },
        { text: "src/", directory: true },
        { text: "my file.txt", directory: false },
      ],
      truncated: true,
    });
    await settle();
    expect(f.completion.query(current)).toEqual({
      kind: "items",
      items: [
        { insert: "pull", label: "pull", description: "" },
        { insert: "push", label: "push", description: "" },
        { insert: "src/", label: "src/", description: "", continues: true },
        { insert: "my\\ file.txt", label: "my\\ file.txt", description: "" },
      ],
      note: "候補が多いため、先頭 5,000 件から探しています",
    });
  });

  it("入力が変わったら待っている問い合わせを置き換え、送った要求を取り消し、前の応答で今の候補を変えない", async () => {
    const first = deferred<ShellComplete>();
    const second = deferred<ShellComplete>();
    const signals: (AbortSignal | undefined)[] = [];
    const complete = vi
      .fn<ShellCompletionPort["complete"]>()
      .mockImplementationOnce((_target, _text, signal) => {
        signals.push(signal);
        return first.promise;
      })
      .mockImplementationOnce((_target, _text, signal) => {
        signals.push(signal);
        return second.promise;
      });
    const f = make({ complete });
    const a = word("!git p");
    f.completion.ensure(a);
    await settle();
    f.completion.ensure(a);
    await settle();
    await f.timers.fire();
    expect(complete).toHaveBeenCalledTimes(1);
    const b = word("!git pu");
    f.completion.ensure(b);
    expect(signals[0]?.aborted).toBe(true);
    await settle();
    await f.timers.fire();
    expect(complete).toHaveBeenLastCalledWith(target, "git pu", expect.anything());
    first.resolve({
      status: "listed",
      candidates: [{ text: "pull", directory: false }],
      truncated: false,
    });
    await settle();
    expect(f.completion.query(b)).toEqual({
      kind: "message",
      text: "候補を読み込んでいます…",
    });
    second.resolve({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
      truncated: false,
    });
    await settle();
    expect(f.completion.query(b)).toEqual({
      kind: "items",
      items: [{ insert: "push", label: "push", description: "" }],
    });
  });

  it("入力が止まる前に次の入力が来たら前の問い合わせは送らずに置き換える", async () => {
    const complete = vi.fn<ShellCompletionPort["complete"]>(async () => ({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
      truncated: false,
    }));
    const f = make({ complete });
    f.completion.ensure(word("!git p"));
    await settle();
    f.completion.ensure(word("!git p"));
    await settle();
    f.completion.ensure(word("!git pu"));
    await settle();
    await f.timers.fire();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(target, "git pu", expect.anything());
  });

  it("zsh でないと分かったらコマンド行を閉じるまで覚え、2 つ目以降の語は 150ms 待たずにファイルの補完を使う", async () => {
    const directory = vi.fn<ShellCompletionPort["directory"]>(async () => ({
      entries: [{ name: "src", directory: true }],
      truncated: false,
      status: "listed",
    }));
    const f = make({ directory });
    const first = word("!cat sr");
    await loadFiles(f, first);
    expect(f.complete).toHaveBeenCalledTimes(1);
    const second = word("!ls sr");
    f.completion.ensure(second);
    await settle();
    expect(directory).toHaveBeenCalledTimes(1);
    expect(f.completion.query(second)).toEqual({
      kind: "items",
      items: [{ insert: "src/", label: "src/", description: "", continues: true }],
    });
    expect(f.timers.pending()).toBe(0);
  });

  it.each(["timeout", "exited", "startup_failed"] as const)(
    "zsh の補完が使えない (%s) ときはファイルの補完に落ち、次の問い合わせでまた頼む",
    async (reason) => {
      const directory = vi.fn<ShellCompletionPort["directory"]>(async () => ({
        entries: [{ name: "src", directory: true }],
        truncated: false,
        status: "listed",
      }));
      const complete = vi
        .fn<ShellCompletionPort["complete"]>()
        .mockResolvedValueOnce({ status: "unavailable", reason })
        .mockResolvedValueOnce({
          status: "listed",
          candidates: [{ text: "src/", directory: true }],
          truncated: false,
        });
      const f = make({ complete, directory });
      const first = word("!cat s");
      await loadFiles(f, first);
      expect(directory).toHaveBeenCalledTimes(1);
      expect(f.completion.query(first)).toEqual({
        kind: "items",
        items: [{ insert: "src/", label: "src/", description: "", continues: true }],
      });
      const second = word("!cat sr");
      f.completion.ensure(second);
      await settle();
      await f.timers.fire();
      await settle();
      expect(complete).toHaveBeenCalledTimes(2);
      expect(f.completion.query(second)).toEqual({
        kind: "items",
        items: [{ insert: "src/", label: "src/", description: "", continues: true }],
      });
    },
  );

  it("補完の問い合わせが失敗したときはファイルの補完に落ち、次の問い合わせでまた頼む", async () => {
    const directory = vi.fn<ShellCompletionPort["directory"]>(async () => ({
      entries: [{ name: "src", directory: true }],
      truncated: false,
      status: "listed",
    }));
    const complete = vi
      .fn<ShellCompletionPort["complete"]>()
      .mockRejectedValueOnce(new Error("壊れた"))
      .mockResolvedValueOnce({
        status: "listed",
        candidates: [{ text: "src/", directory: true }],
        truncated: false,
      });
    const f = make({ complete, directory });
    const first = word("!cat s");
    await loadFiles(f, first);
    expect(f.completion.query(first)).toEqual({
      kind: "items",
      items: [{ insert: "src/", label: "src/", description: "", continues: true }],
    });
    const second = word("!cat sr");
    f.completion.ensure(second);
    await settle();
    await f.timers.fire();
    await settle();
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("実行先の場所が見つからない 404 と 409 のときも zsh でないことは覚えない", async () => {
    const directory = vi
      .fn<ShellCompletionPort["directory"]>()
      .mockRejectedValueOnce(Object.assign(new Error("ありません"), { status: 404 }))
      .mockResolvedValueOnce({ entries: [], truncated: false, status: "listed" });
    const complete = vi
      .fn<ShellCompletionPort["complete"]>()
      .mockRejectedValueOnce(Object.assign(new Error("ありません"), { status: 404 }))
      .mockResolvedValueOnce({ status: "unavailable", reason: "not_zsh" });
    const f = make({ complete, directory });
    const first = word("!cat a");
    let latest: CompletionAnswer | null = null;
    f.completion.subscribe(() => {
      latest = f.completion.query(first);
    });
    await loadFiles(f, first);
    expect(latest).toEqual({ kind: "message", text: "実行先の場所が見つかりません" });
    const second = word("!cat b");
    f.completion.ensure(second);
    await settle();
    await f.timers.fire();
    await settle();
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it(":r! の 2 つ目以降の語も zsh に頼み、! と r! を除いた文を送る", async () => {
    const complete = vi.fn<ShellCompletionPort["complete"]>(async () => ({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
      truncated: false,
    }));
    const f = make({ complete });
    const current = word("r!git p");
    f.completion.ensure(current);
    await settle();
    f.completion.ensure(current);
    await settle();
    await f.timers.fire();
    expect(complete).toHaveBeenCalledWith(target, "git p", expect.anything());
    expect(f.completion.query(current)).toEqual({
      kind: "items",
      items: [{ insert: "push", label: "push", description: "" }],
    });
  });

  it.each([
    ["-", "!cat -v", 1, "shell"],
    ["先頭の -", "!-v", 0, null],
    ["=", "!cat a=b", 1, null],
    ['"', '!cat "a', 1, null],
    ["'", "!cat 'a", 1, null],
    ["`", "!cat `a", 1, null],
    ["$", "!cat $HOME", 1, null],
  ])("語が %s を含むときの候補の元は表どおりになる", (_case, input, index, expected) => {
    expect(shellCandidateSource(word(input).word, index)).toBe(expected);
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

  it("候補が 1 件だけで打った語と完全に一致しディレクトリでないときだけ、候補をそのまま入れる候補として扱う", () => {
    const current = word("!git push");
    const answer: CompletionAnswer = {
      kind: "items",
      items: [{ insert: "push", label: "push", description: "" }],
    };
    expect(exactShellCandidate(answer, current)).toEqual(answer.items[0]);
    expect(
      exactShellCandidate(
        {
          kind: "items",
          items: [{ insert: "push/", label: "push/", description: "", continues: true }],
        },
        word("!git push/"),
      ),
    ).toBeNull();
    expect(
      exactShellCandidate(
        { kind: "items", items: [{ insert: "pull", label: "pull", description: "" }] },
        current,
      ),
    ).toBeNull();
    expect(
      exactShellCandidate(
        {
          kind: "items",
          items: [
            { insert: "push", label: "push", description: "" },
            { insert: "pull", label: "pull", description: "" },
          ],
        },
        current,
      ),
    ).toBeNull();
  });

  it("zsh の候補は先頭の ~/・./・../・/ を残して区切った部分ごとにエスケープし、ディレクトリには / を付ける", () => {
    expect(escapeShellCandidate("src/my file.txt")).toBe("src/my\\ file.txt");
    expect(escapeShellCandidate("~/My Docs/a b")).toBe("~/My\\ Docs/a\\ b");
    expect(escapeShellCandidate("./a;b")).toBe("./a\\;b");
    expect(escapeShellCandidate("../a&b")).toBe("../a\\&b");
    expect(escapeShellCandidate("/usr/my bin/x")).toBe("/usr/my\\ bin/x");
    expect(
      shellZshItems([
        { text: "src/", directory: true },
        { text: "a b", directory: false },
      ]),
    ).toEqual([
      { insert: "src/", label: "src/", description: "", continues: true },
      { insert: "a\\ b", label: "a\\ b", description: "" },
    ]);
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
