import { helpLines } from "./help-lines";
import { fakePromptShell } from "./prompt-shell.test-support";
import { StrictMode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { EditorView } from "@codemirror/view";
import { getCM, Vim } from "@replit/codemirror-vim";
import { Layout } from "./Layout";
import { Frame } from "./Frame";
import { Buffer } from "./Buffer";
import { BufferController, type PromptSpec } from "./controller";
import type { ClipboardPort } from "./clipboard";
import { createBrowserController } from "../lib/browser";
import type { KeymapEntry } from "./keymap/registry";
import type { CompletionAnswer, CompletionItem } from "./completion-window";
function mount(text: string, extra: Partial<PromptSpec> = {}, clipboard?: ClipboardPort) {
  const controller = new BufferController({ clipboard });
  const submit = vi.fn();
  const close = vi.fn();
  controller.openPrompt({
    label: "指示",
    target: "会話",
    verb: "送る",
    initialText: text,
    submit,
    close,
    ...extra,
  });
  const result = render(
    <StrictMode>
      <Layout controller={controller} main={<div>会話</div>} />
    </StrictMode>,
  );
  const editor = result.container.querySelector<HTMLElement>(".cm-editor")!;
  const view = EditorView.findFromDOM(editor)!;
  return { controller, submit, close, view };
}
function type(view: EditorView, text: string) {
  act(() => {
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
  });
}
async function loadKeys(controller: BufferController, entries: KeymapEntry[]) {
  controller.options.keymap = {
    load: async () => ({ version: 1, entries }),
    save: vi.fn(),
    subscribe: () => () => {},
  };
  await act(async () => {
    onTestFinished(controller.start());
  });
}
function commandCompletion(label: string): NonNullable<PromptSpec["completion"]> {
  return {
    sources: [
      {
        char: "/",
        anywhere: false,
        name: "スキル",
        query: () => ({ kind: "items", items: [{ insert: label, label, description: "" }] }),
      },
    ],
    subscribe: () => () => {},
  };
}
function key(view: EditorView, key: string, ctrlKey = false, extra = {}) {
  act(() => {
    fireEvent.keyDown(view.contentDOM, { key, ctrlKey, ...extra });
  });
}

function clipboard(platform: Pick<ClipboardPort, "mac" | "secure">): ClipboardPort {
  return { ...platform, write: vi.fn(), fallback: vi.fn(() => true), notify: vi.fn() };
}
function pasteEvent(view: EditorView, text: string, files: File[] = []) {
  fireEvent.paste(view.contentDOM, {
    clipboardData: { files, getData: (format: string) => (format === "text/plain" ? text : "") },
  });
}

describe("入力欄", () => {
  it.each([
    ["Escape", false],
    ["[", true],
  ])("Insert から %s で Normal、Normal の Esc で閉じて書きかけを渡す", (escape, ctrl) => {
    const { view, controller, close } = mount("書きかけ");
    expect(getCM(view)?.state.vim?.insertMode).toBe(true);
    expect(view.state.selection.main.head).toBe(4);
    key(view, escape, ctrl);
    expect(getCM(view)?.state.vim?.insertMode).toBe(false);
    key(view, escape, ctrl);
    expect(controller.snapshot().prompt).toBeNull();
    expect(close.mock.calls).toEqual([["書きかけ"]]);
  });
  it("Normal の Enter で送る処理を呼び、Insert の Enter では改行する", async () => {
    const { view, submit, controller } = mount("本文");
    key(view, "Enter");
    expect(view.state.doc.toString()).toBe("本文\n");
    expect(submit.mock.calls).toEqual([]);
    key(view, "Escape");
    key(view, "Enter");
    await act(async () => {});
    expect(submit.mock.calls).toEqual([["本文\n"]]);
    expect(controller.snapshot().prompt).toBeNull();
  });
  it("空白だけなら欄を保ち、エラーを知らせる", async () => {
    const { view, submit, controller } = mount("  ");
    key(view, "Escape");
    key(view, "Enter");
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toBe("! 内容が空です。書いてから送ってください");
    expect(controller.snapshot().prompt?.label).toBe("指示");
    expect(submit.mock.calls).toEqual([]);
  });
  it("送信に失敗しても本文を残し、IME の Enter では送らない", async () => {
    const submit = vi.fn(async () => {
      throw new Error("送信できません");
    });
    const { view, controller } = mount("残す本文", { submit });
    key(view, "Escape");
    key(view, "Enter", false, { isComposing: true });
    expect(submit.mock.calls).toEqual([]);
    key(view, "Enter");
    await act(async () => {});
    expect(view.state.doc.toString()).toBe("残す本文");
    expect(controller.snapshot().prompt?.label).toBe("指示");
    expect(screen.getByRole("alert").textContent).toBe("! 送信できません");
  });
});

describe("すぐ送るキー", () => {
  it.each([
    { name: "Insert の Ctrl+Enter", normal: false, alt: false, interrupt: true },
    { name: "Normal の Ctrl+Enter", normal: true, alt: false, interrupt: true },
    { name: "Insert の Alt+Enter", normal: false, alt: true, interrupt: true },
    { name: "すぐ送る処理が無い欄の Ctrl+Enter", normal: false, alt: false, interrupt: false },
  ])("$name で、すぐ送る処理か送る処理を呼び、欄を閉じる", async ({ normal, alt, interrupt }) => {
    const quick = vi.fn();
    const { view, submit, controller } = mount("本文", interrupt ? { interrupt: quick } : {});
    if (normal) key(view, "Escape");
    key(view, "Enter", !alt, { altKey: alt });
    await act(async () => {});
    expect({
      quick: quick.mock.calls,
      submit: submit.mock.calls,
      prompt: controller.snapshot().prompt,
      mode: controller.snapshot().mode,
    }).toEqual({
      quick: interrupt ? [["本文"]] : [],
      submit: interrupt ? [] : [["本文"]],
      prompt: null,
      mode: "NORMAL",
    });
  });
});

describe("前と次の項目", () => {
  // cross-product: src/front/buffer/PromptEditor.tsx:372 が矢印と行の位置を同じ条件で読む
  it.each([
    { name: "先頭の行の ↑", text: "一行目\n二行目", line: 1, arrow: "ArrowUp", called: "prev" },
    { name: "末尾の行の ↓", text: "一行目\n二行目", line: 2, arrow: "ArrowDown", called: "next" },
    { name: "2 行目の ↑", text: "一行目\n二行目", line: 2, arrow: "ArrowUp", called: null },
    { name: "1 行目の ↓", text: "一行目\n二行目", line: 1, arrow: "ArrowDown", called: null },
  ])("$name は、開いた機能の処理を呼ぶか、カーソルを動かす", ({ text, line, arrow, called }) => {
    const prev = vi.fn();
    const next = vi.fn();
    const { view } = mount(text, { prev, next });
    act(() => view.dispatch({ selection: { anchor: view.state.doc.line(line).from + 1 } }));
    key(view, arrow);
    expect({
      prev: prev.mock.calls.length,
      next: next.mock.calls.length,
      line: view.state.doc.lineAt(view.state.selection.main.head).number,
    }).toEqual({
      prev: called === "prev" ? 1 : 0,
      next: called === "next" ? 1 : 0,
      line: called ? line : line === 1 ? 2 : 1,
    });
  });
  it("ビジュアルモードの先頭の行の ↑ は、前の項目の処理を呼ばずに選択を保つ", () => {
    const prev = vi.fn();
    const { view } = mount("一行目", { prev });
    key(view, "Escape");
    key(view, "v");
    key(view, "ArrowUp");
    expect({
      prev: prev.mock.calls.length,
      visual: getCM(view)?.state.vim?.visualMode,
      text: view.state.doc.toString(),
    }).toEqual({ prev: 0, visual: true, text: "一行目" });
  });
  it("前の項目へ移れなかったときは、理由をエラーのお知らせに出す", async () => {
    const { view } = mount("本文", {
      prev: async () => {
        throw new Error("書きかけを保存できませんでした");
      },
    });
    key(view, "ArrowUp");
    expect((await screen.findByRole("alert")).textContent).toBe("! 書きかけを保存できませんでした");
  });
  it("項目を移ると、モードを変えずに本文と欄の名前を差し替え、カーソルを末尾に置く", () => {
    const controller = new BufferController();
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      initialText: "書きかけ",
      submit: vi.fn(),
      close: vi.fn(),
      prev: () => controller.showPromptItem({ label: "前の項目", prev: undefined }, "前の本文"),
    });
    render(<Layout controller={controller} main={<div>会話</div>} />);
    const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
    key(view, "Escape");
    key(view, "ArrowUp");
    expect({
      text: view.state.doc.toString(),
      head: view.state.selection.main.head,
      mode: controller.snapshot().mode,
      label: screen.getByRole("textbox", { name: "前の項目" }) === view.contentDOM,
      prev: controller.snapshot().prompt?.prev,
    }).toEqual({ text: "前の本文", head: 3, mode: "NORMAL", label: true, prev: undefined });
  });
});

describe("入力欄の取り消し", () => {
  it("Normal の u で直前の入力を取り消し、Ctrl+r でやり直す", () => {
    const { view } = mount("書きかけ");
    type(view, "の続き");
    key(view, "Escape");
    key(view, "u");
    const undone = view.state.doc.toString();
    key(view, "r", true);
    expect({ undone, redone: view.state.doc.toString() }).toEqual({
      undone: "書きかけ",
      redone: "書きかけの続き",
    });
  });
  it("項目を移って差し替えた本文は、u で前の項目の本文に戻さない", () => {
    const controller = new BufferController();
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      initialText: "書きかけ",
      submit: vi.fn(),
      close: vi.fn(),
      prev: () => controller.showPromptItem({ label: "前の項目", prev: undefined }, "前の本文"),
    });
    render(<Layout controller={controller} main={<div>会話</div>} />);
    const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
    type(view, "の続き");
    key(view, "Escape");
    key(view, "ArrowUp");
    key(view, "u");
    expect(view.state.doc.toString()).toBe("前の本文");
  });
});

describe("入力欄の名前", () => {
  it("本文を変えずに欄の名前だけが変わっても、入力欄の名前を新しい名前にする", async () => {
    const { view, controller } = mount("本文");
    act(() => controller.patchPrompt({ label: "預けた指示を直す (2 / 3 件目)" }));
    await act(async () => {});
    expect(screen.getByRole("textbox", { name: "預けた指示を直す (2 / 3 件目)" })).toBe(
      view.contentDOM,
    );
  });
});

describe("入力欄のヒント", () => {
  const hint = () => screen.getByText(/^(Esc Normal|Enter )/).textContent;
  it.each([
    {
      name: "Insert",
      normal: false,
      extra: { interrupt: vi.fn(), interruptVerb: "AI を止めてすぐ送る" },
      text: "Esc Normal へ　Ctrl+Enter AI を止めてすぐ送る",
    },
    {
      name: "Normal",
      normal: true,
      extra: { interrupt: vi.fn(), interruptVerb: "AI を止めてすぐ送る" },
      text: "Enter 送る　Ctrl+Enter AI を止めてすぐ送る　Esc 閉じる (書きかけは残る)",
    },
    {
      name: "Esc の説明と前の項目の説明を渡した Normal",
      normal: true,
      extra: { escHint: "閉じる (直した内容は残る)", prevHint: "前の指示へ" },
      text: "Enter 送る　Esc 閉じる (直した内容は残る)　↑ 前の指示へ",
    },
    {
      name: "前の項目の説明を渡した Insert",
      normal: false,
      extra: { prevHint: "届く前の指示を直す" },
      text: "Esc Normal へ　Ctrl+Enter 送る　↑ 届く前の指示を直す",
    },
    {
      name: "すぐ送る処理を渡した、改行を入れない欄の Insert",
      normal: false,
      extra: { singleLine: true, interrupt: vi.fn(), interruptVerb: "すぐ登録する" },
      text: "Esc Normal へ　Enter 送る　Ctrl+Enter すぐ登録する",
    },
    {
      name: "補完のウィンドウを渡した Insert",
      normal: false,
      extra: {
        completion: {
          sources: [
            {
              char: "/",
              anywhere: false,
              name: "スキル",
              query: () => ({ kind: "items", items: [] }),
            },
            {
              char: "@",
              anywhere: true,
              name: "ファイル",
              query: () => ({ kind: "items", items: [] }),
            },
          ],
          subscribe: () => () => {},
        } satisfies PromptSpec["completion"],
      },
      text: "Esc Normal へ　Ctrl+Enter 送る　/ スキル　@ ファイル",
    },
  ])("$name の下の段に、渡した動詞と説明を出す", ({ normal, extra, text }) => {
    const { view } = mount("本文", extra);
    if (normal) key(view, "Escape");
    expect(hint()).toBe(text);
  });
});

