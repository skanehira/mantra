import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";
import { registerStatusCommand } from "../lib/conversation/status-command";
import type { ShellCompletionPort, ShellCompletionTimers } from "./shell-completion";
import { BufferController } from "./controller";
import { CommandLine } from "./CommandLine";

describe("コマンドの履歴", () => {
  it.each(
    [false, true].flatMap((history) => ["ArrowUp", "ArrowDown"].map((key) => ({ history, key }))),
  )("履歴 $history の最初の $key と履歴往復で打ちかけを保つ", ({ history, key }) => {
    const controller = new BufferController();
    if (history) controller.positions.addCommand("home");
    render(<CommandLine controller={controller} initial="" />);
    const input = screen.getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "project new" } });
    fireEvent.keyDown(input, { key });
    expect(input).toHaveValue(history && key === "ArrowUp" ? "home" : "project new");
    if (history) {
      fireEvent.keyDown(input, { key: "ArrowUp" });
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(input).toHaveValue("home");
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(input).toHaveValue("project new");
      fireEvent.change(input, { target: { value: "project other" } });
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(input).toHaveValue("home");
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(input).toHaveValue("project other");
    }
  });
});

function statusCommandLine() {
  const notices: string[] = [];
  const controller = new BufferController({
    url: "/conversations/c",
    notify: (message) => notices.push(message),
  });
  controller.registerWindow("main", {
    view: "conversation",
    name: "会話",
    posKey: "c",
    url: "/conversations/c",
    lines: () => [],
    position: () => ({ line: 0, column: 0, topLine: 0 }),
    place: () => {},
    focus: () => {},
    scrollCursor: () => {},
  });
  controller.update({ active: "main" });
  const setStatus = vi.fn(async (_id: string, status: string) => ({ status }));
  registerStatusCommand({
    controller,
    setStatus,
    lookup: { card: () => undefined, treeItem: () => undefined },
  });
  controller.openCommand();
  render(<CommandLine controller={controller} initial="" />);
  const input = screen.getByRole("textbox", { name: "コマンド" });
  return { controller, input, setStatus, notices };
}

const candidates = () => screen.queryByRole("listbox", { name: "補完の候補の一覧" });
const selectedOption = () => screen.getByRole("option", { selected: true });

describe(":status の引数の補完", () => {
  it("`:status ` のあとに文字を打つと、候補のウィンドウに値とカラムの名前が表の順に並ぶ", () => {
    const { input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status " } });
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "reply応答",
      "design設計",
      "design_review設計",
      "implement実装",
      "impl_review実装",
      "pendingペンディング",
      "done完了",
    ]);
    expect(screen.getByText(/Ctrl\+n Ctrl\+p 選ぶ/).textContent).toBe(
      "Ctrl+n Ctrl+p 選ぶ　Tab 入れる　Enter 実行　Esc 閉じる",
    );
    expect(screen.queryByText(/Esc やめる/)).toBeNull();
  });

  it("打つた文字で候補を絞り、当てはまる候補が 0 件ならウィンドウを出さない", () => {
    const { input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status rev" } });
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["design_review設計", "impl_review実装"]);
    fireEvent.change(input, { target: { value: "status zzz" } });
    expect(candidates()).toBeNull();
    expect(screen.getByText(/Esc やめる/).textContent).toBe("Enter 実行　Esc やめる　:h ヘルプ");
  });

  it("Ctrl+n / Ctrl+p で候補を選び、Tab で値を引数に入れてウィンドウを閉じる", () => {
    const { controller, input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status " } });
    expect(selectedOption().textContent).toBe("reply応答");
    fireEvent.keyDown(input, { key: "n", ctrlKey: true });
    expect(selectedOption().textContent).toBe("design設計");
    fireEvent.keyDown(input, { key: "p", ctrlKey: true });
    fireEvent.keyDown(input, { key: "p", ctrlKey: true });
    expect(selectedOption().textContent).toBe("done完了");

    fireEvent.keyDown(input, { key: "n", ctrlKey: true });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("status reply");
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
  });

  it("↑ / ↓ で候補を選び、端では反対の端へ移る", () => {
    const { controller, input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status " } });
    expect(selectedOption().textContent).toBe("reply応答");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedOption().textContent).toBe("design設計");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(selectedOption().textContent).toBe("done完了");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedOption().textContent).toBe("reply応答");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("status design");
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
  });

  it("候補を選んで Enter を押すと、選んだ値を引数に入れてコマンドを実行する", async () => {
    const { controller, input, setStatus, notices } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status " } });
    fireEvent.keyDown(input, { key: "n", ctrlKey: true });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith("c", "design"));
    expect(controller.snapshot().command).toBeNull();
    expect(notices).toEqual(["ステータスを設計にしました"]);
  });

  it("Esc でまずウィンドウを閉じ、もう一度 Esc でコマンド行をやめる", () => {
    const { controller, input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status p" } });
    expect(candidates()).not.toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(controller.snapshot().command).toBeNull();
  });

  it("Ctrl+e で閉じた後は ↑ / ↓ で履歴を呼び戻す", () => {
    const { controller, input } = statusCommandLine();
    controller.positions.addCommand("status done");
    fireEvent.change(input, { target: { value: "status p" } });
    expect(candidates()).not.toBeNull();
    fireEvent.keyDown(input, { key: "e", ctrlKey: true });
    expect(candidates()).toBeNull();
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveValue("status done");
  });

  it("Ctrl+e で値を入れずにウィンドウを閉じ、入力が変わるまで出し直さない", () => {
    const { input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status p" } });
    fireEvent.keyDown(input, { key: "e", ctrlKey: true });
    expect(candidates()).toBeNull();
    expect(input).toHaveValue("status p");
    fireEvent.change(input, { target: { value: "status pe" } });
    expect(candidates()).not.toBeNull();
  });
});

