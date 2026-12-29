import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vite-plus/test";
import { ConversationApiError, createConversationApi } from "../../lib/conversation/api";
import { ConversationCompletion, type CompletionApi } from "../../lib/conversation/completion";
import { StockSession } from "../../lib/stock/session";
import { createStockApi } from "../../lib/stock/api";
import { createWorktreeLocation } from "../../lib/worktree-location";
import { createWorktreeApi } from "../../lib/worktree-api";
import { createLifecycleApi } from "../../lib/lifecycle/api";
import type { FilesApi } from "../../lib/files/api";
import { PositionStore } from "../../buffer/position-store";
import { createTerminalRestart, createWorktreeWorkspace } from "../../lib/worktree-workspace";
import { createConversationWorkspace } from "../../lib/conversation/workspace";
import type { WorktreeApi } from "../../lib/worktree-api";
import type { ConversationApi } from "../../lib/conversation/types";
import type { RealtimeSocket } from "../../lib/realtime";
import { parseRoute } from "../../lib/routes";
import type { TerminalOutputFrame } from "../../../shared/api/terminal";
import type { ProgressResponse } from "../../../shared/progress/schema";
import { itemTexts } from "../../items/item-window.test-support";
import { Layout } from "../../buffer/Layout";
import { projectFileTreeView } from "../../buffer/right-window";
import { Frame } from "../../buffer/Frame";
import { Buffer } from "../../buffer/Buffer";
import { BufferController } from "../../buffer/controller";
import { layoutRects } from "../../buffer/window-layout";
import type { KeymapEntry } from "../../buffer/keymap/registry";
import { terminalRowsOf } from "../../buffer/terminal-motions";
import { Terminal } from "@xterm/headless";
import type { TerminalSurface } from "./terminal-client";
import {
  createTerminalComposer,
  registerTerminalOpen,
  terminalTitle,
  TerminalPage,
  type TerminalRecord,
} from "./terminal-page";

const noClock = { now: () => 0, schedule: () => () => {} };
const record: TerminalRecord = {
  opened: {
    id: "term",
    cwd: "/test",
    label: "worktree: demo",
    conversationId: null,
    reused: false,
  },
  input: { projectId: "p", worktreeId: "w", conversationId: null, cols: 120, rows: 40 },
  projectName: "demo",
};
function mount(
  exists = vi.fn(async () => false),
  destination: string | null = null,
  delayed = false,
  findDestination: (id: string) => Promise<{ title: string } | null> = async () => ({
    title: "作業の会話",
  }),
  entries: KeymapEntry[] = [],
  split: boolean | "background" = false,
) {
  const controller = new BufferController({
    keymap: {
      load: async () => ({ version: 1, entries }),
      subscribe: () => () => {},
      save: async () => {},
    },
  });
  const send = vi.fn();
  const recordForPage = {
    ...record,
    opened: { ...record.opened, conversationId: destination },
    input: { ...record.input, conversationId: destination },
  };
  const remember = vi.fn();
  const requests: unknown[] = [];
  const stock = createStockApi(async (_path, init) => {
    if (init?.method !== "POST" || typeof init.body !== "string")
      return Response.json({ items: [] });
    const body = JSON.parse(init.body);
    requests.push(body);
    return Response.json({
      item: {
        images: [],
        ...body,
        id: "stocked",
        conversationId: destination,
        state: "stocked",
        stale: false,
        sentAt: null,
        sentSeq: null,
        thread: null,
      },
    });
  });
  const restart = vi.fn(async () => record);
  const completion = new ConversationCompletion(
    {
      commands: async () => ({ commands: [], loading: false }),
      files: async (id) => ({
        files: id === destination ? ["src/order/confirm.ts"] : ["src/other/confirm.ts"],
        truncated: false,
      }),
      directory: async () => ({ entries: [], truncated: false, status: "listed" }),
    } satisfies CompletionApi,
    noClock,
  );
  const stockSession = new StockSession(
    destination ?? "",
    stock,
    controller,
    () => "click",
    completion,
    undefined,
    undefined,
    async () => ({ image: { id: "01JQ0YBSE6KDN7CV8VSND02ERY" } }),
  );
  const key = vi.fn();
  const writes: (() => void)[] = [];
  const pending: Promise<void>[] = [];
  const surfaceCalls: string[] = [];
  let mouse = false;
  let hostSize: { cols: number; rows: number } | undefined;
  const observers: (() => void)[] = [];
  type Range = { start: { row: number; col: number }; end: { row: number; col: number } };
  let dragRange: Range | undefined;
  let selectionChanged = () => {};
  let term!: Terminal;
  let messages: (frame: TerminalOutputFrame) => void;
  let closed: () => void;
  let emitData!: (text: string) => void;
  const createSurface = vi.fn((host: HTMLDivElement, input: (text: string) => void) => {
    emitData = input;
    term = new Terminal({ cols: 20, rows: 4, scrollback: 50, allowProposedApi: true });
    const buffer = () => term.buffer.active;
    const record = (name: string) => () => {
      surfaceCalls.push(name);
    };
    return {
      focus: () => host.focus(),
      blur: record("blur"),
      fit: () => {
        if (hostSize && (hostSize.cols !== term.cols || hostSize.rows !== term.rows))
          term.resize(hostSize.cols, hostSize.rows);
        return { cols: term.cols, rows: term.rows };
      },
      resize: (cols: number, rows: number) => term.resize(cols, rows),
      write: (text: string, done: () => void) => {
        const written = () =>
          new Promise<void>((resolve) =>
            term.write(text, () => {
              done();
              resolve();
            }),
          );
        if (delayed) writes.push(() => void pending.push(written()));
        else pending.push(written());
      },
      reset: () => term.reset(),
      scrollToBottom: record("scrollToBottom"),
      rows: () => terminalRowsOf(buffer()),
      cursor: () => ({ row: buffer().baseY + buffer().cursorY, col: buffer().cursorX }),
      viewport: () => ({ top: buffer().viewportY, height: term.rows }),
      cols: () => term.cols,
      alternate: () => buffer().type === "alternate",
      scrollToLine: (line: number) => term.scrollToLine(line),
      select: (col: number, row: number, length: number) =>
        surfaceCalls.push(`select ${col} ${row} ${length}`),
      selectLines: (from: number, to: number) => surfaceCalls.push(`selectLines ${from} ${to}`),
      clearSelection: record("clearSelection"),
      mouseReporting: () => mouse,
      selectionRange: () => dragRange,
      onSelectionChange: (handler: () => void) => {
        selectionChanged = handler;
        return () => {};
      },
      onChange: (handler: (change: "resize" | "buffer" | "scroll") => void) => {
        const listeners = [
          term.onResize(() => handler("resize")),
          term.buffer.onBufferChange(() => handler("buffer")),
        ];
        return () => listeners.forEach((listener) => listener.dispose());
      },
      marker: (row: number) => {
        const marker = term.registerMarker(row - (buffer().baseY + buffer().cursorY));
        if (!marker) return null;
        return {
          line: () => marker.line,
          disposed: () => marker.isDisposed,
          dispose: () => marker.dispose(),
        };
      },
      setNormal: (on: boolean) => surfaceCalls.push(on ? "setNormal on" : "setNormal off"),
      geometry: () => ({ left: 12, top: 0, width: 8, height: 16 }),
      onKey: key,
      observe: (resize: () => void) => {
        observers.push(resize);
        return () => {};
      },
      dispose: vi.fn(),
    } satisfies TerminalSurface;
  });
  const settle = async () => {
    while (pending.length) await pending.shift();
  };
  const connect = vi.fn(
    (_id: string, handlers: { frame: (value: TerminalOutputFrame) => void; close: () => void }) => {
      messages = handlers.frame;
      closed = handlers.close;
      return { send, close: vi.fn() };
    },
  );
  const page = (
    <TerminalPage
      initial={recordForPage}
      controller={controller}
      terminal={{ connect, createSurface, exists, restart }}
      remember={remember}
      initialMode="input"
      rememberMode={vi.fn()}
      compose={createTerminalComposer(controller, findDestination, (id) => {
        expect(id).toBe(destination);
        return stockSession;
      })}
    />
  );
  if (split) {
    void controller.openInNewSplit("vertical", "/terminals/other", "terminal");
    controller.focusSplit("w1");
  }
  render(
    <Layout
      controller={controller}
      main={split ? null : page}
      renderSplit={
        split
          ? (id) =>
              (split === "background" ? id === "w2" : id === "w1") ? (
                page
              ) : (
                <Frame title="下の画面" side="main">
                  <Buffer
                    side="main"
                    lines={[
                      { kind: "text", text: "下 1" },
                      { kind: "text", text: "下 2" },
                      { kind: "text", text: "下 3" },
                    ]}
                    onReady={() => {}}
                  />
                </Frame>
              )
          : undefined
      }
    />,
  );
  return {
    controller,
    requests,
    surfaceCalls,
    data: (text: string) => emitData(text),
    term: () => term,
    useMouse: () => {
      mouse = true;
    },
    resizeHost: (cols: number, rows: number) =>
      act(() => {
        hostSize = { cols, rows };
        observers.forEach((resize) => resize());
      }),
    drag: (range: Range) =>
      act(() => {
        dragRange = range;
        selectionChanged();
      }),
    flush: () =>
      act(async () => {
        writes.splice(0).forEach((write) => write());
        await settle();
      }),
    send,
    key,
    connect,
    restart,
    exists,
    remember,
    frame: (value: TerminalOutputFrame) =>
      act(async () => {
        messages(value);
        await settle();
      }),
    frames: (...values: TerminalOutputFrame[]) =>
      act(async () => {
        values.forEach((value) => messages(value));
        await settle();
      }),
    disconnect: () =>
      act(async () => {
        closed();
        await settle();
      }),
    press: (...keys: KeyboardEventInit[]) =>
      act(async () => {
        for (const init of keys) fireEvent.keyDown(screen.getByLabelText("ターミナルの出力"), init);
        await settle();
      }),
  };
}

const cursorBlock = () => document.querySelector<HTMLElement>("[data-terminal-cursor]");
const blockAt = () => {
  const block = cursorBlock();
  return block ? { left: block.style.left, top: block.style.top, text: block.textContent } : null;
};

it("xterm の入力中に Ctrl+[ は Esc を送り、Ctrl+] は表示を替えずに Normal へ移って、端末のカーソルの位置にカーソルのブロックを重ねる", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "output" });
  const onKey = ui.key.mock.calls[0][0] as (event: KeyboardEvent) => boolean;
  act(() => {
    onKey(new KeyboardEvent("keydown", { key: "[", ctrlKey: true }));
    onKey(new KeyboardEvent("keydown", { key: "]", ctrlKey: true }));
  });
  expect({
    sent: ui.send.mock.calls.filter(([frame]) => frame.type === "input"),
    mode: ui.controller.snapshot().mode,
    calls: ui.surfaceCalls,
    block: blockAt(),
    focused: document.activeElement === screen.getByLabelText("ターミナルの出力"),
  }).toEqual({
    sent: [[{ type: "input", data: "\u001b" }]],
    mode: "NORMAL",
    calls: ["setNormal on"],
    block: { left: "60px", top: "0px", text: "" },
    focused: true,
  });
});

