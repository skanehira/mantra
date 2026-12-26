import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { defaultKeymap } from "../buffer/keymap/defaults";
import type { KeymapEntry } from "../buffer/keymap/registry";
import { createTestIme, missingDictionaryMessage } from "./anthy.test-support";
import { ImeInput } from "./ImeInput";
import type { ImeBinding, ImeInputHandle, ImeStatus } from "./input-ime";

afterEach(() => cleanup());

function actionOf(entries: KeymapEntry[], keys: string) {
  const entry = entries.find(
    (candidate) => candidate.context === "prompt-ime" && candidate.keys === keys,
  );
  if (!entry?.to || !("action" in entry.to)) return undefined;
  return entry.to.action;
}

const promptImeAction = (keys: string) => actionOf(defaultKeymap, keys);

const withPromptIme = (keys: string, action: string): KeymapEntry[] => [
  ...defaultKeymap.filter((entry) => !(entry.context === "prompt-ime" && entry.keys === keys)),
  { context: "prompt-ime", keys, to: { action } },
];

function mountIme({
  words = {},
  splits = {},
  initial = "",
  readOnly = false,
  dictionary = true,
  loadFailures = 0,
  entries = defaultKeymap,
}: {
  words?: Record<string, string[]>;
  splits?: Record<string, number[]>;
  initial?: string;
  readOnly?: boolean;
  dictionary?: boolean;
  loadFailures?: number;
  entries?: KeymapEntry[];
} = {}) {
  const ime = createTestIme({ words, splits, dictionary, loadFailures });
  const noticed: [string, string][] = [];
  const binding: ImeBinding = {
    engine: ime.engine,
    action: (keys) => actionOf(entries, keys),
    entries: () => entries,
    notify: (message, kind) => noticed.push([message, kind]),
  };
  const handle = { current: null as ImeInputHandle | null };
  const readOnlySetter = { current: (_value: boolean) => {} };
  const imeChange = { current: null as { status: ImeStatus; preedit: boolean } | null };
  function App() {
    const [value, setValue] = useState(initial);
    const [readOnlyState, setReadOnlyState] = useState(readOnly);
    readOnlySetter.current = setReadOnlyState;
    return (
      <ImeInput
        ime={binding}
        field="検索"
        value={value}
        onChange={setValue}
        listId="list"
        selectedId="list-0"
        readOnly={readOnlyState}
        ref={(element) => {
          handle.current = element;
        }}
        onImeChange={(next) => {
          imeChange.current = next;
        }}
      />
    );
  }
  const view = render(<App />);
  const input = screen.getByRole("combobox", { name: "検索" }) as HTMLInputElement;
  const focus = () =>
    act(() => {
      handle.current?.focus();
    });
  const press = async (key: string, init: Partial<KeyboardEventInit> = {}) => {
    let handled = false;
    await act(async () => {
      handled = handle.current?.receiveKey(new KeyboardEvent("keydown", { key, ...init })) ?? false;
      await ime.settle();
    });
    return handled;
  };
  const typeKeys = async (text: string) => {
    for (const char of text) await press(char);
  };
  const preedit = () => view.container.querySelector("[data-ime-preedit]")?.textContent ?? "";
  const label = () => screen.queryByRole("status", { name: "入力モード" });
  const candidates = () => screen.queryByRole("listbox", { name: "日本語入力の候補" });
  const selected = () => {
    const list = candidates();
    if (!list) return null;
    return (
      within(list)
        .getAllByRole("option")
        .find((option) => option.getAttribute("aria-selected") === "true")?.textContent ?? null
    );
  };
  return {
    view,
    ime,
    binding,
    noticed,
    input,
    handle,
    focus,
    press,
    typeKeys,
    preedit,
    label,
    candidates,
    selected,
    readOnlySetter,
    imeChange,
  };
}