function shellPort(overrides: Partial<ShellCompletionPort> = {}) {
  const commands = vi.fn<ShellCompletionPort["commands"]>(async () => ({
    names: ["Git", "git", "grep", "vp"],
    truncated: false,
  }));
  const directory = vi.fn<ShellCompletionPort["directory"]>(async (_target, path) =>
    path === "docs/"
      ? {
          entries: [{ name: "guide.md", directory: false }],
          truncated: false,
          status: "listed" as const,
        }
      : {
          entries: [
            { name: ".hidden", directory: false },
            { name: "docs", directory: true },
            { name: "my file.txt", directory: false },
          ],
          truncated: false,
          status: "listed" as const,
        },
  );
  const resolveTarget = vi.fn<ShellCompletionPort["resolveTarget"]>(async () => ({
    projectId: "p",
    conversationId: "c",
    worktreeId: null,
  }));
  const complete = vi.fn<ShellCompletionPort["complete"]>(async () => ({
    status: "unavailable",
    reason: "not_zsh",
  }));
  const connect = vi.fn(() => ({ send: vi.fn(), close: vi.fn() }));
  const port = {
    onLeave: () => () => {},
    resolveTarget,
    commands,
    directory,
    complete,
    connect,
    ...overrides,
  };
  return { port, commands, directory, resolveTarget, complete, connect };
}

function shellCommandLine(
  overrides: Partial<ShellCompletionPort> = {},
  shellTimers?: ShellCompletionTimers,
) {
  const notices: string[] = [];
  const fake = shellPort(overrides);
  const controller = new BufferController({
    url: "/conversations/c",
    shell: fake.port,
    shellTimers,
    notify: (message) => notices.push(message),
  });
  controller.registerWindow("main", {
    view: "conversation",
    name: "会話",
    posKey: "c",
    url: "/conversations/c",
    lines: () => [],
    position: () => ({ line: 0, column: 0, topLine: 0 }),
    place: () => {},
    focus: () => {},
    scrollCursor: () => {},
  });
  controller.update({ active: "main" });
  controller.openCommand();
  render(<CommandLine controller={controller} initial="" />);
  const input = screen.getByRole("textbox", { name: "コマンド" });
  return { controller, input, notices, ...fake };
}

function setCursor(input: HTMLElement, at: number) {
  (input as HTMLInputElement).setSelectionRange(at, at);
  fireEvent.select(input);
}