it("Normal のあいだに押したキーはプログラムへ送らず、i で入力に戻ると端末の入力とカーソルを戻す", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "output" });
  normal(ui);
  await ui.press({ key: "h" }, { key: "x" }, { key: "Enter" });
  const sent = ui.send.mock.calls.filter(([frame]) => frame.type === "input");

  await ui.press({ key: "i" });

  expect({ sent, calls: ui.surfaceCalls, mode: ui.controller.snapshot().mode }).toEqual({
    sent: [],
    calls: ["setNormal on", "setNormal off", "scrollToBottom"],
    mode: "TERMINAL",
  });
});

it("終了のフレームを案内の行に出して Normal に移り、i で同じ端末の作業場所を開く", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "" });
  await ui.frame({ type: "exit", code: 0, signal: null });
  expect(screen.getByText("[終了しました (コード 0)]")).toBeVisible();
  expect(ui.controller.snapshot().mode).toBe("NORMAL");
  await ui.press({ key: "i" });
  await waitFor(() => expect(ui.restart).toHaveBeenCalledWith(record));
});

it("終了済みの端末へ接続すると、終了の後に届いた最後の出力の末尾にカーソルを置き、終了結果を出す", async () => {
  const ui = mount(undefined, null, true);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "last output" });
  await ui.frame({ type: "exit", code: 0, signal: null });
  await ui.flush();
  expect(blockAt()).toEqual({ left: "100px", top: "0px", text: "" });
  expect(screen.getByText("[終了しました (コード 0)]")).toBeVisible();
});

it("つながっていた端末の ID が残っていればシェルを開かず再接続する", async () => {
  const ui = mount(vi.fn(async () => true));
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "output" });
  await ui.disconnect();
  await waitFor(() => expect(ui.connect.mock.calls.map(([id]) => id)).toEqual(["term", "term"]));
  expect(ui.restart).not.toHaveBeenCalled();
});

it("つなぎ直して端末の状態を受け取り直すと、選択を抜けてカーソルを端末のカーソルの位置へ移す", async () => {
  const ui = mount(vi.fn(async () => true));
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "one\r\ntwo" });
  normal(ui);
  await ui.press({ key: "g" }, { key: "g" }, { key: "v" });
  await ui.disconnect();
  await waitFor(() => expect(ui.connect).toHaveBeenCalledTimes(2));

  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "one\r\ntwo\r\nthree" });

  expect({
    mode: ui.controller.snapshot().mode,
    block: blockAt(),
    last: ui.surfaceCalls.at(-1),
  }).toEqual({
    mode: "NORMAL",
    block: { left: "52px", top: "32px", text: "" },
    last: "clearSelection",
  });
});

it("再接続前に ID が消えていればサーバー再起動として案内の行に出し、Normal に移る", async () => {
  const ui = mount();
  await ui.disconnect();
  await screen.findByText(
    "ターミナルは終了しています (画面のサーバーが再起動しました)。i で新しく開きます",
  );
  expect(ui.controller.snapshot().mode).toBe("NORMAL");
  expect(ui.exists).toHaveBeenCalledWith("term", expect.any(AbortSignal));
  expect(ui.restart).not.toHaveBeenCalled();
});

it.each(["Enter", "ボタン"])(
  "接続と存在確認の両方が失敗したら案内の行に再読み込みを出し、%s でつなぎ直す",
  async (how) => {
    const exists = vi.fn(async (): Promise<boolean> => {
      throw new Error("offline");
    });
    const ui = mount(exists);
    await ui.disconnect();
    await screen.findByText("ターミナルにつながりません");
    const mode = ui.controller.snapshot().mode;
    exists.mockResolvedValueOnce(true);

    if (how === "Enter") await ui.press({ key: "Enter" });
    else await act(async () => fireEvent.click(screen.getByRole("button", { name: "再読み込み" })));

    await waitFor(() => expect(ui.connect).toHaveBeenCalledTimes(2));
    expect(mode).toBe("NORMAL");
  },
);

it("代替バッファのあいだもカーソルのブロックが出る", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "shell\r\n" });
  normal(ui);

  await ui.frame({ type: "output", data: "\u001b[?1049h\u001b[Hless view\r\n~" });

  expect({ alternate: ui.term().buffer.active.type, block: blockAt() }).toEqual({
    alternate: "alternate",
    block: { left: "20px", top: "16px", text: "" },
  });
});

it("/ で探した語の、表示している範囲の一致に地が付き、Esc で消える", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "fail a\r\nfail b\r\n$ " });
  normal(ui);
  await act(async () => {
    ui.controller.openItemSearch("main", 1);
    await ui.controller.command("fail");
  });
  const matches = () =>
    [...document.querySelectorAll<HTMLElement>("[data-terminal-match]")].map(
      (match) => `${match.style.left},${match.style.top},${match.style.width}`,
    );
  const found = matches();

  await ui.press({ key: "Escape" });

  expect([found, matches()]).toEqual([["12px,0px,32px", "12px,16px,32px"], []]);
});

function normal(ui: ReturnType<typeof mount>) {
  const onKey = ui.key.mock.calls[0][0] as (event: KeyboardEvent) => boolean;
  act(() => {
    onKey(new KeyboardEvent("keydown", { key: "]", ctrlKey: true }));
  });
}

it.each([
  { key: "q", kind: "question" },
  { key: "c", kind: "instruction" },
] as const)(
  "Normal の Space $key は、選ばなければカーソルの出力の行を $kind の terminal 引用にする",
  async ({ key, kind }) => {
    const ui = mount(undefined, "c");
    await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "command output" });
    normal(ui);
    await ui.press({ key: " " }, { key });
    await screen.findByRole("textbox", { name: kind === "question" ? "質問" : "指示" });
    act(() => ui.controller.replacePromptText("行について"));
    await act(async () => ui.controller.submitPrompt("行について"));
    expect(ui.requests).toEqual([
      {
        kind,
        text: "行について",
        quote: { kind: "terminal", text: "command output", mode: "line" },
      },
    ]);
  },
);

it("端末の質問で挿入した結果と画像は閉じても残り、開き直した指示の引用と一緒に保存される", async () => {
  const ui = mount(undefined, "dest", false, async () => ({
    title: "会話",
    projectId: "dest-project",
  }));
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "first\r\nsecond" });
  normal(ui);
  await ui.press({ key: " " }, { key: "q" });
  const input = await screen.findByRole("textbox", { name: "質問" });
  await act(async () => {
    fireEvent.paste(input, {
      clipboardData: { files: [new File(["png"], "photo.png", { type: "image/png" })] },
    });
  });
  const view = EditorView.findFromDOM(input)!;
  act(() => view.dispatch({ changes: { from: 0, insert: "確認した結果" } }));
  fireEvent.keyDown(input, { key: "Escape" });
  fireEvent.keyDown(input, { key: "Escape" });
  await ui.press({ key: "k" }, { key: " " }, { key: "c" });
  const reopened = await screen.findByRole("textbox", { name: "指示" });
  expect([ui.controller.promptText(), ui.requests]).toEqual(["確認した結果", []]);
  expect(screen.getByRole("option", { name: "画像 1" })).toBeVisible();
  await act(async () => {
    fireEvent.keyDown(reopened, { key: "Escape" });
    fireEvent.keyDown(reopened, { key: "Enter" });
  });
  expect(ui.requests).toEqual([
    {
      kind: "instruction",
      text: "確認した結果",
      images: ["01JQ0YBSE6KDN7CV8VSND02ERY"],
      quote: { kind: "terminal", text: "first", mode: "line" },
    },
  ]);
  await ui.press({ key: " " }, { key: "q" });
  await screen.findByRole("textbox", { name: "質問" });
  expect([ui.controller.promptText(), ui.controller.snapshot().prompt?.pastedImages]).toEqual([
    "",
    [],
  ]);
});

it("（US-082）Normal で Space c を押して開いた「指示」の入力欄で @ に続けて名前の一部を打つと、ターミナルの送り先の会話の作業ディレクトリのファイルが候補のウィンドウに並ぶ", async () => {
  const ui = mount(undefined, "c");
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "command output" });
  normal(ui);
  await ui.press({ key: " " }, { key: "c" });
  const input = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "指示" }))!;
  act(() => input.dispatch({ changes: { from: 0, insert: "@conf" }, selection: { anchor: 5 } }));

  await waitFor(() =>
    expect(
      within(screen.getByRole("listbox"))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["src/order/confirm.ts"]),
  );
});

it("Normal で v と e で選んだ語に Space c を押すと、その語の char の terminal 引用にする", async () => {
  const ui = mount(undefined, "c");
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "Error: boom\r\n$ " });
  normal(ui);
  await ui.press(
    { key: "k" },
    { key: "0" },
    { key: "v" },
    { key: "e" },
    { key: " " },
    { key: "c" },
  );
  await screen.findByRole("textbox", { name: "指示" });
  act(() => ui.controller.replacePromptText("直して"));
  await act(async () => ui.controller.submitPrompt("直して"));
  expect(ui.requests).toEqual([
    {
      kind: "instruction",
      text: "直して",
      quote: { kind: "terminal", text: "Error", mode: "char" },
    },
  ]);
});

it("Normal で V で折り返された行を選んで Space c を押すと、まとまり全体の line の terminal 引用にする", async () => {
  const ui = mount(undefined, "c");
  await ui.frame({
    type: "snapshot",
    cols: 20,
    rows: 4,
    data: "Error: boom boom boom boom\r\n$ ",
  });
  normal(ui);
  await ui.press({ key: "k" }, { key: "V" }, { key: " " }, { key: "c" });
  await screen.findByRole("textbox", { name: "指示" });
  act(() => ui.controller.replacePromptText("直して"));
  await act(async () => ui.controller.submitPrompt("直して"));
  expect(ui.requests).toEqual([
    {
      kind: "instruction",
      text: "直して",
      quote: { kind: "terminal", text: "Error: boom boom boom boom", mode: "line" },
    },
  ]);
});

it("送り先のない端末からのストックは理由を表示して送らない", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "command output" });
  normal(ui);
  await ui.press({ key: " " }, { key: "q" });
  expect(ui.controller.snapshot().notice).toEqual({
    message: "送り先の会話がありません。会話を開いてから押してください",
    kind: "error",
  });
  expect(ui.requests).toEqual([]);
});

it("出力を開いている間に送り先が削除されると、端末を維持して送り先の記録を消す", async () => {
  const findDestination = vi.fn(async () => null);
  const ui = mount(undefined, "c", false, findDestination);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "command output" });
  normal(ui);

  await ui.press({ key: " " }, { key: "c" });
  expect(ui.controller.snapshot().notice?.message).toBe(
    "送り先の会話がありません。会話を開いてから押してください",
  );
  expect(ui.remember).toHaveBeenCalledWith(record);
  expect(ui.connect).toHaveBeenCalledTimes(1);
  expect(ui.requests).toEqual([]);
  await ui.press({ key: "Escape" }, { key: " " }, { key: "q" });
  expect(findDestination).toHaveBeenCalledTimes(1);
});

