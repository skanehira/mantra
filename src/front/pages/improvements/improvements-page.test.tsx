import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { getCM } from "@replit/codemirror-vim";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type {
  Improvement,
  ImprovementFile,
  ImprovementItemView,
  ImprovementsResponse,
} from "../../../shared/api/improvements";
import type { ImprovementView } from "../../../shared/settings/improvement";
import type { ServerMessage } from "../../../shared/ws";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import {
  createImprovementsStore,
  ImprovementApiError,
  type ImprovementsApi,
} from "../../lib/improvements-api";
import { improvementRight, ImprovementsPage, type ImprovementsPlace } from "./improvements-page";

const item = (extra: Partial<ImprovementItemView> = {}): ImprovementItemView => ({
  id: "i1",
  path: "docs/rule.md",
  state: "open",
  conflictResolved: false,
  replying: false,
  rejectReason: null,
  error: null,
  range: { start: 58, end: 59 },
  loosensVerification: false,
  justification: null,
  why: "- **索引を確かめる**\n  当てはまる場面: 検索を足すとき",
  cautions: [],
  diff: {
    path: "docs/rule.md",
    status: "modified",
    binary: false,
    hunks: [
      {
        oldStart: 58,
        oldLines: 2,
        newStart: 58,
        newLines: 2,
        lines: [
          { kind: "del", oldNo: 58, newNo: null, text: "古い行" },
          { kind: "del", oldNo: 59, newNo: null, text: "" },
          { kind: "add", oldNo: null, newNo: 58, text: "索引を確かめる" },
          { kind: "add", oldNo: null, newNo: 59, text: "次の行" },
        ],
      },
    ],
  },
  comments: [],
  ...extra,
});

const improvement = (extra: Partial<Improvement> = {}): Improvement => ({
  id: "imp1",
  source: "lessons",
  target: "harness",
  project: null,
  title: "索引の確認を足す",
  body: "本文",
  justification: null,
  repository: "owner/harness",
  repositoryPath: "/repo",
  defaultBranch: "main",
  branch: "mantra/improve-1",
  baseCommit: "b1",
  headCommit: "h1",
  state: "open",
  loosensVerification: false,
  createdAt: 1000,
  appliedCommit: null,
  lessons: [],
  judgments: [],
  items: [item()],
  ...extra,
});

const round = (extra: Partial<ImprovementView> = {}): ImprovementView => ({
  enabled: true,
  personalRepository: "",
  personalPaths: "",
  state: {
    lastStartedAt: 1796950000000,
    lastFinishedAt: null,
    lastKind: "daily",
    lastFullStartedAt: null,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: null,
  },
  ...extra,
});

afterEach(cleanup);