describe("補完のウィンドウ", () => {
  const items = (...labels: string[]): CompletionItem[] =>
    labels.map((label) => ({ insert: label, label, description: `${label} の説明\n2 行目` }));
  const skills = (
    answer: (term: string) => CompletionAnswer,
  ): NonNullable<PromptSpec["completion"]> => ({
    sources: [
      { char: "/", anywhere: false, name: "スキル", query: answer },
      { char: "@", anywhere: true, name: "ファイル", query: () => ({ kind: "items", items: [] }) },
    ],
    subscribe: () => () => {},
  });
  const shown = () => {
    const window = screen.queryByLabelText("補完の候補");
    if (!window) return null;
    const list = within(window).queryByRole("listbox");
    if (!list) return window.textContent;
    return within(list)
      .getAllByRole("option")
      .map(
        (option) =>
          `${option.getAttribute("aria-selected") === "true" ? ">" : " "}${option.firstElementChild?.textContent}`,
      );
  };
  it("すぐ送るキーが / ならスキルを案内せず、複数行の送信キー @ は補完の開始文字として残す", async () => {
    const interrupt = vi.fn();
    const { controller, view } = mount("本文", {
      interrupt,
      interruptVerb: "すぐ送る",
      completion: skills(() => ({ kind: "items", items: [] })),
    });
    await loadKeys(controller, [
      { context: "prompt", keys: "<C-CR>", to: null },
      { context: "prompt", keys: "<A-CR>", to: null },
      { context: "prompt", keys: "/", to: { action: "prompt.interrupt" } },
      { context: "prompt", keys: "@", to: { action: "prompt.submit" } },
    ]);

    expect(screen.getByText(/^Esc Normal/).textContent).toBe(
      "Esc Normal へ　/ すぐ送る　@ ファイル",
    );
    await act(async () => key(view, "/"));
    expect(interrupt.mock.calls).toEqual([["本文"]]);
  });

  it("項目移動の @ は移動先があって末尾行にいる間だけ、補完の開始文字から外す", async () => {
    const next = vi.fn();
    const { controller, view } = mount("", {
      next,
      completion: skills(() => ({ kind: "items", items: [] })),
    });
    await loadKeys(controller, [
      { context: "prompt", keys: "/", to: { action: "prompt.prev" } },
      { context: "prompt", keys: "@", to: { action: "prompt.next" } },
    ]);
    type(view, "a\nb");
    const hint = () => screen.getByText(/^Esc Normal/).textContent;
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　/ スキル");
    key(view, "@");
    expect(next.mock.calls).toEqual([["a\nb"]]);
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　/ スキル　@ ファイル");
  });

  it("候補の決定に @ を使う間だけファイルの案内を外す", async () => {
    const { controller, view } = mount("", {
      completion: skills(() => ({ kind: "items", items: items("/dev") })),
    });
    await loadKeys(controller, [
      { context: "prompt-completion", keys: "@", to: { action: "prompt.completion.accept" } },
    ]);
    const hint = () => screen.getByText(/^Esc Normal/).textContent;
    type(view, "/");
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　/ スキル");
    key(view, "@");
    expect(view.state.doc.toString()).toBe("/dev ");
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　/ スキル　@ ファイル");
  });

  it("macOS の Insert で Ctrl+v を押すと本文を保ち、続く Tab は候補があるときだけ選んだ候補を入れる", () => {
    const paste = vi.fn();
    const rest = "\n注文\n在庫\n発送\n支払\n返金\n確認\n完了";
    const { controller, view } = mount(
      rest,
      { paste, completion: skills(() => ({ kind: "items", items: items("/dev-a", "/dev-b") })) },
      clipboard({ mac: true, secure: false }),
    );
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    const passed = fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: true });
    key(view, "Tab");
    expect({
      passed,
      text: view.state.doc.toString(),
      notice: controller.snapshot().notice,
    }).toEqual({ passed: true, text: rest, notice: null });
    type(view, "/d");
    key(view, "n", true);
    const received = vi.fn();
    view.contentDOM.addEventListener("keydown", received, { once: true });
    const allowed = fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: true });
    view.contentDOM.removeEventListener("keydown", received);
    key(view, "Tab");
    expect({
      allowed,
      editorKeys: received.mock.calls.length,
      text: view.state.doc.toString(),
      pasted: paste.mock.calls,
      notice: controller.snapshot().notice,
    }).toEqual({ allowed: true, editorKeys: 0, text: `/dev-b ${rest}`, pasted: [], notice: null });
  });

  it.each(["Enter", "Tab"])(
    "書き出しの語を打つと先頭の行が選ばれ、Ctrl+n と ↓ で次、Ctrl+p と ↑ で前へ端を回って移り、%s で語を候補と空白 1 つに置き換える",
    (accept) => {
      const prev = vi.fn();
      const { view } = mount("", {
        prev,
        completion: skills((term) => ({
          kind: "items",
          items: items("/dev-a", "/dev-b", "/dev-c").filter(({ label }) =>
            label.startsWith(`/${term}`),
          ),
        })),
      });
      type(view, "/de");
      const steps = [shown()];
      for (const [name, ctrl] of [
        ["n", true],
        ["ArrowDown", false],
        ["n", true],
        ["p", true],
        ["ArrowUp", false],
      ] as const) {
        key(view, name, ctrl);
        steps.push(shown());
      }
      key(view, accept);
      expect({
        steps: steps.map((rows) =>
          Array.isArray(rows) ? rows.find((row) => row[0] === ">") : rows,
        ),
        text: view.state.doc.toString(),
        cursor: view.state.selection.main.head,
        insert: getCM(view)?.state.vim?.insertMode,
        prev: prev.mock.calls,
        after: shown(),
      }).toEqual({
        steps: [">/dev-a", ">/dev-b", ">/dev-c", ">/dev-a", ">/dev-c", ">/dev-b"],
        text: "/dev-b ",
        cursor: 7,
        insert: true,
        prev: [],
        after: null,
      });
    },
  );
  it("Ctrl+n で選んだ後に語を打ち足すと、並べ直した候補の先頭の行を選ぶ", () => {
    const { view } = mount("", {
      completion: skills((term) => ({
        kind: "items",
        items: items("/dev-a", "/dev-b").filter(({ label }) => label.startsWith(`/${term}`)),
      })),
    });
    type(view, "/d");
    key(view, "n", true);
    const moved = shown();
    type(view, "e");
    expect({ moved, typed: shown() }).toEqual({
      moved: [" /dev-a", ">/dev-b"],
      typed: [">/dev-a", " /dev-b"],
    });
  });
  it("Ctrl+n で選んだ後に、同じ絞る語の別の @ の語へカーソルを移すと、先頭の行を選ぶ", () => {
    const { view } = mount("", {
      completion: {
        sources: [
          {
            char: "@",
            anywhere: true,
            name: "ファイル",
            query: () => ({ kind: "items", items: items("@a.ts", "@b.ts") }),
          },
        ],
        subscribe: () => () => {},
      },
    });
    type(view, "@ @");
    key(view, "n", true);
    const moved = shown();
    act(() => view.dispatch({ selection: { anchor: 1 } }));
    expect({ moved, jumped: shown() }).toEqual({
      moved: [" @a.ts", ">@b.ts"],
      jumped: [">@a.ts", " @b.ts"],
    });
  });
  it.each([
    {
      name: "選んでいた候補が別の位置に移ると、その候補を選んだままにする",
      listed: ["/dev-a", "/dev-new", "/dev-b"],
      rows: [" /dev-a", " /dev-new", ">/dev-b"],
    },
    {
      name: "選んでいた候補が並びから消えると、先頭の行を選ぶ",
      listed: ["/dev-a"],
      rows: [">/dev-a"],
    },
  ])("Ctrl+n で選んだ後に候補の元が変わった知らせで並べ直すと、$name", ({ listed, rows }) => {
    let labels = ["/dev-a", "/dev-b"];
    let changed = () => {};
    const { view } = mount("", {
      completion: {
        sources: [
          {
            char: "/",
            anywhere: false,
            name: "スキル",
            query: () => ({ kind: "items", items: items(...labels) }),
          },
        ],
        subscribe: (listener) => {
          changed = listener;
          return () => {};
        },
      },
    });
    type(view, "/");
    key(view, "n", true);
    labels = listed;
    act(() => changed());
    expect(shown()).toEqual(rows);
  });
  it.each([
    {
      name: "Ctrl+e で閉じた後 (同じ語に打ち足しても出し直さない)",
      answer: { kind: "items", items: items("/dev-a") } as CompletionAnswer,
      close: true,
      before: [">/dev-a"],
      text: "/dev",
    },
    {
      name: "候補が 0 件のとき",
      answer: { kind: "items", items: [] } as CompletionAnswer,
      close: false,
      before: null,
      text: "/de",
    },
    {
      name: "読み込み中の案内だけのとき",
      answer: { kind: "message", text: "スキルを読み込んでいます…" } as CompletionAnswer,
      close: false,
      before: "スキルを読み込んでいます…",
      text: "/de",
    },
  ])(
    "$name は、↑ で開いた機能の前の項目を出し、Enter で改行する",
    ({ answer, close, before, text }) => {
      const prev = vi.fn();
      const { view } = mount("", { prev, completion: skills(() => answer) });
      type(view, "/de");
      const opened = shown();
      if (close) {
        key(view, "e", true);
        type(view, "v");
      }
      const closed = shown();
      key(view, "ArrowUp");
      key(view, "Enter");
      expect({
        opened,
        closed,
        prev: prev.mock.calls,
        text: view.state.doc.toString(),
      }).toEqual({
        opened: before,
        closed: close ? null : before,
        prev: [[text]],
        text: `${text}\n`,
      });
    },
  );
  it("Ctrl+e で閉じた後も、語を消して打ち直すとウィンドウを出し直す", () => {
    const { view } = mount("", {
      completion: skills(() => ({ kind: "items", items: items("/dev-a") })),
    });
    type(view, "/de");
    key(view, "e", true);
    const closed = shown();
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length } }));
    type(view, "/d");
    expect({ closed, reopened: shown() }).toEqual({ closed: null, reopened: [">/dev-a"] });
  });
  it.each([
    { count: 100, note: undefined, rows: 100, footer: ["100 件"] },
    {
      count: 101,
      note: "ファイルが多いため、先頭の 20,000 件から探しています",
      rows: 100,
      footer: ["先頭 100 件 (全 101 件)", "ファイルが多いため、先頭の 20,000 件から探しています"],
    },
  ])(
    "$count 件の候補では $rows 行を並べ、下の段に件数と今の割り当てのキーの案内を出し、説明は次の行に出す",
    ({ count, note, rows, footer: noteRows }) => {
      const labels = Array.from({ length: count }, (_, index) => `/s${index}`);
      const { view } = mount("", {
        completion: skills(() => ({ kind: "items", items: items(...labels), note })),
      });
      type(view, "/");
      const footer = screen.getByLabelText("補完の候補").lastElementChild!;
      expect({
        rows: (shown() as string[]).length,
        footer: [...footer.children].map((child) => child.textContent),
      }).toEqual({
        rows,
        footer: [
          noteRows[0],
          "Ctrl+n Ctrl+p 選ぶ　Enter 入れる　Ctrl+e 閉じる",
          ...noteRows.slice(1),
        ],
      });
    },
  );
  it("候補の行をクリックすると、その候補を入れる", () => {
    const { view } = mount("", {
      completion: skills(() => ({ kind: "items", items: items("/dev-a", "/dev-b") })),
    });
    type(view, "/");
    act(() => {
      fireEvent.mouseDown(within(screen.getByLabelText("補完の候補")).getAllByRole("option")[1]);
    });
    expect({ text: view.state.doc.toString(), after: shown() }).toEqual({
      text: "/dev-b ",
      after: null,
    });
  });
});

