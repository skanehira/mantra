import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Layout } from "../buffer/Layout";
import { BufferController, type PromptSpec } from "../buffer/controller";
import { fakeAnthy } from "./anthy.test-support";
import { createImeEngine } from "./engine";

afterEach(() => cleanup());

const missingMessage = "日本語入力の辞書が見つかりません。Mac に anthy-unicode を入れてください";

async function mount({
  dictionary = true,
  extra = {},
  keymap,
  loadFailures = 0,
}: {
  keymap?: NonNullable<ConstructorParameters<typeof BufferController>[0]>["keymap"];
  dictionary?: boolean;
  extra?: Partial<PromptSpec>;
  loadFailures?: number;
} = {}) {
  const anthy = fakeAnthy(
    {
      にほんご: ["日本語", "二本後"],
      かんじ: ["漢字", "感じ"],
      きょう: ["今日", "京", "強"],
      は: ["は", "葉"],
      きょうは: ["今日は"],
    },
    { きょうは: [3, 1] },
  );
  const notices: [string, string][] = [];
  const ime = createImeEngine({
    request: async (input) =>
      (input instanceof Request ? input.url : input.toString()) === "/api/ime/dictionary"
        ? dictionary
          ? new Response(new Uint8Array([1]))
          : Response.json(
              { error: { code: "ime_dictionary_missing", message: missingMessage } },
              { status: 404 },
            )
        : Response.json({ files: [] }),
    load: async () => {
      if (loadFailures > 0) {
        loadFailures -= 1;
        throw new Error("load failed");
      }
      return { port: anthy.port, learningFiles: () => [] };
    },
    notify: (message, kind) => notices.push([message, kind]),
    schedule: () => () => {},
  });
  const controller = new BufferController({ ime, keymap });
  const submit = vi.fn();
  const interrupt = vi.fn();
  controller.openPrompt({
    label: "指示",
    target: "会話",
    verb: "送る",
    initialText: "",
    submit,
    interrupt,
    close: vi.fn(),
    ...extra,
  });
  const result = await act(async () =>
    render(
      <StrictMode>
        <Layout controller={controller} main={<div>会話</div>} />
      </StrictMode>,
    ),
  );
  const view = EditorView.findFromDOM(result.container.querySelector<HTMLElement>(".cm-editor")!)!;
  const press = async (key: string, init: Partial<KeyboardEventInit> = {}) => {
    const shiftKey = init.shiftKey ?? /^[A-Z!?]$/.test(key);
    await act(async () => {
      if (init.ctrlKey) fireEvent.keyDown(view.contentDOM, { key: "Control", ctrlKey: true });
      if (shiftKey) fireEvent.keyDown(view.contentDOM, { key: "Shift", ...init, shiftKey });
      fireEvent.keyDown(view.contentDOM, { key, ...init, shiftKey });
    });
  };
  const typeKeys = async (text: string) => {
    for (const char of text) await press(char);
  };
  const statusLine = () =>
    screen
      .getAllByRole("status")
      .find((element) => element.getAttribute("aria-label") !== "入力モード")!;
  const badge = () => within(statusLine()).getByText(/^(NORMAL|INSERT|REPLACE)/).textContent;
  const modeLabel = () => screen.queryByLabelText("入力モード");
  const preedit = () => view.dom.querySelector(".cm-ime-preedit")?.textContent ?? "";
  const focus = () => view.dom.querySelector(".cm-ime-focus")?.textContent ?? "";
  return {
    controller,
    view,
    notices,
    submit,
    interrupt,
    press,
    typeKeys,
    badge,
    modeLabel,
    preedit,
    focus,
  };
}

describe("日本語入力のオンとオフ", () => {
  it("Ctrl+j で入力モードの札に「あ」を出し、ステータス行のモードの札は「INSERT」のままにし、もう一度押すと「直」を出し、Normal モードへ移ると「NORMAL」に戻す", async () => {
    const { press, badge, modeLabel } = await mount();
    expect(badge()).toBe("INSERT");
    expect(modeLabel()).toBeNull();
    await press("j", { ctrlKey: true });
    expect({ badge: badge(), label: modeLabel()?.textContent }).toEqual({
      badge: "INSERT",
      label: "あ",
    });
    await press("j", { ctrlKey: true });
    expect({ badge: badge(), label: modeLabel()?.textContent }).toEqual({
      badge: "INSERT",
      label: "直",
    });
    await press("Escape");
    expect(badge()).toBe("NORMAL");
    expect(modeLabel()).toBeNull();
  });

  it("未確定の文字があるときに Ctrl+j でオフにすると、先に確定してからオフになる", async () => {
    const { view, press, typeKeys, modeLabel } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("ka");
    await press("j", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe("か");
    expect(modeLabel()?.textContent).toBe("直");
  });

  it("Normal モードの Ctrl+j では、日本語入力をオンにしない", async () => {
    const { press } = await mount();
    await press("Escape");
    await press("j", { ctrlKey: true });
    await press("i");
    expect(screen.getByText(/^Esc Normal へ/).textContent).toBe(
      "Esc Normal へ　Ctrl+Enter 送る　Ctrl+j 日本語入力",
    );
  });

  it("Replace モードの Ctrl+j では、日本語入力をオンにしない", async () => {
    const { press, badge } = await mount();
    await press("Escape");
    await press("R");
    await press("j", { ctrlKey: true });
    expect(badge()).toBe("REPLACE");
    await press("Escape");
    await press("i");
    expect(screen.getByText(/^Esc Normal へ/).textContent).toBe(
      "Esc Normal へ　Ctrl+Enter 送る　Ctrl+j 日本語入力",
    );
  });

  it("下の段の案内を、オフでは「Ctrl+j 日本語入力」、オンでは「Ctrl+j 日本語入力を止める」にする", async () => {
    const { press } = await mount();
    const hint = () => screen.getByText(/^Esc Normal へ/).textContent;
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　Ctrl+j 日本語入力");
    await press("j", { ctrlKey: true });
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　Ctrl+j 日本語入力を止める");
  });

  it("Esc を日本語入力の切り替えに割り当てると、オフでも Normal へ戻るとは案内しない", async () => {
    const { press, modeLabel } = await mount({
      keymap: {
        load: async () => ({
          version: 1,
          entries: [
            { context: "prompt-ime", keys: "<C-j>", to: null },
            { context: "prompt-ime", keys: "<Esc>", to: { action: "prompt.ime.toggle" } },
          ],
        }),
        save: vi.fn(),
        subscribe: () => () => {},
      },
    });
    expect(screen.getByText(/Esc 日本語入力/).textContent).toBe("Ctrl+Enter 送る　Esc 日本語入力");
    await press("Escape");
    expect(modeLabel()?.textContent).toBe("あ");
    expect(screen.getByText(/Esc 日本語入力/).textContent).toBe(
      "Ctrl+Enter 送る　Esc 日本語入力を止める",
    );
  });

  it("日本語入力中は / を補完の開始文字として案内せず、候補選択中は Esc の案内も外す", async () => {
    const { press, typeKeys, badge } = await mount({
      extra: {
        completion: {
          sources: [
            {
              char: "/",
              anywhere: false,
              name: "スキル",
              query: () => ({ kind: "items", items: [] }),
            },
          ],
          subscribe: () => () => {},
        },
      },
    });
    const hint = () => screen.getByText(/Ctrl\+j 日本語入力/).textContent;
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　/ スキル　Ctrl+j 日本語入力");
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　Ctrl+j 日本語入力を止める");
    await press("n", { ctrlKey: true });
    expect(hint()).toBe("Ctrl+Enter 送る　Ctrl+j 日本語入力を止める");
    await press("Escape");
    expect(badge()).toBe("INSERT");
    expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　Ctrl+j 日本語入力を止める");
  });

  it("辞書が無ければエラーのお知らせを出してオフに戻し、カーソルの右上の札を「直」に替え、未確定の文字を読みのまま確定する", async () => {
    const { view, notices, badge, modeLabel } = await mount({ dictionary: false });
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "j", ctrlKey: true });
      fireEvent.keyDown(view.contentDOM, { key: "k" });
      fireEvent.keyDown(view.contentDOM, { key: "a" });
    });
    expect(notices).toEqual([[missingMessage, "error"]]);
    expect(badge()).toBe("INSERT");
    expect(modeLabel()?.textContent).toBe("直");
    expect(view.state.doc.toString()).toBe("か");
  });
});

const nextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

const labelStyle = (element: HTMLElement) => ({
  left: element.style.left,
  top: element.style.top,
  visibility: element.style.visibility,
});

function stubModeLabelGeometry(view: EditorView) {
  const frame = view.dom.parentElement!.parentElement!;
  let cursor = new DOMRect(130, 640, 8, 18);
  let frameRect = new DOMRect(100, 600, 800, 200);
  let frameWidth = 798;
  let frameHeight = 198;
  const spies = [
    vi.spyOn(EditorView.prototype, "coordsAtPos").mockImplementation(() => cursor),
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this === frame) return frameRect;
      if (this.getAttribute("aria-label") === "入力モード") return new DOMRect(0, 0, 20, 16);
      return new DOMRect(0, 0, 0, 0);
    }),
    vi.spyOn(Element.prototype, "clientTop", "get").mockImplementation(function (this: Element) {
      return this === frame ? 1 : 0;
    }),
    vi.spyOn(Element.prototype, "clientLeft", "get").mockImplementation(function (this: Element) {
      return this === frame ? 1 : 0;
    }),
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this === frame ? frameWidth : 0;
    }),
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this === frame ? frameHeight : 0;
    }),
  ];
  onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
  return {
    frame,
    moveCursor(rect: DOMRect) {
      cursor = rect;
    },
    resizeFrame(rect: DOMRect, width: number, height: number) {
      frameRect = rect;
      frameWidth = width;
      frameHeight = height;
    },
  };
}

describe("入力モードの札", () => {
  it("入力モードの札は 1 秒たつと消え、出ているあいだにモードを切り替えると新しい文字に替わって 1 秒を測り直し、Normal モードへ移るとすぐ消える", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { press, badge, modeLabel } = await mount();
    await press("j", { ctrlKey: true });
    expect(modeLabel()?.textContent).toBe("あ");
    await act(async () => {
      vi.advanceTimersByTime(999);
    });
    expect(modeLabel()?.textContent).toBe("あ");
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(modeLabel()).toBeNull();

    await press("j", { ctrlKey: true });
    expect(modeLabel()?.textContent).toBe("直");
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await press("j", { ctrlKey: true });
    expect(modeLabel()?.textContent).toBe("あ");
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(modeLabel()?.textContent).toBe("あ");
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(modeLabel()).toBeNull();

    await press("j", { ctrlKey: true });
    expect(modeLabel()?.textContent).toBe("直");
    await press("Escape");
    expect(modeLabel()).toBeNull();
    expect(badge()).toBe("NORMAL");
    await press("i");
    expect(modeLabel()).toBeNull();
    expect(badge()).toBe("INSERT");
  });

  it("Normal モードのあいだに辞書の読み込みに失敗してオフに戻っても、入力モードの札を出さない", async () => {
    const { view, notices, badge, modeLabel } = await mount({ dictionary: false });
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "j", ctrlKey: true });
      fireEvent.keyDown(view.contentDOM, { key: "Escape" });
    });
    expect(notices).toEqual([[missingMessage, "error"]]);
    expect(badge()).toBe("NORMAL");
    expect(modeLabel()).toBeNull();
  });

  it.each([
    {
      name: "カーソルが入力欄の右端に近いときはカーソルの左に出る",
      cursor: new DOMRect(880, 640, 8, 18),
      expected: { left: "755px", top: "19px", visibility: "visible", inside: true },
    },
    {
      name: "カーソルが入力欄の上端に近いときはカーソルの下に出る",
      cursor: new DOMRect(130, 603, 8, 18),
      expected: { left: "41px", top: "24px", visibility: "visible", inside: true },
    },
  ])(
    "入力モードの札は、カーソルが入力欄の端に近いときも枠の中に収まり、$name",
    async ({ cursor, expected }) => {
      const { view, press, modeLabel } = await mount();
      const geometry = stubModeLabelGeometry(view);
      geometry.moveCursor(cursor);
      await press("j", { ctrlKey: true });
      await nextFrame();
      const label = modeLabel()!;
      const left = Number.parseFloat(label.style.left);
      const top = Number.parseFloat(label.style.top);
      expect({
        ...labelStyle(label),
        inside: left >= 4 && top >= 4 && left + 20 <= 798 - 4 && top + 16 <= 198 - 4,
      }).toEqual(expected);
    },
  );

  it("入力モードの札が出ているあいだにカーソルや未確定の文字の位置が動くと、札をその位置に合わせて置き直す", async () => {
    const { view, press, typeKeys, modeLabel } = await mount({ extra: { initialText: "abc" } });
    const geometry = stubModeLabelGeometry(view);
    geometry.moveCursor(new DOMRect(230, 640, 8, 18));
    await press("j", { ctrlKey: true });
    await nextFrame();
    expect(labelStyle(modeLabel()!)).toEqual({ left: "141px", top: "19px", visibility: "visible" });
    geometry.moveCursor(new DOMRect(180, 640, 8, 18));
    act(() => view.dispatch({ selection: { anchor: 1 } }));
    await nextFrame();
    expect(labelStyle(modeLabel()!)).toEqual({ left: "91px", top: "19px", visibility: "visible" });
    geometry.moveCursor(new DOMRect(120, 640, 8, 18));
    await typeKeys("k");
    await nextFrame();
    expect(labelStyle(modeLabel()!)).toEqual({ left: "31px", top: "19px", visibility: "visible" });
  });

  it("入力モードの札が出ているあいだにスクロールや入力欄の大きさが変わると、札をその位置に合わせて置き直す", async () => {
    const observed: [Element, ResizeObserverCallback, { disconnected: boolean }][] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        readonly callback: ResizeObserverCallback;
        disconnected = false;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(target: Element) {
          observed.push([target, this.callback, this]);
        }
        unobserve() {}
        disconnect() {
          this.disconnected = true;
        }
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { view, press, modeLabel } = await mount();
    const geometry = stubModeLabelGeometry(view);
    await press("j", { ctrlKey: true });
    await nextFrame();
    expect(labelStyle(modeLabel()!)).toEqual({ left: "41px", top: "19px", visibility: "visible" });
    geometry.moveCursor(new DOMRect(200, 640, 8, 18));
    fireEvent.scroll(view.scrollDOM);
    await nextFrame();
    expect(labelStyle(modeLabel()!)).toEqual({ left: "111px", top: "19px", visibility: "visible" });
    geometry.moveCursor(new DOMRect(130, 640, 8, 18));
    geometry.resizeFrame(new DOMRect(100, 600, 100, 200), 50, 198);
    act(() => {
      observed
        .filter(([target, , observer]) => target === geometry.frame && !observer.disconnected)
        .forEach(([, callback]) => callback([], {} as ResizeObserver));
    });
    await nextFrame();
    expect(labelStyle(modeLabel()!)).toEqual({ left: "5px", top: "19px", visibility: "visible" });
  });
});

