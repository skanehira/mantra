import { describe, expect, it, vi } from "vite-plus/test";
import { displayKeys, eventKey, parseKeys } from "./notation";
import { ActionRegistry, type ActionDef, type KeymapEntry } from "./registry";
import { resolveKeymap } from "./resolve";
import { findConflicts } from "./conflicts";
import { defaultKeymap } from "./defaults";
import { helpLines } from "../help-lines";
import { resolveHints } from "../hints";
import { CommandRegistry, executeCommand } from "../commands";
import { BufferController } from "../controller";

const action: ActionDef = {
  name: "stock.question",
  label: "質問",
  group: "質問と指示",
  where: "会話",
  run: () => undefined,
};

describe("キーの記法", () => {
  it.each([
    ["<Space>q", "Space q"],
    ["<C-w>h", "Ctrl+w h"],
    ["<CR>", "Enter"],
    ["<A-CR>", "Alt+Enter"],
    ["<C-CR>", "Ctrl+Enter"],
    ["<Up>", "↑"],
    ["<Down>", "↓"],
    ["<Esc>", "Esc"],
    ["<F7>", "F7"],
  ])("%s を %s として表示する", (vim, label) => expect(displayKeys(vim)).toBe(label));
  it("ファンクションキーの押下を記法の 1 キーとして読む", () =>
    expect(
      eventKey({ key: "F10", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false }),
    ).toBe("<F10>"));
  it.each(["<broken>", "<C->", "<Space", ""])("読めない記法 %s を拒む", (keys) =>
    expect(parseKeys(keys)).toBeNull(),
  );
});