describe("本文の全体の語と改行を入れない欄", () => {
  const repository: CompletionItem = {
    insert: "~/src/shop-api/",
    label: "~/src/shop-api/",
    description: "Git リポジトリ",
  };
  const notes: CompletionItem = {
    insert: "~/src/shop-notes/",
    label: "~/src/shop-notes/",
    description: "",
    continues: true,
  };
  const paths = (
    answer: (term: string) => CompletionAnswer = () => ({
      kind: "items",
      items: [repository, notes],
    }),
  ): NonNullable<PromptSpec["completion"]> => ({
    sources: [{ whole: true, name: "パス", query: answer }],
    subscribe: () => () => {},
  });
  const shown = () => {
    const window = screen.queryByLabelText("補完の候補");
    if (!window) return null;
    const list = within(window).queryByRole("listbox");
    if (!list) return window.textContent;
    return within(list)
      .getAllByRole("option")
      .map(
        (option) =>
          `${option.getAttribute("aria-selected") === "true" ? ">" : " "}${option.firstElementChild?.textContent}`,
      );
  };
  const hint = () => screen.getByText(/^Esc Normal/).textContent;
  it("開いた直後の空の本文で候補のウィンドウが出て、語を終える候補を Enter で入れると本文の全体がその候補に替わって空白は入らずにウィンドウが閉じ、続けて 1 文字打つとまた出る", () => {
    const { view, submit } = mount("", { completion: paths() });
    const opened = shown();
    act(() =>
      view.dispatch({
        changes: { from: 0, insert: "~/src/shop-x" },
        selection: { anchor: "~/src/sh".length },
      }),
    );
    key(view, "Enter");
    const accepted = { text: view.state.doc.toString(), cursor: view.state.selection.main.head };
    const closed = shown();
    type(view, "d");
    expect({ opened, accepted, closed, typed: shown(), submit: submit.mock.calls }).toEqual({
      opened: [">~/src/shop-api/", " ~/src/shop-notes/"],
      accepted: { text: "~/src/shop-api/", cursor: "~/src/shop-api/".length },
      closed: null,
      typed: [">~/src/shop-api/", " ~/src/shop-notes/"],
      submit: [],
    });
  });
  it("Ctrl+e で閉じると、カーソルを動かしても出さず、次に 1 文字打つと出す", () => {
    const { view } = mount("~/src/sh", { completion: paths() });
    key(view, "e", true);
    const closed = shown();
    act(() => view.dispatch({ selection: { anchor: 3 } }));
    const moved = shown();
    type(view, "x");
    expect({ closed, moved, typed: shown() }).toEqual({
      closed: null,
      moved: null,
      typed: [">~/src/shop-api/", " ~/src/shop-notes/"],
    });
  });
  it("改行を入れない欄に末尾に改行の付いた文字を貼ると、改行を除いた文字が入る", () => {
    const { view } = mount("", { singleLine: true });
    pasteEvent(view, "~/src/b\r\n");
    expect({ text: view.state.doc.toString(), cursor: view.state.selection.main.head }).toEqual({
      text: "~/src/b",
      cursor: "~/src/b".length,
    });
  });
  it("改行を入れない欄の Insert の案内に「Enter <動詞>」を出し、候補が並んでいるあいだは出さない", () => {
    const { view } = mount("", {
      verb: "登録する",
      singleLine: true,
      completion: paths((term) =>
        term === ""
          ? { kind: "message", text: "ディレクトリを読み込んでいます…" }
          : { kind: "items", items: [repository] },
      ),
    });
    const loading = hint();
    type(view, "~");
    const listed = hint();
    key(view, "e", true);
    expect([loading, listed, hint()]).toEqual([
      "Esc Normal へ　Enter 登録する",
      "Esc Normal へ",
      "Esc Normal へ　Enter 登録する",
    ]);
  });
});

describe("補完のウィンドウの置き場所", () => {
  type Span = { top: number; bottom: number };
  const nextFrame = () =>
    act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const observed: [Element, ResizeObserverCallback][] = [];
  function observeResizes() {
    observed.length = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        readonly callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(target: Element) {
          observed.push([target, this.callback]);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
  }
  function mountWithSkill() {
    return mount("", {
      completion: {
        sources: [
          {
            char: "/",
            anywhere: false,
            name: "スキル",
            query: () => ({
              kind: "items",
              items: [{ insert: "/dev", label: "/dev", description: "" }],
            }),
          },
        ],
        subscribe: () => () => {},
      },
    });
  }
  function stubPromptLayout(
    view: EditorView,
    layout: { frame: DOMRect; scroller: DOMRect; start: Span; end: Span },
  ) {
    const frame = view.dom.parentElement!.parentElement!;
    const border = (element: HTMLElement) => (element === frame ? 1 : 0);
    vi.stubGlobal("innerHeight", 768);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const spies = [
      vi.spyOn(EditorView.prototype, "coordsAtPos").mockImplementation((_pos, side) => ({
        left: 130,
        right: 138,
        ...(side === -1 ? layout.end : layout.start),
      })),
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
        this: Element,
      ) {
        if (this === frame) return layout.frame;
        if (this === view.scrollDOM) return layout.scroller;
        return new DOMRect(0, 0, 0, 0);
      }),
      vi.spyOn(HTMLElement.prototype, "clientTop", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return border(this);
      }),
      vi.spyOn(HTMLElement.prototype, "clientLeft", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return border(this);
      }),
    ];
    onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
    return frame;
  }
  const placed = () => {
    const { top, bottom, left, width, visibility } = screen.getByLabelText("補完の候補").style;
    return { top, bottom, left, width, visibility };
  };
  const nearBottom = {
    frame: new DOMRect(100, 600, 800, 200),
    scroller: new DOMRect(100, 640, 800, 140),
  };
  it.each([
    { name: "本文をスクロールした", move: (view: EditorView) => fireEvent.scroll(view.scrollDOM) },
    {
      name: "ブラウザの窓の大きさが変わった",
      move: () => fireEvent(window, new Event("resize")),
    },
    {
      name: "入力欄の枠の大きさが変わった",
      move: (_view: EditorView, frame: HTMLElement) =>
        act(() =>
          observed
            .filter(([target]) => target === frame)
            .forEach(([, callback]) => callback([], {} as ResizeObserver)),
        ),
    },
  ])(
    "ウィンドウは語の行のすぐ上に枠線の幅を引いた位置で出て、$name ときは動いた行に合わせて置き直す",
    async ({ move }) => {
      observeResizes();
      const { view } = mountWithSkill();
      const line = { top: 700, bottom: 718 };
      const frame = stubPromptLayout(view, { ...nearBottom, start: line, end: line });
      type(view, "/de");
      await nextFrame();
      const first = placed();
      Object.assign(line, { top: 660, bottom: 678 });
      move(view, frame);
      await nextFrame();
      expect({ first, moved: placed() }).toEqual({
        first: { top: "", bottom: "99px", left: "29px", width: "640px", visibility: "visible" },
        moved: { top: "", bottom: "139px", left: "29px", width: "640px", visibility: "visible" },
      });
    },
  );
  const middle = {
    frame: new DOMRect(100, 400, 800, 200),
    scroller: new DOMRect(100, 440, 800, 140),
  };
  it.each([
    {
      name: "ちょうど収まる",
      start: { top: 440, bottom: 450 },
      end: { top: 445, bottom: 454 },
      vertical: { top: "53px", bottom: "" },
    },
    {
      name: "1px 収まらない",
      start: { top: 440, bottom: 450 },
      end: { top: 445, bottom: 455 },
      vertical: { top: "", bottom: "159px" },
    },
  ])(
    "語が折り返して 2 行にまたがるときは 2 行を語の行とみなし、候補 10 行と下の段の高さが行の下から画面の下端までに$nameときは、そのすぐ下か上に出す",
    async ({ start, end, vertical }) => {
      const { view } = mountWithSkill();
      stubPromptLayout(view, { ...middle, start, end });
      type(view, "/de");
      await nextFrame();
      expect(placed()).toEqual({
        ...vertical,
        left: "29px",
        width: "640px",
        visibility: "visible",
      });
    },
  );
  it("閉じたウィンドウを別の語で出し直すと、新しい語の行を測るまでは前の語の置き場所で見せない", async () => {
    const { view } = mountWithSkill();
    const line = { top: 700, bottom: 718 };
    stubPromptLayout(view, { ...nearBottom, start: line, end: line });
    type(view, "/de");
    await nextFrame();
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
    });
    Object.assign(line, { top: 660, bottom: 678 });
    type(view, "/d");
    const reopened = placed();
    await nextFrame();
    expect({ reopened, measured: placed() }).toEqual({
      reopened: { top: "", bottom: "", left: "", width: "", visibility: "" },
      measured: { top: "", bottom: "139px", left: "29px", width: "640px", visibility: "visible" },
    });
  });
});

describe("入力欄の置き換え", () => {
  it("Normal で R を押すと REPLACE を表示し、Esc で Normal に戻る", () => {
    const { view, controller } = mount("本文");
    key(view, "Escape");
    key(view, "R");
    expect(controller.snapshot().mode).toBe("REPLACE");
    key(view, "Escape");
    expect(controller.snapshot().mode).toBe("NORMAL");
  });
});

describe("画面移動で入力欄を閉じる", () => {
  it.each(["navigate", "back", "jump"])("%s は最新の本文を元の機能へ一度返す", async (path) => {
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1");
    window.sessionStorage.clear();
    const opened = vi.fn();
    const { controller, dispose } = createBrowserController(window, opened);
    const close = vi.fn();
    controller.openPrompt({
      label: "指示",
      target: "会話 c1",
      verb: "送る",
      initialText: "古い本文",
      submit: vi.fn(),
      close,
    });
    const result = render(
      <StrictMode>
        <Layout controller={controller} main={<div>会話</div>} />
      </StrictMode>,
    );
    const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "最新の本文" } }),
    );
    await act(async () => {
      if (path === "navigate") await controller.navigate("/projects/p1");
      else if (path === "jump") {
        controller.jumps.push({ url: "/projects/p1", window: "main", line: 0 });
        await controller.jumpBack();
      } else {
        window.history.replaceState({ mantraDepth: 0 }, "", "/projects/p1");
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
    });
    expect({
      prompt: controller.snapshot().prompt,
      closed: close.mock.calls,
      route: opened.mock.calls.at(-1),
    }).toEqual({ prompt: null, closed: [["最新の本文"]], route: [{ kind: "project", id: "p1" }] });
    result.unmount();
    expect(close.mock.calls).toEqual([["最新の本文"]]);
    dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });
  it("同じ画面のジャンプでは閉じず、送信成功後の破棄で書きかけを返さない", async () => {
    const { view, controller, close, submit } = mount("送る本文");
    controller.jumps.push({ url: "/", window: "main", line: 0 });
    await act(async () => controller.jumpBack());
    expect(controller.snapshot().prompt?.label).toBe("指示");
    expect(close.mock.calls).toEqual([]);
    key(view, "Escape");
    key(view, "Enter");
    await act(async () => {});
    expect(submit.mock.calls).toEqual([["送る本文"]]);
    expect(close.mock.calls).toEqual([]);
  });
});