async function mount(
  options: {
    data?: ImprovementsResponse;
    round?: ImprovementView;
    api?: Partial<ImprovementsApi>;
    id?: string;
    background?: boolean;
    backgroundUrl?: string;
    place?: {
      read: () => ImprovementsPlace | null;
      remember: (place: ImprovementsPlace) => void;
    };
  } = {},
) {
  const state: ImprovementsResponse = options.data ?? {
    improvements: [improvement()],
    lastApply: null,
  };
  const listeners = new Map<string, (message?: ServerMessage) => void>();
  const api = {
    list: vi.fn(async () => structuredClone(state)),
    settings: vi.fn(async () => options.round ?? round()),
    adopt: vi.fn(async (_id: string, adopted: boolean) => ({
      state: adopted ? ("adopted" as const) : ("open" as const),
    })),
    reject: vi.fn(async () => ({ state: "rejected" as const })),
    comment: vi.fn(async (_id: string, body: string, quote = null) => ({
      comment: {
        id: "c2",
        author: "developer" as const,
        body,
        quote,
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    })),
    file: vi.fn(async () => ({
      path: "docs/rule.md",
      binary: false,
      tooLarge: false,
      lines: [
        { kind: "ctx" as const, lineNo: 51, text: "見出し" },
        { kind: "del" as const, lineNo: 58, text: "古い行" },
        { kind: "add" as const, lineNo: 58, text: "索引を確かめる" },
        { kind: "ctx" as const, lineNo: 59, text: "次の行" },
      ],
    })),
    apply: vi.fn(async () => ({ runId: "run1", state: "applying" as const })),
    failureMessage: vi.fn(async () => ({
      message: {
        id: "m2",
        author: "developer" as const,
        body: "直して",
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    })),
    detail: vi.fn(),
    round: vi.fn(async () => ({})),
    retry: vi.fn(async () => ({})),
    ...options.api,
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({
    api,
    subscribe: (topic, receive) => {
      listeners.set(topic, receive);
      return () => listeners.delete(topic);
    },
  });
  const replaceViewUrl = vi.fn();
  const navigate = vi.fn();
  const controller = new BufferController({
    url: options.background ? "/" : options.id ? `/improvements/${options.id}` : "/improvements",
    navigate,
    replaceViewUrl,
  });
  let backgroundSplit: string | undefined;
  if (options.background) {
    await controller.openInNewSplit("vertical", "/improvements", "none");
    const [first, second] = controller.splitWindows.ids();
    backgroundSplit = second;
    controller.splitWindows.setUrl(second!, options.backgroundUrl ?? "/improvements", "e2");
    controller.focusSplit(first!);
  }
  const page = (
    <ImprovementsPage
      controller={controller}
      store={store}
      api={api}
      formatTime={(at) => `時刻:${at}`}
      id={options.id}
      place={options.place}
    />
  );
  render(
    <Layout
      controller={controller}
      main={options.background ? null : page}
      renderSplit={
        options.background
          ? (splitId) => (splitId === backgroundSplit ? page : <div data-focused-split="" />)
          : undefined
      }
      renderRight={(rightView) => improvementRight(controller, rightView)}
    />,
  );
  const flush = async () => {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  };
  const mainView = () =>
    EditorView.findFromDOM(
      within(screen.getByRole("region", { name: "改善案" })).getByLabelText("バッファ"),
    )!;
  await waitFor(() => expect(mainView().state.doc.lines).toBeGreaterThan(1));
  await flush();
  const keyOn = async (view: EditorView, key: string, extra: Record<string, unknown> = {}) => {
    await act(async () => {
      view.focus();
      fireEvent.keyDown(view.contentDOM, { key, ...extra });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await flush();
  };
  const key = (value: string, extra: Record<string, unknown> = {}) =>
    keyOn(mainView(), value, extra);
  const typeNumber = async (number: number) => {
    for (const digit of String(number)) await key(digit);
    await key("Enter");
  };
  const menuNumber = (name: string) => {
    const line = controller.windowLines("main").find((entry) => entry.cols?.[1] === name);
    if (!line) throw new Error(`menu not found: ${name}`);
    return Number(line.cols![0]);
  };
  const pressMenu = (name: string) => typeNumber(menuNumber(name));
  const placeLine = async (index: number) => {
    await act(async () => {
      const view = mainView();
      view.dispatch({ selection: { anchor: view.state.doc.line(index + 1).from } });
    });
    await flush();
  };
  const lineIndexOf = (id: string) => {
    const lines = controller.windowLines("main");
    const found = lines.findIndex((line) => line.id === id);
    if (found < 0) throw new Error(`line not found: ${id}`);
    return found;
  };
  const rightView = () => {
    const region = screen.getByRole("region", { name: /^スレッド: / });
    return EditorView.findFromDOM(within(region).getByLabelText("バッファ"))!;
  };
  return {
    api,
    store,
    controller,
    state,
    listeners,
    flush,
    mainView,
    key,
    keyOn,
    typeNumber,
    menuNumber,
    pressMenu,
    placeLine,
    lineIndexOf,
    rightView,
    navigate,
    replaceViewUrl,
    backgroundSplit,
  };
}

it("通常会話と同じバッファに見出しのメニューの行、改善案の見出し、変更の単位、差分、メニューの行、コメントの行を並べる", async () => {
  const { controller } = await mount();
  const lines = controller.windowLines("main");
  const texts = lines.map((line) => line.text);
  expect(texts[0]).toBe("改善案　1 件・1 ファイル　最後にまとめた時刻: 時刻:1796950000000");
  expect(lines.slice(1, 4).map((line) => line.cols?.[1])).toEqual([
    "採用した変更を反映する",
    "今すぐまとめる",
    "進捗の詳細",
  ]);
  expect(texts).toContain(
    "番号を押して Enter で実行　v 選んで Space q 質問 / Space c 指示　K 変更の背景　i コメント　/ 検索",
  );
  expect(texts).toContain("改善案 1");
  expect(texts).toContain("索引の確認を足す　変更 1 件");
  expect(texts).toContain("本文");
  expect(texts).toContain("docs/rule.md　変更、追加 2 行、削除 2 行　レビュー待ち");
  expect(texts).toContain("58 -古い行");
  expect(texts).toContain("59 -");
  expect(texts).toContain("58 +索引を確かめる");
  expect(texts.filter((line) => /^\d+  /.test(line)).map((line) => line.split("  ")[1])).toEqual([
    "採用した変更を反映する",
    "今すぐまとめる",
    "進捗の詳細",
    "採用する",
    "却下する",
    "ファイル全体を見る",
  ]);
});

it("変更の単位の見出しの行の前の空の行では通常の移動のカーソルが止まらず、選んでも引用の対象にならない", async () => {
  const second = item({
    id: "i2",
    path: "docs/other.md",
    diff: {
      path: "docs/other.md",
      status: "modified",
      binary: false,
      hunks: [
        {
          oldStart: 10,
          oldLines: 1,
          newStart: 10,
          newLines: 1,
          lines: [{ kind: "del", oldNo: 10, newNo: null, text: "別の古い" }],
        },
      ],
    },
  });
  const { controller, key, placeLine, mainView } = await mount({
    data: { improvements: [improvement({ items: [item(), second] })], lastApply: null },
  });
  const lines = controller.windowLines("main");
  for (const id of ["i1", "i2"]) {
    const heading = lines.findIndex((line) => line.id === `item:${id}`);
    expect(lines[heading - 1]).toMatchObject({ kind: "text", text: "" });
  }
  const move = vi.spyOn(mainView(), "moveVertically").mockImplementation((range) => range);
  await placeLine(lines.findIndex((line) => line.id === "improvement:imp1:body"));
  await key("j");
  expect(controller.currentLine("main")?.id).toBe("item:i1");
  await key("k");
  expect(controller.currentLine("main")?.id).toBe("improvement:imp1:body");
  await placeLine(lines.findIndex((line) => line.id === "view-file:i1"));
  await key("j");
  expect(controller.currentLine("main")?.id).toBe("item:i2");
  await key("k");
  expect(controller.currentLine("main")?.id).toBe("view-file:i1");
  move.mockRestore();
  await placeLine(lines.findIndex((line) => line.id === "item-gap:i2"));
  await key("v");
  await key(" ");
  await key("q");
  expect(controller.snapshot().prompt).toBeNull();
  expect(controller.snapshot().notice).toEqual({
    message: "変更の行で押してください",
    kind: "error",
  });
});

it("差分の 2 行を v で選んで Space q を押すと、引用の見出しと行を入力欄に出し、送るとコメントと引用を保存して右のスレッドを開く", async () => {
  const { api, controller, key, placeLine, flush, mainView } = await mount();
  const from = controller.windowLines("main").findIndex((line) => line.id === "diff:i1:0");
  await placeLine(from);
  await key("v");
  await act(async () => {
    const view = mainView();
    view.dispatch({
      selection: {
        anchor: view.state.doc.line(from + 1).from,
        head: view.state.doc.line(from + 2).from,
      },
    });
  });
  await flush();
  await key(" ");
  await key("q");
  expect(controller.snapshot().prompt?.label).toBe("質問");
  expect(controller.snapshot().prompt?.target).toBe("送り先: docs/rule.md");
  expect(controller.snapshot().prompt?.quoteHeading).toBe("行 58〜59 を引用");
  expect(controller.snapshot().prompt?.quote).toEqual(["古い行", ""]);
  await act(async () => {
    controller.setPromptDraft("この 2 行は何のためですか?");
  });
  await act(async () => {
    await controller.submitPrompt("この 2 行は何のためですか?");
  });
  await flush();
  expect(api.comment).toHaveBeenCalledWith("i1", "この 2 行は何のためですか?", {
    source: "diff",
    path: "docs/rule.md",
    start: 58,
    end: 59,
    lines: ["古い行", ""],
  });
  expect(controller.right.current).toEqual({
    view: "improvement-thread",
    target: "i1",
    parent: "imp1",
  });
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
});

it("選ばずに Space c を押すとカーソルの行を引用し、変更の行以外と Ctrl+v の矩形選択ではメッセージ行に理由を出す", async () => {
  const { controller, key, placeLine } = await mount();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "diff:i1:2"));
  await key(" ");
  await key("c");
  expect(controller.snapshot().prompt?.label).toBe("指示");
  expect(controller.snapshot().prompt?.quote).toEqual(["索引を確かめる"]);
  expect(controller.snapshot().prompt?.quoteHeading).toBe("行 58 を引用");
  await act(async () => controller.closePrompt());
  await placeLine(0);
  await key(" ");
  await key("q");
  expect(controller.snapshot().prompt).toBeNull();
  expect(controller.snapshot().notice).toEqual({
    message: "変更の行で押してください",
    kind: "error",
  });
  await act(async () => controller.update({ notice: null }));
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "diff:i1:0"));
  await key("v", { ctrlKey: true });
  await key(" ");
  await key("q");
  expect(controller.snapshot().prompt).toBeNull();
  expect(controller.snapshot().notice).toEqual({
    message: "変更の行で押してください",
    kind: "error",
  });
});

it("引用が 200 行か合計 20,000 文字を超える選択は送れず、上限の文をメッセージ行に出す", async () => {
  const long = item({
    id: "long",
    diff: {
      path: "docs/rule.md",
      status: "modified",
      binary: false,
      hunks: [
        {
          oldStart: 1,
          oldLines: 201,
          newStart: 1,
          newLines: 201,
          lines: Array.from({ length: 201 }, (_, index) => ({
            kind: "ctx" as const,
            oldNo: index + 1,
            newNo: index + 1,
            text: "あ".repeat(index === 0 ? 20001 : 1),
          })),
        },
      ],
    },
  });
  const { controller, key, placeLine, mainView, flush } = await mount({
    data: { improvements: [improvement({ items: [long] })], lastApply: null },
  });
  const lines = controller.windowLines("main");
  const start = lines.findIndex((line) => line.id === "diff:long:0");
  await placeLine(start);
  await key("V");
  await act(async () => {
    const view = mainView();
    view.dispatch({
      selection: {
        anchor: view.state.doc.line(start + 1).from,
        head: view.state.doc.line(start + 6).from,
      },
    });
  });
  await flush();
  await key(" ");
  await key("q");
  expect(controller.snapshot().prompt).toBeNull();
  expect(controller.snapshot().notice).toEqual({
    message: "引用は 200 行、20,000 文字までにしてください",
    kind: "error",
  });
});

it("コメントの行で Enter を押すと右のウィンドウにスレッドを開き、引用カードと差分を変えた印と返信中を出し、i で返信の入力欄を開く", async () => {
  const quote = {
    source: "diff" as const,
    path: "docs/rule.md",
    start: 58,
    end: 59,
    lines: ["古い行", ""],
  };
  const commented = item({
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "設計でも要りますか?",
        quote,
        changedDiff: false,
        failed: false,
        createdAt: 10,
      },
      {
        id: "c2",
        author: "ai",
        body: "足しました",
        quote: null,
        changedDiff: true,
        failed: false,
        createdAt: 20,
      },
    ],
  });
  const { controller, key, placeLine, api, flush } = await mount({
    data: { improvements: [improvement({ items: [commented] })], lastApply: null },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "comment:i1"));
  await key("Enter");
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
  const region = screen.getByRole("region", { name: "スレッド: docs/rule.md" });
  expect(within(region).getByText("行 58〜59 を引用")).toBeTruthy();
  expect(within(region).getByText("古い行")).toBeTruthy();
  expect(within(region).getByText("差分を変えました")).toBeTruthy();
  expect(within(region).getByText("改善案: 索引の確認を足す")).toBeTruthy();
  const view = EditorView.findFromDOM(within(region).getByLabelText("バッファ"))!;
  const threadLines = [...view.contentDOM.querySelectorAll(".cm-line")];
  expect({
    you: threadLines.find((line) => line.textContent === "設計でも要りますか?")?.className,
    ai: threadLines.find((line) => line.textContent === "足しました")?.className,
    aiBullet: threadLines
      .find((line) => line.textContent === "足しました")
      ?.classList.contains("cm-ai-bullet"),
    changedBullet: threadLines
      .find((line) => line.textContent === "差分を変えました")
      ?.classList.contains("cm-ai-bullet"),
    time: within(region).queryByText(/^時刻:/),
  }).toEqual({
    you: expect.stringContaining("cm-band-you"),
    ai: expect.stringContaining("cm-band-ai"),
    aiBullet: true,
    changedBullet: false,
    time: null,
  });
  await act(async () => {
    controller.focus("right");
  });
  await act(async () => {
    fireEvent.keyDown(view.contentDOM, { key: "i" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await flush();
  expect(controller.snapshot().prompt?.label).toBe("返信する");
  await act(async () => {
    controller.setPromptDraft("追加で質問です");
  });
  await act(async () => {
    await controller.submitPrompt("追加で質問です");
  });
  await flush();
  expect(api.comment).toHaveBeenCalledWith("i1", "追加で質問です");
});

it("スレッドの引用カードの「元の箇所へ」で主のウィンドウの引用した行へ移り、Ctrl+o でスレッドへ戻る。見出しの「元の箇所へ」は変更の単位の先頭の行へ移る", async () => {
  const quote = {
    source: "diff" as const,
    path: "docs/rule.md",
    start: 59,
    end: 59,
    lines: ["次の行"],
  };
  const commented = item({
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "質問",
        quote,
        changedDiff: false,
        failed: false,
        createdAt: 10,
      },
    ],
  });
  const { controller, placeLine, rightView, flush } = await mount({
    data: { improvements: [improvement({ items: [commented] })], lastApply: null },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "comment:i1"));
  await act(async () =>
    controller.openRight({ view: "improvement-thread", target: "i1", parent: "imp1" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
  const region = screen.getByRole("region", { name: "スレッド: docs/rule.md" });
  const jumps = within(region).getAllByRole("button", { name: "元の箇所へ" });
  expect(jumps).toHaveLength(2);
  await act(async () => {
    fireEvent.click(jumps[1]!);
  });
  await flush();
  expect(controller.snapshot().active).toBe("main");
  expect(controller.currentLine("main")?.id).toBe("diff:i1:3");
  await act(async () => {
    controller.focus("right");
  });
  const view = rightView();
  await act(async () => {
    fireEvent.keyDown(view.contentDOM, { key: "o", ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await flush();
  expect(controller.snapshot().active).toBe("right");
  const headingJumps = within(region).getAllByRole("button", { name: "元の箇所へ" });
  await act(async () => {
    fireEvent.click(headingJumps[0]!);
  });
  await flush();
  expect(controller.snapshot().active).toBe("main");
  expect(controller.currentLine("main")?.id).toBe("item:i1");
});

it("変更の単位の行で K を押すと変更の背景のモーダルが開き、背景と気を付ける点とやりとりと入力欄を出し、j / k で 64px ずつスクロールする", async () => {
  const withWhy = item({
    why: "一行目の背景\n二行目の背景",
    cautions: [["検証を緩める変更を含みます", "AI が示した根拠: 理由"]],
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "既存の質問",
        quote: null,
        changedDiff: false,
        failed: false,
        createdAt: 10,
      },
    ],
  });
  const { controller, key, placeLine } = await mount({
    data: { improvements: [improvement({ items: [withWhy] })], lastApply: null },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("K");
  const dialog = screen.getByRole("dialog", { name: "変更の背景" });
  expect(within(dialog).getByText("一行目の背景")).toBeTruthy();
  expect(within(dialog).getByText("二行目の背景")).toBeTruthy();
  expect(within(dialog).getByText("検証を緩める変更を含みます")).toBeTruthy();
  expect(within(dialog).getByText("AI が示した根拠: 理由")).toBeTruthy();
  expect(within(dialog).getByText("この変更のやりとり")).toBeTruthy();
  expect(within(dialog).getByText("既存の質問")).toBeTruthy();
  expect(dialog.textContent).toContain(
    "j / k 行を移す　v 選んで Space q 質問 / Space c 指示　Esc 閉じる",
  );
  const scroller = dialog.querySelector<HTMLElement>(".overflow-y-auto")!;
  Object.defineProperty(scroller, "scrollHeight", { value: 1000, configurable: true });
  Object.defineProperty(scroller, "clientHeight", { value: 100, configurable: true });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "j" });
  });
  expect(scroller.scrollTop).toBe(64);
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "k" });
  });
  expect(scroller.scrollTop).toBe(0);
});