it("出力の質問時に送り先の取得が一時的に失敗しても、再試行で同じ会話を使う", async () => {
  const findDestination = vi.fn(async (_id: string) => ({ title: "作業の会話" }));
  findDestination.mockRejectedValueOnce(new ConversationApiError(503, "offline", "再試行できます"));
  const ui = mount(undefined, "c", false, findDestination);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "command output" });
  normal(ui);

  await ui.press({ key: " " }, { key: "q" });
  expect(ui.controller.snapshot().notice?.message).toBe("再試行できます");
  await ui.press({ key: "Escape" }, { key: " " }, { key: "q" });
  await screen.findByRole("textbox", { name: "質問" });
  expect(findDestination.mock.calls).toEqual([["c"], ["c"]]);
  expect(ui.remember).not.toHaveBeenCalled();
});

it.each([
  {
    route: "/conversations/c",
    expectedConversation: "c",
  },
  {
    route: "/projects/p",
    expectedConversation: null,
  },
] as const)("Space g の $route で開く場所を決める", async (fixture) => {
  const controller = new BufferController({ url: fixture.route });
  const requests: unknown[] = [];
  const fetcher = vi.fn<typeof fetch>(async (path, init) => {
    if (typeof path !== "string") throw new Error("URL は文字列で指定します");
    if (path === "/api/terminals") {
      if (typeof init?.body !== "string") throw new Error("作業場所を指定します");
      requests.push(JSON.parse(init.body));
      return Response.json(record.opened, { status: 201 });
    }
    if (path === "/api/projects")
      return Response.json({ projects: [{ id: "p", name: "project" }] });
    const id = path.split("/").at(-1);
    return Response.json({
      conversation: {
        id,
        projectId: "p",
        projectName: "project",
        kind: "chat",
        parentConversationId: null,
        title: "会話",
        agent: "claude",
        apiProvider: null,
        cwd: "/p",
        worktree: { id: id === "c" ? "w" : id + "-w", name: "w", branch: "b" },
        runState: "idle",
        stopReason: null,
        resetsAt: null,
        lastSeq: 0,
        lastReadSeq: 0,
        lastPosition: null,
        closedAt: null,
      },
      draft: null,
      queue: [],
      pendingAnswers: null,
      pendingPermission: null,
      backgroundWait: null,
    });
  });
  const api = createWorktreeApi(fetcher);
  const conversations = createConversationApi(fetcher);
  const locate = createWorktreeLocation({
    conversation: conversations.get,
    projects: conversations.projects,
  });
  const show = vi.fn();
  const unregister = registerTerminalOpen(controller, locate, api.openTerminal, show);
  try {
    await controller.run("terminal.open");
    expect(requests).toEqual([
      {
        projectId: "p",
        worktreeId: null,
        conversationId: fixture.expectedConversation,
        cols: 120,
        rows: 40,
      },
    ]);
    expect(show).toHaveBeenCalledExactlyOnceWith({
      projectName: "project",
      opened: record.opened,
      input: requests[0],
    });
  } finally {
    unregister();
  }
});

it.each([
  { status: 404, expected: null },
  { status: 503, expected: "previous" },
  { status: 200, expected: "previous" },
])(
  "プロジェクトで開いた端末に会話の応答 $status に応じた送り先を保存する",
  async ({ status, expected }) => {
    const controller = new BufferController({ url: "/projects/p" });
    const fetcher = vi.fn<typeof fetch>(async (path) => {
      if (typeof path !== "string") throw new Error("URL は文字列で指定します");
      if (path === "/api/projects") return Response.json({ projects: [{ id: "p", name: "demo" }] });
      if (path === "/api/terminals")
        return Response.json({ ...record.opened, conversationId: "previous", reused: true });
      if (path === "/api/conversations/previous") {
        return status === 200
          ? Response.json({ conversation: { id: "previous", title: "前回の会話" } })
          : Response.json(
              { error: { code: "unavailable", message: "取得できません" } },
              { status },
            );
      }
      throw new Error(`予定外の取得先: ${path}`);
    });
    const workspace = createWorktreeWorkspace({
      browser: window,
      controller,
      api: createWorktreeApi(fetcher),
      conversations: createConversationApi(fetcher),
      stockSession: vi.fn(),
    });
    const storageKey = "mantra:terminal:term";
    const unregister = workspace.start();
    try {
      await controller.run("terminal.open");
      expect(controller.options.url).toBe("/terminals/term");
      expect(JSON.parse(window.sessionStorage.getItem(storageKey)!)).toMatchObject({
        opened: { id: "term", conversationId: expected },
      });
      expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
        "/api/projects",
        "/api/terminals",
        "/api/conversations/previous",
      ]);
    } finally {
      unregister();
      window.sessionStorage.removeItem(storageKey);
    }
  },
);

it.each([
  { name: "既定の割り当て", entries: [], heading: "Ctrl+] Normal へ" },
  {
    name: ":tmap で変えた割り当て",
    entries: [
      { keys: "<C-]>", context: "terminal", to: null },
      { keys: "<C-g>", context: "terminal", to: { action: "terminal.normal" } },
    ] satisfies KeymapEntry[],
    heading: "Ctrl+g Normal へ",
  },
])(
  "ターミナルの入力中は、見出しの右に $name の Normal へ戻るキーを出し、Normal に戻ると消す",
  async ({ entries, heading }) => {
    const ui = mount(undefined, null, false, undefined, entries);
    const header = () =>
      screen.getByRole("heading", { name: /^ターミナル/ }).parentElement!.textContent;
    await waitFor(() => expect(header()).toBe(`ターミナル  demo / worktree: demo${heading}`));
    await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "output" });
    const onKey = ui.key.mock.calls[0][0] as (event: KeyboardEvent) => boolean;
    act(() => {
      onKey(
        new KeyboardEvent("keydown", {
          key: heading.startsWith("Ctrl+g") ? "g" : "]",
          ctrlKey: true,
        }),
      );
    });
    expect(ui.controller.snapshot().mode).toBe("NORMAL");
    expect(header()).toBe("ターミナル  demo / worktree: demo");
  },
);

it("スクロールバックの上限を超えて古い行が消えても、カーソルは同じ文字の行に付いて行く", async () => {
  const ui = mount();
  const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: lines.join("\r\n") });
  normal(ui);
  await ui.press({ key: "1" }, { key: "1" }, { key: "G" });
  const rowText = () => {
    const row = ui.controller.windowPosition("main")?.line ?? -1;
    return ui.term().buffer.active.getLine(row)?.translateToString(true);
  };
  const before = rowText();

  await ui.frame({ type: "output", data: "\r\nnew a\r\nnew b\r\nnew c" });

  expect({ before, after: rowText(), row: ui.controller.windowPosition("main")?.line }).toEqual({
    before: "line 16",
    after: "line 16",
    row: 7,
  });
});

it("解析の前に 2 つの出力が続けて届いて古い行が消えても、カーソルは同じ文字の行に付いて行く", async () => {
  const ui = mount();
  const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: lines.join("\r\n") });
  normal(ui);
  await ui.press({ key: "1" }, { key: "1" }, { key: "G" });
  const rowText = () => {
    const row = ui.controller.windowPosition("main")?.line ?? -1;
    return ui.term().buffer.active.getLine(row)?.translateToString(true);
  };
  const before = rowText();

  await ui.frames(
    { type: "output", data: "\r\nnew a\r\nnew b" },
    { type: "output", data: "\r\nnew c\r\nnew d" },
  );

  expect({ before, after: rowText() }).toEqual({ before: "line 16", after: "line 16" });
});

it("出力の解析を待つあいだにカーソルを動かすと、古い行が消えても動かした先の文字の行に付いて行く", async () => {
  const ui = mount(undefined, null, true);
  const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: lines.join("\r\n") });
  await ui.flush();
  normal(ui);
  await ui.press({ key: "g" }, { key: "g" });
  await ui.frame({ type: "output", data: "\r\nnew a\r\nnew b\r\nnew c" });
  await ui.press({ key: "5" }, { key: "j" });
  const rowText = () => {
    const row = ui.controller.windowPosition("main")?.line ?? -1;
    return ui.term().buffer.active.getLine(row)?.translateToString(true);
  };
  const before = rowText();

  await ui.flush();

  expect({ before, after: rowText() }).toEqual({ before: "line 11", after: "line 11" });
});

it.each([
  {
    during: "つなぎ直しても",
    line: "line 15",
    interrupt: async (ui: ReturnType<typeof mount>, lines: string[]) => {
      normal(ui);
      await ui.frame({ type: "output", data: "\r\nold a" });
      await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: lines.join("\r\n") });
    },
  },
  {
    during: "Ctrl+] で Normal へ移っても",
    line: "line 16",
    interrupt: async (ui: ReturnType<typeof mount>) => {
      await ui.frame({ type: "output", data: "\r\nold a" });
      normal(ui);
    },
  },
])(
  "出力の解析を待つあいだに$during、その後に動かしたカーソルは古い行が消えても同じ文字の行に付いて行く",
  async ({ interrupt, line }) => {
    const ui = mount(undefined, null, true);
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: lines.join("\r\n") });
    await ui.flush();
    await interrupt(ui, lines);
    await ui.flush();
    await ui.press({ key: "1" }, { key: "1" }, { key: "G" });
    await ui.frame({ type: "output", data: "\r\nnew a\r\nnew b" });
    await ui.press({ key: "k" });
    const rowText = () => {
      const row = ui.controller.windowPosition("main")?.line ?? -1;
      return ui.term().buffer.active.getLine(row)?.translateToString(true);
    };
    const before = rowText();

    await ui.flush();

    expect({ before, after: rowText() }).toEqual({ before: line, after: line });
  },
);

it("出力のある最後の行にいると、解析の前に 2 つの出力が続けて届いても、新しい最後の行へ付いて行く", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "$ " });
  normal(ui);

  await ui.frames({ type: "output", data: "a\r\n" }, { type: "output", data: "b\r\nc\r\n$ " });

  expect(ui.controller.windowPosition("main")).toEqual({ line: 3, column: 2, topLine: 0 });
});

it("入力中に届いた出力の解析を待つあいだに Ctrl+] で Normal へ移ると、解析の後にカーソルが端末のカーソルの位置へ移る", async () => {
  const ui = mount(undefined, null, true);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "$ " });
  await ui.flush();
  await ui.frame({ type: "output", data: "ls\r\nfile\r\n$ " });
  normal(ui);

  await ui.flush();

  expect(ui.controller.windowPosition("main")).toEqual({ line: 2, column: 2, topLine: 0 });
});

it("入力中に届いた出力の解析を待つあいだに終了の知らせが届くと、解析の後にカーソルが端末のカーソルの位置へ移る", async () => {
  const ui = mount(undefined, null, true);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "$ exit" });
  await ui.flush();
  await ui.frame({ type: "output", data: "\r\nlogout\r\n" });
  await ui.frame({ type: "exit", code: 0, signal: null });

  await ui.flush();

  expect(ui.controller.windowPosition("main")).toEqual({ line: 2, column: 0, topLine: 0 });
});