describe("入力欄へ戻る操作", () => {
  it.each([
    { side: "main", mode: "INSERT", via: "mouse" },
    { side: "main", mode: "INSERT", via: "keyboard" },
    { side: "main", mode: "NORMAL", via: "keyboard" },
    { side: "main", mode: "VISUAL", via: "keyboard" },
  ])(
    "$side から $via で戻っても $mode を保ち、選択表示と復帰先を同期する",
    ({ side, mode, via }) => {
      const controller = new BufferController();
      const panel = (id: "tree" | "main" | "right") => (
        <Frame title={id} side={id}>
          <Buffer side={id} lines={[{ kind: "text", text: "本文" }]} onReady={() => {}} />
        </Frame>
      );
      render(
        <Layout
          controller={controller}
          tree={panel("tree")}
          main={panel("main")}
          right={panel("right")}
        />,
      );
      act(() =>
        controller.openPrompt({
          label: "指示",
          target: "会話",
          verb: "送る",
          initialText: "入力する本文",
          submit: vi.fn(),
          close: vi.fn(),
        }),
      );
      const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
      if (mode !== "INSERT") key(view, "Escape");
      if (mode === "VISUAL") key(view, "v");
      const frame = view.dom.closest(".rounded-lg")!;
      expect(frame.classList.contains("border-accent")).toBe(true);
      act(() => controller.focus(side));
      expect(frame.classList.contains("border-line")).toBe(true);
      act(() => {
        if (via === "mouse") view.focus();
        else controller.focus("prompt");
      });
      expect({
        focus: view.hasFocus,
        active: controller.snapshot().active,
        saved: controller.positions.screen("/")?.active,
        mode: controller.snapshot().mode,
      }).toEqual({ focus: true, active: "prompt", saved: "main", mode });
      expect(frame.classList.contains("border-accent")).toBe(true);
      if (mode === "INSERT" || mode === "VISUAL") key(view, "Escape");
      key(view, ":");
      fireEvent.keyDown(screen.getByRole("textbox", { name: "コマンド" }), { key: "Escape" });
      expect({
        focus: view.hasFocus,
        active: controller.snapshot().active,
        mode: controller.snapshot().mode,
      }).toEqual({ focus: true, active: "prompt", mode: "NORMAL" });
      expect(EditorView.findFromDOM(view.dom)).toBe(view);
    },
  );
});

describe("入力欄の所有と StrictMode", () => {
  function panels(controller: BufferController) {
    return (
      <StrictMode>
        <Layout
          controller={controller}
          main={
            <Frame title="会話" side="main">
              <Buffer side="main" lines={[{ kind: "text", text: "会話" }]} onReady={() => {}} />
            </Frame>
          }
          right={
            <Frame title="目次" side="right">
              <Buffer side="right" lines={[{ kind: "text", text: "目次" }]} onReady={() => {}} />
            </Frame>
          }
        />
      </StrictMode>
    );
  }
  it.each(["submit", "close"])("開いた欄を保持し、編集後に %s できる", async (finish) => {
    const controller = new BufferController();
    const submit = vi.fn();
    const close = vi.fn();
    const result = render(panels(controller));
    act(() => {
      controller.focus("main");
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        initialText: "本文",
        submit,
        close,
      });
    });
    const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
    expect({
      text: view.state.doc.toString(),
      cursor: view.state.selection.main.head,
      insert: getCM(view)?.state.vim?.insertMode,
      closed: close.mock.calls,
    }).toEqual({ text: "本文", cursor: 2, insert: true, closed: [] });
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "編集した本文" } }),
    );
    key(view, "Escape");
    key(view, finish === "submit" ? "Enter" : "Escape");
    await act(async () => {});
    expect({
      submitted: submit.mock.calls,
      closed: close.mock.calls,
      prompt: controller.snapshot().prompt,
      active: controller.snapshot().active,
      focus: screen.getByRole("region", { name: "会話" }).contains(document.activeElement),
    }).toEqual({
      submitted: finish === "submit" ? [["編集した本文"]] : [],
      closed: finish === "close" ? [["編集した本文"]] : [],
      prompt: null,
      active: "main",
      focus: true,
    });
    result.unmount();
    expect(close.mock.calls).toEqual(finish === "close" ? [["編集した本文"]] : []);
  });
  it("差し替え前に最新の本文を返し、新しい欄の本文・候補・モード・復帰先を初期化する", () => {
    const controller = new BufferController();
    const oldClose = vi.fn();
    const newClose = vi.fn();
    render(panels(controller));
    act(() => {
      controller.focus("main");
      controller.openPrompt({
        label: "旧欄",
        target: "会話",
        verb: "送る",
        initialText: "/old",
        completion: commandCompletion("/old-command"),
        submit: vi.fn(),
        close: oldClose,
      });
    });
    const oldView = EditorView.findFromDOM(screen.getByRole("textbox", { name: "旧欄" }))!;
    key(oldView, "Tab");
    act(() =>
      oldView.dispatch({
        changes: { from: 0, to: oldView.state.doc.length, insert: "最新の旧欄" },
      }),
    );
    key(oldView, "Escape");
    act(() => {
      controller.focus("right");
      controller.openPrompt({
        label: "新欄",
        target: "目次",
        verb: "決める",
        initialText: "/new",
        completion: commandCompletion("/new-command"),
        submit: vi.fn(),
        close: newClose,
      });
    });
    const newView = EditorView.findFromDOM(screen.getByRole("textbox", { name: "新欄" }))!;
    expect({
      oldClosed: oldClose.mock.calls,
      newClosed: newClose.mock.calls,
      text: newView.state.doc.toString(),
      cursor: newView.state.selection.main.head,
      insert: getCM(newView)?.state.vim?.insertMode,
      candidates: within(screen.getByLabelText("補完の候補"))
        .getAllByRole("option")
        .map((option) => option.firstElementChild?.textContent),
    }).toEqual({
      oldClosed: [["最新の旧欄"]],
      newClosed: [],
      text: "/new",
      cursor: 4,
      insert: true,
      candidates: ["/new-command"],
    });
    key(newView, "Escape");
    key(newView, "Escape");
    expect({
      oldClosed: oldClose.mock.calls,
      newClosed: newClose.mock.calls,
      active: controller.snapshot().active,
      focus: screen.getByRole("region", { name: "目次" }).contains(document.activeElement),
    }).toEqual({
      oldClosed: [["最新の旧欄"]],
      newClosed: [["/new"]],
      active: "right",
      focus: true,
    });
  });
  it("入力欄から別の欄へ差し替えても元のウィンドウに戻る", () => {
    const controller = new BufferController();
    const oldClose = vi.fn();
    const newClose = vi.fn();
    render(panels(controller));
    act(() => {
      controller.focus("right");
      controller.openPrompt({
        label: "旧欄",
        target: "目次",
        verb: "送る",
        initialText: "旧本文",
        submit: vi.fn(),
        close: oldClose,
      });
    });
    act(() =>
      controller.openPrompt({
        label: "新欄",
        target: "目次",
        verb: "送る",
        initialText: "新本文",
        submit: vi.fn(),
        close: newClose,
      }),
    );
    const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "新欄" }))!;
    key(view, "Escape");
    key(view, "Escape");
    expect({
      oldClosed: oldClose.mock.calls,
      newClosed: newClose.mock.calls,
      active: controller.snapshot().active,
      focus: screen.getByRole("region", { name: "目次" }).contains(document.activeElement),
    }).toEqual({ oldClosed: [["旧本文"]], newClosed: [["新本文"]], active: "right", focus: true });
  });
  it("エディターを再生成しても欄の最新本文を維持する", () => {
    const controller = new BufferController();
    const close = vi.fn();
    const result = render(panels(controller));
    act(() => {
      controller.focus("main");
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        initialText: "古い本文",
        submit: vi.fn(),
        close,
      });
    });
    const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "最新の本文" } }),
    );
    result.unmount();
    render(panels(controller));
    const restored = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
    expect({ text: restored.state.doc.toString(), closed: close.mock.calls }).toEqual({
      text: "最新の本文",
      closed: [],
    });
    key(restored, "Escape");
    key(restored, "Escape");
    expect(close.mock.calls).toEqual([["最新の本文"]]);
  });
  it.each([false, true])(
    "旧欄の送信完了は差し替え後の欄を閉じない (同じspecの再利用: %s)",
    async (reuse) => {
      const controller = new BufferController();
      let resolve = () => {};
      const pending = new Promise<void>((done) => {
        resolve = done;
      });
      const submit = vi.fn(() => pending);
      const close = vi.fn();
      const spec = {
        label: "指示",
        target: "会話",
        verb: "送る",
        initialText: "送る本文",
        submit,
        close,
      };
      render(panels(controller));
      act(() => {
        controller.focus("main");
        controller.openPrompt(spec);
      });
      const oldView = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
      key(oldView, "Escape");
      key(oldView, "Enter");
      act(() => controller.openPrompt(reuse ? spec : { ...spec, initialText: "次の本文" }));
      const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
      act(() =>
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: "新しく編集した本文" },
        }),
      );
      await act(async () => resolve());
      expect({
        submitted: submit.mock.calls,
        closed: close.mock.calls,
        label: controller.snapshot().prompt?.label,
        text: screen.getByRole("textbox", { name: "指示" }).textContent,
      }).toEqual({
        submitted: [["送る本文"]],
        closed: [["送る本文"]],
        label: "指示",
        text: "新しく編集した本文",
      });
      key(view, "Escape");
      key(view, "Escape");
      expect(close.mock.calls).toEqual([["送る本文"], ["新しく編集した本文"]]);
    },
  );
});