it("変更の背景のモーダルで背景の行を選んで Space q で引用し、Enter で送るとコメントと引用が保存されてモーダルと右のスレッドに出る", async () => {
  const withWhy = item({ why: "一行目の背景\n二行目の背景" });
  const { controller, key, placeLine, api, flush } = await mount({
    data: { improvements: [improvement({ items: [withWhy] })], lastApply: null },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("K");
  const dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "j" });
  });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: " " });
    fireEvent.keyDown(dialog, { key: "q" });
  });
  expect(controller.snapshot().prompt?.label).toBe("質問");
  expect(controller.snapshot().prompt?.quoteHeading).toBe("変更の背景を引用");
  expect(controller.snapshot().prompt?.quote).toEqual(["二行目の背景"]);
  await act(async () => {
    controller.setPromptDraft("この背景について教えて");
  });
  await act(async () => {
    await controller.submitPrompt("この背景について教えて");
  });
  await flush();
  expect(api.comment).toHaveBeenCalledWith("i1", "この背景について教えて", {
    source: "background",
    lines: ["二行目の背景"],
  });
  expect(controller.snapshot().prompt).toBeNull();
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "i" });
  });
  expect(controller.snapshot().prompt?.label).toBe("コメント");
  expect(controller.promptText()).toBe("");
});

it("変更の背景のモーダルは、入力欄を閉じているときは Esc と q と地のクリックで閉じ、開く前にカーソルを置いていた行へ戻す。入力欄を開いているあいだの Esc は入力欄が受け取り、q と地のクリックでは閉じない。モーダルの入力欄では Ctrl+w のウィンドウの移動と画像の段を効かせない", async () => {
  const { controller, key, placeLine } = await mount();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("K");
  let dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "i" });
  });
  expect(controller.snapshot().prompt?.label).toBe("コメント");
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "q" });
  });
  expect(screen.queryByRole("dialog", { name: "変更の背景" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(dialog);
  });
  expect(screen.queryByRole("dialog", { name: "変更の背景" })).toBeTruthy();
  const input = screen.getByRole("textbox", { name: "コメント" });
  const inputView = EditorView.findFromDOM(input)!;
  await act(async () => {
    fireEvent.keyDown(inputView.contentDOM, { key: "Escape" });
  });
  expect(controller.snapshot().prompt?.label).toBe("コメント");
  await act(async () => {
    fireEvent.keyDown(inputView.contentDOM, { key: "w", ctrlKey: true });
    fireEvent.keyDown(inputView.contentDOM, { key: "l" });
  });
  expect(controller.snapshot().active).toBe("prompt");
  expect(controller.snapshot().prompt?.label).toBe("コメント");
  await act(async () => {
    fireEvent.paste(inputView.contentDOM, {
      clipboardData: {
        files: [new File(["png"], "image.png", { type: "image/png" })],
        getData: () => "",
      },
    });
  });
  expect(screen.queryByRole("listbox", { name: "貼った画像" })).toBeNull();
  expect(controller.snapshot().promptImage).toBeNull();
  expect(controller.snapshot().mode).not.toBe("IMAGE");
  await act(async () => {
    fireEvent.keyDown(inputView.contentDOM, { key: "Escape" });
  });
  expect(controller.snapshot().prompt).toBeNull();
  expect(screen.getByRole("dialog", { name: "変更の背景" })).toBeTruthy();
  dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "q" });
  });
  expect(screen.queryByRole("dialog", { name: "変更の背景" })).toBeNull();
  expect(controller.currentLine("main")?.id).toBe("item:i1");
});

it("変更の背景のモーダルは入力欄を閉じているときは Ctrl+[ で閉じ、入力欄を開いているあいだの Ctrl+[ は入力欄が受け取る", async () => {
  const { controller, key, placeLine } = await mount();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("K");
  let dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "[", ctrlKey: true });
  });
  expect(screen.queryByRole("dialog", { name: "変更の背景" })).toBeNull();
  expect(controller.currentLine("main")?.id).toBe("item:i1");
  await key("K");
  dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "i" });
  });
  const input = screen.getByRole("textbox", { name: "コメント" });
  const inputView = EditorView.findFromDOM(input)!;
  await act(async () => {
    fireEvent.keyDown(inputView.contentDOM, { key: "[", ctrlKey: true });
  });
  expect(controller.snapshot().prompt?.label).toBe("コメント");
  expect(controller.snapshot().mode).toBe("NORMAL");
  expect(screen.getByRole("dialog", { name: "変更の背景" })).toBeTruthy();
  await act(async () => {
    fireEvent.keyDown(inputView.contentDOM, { key: "[", ctrlKey: true });
  });
  expect(controller.snapshot().prompt).toBeNull();
  expect(screen.getByRole("dialog", { name: "変更の背景" })).toBeTruthy();
  dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "[", ctrlKey: true });
  });
  expect(screen.queryByRole("dialog", { name: "変更の背景" })).toBeNull();
  expect(controller.currentLine("main")?.id).toBe("item:i1");
});

it("変更の背景のモーダルを開いているあいだは、メニューの行・バッファのキー・ウィンドウの移動・確認を受け付けず、Command を伴うキーだけブラウザに渡す", async () => {
  const { controller, key, placeLine } = await mount();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("K");
  const dialog = screen.getByRole("dialog", { name: "変更の背景" });
  const before = controller.currentLine("main")?.id;
  await act(async () => {
    const event = new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true });
    dialog.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  await act(async () => {
    const event = new KeyboardEvent("keydown", {
      key: "r",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    dialog.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "w", ctrlKey: true });
  });
  expect(controller.currentLine("main")?.id).toBe(before);
});

it("変更の背景のモーダルで送信中は「送っています…」を出して閉じられず、失敗すると入力欄を残して下に送れなかった文を出す", async () => {
  let reject: (error: Error) => void = () => {};
  const { controller, key, placeLine } = await mount({
    api: {
      comment: vi.fn(
        () =>
          new Promise((_, fail) => {
            reject = fail;
          }),
      ) as unknown as ImprovementsApi["comment"],
    },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("K");
  const dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "i" });
  });
  await act(async () => {
    controller.setPromptDraft("送る文");
  });
  let submitting: Promise<boolean> = Promise.resolve(true);
  act(() => {
    submitting = controller.submitPrompt("送る文");
  });
  await waitFor(() => expect(within(dialog).getByText("送っています…")).toBeTruthy());
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "Escape" });
  });
  expect(screen.getByRole("dialog", { name: "変更の背景" })).toBeTruthy();
  await act(async () => {
    reject(new Error("サーバーの失敗"));
    await submitting;
  });
  await waitFor(() =>
    expect(within(dialog).getByRole("alert").textContent).toBe("送れませんでした: サーバーの失敗"),
  );
  expect(controller.snapshot().prompt?.label).toBe("コメント");
  expect(controller.promptText()).toBe("送る文");
});