it("選んでいるあいだにカーソルの行だけが古い行として消えても、引用の範囲は選び始めた行のまま残る", async () => {
  const ui = mount(undefined, "c");
  const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: lines.join("\r\n") });
  normal(ui);
  await ui.press({ key: "1" }, { key: "1" }, { key: "G" }, { key: "V" });
  await ui.press({ key: "1" }, { key: "0" }, { key: "k" });

  await ui.frame({ type: "output", data: "\r\nnew a\r\nnew b\r\nnew c" });
  await ui.press({ key: " " }, { key: "c" });
  await screen.findByRole("textbox", { name: "指示" });
  act(() => ui.controller.replacePromptText("直して"));
  await act(async () => ui.controller.submitPrompt("直して"));

  expect(ui.requests).toEqual([
    {
      kind: "instruction",
      text: "直して",
      quote: {
        kind: "terminal",
        text: Array.from({ length: 8 }, (_, index) => `line ${index + 9}`).join("\n"),
        mode: "line",
      },
    },
  ]);
});

it("Normal で選んでいるあいだに端末の行の数が変わると、選択を抜けてカーソルのブロックが端末のカーソルの位置へ移る", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "one\r\ntwo" });
  normal(ui);
  await ui.press({ key: "g" }, { key: "g" }, { key: "v" });

  act(() => ui.term().resize(20, 6));

  expect({
    mode: ui.controller.snapshot().mode,
    last: ui.surfaceCalls.at(-1),
    block: blockAt(),
  }).toEqual({
    mode: "NORMAL",
    last: "clearSelection",
    block: { left: "36px", top: "16px", text: "" },
  });
});

const resizesSent = (ui: ReturnType<typeof mount>) =>
  ui.send.mock.calls.map(([frame]) => frame).filter((frame) => frame.type === "resize");

it.each([
  { cover: "Space の候補", open: (ui: ReturnType<typeof mount>) => ui.press({ key: " " }) },
  { cover: "検索の欄", open: (ui: ReturnType<typeof mount>) => ui.press({ key: "/" }) },
  {
    cover: "y / n の確認",
    open: (ui: ReturnType<typeof mount>) =>
      act(async () => {
        ui.controller.confirm("消しますか?", ui.controller.context(), () => {});
      }),
  },
  {
    cover: "メッセージ",
    open: (ui: ReturnType<typeof mount>) =>
      act(async () => {
        ui.controller.notify("見つかりません: foo");
      }),
  },
])(
  "Normal で選んで $cover を出しているあいだに端末の画面が縮んでも、端末の大きさを変えず、選択とカーソルが残る",
  async ({ open }) => {
    const ui = mount();
    await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "hello world\r\n$ " });
    normal(ui);
    await ui.press({ key: "g" }, { key: "g" }, { key: "v" }, { key: "e" });
    await open(ui);

    ui.resizeHost(20, 3);

    expect({
      rows: ui.term().rows,
      position: ui.controller.windowPosition("main"),
      selection: ui.surfaceCalls.at(-1),
      resizes: resizesSent(ui),
    }).toEqual({
      rows: 4,
      position: { line: 0, column: 4, topLine: 0 },
      selection: "select 0 0 5",
      resizes: [{ type: "resize", cols: 20, rows: 4 }],
    });
  },
);

it("Space の候補を出しているあいだに端末の画面の大きさが変わると、候補を閉じたときに端末の大きさを合わせ直してシェルへ送る", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "$ " });
  normal(ui);
  await ui.press({ key: " " });
  ui.resizeHost(20, 3);
  await ui.press({ key: "Escape" });

  ui.resizeHost(20, 3);

  expect({ rows: ui.term().rows, resizes: resizesSent(ui) }).toEqual({
    rows: 3,
    resizes: [
      { type: "resize", cols: 20, rows: 4 },
      { type: "resize", cols: 20, rows: 3 },
    ],
  });
});

it("ほかの分割ウィンドウに行を出しているあいだは端末の大きさを合わせ直し、自分の分割ウィンドウに行を出しているあいだだけ合わせ直さない", async () => {
  const ui = mount(undefined, null, false, undefined, [], true);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "$ " });
  normal(ui);
  act(() => {
    ui.controller.focusSplit("w2");
  });
  act(() => ui.controller.openCommand());
  act(() => {
    ui.controller.focusSplit("w1");
  });

  ui.resizeHost(20, 3);
  const otherWindow = { rows: ui.term().rows, resizes: resizesSent(ui) };

  act(() => ui.controller.openCommand());
  ui.resizeHost(20, 2);
  const ownWindow = { rows: ui.term().rows, resizes: resizesSent(ui) };

  act(() => ui.controller.closeCommand());
  ui.resizeHost(20, 2);

  expect({
    otherWindow,
    ownWindow,
    closed: { rows: ui.term().rows, resizes: resizesSent(ui) },
  }).toEqual({
    otherWindow: {
      rows: 3,
      resizes: [
        { type: "resize", cols: 20, rows: 4 },
        { type: "resize", cols: 20, rows: 3 },
      ],
    },
    ownWindow: {
      rows: 3,
      resizes: [
        { type: "resize", cols: 20, rows: 4 },
        { type: "resize", cols: 20, rows: 3 },
      ],
    },
    closed: {
      rows: 2,
      resizes: [
        { type: "resize", cols: 20, rows: 4 },
        { type: "resize", cols: 20, rows: 3 },
        { type: "resize", cols: 20, rows: 2 },
      ],
    },
  });
});

it("Normal で出力をドラッグして選ぶと v の選択になり、クリックで選択を抜けてその文字にカーソルが置かれる", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "hello world\r\n$ " });
  normal(ui);
  ui.drag({ start: { row: 0, col: 6 }, end: { row: 0, col: 10 } });
  const dragged = { mode: ui.controller.snapshot().mode, block: blockAt() };

  act(() => {
    fireEvent.mouseDown(screen.getByLabelText("ターミナルの出力"), { clientX: 29, clientY: 1 });
  });

  expect({ dragged, mode: ui.controller.snapshot().mode, block: blockAt() }).toEqual({
    dragged: { mode: "VISUAL", block: { left: "92px", top: "0px", text: "d" } },
    mode: "NORMAL",
    block: { left: "28px", top: "0px", text: "l" },
  });
});

it("Normal で最後の行の下の余白をクリックすると、カーソルは最後の行に置かれる", async () => {
  const ui = mount();
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "a\r\nb\r\nc\r\nd" });
  normal(ui);

  act(() => {
    fireEvent.mouseDown(screen.getByLabelText("ターミナルの出力"), { clientX: 13, clientY: 66 });
  });

  expect(blockAt()).toEqual({ left: "12px", top: "48px", text: "d" });
});

const homeOpened = {
  id: "term",
  cwd: "/Users/me",
  label: "ホームのディレクトリ",
  conversationId: null,
  reused: false,
};
const homeInput = { projectId: null, worktreeId: null, conversationId: null, cols: 120, rows: 40 };

async function loadTerminalScreen(workspace: ReturnType<typeof createWorktreeWorkspace>) {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    return await workspace.loadScreen(parseRoute("/terminals/term"));
  } finally {
    canvas.mockRestore();
  }
}

it("（US-068）プロジェクトを開いていない一覧で Space g を押すと、プロジェクトも worktree も会話も渡さずに開き、ターミナルの画面へ移る", async () => {
  const controller = new BufferController({ url: "/" });
  const requests: unknown[] = [];
  const fetcher = vi.fn<typeof fetch>(async (path, init) => {
    if (typeof path !== "string") throw new Error("URL は文字列で指定します");
    if (path !== "/api/terminals" || typeof init?.body !== "string")
      throw new Error(`予定外の取得先: ${path}`);
    requests.push(JSON.parse(init.body));
    return Response.json(homeOpened, { status: 201 });
  });
  const workspace = createWorktreeWorkspace({
    browser: window,
    controller,
    api: createWorktreeApi(fetcher),
    conversations: createConversationApi(fetcher),
    stockSession: vi.fn(),
  });
  const unregister = workspace.start();
  try {
    await controller.run("terminal.open");
    expect({
      requests,
      url: controller.options.url,
      notice: controller.snapshot().notice,
      project: workspace.screenProject(parseRoute("/terminals/term")),
      screen: (await loadTerminalScreen(workspace))?.kind,
    }).toEqual({
      requests: [homeInput],
      url: "/terminals/term",
      notice: null,
      project: null,
      screen: "ready",
    });
  } finally {
    unregister();
    window.sessionStorage.removeItem("mantra:terminal:term");
  }
});

it("ホームのディレクトリのターミナルの画面の見出しは、プロジェクト名を付けずに出す", () => {
  expect(terminalTitle({ ...record, projectName: null, opened: homeOpened })).toBe(
    "ターミナル  ホームのディレクトリ",
  );
});

it("ホームのディレクトリで終わったターミナルを開き直すと、worktree の一覧を読まずに同じ入力で開く", async () => {
  const api = {
    list: vi.fn(async () => []),
    openTerminal: vi.fn(async () => ({ ...homeOpened, id: "next" })),
  };
  const restart = createTerminalRestart(api, async () => null);
  const home = { opened: homeOpened, input: homeInput, projectName: null };

  expect({
    restarted: await restart(home),
    listed: api.list.mock.calls,
    opened: api.openTerminal.mock.calls,
  }).toEqual({
    restarted: { ...home, opened: { ...homeOpened, id: "next" } },
    listed: [],
    opened: [[homeInput]],
  });
});

function treeWorkspace(
  terminalResponse: () => Promise<Response>,
  space?: { id: string; projectIds: string[] },
) {
  const controller = new BufferController({ url: "/projects/p" });
  const requests: unknown[] = [];
  const fetcher = vi.fn<typeof fetch>(async (path, init) => {
    if (typeof path !== "string") throw new Error("URL は文字列で指定します");
    if (path !== "/api/terminals" || typeof init?.body !== "string")
      throw new Error(`予定外の取得先: ${path}`);
    requests.push(JSON.parse(init.body));
    return terminalResponse();
  });
  const workspace = createWorktreeWorkspace({
    space,
    browser: window,
    controller,
    api: createWorktreeApi(fetcher),
    conversations: createConversationApi(fetcher),
    stockSession: vi.fn(),
  });
  const urlsAtJump: (string | undefined)[] = [];
  const pushJump = () => {
    urlsAtJump.push(controller.options.url);
  };
  return { controller, requests, workspace, urlsAtJump, pushJump };
}

it("（US-068）ツリーの worktree のターミナルの行から開くと、その worktree を渡して開き、移る前の画面で位置を積んでからターミナルの画面へ移る", async () => {
  const storageKey = "mantra:terminal:term";
  window.sessionStorage.removeItem(storageKey);
  const tree = treeWorkspace(async () => Response.json(record.opened, { status: 201 }));
  try {
    await tree.workspace.openFromTree(
      { projectId: "p", projectName: "demo", worktreeId: "w" },
      tree.pushJump,
    );
    expect({
      requests: tree.requests,
      url: tree.controller.options.url,
      project: tree.workspace.screenProject(parseRoute("/terminals/term")),
      urlsAtJump: tree.urlsAtJump,
    }).toEqual({
      requests: [{ projectId: "p", worktreeId: "w", conversationId: null, cols: 120, rows: 40 }],
      url: "/terminals/term",
      project: { id: "p", name: "demo" },
      urlsAtJump: ["/projects/p"],
    });
  } finally {
    window.sessionStorage.removeItem(storageKey);
  }
});

