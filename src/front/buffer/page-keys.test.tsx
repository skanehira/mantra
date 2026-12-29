import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { press } from "../items/item-window.test-support";
import { BufferController } from "./controller";
import { Layout } from "./Layout";
import { usePageKeys } from "./page-keys";
import type { KeymapConfig, KeymapEntry } from "./keymap/registry";

afterEach(cleanup);

function TestPage({
  controller,
  onButton,
  onConfirmYes,
  onConfirmNo,
  local,
  view = "test-page",
}: {
  controller: BufferController;
  onButton: () => void;
  onConfirmYes: () => void;
  onConfirmNo: () => void;
  local?: (event: ReactKeyboardEvent<HTMLElement>, key: string) => boolean;
  view?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState("");
  const confirmBoxRef = useRef<HTMLDivElement | null>(null);
  const page = usePageKeys({
    controller,
    view,
    title: "テスト",
    url: "/test",
    confirmation: {
      active: confirming,
      escape: true,
      container: () => confirmBoxRef.current,
      answer: (key) => {
        if (key === "y") onConfirmYes();
        else onConfirmNo();
        setConfirming(false);
      },
    },
    local,
  });
  return (
    <div {...page.rootProps} data-test-page="">
      <button type="button" onClick={onButton}>
        押す
      </button>
      <button type="button" onClick={() => setConfirming(true)}>
        確認を出す
      </button>
      <input aria-label="入力" value={text} onChange={(event) => setText(event.target.value)} />
      <select aria-label="選択" defaultValue="a">
        <option value="a">A</option>
        <option value="b">B</option>
      </select>
      {confirming ? (
        <div ref={confirmBoxRef}>
          <span>本当にしますか?</span>
          <button
            type="button"
            onClick={() => {
              onConfirmYes();
              setConfirming(false);
            }}
          >
            はい (y)
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirmNo();
              setConfirming(false);
            }}
          >
            いいえ (n)
          </button>
        </div>
      ) : null}
    </div>
  );
}

function registerHome(controller: BufferController, run = vi.fn()) {
  controller.actions.register({
    name: "home",
    label: "一覧",
    group: "開く・戻る",
    where: "どこでも",
    run,
  });
  return run;
}

function registerMarked(controller: BufferController) {
  const runs = {
    "stock.list": vi.fn(),
    "thread.list": vi.fn(),
    "stock.send.all": vi.fn(),
    "stock.send.questions": vi.fn(),
    "stock.send.instructions": vi.fn(),
    "subagent.list": vi.fn(),
    "command.list": vi.fn(),
    "files.tree": vi.fn(),
    "files.grep": vi.fn(),
  };
  const labels: Record<keyof typeof runs, string> = {
    "stock.list": "ストックの一覧",
    "thread.list": "スレッドの一覧",
    "stock.send.all": "全部送る",
    "stock.send.questions": "質問だけ送る",
    "stock.send.instructions": "指示だけ送る",
    "subagent.list": "サブエージェントの一覧",
    "command.list": "実行中のコマンドの一覧",
    "files.tree": "ファイルツリー",
    "files.grep": "ファイルの中身を検索する",
  };
  for (const [name, run] of Object.entries(runs)) {
    const conversationOnly =
      name.startsWith("stock.") ||
      name === "thread.list" ||
      name === "subagent.list" ||
      name === "command.list";
    controller.actions.register({
      name,
      label: labels[name as keyof typeof runs],
      group: "そのほか",
      where: "テスト",
      ...(conversationOnly
        ? { requiresConversation: true }
        : { requiresConversationOrProject: true }),
      run,
    });
  }
  return runs;
}