it("変更の背景のモーダルで引用が上限を超えたら、題名の行の下に上限の文を出す", async () => {
  const { controller, key, placeLine } = await mount({
    data: {
      improvements: [improvement({ items: [item({ why: "あ".repeat(20001) })] })],
      lastApply: null,
    },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("K");
  const dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: " " });
    fireEvent.keyDown(dialog, { key: "q" });
  });
  expect(within(dialog).getByRole("alert").textContent).toBe(
    "引用は 200 行、20,000 文字までにしてください",
  );
  expect(controller.snapshot().prompt).toBeNull();
});

it("ファイル全体を見るで変更後のファイル全体を出し、行を選んで引用して送ると source が file の引用を保存し、差分だけに戻すと見出しの行へ移り、画面を離れると差分の表示に戻る", async () => {
  const { api, controller, pressMenu, placeLine, key, flush } = await mount();
  await pressMenu("ファイル全体を見る");
  await waitFor(() => expect(api.file).toHaveBeenCalledWith("i1"));
  await flush();
  const lines = controller.windowLines("main");
  expect(lines.map((line) => line.text)).toContain(
    "ファイル全体 · 4 行 (変更後のファイル。削除した行は元の位置に差し込む)",
  );
  expect(lines.map((line) => line.text)).toContain("58 +索引を確かめる");
  const fileLine = lines.findIndex((line) => line.id === "file:i1:2");
  await placeLine(fileLine);
  await key(" ");
  await key("q");
  expect(controller.snapshot().prompt?.target).toBe("送り先: docs/rule.md のファイル全体");
  expect(controller.snapshot().prompt?.quote).toEqual(["索引を確かめる"]);
  await act(async () => {
    controller.setPromptDraft("この行を残して");
  });
  await act(async () => {
    await controller.submitPrompt("この行を残して");
  });
  await flush();
  expect(api.comment).toHaveBeenCalledWith("i1", "この行を残して", {
    source: "file",
    path: "docs/rule.md",
    start: 58,
    end: 58,
    lines: ["索引を確かめる"],
  });
  await pressMenu("差分だけに戻す");
  await flush();
  expect(controller.currentLine("main")?.id).toBe("item:i1");
  expect(controller.windowLines("main").map((line) => line.text)).toContain("58 -古い行");
  await pressMenu("ファイル全体を見る");
  await flush();
  expect(controller.windowLines("main").map((line) => line.text)).toContain(
    "ファイル全体 · 4 行 (変更後のファイル。削除した行は元の位置に差し込む)",
  );
  await act(async () => {
    await controller.navigate("/");
  });
  await flush();
  expect(controller.windowLines("main").map((line) => line.text)).not.toContain(
    "ファイル全体 · 4 行 (変更後のファイル。削除した行は元の位置に差し込む)",
  );
  expect(controller.windowLines("main").map((line) => line.text)).toContain("58 -古い行");
});

it("ファイル全体はバイナリと 5,000 行を超えるファイルと 0 行のファイルをそれぞれの文で出し、読み込めなかったときは行を残してメッセージ行に出す", async () => {
  const cases: { file: ImprovementFile; text: string }[] = [
    {
      file: { path: "docs/rule.md", binary: true, tooLarge: false, lines: [] },
      text: "バイナリのためファイル全体を出しません",
    },
    {
      file: { path: "docs/rule.md", binary: false, tooLarge: true, lines: [] },
      text: "ファイルが大きいため、ファイル全体は出しません",
    },
    {
      file: { path: "docs/rule.md", binary: false, tooLarge: false, lines: [] },
      text: "ファイル全体 · 0 行 (変更後のファイル。削除した行は元の位置に差し込む)",
    },
  ];
  for (const { file, text } of cases) {
    const { controller, pressMenu, flush } = await mount({
      api: { file: vi.fn(async () => structuredClone(file)) },
    });
    await pressMenu("ファイル全体を見る");
    await flush();
    expect(controller.windowLines("main").map((line) => line.text)).toContain(text);
    cleanup();
  }
  const failedFile = vi
    .fn()
    .mockRejectedValueOnce(new Error("失敗"))
    .mockResolvedValueOnce({
      path: "docs/rule.md",
      binary: false,
      tooLarge: false,
      lines: [{ kind: "add" as const, lineNo: 58, text: "索引を確かめる" }],
    });
  const failed = await mount({ api: { file: failedFile } });
  await failed.pressMenu("ファイル全体を見る");
  await failed.flush();
  expect(failed.controller.snapshot().notice).toEqual({
    message: "ファイル全体を読み込めませんでした",
    kind: "error",
  });
  expect(failed.controller.windowLines("main").map((line) => line.text)).toContain("58 -古い行");
  expect(
    failed.controller.windowLines("main").find((line) => line.id === "view-file:i1")?.cols?.[1],
  ).toBe("ファイル全体を見る");
  await failed.pressMenu("ファイル全体を見る");
  await waitFor(() => expect(failedFile).toHaveBeenCalledTimes(2));
  await failed.flush();
  expect(failed.controller.windowLines("main").map((line) => line.text)).toContain(
    "ファイル全体 · 1 行 (変更後のファイル。削除した行は元の位置に差し込む)",
  );
});

it("削除したファイルのファイル全体は変更前のファイル全体を削除の行で出し、注記を変更前のファイルにする", async () => {
  const deleted = item({
    diff: { path: "docs/rule.md", status: "deleted", binary: false, hunks: [] },
  });
  const { controller, pressMenu, flush } = await mount({
    data: { improvements: [improvement({ items: [deleted] })], lastApply: null },
    api: {
      file: vi.fn(async () => ({
        path: "docs/rule.md",
        binary: false,
        tooLarge: false,
        lines: [{ kind: "del" as const, lineNo: 1, text: "消した行" }],
      })),
    },
  });
  await pressMenu("ファイル全体を見る");
  await flush();
  const texts = controller.windowLines("main").map((line) => line.text);
  expect(texts).toContain("ファイル全体 · 1 行 (変更前のファイル)");
  expect(texts).toContain("1 -消した行");
});

it("変更の単位のメニューの行の採用する・却下するを番号 + Enter と h / l + Enter とクリックで実行でき、却下すると次の変更の単位へカーソルを移す", async () => {
  const second = item({ id: "i2", path: "docs/other.md" });
  const mounted = await mount({
    data: { improvements: [improvement({ items: [item(), second] })], lastApply: null },
  });
  const { api, controller, pressMenu, placeLine, key, flush } = mounted;
  await pressMenu("採用する");
  expect(api.adopt).toHaveBeenCalledWith("i1", true);
  await flush();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "reject:i1"));
  await key("h");
  await key("Enter");
  expect(api.adopt).toHaveBeenLastCalledWith("i1", true);
  await flush();
  vi.mocked(api.reject).mockImplementation(async () => {
    mounted.state.improvements[0]!.items = mounted.state.improvements[0]!.items.filter(
      (entry) => entry.id !== "i1",
    );
    return { state: "rejected" as const };
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "reject:i1"));
  await act(async () => {
    const region = screen.getByRole("region", { name: "改善案" });
    const button = Array.from(region.querySelectorAll(".cm-menu-button")).find((element) =>
      element.textContent?.includes("却下する"),
    )!;
    fireEvent.click(button, { detail: 1, button: 0 });
  });
  await flush();
  expect(controller.snapshot().prompt?.label).toBe("却下の理由");
  await act(async () => {
    controller.setPromptDraft("要らない");
  });
  await act(async () => {
    await controller.submitPrompt("要らない");
  });
  await flush();
  expect(api.reject).toHaveBeenCalledWith("i1", "要らない");
  expect(controller.currentLine("main")?.id).toBe("item:i2");
});

it("反映の確認中に n を押すと確認を消して何も送らず、y を押すと採用した変更と headCommit を送る", async () => {
  const adopted = item({ state: "adopted" });
  const { api, controller, pressMenu, mainView, flush } = await mount({
    data: { improvements: [improvement({ items: [adopted] })], lastApply: null },
  });
  await pressMenu("採用した 1 件を反映する");
  expect(screen.getByLabelText("操作の確認").textContent).toBe(
    "採用した 1 件の変更をまとめて反映しますか? 取り消せません。 (y / n)",
  );
  await act(async () => {
    fireEvent.keyDown(mainView().contentDOM, { key: "n" });
  });
  await flush();
  expect(screen.queryByLabelText("操作の確認")).toBeNull();
  expect(api.apply).not.toHaveBeenCalled();
  await pressMenu("採用した 1 件を反映する");
  await act(async () => {
    fireEvent.keyDown(mainView().contentDOM, { key: "y" });
  });
  await waitFor(() => expect(api.apply).toHaveBeenCalledWith([{ itemId: "i1", headCommit: "h1" }]));
  await flush();
  expect(controller.snapshot().confirmation).toBeNull();
});

it("反映の確認中に外から採用した変更が変わったら、確認を消して「採用した変更が変わりました」を出し、何も送らない", async () => {
  const adopted = item({ state: "adopted" });
  const { api, controller, state, listeners, pressMenu, key, flush } = await mount({
    data: { improvements: [improvement({ items: [adopted] })], lastApply: null },
  });
  await pressMenu("採用した 1 件を反映する");
  expect(screen.getByLabelText("操作の確認")).toBeTruthy();
  state.improvements[0]!.items[0]!.state = "open";
  await act(async () => {
    listeners.get("improvements")?.();
  });
  await flush();
  expect(screen.queryByLabelText("操作の確認")).toBeNull();
  expect(screen.getAllByRole("status").map((element) => element.textContent)).toContain(
    "採用した変更が変わりました",
  );
  expect(api.apply).not.toHaveBeenCalled();
  await key("j");
  expect(controller.snapshot().notice).toBeNull();
  expect(screen.getAllByRole("status").map((element) => element.textContent)).not.toContain(
    "採用した変更が変わりました",
  );
});