describe("コマンド行の編集キー", () => {
  it("Ctrl+b / Home で行頭、Ctrl+e / End で行末へ移る", () => {
    const { input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "abc def" } });
    setCursor(input, 3);
    fireEvent.keyDown(input, { key: "b", ctrlKey: true });
    expect((input as HTMLInputElement).selectionStart).toBe(0);
    fireEvent.keyDown(input, { key: "e", ctrlKey: true });
    expect((input as HTMLInputElement).selectionStart).toBe(7);
    fireEvent.keyDown(input, { key: "Home" });
    expect((input as HTMLInputElement).selectionStart).toBe(0);
    fireEvent.keyDown(input, { key: "End" });
    expect((input as HTMLInputElement).selectionStart).toBe(7);
  });

  it("Ctrl+h / Backspace で前の文字、Delete でカーソルの文字を消す", () => {
    const { input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "abc" } });
    setCursor(input, 2);
    fireEvent.keyDown(input, { key: "h", ctrlKey: true });
    expect(input).toHaveValue("ac");
    expect((input as HTMLInputElement).selectionStart).toBe(1);
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(input).toHaveValue("c");
    fireEvent.change(input, { target: { value: "abc" } });
    setCursor(input, 1);
    fireEvent.keyDown(input, { key: "Delete" });
    expect(input).toHaveValue("ac");
    expect((input as HTMLInputElement).selectionStart).toBe(1);
  });

  it("Ctrl+w で前の語、Ctrl+u で行頭までを消す", () => {
    const { input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "foo bar" } });
    setCursor(input, 7);
    fireEvent.keyDown(input, { key: "w", ctrlKey: true });
    expect(input).toHaveValue("foo ");
    expect((input as HTMLInputElement).selectionStart).toBe(4);
    fireEvent.change(input, { target: { value: "foo bar" } });
    setCursor(input, 4);
    fireEvent.keyDown(input, { key: "u", ctrlKey: true });
    expect(input).toHaveValue("bar");
    expect((input as HTMLInputElement).selectionStart).toBe(0);
  });

  it("空行で値が変わらない Ctrl+h / Ctrl+w / Delete のあとに入力すると、打った順に並ぶ", async () => {
    const user = userEvent.setup();
    const { input } = shellCommandLine();
    fireEvent.keyDown(input, { key: "h", ctrlKey: true });
    fireEvent.keyDown(input, { key: "w", ctrlKey: true });
    fireEvent.keyDown(input, { key: "Delete" });
    await user.type(input, "ab");
    expect(input).toHaveValue("ab");
  });

  it("値が変わらない Ctrl+h のあとに End やクリックでカーソルが移る", () => {
    const { input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "abc" } });
    setCursor(input, 0);
    fireEvent.keyDown(input, { key: "h", ctrlKey: true });
    fireEvent.keyDown(input, { key: "End" });
    expect((input as HTMLInputElement).selectionStart).toBe(3);

    fireEvent.change(input, { target: { value: "abc" } });
    setCursor(input, 0);
    fireEvent.keyDown(input, { key: "w", ctrlKey: true });
    setCursor(input, 2);
    expect((input as HTMLInputElement).selectionStart).toBe(2);
  });

  it("履歴で同じ入力へ呼び戻したあと Home を押すとカーソルが行頭へ移る", () => {
    const { controller, input } = shellCommandLine();
    controller.positions.addCommand("abc");
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Home" });
    expect((input as HTMLInputElement).selectionStart).toBe(0);
  });

  it("Ctrl+r は次の 1 文字をレジスターの名前として読み、直前に消した文字と直前のコマンドを入れる", () => {
    const { controller, input } = shellCommandLine();
    controller.positions.addCommand("status done");
    fireEvent.change(input, { target: { value: "ab" } });
    setCursor(input, 2);
    fireEvent.keyDown(input, { key: "h", ctrlKey: true });
    expect(input).toHaveValue("a");
    fireEvent.keyDown(input, { key: "r", ctrlKey: true });
    fireEvent.keyDown(input, { key: '"' });
    expect(input).toHaveValue("ab");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "r", ctrlKey: true });
    fireEvent.keyDown(input, { key: ":" });
    expect(input).toHaveValue("status done");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "r", ctrlKey: true });
    fireEvent.keyDown(input, { key: "x" });
    expect(input).toHaveValue("");
  });

  it("Ctrl+r の + と * はクリップボードを読めるときだけ入れ、読めなければ何も入れない", async () => {
    const read = vi.fn<() => Promise<string | null>>(async () => "clipboard text");
    const clipboard = {
      secure: true,
      mac: true,
      read,
      write: vi.fn(async () => {}),
      fallback: () => false,
      notify: vi.fn(),
    };
    const { controller, input } = shellCommandLine();
    controller.options.clipboard = clipboard;
    fireEvent.keyDown(input, { key: "r", ctrlKey: true });
    fireEvent.keyDown(input, { key: "+" });
    await waitFor(() => expect(input).toHaveValue("clipboard text"));
    read.mockResolvedValueOnce(null);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "r", ctrlKey: true });
    fireEvent.keyDown(input, { key: "*" });
    await Promise.resolve();
    expect(input).toHaveValue("");
  });

  it("Ctrl+v は macOS では次のキーをそのままの文字として入れ、ほかの OS ではブラウザの貼り付けに渡す", () => {
    const { controller, input } = shellCommandLine();
    controller.options.clipboard = {
      secure: true,
      mac: true,
      write: vi.fn(async () => {}),
      fallback: () => false,
      notify: vi.fn(),
    };
    expect(fireEvent.keyDown(input, { key: "v", ctrlKey: true })).toBe(false);
    fireEvent.keyDown(input, { key: "z" });
    expect(input).toHaveValue("z");
    controller.options.clipboard = { ...controller.options.clipboard, mac: false };
    fireEvent.change(input, { target: { value: "" } });
    expect(fireEvent.keyDown(input, { key: "v", ctrlKey: true })).toBe(true);
  });
});