describe("入力欄の文字選択", () => {
  it("絵文字の上で v を押すと、y でその一文字だけをレジスタとクリップボードに入れる", () => {
    const fallback = vi.fn(() => true);
    const { view } = mount("😀注文", {}, { ...clipboard({ mac: true, secure: false }), fallback });
    for (const stroke of ["Escape", "0", "v"]) key(view, stroke);
    expect(getCM(view)!.getSelection()).toBe("😀");
    key(view, "y");
    expect({
      copied: fallback.mock.calls,
      register: Vim.getRegisterController().getRegister('"').toString(),
    }).toEqual({ copied: [["😀"]], register: "😀" });
  });

  it("矩形から文字選択に戻して A で追記すると、選択末尾の文字の直後に入る", () => {
    const { view } = mount("最𠮷注文");
    for (const stroke of ["Escape", "0", "l"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of ["v", "A", "Enter"]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("最𠮷\n注文");
  });

  it("文字選択でコピーした絵文字を p で貼ると、文字の直後に入りカーソルは貼った文字の先頭に戻る", () => {
    const { view } = mount("😀注文");
    for (const stroke of ["Escape", "0", "v", "y", "p"]) key(view, stroke);
    expect({ text: view.state.doc.toString(), cursor: view.state.selection.main.head }).toEqual({
      text: "😀😀注文",
      cursor: 2,
    });
  });

  it("文字レジスタを ]p で別の文字の直後に貼ると、カーソルは貼った最後の文字に乗る", () => {
    const { view } = mount("本文\n𠮷注文");
    key(view, "Escape");
    for (const stroke of "gg0vlyG0]p") key(view, stroke);
    expect({ text: view.state.doc.toString(), cursor: getCM(view)!.getCursor() }).toEqual({
      text: "本文\n𠮷本文注文",
      cursor: { line: 1, ch: 3 },
    });
  });

  it("矩形から v に戻して範囲を広げても、選んだ文字全体だけを d で消す", () => {
    const { view } = mount("𠮷😀注文");
    for (const stroke of ["Escape", "0"]) key(view, stroke);
    key(view, "v", true);
    key(view, "v");
    expect(getCM(view)!.getSelection()).toBe("𠮷");
    key(view, "l");
    expect(getCM(view)!.getSelection()).toBe("𠮷😀");
    key(view, "d");
    expect(view.state.doc.toString()).toBe("注文");
  });
});

describe("入力欄の矩形選択", () => {
  it.each([
    ["v", "VISUAL"],
    ["V", "VISUAL LINE"],
  ])(
    "%s の選択から Ctrl+v で矩形に切り替え、もう一度押すと本文を保って Normal に戻る",
    (start, mode) => {
      const text = "注文の登録\n在庫の確認";
      const { view, controller } = mount(text);
      key(view, "Escape");
      key(view, start);
      expect(controller.snapshot().mode).toBe(mode);
      key(view, "v", true);
      expect(controller.snapshot().mode).toBe("VISUAL BLOCK");
      key(view, "v", true);
      expect({
        mode: controller.snapshot().mode,
        empty: view.state.selection.main.empty,
        text: view.state.doc.toString(),
        open: controller.snapshot().prompt?.label,
      }).toEqual({ mode: "NORMAL", empty: true, text, open: "指示" });
    },
  );

  it("短い行を挟んだ矩形の y は各行にある文字だけを順にコピーし、本文は変えない", () => {
    const text = "あいうえ\nかき\nさしすせ";
    const fallback = vi.fn(() => true);
    const { view, controller } = mount(
      text,
      {},
      { ...clipboard({ mac: true, secure: false }), fallback },
    );
    for (const stroke of ["Escape", "g", "g", "0", "l"]) key(view, stroke);
    key(view, "v", true);
    expect(controller.snapshot().mode).toBe("VISUAL BLOCK");
    for (const stroke of ["G", "0", "l", "l", "y"]) key(view, stroke);
    expect({ copied: fallback.mock.calls, text: view.state.doc.toString() }).toEqual({
      copied: [["いう\nき\nしす"]],
      text,
    });
  });

  it("先頭の絵文字から下へ矩形を広げると各行の文字全体を選び、d でその文字だけを消す", () => {
    const { view } = mount("😀注文\n𠮷在庫\n😀確認");
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    key(view, "G");
    key(view, "0");
    expect({
      main: view.state.selection.mainIndex,
      selected: getCM(view)!.getSelections(),
    }).toEqual({
      main: 2,
      selected: ["😀", "𠮷", "😀"],
    });
    key(view, "d");
    expect(view.state.doc.toString()).toBe("注文\n在庫\n確認");
  });

  it("下から選んだ矩形を広げた後でも、y は両端の絵文字と空行を表示どおりにコピーする", () => {
    const text = "あいうえ\n😀𠮷文\n\n短\nさ𠮷";
    const fallback = vi.fn(() => true);
    const { view } = mount(text, {}, { ...clipboard({ mac: true, secure: false }), fallback });
    key(view, "Escape");
    key(view, "v", true);
    key(view, "h");
    expect(getCM(view)!.getSelection()).toBe("さ𠮷");
    for (const stroke of ["g", "g", "0", "l", "l"]) key(view, stroke);
    const selected = ["いう", "😀𠮷", "", "", "𠮷"];
    expect({
      main: view.state.selection.mainIndex,
      selected: getCM(view)!.getSelections(),
    }).toEqual({
      main: 0,
      selected,
    });
    key(view, "y");
    expect({
      copied: fallback.mock.calls,
      register: Vim.getVimGlobalState_().registerController.getRegister('"').toString(),
      text: view.state.doc.toString(),
    }).toEqual({ copied: [[selected.join("\n")]], register: selected.join("\n"), text });
  });

  it("絵文字で矩形を始めてすぐ d を押すと次の文字は残る", () => {
    const { view } = mount("😀注文");
    key(view, "Escape");
    key(view, "0");
    key(view, "v", true);
    expect(getCM(view)!.getSelection()).toBe("😀");
    key(view, "d");
    expect({ text: view.state.doc.toString(), cursor: view.state.selection.main.head }).toEqual({
      text: "注文",
      cursor: 0,
    });
  });

  it.each([
    { action: "A", column: 0, middle: "😀弐在庫", first: "点壱検", last: "追参加" },
    { action: "I", column: 1, middle: "弐😀在庫", first: "点壱検", last: "追参加" },
    { action: "c", column: 1, middle: "弐在庫", first: "点壱", last: "追参" },
  ])(
    "下から選んだ矩形で $action を押すと、各行の文字の境界に貼り付ける",
    ({ action, column, middle, first, last }) => {
      const { view } = mount("点検\n😀在庫\n追加", {}, clipboard({ mac: true, secure: false }));
      key(view, "Escape");
      if (!column) key(view, "0");
      key(view, "v", true);
      for (const stroke of ["g", "g", "0"]) key(view, stroke);
      if (column) key(view, "l");
      key(view, action);
      key(view, "v", false, { metaKey: true });
      pasteEvent(view, "壱\n弐\n参");
      expect(view.state.doc.toString()).toBe([first, middle, last].join("\n"));
    },
  );

  it.each([
    { action: "p", middle: "😀乙在庫" },
    { action: "[p", middle: "乙😀在庫" },
  ])("Normal の $action は矩形を貼る各行で絵文字の前後を区別する", ({ action, middle }) => {
    const { view } = mount("甲\n乙\n丙\n点検\n😀在庫\n追加");
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of ["3", "G", "0", "y", "4", "G", "0"]) key(view, stroke);
    if (action === "[p") key(view, "l");
    for (const stroke of action) key(view, stroke);
    expect(view.state.doc.toString()).toBe(`甲\n乙\n丙\n点甲検\n${middle}\n追丙加`);
  });

  it("矩形の A で改行しても各行に続けて入力できる", () => {
    const { view } = mount("abc\ndef");
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of ["2", "G", "0", "A", "Enter"]) key(view, stroke);
    pasteEvent(view, "追");
    expect(view.state.doc.toString()).toBe("a\n追bc\nd\n追ef");
  });

  const completeFile = (
    insert: string,
    continues = false,
  ): NonNullable<PromptSpec["completion"]> => ({
    sources: [
      {
        char: "@",
        anywhere: true,
        name: "ファイル",
        query: () => ({
          kind: "items",
          items: [{ insert, label: insert.slice(1), description: "", continues }],
        }),
      },
    ],
    subscribe: () => () => {},
  });
  const fileCompletion = completeFile("@file");

  it("矩形の c で語の末尾を補完して . で繰り返すと、別の語は選んだ文字も残り、u で反復だけを取り消せる", () => {
    const target = "@order 発送\n@stock 支払";
    const { view } = mount("@order 注文\n@order 在庫\n" + target, {
      completion: completeFile("@order.ts"),
    });
    for (const stroke of ["Escape", "g", "g", "0", "5", "l"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G05lc") key(view, stroke);
    for (const stroke of ["Tab", "Escape", "3", "G", "0", "5", "l", "."]) key(view, stroke);
    const first = "@order.ts 注文\n@order.ts 在庫";
    expect(view.state.doc.toString()).toBe(first + "\n@order.ts 発送\n@stock 支払");
    key(view, "u");
    expect(view.state.doc.toString()).toBe(first + "\n" + target);
  });

  it("矩形の c で @ord に er を足して引用符付きのパスを補完すると、. は元の語が一致する行だけを置き換え、u で戻せる", () => {
    const target = "@ordX 発送\n@newX 支払\n😀\n@ordX 返品";
    const { view } = mount("@ordX 注文\n@ordX 在庫\n@ordX 入荷\n@ordX 出荷\n" + target, {
      completion: completeFile('@"my order.ts"'),
    });
    for (const stroke of ["Escape", "g", "g", "0", "4", "l"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "4G04lc") key(view, stroke);
    pasteEvent(view, "er\ner\ner\nz");
    for (const stroke of ["Tab", "Escape", "5", "G", "0", "4", "l", "."]) key(view, stroke);
    const first = '@"my order.ts" 注文\n@"my order.ts" 在庫\n@"my order.ts" 入荷\n@ordz 出荷';
    expect(view.state.doc.toString()).toBe(
      first + '\n@"my order.ts" 発送\n@newX 支払\n😀\n@ordz 返品',
    );
    key(view, "u");
    expect(view.state.doc.toString()).toBe(first + "\n" + target);
  });

  it("下から選んだ矩形の I でディレクトリ名の大小文字を補完し、. で同じ語だけを空白を足さずに置き換える", () => {
    const { view } = mount("@~/SR 注文\n@~/SR 在庫\n@~/SR\t発送\n@./SR 支払", {
      completion: completeFile("@~/src/", true),
    });
    for (const stroke of ["Escape", "2", "G", "0", "5", "l"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "gg05lI") key(view, stroke);
    key(view, "Tab");
    pasteEvent(view, "文");
    for (const stroke of ["Escape", "3", "G", "0", "5", "l", "."]) key(view, stroke);
    expect(view.state.doc.toString()).toBe(
      "@~/src/文 注文\n@~/src/文 在庫\n@~/src/文\t発送\n@./SR 支払",
    );
  });

  it("矩形の I の補完は同じ語だけを置き換え、既存の空白と各行のカーソルを保つ", () => {
    const { view } = mount("注文\n 在庫\n発送\n支払", { completion: fileCompletion });
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "G0I") key(view, stroke);
    pasteEvent(view, "@f\n@f\n@g\na@f");
    key(view, "Tab");
    pasteEvent(view, "追");
    expect(view.state.doc.toString()).toBe("@file 追注文\n@file 追在庫\n@g追発送\na@f追支払");
  });

  it("既存の @ に続けて矩形の c で補完した語を . で一度だけ入れ、別の語の行も保つ", () => {
    const { view } = mount("@x注文\n@x在庫\n@x発送\n@x支払", { completion: fileCompletion });
    for (const stroke of ["Escape", "g", "g", "0", "l"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G0lc") key(view, stroke);
    pasteEvent(view, "f\ng");
    for (const stroke of ["Tab", "Escape", "3", "G", "0", "l", "."]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("@file 注文\n@g在庫\n@file 発送\n@g支払");
  });

  it("矩形の I の補完を . で繰り返すと反復先の空白の後ろに各行の追記が入り、u で戻せる", () => {
    const { view } = mount("注文\n 在庫\n\t発送\n😀支払", { completion: fileCompletion });
    for (const stroke of ["Escape", "2", "G", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "gg0I") key(view, stroke);
    pasteEvent(view, "@f");
    key(view, "Tab");
    pasteEvent(view, "追\n後");
    for (const stroke of ["Escape", "3", "G", "0", "."]) key(view, stroke);
    expect(view.state.doc.toString()).toBe(
      "@file 追注文\n@file 後在庫\n@file\t追発送\n@file 後😀支払",
    );
    key(view, "u");
    expect(view.state.doc.toString()).toBe("@file 追注文\n@file 後在庫\n\t発送\n😀支払");
  });

  it("矩形の A で補完直後の空白を消して . で繰り返すと、空白だけを消して次の文字を保つ", () => {
    const { view } = mount("・ 注文\n・\t在庫\n・ 発送\n・𠮷支払", { completion: fileCompletion });
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G0A") key(view, stroke);
    pasteEvent(view, "@f");
    for (const stroke of ["Tab", "Backspace", "Escape", "3", "G", "0", "."]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("・@file注文\n・@file在庫\n・@file発送\n・@file𠮷支払");
  });

  it("矩形の途中でカーソルを 2 行目だけに絞ると、. でも 2 行目だけに補完と追記が入る", () => {
    const { view } = mount("注文\n 在庫\n発送\n 支払", { completion: fileCompletion });
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G0I") key(view, stroke);
    pasteEvent(view, "@f");
    act(() => view.dispatch({ selection: { anchor: view.state.selection.ranges[1].head } }));
    key(view, "Tab");
    pasteEvent(view, "追");
    for (const stroke of ["Escape", "3", "G", "0", "."]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("@f注文\n@file 追在庫\n@f発送\n@file 追支払");
  });

  it("矩形の一部だけ補完しても、次の通常の挿入を . で繰り返せる", () => {
    const { view } = mount("甲\n乙\n丙", { completion: commandCompletion("/dev") });
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G0I") key(view, stroke);
    pasteEvent(view, "/d");
    for (const stroke of ["Tab", "Escape", "G", "0", "i"]) key(view, stroke);
    pasteEvent(view, "追");
    for (const stroke of ["Escape", "$", "."]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("/dev 甲\n/d乙\n追追丙");
  });

  it("下から選んだ矩形の I を . で繰り返したときにも各行の文字の先頭に入れる", () => {
    const { view } = mount("点検\n追加\n注文\n𠮷在庫", {}, clipboard({ mac: true, secure: false }));
    for (const stroke of ["Escape", "2", "G", "0", "l"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of ["g", "g", "0", "l", "I"]) key(view, stroke);
    key(view, "v", false, { metaKey: true });
    pasteEvent(view, "字");
    for (const stroke of ["Escape", "3", "G", "0", "l", "."]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("点字検\n追字加\n注字文\n字𠮷在庫");
  });

  it.each([
    { action: "A", start: "2G", end: "gg", at: "3G", expected: "abxc\ndexf\nghxi\njkxl" },
    { action: "I", start: "gg", end: "2G", at: "G", expected: "xabc\nxdef\nghi\nxjkl" },
    { action: "c", start: "2G", end: "gg", at: "G", expected: "xc\nxf\nghi\nxl" },
  ])(
    "矩形の $action を . で繰り返すと元の幅を使い、残りの行だけを編集する",
    ({ action, start, end, at, expected }) => {
      const { view } = mount("abc\ndef\nghi\njkl");
      key(view, "Escape");
      for (const stroke of `${start}0`) key(view, stroke);
      key(view, "v", true);
      for (const stroke of `${end}0l${action}`) key(view, stroke);
      pasteEvent(view, "x");
      key(view, "Escape");
      for (const stroke of `${at}0.`) key(view, stroke);
      expect(view.state.doc.toString()).toBe(expected);
    },
  );

  it.each([
    { action: "A", input: "x\ny", first: "abxc\ndeyf", next: "ghxi\njkyl" },
    { action: "s", input: "x\ny\nz", first: "x\ny\nzc\nx\ny\nzf", next: "x\ny\nzi\nx\ny\nzl" },
  ])(
    "矩形の $action に貼った内容を . で元の行ごとに繰り返し、u で反復だけを取り消せる",
    ({ action, input, first, next }) => {
      const { view } = mount("abc\ndef\nghi\njkl\nmno");
      for (const stroke of ["Escape", "2", "G", "0"]) key(view, stroke);
      key(view, "v", true);
      for (const stroke of `gg0l${action}`) key(view, stroke);
      pasteEvent(view, input);
      key(view, "Escape");
      for (const stroke of `${first.split("\n").length + 1}G0.`) key(view, stroke);
      expect(view.state.doc.toString()).toBe(`${first}\n${next}\nmno`);
      key(view, "u");
      expect(view.state.doc.toString()).toBe(`${first}\nghi\njkl\nmno`);
    },
  );

  it("矩形の挿入後に移動のマクロを再生しても、. を押すまでは挿入を繰り返さない", () => {
    const { view } = mount("abc\ndef\nghi\njkl");
    key(view, "Escape");
    for (const stroke of "qa3G0qgg0") key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G0I") key(view, stroke);
    pasteEvent(view, "甲\n乙");
    for (const stroke of ["Escape", "@", "a"]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("甲abc\n乙def\nghi\njkl");
    key(view, ".");
    expect(view.state.doc.toString()).toBe("甲abc\n乙def\n甲ghi\n乙jkl");
  });

  it("1 行だけの矩形の A を . で繰り返しても元の幅だけ右に追記する", () => {
    const { view } = mount("abc\nghi");
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "lA") key(view, stroke);
    pasteEvent(view, "x");
    for (const stroke of ["Escape", "G", "0", "."]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("abxc\nghxi");
  });

  it("Normal の 2p では空の行を詰めず、文字のある行だけ桁をそろえて貼る", () => {
    const text = "abc\n\n def\n\nghi\nm";
    const { view } = mount(text);
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "4G0y5G0l2p") key(view, stroke);
    expect(view.state.doc.toString()).toBe("abc\n\n def\n\nghaai\nm\n    \n");
    key(view, "u");
    expect(view.state.doc.toString()).toBe(text);
  });

  it("Normal の 2]p は名前付きレジスタの矩形を字下げして横に繰り返し、末尾で必要な行だけを足す", () => {
    const text = "abc\ndef\n ghi";
    const { view } = mount(text);
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of '2G0l"ayG0vy"a2]p') key(view, stroke);
    expect(view.state.doc.toString()).toBe("abc\ndef\n  ab abghi\n  de de");
    key(view, "u");
    expect(view.state.doc.toString()).toBe(text);
  });

  it("別の矩形への 2P は各行の内容を横に繰り返し、次の行には貼らない", () => {
    const { view } = mount("abc\ndef\nghi\njkl\nmno");
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G0ly3G0") key(view, stroke);
    key(view, "v", true);
    for (const stroke of "4G02P") key(view, stroke);
    expect(view.state.doc.toString()).toBe("abc\ndef\nababhi\ndedekl\nmno");
  });

  it("矩形を貼った後に x で文字を消すと、. は削除を繰り返す", () => {
    const { view } = mount("abc\ndef\nghi\njkl\nmno");
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G0ly3G02pG0x.") key(view, stroke);
    expect(view.state.doc.toString()).toBe("abc\ndef\ngababhi\njdedekl\no");
  });

  it("別の矩形への p は各行で選んだ位置だけを置き換え、u で一度に元に戻せる", () => {
    const text = "甲\n乙\n丙\n点検\n😀在庫\n追加";
    const { view } = mount(text);
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of ["3", "G", "0", "y", "4", "G", "0", "l"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of ["G", "0", "l", "p"]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("甲\n乙\n丙\n点甲\n乙在庫\n追丙");
    key(view, "u");
    expect(view.state.doc.toString()).toBe(text);
  });

  it("文字選択の P で末尾に矩形を貼ると、後ろの文字が残り、矩形の最後の空行も入る", () => {
    const { view } = mount("😀\n𠮷\n\n追加");
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of ["3", "G", "0", "y", "G", "0", "v", "P"]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("😀\n𠮷\n\n😀加\n𠮷\n");
  });

  it("2 行にまたがる文字選択の 2p は、矩形の各行を横に繰り返し、両端の選択外の文字と次の行を保つ", () => {
    const text = "abc\ndef\n前ghi\nj𠮷😀後\n続き";
    const { view } = mount(text);
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of "2G0ly4G0lv3G0l2p") key(view, stroke);
    expect(view.state.doc.toString()).toBe("abc\ndef\n前abab\ndede😀後\n続き");
    key(view, "u");
    expect(view.state.doc.toString()).toBe(text);
  });

  it("行選択の ]p で選択より短い矩形を貼ると、続く行は選択の外に残る", () => {
    const text = "甲\n乙\n丙\n丁\n戊\n続き";
    const { view } = mount(text);
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    for (const stroke of ["2", "G", "0", "y", "3", "G", "V", "5", "G", "]", "p"]) key(view, stroke);
    expect(view.state.doc.toString()).toBe("甲\n乙\n甲\n乙\n続き");
    key(view, "u");
    expect(view.state.doc.toString()).toBe(text);
  });
});

describe("ブラウザの貼り付け", () => {
  it("複数カーソルで貼り付けると、文字の途中のカーソルだけを直後に移し、主範囲を保つ", () => {
    const { view } = mount("文\n😀在庫", {}, clipboard({ mac: false, secure: false }));
    act(() =>
      getCM(view)!.setSelections(
        [0, 1].map((line) => ({ anchor: { line, ch: 1 }, head: { line, ch: 1 } })),
        1,
      ),
    );
    key(view, "v", true);
    pasteEvent(view, "字");
    expect({ main: view.state.selection.mainIndex, text: view.state.doc.toString() }).toEqual({
      main: 1,
      text: "文字\n😀字在庫",
    });
  });

  it("絵文字を矩形で選んで画像を添えると、選択を保ったまま d で消せる", () => {
    const paste = vi.fn();
    const { view } = mount("😀注文\n𠮷在庫", { paste }, clipboard({ mac: true, secure: false }));
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    key(view, "G");
    key(view, "0");
    key(view, "v", false, { metaKey: true });
    const image = new File(["png"], "image.png", { type: "image/png" });
    pasteEvent(view, "文字", [image]);
    key(view, "d");
    expect({ text: view.state.doc.toString(), pasted: paste.mock.calls }).toEqual({
      text: "注文\n在庫",
      pasted: [[[image]]],
    });
  });

  it("Normal で絵文字の上に画像を添えると、その文字の直後から入力を続けられる", () => {
    const { view, controller } = mount(
      "😀注文",
      { paste: vi.fn() },
      clipboard({ mac: true, secure: false }),
    );
    key(view, "Escape");
    key(view, "0");
    key(view, "v", false, { metaKey: true });
    pasteEvent(view, "", [new File(["png"], "image.png", { type: "image/png" })]);
    expect(controller.snapshot().mode).toBe("INSERT");
    key(view, "Enter");
    expect(view.state.doc.toString()).toBe("😀\n注文");
  });

  it("Normal で絵文字の上で Cmd+V を押すと文字を分断せず直後に貼り付ける", () => {
    const { view } = mount("😀在庫", {}, clipboard({ mac: true, secure: false }));
    key(view, "Escape");
    key(view, "0");
    key(view, "v", false, { metaKey: true });
    pasteEvent(view, "追加");
    expect({ text: view.state.doc.toString(), cursor: view.state.selection.main.head }).toEqual({
      text: "😀追加在庫",
      cursor: 4,
    });
  });

  it("macOS の Replace で Ctrl+v をブラウザに渡し、上書きも貼り付けもせずエラーを出さない", () => {
    const paste = vi.fn();
    const { controller, view } = mount("注文", { paste }, clipboard({ mac: true, secure: true }));
    key(view, "Escape");
    key(view, "R");
    const passed = fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: true });
    expect({
      passed,
      text: view.state.doc.toString(),
      pasted: paste.mock.calls,
      notice: controller.snapshot().notice,
    }).toEqual({ passed: true, text: "注文", pasted: [], notice: null });
  });

  it.each([
    { secure: false, mac: true, expected: "Esc Normal へ　Ctrl+Enter 送る　Cmd+V 貼り付け" },
    { secure: false, mac: false, expected: "Esc Normal へ　Ctrl+Enter 送る　Ctrl+v 貼り付け" },
  ])(
    "画像を受け付ける欄の Insert と Replace で貼り付けのキーを案内する (安全なオリジン: $secure、macOS: $mac)",
    ({ secure, mac, expected }) => {
      const { view } = mount("本文", { paste: vi.fn() }, clipboard({ mac, secure }));
      expect(screen.getByText(/^Esc Normal へ/).textContent).toBe(expected);
      key(view, "Escape");
      key(view, "R");
      expect(screen.getByText(/^Esc Normal へ/).textContent).toBe(expected);
    },
  );

  it.each([
    { mode: "Insert", mac: false },
    { mode: "Replace", mac: false },
    { mode: "Replace", mac: true },
  ])(
    "$mode でブラウザの貼り付けキーを許し、届いた文字をカーソル位置に一度だけ入れる (macOS: $mac)",
    ({ mode, mac }) => {
      const paste = vi.fn();
      const { view, controller } = mount("注文", { paste }, clipboard({ mac, secure: false }));
      if (mode === "Replace") {
        key(view, "Escape");
        key(view, "R");
      } else {
        act(() => view.dispatch({ selection: { anchor: 1 } }));
      }
      const passed = fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: !mac, metaKey: mac });
      expect(passed).toBe(true);
      pasteEvent(view, "追加");
      expect({
        text: view.state.doc.toString(),
        cursor: view.state.selection.main.head,
        pasted: paste.mock.calls,
        notice: controller.snapshot().notice,
      }).toEqual({ text: "注追加文", cursor: 3, pasted: [], notice: null });
    },
  );

  it("画像と文字が一緒に届いたときは、添えられる欄に画像だけを順に渡す", () => {
    const paste = vi.fn<(images: File[]) => void>();
    const { view, controller } = mount("本文", { paste });
    pasteEvent(
      view,
      "文字",
      ["1.png", "2.png"].map((name) => new File(["png"], name, { type: "image/png" })),
    );
    expect({
      text: view.state.doc.toString(),
      pasted: paste.mock.calls.map(([files]) => files.map((file) => file.name)),
      notice: controller.snapshot().notice,
    }).toEqual({ text: "本文", pasted: [["1.png", "2.png"]], notice: null });
  });

  it("画像を添えられない欄には画像と一緒に届いた文字だけを入れる", () => {
    const { view } = mount("本文");
    pasteEvent(view, "追加", [new File(["png"], "image.png", { type: "image/png" })]);
    expect(view.state.doc.toString()).toBe("本文追加");
  });

  it("画像を添えられない欄に画像だけを貼っても選んだ文字は残り、空白を貼るとその文字を置き換える", () => {
    const change = vi.fn();
    const { view, controller } = mount("注文", { change });
    key(view, "ArrowLeft", false, { shiftKey: true });
    pasteEvent(view, "", [new File(["png"], "image.png", { type: "image/png" })]);
    expect({
      mode: controller.snapshot().mode,
      text: view.state.doc.toString(),
      selected: getCM(view)!.getSelection(),
      changes: change.mock.calls,
    }).toEqual({ mode: "INSERT", text: "注文", selected: "文", changes: [] });
    pasteEvent(view, " ");
    expect(view.state.doc.toString()).toBe("注 ");
  });

  it("画像を添えられる欄で空の貼り付けをしても矩形のまま続けて削除できる", () => {
    const paste = vi.fn();
    const { view, controller } = mount("注文\n在庫", { paste });
    for (const stroke of ["Escape", "g", "g", "0"]) key(view, stroke);
    key(view, "v", true);
    key(view, "G");
    pasteEvent(view, "");
    expect({ mode: controller.snapshot().mode, pasted: paste.mock.calls }).toEqual({
      mode: "VISUAL BLOCK",
      pasted: [],
    });
    key(view, "d");
    expect(view.state.doc.toString()).toBe("文\n庫");
  });

  it("URL だけが届いたときはその URL を入れる", () => {
    const { view } = mount("参照 ");
    fireEvent.paste(view.contentDOM, {
      clipboardData: {
        files: [],
        getData: (format: string) => (format === "text/uri-list" ? "https://example.com/" : ""),
      },
    });
    expect(view.state.doc.toString()).toBe("参照 https://example.com/");
  });
});

async function mountWindowBinding(binding: string) {
  const { view, controller } = mount("本文");
  const run = vi.fn();
  act(() => {
    controller.actions.register({ ...controller.actions.get("win.up")!, run });
  });
  controller.options.keymap = {
    load: async () => ({
      version: 1,
      entries: [{ context: "prompt", keys: binding, to: { action: "win.up" } }],
    }),
    save: vi.fn(),
    subscribe: () => () => {},
  };
  let stop!: () => void;
  await act(async () => {
    stop = controller.start();
  });
  key(view, "Escape");
  onTestFinished(stop);
  return { view, run };
}

it.each([
  ["<Tab>", ["Tab"]],
  ["x<Tab>", ["x", "Tab"]],
  [":x", [":", "x"]],
  ["2k", ["2", "k"]],
] as const)("Normal の %s を入力欄からの移動に割り当てられる", async (binding, keys) => {
  const { view, run } = await mountWindowBinding(binding);
  for (const token of keys) key(view, token);
  expect(run).toHaveBeenCalledTimes(1);
});

it("Normal で移動キーの途中の Tab が一致しなければ直前の x で一文字消して打ちかけを終える", async () => {
  const { view, run } = await mountWindowBinding("xx");
  key(view, "0");
  key(view, "x");
  expect(fireEvent.keyDown(view.contentDOM, { key: "Tab" })).toBe(false);
  expect(view.state.doc.toString()).toBe("文");
  key(view, "x");
  expect(run).toHaveBeenCalledTimes(0);
  key(view, "x");
  expect(run).toHaveBeenCalledTimes(1);
});

it.each([
  { mode: "Insert", mac: false, keys: "<C-v>", hint: "Esc Normal へ　Ctrl+v すぐ送る" },
  { mode: "Replace", mac: true, keys: "<M-v>", hint: "Esc Normal へ　Command+v すぐ送る" },
])(
  "$mode で $keys をすぐ送るキーに変えたら貼り付けの案内を外し、送信だけを実行する",
  async ({ mode, mac, keys, hint }) => {
    const interrupt = vi.fn();
    const { view, controller } = mount(
      "本文",
      {
        paste: vi.fn(),
        interrupt,
        interruptVerb: "すぐ送る",
      },
      clipboard({ mac, secure: true }),
    );
    await loadKeys(controller, [
      { context: "prompt", keys: "<C-CR>", to: null },
      { context: "prompt", keys: "<A-CR>", to: null },
      { context: "prompt", keys, to: { action: "prompt.interrupt" } },
    ]);
    if (mode === "Replace") {
      key(view, "Escape");
      key(view, "R");
    }
    expect(screen.getByText(/^Esc Normal へ/).textContent).toBe(hint);
    await act(async () => {
      expect(fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: !mac, metaKey: mac })).toBe(
        false,
      );
    });
    expect(interrupt.mock.calls).toEqual([["本文"]]);
  },
);

it("候補の操作と重なるすぐ送るキーや前の項目は次の割り当てを案内し、単一行の別の送信キーは残す", async () => {
  const { controller, view, submit } = mount("", {
    singleLine: true,
    completion: commandCompletion("案内"),
    interrupt: vi.fn(),
    interruptVerb: "すぐ送る",
    prevHint: "前へ",
    prev: vi.fn(),
  });
  controller.options.keymap = {
    load: async () => ({
      version: 1,
      entries: [
        {
          context: "prompt-completion",
          keys: "<C-CR>",
          to: { action: "prompt.completion.accept" },
        },
        { context: "prompt", keys: "<C-s>", to: { action: "prompt.submit" } },
        { context: "prompt", keys: "<C-z>", to: { action: "prompt.prev" } },
      ],
    }),
    save: vi.fn(),
    subscribe: () => () => {},
  };
  await act(async () => {
    onTestFinished(controller.start());
  });
  type(view, "/");
  expect(screen.getByText(/^Esc Normal へ/).textContent).toBe(
    "Esc Normal へ　Ctrl+s 送る　Alt+Enter すぐ送る　/ スキル　Ctrl+z 前へ",
  );
  await act(async () => key(view, "s", true));
  expect(submit.mock.calls).toEqual([["/"]]);
});

it("範囲選択の間は送信と項目移動を案内せず、Esc で Normal に戻る", () => {
  const { view } = mount("本文", {
    prev: vi.fn(),
    prevHint: "前へ",
    interrupt: vi.fn(),
    interruptVerb: "すぐ送る",
  });
  key(view, "Escape");
  key(view, "v");
  expect(screen.getByText(/^Esc Normal へ/).textContent).toBe("Esc Normal へ");
  key(view, "Escape");
  expect(screen.getByText(/^Enter 送る/).textContent).toBe(
    "Enter 送る　Ctrl+Enter すぐ送る　Esc 閉じる (書きかけは残る)　↑ 前へ",
  );
});

it("Ctrl+v を前の項目に使うときは先頭行でだけ移動を案内し、ほかの行では貼り付けを案内する", async () => {
  const prev = vi.fn();
  const { view, controller } = mount("", { paste: vi.fn(), prev, prevHint: "前へ" });
  controller.options.keymap = {
    load: async () => ({
      version: 1,
      entries: [
        { context: "prompt", keys: "<Up>", to: null },
        { context: "prompt", keys: "<C-v>", to: { action: "prompt.prev" } },
      ],
    }),
    save: vi.fn(),
    subscribe: () => () => {},
  };
  await act(async () => {
    onTestFinished(controller.start());
  });
  const hint = () => screen.getByText(/^Esc Normal へ/).textContent;
  type(view, "a\nb");
  expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　Ctrl+v 貼り付け");
  expect(fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: true })).toBe(true);
  act(() => view.dispatch({ selection: { anchor: 0 } }));
  expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　Ctrl+v 前へ");
  expect(fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: true })).toBe(false);
  expect(prev.mock.calls).toEqual([["a\nb"]]);
});

describe("空行で開く一時端末", () => {
  const shell = { target: { projectId: "p", conversationId: "c", worktreeId: null } };
  function setup(text = "", extra: Partial<PromptSpec> = {}) {
    const change = vi.fn();
    const editor = mount(text, { shell, change, ...extra });
    return { ...editor, change, ...fakePromptShell(editor.controller, shell.target) };
  }
  it("端末の読み込み前に打ったリダイレクトと編集キーを制御列にして一度だけ渡す", async () => {
    const f = setup();
    f.press("!");
    for (const key of ["a", ">", "b", "Delete", "Home", "End", "PageUp", "PageDown", "F1", "F12"])
      f.press(key);
    f.press("[", { ctrlKey: true });
    f.press("Enter");
    await act(async () => {});
    f.press("c");
    f.opened();
    expect(f.send.mock.calls).toEqual([
      [{ type: "input", data: "a>b\x1b[3~\x1b[H\x1b[F\x1b[5~\x1b[6~\x1bOP\x1b[24~\x1bc" }],
    ]);
  });
  it("選択中の幅変更で出力の先頭が失われたら本文へ戻し、選び直しを案内する", async () => {
    const f = setup("前\n");
    await f.start();
    f.opened();
    f.press("Enter");
    f.press("]", { ctrlKey: true });
    f.press("V");
    f.disposed.mockReturnValue(true);
    f.width(20);
    expect([
      f.controller.snapshot().mode,
      f.controller.promptText(),
      f.controller.snapshot().notice?.message,
    ]).toEqual(["INSERT", "前\n", "出力の先頭が失われました。出力を絞って実行してください"]);
    expect(f.view.hasFocus).toBe(true);
  });
  it("起動中に変えた幅を開いた応答の後、保留した入力の前に一度だけ渡す", async () => {
    const f = setup();
    await f.start();
    f.width(41);
    f.press("a");
    f.width(36);
    expect(f.send.mock.calls).toEqual([]);
    f.opened();
    f.width(36);
    f.width(42);
    expect(f.send.mock.calls).toEqual([
      [{ type: "resize", cols: 36, rows: 1 }],
      [{ type: "input", data: "a" }],
      [{ type: "resize", cols: 42, rows: 1 }],
    ]);
  });
  async function selection(entries: KeymapEntry[] = []) {
    const f = setup();
    await loadKeys(f.controller, entries);
    f.rows.mockReturnValue(
      ["one", "two", "$"].map((text) => ({
        wrapped: false,
        cells: Array.from(text, (char) => ({ char, width: 1 })),
      })),
    );
    await f.start();
    f.opened();
    f.press("Enter");
    f.press("]", { ctrlKey: true });
    return f;
  }
  it("出力を選ぶときも通常端末の Normal と Visual の割り当てを使い、画面の操作は呼ばない", async () => {
    const f = await selection([
      { context: "normal", keys: "JJ", to: { keys: "gg" } },
      { context: "visual", keys: "K", to: { keys: "j" } },
      { context: "normal", keys: "X", to: { action: "tree.toggle" } },
    ]);
    const tree = f.controller.snapshot().treeOpen;
    f.press("X");
    f.press("J");
    f.press("J");
    f.press("V");
    f.press("K");
    f.press("Enter");
    expect([
      f.controller.snapshot().treeOpen,
      screen.getByRole("region", { name: "実行結果" }).textContent,
    ]).toEqual([tree, "one\ntwo"]);
  });
  it("出力の移動で J:、行選択で : を割り当てると行番号の入力より先に使う", async () => {
    const f = await selection([
      { context: "normal", keys: "J:", to: { keys: "gg" } },
      { context: "visual", keys: ":", to: { keys: "j" } },
    ]);
    for (const key of ["J", ":", "V", ":", "Enter"]) f.press(key);
    expect(screen.getByRole("region", { name: "実行結果" }).textContent).toBe("one\ntwo");
  });
  it("未割り当ての : で行番号を指定した後の移動には、直前の回数や打ちかけのキーを使わない", async () => {
    const f = await selection();
    for (const key of ["2", "g", ":", "1", "Enter", "V", "j", "Enter"]) f.press(key);
    expect(screen.getByRole("region", { name: "実行結果" }).textContent).toBe("one\ntwo");
  });
  it("選択中の検索は打つたびに一致を示し、かな漢字の確定では閉じず、決定後も行選択と検索語を保つ", async () => {
    const f = await selection();
    f.press("V");
    f.press("?");
    const search = screen.getByRole("textbox", { name: "検索" });
    const cursor = () => document.querySelector("[data-terminal-cursor]")?.textContent;
    fireEvent.change(search, { target: { value: "o" } });
    f.press("Enter", { isComposing: true });
    expect([
      f.controller.snapshot().mode,
      cursor(),
      document.querySelectorAll("[data-terminal-match]").length,
    ]).toEqual(["COMMAND", "o", 2]);
    fireEvent.change(search, { target: { value: "one" } });
    expect(document.querySelectorAll("[data-terminal-match]")).toHaveLength(1);
    f.press("Enter");
    f.press("/");
    f.press("Enter");
    expect([f.controller.snapshot().mode, f.controller.lastSearch]).toEqual([
      "VISUAL LINE",
      { query: "one", direction: -1 },
    ]);
    expect(screen.getByRole("region", { name: "出力を選ぶ" })).toHaveFocus();
    f.press("Enter");
    expect(screen.getByRole("region", { name: "実行結果" }).textContent).toBe("one\ntwo\n$");
  });
  it("文字選択で前方検索を Ctrl+[ でやめると元の位置へ戻り、次の Ctrl+[ で本文へ戻る", async () => {
    const f = await selection();
    f.press("v");
    f.press("/");
    fireEvent.change(screen.getByRole("textbox", { name: "検索" }), { target: { value: "two" } });
    expect(document.querySelector("[data-terminal-cursor]")?.textContent).toBe("t");
    f.press("[", { ctrlKey: true });
    expect([
      f.controller.snapshot().mode,
      document.querySelector("[data-terminal-cursor]")?.textContent,
    ]).toEqual(["VISUAL", "$"]);
    f.press("[", { ctrlKey: true });
    expect(f.view.hasFocus).toBe(true);
  });
  it("スクロールと同じ幅の再描画では選択を保ち、幅が変われば選択を抜ける", async () => {
    const f = setup();
    await f.start();
    f.opened();
    f.press("Enter");
    f.press("]", { ctrlKey: true });
    f.press("V");
    f.scroll();
    f.width(48);
    expect(f.controller.snapshot().mode).toBe("VISUAL LINE");
    f.width(30);
    f.press("Enter");
    expect([f.controller.snapshot().mode, f.controller.snapshot().notice?.message]).toEqual([
      "NORMAL",
      "出力を選んでください",
    ]);
  });
  it("ドラッグ直後のクリックで選択が消えず、次に押すと選択を解除する", async () => {
    const f = setup();
    await f.start();
    f.opened();
    f.press("Enter");
    f.press("]", { ctrlKey: true });
    const panel = screen.getByRole("region", { name: "出力を選ぶ" });
    const host = panel.firstElementChild!;
    fireEvent.mouseDown(host);
    f.drag();
    fireEvent.mouseUp(host);
    fireEvent.click(host);
    expect([document.activeElement === panel, f.controller.snapshot().mode]).toEqual([
      true,
      "VISUAL",
    ]);
    fireEvent.mouseDown(host);
    expect(f.controller.snapshot().mode).toBe("NORMAL");
    f.drag();
    fireEvent.mouseUp(host);
    fireEvent.click(host);
    f.press("Enter");
    expect(screen.getByRole("region", { name: "実行結果" }).textContent).toBe("文");
  });
  it("切断後の確認でもページを離れたら結果を破棄し、購読を終える", async () => {
    const f = setup();
    await f.start();
    f.opened();
    f.output(result);
    act(() => f.leave.forEach((fn) => fn()));
    expect([f.controller.snapshot().mode, f.controller.promptText(), f.leave.size]).toEqual([
      "INSERT",
      "",
      0,
    ]);
  });
  it("最後の挿入行数は端末を開き直して中止しても次の編集まで残る", async () => {
    const f = setup();
    await f.start();
    f.opened();
    f.output("\x1b]133;C\x07abc\r\n\r\n\x1b]133;D\x07");
    f.press("Enter");
    await f.start();
    f.press("]", { ctrlKey: true });
    expect(screen.getByText("結果を 2 行挿入しました")).toBeVisible();
    expect(screen.getByText("本文に戻りました")).toBeInTheDocument();
    type(f.view, "追記");
    expect([f.controller.promptText(), screen.queryByText("結果を 2 行挿入しました")]).toEqual([
      "abc\n追記",
      null,
    ]);
  });
  it.each([
    ["prompt", "prompt.interrupt", "! はほかの操作に割り当てられているためコマンドを開けません"],
    [
      "prompt-ime",
      "prompt.ime.toggle",
      "! はほかの操作に割り当てられているためコマンドを開けません",
    ],
    ["prompt-completion", "prompt.completion.next", "! コマンド (補完の候補が出ていないとき)"],
  ] as const)(
    "! を %s に割り当てるとヘルプにも制限と代わりの戻るキーを出す",
    async (context, action, expected) => {
      const { controller } = setup();
      await loadKeys(controller, [
        { context, keys: "!", to: { action } },
        { context: "terminal", keys: "<C-]>", to: null },
      ]);
      const help = helpLines(controller.entries(), controller.actions, controller.commands);
      expect(help.find((line) => line.text.startsWith("入力欄の空行"))?.text).toBe(
        "入力欄の空行 (Insert・日本語入力オフ)  " +
          expected +
          "　Ctrl+Shift+Enter 本文に戻る・出力を選ぶ　Enter 本文に挿入　Esc 結果を破棄",
      );
    },
  );
  it("通常の端末の戻るキーを外しても Ctrl+Shift+Enter で選んだ範囲を確認し、挿入できる", async () => {
    const f = setup();
    await loadKeys(f.controller, [{ context: "terminal", keys: "<C-]>", to: null }]);
    await f.start();
    f.opened();
    const back = () => f.press("Enter", { ctrlKey: true, shiftKey: true });
    f.press("Enter");
    expect(screen.getByText("Tab 補完 Enter 実行 Ctrl+Shift+Enter 出力を選ぶ")).toBeVisible();
    back();
    f.press("Enter");
    expect(f.controller.snapshot().notice?.message).toBe("出力を選んでください");
    f.press("V");
    f.press("Enter");
    expect(screen.getByRole("region", { name: "実行結果" }).textContent).toBe("文");
    f.press("Enter");
    expect(f.controller.promptText()).toBe("文");
  });
  it("! が入力欄の別の操作に割り当てられていれば空行にも案内を出さず開かない", async () => {
    const f = setup();
    await loadKeys(f.controller, [
      { context: "prompt", keys: "!", to: { action: "prompt.submit" } },
    ]);
    expect(screen.queryByText(/! コマンド/)).toBeNull();
    await act(async () => {
      key(f.view, "!");
    });
    expect([f.controller.snapshot().mode, f.connect.mock.calls]).toEqual(["INSERT", []]);
  });
  it("Ctrl+] の直後に選択して確定したキーを最後の描画が終わってから順に反映する", async () => {
    const f = setup();
    await f.start();
    f.opened();
    f.press("Enter");
    let finish!: () => void;
    f.write.mockImplementationOnce((_, done) => {
      finish = done;
    });
    f.output("文");
    f.press("]", { ctrlKey: true });
    f.press("V");
    f.press("Enter");
    expect(screen.getByRole("region", { name: "出力を選ぶ" })).toBeVisible();
    act(() => finish());
    expect(screen.getByRole("region", { name: "実行結果" }).textContent).toBe("文");
  });
  it("確認した後に編集を禁止されたら結果を挿入せず元の理由を残す", async () => {
    const allowChange = vi.fn(() => true);
    const f = setup("", { allowChange });
    await f.start();
    f.opened();
    f.output(result);
    allowChange.mockImplementation(() => {
      f.controller.notify("取り消し中", "error");
      return false;
    });
    f.press("Enter");
    expect([
      f.controller.promptText(),
      f.controller.snapshot().notice?.message,
      f.controller.snapshot().mode,
    ]).toEqual(["", "取り消し中", "INSERT"]);
  });
  it("確認中に送り先が変わった場合、同じ文でも結果を破棄する", async () => {
    const f = setup("文\n");
    await f.start();
    f.opened();
    f.output(result);
    act(() =>
      f.controller.patchPrompt({ shell: { target: { ...shell.target, conversationId: "other" } } }),
    );
    expect([f.controller.snapshot().mode, f.controller.promptText()]).toEqual(["INSERT", "文\n"]);
  });
  it("挿入時の Enter を押し続けても余分な改行は増えず、次の編集と挿入を別々に取り消せる", async () => {
    const f = setup("文\n");
    await f.start();
    f.opened();
    f.output(result);
    f.press("Enter");
    f.press("Enter", { repeat: true });
    type(f.view, "追記");
    key(f.view, "Escape");
    key(f.view, "u");
    expect(f.controller.promptText()).toBe("文\n!結果\n二行目");
    key(f.view, "u");
    expect(f.controller.promptText()).toBe("文\n");
  });
  const result = "\x1b]133;C\x07!結果\r\n二行目\r\n\x1b]133;D;1\x07";
  it("空行の直接入力で開き、起動中の入力だけを一度渡し、確認するまで下書きと送信を止める", async () => {
    const f = setup("指示\n");
    expect(screen.getByText(/! コマンド/)).toBeVisible();
    await f.start();
    f.press("a");
    f.press("Enter");
    expect(f.send.mock.calls).toEqual([]);
    f.opened();
    expect(f.send.mock.calls).toEqual([[{ type: "input", data: "a" }]]);
    expect(screen.getByText("zsh /example")).toBeVisible();
    f.output("候補\r\n$ cmd\r\n\x1b]13");
    f.output(result.slice(4));
    expect(screen.getByRole("region", { name: "実行結果" }).textContent).toBe("!結果\n二行目");
    expect(f.disconnect).toHaveBeenCalledTimes(1);
    await act(async () => {
      await f.controller.submitPrompt("指示\n", true);
    });
    f.press("Enter", { repeat: true });
    f.press("Enter", { isComposing: true });
    f.press("Enter", { ctrlKey: true });
    expect([f.change.mock.calls, f.submit.mock.calls, f.controller.promptText()]).toEqual([
      [],
      [],
      "指示\n",
    ]);
    f.press("Enter");
    expect([
      f.change.mock.calls.map(([text]) => text),
      f.submit.mock.calls,
      f.view.state.selection.main.head,
      f.view.hasFocus,
    ]).toEqual([["指示\n!結果\n二行目"], [], 10, true]);
    expect(screen.getByText("結果を 2 行挿入しました")).toBeVisible();
    key(f.view, "Escape");
    key(f.view, "u");
    expect(f.controller.promptText()).toBe("指示\n");
  });
  it("引用と画像があるときも Esc で結果だけを破棄して元の位置に戻す", async () => {
    const f = setup("前\n\n後", {
      quote: ["出典"],
      pastedImages: [{ id: "photo", url: "/photo" }],
    });
    act(() => f.view.dispatch({ selection: { anchor: 2 } }));
    await f.start();
    f.opened();
    f.output(result);
    f.press("Escape");
    expect([
      f.view.state.selection.main.head,
      f.view.state.doc.toString(),
      f.change.mock.calls,
      f.controller.snapshot().mode,
    ]).toEqual([2, "前\n\n後", [], "INSERT"]);
    expect(screen.getByRole("option", { name: "画像 1" })).toBeVisible();
    expect(screen.getByText(/出典/)).toBeVisible();
  });
  it("文中、本文の復元、IME の変換中では開かず、空行に戻したら開く", async () => {
    const f = setup(" ");
    key(f.view, "!");
    act(() => f.controller.replacePromptText("!"));
    act(() => f.controller.replacePromptText(""));
    key(f.view, "!", false, { isComposing: true });
    expect(f.connect.mock.calls).toEqual([]);
    await f.start();
    f.press("]", { ctrlKey: true });
    expect([
      f.controller.promptText(),
      f.controller.snapshot().mode,
      f.disconnect.mock.calls,
    ]).toEqual(["", "INSERT", [[]]]);
  });
  it.each(["外部の更新", "同じ文の別の項目", "画面移動"])("%s で古い確認を閉じる", async (kind) => {
    const f = setup("指示\n");
    await f.start();
    f.opened();
    f.output(result);
    act(() => {
      if (kind === "画面移動") f.controller.beginNavigation();
      else if (kind === "外部の更新") f.controller.replacePromptText("新しい本文");
      else f.controller.showPromptItem({ label: "別の項目" }, "指示\n");
    });
    expect([screen.queryByRole("region", { name: "実行結果" }), f.controller.promptText()]).toEqual(
      [null, kind === "外部の更新" ? "新しい本文" : "指示\n"],
    );
  });
  it.each([
    ["切断", "端末との接続が切れました。もう一度 ! で開いてください。"],
    ["空", "出力がありません"],
    ["上限", "本文と合わせて 10 万文字を超えます。出力を絞って実行してください"],
  ])("%s のとき理由を知らせ元の本文を残す", async (kind, message) => {
    const f = setup("本文\n");
    await f.start();
    f.opened();
    if (kind === "切断") f.lost();
    else f.output("\x1b]133;C\x07" + (kind === "空" ? "" : "x".repeat(99998)) + "\x1b]133;D\x07");
    expect([
      f.controller.snapshot().notice?.message,
      f.view.hasFocus,
      f.controller.promptText(),
      f.connect.mock.calls.length,
    ]).toEqual([message, true, "本文\n", 1]);
  });
});