it("反映の要求が 202 で通ったあと、反映が終わったら「反映しています」を残さない", async () => {
  const state: ImprovementsResponse = {
    improvements: [improvement({ items: [item({ state: "adopted" })] })],
    lastApply: null,
  };
  const applying = {
    id: "run1",
    state: "applying" as const,
    appliedCount: 0,
    failures: [],
    messages: [],
    replying: false,
    createdAt: 1,
    finishedAt: null,
  };
  let releaseList: (() => void) | null = null;
  let listCalls = 0;
  const { controller, pressMenu, mainView, flush, listeners } = await mount({
    data: state,
    api: {
      list: vi.fn(async () => {
        listCalls++;
        if (listCalls === 2) await new Promise<void>((resolve) => (releaseList = resolve));
        return structuredClone(state);
      }),
    },
  });
  const statusTexts = () => screen.getAllByRole("status").map((element) => element.textContent);
  await pressMenu("採用した 1 件を反映する");
  await act(async () => {
    fireEvent.keyDown(mainView().contentDOM, { key: "y" });
  });
  await waitFor(() => expect(listCalls).toBe(2));
  expect(statusTexts()).toContain("反映しています");
  state.lastApply = applying;
  await act(async () => {
    releaseList?.();
  });
  await flush();
  expect(statusTexts()).not.toContain("反映しています");
  expect(statusTexts()).toContain("◌ 反映しています");
  state.lastApply = { ...applying, state: "done", appliedCount: 1, finishedAt: 2 };
  await act(async () => {
    listeners.get("improvements")?.();
  });
  await flush();
  expect(statusTexts()).not.toContain("反映しています");
  expect(controller.windowLines("main").map((line) => line.text)).toContain(
    "1 件の変更を反映しました",
  );
});

it("前回の反映の失敗のブロックは、失敗の一覧とメニューの行と AI と直す会話を出し、会話の行で i を押すと入力欄を開き、送ると失敗を AI と直す会話に送る", async () => {
  const lastApply = {
    id: "run1",
    state: "failed" as const,
    appliedCount: 0,
    failures: [
      {
        repository: "owner/harness",
        path: "a.md",
        range: { start: 1, end: 2 },
        itemId: "i1",
        reason: "push を拒まれました",
      },
    ],
    messages: [
      {
        id: "m1",
        author: "developer" as const,
        body: "直してください",
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    ],
    replying: false,
    createdAt: 1,
    finishedAt: 2,
  };
  const { api, controller, pressMenu, placeLine, key, flush } = await mount({
    data: { improvements: [improvement()], lastApply },
  });
  expect(controller.windowLines("main").map((line) => line.text)).toContain(
    "前回の反映に失敗しました",
  );
  expect(controller.windowLines("main").map((line) => line.text)).toContain(
    "・push を拒まれました — owner/harness の a.md — 行 1〜2",
  );
  await pressMenu("AI と直す");
  await flush();
  expect(controller.snapshot().prompt?.label).toBe("失敗を AI と直す");
  await act(async () => {
    controller.setPromptDraft("直して");
  });
  await act(async () => {
    await controller.submitPrompt("直して");
  });
  await flush();
  expect(api.failureMessage).toHaveBeenCalledWith("run1", "直して");
  await placeLine(
    controller.windowLines("main").findIndex((line) => line.id === "failure:body:m1:0"),
  );
  await key("i");
  expect(controller.snapshot().prompt?.label).toBe("失敗を AI と直す");
  await act(async () => controller.closePrompt());
});

it("見出しの「今すぐまとめる」を押すと拾う会話の件数の入力欄が開き、件数の検証の結果をメッセージ行に出し、202 なら閉じてまとめていますに替える", async () => {
  let currentRound = round();
  const { api, controller, pressMenu, flush } = await mount({
    api: {
      settings: vi.fn(async () => currentRound),
      round: vi.fn(async () => {
        currentRound = round({ state: { ...currentRound.state, running: true } });
        return {};
      }),
    },
  });
  await pressMenu("今すぐまとめる");
  expect(controller.snapshot().prompt?.label).toBe("拾う会話の件数");
  expect(controller.snapshot().prompt?.target).toBe("空なら全部");
  await act(async () => {
    controller.setPromptDraft("abc");
  });
  await act(async () => {
    await controller.submitPrompt("abc");
  });
  expect(api.round).not.toHaveBeenCalled();
  expect(controller.snapshot().notice).toEqual({
    message: "拾う会話の件数は 1 以上の整数で入力してください",
    kind: "error",
  });
  await act(async () => controller.update({ notice: null }));
  await act(async () => {
    controller.setPromptDraft(" 3 ");
  });
  await act(async () => {
    await controller.submitPrompt(" 3 ");
  });
  await flush();
  expect(api.round).toHaveBeenCalledWith(3);
  expect(controller.snapshot().prompt).toBeNull();
  expect(controller.windowLines("main").map((line) => line.text)).toContain("◌ まとめています");
});

it("回が動いているあいだの進捗の棒は「まとめています」の行に重ねず、その行の下に別の棒として出し、割合を読み上げの値にする", async () => {
  const { mainView } = await mount({
    round: round({
      state: {
        ...round().state,
        running: true,
        progress: { step: "propose", done: 3, total: 8 },
      },
    }),
  });
  const view = mainView();
  const running = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].find((line) =>
    line.textContent?.includes("まとめています"),
  );
  expect(running?.textContent).toBe("◌ まとめています　3 / 8 件 · 37.50%");
  const bar = view.contentDOM.querySelector<HTMLElement>('[role="progressbar"][aria-label="進捗"]');
  expect(bar).not.toBeNull();
  expect(bar!.getAttribute("aria-valuenow")).toBe("37.5");
  expect(running!.contains(bar!)).toBe(false);
  expect(running!.compareDocumentPosition(bar!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("改善を止めているときに今すぐまとめるで空の件数を送ると、回を始めずメッセージ行に理由を出す", async () => {
  const { api, controller, pressMenu } = await mount({
    round: round({ enabled: false }),
  });
  await pressMenu("今すぐまとめる");
  expect(controller.snapshot().prompt?.target).toBe("件数 (必須)");
  await act(async () => {
    controller.setPromptDraft("  ");
  });
  await act(async () => {
    await controller.submitPrompt("  ");
  });
  expect(api.round).not.toHaveBeenCalled();
  expect(controller.snapshot().notice).toEqual({
    message: "改善を止めているときは、拾う会話の件数を入れてください",
    kind: "error",
  });
});

it("見出しの「やり直す」はやり直しの対象があるあいだ出て、読み上げの名前は「作れなかった改善案をやり直す」になり、押すとやり直しの回を始める", async () => {
  const { api, controller, pressMenu, flush } = await mount({
    round: round({
      state: { ...round().state, retry: { candidates: 1, lessons: 2 } },
    }),
  });
  const retryLine = controller
    .windowLines("main")
    .find((line) => line.id === "header:retry" && line.kind === "menu");
  expect(retryLine?.ariaLabel).toBe("作れなかった改善案をやり直す");
  await pressMenu("やり直す");
  await flush();
  expect(api.retry).toHaveBeenCalled();
});

it("改善案が 0 件なら空の案内と改善案ができる条件を出し、空のときは反映のボタンを押せない", async () => {
  const { controller, pressMenu, api } = await mount({
    data: { improvements: [], lastApply: null },
  });
  expect(controller.windowLines("main").map((line) => line.text)).toContain(
    "反映していない改善案はありません",
  );
  expect(controller.windowLines("main").map((line) => line.text)).toContain(
    "閉じた会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。",
  );
  await pressMenu("採用した変更を反映する");
  expect(api.apply).not.toHaveBeenCalled();
});

it("バッファの / 検索は差分の行と変更の単位の見出しと改善案の題と本文とメニューの行の文字を探し、一致したメニューの行でカーソルを移す", async () => {
  const { controller, key, mainView } = await mount();
  await key("/");
  const input = mainView().dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
  fireEvent.input(input, { target: { value: "却下する" } });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
  await act(async () => {});
  expect(controller.currentLine("main")?.cols?.[1]).toBe("却下する");
  await key("/");
  const input2 = mainView().dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
  fireEvent.input(input2, { target: { value: "索引を確かめる" } });
  fireEvent.keyDown(input2, { key: "Enter", keyCode: 13 });
  await act(async () => {});
  expect(controller.currentLine("main")?.id).toMatch(/^diff:i1:/);
});

it("i を変更の単位の行で押すとコメントの入力欄が開き、メニューの行と画面の見出しの行では開かない", async () => {
  const { controller, placeLine, key } = await mount();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("i");
  expect(controller.snapshot().prompt?.label).toBe("コメント (docs/rule.md)");
  await act(async () => controller.closePrompt());
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "header:guide"));
  await key("i");
  expect(controller.snapshot().prompt).toBeNull();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "adopt:i1"));
  await key("i");
  expect(controller.snapshot().prompt).toBeNull();
});