describe("未確定の文字", () => {
  it("ローマ字はかなにして下線つきで出し、確定するまで本文にも書きかけにも入れない", async () => {
    const { controller, view, press, typeKeys, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("nihongo");
    expect(preedit()).toBe("にほんご");
    expect(view.state.doc.toString()).toBe("");
    expect(controller.promptText()).toBe("");
    await press(" ");
    await press("Enter");
    expect(view.state.doc.toString()).toBe("日本語");
    expect(controller.promptText()).toBe("日本語");
    expect(preedit()).toBe("");
  });

  it("; で入力モードの札を「A」にして打った文字をそのまま未確定の文字に入れ、もう一度押すと「あ」に戻す", async () => {
    const { press, typeKeys, badge, modeLabel, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await press(";");
    expect({ badge: badge(), label: modeLabel()?.textContent }).toEqual({
      badge: "INSERT",
      label: "A",
    });
    await typeKeys("README");
    expect(preedit()).toBe("README");
    await press(";");
    expect({ badge: badge(), label: modeLabel()?.textContent }).toEqual({
      badge: "INSERT",
      label: "あ",
    });
  });

  it("ASCII モードで文字を打たずに Ctrl+j でオフにし、もう一度オンにすると、かなの入力に戻る", async () => {
    const { press, typeKeys, modeLabel, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await press(";");
    expect(modeLabel()?.textContent).toBe("A");
    await press("j", { ctrlKey: true });
    expect(modeLabel()?.textContent).toBe("直");
    await press("j", { ctrlKey: true });
    expect(modeLabel()?.textContent).toBe("あ");
    await typeKeys("ka");
    expect(preedit()).toBe("か");
  });

  it("ASCII モードのまま辞書の読み込みに失敗してオフに戻り、もう一度オンにすると、かなの入力に戻る", async () => {
    const { view, press, typeKeys, modeLabel, preedit } = await mount({ loadFailures: 1 });
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "Control", ctrlKey: true });
      fireEvent.keyDown(view.contentDOM, { key: "j", ctrlKey: true });
      fireEvent.keyDown(view.contentDOM, { key: ";" });
    });
    expect(modeLabel()?.textContent).toBe("直");
    await press("j", { ctrlKey: true });
    expect(modeLabel()?.textContent).toBe("あ");
    await typeKeys("ka");
    expect(preedit()).toBe("か");
  });

  it("ASCII モードのあいだは Esc で Normal モードへ移って Insert に戻っても、ASCII モードのまま", async () => {
    const { press, typeKeys, badge, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await press(";");
    await press("Escape");
    expect(badge()).toBe("NORMAL");
    await press("i");
    await typeKeys("ab");
    expect(preedit()).toBe("ab");
  });

  it("読みを打つと候補のウィンドウに自動の候補を並べ、Ctrl+n で選んだ番号を下の段に出す", async () => {
    const { press, typeKeys } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    const window = screen.getByRole("listbox", { name: "日本語入力の候補" });
    expect(
      within(window)
        .getAllByRole("option")
        .map((row) => row.textContent),
    ).toEqual(["1漢字", "2感じ"]);
    expect(screen.getByText("2 件").parentElement?.textContent).toBe("2 件↓ ↑ 選ぶ　Enter 確定");
    await press("n", { ctrlKey: true });
    expect(screen.getByText("1 / 2").parentElement?.textContent).toBe("1 / 2↓ ↑ 選ぶ　Enter 確定");
  });

  it("候補のウィンドウは未確定の文字の行のすぐ上に枠線の幅を引いた位置で出て、本文をスクロールすると動いた行に合わせて置き直す", async () => {
    const { view, press, typeKeys } = await mount();
    const frame = view.dom.parentElement!.parentElement!;
    const line = { top: 700 };
    vi.stubGlobal("innerHeight", 768);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const spies = [
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
        this: Element,
      ) {
        if (this === frame) return new DOMRect(100, 600, 800, 200);
        if (this === view.scrollDOM) return new DOMRect(100, 640, 800, 140);
        if (this.classList.contains("cm-ime-preedit")) return new DOMRect(130, line.top, 40, 18);
        return new DOMRect(0, 0, 0, 0);
      }),
      vi.spyOn(HTMLElement.prototype, "clientTop", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return this === frame ? 1 : 0;
      }),
      vi.spyOn(HTMLElement.prototype, "clientLeft", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return this === frame ? 1 : 0;
      }),
    ];
    onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
    const placed = () => {
      const { top, bottom, left, width, visibility } = screen.getByLabelText(
        "日本語入力の候補のウィンドウ",
      ).style;
      return { top, bottom, left, width, visibility };
    };
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    await nextFrame();
    const first = placed();
    line.top = 660;
    fireEvent.scroll(view.scrollDOM);
    await nextFrame();
    expect({ first, moved: placed() }).toEqual({
      first: { top: "", bottom: "99px", left: "29px", width: "640px", visibility: "visible" },
      moved: { top: "", bottom: "139px", left: "29px", width: "640px", visibility: "visible" },
    });
  });
});