it("ツリーの行からターミナルを開く応答を待つあいだに別の画面へ移ると、応答の後もターミナルの画面へ移らず、位置も積まない", async () => {
  let respond!: (response: Response) => void;
  const tree = treeWorkspace(() => new Promise<Response>((resolve) => (respond = resolve)));
  const opening = tree.workspace.openFromTree(
    { projectId: "p", projectName: "demo", worktreeId: null },
    tree.pushJump,
  );
  try {
    await waitFor(() => expect(tree.requests).toHaveLength(1));
    await tree.controller.navigate("/");
    respond(Response.json(record.opened, { status: 201 }));
    await opening;
    expect({ url: tree.controller.options.url, urlsAtJump: tree.urlsAtJump }).toEqual({
      url: "/",
      urlsAtJump: [],
    });
  } finally {
    window.sessionStorage.removeItem("mantra:terminal:term");
  }
});

it("（US-068）ターミナルを終える口は DELETE /api/terminals/:id を送り、204 の応答で何も返さない", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  const result = await createWorktreeApi(fetcher).endTerminal("t1");
  expect({
    result,
    requests: fetcher.mock.calls.map(([path, init]) => [path, init?.method]),
  }).toEqual({ result: undefined, requests: [["/api/terminals/t1", "DELETE"]] });
});

it("同じシェルでもプロジェクトの記録をホームの表示先や移動後の表示先に引き継がない", async () => {
  window.sessionStorage.clear();
  const open = (id: string, projectIds: string[]) =>
    treeWorkspace(async () => Response.json(homeOpened), { id, projectIds }).workspace;
  const first = open("A", ["p"]);
  const route = parseRoute("/terminals/term");
  try {
    await first.openFromTree({ projectId: null, projectName: null, worktreeId: null }, () => {});
    await first.openFromTree({ projectId: "p", projectName: "仕事", worktreeId: null }, () => {});
    const second = open("B", []);
    const moved = open("A", []);
    expect([
      first.screenProject(route),
      second.screenProject(route),
      moved.screenProject(route),
      (await loadTerminalScreen(second))?.kind,
    ]).toEqual([{ id: "p", name: "仕事" }, null, null, "ready"]);
    await first.openFromTree({ projectId: null, projectName: null, worktreeId: null }, () => {});
    expect(first.screenProject(route)).toBeNull();
  } finally {
    window.sessionStorage.clear();
  }
});
it("シェルを開き直したら新しい識別子で所属を確認する画面へ履歴を置き換える", async () => {
  const ui = mount();
  const next = { ...record, opened: { ...record.opened, id: "new" } };
  ui.restart.mockResolvedValue(next);
  const navigate = vi.fn();
  ui.controller.options.navigate = navigate;
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "" });
  await ui.frame({ type: "exit", code: 0, signal: null });
  await ui.press({ key: "i" });
  await waitFor(() => expect(ui.remember).toHaveBeenCalledWith(next));
  expect(navigate.mock.calls).toEqual([["/terminals/new", undefined, true]]);
});

it("複数打の途中で設定が変わると xterm が返した制御列を一度だけ送る", async () => {
  const ui = mount(undefined, null, false, undefined, [
    { keys: "<Home>j", context: "terminal", to: { action: "terminal.normal" } },
  ]);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "output" });
  const onKey = ui.key.mock.calls[0][0] as (event: KeyboardEvent) => boolean;
  const sent = () => ui.send.mock.calls.filter(([frame]) => frame.type === "input");
  if (onKey(new KeyboardEvent("keydown", { key: "Home" }))) ui.data("\x1bOH");
  expect(sent()).toEqual([]);
  await act(() => ui.controller.command("tmap jk terminal.normal"));
  expect(sent()).toEqual([[{ type: "input", data: "\x1bOH" }]]);
});

it("再接続時に端末が消えていたら割り当て直したキーでの起動を案内する", async () => {
  const ui = mount(undefined, null, false, undefined, [
    { keys: "i", context: "normal", to: null },
    { keys: "a", context: "normal", to: null },
    { keys: "T", context: "normal", to: { action: "prompt.open" } },
  ]);
  await ui.disconnect();
  expect(
    screen.getByText(
      "ターミナルは終了しています (画面のサーバーが再起動しました)。T で新しく開きます",
    ),
  ).toBeVisible();
});

it("ターミナルの分割ウィンドウで入力中のキーはプログラムへ届き、Ctrl+] で Normal に移って Ctrl+w j で下の分割ウィンドウへ移ると移った先がキーを受ける", async () => {
  const ui = mount(undefined, null, false, undefined, [], true);
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "output" });
  const onKey = ui.key.mock.calls[0][0] as (event: KeyboardEvent) => boolean;
  const sent = () => ui.send.mock.calls.filter(([frame]) => frame.type === "input");
  expect(onKey(new KeyboardEvent("keydown", { key: "a" }))).toBe(true);
  ui.data("a");
  expect(sent()).toEqual([[{ type: "input", data: "a" }]]);
  act(() => {
    onKey(new KeyboardEvent("keydown", { key: "]", ctrlKey: true }));
  });
  expect(ui.controller.snapshot().mode).toBe("NORMAL");
  await ui.press({ key: "w", ctrlKey: true }, { key: "j" });
  expect({
    split: ui.controller.snapshot().splitId,
    active: ui.controller.snapshot().active,
  }).toEqual({ split: "w2", active: "main" });
  act(() => {
    fireEvent.keyDown(document.activeElement!, { key: "G" });
  });
  expect(ui.controller.windowPosition("main")?.line).toBe(2);
});

it("背景の分割ウィンドウのターミナルは自分の分割にウィンドウを登録し、フォーカスを移したあとキーを受ける", async () => {
  const ui = mount(undefined, null, false, undefined, [], "background");
  await ui.frame({ type: "snapshot", cols: 20, rows: 4, data: "line 1\r\nline 2\r\nline 3" });
  act(() => {
    ui.controller.focusSplit("w2");
  });
  act(() => {
    ui.controller.focus("main");
  });
  normal(ui);
  await ui.press({ key: "G" });
  expect({
    split: ui.controller.snapshot().splitId,
    active: ui.controller.snapshot().active,
    line: ui.controller.windowPosition("main")?.line,
  }).toEqual({ split: "w2", active: "main", line: 2 });
});

function conversationWorkspace(
  destinationFor: (id: string) => string | null,
  initialUrl = "/conversations/c1",
  beforeStart?: (controller: BufferController) => void,
  timeline?: (id: string) => NonNullable<ProgressResponse["timeline"]>,
) {
  const controller = new BufferController({ url: initialUrl });
  const sent: { id: string; body: string }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/messages") && init?.method === "POST") {
      sent.push({
        id: url.split("/").at(-2)!,
        body: typeof init.body === "string" ? init.body : "",
      });
      return Response.json({ result: "delivered", queueItem: null });
    }
    if (url.includes("/events"))
      return Response.json({
        events: [
          {
            seq: 1,
            createdAt: 0,
            type: "assistant_text",
            payload: { text: "会話の本文", parent_tool_use_id: null },
          },
        ],
        hasMore: false,
        lastSeq: 1,
      });
    if (url.endsWith("/api/projects")) return Response.json({ projects: [] });
    const id = url.split("/").at(-1)!;
    return Response.json({
      conversation: {
        id,
        projectId: "p1",
        projectName: "demo",
        title: `会話 ${id}`,
        kind: "chat",
        apiProvider: null,
        agent: "claude",
        parentConversationId: null,
        cwd: "/repo",
        worktree: null,
        runState: "idle",
        stopReason: null,
        resetsAt: null,
        lastSeq: 1,
        lastReadSeq: 0,
        lastPosition: null,
        closedAt: null,
      },
      draft: null,
      queue: [],
      pendingAnswers: null,
      pendingPermission: null,
      backgroundWait: null,
    });
  });
  const api = createConversationApi(fetcher);
  const socket = (): RealtimeSocket => ({
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
    send() {},
    close() {},
  });
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    socket,
    {
      progress: {
        api: async (target) => ({
          conversationId: target.id,
          activity: null,
          readError: null,
          timeline: timeline?.(target.id) ?? {
            defaultTreeId: null,
            trees: [],
            tasks: [],
            history: [],
            recap: null,
            reports: [{ at: 1, text: `${target.id} のタイムライン` }],
            comments: [],
            unresolvedComments: [],
          },
        }),
        storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      },
      terminalDestination: destinationFor,
    },
  );
  beforeStart?.(controller);
  return { controller, workspace, sent, stop: workspace.start() };
}

it("タイムラインを右のウィンドウに開いた会話で :new terminal を実行すると、新しい分割ウィンドウにターミナルが開き、右のウィンドウのタイムラインは閉じずにそのまま出て、フォーカスを移しても出たままになる", async () => {
  const { controller, workspace, stop } = conversationWorkspace((id) =>
    id === "t1" ? "c1" : null,
  );
  const rendered = render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => <div>{id}</div>}
      renderRight={(view) => workspace.renderRight(view)}
    />,
  );
  try {
    await act(async () => {
      await workspace.loadScreen({ kind: "conversation", id: "c1" }, "w1");
    });
    await act(async () => {
      controller.openRight({ view: "timeline", target: "c1" });
      controller.focus("main");
      await controller.openInNewSplit("vertical", "/terminals/t1", "terminal");
    });
    const [conversation, terminal] = controller.splitWindows.ids();
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    act(() => {
      controller.focusSplit(conversation);
    });
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    act(() => {
      controller.focusSplit(terminal);
    });
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    expect(controller.right.current).toEqual({ view: "timeline", target: "c1" });
  } finally {
    rendered.unmount();
    stop();
  }
});

it("タイムラインを右に開いたまま、送り先の違うターミナルの分割ウィンドウへフォーカスを移すと、その送り先の会話のタイムラインに切り替わり、戻すと元の会話のタイムラインに戻る", async () => {
  const { controller, workspace, stop } = conversationWorkspace((id) =>
    id === "t1" ? "c2" : null,
  );
  const rendered = render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => <div>{id}</div>}
      renderRight={(view) => workspace.renderRight(view)}
    />,
  );
  try {
    await act(async () => {
      await workspace.loadScreen({ kind: "conversation", id: "c1" }, "w1");
    });
    await act(async () => {
      controller.openRight({ view: "timeline", target: "c1" });
      controller.focus("main");
      await controller.openInNewSplit("vertical", "/terminals/t1", "terminal");
    });
    const [conversation, terminal] = controller.splitWindows.ids();
    await waitFor(() => expect(screen.getByText("c2 のタイムライン")).toBeVisible());
    expect(controller.right.current).toEqual({ view: "timeline", target: "c2" });
    act(() => {
      controller.focusSplit(conversation);
    });
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    expect(controller.right.current).toEqual({ view: "timeline", target: "c1" });
    act(() => {
      controller.focusSplit(terminal);
    });
    await waitFor(() => expect(screen.getByText("c2 のタイムライン")).toBeVisible());
    expect(controller.right.current).toEqual({ view: "timeline", target: "c2" });
  } finally {
    rendered.unmount();
    stop();
  }
});