describe("今の割り当て", () => {
  it("設定で外したキーを取り除き、新しいキーをヒントとヘルプに出す", () => {
    const registry = new ActionRegistry();
    registry.register(action);
    const entries = resolveKeymap(defaultKeymap, [
      { keys: "<Space>q", context: "normal", to: null },
      { keys: "<Space>q", context: "visual", to: null },
      { keys: "Q", context: "normal", to: { action: action.name } },
    ]);
    expect(entries.some((entry) => entry.keys === "<Space>q" && entry.context === "normal")).toBe(
      false,
    );
    expect(resolveHints([[action.name, "質問する"]], entries, registry)).toEqual([
      ["Q", "質問する"],
    ]);
    expect(
      helpLines(entries, registry, new CommandRegistry()).filter((line) => line.kind === "pair"),
    ).toEqual([
      {
        kind: "pair",
        text: "K  変更の背景を開く  improvement.background  改善案の変更の単位",
        cols: ["K", "変更の背景を開く", "improvement.background", "改善案の変更の単位"],
      },
      {
        kind: "pair",
        text: `Q  質問  ${action.name}  会話`,
        cols: ["Q", "質問", action.name, "会話"],
      },
      {
        kind: "pair",
        text: "Space c  改善案の箇所に指示を書く  improvement.instruct  改善案の差分とファイル全体",
        cols: [
          "Space c",
          "改善案の箇所に指示を書く",
          "improvement.instruct",
          "改善案の差分とファイル全体",
        ],
      },
    ]);
  });
  it("同じキー・先頭の重なり・Vim の組み込みキーを返す", () => {
    const registry = new ActionRegistry();
    registry.register(action);
    const existing: KeymapEntry = {
      keys: "<Space>sa",
      context: "normal",
      to: { action: action.name },
    };
    expect(
      findConflicts(
        [existing],
        { keys: "<Space>s", context: "normal", to: { action: action.name } },
        registry,
      ),
    ).toEqual([existing]);
    expect(findConflicts([existing], existing, registry)).toEqual([existing]);
    expect(
      findConflicts([], { keys: "j", context: "normal", to: { action: action.name } }, registry),
    ).toEqual([{ keys: "j", context: "normal", to: { keys: "j" } }]);
    expect(
      findConflicts([], { keys: "zt", context: "normal", to: { action: action.name } }, registry),
    ).toEqual([{ keys: "zt", context: "normal", to: { keys: "zt" } }]);
  });
  it("表示が重ならない動作どうしのキーは重なりに数えない", () => {
    const registry = new ActionRegistry();
    registry.register({ ...action, views: ["diff"] });
    registry.register({ ...action, name: "files.folder-open", views: ["files"] });
    expect(
      findConflicts(
        [{ keys: "zo", context: "normal", to: { action: action.name } }],
        { keys: "zo", context: "normal", to: { action: "files.folder-open" } },
        registry,
      ),
    ).toEqual([]);
  });
  it("lines を持つ動作は、組み込みのキーと lines を持たない動作の同じキーとは重ならず、行の種類が重なる lines を持つ動作と先頭の重なるキーとは重なる", () => {
    const registry = new ActionRegistry();
    registry.register({ ...action, name: "menu.right", lines: ["menu"] });
    registry.register({ ...action, name: "menu.other", lines: ["menu", "row"] });
    registry.register({ ...action, name: "anywhere" });
    const plain: KeymapEntry = { keys: "l", context: "normal", to: { action: "anywhere" } };
    const sameKind: KeymapEntry = { keys: "l", context: "normal", to: { action: "menu.other" } };
    const longer: KeymapEntry = { keys: "lx", context: "normal", to: { action: "anywhere" } };
    const next: KeymapEntry = { keys: "l", context: "normal", to: { action: "menu.right" } };

    expect([
      findConflicts([plain], next, registry),
      findConflicts([sameKind, longer], next, registry),
      findConflicts([next], plain, registry),
    ]).toEqual([[], [sameKind, longer], [{ keys: "l", context: "normal", to: { keys: "l" } }]]);
  });
  it("組み込みキーが有効な表示だけを重なりに数える", () => {
    const registry = new ActionRegistry();
    registry.register({ ...action, name: "diff.open", views: ["diff"] });
    registry.register({ ...action, name: "files.open", views: ["files"] });
    registry.register({ ...action, name: "diff.search", views: ["diff"] });
    const onDiff: KeymapEntry = { keys: "j", context: "normal", to: { action: "diff.open" } };
    const builtin: KeymapEntry = { keys: "j", context: "normal", to: { keys: "j" } };
    expect(findConflicts([onDiff], { ...onDiff, to: { action: "diff.search" } }, registry)).toEqual(
      [onDiff],
    );
    expect(findConflicts([onDiff], { ...onDiff, to: { action: "files.open" } }, registry)).toEqual([
      builtin,
    ]);
    expect(findConflicts([onDiff], { ...onDiff, to: { keys: "k" } }, registry)).toEqual([
      onDiff,
      builtin,
    ]);
    expect(findConflicts([onDiff], { ...onDiff, context: "visual" }, registry)).toEqual([
      { ...builtin, context: "visual" },
    ]);
  });

  it("先頭の割り当てが同じ表示で動くときだけ Vim のキー列を隠す", () => {
    const registry = new ActionRegistry();
    registry.register({ ...action, name: "diff.open", views: ["diff"] });
    registry.register({ ...action, name: "files.open", views: ["files"] });
    const prefix: KeymapEntry = { keys: "g", context: "normal", to: { action: "diff.open" } };
    const longer = { ...prefix, keys: "gg" };
    expect(findConflicts([prefix], longer, registry)).toEqual([prefix]);
    expect(findConflicts([prefix], { ...longer, to: { action: "files.open" } }, registry)).toEqual([
      { ...longer, to: { keys: "gg" } },
    ]);
  });
});