describe("本文の先頭の /", () => {
  const skillCompletion: NonNullable<PromptSpec["completion"]> = {
    sources: [
      {
        char: "/",
        anywhere: false,
        name: "スキル",
        query: () => ({
          kind: "items",
          items: [
            {
              insert: "/harness:dev-feat-spec",
              label: "/harness:dev-feat-spec",
              description: "",
            },
          ],
        }),
      },
    ],
    subscribe: () => () => {},
  };

  it("日本語入力がオンのとき、本文の先頭で / を打つと本文に / が入って補完のウィンドウが出る", async () => {
    const { view, press, preedit, badge, modeLabel } = await mount({
      extra: { completion: skillCompletion },
    });
    await press("j", { ctrlKey: true });
    await press("/");
    expect({
      doc: view.state.doc.toString(),
      preedit: preedit(),
      badge: badge(),
      label: modeLabel()?.textContent,
    }).toEqual({ doc: "/", preedit: "", badge: "INSERT", label: "あ" });
    expect(
      within(screen.getByRole("listbox", { name: "補完の候補の一覧" }))
        .getAllByRole("option")
        .map((row) => row.firstElementChild?.textContent),
    ).toEqual(["/harness:dev-feat-spec"]);
  });

  it.each([
    {
      name: "2 行目の先頭",
      initialText: "a\nb",
      select: (view: EditorView) => view.dispatch({ selection: { anchor: 2 } }),
    },
    {
      name: "文字を選んでいるとき",
      initialText: "ab",
      select: (view: EditorView) => view.dispatch({ selection: { anchor: 1, head: 0 } }),
    },
    {
      name: "カーソルが複数のとき",
      initialText: "ab",
      select: (view: EditorView) =>
        view.dispatch({
          selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2)]),
        }),
    },
  ])(
    "日本語入力がオンのとき、/ を打つと未確定の文字に ・ が入る ($name)",
    async ({ initialText, select }) => {
      const { view, press, preedit, badge, modeLabel } = await mount({
        extra: { initialText },
      });
      act(() => select(view));
      await press("j", { ctrlKey: true });
      await press("/");
      expect({
        doc: view.state.doc.toString(),
        preedit: preedit(),
        badge: badge(),
        label: modeLabel()?.textContent,
      }).toEqual({ doc: initialText, preedit: "・", badge: "INSERT", label: "あ" });
    },
  );

  it("日本語入力がオンでも ASCII モードでは本文の先頭の / を未確定の文字に入れる", async () => {
    const { view, press, preedit, badge, modeLabel } = await mount();
    await press("j", { ctrlKey: true });
    await press(";");
    await press("/");
    expect({
      doc: view.state.doc.toString(),
      preedit: preedit(),
      badge: badge(),
      label: modeLabel()?.textContent,
    }).toEqual({ doc: "", preedit: "/", badge: "INSERT", label: "A" });
    await press("Enter");
    expect(view.state.doc.toString()).toBe("/");
  });

  it("日本語入力がオンのとき、z/ で打った ・ や貼り付けた ・ は本文の先頭でも / に置き換えない", async () => {
    const typed = await mount();
    await typed.press("j", { ctrlKey: true });
    await typed.typeKeys("z");
    await typed.press("/");
    expect({ doc: typed.view.state.doc.toString(), preedit: typed.preedit() }).toEqual({
      doc: "",
      preedit: "・",
    });
    await typed.press("Enter");
    expect(typed.view.state.doc.toString()).toBe("・");

    const pasted = await mount();
    await pasted.press("j", { ctrlKey: true });
    fireEvent.paste(pasted.view.contentDOM, {
      clipboardData: { files: [], getData: () => "・" },
    });
    expect(pasted.view.state.doc.toString()).toBe("・");
  });

  const filteringCompletion: NonNullable<PromptSpec["completion"]> = {
    sources: [
      {
        char: "/",
        anywhere: false,
        name: "スキル",
        query: (term) => ({
          kind: "items",
          items: ["/dev-spec", "/dev-2", "/harness:other"]
            .filter((label) => label.slice(1).startsWith(term))
            .map((label) => ({ insert: label, label, description: "" })),
        }),
      },
    ],
    subscribe: () => () => {},
  };

  it("日本語入力がオンのとき、本文の先頭で / を打って続けて dev-2 と打つと、/dev-2 がそのまま本文に入り、補完のウィンドウが打った文字で絞り込まれる。未確定の文字は出ず、入力モードの札も出し直さない", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { view, press, typeKeys, preedit, badge, modeLabel } = await mount({
      extra: { completion: filteringCompletion },
    });
    const options = () =>
      within(screen.getByRole("listbox", { name: "補完の候補の一覧" }))
        .getAllByRole("option")
        .map((row) => row.firstElementChild?.textContent);
    await press("j", { ctrlKey: true });
    expect(modeLabel()?.textContent).toBe("あ");
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await typeKeys("/dev");
    expect({
      doc: view.state.doc.toString(),
      preedit: preedit(),
      badge: badge(),
      label: modeLabel()?.textContent,
      options: options(),
    }).toEqual({
      doc: "/dev",
      preedit: "",
      badge: "INSERT",
      label: "あ",
      options: ["/dev-spec", "/dev-2"],
    });
    await typeKeys("-2");
    expect({
      doc: view.state.doc.toString(),
      preedit: preedit(),
      label: modeLabel()?.textContent,
      options: options(),
    }).toEqual({
      doc: "/dev-2",
      preedit: "",
      label: "あ",
      options: ["/dev-2"],
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(modeLabel()).toBeNull();
  });

  it("本文の先頭の / のあとにスキル名を打っているあいだは、Space を打つまで打った文字がそのまま本文に入り、Space を打ったあとに ka と打つと未確定の文字に「か」が出る", async () => {
    const { view, press, typeKeys, preedit } = await mount({
      extra: { completion: skillCompletion },
    });
    await press("j", { ctrlKey: true });
    await typeKeys("/dev");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/dev",
      preedit: "",
    });
    let passed = false;
    await act(async () => {
      passed = fireEvent.keyDown(view.contentDOM, { key: " " });
    });
    expect(passed).toBe(true);
    act(() => {
      const head = view.state.selection.main.head;
      view.dispatch({ changes: { from: head, insert: " " }, selection: { anchor: head + 1 } });
    });
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/dev ",
      preedit: "",
    });
    await typeKeys("ka");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/dev ",
      preedit: "か",
    });
  });

  it("本文の先頭の / の語の中で改行を打つと、次の行では日本語入力に戻る", async () => {
    const { view, press, typeKeys, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("/dev");
    await press("Enter");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/dev\n",
      preedit: "",
    });
    await typeKeys("ka");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/dev\n",
      preedit: "か",
    });
  });

  it.each(["Enter", "Tab"])(
    "本文の先頭の / のあとにスキル名を打っているときに %s で補完の候補を入れると、入れたスキル名の後ろの空白のあとは日本語入力に戻る",
    async (key) => {
      const { view, press, typeKeys, preedit } = await mount({
        extra: { completion: skillCompletion },
      });
      await press("j", { ctrlKey: true });
      await typeKeys("/dev");
      await press(key);
      expect({
        doc: view.state.doc.toString(),
        cursor: view.state.selection.main.head,
      }).toEqual({ doc: "/harness:dev-feat-spec ", cursor: 23 });
      await typeKeys("ka");
      expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
        doc: "/harness:dev-feat-spec ",
        preedit: "か",
      });
    },
  );

  it.each([
    { name: "2 行目の先頭", initialText: "/dev\nx", head: 5 },
    { name: "文中", initialText: "foo bar", head: 4 },
    { name: "カーソルが空白の後ろにあるとき", initialText: "/dev ", head: 5 },
    { name: "先頭の / の前", initialText: "/dev", head: 0 },
  ])(
    "日本語入力がオンのとき、本文の先頭の / の語の外 ($name) で英字を打つと、今までどおり未確定の文字にかなが出る",
    async ({ initialText, head }) => {
      const { view, press, typeKeys, preedit, badge, modeLabel } = await mount({
        extra: { initialText },
      });
      act(() => view.dispatch({ selection: { anchor: head } }));
      await press("j", { ctrlKey: true });
      await typeKeys("ka");
      expect({
        doc: view.state.doc.toString(),
        preedit: preedit(),
        badge: badge(),
        label: modeLabel()?.textContent,
      }).toEqual({
        doc: initialText,
        preedit: "か",
        badge: "INSERT",
        label: "あ",
      });
    },
  );

  it.each([
    {
      name: "文字を選んでいるとき",
      select: (view: EditorView) => view.dispatch({ selection: { anchor: 1, head: 3 } }),
    },
    {
      name: "カーソルが複数のとき",
      select: (view: EditorView) =>
        view.dispatch({
          selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(4)]),
        }),
    },
  ])(
    "本文の先頭の / の語の中で $name に英字を打つと、未確定の文字にかなが入る",
    async ({ select }) => {
      const { view, press, typeKeys, preedit } = await mount({ extra: { initialText: "/dev" } });
      act(() => select(view));
      await press("j", { ctrlKey: true });
      await typeKeys("ka");
      expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
        doc: "/dev",
        preedit: "か",
      });
    },
  );

  it("ASCII モードでは本文の先頭の / の語の中でも英字を未確定の文字に入れる", async () => {
    const { view, press, typeKeys, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await press("/");
    await press(";");
    await typeKeys("d");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/",
      preedit: "d",
    });
  });

  it("本文の先頭の / の語の中でも、未確定の文字があるときは印字できる文字を未確定の文字に足す", async () => {
    const { view, press, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await press("/");
    await press(";");
    await press("a");
    await press(";");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/",
      preedit: "a",
    });
    await press("d");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/",
      preedit: "ad",
    });
  });

  it("本文の先頭の / を Backspace で消したあとに英字を打つと、未確定の文字にかなが出る", async () => {
    const { view, press, typeKeys, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await press("/");
    await press("Backspace");
    expect(view.state.doc.toString()).toBe("");
    await typeKeys("ka");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "",
      preedit: "か",
    });
  });

  it("本文の先頭の / の語の中では、/ を打って始めた場合に限らず、貼り付けた / で始まる語でも印字できる文字がそのまま本文に入る", async () => {
    const { view, press, typeKeys, preedit } = await mount();
    await press("j", { ctrlKey: true });
    fireEvent.paste(view.contentDOM, {
      clipboardData: { files: [], getData: () => "/dev" },
    });
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/dev",
      preedit: "",
    });
    await typeKeys("-2");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/dev-2",
      preedit: "",
    });
  });

  it("本文の先頭の / の語の中で Normal モードへ移って Insert に戻ると、カーソルが語の中にあるあいだは印字できる文字がそのまま本文に入る", async () => {
    const { view, press, typeKeys, preedit, badge } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("/dev");
    await press("Escape");
    expect(badge()).toBe("NORMAL");
    await press("a");
    expect(badge()).toBe("INSERT");
    await typeKeys("x");
    expect({ doc: view.state.doc.toString(), preedit: preedit() }).toEqual({
      doc: "/devx",
      preedit: "",
    });
  });

  it("本文の先頭の / で始まる語を除き、大文字で始めて打った英字は、かなにならずにそのまま未確定の文字に入る", async () => {
    const outside = await mount();
    await outside.press("j", { ctrlKey: true });
    await outside.typeKeys("README");
    expect({ doc: outside.view.state.doc.toString(), preedit: outside.preedit() }).toEqual({
      doc: "",
      preedit: "README",
    });

    const inside = await mount();
    await inside.press("j", { ctrlKey: true });
    await inside.typeKeys("/Dev");
    expect({ doc: inside.view.state.doc.toString(), preedit: inside.preedit() }).toEqual({
      doc: "/Dev",
      preedit: "",
    });
  });
});