describe(":! の補完と実行", () => {
  it("コマンド名の候補を並べ、Ctrl+n / Ctrl+p で選び、Enter は候補を入れるだけで実行しない", async () => {
    const { controller, input, commands, connect } = shellCommandLine();
    fireEvent.change(input, { target: { value: "!gi" } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    expect(commands).toHaveBeenCalledTimes(1);
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Git", "git"]);
    expect(screen.getByText(/Ctrl\+n Ctrl\+p 選ぶ/).textContent).toBe(
      "Ctrl+n Ctrl+p 選ぶ　Tab / Enter 入れる　Esc 閉じる",
    );
    expect(screen.queryByText(/Esc やめる/)).toBeNull();
    fireEvent.keyDown(input, { key: "n", ctrlKey: true });
    expect(selectedOption().textContent).toBe("git");
    fireEvent.keyDown(input, { key: "p", ctrlKey: true });
    expect(selectedOption().textContent).toBe("Git");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("!Git ");
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
    expect(controller.snapshot().commandShell).toBeNull();
    expect(connect).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(controller.snapshot().command).toBeNull();
    expect(controller.snapshot().commandShell).toEqual(
      expect.objectContaining({ phase: "starting", command: "Git " }),
    );
  });

  it("↑ / ↓ で候補を選び、端では反対の端へ移って Tab で入れる", async () => {
    const { input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "!gi" } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    expect(selectedOption().textContent).toBe("Git");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedOption().textContent).toBe("git");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(selectedOption().textContent).toBe("git");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedOption().textContent).toBe("Git");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("!Git ");
    expect(candidates()).toBeNull();
  });

  it("IME の変換中の ↑ / ↓ は候補を選ばず、履歴も呼び戻さず IME に渡す", async () => {
    const { controller, input } = shellCommandLine();
    controller.positions.addCommand("!echo hi");
    fireEvent.change(input, { target: { value: "!gi" } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    expect(fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(input, { key: "ArrowUp", isComposing: true })).toBe(true);
    expect(selectedOption().textContent).toBe("Git");
    expect(input).toHaveValue("!gi");
  });

  it("Tab で候補を入れる", async () => {
    let resolveCommands!: (value: { names: string[]; truncated: boolean }) => void;
    const pending = new Promise<{ names: string[]; truncated: boolean }>((resolve) => {
      resolveCommands = resolve;
    });
    const { controller, input } = shellCommandLine({ commands: vi.fn(() => pending) });
    fireEvent.change(input, { target: { value: "!gi" } });
    expect(await screen.findByText("候補を読み込んでいます…")).toBeTruthy();
    resolveCommands({ names: ["git"], truncated: false });
    await waitFor(() => expect(candidates()).not.toBeNull());
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("!git ");
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
  });

  it("候補が読み込み中のあいだの Enter は、候補が並んでいないのでコマンドを実行する", async () => {
    const pending = new Promise<{ names: string[]; truncated: boolean }>(() => {});
    const { controller, input } = shellCommandLine({ commands: vi.fn(() => pending) });
    fireEvent.change(input, { target: { value: "!gi" } });
    expect(await screen.findByText("候補を読み込んでいます…")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(controller.snapshot().command).toBeNull();
    expect(controller.snapshot().commandShell).toEqual(
      expect.objectContaining({ phase: "starting", command: "gi" }),
    );
  });

  it("引数の候補にディレクトリとファイルを並べ、ディレクトリを入れるとその中を並べ直し、ファイルを入れると閉じる", async () => {
    const { controller, input, directory } = shellCommandLine();
    fireEvent.change(input, { target: { value: "!cat " } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    expect(directory).toHaveBeenCalledWith(
      { projectId: "p", conversationId: "c", worktreeId: null },
      "",
    );
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["docs/", "my\\ file.txt"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("!cat docs/");
    await waitFor(() => expect(directory).toHaveBeenCalledWith(expect.anything(), "docs/"));
    await waitFor(() => expect(selectedOption().textContent).toBe("docs/guide.md"));
    expect(candidates()).not.toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("!cat docs/guide.md ");
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
    expect(controller.snapshot().commandShell).toBeNull();
  });

  it(". で始まる名前は . で始めるときだけ出し、候補の行のクリックで入れる", async () => {
    const { input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "!cat ." } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([".hidden"]);
    fireEvent.mouseDown(screen.getByRole("option", { name: ".hidden" }));
    expect(input).toHaveValue("!cat .hidden ");
  });

  it("候補が 100 件を超えるときは表示中の候補だけを選び、Ctrl+p で先頭から最後の表示行へ移り、Enter で表示中の候補を入れる", async () => {
    const names = Array.from({ length: 101 }, (_, index) => `cmd${String(index).padStart(3, "0")}`);
    const { input } = shellCommandLine({
      commands: vi.fn(async () => ({ names, truncated: false })),
    });
    fireEvent.change(input, { target: { value: "!cmd" } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    fireEvent.keyDown(input, { key: "p", ctrlKey: true });
    expect(selectedOption().textContent).toBe("cmd099");
    fireEvent.keyDown(input, { key: "n", ctrlKey: true });
    expect(selectedOption().textContent).toBe("cmd000");
    fireEvent.keyDown(input, { key: "p", ctrlKey: true });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("!cmd099 ");
    expect(candidates()).toBeNull();
  });

  it("Ctrl+e はカーソルを動かさずにウィンドウを閉じ、Esc でまずウィンドウを閉じ、もう一度 Esc でコマンド行をやめる", async () => {
    const { controller, input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "!cat d" } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    setCursor(input, 3);
    fireEvent.keyDown(input, { key: "e", ctrlKey: true });
    expect(candidates()).toBeNull();
    expect((input as HTMLInputElement).selectionStart).toBe(3);
    expect(controller.snapshot().command).not.toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(controller.snapshot().command).toBeNull();
    controller.openCommand();
    fireEvent.change(input, { target: { value: "!cat do" } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    fireEvent.keyDown(input, { key: "Escape" });
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(controller.snapshot().command).toBeNull();
  });

  it("履歴を呼び戻すと、呼び戻した入力で候補を求め直す", async () => {
    const { controller, input, directory } = shellCommandLine();
    controller.positions.addCommand("!cat ");
    fireEvent.change(input, { target: { value: "!gi" } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    fireEvent.keyDown(input, { key: "e", ctrlKey: true });
    expect(candidates()).toBeNull();
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveValue("!cat ");
    await waitFor(() => expect(directory).toHaveBeenCalledWith(expect.anything(), ""));
    await waitFor(() =>
      expect(
        within(candidates()!)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["docs/", "my\\ file.txt"]),
    );
  });

  it("コマンド名の取得に失敗したあとは Backspace で編集すると候補を読み直す", async () => {
    const commands = vi
      .fn<ShellCompletionPort["commands"]>()
      .mockRejectedValueOnce(new Error("サーバーにつながりません"))
      .mockResolvedValue({ names: ["git"], truncated: false });
    const { input } = shellCommandLine({ commands });
    fireEvent.change(input, { target: { value: "!gi" } });
    expect(
      await screen.findByText("候補を読み込めませんでした: サーバーにつながりません"),
    ).toBeTruthy();
    setCursor(input, 3);
    fireEvent.keyDown(input, { key: "Backspace" });
    await waitFor(() => expect(candidates()).not.toBeNull());
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["git"]);
    expect(commands).toHaveBeenCalledTimes(2);
  });

  it("コマンド名の取得に失敗したあとは履歴で呼び戻すと候補を読み直す", async () => {
    const commands = vi
      .fn<ShellCompletionPort["commands"]>()
      .mockRejectedValueOnce(new Error("サーバーにつながりません"))
      .mockResolvedValue({ names: ["git"], truncated: false });
    const { controller, input } = shellCommandLine({ commands });
    controller.positions.addCommand("!g");
    fireEvent.change(input, { target: { value: "!gi" } });
    expect(
      await screen.findByText("候補を読み込めませんでした: サーバーにつながりません"),
    ).toBeTruthy();
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveValue("!g");
    await waitFor(() => expect(candidates()).not.toBeNull());
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["git"]);
    expect(commands).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "読み込み中",
      overrides: {
        commands: vi.fn(() => new Promise<{ names: string[]; truncated: boolean }>(() => {})),
      },
      shown: "候補を読み込んでいます…",
    },
    {
      name: "失敗の案内だけ",
      overrides: {
        commands: vi.fn(async () => {
          throw new Error("サーバーにつながりません");
        }),
      },
      shown: "候補を読み込めませんでした: サーバーにつながりません",
    },
  ])("候補が並んでいないとき ($name) は ↑ / ↓ で履歴を呼び戻す", async ({ overrides, shown }) => {
    const { controller, input } = shellCommandLine(overrides);
    controller.positions.addCommand("!echo hi");
    fireEvent.change(input, { target: { value: "!gi" } });
    expect(await screen.findByText(shown)).toBeTruthy();
    expect(candidates()).toBeNull();
    fireEvent.keyDown(input, { key: "ArrowUp" });
    await flush();
    expect(input).toHaveValue("!echo hi");
  });

  it(":! の後ろが空か空白だけなら実行せずメッセージを出し、64 KiB を超えると断る", async () => {
    const { controller, input, notices } = shellCommandLine();
    fireEvent.change(input, { target: { value: "!" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(notices).toEqual(["実行するコマンドを入れてください"]));
    expect(controller.snapshot().commandShell).toBeNull();
    controller.openCommand();
    fireEvent.change(input, { target: { value: "!   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(notices).toEqual([
        "実行するコマンドを入れてください",
        "実行するコマンドを入れてください",
      ]),
    );
    controller.openCommand();
    fireEvent.change(input, { target: { value: `!${"a".repeat(64 * 1024 + 1)}` } });
    await waitFor(() => expect(screen.queryByText("候補を読み込んでいます…")).toBeNull());
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(notices.at(-1)).toBe("コマンドが長すぎます。64 KiB までです"));
    expect(controller.snapshot().commandShell).toBeNull();
  });

  it(":! で実行した入力はコマンド行の履歴に残る", async () => {
    const { controller, input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "!echo hi" } });
    await waitFor(() => expect(screen.queryByText("候補を読み込んでいます…")).toBeNull());
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(controller.positions.commands()).toEqual(["!echo hi"]));
    expect(controller.snapshot().commandShell?.command).toBe("echo hi");
  });

  it.each(["!cat -x", "!cat a=b", '!cat "a', "!cat $HOME", "!-v", "r!-v"])(
    "語が候補の対象にならないときはウィンドウを出さない %s",
    async (value) => {
      const { input } = shellCommandLine();
      fireEvent.change(input, { target: { value } });
      await flush();
      expect(candidates()).toBeNull();
    },
  );

  it("補完のウィンドウが出ているあいだも Ctrl+w などの編集キーは働く", async () => {
    const { input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "!cat d" } });
    await waitFor(() => expect(candidates()).not.toBeNull());
    setCursor(input, 7);
    fireEvent.keyDown(input, { key: "w", ctrlKey: true });
    expect(input).toHaveValue("!cat ");
  });

  it("2 つ目以降の語は zsh の補完の候補を zsh が返した順に並べ、Tab で入れる", async () => {
    const timers = manualTimers();
    const complete = vi.fn<ShellCompletionPort["complete"]>(async () => ({
      status: "listed",
      candidates: [
        { text: "pull", directory: false },
        { text: "push", directory: false },
      ],
      truncated: false,
    }));
    const { input } = shellCommandLine({ complete }, timers.timers);
    fireEvent.change(input, { target: { value: "!git p" } });
    await flush();
    await act(async () => {
      timers.fire();
      await settle();
    });
    expect(complete).toHaveBeenCalledWith(
      { projectId: "p", conversationId: "c", worktreeId: null },
      "git p",
      expect.anything(),
    );
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["pull", "push"]);
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("!git pull ");
  });

  it("候補が 1 件だけで打った語と完全に一致しディレクトリでないときはウィンドウを出さず、Tab は末尾に空白を置き Enter 1 回で実行する", async () => {
    const timers = manualTimers();
    const complete = vi.fn<ShellCompletionPort["complete"]>(async () => ({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
      truncated: false,
    }));
    const { controller, input } = shellCommandLine({ complete }, timers.timers);
    fireEvent.change(input, { target: { value: "!git push" } });
    await flush();
    await act(async () => {
      timers.fire();
      await settle();
    });
    expect(candidates()).toBeNull();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("!git push ");
    expect(controller.snapshot().command).not.toBeNull();
    expect(controller.snapshot().commandShell).toBeNull();

    fireEvent.change(input, { target: { value: "!git push" } });
    await flush();
    await act(async () => {
      timers.fire();
      await settle();
    });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(controller.snapshot().command).toBeNull();
    expect(controller.snapshot().commandShell).toEqual(
      expect.objectContaining({ phase: "starting", command: "git push" }),
    );
  });

  it(":r! の 2 つ目以降の語も zsh の補完の候補を並べ、Enter は候補を入れるだけで実行しない", async () => {
    const timers = manualTimers();
    const complete = vi.fn<ShellCompletionPort["complete"]>(async () => ({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
      truncated: false,
    }));
    const { controller, input } = shellCommandLine({ complete }, timers.timers);
    fireEvent.change(input, { target: { value: "r!git p" } });
    await flush();
    await act(async () => {
      timers.fire();
      await settle();
    });
    expect(complete).toHaveBeenCalledWith(expect.anything(), "git p", expect.anything());
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["push"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("r!git push ");
    expect(controller.snapshot().command).not.toBeNull();
    expect(controller.snapshot().commandShell).toBeNull();
  });

  it("zsh の補完の候補が 0 件のときはウィンドウを出さない", async () => {
    const timers = manualTimers();
    const complete = vi.fn<ShellCompletionPort["complete"]>(async () => ({
      status: "listed",
      candidates: [],
      truncated: false,
    }));
    const { input } = shellCommandLine({ complete }, timers.timers);
    fireEvent.change(input, { target: { value: "!git zzz" } });
    await flush();
    await act(async () => {
      timers.fire();
      await settle();
    });
    expect(complete).toHaveBeenCalled();
    expect(candidates()).toBeNull();
  });

  it(":r! を入力欄のない画面で実行するとコマンドを実行せず追記できる入力欄ではないと知らせる", async () => {
    const { controller, input, notices, connect } = shellCommandLine();
    fireEvent.change(input, { target: { value: "r!echo hi" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(notices).toEqual(["追記できる入力欄ではありません"]));
    expect(controller.snapshot().commandShell).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });

  it(":r! で実行した入力もコマンド行の履歴に残る", async () => {
    const { controller, input } = shellCommandLine();
    fireEvent.change(input, { target: { value: "r!echo hi" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(controller.positions.commands()).toEqual(["r!echo hi"]));
  });
});

function manualTimers() {
  const queue: { run: () => void; cancelled: boolean }[] = [];
  return {
    timers: {
      after(_ms: number, run: () => void) {
        const entry = { run, cancelled: false };
        queue.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    },
    fire() {
      for (const entry of queue.splice(0)) if (!entry.cancelled) entry.run();
    },
  };
}

async function settle() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

async function flush() {
  await act(async () => {
    await settle();
  });
}