describe("ImeInput", () => {
  it("Ctrl+j で入力モードの札に「あ」を出して 1 秒で消し、出ているあいだにモードを替えると札を替えて 1 秒を測り直し、もう一度 Ctrl+j で「直」を出す", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const app = mountIme();
    await app.press("j", { ctrlKey: true });
    expect(app.label()?.textContent).toBe("あ");
    expect(app.label()?.style.visibility).toBe("visible");
    await act(async () => {
      vi.advanceTimersByTime(999);
    });
    expect(app.label()?.textContent).toBe("あ");
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(app.label()).toBeNull();

    await app.press("j", { ctrlKey: true });
    expect(app.label()?.textContent).toBe("直");
    await app.press("j", { ctrlKey: true });
    expect(app.label()?.textContent).toBe("あ");
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await app.press(";");
    expect(app.label()?.textContent).toBe("A");
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(app.label()?.textContent).toBe("A");
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(app.label()).toBeNull();
  });

  it("日本語入力がオンの検索欄で nihongo と打つと、確定するまで値を変えずに未確定の文字「にほんご」と候補のウィンドウを出し、変換して Enter で確定すると値を「日本語」にする", async () => {
    const app = mountIme({ words: { にほんご: ["日本語", "二本後"] } });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("nihongo");
    expect(app.input).toHaveValue("");
    expect(app.preedit()).toBe("にほんご");
    const line = app.view.container.querySelector("[data-ime-preedit]")!;
    expect(line.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(
      within(app.candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["1日本語", "2二本後"]);
    await app.press(" ");
    expect(app.input).toHaveValue("");
    expect(app.preedit()).toBe("日本語");
    expect(app.candidates()).toBeNull();
    await app.press("Enter");
    expect(app.input).toHaveValue("日本語");
    expect(app.preedit()).toBe("");
    expect(app.candidates()).toBeNull();
  });

  it("候補のウィンドウが出ているときは ↓ / ↑ と Ctrl+n / Ctrl+p で候補を移って Enter で確定し、未確定の文字が無いときは矢印と Enter を窓に渡す", async () => {
    const app = mountIme({ words: { にほんご: ["日本語", "二本後"] } });
    expect(await app.press("ArrowDown")).toBe(false);
    expect(await app.press("Enter")).toBe(false);
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("nihongo");
    expect(app.selected()).toBeNull();
    expect(await app.press("ArrowDown")).toBe(true);
    expect(app.selected()).toBe("1日本語");
    expect(await app.press("ArrowDown")).toBe(true);
    expect(app.selected()).toBe("2二本後");
    expect(await app.press("ArrowUp")).toBe(true);
    expect(app.selected()).toBe("1日本語");
    expect(await app.press("n", { ctrlKey: true })).toBe(true);
    expect(app.selected()).toBe("2二本後");
    expect(await app.press("p", { ctrlKey: true })).toBe(true);
    expect(app.selected()).toBe("1日本語");
    expect(await app.press("2")).toBe(true);
    expect(app.selected()).toBe("2二本後");
    expect(await app.press("Enter")).toBe(true);
    expect(app.input).toHaveValue("二本後");
    expect(app.candidates()).toBeNull();
  });

  it("; で ASCII モードに入ると「A」の札を出して打った文字をそのまま未確定の文字に入れ、もう一度押すと「あ」に戻す", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const app = mountIme();
    await app.press("j", { ctrlKey: true });
    await app.press(";");
    expect(app.label()?.textContent).toBe("A");
    await app.typeKeys("README");
    expect(app.preedit()).toBe("README");
    await app.press(";");
    expect(app.label()?.textContent).toBe("あ");
    expect(app.preedit()).toBe("README");
    await app.press("Enter");
    expect(app.input).toHaveValue("README");
  });

  it("候補を選んでいるときに印字できる文字を打つと、選んだ候補を確定してから、その文字を新しい読みとしてカーソルの位置に出す", async () => {
    const app = mountIme({ words: { にほんご: ["日本語", "二本後"] } });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("nihongo");
    await app.press("ArrowDown");
    expect(app.selected()).toBe("1日本語");
    await app.press("k");
    expect(app.input).toHaveValue("日本語");
    expect(app.preedit()).toBe("日本語k");
    await app.press("a");
    expect(app.preedit()).toBe("日本語か");
    await app.press("Enter");
    expect(app.input).toHaveValue("日本語か");
  });

  it("複数の読みを変換中に Enter を押し続けても、最初の 1 回の確定で止まり、残りの読みは確定しない", async () => {
    const app = mountIme({ words: { かん: ["漢字", "感じ"], じ: ["字", "時"] } });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("kan");
    await app.press(";");
    await app.press(";");
    await app.typeKeys("ji");
    await app.press(" ");
    expect(app.preedit()).toBe("漢字じ");
    expect(await app.press("Enter")).toBe(true);
    expect(app.input).toHaveValue("");
    expect(app.preedit()).toBe("漢字字");
    expect(await app.press("Enter", { repeat: true })).toBe(true);
    expect(app.input).toHaveValue("");
    expect(app.preedit()).toBe("漢字字");
    expect(await app.press("Enter")).toBe(true);
    expect(app.input).toHaveValue("漢字字");
    expect(app.preedit()).toBe("");
  });

  it("未確定の文字があるときに Esc か Ctrl+[ を押すと未確定の文字を捨てて欄に残り、無いときは窓にキーを渡す", async () => {
    const app = mountIme({ words: { かんじ: ["漢字", "感じ"] } });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("kanji");
    expect(app.preedit()).toBe("かんじ");
    expect(await app.press("Escape")).toBe(true);
    expect(app.preedit()).toBe("");
    expect(app.input).toHaveValue("");
    expect(app.candidates()).toBeNull();
    await app.typeKeys("kanji");
    expect(app.preedit()).toBe("かんじ");
    expect(await app.press("[", { ctrlKey: true })).toBe(true);
    expect(app.preedit()).toBe("");
    expect(await app.press("Escape")).toBe(false);
    expect(await app.press("[", { ctrlKey: true })).toBe(false);
  });

  it("Tab に prompt.ime.toggle を割り当てると、未確定の文字があるときに切り替えの動作をする", async () => {
    const app = mountIme({
      words: { かんじ: ["漢字", "感じ"] },
      entries: withPromptIme("<Tab>", "prompt.ime.toggle"),
    });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("kanji");
    expect(app.preedit()).toBe("かんじ");
    expect(await app.press("Tab")).toBe(true);
    expect(app.ime.engine.enabled()).toBe(false);
    expect(app.input).toHaveValue("かんじ");
    expect(app.preedit()).toBe("");
  });

  it("Tab に prompt.ime.convert を割り当てると、未確定の文字があるときに変換する", async () => {
    const app = mountIme({
      words: { かんじ: ["漢字", "感じ"] },
      entries: withPromptIme("<Tab>", "prompt.ime.convert"),
    });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("kanji");
    expect(await app.press("Tab")).toBe(true);
    expect(app.preedit()).toBe("漢字");
    expect(app.input).toHaveValue("");
    expect(app.ime.engine.enabled()).toBe(true);
  });

  it("Esc に prompt.ime.toggle を割り当てても、未確定の文字があるときの Esc は未確定の文字を捨てて動作を先に受けない", async () => {
    const app = mountIme({
      words: { かんじ: ["漢字", "感じ"] },
      entries: withPromptIme("<Esc>", "prompt.ime.toggle"),
    });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("kanji");
    expect(await app.press("Escape")).toBe(true);
    expect(app.preedit()).toBe("");
    expect(app.input).toHaveValue("");
    expect(app.ime.engine.enabled()).toBe(true);
    expect(await app.press("Escape")).toBe(true);
    expect(app.ime.engine.enabled()).toBe(false);
  });

  it("未確定の文字があるときに Tab か Shift+Tab を押すと未確定の文字を捨てて窓にキーを渡す", async () => {
    const app = mountIme({ words: { かんじ: ["漢字", "感じ"] } });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("kanji");
    expect(await app.press("Tab")).toBe(false);
    expect(app.preedit()).toBe("");
    expect(app.input).toHaveValue("");
    await app.typeKeys("kanji");
    expect(await app.press("Tab", { shiftKey: true })).toBe(false);
    expect(app.preedit()).toBe("");
  });

  it("未確定の文字があるときに検索欄の中を押す・貼り付ける・OS の IME の変換を始める・矢印でカーソルを動かすと、先に未確定の文字を確定する", async () => {
    const app = mountIme({ words: { かんじ: ["漢字", "感じ"] }, initial: "abc" });
    app.input.setSelectionRange(3, 3);
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("kanji");
    act(() => {
      fireEvent.mouseDown(app.input);
    });
    expect(app.input).toHaveValue("abcかんじ");
    expect(app.preedit()).toBe("");
    await app.typeKeys("kanji");
    act(() => {
      fireEvent.paste(app.input);
    });
    expect(app.input).toHaveValue("abcかんじかんじ");
    expect(app.preedit()).toBe("");
    await app.typeKeys("kanji");
    act(() => {
      fireEvent.compositionStart(app.input);
    });
    expect(app.input).toHaveValue("abcかんじかんじかんじ");
    expect(app.preedit()).toBe("");
    await app.typeKeys("kanji");
    expect(await app.press("ArrowLeft")).toBe(false);
    expect(app.input).toHaveValue("abcかんじかんじかんじかんじ");
    expect(app.preedit()).toBe("");
  });

  it("文字を選んでいるときは選んだ範囲の末尾に未確定の文字を出し、確定すると選んだ文字を置き換える", async () => {
    const app = mountIme({ words: { か: ["か"] }, initial: "abc" });
    app.input.setSelectionRange(1, 2);
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("ka");
    expect(app.preedit()).toBe("abかc");
    await app.press("Enter");
    expect(app.input).toHaveValue("aかc");
    expect(app.input.selectionStart).toBe(2);
    expect(app.input.selectionEnd).toBe(2);
  });

  it("検索欄で / を打つと ・ になり、ASCII モードでは / のままになる", async () => {
    const app = mountIme();
    await app.press("j", { ctrlKey: true });
    await app.press("/");
    expect(app.preedit()).toBe("・");
    await app.press("Enter");
    expect(app.input).toHaveValue("・");
    await app.press(";");
    await app.press("/");
    expect(app.preedit()).toBe("・/");
    await app.press("Enter");
    expect(app.input).toHaveValue("・/");
  });

  it("日本語入力の候補の一覧 (スクロールバー) を押しても既定動作を止め、未確定の文字と候補のウィンドウを残す", async () => {
    const app = mountIme({ words: { にほんご: ["日本語", "二本後"] } });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("nihongo");
    const list = screen.getByRole("listbox", { name: "日本語入力の候補" });
    expect(fireEvent.mouseDown(list)).toBe(false);
    expect(app.preedit()).toBe("にほんご");
    expect(app.candidates()).not.toBeNull();
    expect(app.input).toHaveFocus();
  });

  it("日本語入力の候補の行を押すと、候補を選ぶだけで確定せず、フォーカスと未確定の文字をそのままにする", async () => {
    const app = mountIme({ words: { にほんご: ["日本語", "二本後"] } });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("nihongo");
    const options = within(app.candidates()!).getAllByRole("option");
    act(() => {
      fireEvent.mouseDown(options[1]!);
    });
    expect(app.selected()).toBe("2二本後");
    expect(app.preedit()).toBe("二本後");
    expect(app.input).toHaveFocus();
    expect(app.input).toHaveValue("");
  });

  it("フォーカスが検索欄の外へ移ると未確定の文字を捨てて候補のウィンドウと札を消す", async () => {
    const app = mountIme({ words: { かんじ: ["漢字", "感じ"] } });
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("kanji");
    expect(app.label()?.textContent).toBe("あ");
    act(() => {
      app.input.blur();
    });
    expect(app.preedit()).toBe("");
    expect(app.candidates()).toBeNull();
    expect(app.label()).toBeNull();
    expect(app.input).toHaveValue("");
  });

  it("辞書が無ければエラーのお知らせを出してオフに戻し「直」の札を出し、検索欄はふつうの入力欄として使える", async () => {
    const app = mountIme({ dictionary: false });
    await app.press("j", { ctrlKey: true });
    expect(app.ime.notices).toEqual([[missingDictionaryMessage, "error"]]);
    expect(app.ime.engine.enabled()).toBe(false);
    expect(app.label()?.textContent).toBe("直");
    expect(await app.press("k")).toBe(false);
    act(() => {
      fireEvent.change(app.input, { target: { value: "abc" } });
    });
    expect(app.input).toHaveValue("abc");
  });

  it("読み取り専用のあいだは Ctrl+j を押してもオンにならず、日本語入力のキーを受けない", async () => {
    const app = mountIme({ readOnly: true, words: { かんじ: ["漢字", "感じ"] } });
    expect(await app.press("j", { ctrlKey: true })).toBe(false);
    expect(app.ime.engine.enabled()).toBe(false);
    expect(app.label()).toBeNull();
    expect(await app.press("k")).toBe(false);
    expect(app.preedit()).toBe("");
  });

  it("読み取り専用になると未確定の文字と ASCII モードを捨てて札を消し、読み取り専用が解けるとタブの日本語入力の状態に従う", async () => {
    const app = mountIme({ words: { かんじ: ["漢字", "感じ"] } });
    await app.press("j", { ctrlKey: true });
    await app.press(";");
    await app.typeKeys("abc");
    expect(app.preedit()).toBe("abc");
    expect(app.label()?.textContent).toBe("A");
    act(() => {
      app.readOnlySetter.current(true);
    });
    expect(app.preedit()).toBe("");
    expect(app.label()).toBeNull();
    expect(app.input).toHaveValue("");
    act(() => {
      app.readOnlySetter.current(false);
    });
    await app.typeKeys("ka");
    expect(app.preedit()).toBe("か");
  });

  it("同じエンジンを使うもう一つの検索欄とオン・オフを共有し、確定した語の学習を 2 秒後に保存する", async () => {
    const ime = createTestIme({ words: { かんじ: ["漢字", "感じ"] } });
    const binding: ImeBinding = {
      engine: ime.engine,
      action: promptImeAction,
      entries: () => defaultKeymap,
      notify: () => {},
    };
    const firstHandle = { current: null as ImeInputHandle | null };
    const secondHandle = { current: null as ImeInputHandle | null };
    function App() {
      const [first, setFirst] = useState("");
      const [second, setSecond] = useState("");
      return (
        <>
          <ImeInput
            ime={binding}
            field="一"
            value={first}
            onChange={setFirst}
            listId="list-1"
            ref={(element) => {
              firstHandle.current = element;
            }}
          />
          <ImeInput
            ime={binding}
            field="二"
            value={second}
            onChange={setSecond}
            listId="list-2"
            ref={(element) => {
              secondHandle.current = element;
            }}
          />
        </>
      );
    }
    render(<App />);
    const first = screen.getByRole("combobox", { name: "一" }) as HTMLInputElement;
    const second = screen.getByRole("combobox", { name: "二" }) as HTMLInputElement;
    act(() => {
      firstHandle.current?.focus();
    });
    await act(async () => {
      firstHandle.current?.receiveKey(new KeyboardEvent("keydown", { key: "j", ctrlKey: true }));
      await ime.settle();
    });
    expect(ime.engine.enabled()).toBe(true);
    act(() => {
      secondHandle.current?.focus();
    });
    const pressSecond = async (key: string, init: Partial<KeyboardEventInit> = {}) => {
      await act(async () => {
        secondHandle.current?.receiveKey(new KeyboardEvent("keydown", { key, ...init }));
        await ime.settle();
      });
    };
    for (const char of "kanji") await pressSecond(char);
    expect(second).toHaveValue("");
    expect(second.parentElement?.querySelector("[data-ime-preedit]")?.textContent).toBe("かんじ");
    await pressSecond(" ");
    await pressSecond("Enter");
    expect(second).toHaveValue("漢字");
    expect(first).toHaveValue("");
    expect(ime.anthy.commits).toEqual([["漢字"]]);
    await ime.runTimers();
    const put = ime.requests.find(
      ({ url, method }) => url === "/api/ime/learning" && method === "PUT",
    );
    expect(put).toBeDefined();
    const files = (JSON.parse(put!.body!) as { files: { name: string; content: string }[] }).files;
    expect(files.map(({ name }) => name)).toEqual(["last-record2_default.utf8"]);
    expect(
      new TextDecoder().decode(
        Uint8Array.from(atob(files[0]!.content), (char) => char.charCodeAt(0)),
      ),
    ).toBe("漢字");
  });

  it("検索欄の combobox の属性を保ち、未確定の文字の重ね表示を読み上げから隠し、入力モードの札と候補のウィンドウに役割と名前を付ける", async () => {
    const app = mountIme({ words: { にほんご: ["日本語", "二本後"] } });
    expect(app.input).toHaveAttribute("role", "combobox");
    expect(app.input).toHaveAttribute("aria-label", "検索");
    expect(app.input).toHaveAttribute("aria-controls", "list");
    expect(app.input).toHaveAttribute("aria-activedescendant", "list-0");
    expect(app.input).toHaveAttribute("aria-expanded", "true");
    await app.press("j", { ctrlKey: true });
    expect(app.label()).toHaveAttribute("role", "status");
    expect(app.label()).toHaveAttribute("aria-label", "入力モード");
    await app.typeKeys("nihongo");
    const line = app.view.container.querySelector("[data-ime-preedit]")!;
    expect(line.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(line.textContent).toBe("にほんご");
    const list = screen.getByRole("listbox", { name: "日本語入力の候補" });
    expect(within(list).getAllByRole("option")).toHaveLength(2);
  });

  it("候補のウィンドウは検索欄の幅と左端に合わせてすぐ下に出し、画面の下端からはみ出すときは検索欄のすぐ上に出す", async () => {
    const app = mountIme({ words: { にほんご: ["日本語", "二本後"] } });
    const originalHeight = window.innerHeight;
    onTestFinished(() => {
      Object.defineProperty(window, "innerHeight", { value: originalHeight, configurable: true });
    });
    const inputRect = vi
      .spyOn(app.input, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(100, 100, 200, 30));
    onTestFinished(() => inputRect.mockRestore());
    await app.press("j", { ctrlKey: true });
    await app.typeKeys("nihongo");
    const windowElement = screen.getByLabelText("日本語入力の候補のウィンドウ");
    const windowRect = vi
      .spyOn(windowElement, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 200, 150));
    onTestFinished(() => windowRect.mockRestore());
    Object.defineProperty(window, "innerHeight", { value: 200, configurable: true });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(windowElement.style.left).toBe("0px");
    expect(windowElement.style.width).toBe("100%");
    expect(windowElement.style.top).toBe("");
    expect(windowElement.style.bottom).toBe("calc(100% + 1px)");
    Object.defineProperty(window, "innerHeight", { value: 500, configurable: true });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(windowElement.style.top).toBe("calc(100% + 1px)");
    expect(windowElement.style.bottom).toBe("");
  });
});