it("会話 c1 のタイムラインを右に出したまま :new terminal で w2 を開くと、w2 にフォーカスして timeline.next / timeline.continue / timeline.task が効き、w1 を閉じた後も w2 で効く", async () => {
  const tree = (id: string, title: string) => ({
    id,
    title,
    status: "pending" as const,
    completed: 0,
    startedAt: null,
    parts: { pending: 1, in_progress: 0, blocked: 0, completed: 0 },
    leaves: { pending: 1, in_progress: 0, blocked: 0, completed: 0, total: 1 },
  });
  const task = (id: string, title: string) => ({
    id,
    parent: null,
    title,
    status: "pending" as const,
    completed: 0,
    weight: 1,
    units: "0 / 1",
    firstInProgressAt: null,
    lastCompletedAt: null,
    workTimeMs: null,
    growingSince: null,
  });
  const { controller, workspace, sent, stop } = conversationWorkspace(
    (id) => (id === "t1" ? "c1" : null),
    "/conversations/c1",
    undefined,
    (id) => ({
      defaultTreeId: "A",
      trees: [tree("A", "木 A"), tree("B", "木 B")],
      tasks: [task("A", "木 A"), task("B", "木 B")],
      history: [],
      recap: null,
      reports: [{ at: 1, text: `${id} のタイムライン` }],
      comments: [],
      unresolvedComments: [],
    }),
  );
  const rendered = render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => <div>{id}</div>}
      renderRight={(view) => workspace.renderRight(view)}
    />,
  );
  try {
    await act(async () => {
      await workspace.loadScreen({ kind: "conversation", id: "c1" }, "w1");
    });
    await act(async () => {
      controller.openRight({ view: "timeline", target: "c1" });
      controller.focus("main");
      await controller.openInNewSplit("vertical", "/terminals/t1", "terminal");
    });
    const [w1, w2] = controller.splitWindows.ids();
    const pane = () =>
      within(screen.getByRole("region", { name: "タイムライン" })).getByRole("listbox");
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    await waitFor(() => expect(itemTexts(pane())).toContain("タスク名  1 / 2  木 A"));

    await act(() =>
      controller.run("timeline.next", { window: "right", view: "timeline", line: 0 }),
    );
    await waitFor(() => expect(itemTexts(pane())).toContain("タスク名  2 / 2  木 B"));
    await act(() =>
      controller.run("timeline.continue", { window: "right", view: "timeline", line: 0 }),
    );
    const taskLine = controller.windowLines("right").findIndex((line) => line.id === "B");
    act(() => controller.place("right", taskLine, 0));
    await act(() => controller.run("timeline.task", controller.context("right")));
    const opened = {
      split: controller.snapshot().splitId,
      right: controller.right.current,
      sent: sent.map(({ id, body }) => [id, (JSON.parse(body) as { text: string }).text]),
    };

    act(() => {
      controller.focusSplit(w1);
    });
    act(() => {
      controller.closeSplitWindow();
    });
    act(() => controller.focus("right"));
    await act(() => controller.run("view.prev"));
    await waitFor(() => expect(itemTexts(pane())).toContain("タスク名  2 / 2  木 B"));
    await act(() =>
      controller.run("timeline.prev", { window: "right", view: "timeline", line: 0 }),
    );
    await waitFor(() => expect(itemTexts(pane())).toContain("タスク名  1 / 2  木 A"));
    expect({
      opened,
      closed: {
        split: controller.snapshot().splitId,
        ids: controller.splitWindows.ids(),
        w2,
      },
    }).toEqual({
      opened: {
        split: w2,
        right: { view: "timeline-task", target: "c1" },
        sent: [["c1", "タイムラインのタスクツリー「木 B」の作業を続けてください。"]],
      },
      closed: { split: w2, ids: [w2], w2 },
    });
  } finally {
    rendered.unmount();
    stop();
  }
});

it("ターミナルの画面を直接開くと、送り先の会話を読み込んでいなくても右のウィンドウにその会話のタイムラインを出せる", async () => {
  const { workspace, stop } = conversationWorkspace(
    (id) => (id === "t1" ? "c1" : null),
    "/terminals/t1",
    (controller) => controller.openRight({ view: "timeline", target: "c1" }),
  );
  const rendered = render(<>{workspace.renderRight({ view: "timeline", target: "c1" })}</>);
  try {
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
  } finally {
    rendered.unmount();
    stop();
  }
});

it("会話の画面を操作中にターミナルの分割ウィンドウへフォーカスを移すと、送り先の会話のタイムラインを右のウィンドウに出せる", async () => {
  const { controller, workspace, stop } = conversationWorkspace((id) =>
    id === "t1" ? "c1" : null,
  );
  const rendered = render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => <div>{id}</div>}
      renderRight={(view) => workspace.renderRight(view)}
    />,
  );
  try {
    await act(async () => {
      controller.openRight({ view: "timeline", target: "c1" });
      await controller.openInNewSplit("vertical", "/terminals/t1", "terminal");
    });
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
  } finally {
    rendered.unmount();
    stop();
  }
});

it("会話 A から開いたターミナルの分割ウィンドウを会話 B から :new terminal で開き直すと、送り先が会話 B に替わり、その分割ウィンドウのタイムラインは会話 B のものになる", async () => {
  const controller = new BufferController({ url: "/conversations/c1" });
  controller.openRight({ view: "timeline", target: "c1" });
  controller.focus("main");
  await controller.openInNewSplit("vertical", "/terminals/t1", "terminal");
  const previous = {
    opened: {
      id: "t1",
      cwd: "/repo",
      label: "worktree: demo",
      conversationId: "c1",
      reused: false,
    },
    input: { projectId: "p1", worktreeId: null, conversationId: "c1", cols: 120, rows: 40 },
    projectName: "demo",
  };
  window.sessionStorage.setItem("mantra:terminal:t1", JSON.stringify(previous));
  const openTerminal = vi.fn(async () => ({
    id: "t1",
    cwd: "/repo",
    label: "worktree: demo",
    conversationId: "c2",
    reused: true,
  }));
  const workspace = createWorktreeWorkspace({
    browser: window,
    controller,
    api: { openTerminal } as unknown as WorktreeApi,
    conversations: {
      get: async () => ({ conversation: { id: "c2", title: "会話 B" } }),
      projects: async () => [],
    } as unknown as Pick<ConversationApi, "get" | "projects">,
    stockSession: vi.fn(),
  });
  try {
    const input = {
      projectId: "p1",
      worktreeId: null,
      conversationId: "c2",
      cols: 120,
      rows: 40,
    };
    const opened = await workspace.openTerminal(input);
    workspace.rememberTerminal({ opened, input, projectName: "demo" });
    expect({
      current: controller.right.current,
      stored: controller.positions.right()?.current,
      memory: controller.positions.screen("/terminals/t1"),
    }).toEqual({
      current: { view: "timeline", target: "c2" },
      stored: { view: "timeline", target: "c2" },
      memory: { active: "main" },
    });
  } finally {
    window.sessionStorage.removeItem("mantra:terminal:t1");
  }
});

it("会話を開いていないプロジェクトの画面から :new terminal で開いたターミナルにフォーカスがあるとき、右のウィンドウのタイムラインは会話を開くよう案内する", async () => {
  const { controller, workspace, stop } = conversationWorkspace(() => null);
  const rendered = render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => <div>{id}</div>}
      renderRight={(view) => workspace.renderRight(view)}
    />,
  );
  try {
    await act(async () => {
      controller.changeScreen("/projects/p1");
      await controller.openInNewSplit("vertical", "/terminals/t1", "terminal");
    });
    await act(async () => {
      await controller.run("timeline.open");
    });
    await waitFor(() =>
      expect(screen.getByText("会話を開くと、タイムラインを使えます。")).toBeVisible(),
    );
    expect(controller.right.current).toEqual({ view: "timeline", target: "" });
  } finally {
    rendered.unmount();
    stop();
  }
});

it("ターミナルの送り先の会話が無くなると、右のウィンドウのタイムラインが案内に替わる", async () => {
  const key = "mantra:terminal:t1";
  window.sessionStorage.setItem(
    key,
    JSON.stringify({
      opened: {
        id: "t1",
        cwd: "/repo",
        label: "worktree: demo",
        conversationId: "c1",
        reused: false,
      },
      input: { projectId: "p1", worktreeId: null, conversationId: "c1", cols: 120, rows: 40 },
      projectName: "demo",
    }),
  );
  const { controller, workspace, stop } = terminalRightWorkspace({ url: "/terminals/t1" });
  const worktrees = createWorktreeWorkspace({
    browser: window,
    controller,
    api: { openTerminal: vi.fn() } as unknown as WorktreeApi,
    conversations: {
      get: vi.fn(),
      projects: vi.fn(async () => []),
    } as unknown as Pick<ConversationApi, "get" | "projects">,
    stockSession: vi.fn(),
  });
  controller.openRight({ view: "timeline", target: "c1" });
  const rendered = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) => <div>{id}</div>}
        renderRight={(next) => workspace.renderRight(next)}
      />
    </SWRConfig>,
  );
  try {
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    await act(async () => {
      worktrees.rememberTerminal({
        opened: {
          id: "t1",
          cwd: "/repo",
          label: "worktree: demo",
          conversationId: null,
          reused: true,
        },
        input: { projectId: "p1", worktreeId: null, conversationId: null, cols: 120, rows: 40 },
        projectName: "demo",
      });
    });
    await waitFor(() =>
      expect(screen.getByText("会話を開くと、タイムラインを使えます。")).toBeVisible(),
    );
    expect(controller.right.current).toEqual({ view: "timeline", target: "c1" });
  } finally {
    rendered.unmount();
    stop();
    window.sessionStorage.removeItem(key);
  }
});

it("保存したターミナルの記録から送り先の会話を読み、記録が無いかホームのときは null を返す", async () => {
  const controller = new BufferController({ url: "/conversations/c1" });
  const workspace = createWorktreeWorkspace({
    browser: window,
    controller,
    api: { openTerminal: vi.fn() } as unknown as WorktreeApi,
    conversations: {
      get: vi.fn(),
      projects: vi.fn(async () => []),
    } as unknown as Pick<ConversationApi, "get" | "projects">,
    stockSession: vi.fn(),
  });
  const saved = {
    opened: {
      id: "t1",
      cwd: "/repo",
      label: "worktree: demo",
      conversationId: "c1",
      reused: false,
    },
    input: { projectId: "p1", worktreeId: null, conversationId: "c1", cols: 120, rows: 40 },
    projectName: "demo",
  };
  const home = {
    opened: { id: "t2", cwd: "/home", label: "~", conversationId: null, reused: false },
    input: { projectId: null, worktreeId: null, conversationId: null, cols: 120, rows: 40 },
    projectName: null,
  };
  window.sessionStorage.setItem("mantra:terminal:t1", JSON.stringify(saved));
  window.sessionStorage.setItem("mantra:terminal:home:t2", JSON.stringify(home));
  try {
    expect({
      saved: workspace.terminalDestination("t1"),
      missing: workspace.terminalDestination("t9"),
      home: workspace.terminalDestination("t2"),
    }).toEqual({ saved: "c1", missing: null, home: null });
  } finally {
    window.sessionStorage.removeItem("mantra:terminal:t1");
    window.sessionStorage.removeItem("mantra:terminal:home:t2");
  }
});