describe("コマンド", () => {
  it("無いコマンドの名前とヘルプの案内を知らせる", async () => {
    const notify = vi.fn();
    await executeCommand("missing", {
      actions: new ActionRegistry(),
      commands: new CommandRegistry(),
      notify,
      save: vi.fn(),
      quit: vi.fn(),
    });
    expect(notify.mock.calls).toEqual([
      ["コマンド :missing はありません。:h で一覧を見られます", "error"],
    ]);
  });
  it.each([
    ["map <broken> stock.question", "キーの書き方が読めません: <broken>"],
    ["map Q missing.action", "動作がありません: missing.action"],
    ["tmap <C-x> stock.question", "動作がありません: stock.question"],
  ])("%s は保存せず理由を知らせる", async (command, message) => {
    const actions = new ActionRegistry();
    actions.register(action);
    const notify = vi.fn();
    const save = vi.fn();
    await executeCommand(command, {
      actions,
      commands: new CommandRegistry(),
      notify,
      save,
      quit: vi.fn(),
    });
    expect(notify.mock.calls).toEqual([[message, "error"]]);
    expect(save.mock.calls).toEqual([]);
  });
  it("map は動作を追加し、unmap と tmap はそれぞれの context を保存する", async () => {
    const actions = new ActionRegistry();
    actions.register(action);
    actions.register({ ...action, name: "terminal.normal" });
    const save = vi.fn();
    const env = { actions, commands: new CommandRegistry(), notify: vi.fn(), save, quit: vi.fn() };
    for (const command of [
      "map Q stock.question",
      "unmap <Space>q",
      "tmap <C-x> terminal.normal",
      "tunmap <C-]>",
      "map J 5j",
    ])
      await executeCommand(command, env);
    expect(save.mock.calls).toEqual([
      [{ keys: "Q", context: "normal", to: { action: "stock.question" } }],
      [{ keys: "<Space>q", context: "normal", to: null }],
      [{ keys: "<C-x>", context: "terminal", to: { action: "terminal.normal" } }],
      [{ keys: "<C-]>", context: "terminal", to: null }],
      [{ keys: "J", context: "normal", to: { keys: "5j" } }],
    ]);
  });
});

const builtinKeys = [
  "h",
  "j",
  "k",
  "l",
  "w",
  "b",
  "e",
  "0",
  "^",
  "$",
  "gg",
  "G",
  "{",
  "}",
  "<C-d>",
  "<C-u>",
  "/",
  "?",
  "n",
  "N",
  "*",
  "f",
  "t",
  ";",
  ",",
  "v",
  "V",
  "<C-v>",
  "y",
  "iw",
  "aw",
  'i"',
  'a"',
  "i(",
  "a(",
];

describe("ウィンドウのリサイズと移動", () => {
  it("window-resize の文脈に h / l / k / j と Esc / Enter の既定のキーがある", () => {
    expect(
      defaultKeymap
        .filter((entry) => entry.context === "window-resize")
        .map(({ keys, to }) => [keys, to && "action" in to ? to.action : null]),
    ).toEqual([
      ["h", "win.resize.narrow"],
      ["l", "win.resize.widen"],
      ["k", "win.resize.shorter"],
      ["j", "win.resize.taller"],
      ["<Esc>", "win.resize.leave"],
      ["<CR>", "win.resize.leave"],
    ]);
  });

  it("Ctrl+w H / Ctrl+w J / Ctrl+w K / Ctrl+w L の既定のキーが Normal・入力欄 (Normal)・入力欄の画像の段にあり、ヘルプのウィンドウの節に出る", () => {
    const entries: [string, string][] = [
      ["<C-w>H", "win.move.left"],
      ["<C-w>L", "win.move.right"],
      ["<C-w>K", "win.move.up"],
      ["<C-w>J", "win.move.down"],
    ];
    for (const [keys, action] of entries)
      for (const context of ["normal", "prompt", "prompt-images"] as const)
        expect(defaultKeymap).toContainEqual({ keys, context, to: { action } });
    const controller = new BufferController();
    const lines = helpLines(controller.entries(), controller.actions, []);
    const start = lines.findIndex((line) => line.kind === "heading" && line.text === "ウィンドウ");
    const end = lines.findIndex((line, index) => index > start && line.kind === "heading");
    const texts = lines.slice(start + 1, end).map((line) => line.text);
    expect(texts).toEqual(
      expect.arrayContaining([
        "Ctrl+w H  操作中の分割ウィンドウを画面の左端へ移す  win.move.left  分割ウィンドウ・入力欄",
        "Ctrl+w L  操作中の分割ウィンドウを画面の右端へ移す  win.move.right  分割ウィンドウ・入力欄",
        "Ctrl+w K  操作中の分割ウィンドウを画面の上端へ移す  win.move.up  分割ウィンドウ・入力欄",
        "Ctrl+w J  操作中の分割ウィンドウを画面の下端へ移す  win.move.down  分割ウィンドウ・入力欄",
        "Ctrl+r  ウィンドウの大きさを変えるモードに入る  win.resize  分割ウィンドウ・右のウィンドウ",
        "h  幅を狭める  win.resize.narrow  リサイズモード",
        "l  幅を広げる  win.resize.widen  リサイズモード",
        "k  高さを狭める  win.resize.shorter  リサイズモード",
        "j  高さを広げる  win.resize.taller  リサイズモード",
        "Esc、Enter  リサイズモードを終わる  win.resize.leave  リサイズモード",
      ]),
    );
  });
});