it("25 行を超える差分は先頭 10 行と残りの行に畳み、Enter か zo で開き、zc で畳む", async () => {
  const lines = Array.from({ length: 26 }, (_, index) => ({
    kind: "ctx" as const,
    oldNo: index + 1,
    newNo: index + 1,
    text: `行 ${index + 1}`,
  }));
  const long = item({
    diff: {
      path: "docs/rule.md",
      status: "modified",
      binary: false,
      hunks: [{ oldStart: 1, oldLines: 26, newStart: 1, newLines: 26, lines }],
    },
  });
  const { controller, placeLine, key } = await mount({
    data: { improvements: [improvement({ items: [long] })], lastApply: null },
  });
  expect(
    controller.windowLines("main").filter((line) => line.id?.startsWith("diff:i1:")),
  ).toHaveLength(10);
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "more:diff:i1"));
  await key("Enter");
  expect(
    controller.windowLines("main").filter((line) => line.id?.startsWith("diff:i1:")),
  ).toHaveLength(26);
  await key("z");
  await key("c");
  expect(
    controller.windowLines("main").filter((line) => line.id?.startsWith("diff:i1:")),
  ).toHaveLength(10);
  await key("z");
  await key("o");
  expect(
    controller.windowLines("main").filter((line) => line.id?.startsWith("diff:i1:")),
  ).toHaveLength(26);
});

it("改善案の画面を離れると右のスレッドを閉じる", async () => {
  const { controller, flush } = await mount();
  await act(async () =>
    controller.openRight({ view: "improvement-thread", target: "i1", parent: "imp1" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
  await act(async () => {
    await controller.navigate("/");
  });
  await flush();
  expect(controller.right.current).toBeNull();
});

it("差分とファイル全体の変わらない行は折り返す行の種類にし、枠の幅で折り返す", async () => {
  const longText = "あ".repeat(200);
  const long = item({
    diff: {
      path: "docs/rule.md",
      status: "modified",
      binary: false,
      hunks: [
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 2,
          lines: [
            { kind: "ctx", oldNo: 1, newNo: 1, text: longText },
            { kind: "add", oldNo: null, newNo: 2, text: "新しい行" },
          ],
        },
      ],
    },
  });
  const { pressMenu, mainView, flush } = await mount({
    data: { improvements: [improvement({ items: [long] })], lastApply: null },
    api: {
      file: vi.fn(async () => ({
        path: "docs/rule.md",
        binary: false,
        tooLarge: false,
        lines: [
          { kind: "ctx" as const, lineNo: 1, text: longText },
          { kind: "add" as const, lineNo: 2, text: "新しい行" },
        ],
      })),
    },
  });
  const wraps = () => {
    const ctx = getComputedStyle(mainView().dom.querySelector(".cm-line.cm-kind-code-wrap")!);
    const add = getComputedStyle(mainView().dom.querySelector(".cm-line.cm-kind-add")!);
    return {
      whiteSpace: ctx.whiteSpace === add.whiteSpace,
      overflowWrap: ctx.overflowWrap === add.overflowWrap,
    };
  };
  expect(wraps()).toEqual({ whiteSpace: true, overflowWrap: true });
  await pressMenu("ファイル全体を見る");
  await flush();
  expect(wraps()).toEqual({ whiteSpace: true, overflowWrap: true });
});

it("（US-089）ファイル全体の表示でも 25 行を超えるファイルは先頭 10 行と「残り n 行 (Enter か zo で開く)」に畳み、Enter か zo で開き、zc で畳める", async () => {
  const fileLines = Array.from({ length: 26 }, (_, index) => ({
    kind: "ctx" as const,
    lineNo: index + 1,
    text: `行 ${index + 1}`,
  }));
  const { controller, pressMenu, placeLine, key, flush } = await mount({
    api: {
      file: vi.fn(async () => ({
        path: "docs/rule.md",
        binary: false,
        tooLarge: false,
        lines: fileLines,
      })),
    },
  });
  await pressMenu("ファイル全体を見る");
  await flush();
  const fileRows = () =>
    controller.windowLines("main").filter((line) => line.id?.startsWith("file:i1:"));
  expect(fileRows()).toHaveLength(10);
  expect(controller.windowLines("main").find((line) => line.id === "more:file:i1")?.text).toBe(
    "残り 16 行 (Enter か zo で開く)",
  );
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "more:file:i1"));
  await key("Enter");
  expect(fileRows()).toHaveLength(26);
  await key("z");
  await key("c");
  expect(fileRows()).toHaveLength(10);
  await key("z");
  await key("o");
  expect(fileRows()).toHaveLength(26);
});

it("（US-089）ファイル全体の引用カードの「元の箇所へ」を押すと、その変更の単位をファイル全体の表示に切り替えて引用した行へ移る。差分の引用の「元の箇所へ」は差分の表示に戻して引用した行へ移る", async () => {
  const diffQuote = {
    source: "diff" as const,
    path: "docs/rule.md",
    start: 58,
    end: 58,
    lines: ["索引を確かめる"],
  };
  const fileQuote = {
    source: "file" as const,
    path: "docs/rule.md",
    start: 58,
    end: 58,
    lines: ["索引を確かめる"],
  };
  const commented = item({
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "差分の質問",
        quote: diffQuote,
        changedDiff: false,
        failed: false,
        createdAt: 10,
      },
      {
        id: "c2",
        author: "developer",
        body: "ファイル全体の質問",
        quote: fileQuote,
        changedDiff: false,
        failed: false,
        createdAt: 20,
      },
    ],
  });
  const { api, controller, placeLine, key, flush } = await mount({
    data: { improvements: [improvement({ items: [commented] })], lastApply: null },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "comment:i1"));
  await key("Enter");
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
  const region = screen.getByRole("region", { name: "スレッド: docs/rule.md" });
  const fileJumps = within(region).getAllByRole("button", { name: "元の箇所へ" });
  await act(async () => {
    fireEvent.click(fileJumps[2]!);
  });
  await waitFor(() => expect(api.file).toHaveBeenCalledWith("i1"));
  await flush();
  expect(controller.currentLine("main")?.id).toBe("file:i1:2");
  expect(controller.windowLines("main").map((line) => line.text)).toContain(
    "ファイル全体 · 4 行 (変更後のファイル。削除した行は元の位置に差し込む)",
  );
  const diffJumps = within(region).getAllByRole("button", { name: "元の箇所へ" });
  await act(async () => {
    fireEvent.click(diffJumps[1]!);
  });
  await flush();
  expect(controller.currentLine("main")?.id).toBe("diff:i1:2");
  expect(controller.windowLines("main").map((line) => line.text)).toContain("58 +索引を確かめる");
});

it("ファイル全体の引用の「元の箇所へ」で読み込めなかったときは要求を送り直さず、もう一度「ファイル全体を見る」を押すと読み込んで引用した行へ移る", async () => {
  const fileQuote = {
    source: "file" as const,
    path: "docs/rule.md",
    start: 58,
    end: 58,
    lines: ["索引を確かめる"],
  };
  const commented = item({
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "質問",
        quote: fileQuote,
        changedDiff: false,
        failed: false,
        createdAt: 10,
      },
    ],
  });
  const file = vi
    .fn()
    .mockRejectedValueOnce(new Error("失敗"))
    .mockResolvedValueOnce({
      path: "docs/rule.md",
      binary: false,
      tooLarge: false,
      lines: [
        { kind: "ctx" as const, lineNo: 51, text: "見出し" },
        { kind: "del" as const, lineNo: 58, text: "古い行" },
        { kind: "add" as const, lineNo: 58, text: "索引を確かめる" },
        { kind: "ctx" as const, lineNo: 59, text: "次の行" },
      ],
    });
  const { controller, placeLine, key, pressMenu, flush } = await mount({
    data: { improvements: [improvement({ items: [commented] })], lastApply: null },
    api: { file },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "comment:i1"));
  await key("Enter");
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
  const region = screen.getByRole("region", { name: "スレッド: docs/rule.md" });
  const jumps = within(region).getAllByRole("button", { name: "元の箇所へ" });
  await act(async () => {
    fireEvent.click(jumps[1]!);
  });
  await waitFor(() => expect(file).toHaveBeenCalledTimes(1));
  await flush();
  const notice = controller.snapshot().notice;
  expect(notice).toEqual({
    message: "ファイル全体を読み込めませんでした",
    kind: "error",
  });
  await flush();
  expect(file).toHaveBeenCalledTimes(1);
  expect(controller.snapshot().notice).toBe(notice);
  expect(controller.windowLines("main").map((line) => line.text)).toContain("58 -古い行");
  await pressMenu("ファイル全体を見る");
  await waitFor(() => expect(file).toHaveBeenCalledTimes(2));
  await flush();
  expect(controller.currentLine("main")?.id).toBe("file:i1:2");
});