it("ターミナルを開き直して送り先が無くなったときは、右のウィンドウを閉じずに案内を出す", async () => {
  const controller = new BufferController({ url: "/terminals/t1" });
  controller.openRight({ view: "timeline", target: "c1" });
  controller.focus("main");
  window.sessionStorage.setItem(
    "mantra:terminal:t1",
    JSON.stringify({
      opened: {
        id: "t1",
        cwd: "/repo",
        label: "worktree: demo",
        conversationId: "c1",
        reused: false,
      },
      input: { projectId: "p1", worktreeId: null, conversationId: "c1", cols: 120, rows: 40 },
      projectName: "demo",
    }),
  );
  const workspace = createWorktreeWorkspace({
    browser: window,
    controller,
    api: {
      openTerminal: vi.fn(async () => ({
        id: "t1",
        cwd: "/repo",
        label: "worktree: demo",
        conversationId: "c2",
        reused: true,
      })),
    } as unknown as WorktreeApi,
    conversations: {
      get: async () => {
        throw new ConversationApiError(404, "not_found", "ありません");
      },
      projects: async () => [],
    } as unknown as Pick<ConversationApi, "get" | "projects">,
    stockSession: vi.fn(),
  });
  try {
    const input = {
      projectId: "p1",
      worktreeId: null,
      conversationId: null,
      cols: 120,
      rows: 40,
    };
    const opened = await workspace.openTerminal(input);
    workspace.rememberTerminal({ opened, input, projectName: "demo" });
    expect({
      current: controller.right.current,
      destination: workspace.terminalDestination("t1"),
      stored: controller.positions.right()?.current,
    }).toEqual({
      current: { view: "timeline", target: "c1" },
      destination: null,
      stored: { view: "timeline", target: "c1" },
    });
  } finally {
    window.sessionStorage.removeItem("mantra:terminal:t1");
  }
});

function terminalRightWorkspace(
  options: {
    positions?: PositionStore;
    url?: string;
    destination?: (id: string) => string | null;
    failFirst?: string;
  } = {},
) {
  const controller = new BufferController({
    url: options.url ?? "/conversations/c1",
    positions: options.positions,
  });
  const events = [
    {
      seq: 1,
      createdAt: 0,
      type: "user_message",
      payload: { text: "調べて", images: [], origin: "developer" },
    },
    {
      seq: 2,
      createdAt: 0,
      type: "tool_use",
      payload: {
        tool_use_id: "agent",
        name: "Agent",
        input: { description: "期限を調べる", prompt: "期限を調べるの依頼" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 3,
      createdAt: 0,
      type: "subagent_started",
      payload: {
        task_id: "agent",
        run_id: null,
        agent_tool_use_id: "agent",
        tool_use_id: "agent",
        background: true,
        description: "",
        subagent_type: null,
        prompt: null,
        prompt_truncated: false,
      },
    },
    {
      seq: 4,
      createdAt: 0,
      type: "tool_use",
      payload: {
        tool_use_id: "bash",
        name: "Bash",
        input: { command: "vp test --run" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 5,
      createdAt: 0,
      type: "background_tasks",
      payload: {
        tasks: [
          {
            task_id: "task1",
            task_type: "local_bash",
            subagent_type: null,
            parent_task_id: null,
            description: "テスト",
            counted: "alive",
            started_at: 5000,
            last_activity_at: null,
            tool_use_id: "bash",
          },
        ],
      },
    },
  ];
  const snapshot = (id: string, kind: string, parent: string | null) => ({
    conversation: {
      id,
      projectId: "p1",
      projectName: "demo",
      title: `会話 ${id}`,
      kind,
      apiProvider: null,
      agent: "claude",
      parentConversationId: parent,
      cwd: "/repo",
      worktree: null,
      runState: "idle",
      stopReason: null,
      resetsAt: null,
      lastSeq: 5,
      lastReadSeq: 0,
      lastPosition: null,
      closedAt: null,
    },
    draft: null,
    queue: [],
    pendingAnswers: null,
    pendingPermission: null,
    backgroundWait: null,
  });
  let failures = options.failFirst ? 1 : 0;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/background-tasks/"))
      return Response.json({ output: "ok", total_bytes: 2, truncated: false });
    if (
      failures > 0 &&
      options.failFirst &&
      url.includes(`/conversations/${options.failFirst}`) &&
      !url.includes("/events")
    ) {
      failures -= 1;
      return Response.json(
        { error: { code: "unavailable", message: "一時的な失敗" } },
        { status: 503 },
      );
    }
    if (url.includes("/conversations/t1/events"))
      return Response.json({
        events: [
          {
            seq: 1,
            createdAt: 0,
            type: "assistant_text",
            payload: { text: "スレッドの本文", parent_tool_use_id: null },
          },
        ],
        hasMore: false,
        lastSeq: 1,
      });
    if (url.includes("/conversations/c1/events"))
      return Response.json({ events, hasMore: false, lastSeq: 5 });
    if (url.endsWith("/api/projects")) return Response.json({ projects: [] });
    if (url.includes("/conversations/t1")) return Response.json(snapshot("t1", "thread", "c1"));
    return Response.json(snapshot("c1", "chat", null));
  });
  const api = createConversationApi(fetcher);
  const socket = (): RealtimeSocket => ({
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
    send() {},
    close() {},
  });
  const filesApi = {
    list: vi.fn(async () => ({ files: ["README.md"], changed: [], truncated: false })),
    content: vi.fn(async (_id: string, path: string) => ({
      path,
      kind: "text",
      size: 5,
      content: "hello",
    })),
    search: vi.fn(),
    changes: vi.fn(),
    threads: vi.fn(async () => []),
    open: vi.fn(),
  } as unknown as FilesApi;
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    socket,
    {
      files: filesApi,
      projectFiles: filesApi,
      progress: {
        api: async (target) => ({
          conversationId: target.id,
          activity: null,
          readError: null,
          timeline: {
            defaultTreeId: null,
            trees: [],
            tasks: [],
            history: [],
            recap: null,
            reports: [{ at: 1, text: `${target.id} のタイムライン` }],
            comments: [],
            unresolvedComments: [],
          },
        }),
        storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      },
      lifecycle: { api: createLifecycleApi(fetcher) },
      terminalDestination: options.destination ?? ((id) => (id === "t1" ? "c1" : null)),
    },
  );
  return { controller, workspace, fetcher, stop: workspace.start() };
}

it("会話もターミナルも開いていない画面で Space t を押すと、右のウィンドウに会話を開くよう案内する", async () => {
  const { controller, workspace, stop } = terminalRightWorkspace({ destination: () => null });
  const rendered = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) => <div>{id}</div>}
        renderRight={(view) => workspace.renderRight(view)}
      />
    </SWRConfig>,
  );
  try {
    await act(async () => {
      controller.changeScreen("/projects/p1");
    });
    await act(async () => {
      await controller.run("timeline.open");
    });
    await waitFor(() =>
      expect(screen.getByText("会話を開くと、タイムラインを使えます。")).toBeVisible(),
    );
    expect(controller.right.current).toEqual({ view: "timeline", target: "" });
  } finally {
    rendered.unmount();
    stop();
  }
});

it.each([
  {
    name: "スレッド",
    view: { view: "thread", target: "t1", parent: "c1" },
    region: "スレッド: 会話 t1",
  },
  {
    name: "サブエージェントの表示",
    view: { view: "subagent", target: "c1/agent", parent: "c1" },
    region: "サブエージェント: 期限を調べる",
  },
  {
    name: "コマンドの表示",
    view: { view: "command", target: "c1/task1", parent: "c1" },
    region: "コマンド: テスト",
  },
  {
    name: "ファイルツリー",
    view: { view: "file-tree", target: "c1" },
    region: "ファイル",
  },
])(
  "会話の右のウィンドウに $name を開いたまま :new terminal すると、ターミナルの分割ウィンドウでもその表示が出る",
  async ({ view, region }) => {
    const { controller, workspace, stop } = terminalRightWorkspace();
    const rendered = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Layout
          controller={controller}
          main={null}
          renderSplit={(id) => <div>{id}</div>}
          renderRight={(next) => workspace.renderRight(next)}
        />
      </SWRConfig>,
    );
    try {
      await act(async () => {
        await workspace.loadScreen({ kind: "conversation", id: "c1" }, "w1");
      });
      await act(async () => {
        controller.openRight(view);
        controller.focus("main");
        await controller.openInNewSplit("vertical", "/terminals/t1", "terminal");
      });
      await waitFor(() => expect(screen.getByRole("region", { name: region })).toBeVisible());
      if (region === "スレッド: 会話 t1")
        expect(await screen.findByText("スレッドの本文", { exact: true })).toBeVisible();
    } finally {
      rendered.unmount();
      stop();
    }
  },
);

it.each([
  {
    name: "サブエージェントの一覧",
    view: { view: "subagents", target: "c1", parent: "c1" },
    region: "サブエージェント: 会話 c1",
    text: "期限を調べる",
  },
  {
    name: "サブエージェントの表示",
    view: { view: "subagent", target: "c1/agent", parent: "c1" },
    region: "サブエージェント: 期限を調べる",
    text: "期限を調べるの依頼",
  },
  {
    name: "コマンドの一覧",
    view: { view: "commands", target: "c1", parent: "c1" },
    region: "コマンド: 会話 c1",
    text: "テスト",
  },
  {
    name: "コマンドの表示",
    view: { view: "command", target: "c1/task1", parent: "c1" },
    region: "コマンド: テスト",
    text: "vp test --run",
  },
  {
    name: "ファイルツリー",
    view: { view: "file-tree", target: "c1" },
    region: "ファイル",
    text: "README.md",
  },
])(
  "送り先の会話を読み込んでいない状態からターミナルの分割ウィンドウで $name が中身を出す",
  async ({ view, region, text }) => {
    const { controller, workspace, stop } = terminalRightWorkspace({
      url: "/terminals/t1",
    });
    controller.openRight(view);
    const rendered = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Layout
          controller={controller}
          main={null}
          renderSplit={(id) => <div>{id}</div>}
          renderRight={(next) => workspace.renderRight(next)}
        />
      </SWRConfig>,
    );
    try {
      const panel = await screen.findByRole("region", { name: region });
      await waitFor(() => expect(within(panel).getByText(text)).toBeVisible());
    } finally {
      rendered.unmount();
      stop();
    }
  },
);

it("プロジェクトの範囲のファイルツリーを右のウィンドウに開いたまま :new terminal すると、ターミナルの分割ウィンドウでもファイルツリーが出る", async () => {
  const { controller, workspace, stop } = terminalRightWorkspace();
  const rendered = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) => <div>{id}</div>}
        renderRight={(next) => workspace.renderRight(next)}
      />
    </SWRConfig>,
  );
  try {
    await act(async () => {
      controller.openRight({ view: projectFileTreeView, target: "p1" });
      controller.focus("main");
      await controller.openInNewSplit("vertical", "/terminals/t1", "terminal");
    });
    const panel = await screen.findByRole("region", { name: "ファイル" });
    await waitFor(() => expect(within(panel).getByText("README.md")).toBeVisible());
  } finally {
    rendered.unmount();
    stop();
  }
});