describe("Vim のモードごとの重なり", () => {
  it.each([
    ...builtinKeys.map((keys) => ({ context: "normal" as KeymapEntry["context"], keys })),
    { context: "visual" as KeymapEntry["context"], keys: "v" },
    { context: "prompt" as KeymapEntry["context"], keys: "iw" },
    { context: "prompt" as KeymapEntry["context"], keys: "aw" },
    { context: "terminal" as KeymapEntry["context"], keys: "h" },
  ])("$context の $keys の重なりを返す", ({ context, keys }) => {
    const registry = new ActionRegistry();
    registry.register(action);
    const overlaps = context === "prompt" && /^[ia][w"(]$/.test(keys) ? [keys, keys[0]] : [keys];
    expect(findConflicts([], { keys, context, to: { action: action.name } }, registry)).toEqual(
      context === "terminal"
        ? []
        : overlaps.map((key) => ({ keys: key, context, to: { keys: key } })),
    );
  });
  it.each([
    ["prompt", "R", true],
    ["visual", "o", true],
    ["normal", "R", false],
    ["terminal", "o", false],
  ] as const)("%s の %s はモードに合う組み込みだけに重なる", (context, keys, conflict) => {
    const registry = new ActionRegistry();
    registry.register(action);
    expect(findConflicts([], { keys, context, to: { action: action.name } }, registry)).toEqual(
      conflict ? [{ keys, context, to: { keys } }] : [],
    );
  });
});

describe("Vim の右辺とキーの正規化", () => {
  it.each([".", "f."])("%s を Vim のキー列として保存する", async (target) => {
    const save = vi.fn();
    const notify = vi.fn();
    await executeCommand(`map Q ${target}`, {
      actions: new ActionRegistry(),
      commands: new CommandRegistry(),
      notify,
      save,
      quit: vi.fn(),
    });
    expect({ saved: save.mock.calls, notice: notify.mock.calls }).toEqual({
      saved: [[{ keys: "Q", context: "normal", to: { keys: target } }]],
      notice: [],
    });
  });
  it("Shift と修飾キー順を保存・設定の取り消し・競合でも同じに扱う", async () => {
    const save = vi.fn();
    const actions = new ActionRegistry();
    actions.register(action);
    await executeCommand("map <S-M-A-C-a> stock.question", {
      actions,
      commands: new CommandRegistry(),
      notify: vi.fn(),
      save,
      quit: vi.fn(),
    });
    const canonical: KeymapEntry = {
      keys: "<C-A-M-A>",
      context: "normal",
      to: { action: action.name },
    };
    expect(save.mock.calls).toEqual([[canonical]]);
    const existing: KeymapEntry = { ...canonical, keys: "<M-S-A-C-a>" };
    expect(findConflicts([existing], canonical, actions)).toEqual([existing]);
    expect(resolveKeymap([existing], [{ ...canonical, to: null }])).toEqual([]);
  });
});

describe("入力欄の動作", () => {
  function openFromMain() {
    const controller = new BufferController();
    const calls: [string, string][] = [];
    const record = (name: string) => (text: string) => {
      calls.push([name, text]);
    };
    controller.registerWindow("main", {
      focus() {},
      lines: () => [{ kind: "text", text: "会話の行" }],
      position: () => ({ line: 0, column: 0, topLine: 0 }),
      place() {},
      view: "conversation",
      name: "会話",
      posKey: "c1",
      url: "/conversations/c1",
      scrollCursor() {},
    });
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      initialText: "本文",
      submit: record("submit"),
      interrupt: record("interrupt"),
      prev: record("prev"),
      next: record("next"),
      close() {},
    });
    controller.focus("main");
    return { controller, calls };
  }

  it("ヘルプの会話の節に、入力欄と画像の並びと画像のモーダルの動作を今のキーと使える場所とともに並べる", () => {
    const controller = new BufferController();
    const lines = helpLines(controller.entries(), controller.actions, []);
    const start = lines.findIndex((line) => line.kind === "heading" && line.text === "会話");
    const end = lines.findIndex((line, index) => index > start && line.kind === "heading");
    expect(lines.slice(start + 1, end).map((line) => line.text)).toEqual([
      "i、a  入力欄を開く  prompt.open  共通",
      "Enter  送る  prompt.submit  入力欄 (Normal。開いた機能が改行を入れない欄にしたときは Insert も)",
      "Ctrl+Enter、Alt+Enter  すぐ送る  prompt.interrupt  入力欄 (Insert、Normal)",
      "↑  前の項目を入力欄に出す  prompt.prev  入力欄 (Insert、Normal。カーソルが先頭の行にあるとき)",
      "↓  次の項目を入力欄に出す  prompt.next  入力欄 (Insert、Normal。カーソルが末尾の行にあるとき)",
      "Ctrl+n、↓  次の候補を選ぶ  prompt.completion.next  入力欄と本文の全体の語の欄の補完 (候補が 1 件以上並んでいるとき)",
      "Ctrl+p、↑  前の候補を選ぶ  prompt.completion.prev  入力欄と本文の全体の語の欄の補完 (候補が 1 件以上並んでいるとき)",
      "Enter、Tab  選んでいる候補を入れる  prompt.completion.accept  入力欄と本文の全体の語の欄の補完 (候補が 1 件以上並んでいるとき)",
      "Ctrl+e  補完のウィンドウを閉じる  prompt.completion.close  入力欄と本文の全体の語の欄の補完 (案内だけのときも含む)",
      "Ctrl+w i  画像の段へ移る  prompt.image.focus  入力欄 (Normal)",
      "h  左の画像を選ぶ  prompt.image.prev  入力欄の画像の段",
      "l  右の画像を選ぶ  prompt.image.next  入力欄の画像の段",
      "d  選んだ画像を外す  prompt.image.delete  入力欄の画像の段",
      "Enter  選んだ画像をモーダルに出す  prompt.image.open  入力欄の画像の段",
      "Esc  本文の Normal へ戻る  prompt.image.leave  入力欄の画像の段",
      "i  本文の Insert へ戻る  prompt.image.insert  入力欄の画像の段",
      "h  画像の並びの左の画像を選ぶ  image.row.prev  画像の行",
      "l  画像の並びの右の画像を選ぶ  image.row.next  画像の行",
      "Ctrl+h  前の画像か図を出す  image.prev  画像のモーダル",
      "Ctrl+l  次の画像か図を出す  image.next  画像のモーダル",
      "j  スクロールできる図を下へ動かす  image.down  画像のモーダル",
      "k  スクロールできる図を上へ動かす  image.up  画像のモーダル",
      "h  スクロールできる図を左へ動かす  image.left  画像のモーダル",
      "l  スクロールできる図を右へ動かす  image.right  画像のモーダル",
      "Esc、q  画像のモーダルを閉じる  image.close  画像のモーダル",
      "K  変更の背景を開く  improvement.background  改善案の変更の単位",
      "Ctrl+j  日本語入力のオンとオフを切り替える  prompt.ime.toggle  入力欄 (Insert)・検索欄",
      ";  ASCII モードに入る・出る  prompt.ime.ascii  入力欄と検索欄の日本語入力 (日本語入力がオン)",
      "Space  変換を始める。変換中は次の候補を選ぶ  prompt.ime.convert  入力欄と検索欄の日本語入力 (読みの入力中、変換中)",
      "Enter  確定する  prompt.ime.commit  入力欄と検索欄の日本語入力 (読みの入力中、変換中)",
      "Ctrl+g  変換中は読みに戻す。読みの入力中は未確定の文字を捨てる  prompt.ime.cancel  入力欄と検索欄の日本語入力 (読みの入力中、変換中)",
      "↓、Ctrl+n  次の候補を選ぶ  prompt.ime.next  入力欄と検索欄の日本語入力 (変換中、自動の候補が出ている読みの入力中)",
      "↑、Ctrl+p  前の候補を選ぶ  prompt.ime.prev  入力欄と検索欄の日本語入力 (変換中、自動の候補が出ている読みの入力中)",
      "Esc  未確定の文字を捨て、欄に残る  prompt.ime.completion.cancel  入力欄と検索欄の日本語入力 (自動の候補を選んでいる読みの入力中)",
      "Ctrl+f、→  注目する文節を右へ移す  prompt.ime.segment.next  入力欄と検索欄の日本語入力 (変換中)",
      "Ctrl+b、←  注目する文節を左へ移す  prompt.ime.segment.prev  入力欄と検索欄の日本語入力 (変換中)",
      "Ctrl+o  注目する文節を伸ばす  prompt.ime.expand  入力欄と検索欄の日本語入力 (変換中)",
      "Ctrl+i  注目する文節を縮める  prompt.ime.shrink  入力欄と検索欄の日本語入力 (変換中)",
      "F7  カタカナで確定する  prompt.ime.katakana  入力欄と検索欄の日本語入力 (読みの入力中、変換中)",
      "F10  打ったローマ字を英字のまま確定する  prompt.ime.alphabet  入力欄と検索欄の日本語入力 (読みの入力中、変換中)",
      "Backspace、Ctrl+h  読みの末尾を 1 文字消す  prompt.ime.backspace  入力欄と検索欄の日本語入力 (読みの入力中、変換中)",
      "Ctrl+w、Ctrl+u  未確定の文字をすべて捨てる  prompt.ime.clear  入力欄と検索欄の日本語入力 (読みの入力中、変換中)",
    ]);
  });

  it.each([
    { name: "prompt.submit", called: "submit" },
    { name: "prompt.interrupt", called: "interrupt" },
    { name: "prompt.prev", called: "prev" },
    { name: "prompt.next", called: "next" },
  ])(
    "入力欄を開いたまま主のウィンドウから $name を呼ぶと、入力欄の $called の処理を呼ぶ",
    async ({ name, called }) => {
      const { controller, calls } = openFromMain();
      await controller.run(name);
      expect(calls).toEqual([[called, "本文"]]);
    },
  );

  it.each([
    {
      name: "入力欄の外では動かない prompt.completion.accept",
      action: "prompt.completion.accept",
      open: true,
    },
    { name: "入力欄の外では動かない prompt.ime.toggle", action: "prompt.ime.toggle", open: true },
    { name: "入力欄が閉じているときの prompt.submit", action: "prompt.submit", open: false },
  ])("$name は、入力欄で使うキーだとエラーのメッセージに出す", async ({ action, open }) => {
    const { controller, calls } = openFromMain();
    if (!open) controller.closePrompt();
    await controller.run(action);
    expect({ calls, notice: controller.snapshot().notice }).toEqual({
      calls: [],
      notice: { message: "入力欄で使うキーです", kind: "error" },
    });
  });
});