it("ファイル全体の引用の移動中に変更の単位が一覧から消えたら、要求を送り直さず移動もしない", async () => {
  const fileQuote = {
    source: "file" as const,
    path: "docs/rule.md",
    start: 58,
    end: 58,
    lines: ["索引を確かめる"],
  };
  const commented = item({
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "質問",
        quote: fileQuote,
        changedDiff: false,
        failed: false,
        createdAt: 10,
      },
    ],
  });
  let resolveFile: (value: ImprovementFile) => void = () => {};
  const file = vi.fn(
    () =>
      new Promise<ImprovementFile>((resolve) => {
        resolveFile = resolve;
      }),
  );
  const { controller, state, listeners, placeLine, key, flush } = await mount({
    data: { improvements: [improvement({ items: [commented] })], lastApply: null },
    api: { file },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "comment:i1"));
  await key("Enter");
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
  const region = screen.getByRole("region", { name: "スレッド: docs/rule.md" });
  const jumps = within(region).getAllByRole("button", { name: "元の箇所へ" });
  await act(async () => {
    fireEvent.click(jumps[1]!);
  });
  await waitFor(() => expect(file).toHaveBeenCalledTimes(1));
  state.improvements[0]!.items = [];
  await act(async () => {
    listeners.get("improvements")?.();
  });
  await flush();
  await act(async () => {
    resolveFile({
      path: "docs/rule.md",
      binary: false,
      tooLarge: false,
      lines: [{ kind: "add", lineNo: 58, text: "索引を確かめる" }],
    });
  });
  await flush();
  expect(file).toHaveBeenCalledTimes(1);
  expect(controller.currentLine("main")?.id).not.toBe("file:i1:2");
});

it("変更の背景のモーダルで送信中に変更の単位が一覧から消えたら、モーダルを閉じて送信中の要求の結果を捨てる", async () => {
  let rejectComment: (error: Error) => void = () => {};
  const { controller, state, listeners, key, placeLine, flush } = await mount({
    api: {
      comment: vi.fn(
        () =>
          new Promise((_resolve, reject) => {
            rejectComment = reject;
          }),
      ) as unknown as ImprovementsApi["comment"],
    },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "item:i1"));
  await key("K");
  const dialog = screen.getByRole("dialog", { name: "変更の背景" });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "i" });
  });
  await act(async () => {
    controller.setPromptDraft("送る文");
  });
  let submitting: Promise<boolean> = Promise.resolve(true);
  act(() => {
    submitting = controller.snapshot().prompt!.submit("送る文") as Promise<boolean>;
  });
  await waitFor(() => expect(within(dialog).getByText("送っています…")).toBeTruthy());
  state.improvements[0]!.items = [];
  await act(async () => {
    listeners.get("improvements")?.();
  });
  await flush();
  expect(controller.snapshot().modal).toBeNull();
  expect(screen.queryByRole("dialog", { name: "変更の背景" })).toBeNull();
  await act(async () => {
    rejectComment(new Error("失敗"));
    expect(await submitting).toBe(false);
  });
});

it("前回の反映の「もう一度反映する」が 409 で失敗したら、メッセージを出して改善案を読み直す", async () => {
  const lastApply = {
    id: "run1",
    state: "failed" as const,
    appliedCount: 0,
    failures: [],
    messages: [],
    replying: false,
    createdAt: 1,
    finishedAt: 2,
  };
  const { api, controller, pressMenu, flush } = await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply,
    },
    api: {
      apply: vi.fn(async () => {
        throw new ImprovementApiError(
          409,
          "conflict",
          "改善案が変わりました。読み直して、もう一度確かめてください",
        );
      }),
    },
  });
  await pressMenu("もう一度反映する");
  await waitFor(() => expect(api.apply).toHaveBeenCalled());
  await flush();
  expect(controller.snapshot().notice).toEqual({
    message: "改善案が変わりました。読み直して、もう一度確かめてください",
    kind: "error",
  });
  expect(api.list).toHaveBeenCalledTimes(2);
});

it("（US-089）画面を離れて戻ったときは差分の行のカーソルと検索語を戻し、ファイル全体の行と見つからない差分の行は変更の単位の見出しに置く", async () => {
  const restored = await mount({
    place: {
      read: () => ({ lineId: "diff:i1:2", search: "索引を確かめる" }),
      remember: vi.fn(),
    },
  });
  expect(restored.controller.currentLine("main")?.id).toBe("diff:i1:2");
  const view = restored.mainView();
  expect(getCM(view)?.state.vim?.searchState_?.getQuery()?.source).toBe("索引を確かめる");
  expect(view.dom.querySelector(".cm-searchMatch")).toBeTruthy();
  const restoredIndex = restored.lineIndexOf("diff:i1:2");
  expect(view.state.selection.main.head).toBe(view.state.doc.line(restoredIndex + 1).from);
  cleanup();
  const fileLine = await mount({
    place: { read: () => ({ lineId: "file:i1:2", search: "" }), remember: vi.fn() },
  });
  expect(fileLine.controller.currentLine("main")?.id).toBe("item:i1");
  cleanup();
  const missing = await mount({
    place: { read: () => ({ lineId: "diff:i1:99", search: "" }), remember: vi.fn() },
  });
  expect(missing.controller.currentLine("main")?.id).toBe("item:i1");
});

it("（US-089）画面を離れると差分の行と検索語を覚え、ファイル全体の行は変更の単位の見出しとして覚える", async () => {
  const remembered = vi.fn();
  const { controller, mainView, key, placeLine } = await mount({
    place: { read: () => null, remember: remembered },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "diff:i1:2"));
  await key("/");
  const input = mainView().dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
  fireEvent.input(input, { target: { value: "索引を確かめる" } });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
  await act(async () => {});
  await act(async () => {
    await controller.navigate("/");
  });
  expect(remembered).toHaveBeenLastCalledWith({
    lineId: "diff:i1:2",
    search: "索引を確かめる",
  });
  cleanup();
  const fileRemembered = vi.fn();
  const second = await mount({ place: { read: () => null, remember: fileRemembered } });
  await second.pressMenu("ファイル全体を見る");
  await second.flush();
  await second.placeLine(
    second.controller.windowLines("main").findIndex((line) => line.id === "file:i1:2"),
  );
  await act(async () => {
    await second.controller.navigate("/");
  });
  expect(fileRemembered).toHaveBeenLastCalledWith({ lineId: "item:i1", search: "" });
});

it("（US-089）改善案の画面 (PC) の `/` 検索は、右のウィンドウのスレッドの行を探す", async () => {
  const commented = item({
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "設計でも要りますか?",
        quote: null,
        changedDiff: false,
        failed: false,
        createdAt: 10,
      },
      {
        id: "c2",
        author: "ai",
        body: "足しました",
        quote: null,
        changedDiff: true,
        failed: false,
        createdAt: 20,
      },
    ],
  });
  const { controller, placeLine, rightView, flush } = await mount({
    data: { improvements: [improvement({ items: [commented] })], lastApply: null },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "comment:i1"));
  await act(async () =>
    controller.openRight({ view: "improvement-thread", target: "i1", parent: "imp1" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
  const view = rightView();
  await act(async () => {
    controller.focus("right");
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "/" });
  });
  const input = view.dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
  fireEvent.input(input, { target: { value: "足しました" } });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
  await act(async () => {});
  await flush();
  expect(controller.currentLine("right")?.id).toBe("thread:c2:body:0");
});

it("（US-089）改善案の画面の見出しの「やり直す」は回が動いているあいだは出ない", async () => {
  const { controller } = await mount({
    round: round({
      state: { ...round().state, running: true, retry: { candidates: 1, lessons: 2 } },
    }),
  });
  expect(controller.windowLines("main").find((line) => line.id === "header:retry")).toBeUndefined();
});

it("（US-089）ファイル全体の行は変更の単位の行として扱い、K の変更の背景と i のコメントが使える", async () => {
  const { controller, pressMenu, placeLine, key, flush } = await mount();
  await pressMenu("ファイル全体を見る");
  await flush();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "file:i1:2"));
  await key("K");
  const dialog = screen.getByRole("dialog", { name: "変更の背景" });
  expect(dialog).toBeTruthy();
  await act(async () => {
    fireEvent.keyDown(dialog, { key: "Escape" });
  });
  expect(screen.queryByRole("dialog", { name: "変更の背景" })).toBeNull();
  await key("i");
  expect(controller.snapshot().prompt?.label).toBe("コメント (docs/rule.md)");
});

it("（US-089）ファイル全体を読み込んでいるあいだは「ファイル全体を見る」を押せず、差分へ戻ったら届いた応答を捨てる。配信の更新を受けたときは、ファイル全体の表示を読み直す", async () => {
  const file = vi
    .fn()
    .mockResolvedValueOnce({
      path: "docs/rule.md",
      binary: false,
      tooLarge: false,
      lines: [{ kind: "ctx" as const, lineNo: 1, text: "一回目" }],
    })
    .mockResolvedValueOnce({
      path: "docs/rule.md",
      binary: false,
      tooLarge: false,
      lines: [{ kind: "ctx" as const, lineNo: 1, text: "二回目" }],
    });
  const { controller, pressMenu, listeners, flush } = await mount({ api: { file } });
  await pressMenu("ファイル全体を見る");
  await waitFor(() => expect(file).toHaveBeenCalledTimes(1));
  await flush();
  expect(controller.windowLines("main").map((line) => line.text)).toContain("1  一回目");
  await act(async () => {
    listeners.get("improvements")?.();
  });
  await waitFor(() => expect(file).toHaveBeenCalledTimes(2));
  await flush();
  expect(controller.windowLines("main").map((line) => line.text)).toContain("1  二回目");
});

it("（US-089）改善案の画面 (PC) の変更の単位のメニューの行の「採用を取り消す」を押すと採用を取り消す", async () => {
  const { api, pressMenu, flush } = await mount({
    data: { improvements: [improvement({ items: [item({ state: "adopted" })] })], lastApply: null },
  });
  await pressMenu("採用を取り消す");
  expect(api.adopt).toHaveBeenCalledWith("i1", false);
  await flush();
});