it("再読み込みで背景の分割ウィンドウにファイルの画面を読み込んだあと、その分割にフォーカスすると保存していた右のタイムラインが出る", async () => {
  const positions = new PositionStore();
  const fileUrl = "/conversations/c1/file?path=README.md&line=1";
  positions.setWindowLayout({
    layout: {
      kind: "split",
      direction: "horizontal",
      children: [
        { kind: "leaf", id: "w1" },
        { kind: "leaf", id: "w2" },
      ],
    },
    focused: "w1",
    splits: [
      { id: "w1", url: "/conversations/c2", active: "main" },
      { id: "w2", url: fileUrl, active: "main" },
    ],
  });
  positions.setRight({ current: { view: "timeline", target: "c1" }, stack: [] });
  positions.setScreen("/conversations/c1/file", { active: "main" });
  const { controller, workspace, stop } = terminalRightWorkspace({
    positions,
    url: "/conversations/c2",
  });
  let background: Awaited<ReturnType<typeof workspace.loadScreen>> | undefined;
  await act(async () => {
    background = await workspace.loadScreen(parseRoute(fileUrl), "w2");
  });
  expect(background).toMatchObject({ kind: "ready" });
  const rendered = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) =>
          id === "w2" && background?.kind === "ready" ? (
            background.content
          ) : (
            <div data-other="">{id}</div>
          )
        }
        renderRight={(view) => workspace.renderRight(view)}
      />
    </SWRConfig>,
  );
  try {
    act(() => {
      controller.focusSplit("w2");
    });
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    expect({
      split: controller.snapshot().splitId,
      right: controller.right.current,
    }).toEqual({ split: "w2", right: { view: "timeline", target: "c1" } });
  } finally {
    rendered.unmount();
    stop();
  }
});

it("2 つのターミナル分割が両方 Normal モードのとき、操作中のターミナルの i と Space q / Space c は操作中のターミナルだけを変え、背景のターミナルと分割の URL を変えない", async () => {
  const controller = new BufferController({ url: "/terminals/t1" });
  await controller.openInNewSplit("vertical", "/terminals/t2", "terminal");
  act(() => {
    controller.focusSplit("w1");
  });
  const makeRecord = (id: string, conversationId: string): TerminalRecord => ({
    opened: { id, cwd: "/test", label: `worktree: ${id}`, conversationId, reused: false },
    input: { projectId: "p", worktreeId: "w", conversationId, cols: 120, rows: 40 },
    projectName: "demo",
  });
  const makePort = () => {
    const send = vi.fn();
    const handlers: ((event: KeyboardEvent) => boolean)[] = [];
    const surfaceCalls: string[] = [];
    const createSurface = vi.fn((host: HTMLDivElement, _input: (text: string) => void) => ({
      focus: () => host.focus(),
      blur: () => {},
      fit: () => ({ cols: 20, rows: 4 }),
      resize: () => {},
      write: (_text: string, done: () => void) => done(),
      reset: () => {},
      scrollToBottom: () => {},
      rows: () => ({
        length: 1,
        at: () => ({ wrapped: false, cells: [{ char: "a", width: 1 }] }),
      }),
      cursor: () => ({ row: 0, col: 0 }),
      viewport: () => ({ top: 0, height: 1 }),
      cols: () => 20,
      alternate: () => false,
      scrollToLine: () => {},
      select: () => {},
      selectLines: () => {},
      clearSelection: () => {},
      mouseReporting: () => false,
      selectionRange: () => undefined,
      onSelectionChange: () => () => {},
      onChange: () => () => {},
      marker: () => ({ line: () => 0, disposed: () => false, dispose: () => {} }),
      setNormal: (on: boolean) => surfaceCalls.push(on ? "normal" : "input"),
      geometry: () => ({ left: 0, top: 0, width: 8, height: 16 }),
      onKey: (handler: (event: KeyboardEvent) => boolean) => {
        handlers.push(handler);
      },
      observe: () => () => {},
      dispose: vi.fn(),
    }));
    const connect = vi.fn(() => ({ send, close: vi.fn() }));
    return {
      port: {
        connect,
        createSurface,
        exists: vi.fn(async () => true),
        restart: vi.fn(async () => makeRecord("t1", "c1")),
      },
      handlers,
      surfaceCalls,
      send,
    };
  };
  const first = makePort();
  const second = makePort();
  type Compose = Parameters<typeof TerminalPage>[0]["compose"];
  const compose1 = vi.fn<Compose>(async () => undefined);
  const compose2 = vi.fn<Compose>(async () => undefined);
  const remember = vi.fn();
  const rememberMode = vi.fn();
  const record1 = makeRecord("t1", "c1");
  const record2 = makeRecord("t2", "c2");
  const page = (
    port: ReturnType<typeof makePort>["port"],
    record: TerminalRecord,
    compose: typeof compose1,
  ) => (
    <TerminalPage
      initial={record}
      controller={controller}
      terminal={port}
      remember={remember}
      initialMode="input"
      rememberMode={rememberMode}
      compose={compose}
    />
  );
  render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) =>
        id === "w1" ? page(first.port, record1, compose1) : page(second.port, record2, compose2)
      }
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const split = (id: string) => document.querySelector<HTMLElement>(`[data-split-window="${id}"]`)!;
  const enterNormal = async (port: ReturnType<typeof makePort>, splitId: string) => {
    act(() => {
      controller.focusSplit(splitId);
    });
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    await act(async () => {
      port.handlers[0]!(new KeyboardEvent("keydown", { key: "]", ctrlKey: true }));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  };
  await enterNormal(first, "w1");
  await enterNormal(second, "w2");
  const normalBefore = {
    split: controller.snapshot().splitId,
    w1: split("w1").querySelector("[data-terminal-cursor]") !== null,
    w2: split("w2").querySelector("[data-terminal-cursor]") !== null,
  };
  const keys = within(split("w2")).getByLabelText("ターミナルの出力");
  const press = async (...list: KeyboardEventInit[]) =>
    act(async () => {
      for (const init of list) fireEvent.keyDown(keys, init);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  await press({ key: " " }, { key: "q" });
  await press({ key: " " }, { key: "c" });
  const afterStock = {
    compose1: compose1.mock.calls.length,
    compose2: compose2.mock.calls.map(([kind, , record]) => [kind, record.opened.id]),
    urls: controller.splitWindows.splits().map((item) => item.url),
    split: controller.snapshot().splitId,
  };
  await press({ key: "i" });
  expect({
    normalBefore,
    afterStock,
    afterInput: {
      w1: split("w1").querySelector("[data-terminal-cursor]") !== null,
      w2: split("w2").querySelector("[data-terminal-cursor]") !== null,
      urls: controller.splitWindows.splits().map((item) => item.url),
      split: controller.snapshot().splitId,
      surface2: second.surfaceCalls,
    },
  }).toEqual({
    normalBefore: { split: "w2", w1: true, w2: true },
    afterStock: {
      compose1: 0,
      compose2: [
        ["question", "t2"],
        ["instruction", "t2"],
      ],
      urls: ["/terminals/t1", "/terminals/t2"],
      split: "w2",
    },
    afterInput: {
      w1: true,
      w2: false,
      urls: ["/terminals/t1", "/terminals/t2"],
      split: "w2",
      surface2: ["normal", "input"],
    },
  });
});

it.each([
  {
    name: "サブエージェントの一覧",
    view: { view: "subagents", target: "c1", parent: "c1" },
    region: "サブエージェント: 会話 c1",
    text: "期限を調べる",
  },
  {
    name: "コマンドの一覧",
    view: { view: "commands", target: "c1", parent: "c1" },
    region: "コマンド: 会話 c1",
    text: "テスト",
  },
  {
    name: "ファイルツリー",
    view: { view: "file-tree", target: "c1" },
    region: "ファイル",
    text: "README.md",
  },
])(
  "ターミナルの分割ウィンドウの送り先の会話の読み込みが 1 回失敗しても、フォーカスを移し直すと読み込み直して $name が中身を出す",
  async ({ view, region, text }) => {
    const { controller, workspace, fetcher, stop } = terminalRightWorkspace({
      url: "/terminals/t1",
      failFirst: "c1",
    });
    controller.openRight(view);
    const rendered = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Layout
          controller={controller}
          main={null}
          renderSplit={(id) => <div>{id}</div>}
          renderRight={(next) => workspace.renderRight(next)}
        />
      </SWRConfig>,
    );
    const c1Loads = () =>
      fetcher.mock.calls.filter(([input]) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        return url.endsWith("/conversations/c1");
      }).length;
    try {
      await waitFor(() => expect(c1Loads()).toBe(1));
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => {
        await controller.openInNewSplit("vertical", "/", "none");
      });
      act(() => {
        controller.focusSplit("w1");
      });
      const panel = await screen.findByRole("region", { name: region });
      await waitFor(() => expect(within(panel).getByText(text)).toBeVisible());
      expect({
        right: controller.right.current,
        split: controller.snapshot().splitId,
        loads: c1Loads(),
      }).toEqual({ right: view, split: "w1", loads: 2 });
    } finally {
      rendered.unmount();
      stop();
    }
  },
);

it("失敗したターミナルの Normal でも、リサイズモードのあいだは Enter で再試行せず、j / k で高さを変え、Esc で終わる", async () => {
  const exists = vi.fn(async (): Promise<boolean> => {
    throw new Error("offline");
  });
  const ui = mount(exists, null, false, undefined, [], true);
  await ui.disconnect();
  await screen.findByText("ターミナルにつながりません");
  const existsCalls = exists.mock.calls.length;
  await ui.press({ key: "r", ctrlKey: true });
  const entered = ui.controller.snapshot().resize;
  const id = ui.controller.snapshot().splitId;
  const height = () => {
    const rect = layoutRects(ui.controller.snapshot().layout).get(id)!;
    return rect.bottom - rect.top;
  };
  const before = height();
  await ui.press({ key: "j" });
  const taller = height();
  await ui.press({ key: "k" });
  const shorter = height();
  await ui.press({ key: "v" });
  const modeAfterV = ui.controller.snapshot().mode;
  const stillResizing = ui.controller.snapshot().resize;
  await ui.press({ key: "Enter" });
  const afterEnter = ui.controller.snapshot().resize;
  const existsAfterEnter = exists.mock.calls.length;
  await ui.press({ key: "r", ctrlKey: true });
  await ui.press({ key: "Escape" });
  expect({
    entered,
    before,
    taller,
    shorter,
    modeAfterV,
    stillResizing,
    afterEnter,
    existsCalls,
    existsAfterEnter,
    afterEsc: ui.controller.snapshot().resize,
  }).toEqual({
    entered: "split",
    before: 0.5,
    taller: 0.55,
    shorter: 0.5,
    modeAfterV: "NORMAL",
    stillResizing: "split",
    afterEnter: null,
    existsCalls,
    existsAfterEnter: existsCalls,
    afterEsc: null,
  });
});