describe("質問と選択肢の画像を開く動作", () => {
  it("Normal の gi に割り当てられ、ヘルプの開く・戻るの節に並ぶ", () => {
    expect(defaultKeymap).toContainEqual({
      keys: "gi",
      context: "normal",
      to: { action: "question.image.open" },
    });
    const controller = new BufferController();
    const lines = helpLines(controller.entries(), controller.actions, []);
    const start = lines.findIndex((line) => line.kind === "heading" && line.text === "開く・戻る");
    const end = lines.findIndex((line, index) => index > start && line.kind === "heading");
    const texts = lines.slice(start + 1, end).map((line) => line.text);
    const link = texts.findIndex((text) => text.includes("link.open"));
    expect(texts[link + 1]).toBe(
      "g i  質問と選択肢の画像を開く  question.image.open  質問と選択肢の行",
    );
  });
});

it("（US-027）範囲選択で質問を解除しプレフィックスを替えると、通常操作の質問は選択中に実行しない", async () => {
  const controller = new BufferController({
    keymap: {
      load: async () => ({
        version: 1,
        leader: ",",
        entries: [{ context: "visual", keys: "<Leader>q", to: null }],
      }),
      save: vi.fn(),
      subscribe: () => () => {},
    },
  });
  const calls: string[] = [];
  controller.actions.register({
    ...action,
    run: () => {
      calls.push("質問");
    },
  });
  const stop = controller.start();
  await Promise.resolve();
  let visual = true;
  for (const key of [",", "q", ",", "q"]) {
    controller.receiveItemKey(new KeyboardEvent("keydown", { key }), "main", "conversation", {
      visual: () => visual,
      exitVisual: () => {
        visual = false;
      },
      builtin: () => false,
      escape: () => {},
      openField: () => false,
      editField: () => false,
      stepField: () => false,
      search: () => false,
      endSearch: () => {},
    });
    if (key === "q") visual = false;
  }
  expect(calls).toEqual(["質問"]);
  stop();
});