it("（US-089）スレッドの背景の引用カードの「元の箇所へ」を押すと、変更の背景のモーダルを開いて引用した行へカーソルを置く", async () => {
  const withWhy = item({
    why: "一行目の背景\n二行目の背景",
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "質問",
        quote: { source: "background", lines: ["二行目の背景"] },
        changedDiff: false,
        failed: false,
        createdAt: 10,
      },
    ],
  });
  const { controller, placeLine, flush } = await mount({
    data: { improvements: [improvement({ items: [withWhy] })], lastApply: null },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "comment:i1"));
  await act(async () =>
    controller.openRight({ view: "improvement-thread", target: "i1", parent: "imp1" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "スレッド: docs/rule.md" })).toBeTruthy(),
  );
  const region = screen.getByRole("region", { name: "スレッド: docs/rule.md" });
  const jumps = within(region).getAllByRole("button", { name: "元の箇所へ" });
  await act(async () => {
    fireEvent.click(jumps[1]!);
  });
  await flush();
  const dialog = screen.getByRole("dialog", { name: "変更の背景" });
  const matches = within(dialog).getAllByText("二行目の背景");
  expect(matches.some((element) => element.className.includes("outline-accent"))).toBe(true);
});

it("（US-089）深いリンクの id で開くとその改善案の先頭の変更の単位の行にカーソルを置き、検証を緩める変更の印を出す", async () => {
  const loosened = item({
    id: "i2",
    path: "b.md",
    loosensVerification: true,
    justification: "判断を変えていない",
  });
  const { controller } = await mount({
    id: "b",
    data: {
      improvements: [
        improvement({ id: "a", title: "改善案 a", items: [item()] }),
        improvement({ id: "b", title: "改善案 b", items: [loosened] }),
      ],
      lastApply: null,
    },
  });
  await waitFor(() => expect(controller.currentLine("main")?.id).toBe("item:i2"));
  expect(controller.windowLines("main").map((line) => line.text)).toContain(
    "b.md　変更、追加 2 行、削除 2 行　レビュー待ち　検証を緩める変更を含む",
  );
});

it("（US-089）存在しない改善案の id で開くと、見つからないと知らせて一覧へ戻る", async () => {
  const { controller, replaceViewUrl } = await mount({ id: "missing" });
  await waitFor(() => expect(replaceViewUrl).toHaveBeenCalledWith("/improvements", undefined));
  expect(controller.snapshot().notice?.message).toBe("改善案が見つかりません");
});

it("（US-089）背景の分割ウィンドウの改善案で id が見つからないときは、操作中の分割の URL と画面を変えず、背景の分割の URL だけを /improvements に置き換える", async () => {
  const { controller, replaceViewUrl, backgroundSplit } = await mount({
    background: true,
    id: "missing",
    backgroundUrl: "/improvements/missing",
  });
  await waitFor(() => {
    expect(controller.splitWindows.state(backgroundSplit!)?.url).toBe("/improvements");
  });
  expect({
    focusedUrl: controller.splitWindows.splits().find((split) => split.id !== backgroundSplit)?.url,
    optionsUrl: controller.options.url,
    backgroundEntry: controller.splitWindows.state(backgroundSplit!)?.entry,
    replaceViewUrl: replaceViewUrl.mock.calls.filter(([url]) => url === "/improvements"),
    notice: controller.snapshot().notice?.message,
  }).toEqual({
    focusedUrl: "/",
    optionsUrl: "/",
    backgroundEntry: undefined,
    replaceViewUrl: [],
    notice: "改善案が見つかりません",
  });
});

it("（US-089）やり直すの要求が 409 なら、エラーのメッセージを出して設定を読み直す", async () => {
  const { api, controller, pressMenu, flush } = await mount({
    round: round({
      state: { ...round().state, retry: { candidates: 1, lessons: 2 } },
    }),
    api: {
      retry: vi.fn(async () => {
        throw new ImprovementApiError(409, "conflict", "作れなかった改善案はありません");
      }),
    },
  });
  const settingsCalls = vi.mocked(api.settings).mock.calls.length;
  await pressMenu("やり直す");
  await flush();
  expect(controller.snapshot().notice).toEqual({
    message: "作れなかった改善案はありません",
    kind: "error",
  });
  expect(vi.mocked(api.settings).mock.calls.length).toBe(settingsCalls + 1);
});

it("（US-089）前回の反映の「もう一度反映する」は確認を出さずに前回の回の識別子を引き継いで送る", async () => {
  const lastApply = {
    id: "run1",
    state: "failed" as const,
    appliedCount: 0,
    failures: [],
    messages: [],
    replying: false,
    createdAt: 1,
    finishedAt: 2,
  };
  const { api, pressMenu, flush } = await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply,
    },
  });
  await pressMenu("もう一度反映する");
  await waitFor(() =>
    expect(api.apply).toHaveBeenCalledWith([{ itemId: "i1", headCommit: "h1" }], "run1"),
  );
  await flush();
  expect(screen.queryByLabelText("操作の確認")).toBeNull();
});

it("（US-089）反映の要求を送った後に画面を離れたら、届いた失敗を別の画面へ出さない", async () => {
  let rejectApply!: (error: Error) => void;
  const { api, controller, pressMenu, mainView } = await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: null,
    },
    api: {
      apply: vi.fn(
        () =>
          new Promise<{ runId: string; state: "applying" }>((_resolve, reject) => {
            rejectApply = reject;
          }),
      ),
    },
  });
  await pressMenu("採用した 1 件を反映する");
  await act(async () => {
    fireEvent.keyDown(mainView().contentDOM, { key: "y" });
  });
  await waitFor(() => expect(api.apply).toHaveBeenCalled());
  await act(async () => controller.beginNavigation());
  await act(async () => {
    rejectApply(new Error("届いた失敗"));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(controller.snapshot().notice).toBeNull();
});

it("（US-089）前回の反映の「閉じる」を押すと前回の反映の表示と会話の欄を消す", async () => {
  const lastApply = {
    id: "run1",
    state: "failed" as const,
    appliedCount: 0,
    failures: [],
    messages: [],
    replying: false,
    createdAt: 1,
    finishedAt: 2,
  };
  const { controller, pressMenu, flush } = await mount({
    data: { improvements: [improvement()], lastApply },
  });
  await pressMenu("閉じる");
  await flush();
  expect(controller.windowLines("main").map((line) => line.text)).not.toContain(
    "前回の反映に失敗しました",
  );
});

it("（US-089）見出しの「進捗の詳細」を押すと進捗の画面を開く", async () => {
  const { navigate, pressMenu } = await mount();
  await pressMenu("進捗の詳細");
  expect(navigate).toHaveBeenLastCalledWith("/improvements/progress");
});

it("（US-089）拾う会話の件数は、前後の空白を除いて空なら上限なしで回を始め、0・負数・小数・先頭 0 は断る", async () => {
  const { api, controller, pressMenu, flush } = await mount();
  const submit = async (value: string) => {
    if (!controller.snapshot().prompt) await pressMenu("今すぐまとめる");
    await act(async () => controller.setPromptDraft(value));
    await act(async () => {
      await controller.submitPrompt(value);
    });
    await flush();
  };
  await submit("  ");
  expect(api.round).toHaveBeenLastCalledWith(undefined);
  vi.mocked(api.round).mockClear();
  for (const value of ["0", "-1", "1.5", "03"]) {
    await act(async () => controller.update({ notice: null }));
    await submit(value);
    expect(api.round).not.toHaveBeenCalled();
    expect(controller.snapshot().notice).toEqual({
      message: "拾う会話の件数は 1 以上の整数で入力してください",
      kind: "error",
    });
  }
});

it("（US-089）折り返す長い行を含む差分でも j / k は 1 回に 1 つの元の行へ移り、/ の検索の一致も元の行に 1 つ出る", async () => {
  const longText = `折り返す語${"長い語".repeat(40)}`;
  const long = item({
    diff: {
      path: "docs/rule.md",
      status: "modified",
      binary: false,
      hunks: [
        {
          oldStart: 1,
          oldLines: 0,
          newStart: 1,
          newLines: 3,
          lines: [1, 2, 3].map((no) => ({
            kind: "add" as const,
            oldNo: null,
            newNo: no,
            text: longText,
          })),
        },
      ],
    },
  });
  const { controller, key, placeLine, mainView } = await mount({
    data: { improvements: [improvement({ items: [long] })], lastApply: null },
  });
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "diff:i1:0"));
  const view = mainView();
  const move = vi.spyOn(view, "moveVertically").mockImplementation((range) => range);
  await key("j");
  expect(controller.currentLine("main")?.id).toBe("diff:i1:1");
  await key("k");
  expect(controller.currentLine("main")?.id).toBe("diff:i1:0");
  move.mockRestore();
  await placeLine(controller.windowLines("main").findIndex((line) => line.id === "header:title"));
  await key("/");
  const input = mainView().dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
  fireEvent.input(input, { target: { value: "折り返す語" } });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
  await act(async () => {});
  expect(controller.currentLine("main")?.id).toBe("diff:i1:0");
  await key("n");
  expect(controller.currentLine("main")?.id).toBe("diff:i1:1");
  await key("n");
  expect(controller.currentLine("main")?.id).toBe("diff:i1:2");
  await key("n");
  expect(controller.currentLine("main")?.id).toBe("diff:i1:0");
});