async function mount(
  options: {
    url?: string;
    keymap?: KeymapConfig;
    local?: (event: ReactKeyboardEvent<HTMLElement>, key: string) => boolean;
    view?: string;
  } = {},
) {
  const onButton = vi.fn();
  const onConfirmYes = vi.fn();
  const onConfirmNo = vi.fn();
  const controller = new BufferController({
    url: options.url ?? "/test",
    navigate: vi.fn(),
    ...(options.keymap
      ? {
          keymap: {
            load: async () => options.keymap!,
            subscribe: () => () => {},
            save: vi.fn(),
          },
        }
      : {}),
  });
  const home = registerHome(controller);
  const rendered = render(
    <Layout
      controller={controller}
      main={
        <TestPage
          controller={controller}
          onButton={onButton}
          onConfirmYes={onConfirmYes}
          onConfirmNo={onConfirmNo}
          local={options.local}
          view={options.view}
        />
      }
    />,
  );
  await act(async () => {});
  const root = () => document.querySelector<HTMLElement>("[data-test-page]")!;
  return { controller, home, onButton, onConfirmYes, onConfirmNo, root, rendered };
}

const candidates = () => screen.queryByLabelText("続けて押せるキー");

describe("通常の部品のページのキー", () => {
  it("Space を押すと候補が出て、Space のあとに続けて押したキーがキーの割り当てとして働き、候補に無いキーか Esc を押すと何もせずに待つのをやめる", async () => {
    const { controller, home, root } = await mount();
    press(root(), "<Space>");
    expect(controller.snapshot().prefix).toBe("<Space>");
    expect(candidates()?.textContent).toContain("m ツリーを開く・閉じる");
    expect(candidates()?.textContent).toContain("h 一覧");
    press(root(), "h");
    expect(home).toHaveBeenCalledTimes(1);
    expect(controller.snapshot().prefix).toBe("");
    expect(candidates()).toBeNull();

    press(root(), "<Space>");
    press(root(), "m");
    expect(controller.snapshot().treeOpen).toBe(false);
    expect(controller.snapshot().prefix).toBe("");

    press(root(), "<Space>");
    press(root(), "q");
    expect(controller.snapshot().prefix).toBe("");
    expect(candidates()).toBeNull();
    expect(controller.rightClosed).toBe(false);

    press(root(), "<Space>");
    press(root(), "<Esc>");
    expect(controller.snapshot().prefix).toBe("");
    expect(candidates()).toBeNull();
  });

  it("Ctrl+w のあとに続けて押したキーがキーの割り当てとして働き、割り当ての無いキーか Esc を押すと何もせずに続きを待つのをやめる", async () => {
    const { controller, root } = await mount();
    const move = vi.spyOn(controller, "move");
    press(root(), "<C-w>");
    expect(controller.snapshot().prefix).toBe("<C-w>");
    press(root(), "h");
    expect(move.mock.calls).toEqual([[-1]]);
    expect(controller.snapshot().prefix).toBe("");

    press(root(), "<C-w>");
    press(root(), "G");
    expect(move.mock.calls).toEqual([[-1]]);
    expect(controller.snapshot().prefix).toBe("");

    press(root(), "<C-w>");
    press(root(), "<Esc>");
    expect(move.mock.calls).toEqual([[-1]]);
    expect(controller.snapshot().prefix).toBe("");
  });

  it("キー列を待っているあいだにマウスでページの要素を押すと、待っているキー列と候補を捨てる", async () => {
    const { controller, root } = await mount();
    press(root(), "<Space>");
    expect(candidates()).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: "押す" }));
    expect(controller.snapshot().prefix).toBe("");
    expect(controller.snapshot().prefixChoices).toEqual([]);
    expect(candidates()).toBeNull();
  });

  it("フォーカスのあるボタンは Enter で押せ、Space はプレフィックスとして候補を開く", async () => {
    const user = userEvent.setup();
    const { onButton, root } = await mount();
    const button = screen.getByRole("button", { name: "押す" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(onButton).toHaveBeenCalledTimes(1);
    button.focus();
    await user.keyboard(" ");
    expect(onButton).toHaveBeenCalledTimes(1);
    expect(candidates()).toBeTruthy();
    expect(root().contains(document.activeElement)).toBe(true);
  });

  it("プレフィックスを Space 以外にして Space で始まる固定の割り当ても無ければ Space でボタンを押せる", async () => {
    const user = userEvent.setup();
    const { onButton, controller } = await mount({
      keymap: { version: 1, leader: ",", entries: [] },
    });
    const button = screen.getByRole("button", { name: "押す" });
    button.focus();
    await user.keyboard(" ");
    expect(onButton).toHaveBeenCalledTimes(1);
    expect(controller.snapshot().prefix).toBe("");
    expect(candidates()).toBeNull();
  });

  it("プレフィックスを Space 以外にしても Space で始まる固定の割り当てがあれば Space は続きを待つ", async () => {
    const user = userEvent.setup();
    const entries: KeymapEntry[] = [
      { keys: "<Space>T", context: "normal", to: { action: "home" } },
    ];
    const { onButton, home, controller } = await mount({
      keymap: { version: 1, leader: ",", entries },
    });
    const button = screen.getByRole("button", { name: "押す" });
    button.focus();
    await user.keyboard(" ");
    expect(onButton).not.toHaveBeenCalled();
    expect(controller.snapshot().prefix).toBe("<Space>");
    await user.keyboard("T");
    expect(home).toHaveBeenCalledTimes(1);
    expect(controller.snapshot().prefix).toBe("");
  });

  it("入力欄にフォーカスがあるあいだは Space・:・j を打つと欄に文字が入り、候補を開かない", async () => {
    const user = userEvent.setup();
    const { controller } = await mount();
    const input = screen.getByRole("textbox", { name: "入力" });
    input.focus();
    await user.type(input, " :j");
    expect(input).toHaveValue(" :j");
    expect(controller.snapshot().prefix).toBe("");
    expect(candidates()).toBeNull();
  });

  it("選択欄にフォーカスがあるあいだは Space で候補を開かず、確認のキーも受け取らない", async () => {
    const { controller, onConfirmYes, onConfirmNo, root } = await mount();
    const select = screen.getByRole("combobox", { name: "選択" });
    select.focus();
    expect(fireEvent.keyDown(select, { key: " " })).toBe(true);
    expect(controller.snapshot().prefix).toBe("");
    expect(candidates()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "確認を出す" }));
    select.focus();
    press(select, "y");
    press(select, "n");
    press(select, "<Esc>");
    expect(onConfirmYes).not.toHaveBeenCalled();
    expect(onConfirmNo).not.toHaveBeenCalled();
    expect(screen.getByText("本当にしますか?")).toBeTruthy();
    press(screen.getByRole("button", { name: "いいえ (n)" }), "n");
    expect(onConfirmNo).toHaveBeenCalledTimes(1);
    expect(root().contains(document.activeElement)).toBe(true);
  });

  it("確認を出しているあいだは確認のキーと確認のボタンの操作だけを使い、Space を押しても候補を開かず、キーの割り当ての動作を呼ばない", async () => {
    const user = userEvent.setup();
    const local = vi.fn(() => true);
    const { controller, home, onConfirmYes, onConfirmNo, root } = await mount({ local });
    fireEvent.click(screen.getByRole("button", { name: "確認を出す" }));
    expect(screen.getByText("本当にしますか?")).toBeTruthy();
    const no = screen.getByRole("button", { name: "いいえ (n)" });
    no.focus();
    press(root(), "<Space>");
    expect(candidates()).toBeNull();
    expect(controller.snapshot().prefix).toBe("");
    press(root(), "m");
    expect(controller.snapshot().treeOpen).toBe(true);
    expect(home).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
    press(no, "y");
    expect(onConfirmYes).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("本当にしますか?")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "確認を出す" }));
    press(screen.getByRole("button", { name: "いいえ (n)" }), "n");
    expect(onConfirmNo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("本当にしますか?")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "確認を出す" }));
    press(screen.getByRole("button", { name: "いいえ (n)" }), "<Esc>");
    expect(onConfirmNo).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("本当にしますか?")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "確認を出す" }));
    const yes = screen.getByRole("button", { name: "はい (y)" });
    yes.focus();
    await user.keyboard("{Enter}");
    expect(onConfirmYes).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("本当にしますか?")).toBeNull();
  });

  it("確認を出しているあいだは Tab と Shift+Tab が確認のボタンの間だけを移る", async () => {
    const { root } = await mount();
    const outside = screen.getByRole("button", { name: "押す" });
    fireEvent.click(screen.getByRole("button", { name: "確認を出す" }));
    const yes = screen.getByRole("button", { name: "はい (y)" });
    const no = screen.getByRole("button", { name: "いいえ (n)" });
    no.focus();
    press(no, "<Tab>");
    expect(yes).toHaveFocus();
    press(yes, "<Tab>");
    expect(no).toHaveFocus();
    press(no, "<S-Tab>");
    expect(yes).toHaveFocus();
    outside.focus();
    press(outside, "<Tab>");
    expect(yes).toHaveFocus();
    press(root(), "<S-Tab>");
    expect(no).toHaveFocus();
  });

  it("確認を出したら待っているキー列と候補を捨てる", async () => {
    const { controller, root } = await mount();
    press(root(), "<Space>");
    expect(candidates()).toBeTruthy();
    act(() => {
      screen.getByRole("button", { name: "確認を出す" }).click();
    });
    expect(controller.snapshot().prefix).toBe("");
    expect(candidates()).toBeNull();
  });

  it("ページを開くとページの枠にフォーカスが置かれ、フォーカスがページの外から戻ったときも枠に戻る", async () => {
    const { controller, root, rendered } = await mount();
    expect(document.activeElement).toBe(root());
    const button = screen.getByRole("button", { name: "押す" });
    button.focus();
    rendered.unmount();
    const again = render(
      <Layout
        controller={controller}
        main={
          <TestPage
            controller={controller}
            onButton={() => {}}
            onConfirmYes={() => {}}
            onConfirmNo={() => {}}
          />
        }
      />,
    );
    await act(async () => {});
    expect(document.activeElement).toBe(root());
    press(root(), ":");
    const command = screen.getByRole("textbox", { name: "コマンド" });
    expect(command).toHaveFocus();
    fireEvent.keyDown(command, { key: "Escape" });
    expect(document.activeElement).toBe(root());
    again.unmount();
  });

  it("ページ独自のキーと重なるキーは、キー列を待っていないときはページのキーとして働き、Space や Ctrl+w のあとはキーの割り当ての続きとして働く", async () => {
    const local = vi.fn((_event: ReactKeyboardEvent<HTMLElement>, key: string) => key === "h");
    const { controller, home, root } = await mount({ local });
    const move = vi.spyOn(controller, "move");
    press(root(), "h");
    expect(local).toHaveBeenCalledTimes(1);
    expect(home).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    press(root(), "<Space>");
    press(root(), "h");
    expect(home).toHaveBeenCalledTimes(1);
    const hCalls = () => local.mock.calls.filter(([, key]) => key === "h").length;
    expect(hCalls()).toBe(1);
    press(root(), "<C-w>");
    press(root(), "h");
    expect(move.mock.calls).toEqual([[-1]]);
    expect(hCalls()).toBe(1);
  });

  it("Ctrl+a と i と数字と Vim のキー列への割り当ては使わず、ブラウザに渡す", async () => {
    const entries: KeymapEntry[] = [{ keys: "x", context: "normal", to: { keys: "dd" } }];
    const { controller, root } = await mount({
      keymap: { version: 1, entries },
    });
    const run = vi.spyOn(controller, "run");
    expect(fireEvent.keyDown(root(), { key: "a", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(root(), { key: "x" })).toBe(true);
    expect(fireEvent.keyDown(root(), { key: "i" })).toBe(true);
    expect(fireEvent.keyDown(root(), { key: "3" })).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(controller.snapshot().number).toBe("");
    expect(controller.snapshot().prefix).toBe("");
  });

  it("リサイズ中はすべてのキーをキーの割り当てのリサイズ操作として扱う", async () => {
    const local = vi.fn(() => true);
    const { controller, root } = await mount({ local });
    const run = vi.spyOn(controller, "run");
    act(() => {
      controller.update({ resize: "split" });
    });
    press(root(), "h");
    expect(run.mock.calls.map(([name]) => name)).toEqual(["win.resize.narrow"]);
    expect(local).not.toHaveBeenCalled();
    press(root(), "<Space>");
    expect(controller.snapshot().prefix).toBe("");
    expect(run.mock.calls.map(([name]) => name)).toEqual(["win.resize.narrow"]);
    press(root(), "<Esc>");
    expect(controller.snapshot().resize).toBeNull();
  });

  it("会話もプロジェクトも開いていない画面では会話やプロジェクトが要る動作は候補に出ず、キーを押しても呼ばれない。会話かプロジェクトを開いた画面では候補に出て呼ばれる", async () => {
    const { controller, root } = await mount({ url: "/improvements", view: "improvements" });
    let runs!: ReturnType<typeof registerMarked>;
    await act(async () => {
      runs = registerMarked(controller);
    });
    press(root(), "<Space>");
    const list = candidates()?.textContent ?? "";
    expect(list).not.toContain("ストックの一覧");
    expect(list).not.toContain("スレッドの一覧");
    expect(list).not.toContain("+送る");
    expect(list).not.toContain("サブエージェントの一覧");
    expect(list).not.toContain("実行中のコマンドの一覧");
    expect(list).not.toContain("ファイルツリー");
    expect(list).not.toContain("ファイルの中身を検索する");
    for (const key of ["l", "r", "s", "a", "j", "e", "/"]) {
      press(root(), "<Space>");
      press(root(), key);
    }
    expect(Object.values(runs).every((run) => run.mock.calls.length === 0)).toBe(true);
    expect(controller.canRun("stock.list", "settings")).toBe(false);
    expect(controller.canRun("files.tree", "tree")).toBe(false);
  });

  it("会話を開いた画面では会話が要る動作と会話かプロジェクトが要る動作が候補に出て呼ばれる", async () => {
    const { controller, root } = await mount({ url: "/conversations/c1", view: "conversation" });
    let runs!: ReturnType<typeof registerMarked>;
    await act(async () => {
      runs = registerMarked(controller);
    });
    press(root(), "<Space>");
    const list = candidates()?.textContent ?? "";
    expect(list).toContain("l ストックの一覧");
    expect(list).toContain("r スレッドの一覧");
    expect(list).toContain("a サブエージェントの一覧");
    expect(list).toContain("j 実行中のコマンドの一覧");
    expect(list).toContain("e ファイルツリー");
    expect(list).toContain("/ ファイルの中身を検索する");
    press(root(), "l");
    expect(runs["stock.list"]).toHaveBeenCalledTimes(1);
    press(root(), "<Space>");
    press(root(), "e");
    expect(runs["files.tree"]).toHaveBeenCalledTimes(1);
    expect(controller.canRun("stock.list", "settings")).toBe(true);
  });

  it("プロジェクトを開いた画面では会話かプロジェクトが要る動作が候補に出て呼ばれる", async () => {
    const { controller, root } = await mount({ url: "/projects/p1", view: "project" });
    let runs!: ReturnType<typeof registerMarked>;
    await act(async () => {
      runs = registerMarked(controller);
    });
    press(root(), "<Space>");
    const list = candidates()?.textContent ?? "";
    expect(list).not.toContain("ストックの一覧");
    expect(list).toContain("e ファイルツリー");
    expect(list).toContain("/ ファイルの中身を検索する");
    press(root(), "e");
    expect(runs["files.tree"]).toHaveBeenCalledTimes(1);
    expect(controller.canRun("files.grep", "tree")).toBe(true);
  });
});