it.each([
  "map <Leader> open",
  "map 2n open",
  "map <Esc> open",
  "map <Space> open",
  "tmap <M-x> terminal.normal",
  "map Q <Leader>z",
])("新しい割り当てで使えない指定は理由を示して断る (%s)", async (command) => {
  const save = vi.fn();
  const controller = new BufferController({
    keymap: { load: async () => ({ version: 1, entries: [] }), save, subscribe: () => () => {} },
  });
  await controller.command(command);
  expect(controller.snapshot().notice).toEqual({
    kind: "error",
    message: `この場面では使えないキーです: ${command.endsWith("<Leader>z") ? "<Leader>z" : command.split(" ")[1]}`,
  });
  expect(save.mock.calls).toEqual([]);
});

it("補助平面の文字を一打として読む", () => {
  expect(eventKey(new KeyboardEvent("keydown", { key: "😀" }))).toBe("😀");
});

it("固定に割り当てた後で追従する既定の操作に置き換えた場合は後の操作だけを残す", () => {
  const current = resolveKeymap(defaultKeymap, [
    { context: "normal", keys: "<Space>m", to: { action: "back" } },
    { context: "normal", keys: "<Leader>m", to: { action: "tree.toggle" } },
  ]);
  expect(current.filter(({ keys }) => keys === "<Space>m")).toEqual([
    { context: "normal", keys: "<Space>m", to: { action: "tree.toggle" } },
  ]);
});