describe("日本語入力のキー", () => {
  const ctrl = (key: string): [string, Partial<KeyboardEventInit>] => [key, { ctrlKey: true }];
  const space: [string] = [" "];
  it.each([
    {
      name: "変換中の Ctrl+g は読みに戻す",
      reading: "kanji",
      keys: [space, ctrl("g")],
      shown: { doc: "", preedit: "かんじ", focus: "", badge: "INSERT", ime: "on" },
    },
    {
      name: "変換中の Ctrl+p は前の候補を選ぶ",
      reading: "kanji",
      keys: [space, space, ctrl("p")],
      shown: { doc: "", preedit: "漢字", focus: "漢字", badge: "INSERT", ime: "on" },
    },
    {
      name: "自動の候補を選んでいるときの Esc は未確定の文字を捨て、Insert に残る",
      reading: "kanji",
      keys: [ctrl("n"), ["Escape"]],
      shown: { doc: "", preedit: "", focus: "", badge: "INSERT", ime: "on" },
    },
    {
      name: "Ctrl+f は注目する文節を右へ移す",
      reading: "kyouha",
      keys: [space, ctrl("f")],
      shown: { doc: "", preedit: "今日は", focus: "は", badge: "INSERT", ime: "on" },
    },
    {
      name: "Ctrl+b は注目する文節を左へ移す",
      reading: "kyouha",
      keys: [space, ctrl("f"), ctrl("b")],
      shown: { doc: "", preedit: "今日は", focus: "今日", badge: "INSERT", ime: "on" },
    },
    {
      name: "→ は注目する文節を右へ移す",
      reading: "kyouha",
      keys: [space, ["ArrowRight"]],
      shown: { doc: "", preedit: "今日は", focus: "は", badge: "INSERT", ime: "on" },
    },
    {
      name: "← は注目する文節を左へ移す",
      reading: "kyouha",
      keys: [space, ["ArrowRight"], ["ArrowLeft"]],
      shown: { doc: "", preedit: "今日は", focus: "今日", badge: "INSERT", ime: "on" },
    },
    {
      name: "右端の文節で → を押してもそれ以上動かず、確定しない",
      reading: "kyouha",
      keys: [space, ["ArrowRight"], ["ArrowRight"]],
      shown: { doc: "", preedit: "今日は", focus: "は", badge: "INSERT", ime: "on" },
    },
    {
      name: "左端の文節で ← を押してもそれ以上動かず、確定しない",
      reading: "kyouha",
      keys: [space, ["ArrowLeft"]],
      shown: { doc: "", preedit: "今日は", focus: "今日", badge: "INSERT", ime: "on" },
    },
    {
      name: "1 文節の変換中に → / ← を押しても文節は動かず、確定しない",
      reading: "kyouha",
      keys: [space, ctrl("o"), ["ArrowRight"], ["ArrowLeft"]],
      shown: { doc: "", preedit: "今日は", focus: "今日は", badge: "INSERT", ime: "on" },
    },
    {
      name: "Ctrl+o は注目する文節を伸ばす",
      reading: "kyouha",
      keys: [space, ctrl("o")],
      shown: { doc: "", preedit: "今日は", focus: "今日は", badge: "INSERT", ime: "on" },
    },
    {
      name: "Ctrl+i は注目する文節を縮める",
      reading: "kyouha",
      keys: [space, ctrl("o"), ctrl("i")],
      shown: { doc: "", preedit: "今日は", focus: "今日", badge: "INSERT", ime: "on" },
    },
    {
      name: "F7 はカタカナで確定する",
      reading: "nihongo",
      keys: [["F7"]],
      shown: { doc: "ニホンゴ", preedit: "", focus: "", badge: "INSERT", ime: "on" },
    },
    {
      name: "F10 は打ったローマ字のまま確定する",
      reading: "nihongo",
      keys: [["F10"]],
      shown: { doc: "nihongo", preedit: "", focus: "", badge: "INSERT", ime: "on" },
    },
    {
      name: "Backspace は読みの末尾を 1 文字消す",
      reading: "kyou",
      keys: [["Backspace"]],
      shown: { doc: "", preedit: "きょ", focus: "", badge: "INSERT", ime: "on" },
    },
    {
      name: "Ctrl+h は読みの末尾を 1 文字消す",
      reading: "kyou",
      keys: [ctrl("h")],
      shown: { doc: "", preedit: "きょ", focus: "", badge: "INSERT", ime: "on" },
    },
    {
      name: "Ctrl+w は未確定の文字をすべて捨て、この Insert で入れた本文は消さない",
      reading: "ka",
      keys: [["Enter"], ["k"], ["y"], ["o"], ["u"], ctrl("w")],
      shown: { doc: "か", preedit: "", focus: "", badge: "INSERT", ime: "on" },
    },
    {
      name: "Ctrl+u は未確定の文字をすべて捨て、この Insert で入れた本文は消さない",
      reading: "ka",
      keys: [["Enter"], ["k"], ["y"], ["o"], ["u"], ctrl("u")],
      shown: { doc: "か", preedit: "", focus: "", badge: "INSERT", ime: "on" },
    },
  ] satisfies {
    name: string;
    reading: string;
    keys: ([string] | [string, Partial<KeyboardEventInit>])[];
    shown: { doc: string; preedit: string; focus: string; badge: string; ime: string };
  }[])("$name", async ({ reading, keys, shown }) => {
    const { controller, view, press, typeKeys, badge, preedit, focus } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys(reading);
    for (const [key, init] of keys) await press(key, init);
    expect({
      doc: view.state.doc.toString(),
      preedit: preedit(),
      focus: focus(),
      badge: badge(),
      ime: controller.snapshot().ime,
    }).toEqual(shown);
  });

  it("変換中に → / ← で文節を移すと、候補のウィンドウは閉じていれば開かず、開いていればその文節の候補に替わる", async () => {
    const { press, typeKeys, preedit, focus } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("kyouha");
    await press(" ");
    await press("ArrowRight");
    expect(screen.queryByRole("listbox", { name: "日本語入力の候補" })).toBeNull();
    expect({ preedit: preedit(), focus: focus() }).toEqual({ preedit: "今日は", focus: "は" });
    await press(" ");
    expect(screen.getByText("2 / 2").parentElement?.textContent).toBe(
      "2 / 2Space ↓ 次　↑ 前　Enter 確定",
    );
    await press("ArrowLeft");
    expect(screen.getByText("1 / 3").parentElement?.textContent).toBe(
      "1 / 3Space ↓ 次　↑ 前　Enter 確定",
    );
    expect({ preedit: preedit(), focus: focus() }).toEqual({ preedit: "今日葉", focus: "今日" });
  });

  it("読みの入力中に ← / → を押すと、未確定の文字を確定してからカーソルを動かす", async () => {
    const left = await mount({ extra: { initialText: "ab" } });
    act(() => left.view.dispatch({ selection: { anchor: 2 } }));
    await left.press("j", { ctrlKey: true });
    await left.typeKeys("ka");
    await left.press("ArrowLeft");
    expect({
      doc: left.view.state.doc.toString(),
      head: left.view.state.selection.main.head,
      preedit: left.preedit(),
    }).toEqual({ doc: "abか", head: 2, preedit: "" });

    const right = await mount({ extra: { initialText: "xy" } });
    act(() => right.view.dispatch({ selection: { anchor: 1 } }));
    await right.press("j", { ctrlKey: true });
    await right.typeKeys("ka");
    await right.press("ArrowRight");
    expect({
      doc: right.view.state.doc.toString(),
      head: right.view.state.selection.main.head,
      preedit: right.preedit(),
    }).toEqual({ doc: "xかy", head: 3, preedit: "" });
  });

  it("自動の候補が出ている読みの入力中に ← / → を押すと、選んだ候補を含めて確定してからカーソルを動かす", async () => {
    const { view, press, typeKeys, preedit } = await mount({ extra: { initialText: "xy" } });
    act(() => view.dispatch({ selection: { anchor: 1 } }));
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    expect(screen.getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
    await press("ArrowRight");
    expect({
      doc: view.state.doc.toString(),
      head: view.state.selection.main.head,
      preedit: preedit(),
      window: screen.queryByRole("listbox", { name: "日本語入力の候補" }) !== null,
    }).toEqual({ doc: "xかんじy", head: 5, preedit: "", window: false });

    await typeKeys("kanji");
    await press("2");
    await press("ArrowLeft");
    expect({
      doc: view.state.doc.toString(),
      head: view.state.selection.main.head,
      preedit: preedit(),
      window: screen.queryByRole("listbox", { name: "日本語入力の候補" }) !== null,
    }).toEqual({ doc: "xかんじy感じ", head: 6, preedit: "", window: false });
  });
});

describe("候補を ↓ / ↑ と番号で選ぶ", () => {
  it("自動の候補が出ているときに ↓ / ↑ を押すと、読みのままの位置も含めて前 / 次の候補に移る", async () => {
    const { view, press, typeKeys, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    await press("ArrowDown");
    expect(preedit()).toBe("漢字");
    await press("ArrowDown");
    expect(preedit()).toBe("感じ");
    await press("ArrowUp");
    expect(preedit()).toBe("漢字");
    await press("ArrowUp");
    expect({ preedit: preedit(), doc: view.state.doc.toString() }).toEqual({
      preedit: "かんじ",
      doc: "",
    });
  });

  it("自動の候補が出ているときに 1〜9 の番号を押すとその番号の候補を選び、Enter を押すまで確定しない", async () => {
    const { view, press, typeKeys, preedit } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    await press("1");
    expect({ preedit: preedit(), doc: view.state.doc.toString() }).toEqual({
      preedit: "漢字",
      doc: "",
    });
    await press("2");
    expect(preedit()).toBe("感じ");
    await press("Enter");
    expect(view.state.doc.toString()).toBe("感じ");
  });

  it("自動の候補で候補の数より大きい番号を押しても何もせず、読みに数字を含むあいだは数字を読みに足す", async () => {
    const first = await mount();
    await first.press("j", { ctrlKey: true });
    await first.typeKeys("kanji");
    await first.press("9");
    expect(first.preedit()).toBe("かんじ");
    const digits = await mount();
    await digits.press("j", { ctrlKey: true });
    await digits.typeKeys("2026");
    expect(digits.preedit()).toBe("2026");
    await digits.press("2");
    expect(digits.preedit()).toBe("20262");
  });

  it("変換中に ↓ / ↑ を押すと候補のウィンドウが出て前 / 次の候補に移り、番号で注目する文節の候補を選ぶ", async () => {
    const { press, typeKeys, preedit, focus } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("kyouha");
    await press(" ");
    expect(screen.queryByRole("listbox", { name: "日本語入力の候補" })).toBeNull();
    await press("ArrowUp");
    expect(screen.getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
    expect(preedit()).toBe("強は");
    expect(screen.getByText("3 / 3").parentElement?.textContent).toBe(
      "3 / 3Space ↓ 次　↑ 前　Enter 確定",
    );
    await press("ArrowDown");
    expect(preedit()).toBe("今日は");
    await press("ArrowDown");
    expect(preedit()).toBe("京は");
    expect(screen.getByText("2 / 3").parentElement?.textContent).toBe(
      "2 / 3Space ↓ 次　↑ 前　Enter 確定",
    );
    await press("ArrowUp");
    expect(preedit()).toBe("今日は");
    await press("f", { ctrlKey: true });
    await press("2");
    expect({ preedit: preedit(), focus: focus() }).toEqual({ preedit: "今日葉", focus: "葉" });
    await press("9");
    expect(preedit()).toBe("今日葉");
  });

  it("数字キーを prompt-ime に割り当てたときは、その動作を候補の選択より先に受ける", async () => {
    const { press, typeKeys, preedit, focus } = await mount({
      keymap: {
        load: async () => ({
          version: 1,
          entries: [{ context: "prompt-ime", keys: "1", to: { action: "prompt.ime.convert" } }],
        }),
        save: vi.fn(),
        subscribe: () => () => {},
      },
    });
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    expect(screen.getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
    await press("1");
    expect({
      preedit: preedit(),
      focus: focus(),
      window: screen.queryByRole("listbox", { name: "日本語入力の候補" }) !== null,
    }).toEqual({ preedit: "漢字", focus: "漢字", window: false });
  });

  it("自動の候補が出ていない読みの入力中に ↑ を押すと、確定してから前の項目を出す", async () => {
    const prev = vi.fn();
    const { view, press, typeKeys, preedit } = await mount({ extra: { prev } });
    await press("j", { ctrlKey: true });
    await typeKeys("k");
    await press("ArrowUp");
    expect({ doc: view.state.doc.toString(), preedit: preedit(), prev: prev.mock.calls }).toEqual({
      doc: "k",
      preedit: "",
      prev: [["k"]],
    });
  });
});

describe("ほかのキーの前の確定", () => {
  it("矩形の c で各行に一度に確定し、Cmd+V の文字は各行の確定直後に入る", async () => {
    const drafts: string[] = [];
    const { view, controller, press, typeKeys } = await mount({
      extra: { initialText: "abc\ndef", change: (text) => drafts.push(text) },
    });
    controller.options.clipboard = {
      mac: true,
      secure: false,
      write: vi.fn(),
      fallback: vi.fn(),
      notify: vi.fn(),
    };
    await press("Escape");
    await typeKeys("gg0");
    await press("v", { ctrlKey: true });
    await typeKeys("2G0lc");
    await press("j", { ctrlKey: true });
    await typeKeys("ka");
    await press("v", { metaKey: true });
    fireEvent.paste(view.contentDOM, {
      clipboardData: { files: [], getData: () => "追" },
    });
    expect(drafts).toEqual(["c\nf", "かc\nかf", "か追c\nか追f"]);
  });

  it("macOS で未確定の文字を Ctrl+v で確定し、Cmd+V では確定した直後に貼り付ける", async () => {
    const { controller, view, press, typeKeys, preedit } = await mount();
    controller.options.clipboard = {
      mac: true,
      secure: false,
      write: vi.fn(),
      fallback: vi.fn(),
      notify: vi.fn(),
    };
    await press("j", { ctrlKey: true });
    await typeKeys("ka");
    await press("v", { ctrlKey: true });
    expect({
      text: view.state.doc.toString(),
      preedit: preedit(),
      notice: controller.snapshot().notice,
    }).toEqual({ text: "か", preedit: "", notice: null });
    await typeKeys("ki");
    const passed = fireEvent.keyDown(view.contentDOM, { key: "v", metaKey: true });
    expect({ passed, text: view.state.doc.toString(), preedit: preedit() }).toEqual({
      passed: true,
      text: "かき",
      preedit: "",
    });
    fireEvent.paste(view.contentDOM, {
      clipboardData: { files: [], getData: () => "追加" },
    });
    expect(view.state.doc.toString()).toBe("かき追加");
  });

  it("未確定の文字があって Esc を押すと、確定してから Normal モードへ移り、入力モードの札を消す", async () => {
    const { view, press, typeKeys, badge, modeLabel } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    await press(" ");
    await press("Escape");
    expect(view.state.doc.toString()).toBe("漢字");
    expect(badge()).toBe("NORMAL");
    expect(modeLabel()).toBeNull();
  });

  it("未確定の文字があって Ctrl+Enter を押すと、確定してからすぐ送る", async () => {
    const { interrupt, press, typeKeys } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("kanji");
    await press("Enter", { ctrlKey: true });
    expect(interrupt.mock.calls).toEqual([["かんじ"]]);
  });

  it("送り終えるのを待つあいだに打った未確定の文字は、送り終えたときに確定し、入力欄を開いたまま残す", async () => {
    let finish: () => void = () => {};
    const { controller, press, typeKeys } = await mount({
      extra: { interrupt: () => new Promise<void>((resolve) => (finish = resolve)) },
    });
    await press("j", { ctrlKey: true });
    await typeKeys("ka");
    await press("Enter", { ctrlKey: true });
    await typeKeys("ki");
    await act(async () => finish());
    expect([controller.snapshot().prompt !== null, controller.promptText()]).toEqual([
      true,
      "かき",
    ]);
  });

  it("入力欄からフォーカスが外れると、未確定の文字を確定して書きかけに入れる", async () => {
    const { controller, view, press, typeKeys } = await mount();
    await press("j", { ctrlKey: true });
    await typeKeys("ka");
    act(() => {
      fireEvent.focusOut(view.contentDOM);
    });
    expect([view.state.doc.toString(), controller.promptText()]).toEqual(["か", "か"]);
  });

  it("未確定の文字があるまま入力欄が閉じられると、確定した文を書きかけとして渡す", async () => {
    const close = vi.fn();
    const { controller, press, typeKeys } = await mount({ extra: { close } });
    await press("j", { ctrlKey: true });
    await typeKeys("ka");
    act(() => controller.closePrompt(controller.promptText()));
    expect(close.mock.calls).toEqual([["か"]]);
  });
});

it("（US-027）送信を Ctrl+s に替えても Insert は変換と改行、Normal は新しいキーだけで 1 回送る", async () => {
  const { press, typeKeys, submit, view } = await mount({
    keymap: {
      load: async () => ({
        version: 1,
        leader: ",",
        entries: [
          { context: "prompt", keys: "<CR>", to: null },
          { context: "prompt", keys: "<C-s>", to: { action: "prompt.submit" } },
        ],
      }),
      save: vi.fn(),
      subscribe: () => () => {},
    },
  });
  await press("j", { ctrlKey: true });
  await typeKeys("nihongo");
  await press(" ");
  await press("Enter");
  await press("Enter");
  expect(view.state.doc.toString()).toBe("日本語\n");
  await press("s", { ctrlKey: true });
  await press("Escape");
  expect(
    screen.getByText("Ctrl+s 送る　Ctrl+Enter 送る　Esc 閉じる (書きかけは残る)", {
      normalizer: (value) => value,
    }),
  ).toBeVisible();
  await press("Enter");
  expect(submit.mock.calls).toEqual([]);
  await press("s", { ctrlKey: true });
  expect(submit.mock.calls).toEqual([["日本語\n"]]);
});

it("日本語入力が Ctrl+Enter を確定に使う間だけ、すぐ送れる別のキーを案内する", async () => {
  const { press, interrupt } = await mount({
    keymap: {
      load: async () => ({
        version: 1,
        entries: [{ context: "prompt-ime", keys: "<C-CR>", to: { action: "prompt.ime.commit" } }],
      }),
      save: vi.fn(),
      subscribe: () => () => {},
    },
  });
  const hint = () => screen.getByText(/^Esc Normal へ/).textContent;
  await press("j", { ctrlKey: true });
  expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　Ctrl+j 日本語入力を止める");
  await press("a");
  expect(hint()).toBe("Esc Normal へ　Alt+Enter 送る　Ctrl+j 日本語入力を止める");
  await press("Enter", { ctrlKey: true });
  expect(hint()).toBe("Esc Normal へ　Ctrl+Enter 送る　Ctrl+j 日本語入力を止める");
  expect(interrupt.mock.calls).toEqual([]);
});

it.each([false, true])("日本語入力中は ! が未確定に入る (ASCII %s)", async (ascii) => {
  const { press, preedit } = await mount({});
  await press("j", { ctrlKey: true });
  if (ascii) await press(";");
  await press("!");
  expect(preedit()).toBe("!");
});
