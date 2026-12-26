import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type {
  Improvement,
  ImprovementItemView,
  ImprovementsResponse,
} from "../../../shared/api/improvements";
import type { ImprovementView } from "../../../shared/settings/improvement";
import type { ServerMessage } from "../../../shared/ws";
import { BufferController } from "../../buffer/controller";
import { layoutRects } from "../../buffer/window-layout";
import { runShellRead } from "../../buffer/shell-read.test-support";
import { Layout } from "../../buffer/Layout";
import {
  createImprovementsStore,
  ImprovementApiError,
  type ImprovementsApi,
} from "../../lib/improvements-api";
import { ImprovementsPage } from "./improvements-page";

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
        oldLines: 1,
        newStart: 58,
        newLines: 1,
        lines: [
          { kind: "del", oldNo: 58, newNo: null, text: "古い行" },
          { kind: "add", oldNo: null, newNo: 58, text: "索引を確かめる" },
        ],
      },
    ],
  },
  comments: [
    {
      id: "c1",
      author: "developer",
      body: "設計でも要りますか?",
      changedDiff: false,
      failed: false,
      createdAt: 100,
    },
  ],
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
  branch: "main",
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

const round = (running = false): ImprovementView => ({
  enabled: true,
  personalRepository: "",
  personalPaths: "",
  state: {
    lastStartedAt: 1796950000000,
    lastFinishedAt: 1796950000000,
    lastKind: "daily",
    lastFullStartedAt: 1796950000000,
    running,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: null,
  },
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
    comment: vi.fn(async () => ({
      comment: {
        id: "c2",
        author: "developer" as const,
        body: "本文",
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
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
    controller.splitWindows.setUrl(second, options.backgroundUrl ?? "/improvements", "e2");
    controller.focusSplit(first);
  }
  const registerWindow = vi.spyOn(controller, "registerWindow");
  const page = (
    <ImprovementsPage
      controller={controller}
      store={store}
      api={api}
      formatTime={(at) => new Date(at).toISOString()}
      id={options.id}
    />
  );
  const view = render(
    <Layout
      controller={controller}
      main={options.background ? null : page}
      renderSplit={
        options.background
          ? (id) => (id === backgroundSplit ? page : <div data-focused-split="" />)
          : undefined
      }
    />,
  );
  await waitFor(() => {
    if (state.improvements.length > 0) expect(screen.getByText("反映していない差分")).toBeTruthy();
    else expect(screen.getByText("反映していない差分")).toBeTruthy();
  });
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const host = () => screen.getByLabelText("バッファ");
  const press = (key: string, extra: Record<string, unknown> = {}) =>
    act(async () => {
      fireEvent.keyDown(host(), { key, ...extra });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  const openThread = async () => {
    await act(async () => {
      const toggle = screen.getAllByRole("button", { name: /変更背景/ })[0]!;
      fireEvent.click(toggle);
      host().focus();
    });
  };
  return {
    view,
    api,
    store,
    controller,
    state,
    listeners,
    host,
    press,
    openThread,
    replaceViewUrl,
    navigate,
    registerWindow,
    backgroundSplit,
  };
}

it("反映していない差分が 0 件なら、空の案内と「今すぐまとめる」を出す", async () => {
  await mount({ data: { improvements: [], lastApply: null } });
  expect(screen.getByText("反映していない差分はありません")).toBeTruthy();
  expect(
    screen.getByText(
      "閉じた会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。",
    ),
  ).toBeTruthy();
  const button = screen.getByRole("button", { name: "未反映分をまとめて反映する" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
});

it("見出しに件数と最後にまとめた時刻を出し、今すぐまとめると回を始める", async () => {
  const { api } = await mount();
  expect(screen.getByText("改善案 1 件・1 ファイル")).toBeTruthy();
  expect(screen.getByText(/最後にまとめた時刻:/)).toBeTruthy();
  await act(async () => screen.getByRole("button", { name: "今すぐまとめる" }).click());
  expect(api.round).toHaveBeenCalled();
});

it("今すぐまとめるの拾う会話の件数は、前後の空白を除いて空なら上限なし、1 以上の整数ならその件数を送り、それ以外は送らずにメッセージ行に理由を出す", async () => {
  const { api, controller } = await mount();
  const input = screen.getByRole("textbox", { name: "拾う会話の件数" }) as HTMLInputElement;
  expect(input.placeholder).toBe("空なら全部");
  await act(async () => {
    fireEvent.change(input, { target: { value: " 3 " } });
  });
  await act(async () => {
    screen.getByRole("button", { name: "今すぐまとめる" }).click();
  });
  expect(api.round).toHaveBeenLastCalledWith(3);
  await act(async () => {
    fireEvent.change(input, { target: { value: "  " } });
  });
  await act(async () => {
    screen.getByRole("button", { name: "今すぐまとめる" }).click();
  });
  expect(api.round).toHaveBeenLastCalledWith(undefined);
  vi.mocked(api.round).mockClear();
  for (const value of ["0", "-1", "1.5", "abc", "03"]) {
    await act(async () => {
      fireEvent.change(input, { target: { value } });
    });
    await act(async () => {
      controller.update({ notice: null });
      screen.getByRole("button", { name: "今すぐまとめる" }).click();
    });
    expect(api.round).not.toHaveBeenCalled();
    expect(controller.snapshot().notice).toEqual({
      message: "拾う会話の件数は 1 以上の整数で入力してください",
      kind: "error",
    });
  }
});

it("採用するを押すと採用済みになり、未反映分をまとめて反映するで確認を出し、はいで採用した変更を送る", async () => {
  const mounted = await mount();
  vi.mocked(mounted.api.adopt).mockImplementation(async (_id: string, adopted: boolean) => {
    mounted.state.improvements[0]!.items[0]!.state = adopted ? "adopted" : "open";
    return { state: adopted ? "adopted" : "open" };
  });
  await mounted.openThread();
  await act(async () => screen.getByRole("button", { name: "採用する" }).click());
  expect(mounted.api.adopt).toHaveBeenCalledWith("i1", true);
  await waitFor(() => expect(screen.getByRole("button", { name: "採用を取り消す" })).toBeTruthy());
  const apply = screen.getByRole("button", { name: "未反映分をまとめて反映する" });
  expect((apply as HTMLButtonElement).disabled).toBe(false);
  await act(async () => apply.click());
  const dialog = screen.getByRole("alertdialog", { name: "反映の確認" });
  expect(dialog.textContent).toContain(
    "採用した 1 件の変更をまとめて反映しますか? 取り消せません。",
  );
  expect(document.activeElement?.textContent).toBe("いいえ (n)");
  await act(async () => screen.getByRole("button", { name: "はい (y)" }).click());
  await waitFor(() =>
    expect(mounted.api.apply).toHaveBeenCalledWith([{ itemId: "i1", headCommit: "h1" }]),
  );
  await waitFor(() => expect(screen.getByText("反映しています")).toBeTruthy());
});

it("j / k と Enter で変更背景とコメントを開き、i で返信、a で採用、x で却下の入力欄を開く", async () => {
  const { controller, host, press, api } = await mount();
  await act(async () => {
    host().focus();
  });
  await press("j");
  await press("j");
  await press("j");
  await press("Enter");
  await waitFor(() =>
    expect(screen.getByText("設計でも要りますか?", { exact: false })).toBeTruthy(),
  );
  expect(screen.getByText(/当てはまる場面: 検索を足すとき/)).toBeTruthy();
  await press("i");
  expect(controller.snapshot().prompt?.label).toContain("コメント (行 58〜59 への返信)");
  await act(async () => controller.closePrompt());
  await press("a");
  expect(api.adopt).toHaveBeenCalledWith("i1", true);
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  await press("x");
  expect(controller.snapshot().prompt?.label).toBe("却下の理由");
  await act(async () => controller.closePrompt());
});

it("却下する理由とコメントを入力欄から送ると、入力欄の操作で API を呼ぶ", async () => {
  const { controller, api, openThread } = await mount();
  await openThread();
  await act(async () => screen.getByRole("button", { name: "却下する" }).click());
  expect(controller.snapshot().prompt?.label).toBe("却下の理由");
  await act(async () => {
    await controller.submitPrompt("要らない");
  });
  expect(api.reject).toHaveBeenCalledWith("i1", "要らない");
  await act(async () => screen.getByRole("button", { name: "返信する" }).click());
  expect(controller.snapshot().prompt?.label).toContain("への返信");
  await act(async () => {
    await controller.submitPrompt("質問です");
  });
  expect(api.comment).toHaveBeenCalledWith("i1", "質問です");
});

it.each([
  ["却下する", "reject", "i1", 500],
  ["返信する", "comment", "i1", 2000],
  ["AI と直す", "failureMessage", "run1", 2000],
] as const)(
  "「%s」の欄は :r! の追記後の本文が上限ちょうどなら入れ、1 文字超えるときは断って送らない",
  async (name, action, id, max) => {
    const { controller, api, openThread } = await mount({
      data: {
        improvements: [improvement()],
        lastApply: {
          id: "run1",
          state: "failed",
          appliedCount: 0,
          failures: [],
          messages: [],
          createdAt: 1,
          replying: false,
          finishedAt: 2,
        },
      },
    });
    if (name !== "AI と直す") await openThread();
    fireEvent.click(screen.getByRole("button", { name }));
    const target = { projectId: null, conversationId: null, worktreeId: null };
    await runShellRead(controller, "echo over", { output: "あ".repeat(max), target });
    expect(controller.snapshot().notice?.message).toBe(
      "本文は " + max.toLocaleString("ja-JP") + " 文字までです。出力を絞って実行してください",
    );
    expect(controller.promptText()).toBe("");
    const exact = "あ".repeat(max - 1);
    await runShellRead(controller, "echo exact", { output: exact, target });
    expect(controller.promptText()).toBe(`\n${exact}`);
    expect(api[action]).not.toHaveBeenCalled();
    await act(() => controller.submitPrompt(controller.promptText()));
    expect(api[action]).toHaveBeenCalledExactlyOnceWith(id, `\n${exact}`);
  },
);

it("背景の分割ウィンドウの改善案は自分の分割にウィンドウを登録し、背景の更新やフォーカスで操作中の分割の active と mode を変えず、検索を閉じると自分の分割を操作中にし、URL と entry は自分の分割から読む", async () => {
  const { controller, listeners, host, press, registerWindow, backgroundSplit } = await mount({
    background: true,
  });
  const call = registerWindow.mock.calls.find((args) => args[3] === backgroundSplit)!;
  const handle = call[1];
  const expected = {
    url: "/improvements",
    entry: "e2",
    opening: controller.splitOpening(backgroundSplit!),
  };
  act(() => controller.update({ active: "main", mode: "VISUAL" }));
  await act(async () => {
    listeners.get("improvements")?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  const afterUpdate = {
    split: controller.snapshot().splitId,
    active: controller.snapshot().active,
    mode: controller.snapshot().mode,
  };
  await act(async () => {
    fireEvent.focus(host());
  });
  const afterFocus = {
    split: controller.snapshot().splitId,
    active: controller.snapshot().active,
    mode: controller.snapshot().mode,
    memory: controller.positions.screen("/improvements")?.active,
  };
  await press("/");
  const input = screen.getByRole("textbox", { name: "差分とコメントを検索" });
  await act(async () => fireEvent.change(input, { target: { value: "索引" } }));
  await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
  expect({
    registered: { url: handle.url, entry: handle.entry, opening: handle.opening },
    expected,
    afterUpdate,
    afterFocus,
    afterSearch: {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    },
  }).toEqual({
    registered: expected,
    expected,
    afterUpdate: { split: "w1", active: "main", mode: "VISUAL" },
    afterFocus: { split: "w1", active: "main", mode: "VISUAL", memory: "main" },
    afterSearch: { split: "w2", active: "main" },
  });
});

it("/ で検索の欄を開くと、差分・変更背景・折りたたんだコメントの中を探して一致数と一致へ移る", async () => {
  const { controller, host, press } = await mount();
  await act(async () => host().focus());
  await press("/");
  const input = screen.getByRole("textbox", { name: "差分とコメントを検索" });
  await act(async () => fireEvent.change(input, { target: { value: "設計でも要りますか" } }));
  expect(screen.getByText("1/1")).toBeTruthy();
  await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
  expect(screen.queryByRole("textbox", { name: "差分とコメントを検索" })).toBeNull();
  fireEvent.keyDown(host(), { key: "n" });
  fireEvent.keyDown(host(), { key: "n" });
  await waitFor(() =>
    expect(controller.snapshot().notice?.message).toBe("末尾まで検索したので先頭から続けます"),
  );
});

it("前回の反映に失敗していれば理由とボタンを出し、もう一度反映するは前の回を引き継ぎ、AI と直すで入力欄を開く", async () => {
  const failed = {
    id: "run1",
    state: "failed" as const,
    appliedCount: 0,
    failures: [
      {
        repository: "owner/harness",
        path: "docs/rule.md",
        range: { start: 1, end: 2 },
        itemId: "i1",
        reason: "push を拒まれました",
      },
    ],
    messages: [
      {
        id: "m1",
        author: "developer" as const,
        body: "直して",
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    ],
    createdAt: 1,
    replying: false,
    finishedAt: 2,
  };
  const { controller, api } = await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: failed,
    },
  });
  expect(screen.getByText("前回の反映に失敗しました")).toBeTruthy();
  expect(screen.getByText(/push を拒まれました/)).toBeTruthy();
  await act(async () => screen.getByRole("button", { name: "もう一度反映する" }).click());
  await waitFor(() =>
    expect(api.apply).toHaveBeenCalledWith([{ itemId: "i1", headCommit: "h1" }], "run1"),
  );
  await act(async () => screen.getByRole("button", { name: "AI と直す" }).click());
  expect(screen.getByText("直して")).toBeTruthy();
  expect(controller.snapshot().prompt?.label).toBe("失敗を AI と直す");
  await act(async () => {
    await controller.submitPrompt("直してください");
  });
  expect(api.failureMessage).toHaveBeenCalledWith("run1", "直してください");
});

it("コンフリクトを直して提案しなおした変更があると、その知らせとファイルを出す", async () => {
  await mount({
    data: {
      improvements: [
        improvement({
          items: [item({ state: "open", conflictResolved: true, error: "衝突を直した" })],
        }),
      ],
      lastApply: null,
    },
  });
  expect(screen.getByText("コンフリクトを自動で直して提案しなおしました")).toBeTruthy();
  expect(
    screen.getByText(/ぶつかった箇所を含めた差分と、直した理由を変更背景に書いています/),
  ).toBeTruthy();
});

it("検索を確定・取り消すと差分のバッファへフォーカスが戻り、入力欄が Normal のときは / で入力欄を閉じて検索を開く", async () => {
  const { controller, host, press, openThread } = await mount();
  await act(async () => host().focus());
  await press("/");
  const input = screen.getByRole("textbox", { name: "差分とコメントを検索" });
  await act(async () => fireEvent.change(input, { target: { value: "索引" } }));
  await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
  expect(screen.queryByRole("textbox", { name: "差分とコメントを検索" })).toBeNull();
  expect(document.activeElement).toBe(host());
  await press("/");
  const again = screen.getByRole("textbox", { name: "差分とコメントを検索" });
  await act(async () => fireEvent.keyDown(again, { key: "Escape" }));
  expect(screen.queryByRole("textbox", { name: "差分とコメントを検索" })).toBeNull();
  expect(document.activeElement).toBe(host());
  await openThread();
  await act(async () => screen.getByRole("button", { name: "却下する" }).click());
  expect(controller.snapshot().prompt?.label).toBe("却下の理由");
  await act(async () => controller.update({ mode: "NORMAL" }));
  await press("/");
  expect(controller.snapshot().prompt).toBeNull();
  expect(screen.getByRole("textbox", { name: "差分とコメントを検索" })).toBeTruthy();
  await act(async () =>
    fireEvent.keyDown(screen.getByRole("textbox", { name: "差分とコメントを検索" }), {
      key: "Escape",
    }),
  );
  await act(async () => screen.getByRole("button", { name: "却下する" }).click());
  await press("/");
  expect(controller.snapshot().prompt).not.toBeNull();
  expect(screen.queryByRole("textbox", { name: "差分とコメントを検索" })).toBeNull();
});

it("反映の確認は Esc と Ctrl+[ で閉じ、閉じた後に反映ボタンへフォーカスが戻る", async () => {
  await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: null,
    },
  });
  const apply = screen.getByRole("button", { name: "未反映分をまとめて反映する" });
  await act(async () => apply.click());
  expect(screen.getByRole("alertdialog", { name: "反映の確認" })).toBeTruthy();
  expect(document.activeElement?.textContent).toBe("いいえ (n)");
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
  expect(screen.queryByRole("alertdialog", { name: "反映の確認" })).toBeNull();
  expect(document.activeElement).toBe(apply);
  await act(async () => apply.click());
  expect(document.activeElement?.textContent).toBe("いいえ (n)");
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "[", ctrlKey: true }));
  expect(screen.queryByRole("alertdialog", { name: "反映の確認" })).toBeNull();
  expect(document.activeElement).toBe(apply);
});

it("反映の確認を取り消した後もボタンから操作を続けられ、n でも閉じる", async () => {
  await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: null,
    },
  });
  const apply = screen.getByRole("button", { name: "未反映分をまとめて反映する" });
  await act(async () => apply.click());
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "n" }));
  expect(screen.queryByRole("alertdialog", { name: "反映の確認" })).toBeNull();
  expect(document.activeElement).toBe(apply);
});

it("反映の要求を送った後に画面を離れたら、届いた失敗を別の画面へ出さない", async () => {
  let rejectApply!: (error: Error) => void;
  const mounted = await mount({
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
  const apply = screen.getByRole("button", { name: "未反映分をまとめて反映する" });
  await act(async () => apply.click());
  await act(async () => screen.getByRole("button", { name: "はい (y)" }).click());
  expect(mounted.api.apply).toHaveBeenCalled();
  await act(async () => mounted.controller.beginNavigation());
  await act(async () => {
    rejectApply(new Error("届いた失敗"));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(mounted.controller.snapshot().notice).toBeNull();
});

it("検証を緩める変更の印と変更背景の根拠を出し、深いリンクの id の変更の単位にカーソルを置く", async () => {
  const loosened = item({
    id: "i2",
    path: "b.md",
    loosensVerification: true,
    justification: "判断を変えていない",
    why: "- **索引を確かめる**\n  検証を緩める変更を含みます\n  AI が示した根拠: 判断を変えていない",
  });
  const { host, press } = await mount({
    id: "b",
    data: {
      improvements: [
        improvement({ id: "a", title: "改善案 a", items: [item()] }),
        improvement({ id: "b", title: "改善案 b", items: [loosened] }),
      ],
      lastApply: null,
    },
  });
  await waitFor(() => expect(host().getAttribute("data-cursor-stop")).toBe("item:i2"));
  expect(screen.getByRole("heading", { name: "改善案 b" })).toBeTruthy();
  expect(screen.getByText("検証を緩める変更を含む")).toBeTruthy();
  await press("j");
  await press("j");
  await press("j");
  await press("Enter");
  await waitFor(() => expect(screen.getByText(/検証を緩める変更を含みます/)).toBeTruthy());
  expect(screen.getByText(/AI が示した根拠: 判断を変えていない/)).toBeTruthy();
});

it("存在しない改善案の id で開くと、見つからないと知らせて一覧へ戻る", async () => {
  const { controller, replaceViewUrl } = await mount({ id: "missing" });
  await waitFor(() => expect(replaceViewUrl).toHaveBeenCalledWith("/improvements", undefined));
  expect(controller.snapshot().notice?.message).toBe("改善案が見つかりません");
});

it("反映が終わると完了の知らせと反映した件数を出す", async () => {
  await mount({
    data: {
      improvements: [],
      lastApply: {
        id: "r1",
        state: "done",
        appliedCount: 1,
        failures: [],
        messages: [],
        createdAt: 1,
        replying: false,
        finishedAt: 2,
      },
    },
  });
  expect(screen.getByText("1 件の変更を反映しました")).toBeTruthy();
});

it("AI が差分を直したときは、直した差分を確かめてもう一度採用するよう案内する", async () => {
  await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: {
        id: "r1",
        state: "failed",
        appliedCount: 0,
        failures: [
          {
            repository: "owner/harness",
            path: "docs/rule.md",
            range: { start: 1, end: 2 },
            itemId: "i1",
            reason: "push を拒まれました",
          },
        ],
        messages: [
          {
            id: "m1",
            author: "ai",
            body: "差分を直して提案しなおしました",
            changedDiff: true,
            failed: false,
            createdAt: 1,
          },
        ],
        createdAt: 1,
        replying: false,
        finishedAt: 2,
      },
    },
  });
  await act(async () => screen.getByRole("button", { name: "AI と直す" }).click());
  expect(
    screen.getByText("直した差分を確かめて、もう一度採用してから反映してください"),
  ).toBeTruthy();
});

it("背景の分割ウィンドウの改善案で id が見つからないときは、操作中の分割の URL と画面を変えず、背景の分割の URL だけを /improvements に置き換える", async () => {
  const { controller, replaceViewUrl, backgroundSplit } = await mount({
    background: true,
    id: "missing",
    backgroundUrl: "/improvements/missing",
  });
  await waitFor(() => {
    expect(controller.splitWindows.state(backgroundSplit!)?.url).toBe("/improvements");
  });
  expect({
    focused: controller.snapshot().splitId,
    focusedUrl: controller.splitWindows.splits().find((split) => split.id !== backgroundSplit)?.url,
    optionsUrl: controller.options.url,
    background: {
      url: controller.splitWindows.state(backgroundSplit!)?.url,
      entry: controller.splitWindows.state(backgroundSplit!)?.entry,
    },
    shell: controller.splitShell().splits.map((split) => split.url),
    replaceViewUrl: replaceViewUrl.mock.calls.filter(([url]) => url === "/improvements"),
    notice: controller.snapshot().notice?.message,
  }).toEqual({
    focused: "w1",
    focusedUrl: "/",
    optionsUrl: "/",
    background: { url: "/improvements", entry: undefined },
    shell: ["/", "/improvements"],
    replaceViewUrl: [],
    notice: "改善案が見つかりません",
  });
});

it("背景の分割ウィンドウの改善案にはカーソルの輪郭を出さず、その分割へフォーカスを移すと出す", async () => {
  const { controller, backgroundSplit } = await mount({ background: true });
  const row = () => document.querySelector<HTMLElement>('[data-diff-stop="0"]')!;
  const before = row().className.includes("outline-accent");
  act(() => {
    controller.focusSplit(backgroundSplit!);
  });
  expect({
    before,
    after: row().className.includes("outline-accent"),
    split: controller.snapshot().splitId,
    active: controller.snapshot().active,
  }).toEqual({
    before: false,
    after: true,
    split: "w2",
    active: "main",
  });
});

it("リサイズモードのあいだは、Ctrl+r のあと j / k で高さを変え、/ や x では画面の操作をせず、Enter と Esc で終わる", async () => {
  const { controller, host, press } = await mount();
  await act(async () => {
    await controller.openInNewSplit("vertical", "/other", "none");
  });
  await act(async () => {
    host().focus();
  });
  const id = controller.snapshot().splitId;
  const height = () => {
    const rect = layoutRects(controller.snapshot().layout).get(id)!;
    return rect.bottom - rect.top;
  };
  await press("r", { ctrlKey: true });
  const entered = controller.snapshot().resize;
  await press("j");
  const taller = height();
  await press("k");
  const shorter = height();
  await press("/");
  const search = screen.queryByRole("textbox", { name: "差分とコメントを検索" });
  await press("x");
  const prompt = controller.snapshot().prompt;
  const stillResizing = controller.snapshot().resize;
  await press("Enter");
  const afterEnter = controller.snapshot().resize;
  await press("r", { ctrlKey: true });
  await press("Escape");
  expect({
    entered,
    taller,
    shorter,
    search,
    prompt,
    stillResizing,
    afterEnter,
    afterEsc: controller.snapshot().resize,
  }).toEqual({
    entered: "split",
    taller: 0.55,
    shorter: 0.5,
    search: null,
    prompt: null,
    stillResizing: "split",
    afterEnter: null,
    afterEsc: null,
  });
});

const failedApply = (): NonNullable<ImprovementsResponse["lastApply"]> => ({
  id: "run1",
  state: "failed",
  appliedCount: 0,
  failures: [
    {
      repository: "owner/harness",
      path: "docs/rule.md",
      range: { start: 1, end: 2 },
      itemId: "i1",
      reason: "push を拒まれました",
    },
  ],
  messages: [],
  createdAt: 1,
  replying: false,
  finishedAt: 2,
});

it("改善案の画面は、Ctrl+w j / k で見出し・前回の反映・差分の領域を切り替え、j / k と gg / G は選んでいる領域の中だけを移り、領域ごとに前にいた要素を覚える", async () => {
  const { host, press } = await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: failedApply(),
    },
  });
  await act(async () => host().focus());
  const stop = () => host().getAttribute("data-cursor-stop");
  expect(stop()).toBe("item:i1");
  await press("j");
  await press("j");
  expect(stop()).toBe("diff:i1:1");
  await press("w", { ctrlKey: true });
  await press("k");
  expect(stop()).toBe("lastApply:close");
  await press("w", { ctrlKey: true });
  await press("k");
  expect(stop()).toBe("header:progress");
  await press("j");
  expect(stop()).toBe("header:pickLimit");
  await press("j");
  expect(stop()).toBe("header:round");
  await press("j");
  expect(stop()).toBe("header:apply");
  await press("j");
  expect(stop()).toBe("header:apply");
  await press("w", { ctrlKey: true });
  await press("j");
  expect(stop()).toBe("lastApply:close");
  await press("G");
  expect(stop()).toBe("lastApply:toggleChat");
  await press("g");
  await press("g");
  expect(stop()).toBe("lastApply:close");
  await press("w", { ctrlKey: true });
  await press("j");
  expect(stop()).toBe("diff:i1:1");
  await press("G");
  expect(stop()).toBe("thread:i1");
  await press("w", { ctrlKey: true });
  await press("k");
  expect(stop()).toBe("lastApply:close");
  await press("w", { ctrlKey: true });
  await press("k");
  expect(stop()).toBe("header:apply");
});

it("改善案の画面の見出しは、j / k と Enter で入力欄とボタンを選んで操作でき、m / w のキーでも操作でき、操作している領域の要素にだけ輪郭を出す", async () => {
  const { api, host, press } = await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: null,
    },
  });
  await act(async () => host().focus());
  await press("w", { ctrlKey: true });
  await press("k");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:progress");
  await press("w", { ctrlKey: true });
  await press("j");
  expect(host().getAttribute("data-cursor-stop")).toBe("item:i1");
  await press("w", { ctrlKey: true });
  await press("k");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:progress");
  await press("j");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:pickLimit");
  await press("j");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:round");
  await press("j");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:apply");
  expect(document.querySelectorAll('[class*="outline-accent"]')).toHaveLength(1);
  expect(document.querySelector('[aria-current="true"]')?.textContent).toBe(
    "未反映分をまとめて反映する",
  );
  await press("Enter");
  expect(screen.getByRole("alertdialog", { name: "反映の確認" })).toBeTruthy();
  await press("n");
  expect(screen.queryByRole("alertdialog", { name: "反映の確認" })).toBeNull();
  await press("k");
  await press("k");
  await press("Enter");
  const input = screen.getByRole("textbox", { name: "拾う会話の件数" });
  expect(document.activeElement).toBe(input);
  expect(screen.getByText(/Enter でまとめる/)).toBeTruthy();
  await act(async () => {
    fireEvent.keyDown(input, { key: "Escape" });
  });
  expect(document.activeElement).toBe(host());
  expect(screen.getByText(/j \/ k 選ぶ/)).toBeTruthy();
  await press("j");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:round");
  await press("Enter");
  expect(api.round).toHaveBeenLastCalledWith(undefined);
  vi.mocked(api.round).mockClear();
  await press("k");
  await press("m");
  expect(document.activeElement).toBe(input);
  await act(async () => {
    fireEvent.change(input, { target: { value: "2" } });
    fireEvent.keyDown(input, { key: "Enter" });
  });
  expect(api.round).toHaveBeenLastCalledWith(2);
  await act(async () => {
    fireEvent.keyDown(input, { key: "Escape" });
  });
  await press("w");
  expect(screen.getByRole("alertdialog", { name: "反映の確認" })).toBeTruthy();
  expect(host().getAttribute("data-cursor-stop")).toBe("header:apply");
  await press("w");
  expect(screen.getByRole("alertdialog", { name: "反映の確認" })).toBeTruthy();
});

it("改善案の画面の前回の反映は、j / k と Enter でボタンを選んで操作でき、r / f / c のキーでも操作でき、閉じると差分へ戻る", async () => {
  const { api, controller, host, press } = await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: failedApply(),
    },
  });
  await act(async () => host().focus());
  const stop = () => host().getAttribute("data-cursor-stop");
  await press("w", { ctrlKey: true });
  await press("k");
  expect(stop()).toBe("lastApply:close");
  expect(document.querySelectorAll('[class*="outline-accent"]')).toHaveLength(1);
  expect(document.querySelector('[aria-current="true"]')?.textContent).toBe("閉じる");
  await press("j");
  expect(stop()).toBe("lastApply:retry");
  await press("j");
  expect(stop()).toBe("lastApply:toggleChat");
  await press("Enter");
  expect(controller.snapshot().prompt?.label).toBe("失敗を AI と直す");
  expect(stop()).toBe("lastApply:toggleChat");
  await act(async () => controller.closePrompt());
  expect(screen.getByRole("button", { name: "返信する" })).toBeTruthy();
  await press("j");
  expect(stop()).toBe("lastApply:reply");
  await press("Enter");
  expect(controller.snapshot().prompt?.label).toBe("失敗を AI と直す");
  await act(async () => controller.closePrompt());
  await press("f");
  expect(screen.queryByRole("button", { name: "返信する" })).toBeNull();
  expect(stop()).toBe("lastApply:toggleChat");
  await press("k");
  expect(stop()).toBe("lastApply:retry");
  await press("r");
  await waitFor(() =>
    expect(api.apply).toHaveBeenCalledWith([{ itemId: "i1", headCommit: "h1" }], "run1"),
  );
  await press("c");
  expect(screen.queryByText("前回の反映に失敗しました")).toBeNull();
  expect(stop()).toBe("item:i1");
  expect(document.querySelectorAll('[class*="outline-accent"]')).toHaveLength(1);
  expect(document.querySelector('[aria-current="true"]')?.textContent).toContain(
    "索引の確認を足す",
  );
});

it("前回の反映の閉じるは Enter でも押せ、閉じると差分の領域へ戻る", async () => {
  const { host, press } = await mount({
    data: {
      improvements: [improvement({ items: [item({ state: "adopted" })] })],
      lastApply: failedApply(),
    },
  });
  await act(async () => host().focus());
  await press("w", { ctrlKey: true });
  await press("k");
  expect(host().getAttribute("data-cursor-stop")).toBe("lastApply:close");
  await press("Enter");
  expect(screen.queryByText("前回の反映に失敗しました")).toBeNull();
  expect(host().getAttribute("data-cursor-stop")).toBe("item:i1");
});

it("差分の行で h / l と ← / → を押すと、その変更の単位の差分が横に 96px ずつスクロールし、回数を付けるとその数だけ動き、端で止まり、差分ごとに位置を持つ", async () => {
  const { host, press } = await mount({
    data: {
      improvements: [improvement({ items: [item(), item({ id: "i2", path: "other.md" })] })],
      lastApply: null,
    },
  });
  await act(async () => host().focus());
  const scrollOf = (id: string) =>
    document.querySelector<HTMLElement>(`[data-diff-scroll="${id}"]`)!;
  for (const id of ["i1", "i2"]) {
    const element = scrollOf(id);
    Object.defineProperty(element, "scrollWidth", { value: 500, configurable: true });
    Object.defineProperty(element, "clientWidth", { value: 100, configurable: true });
  }
  await press("l");
  expect(scrollOf("i1").scrollLeft).toBe(96);
  await press("3");
  await press("l");
  expect(scrollOf("i1").scrollLeft).toBe(384);
  await press("l");
  expect(scrollOf("i1").scrollLeft).toBe(400);
  await press("h");
  expect(scrollOf("i1").scrollLeft).toBe(304);
  await press("ArrowLeft");
  expect(scrollOf("i1").scrollLeft).toBe(208);
  await press("j");
  expect(scrollOf("i1").scrollLeft).toBe(208);
  await press("G");
  expect(host().getAttribute("data-cursor-stop")).toBe("thread:i2");
  await press("l");
  expect(scrollOf("i2").scrollLeft).toBe(96);
  expect(scrollOf("i1").scrollLeft).toBe(208);
  await press("ArrowRight");
  expect(scrollOf("i2").scrollLeft).toBe(192);
  await press("w", { ctrlKey: true });
  await press("k");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:progress");
  await press("l");
  expect(scrollOf("i2").scrollLeft).toBe(192);
});

it("改善を止めているときの見出しは、件数の欄と今すぐまとめるを出し、空なら回を始めずにメッセージ行に理由を出し、件数を入れるとその件数で回を始める", async () => {
  const { api, controller, host } = await mount({
    round: { ...round(), enabled: false },
  });
  expect(
    screen.getByText("改善を止めています。件数を入れると、その件数だけまとめます"),
  ).toBeTruthy();
  const input = screen.getByRole("textbox", { name: "拾う会話の件数" }) as HTMLInputElement;
  expect(input.placeholder).toBe("件数 (必須)");
  await act(async () => {
    controller.update({ notice: null });
    screen.getByRole("button", { name: "今すぐまとめる" }).click();
  });
  expect(api.round).not.toHaveBeenCalled();
  expect(controller.snapshot().notice).toEqual({
    message: "改善を止めているときは、拾う会話の件数を入れてください",
    kind: "error",
  });
  await act(async () => {
    fireEvent.change(input, { target: { value: " 3 " } });
    screen.getByRole("button", { name: "今すぐまとめる" }).click();
  });
  expect(api.round).toHaveBeenLastCalledWith(3);
  vi.mocked(api.round).mockClear();
  await act(async () => {
    fireEvent.change(input, { target: { value: " " } });
  });
  await act(async () => host().focus());
  await act(async () => {
    fireEvent.keyDown(host(), { key: "m" });
  });
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });
  expect(api.round).not.toHaveBeenCalled();
  expect(controller.snapshot().notice?.message).toBe(
    "改善を止めているときは、拾う会話の件数を入れてください",
  );
});

const retryRound = (state: Partial<ImprovementView["state"]> = {}): ImprovementView => ({
  ...round(),
  state: { ...round().state, retry: { candidates: 1, lessons: 2 }, ...state },
});

it("改善案の画面の見出しの「作れなかった改善案をやり直す」は、やり直しの対象があるあいだ出て、押すとやり直しの回を始める要求を送り、回が動いているあいだは出ない", async () => {
  const { api } = await mount({ round: retryRound() });
  const button = screen.getByRole("button", { name: "作れなかった改善案をやり直す" });
  expect(button.textContent).toBe("やり直す");
  expect(screen.getByText("作れなかった改善案があります")).toBeTruthy();
  await act(async () => button.click());
  expect(api.retry).toHaveBeenCalledTimes(1);
  cleanup();
  await mount({
    round: retryRound({ lastError: "改善案を作れませんでした。" }),
  });
  expect(screen.getByText(/最後の回の失敗: 改善案を作れませんでした。/)).toBeTruthy();
  expect(screen.getByText("次の回が始まると消えます")).toBeTruthy();
  expect(screen.getByRole("button", { name: "作れなかった改善案をやり直す" })).toBeTruthy();
  cleanup();
  await mount({ round: retryRound({ running: true }) });
  expect(screen.getByText(/まとめています/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "作れなかった改善案をやり直す" })).toBeNull();
  cleanup();
  await mount({ round: round() });
  expect(screen.queryByRole("button", { name: "作れなかった改善案をやり直す" })).toBeNull();
});

it("改善案の画面の見出しの「作れなかった改善案をやり直す」は、j / k で選んで Enter で押せる", async () => {
  const { api, host, press } = await mount({ round: retryRound() });
  await act(async () => host().focus());
  await press("w", { ctrlKey: true });
  await press("k");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:progress");
  await press("j");
  await press("j");
  await press("j");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:retry");
  expect(document.querySelector('[aria-current="true"]')?.textContent).toBe("やり直す");
  await press("Enter");
  expect(api.retry).toHaveBeenCalledTimes(1);
});

it("やり直すの要求が 409 なら、エラーのメッセージを出して設定を読み直す", async () => {
  const { api, controller } = await mount({
    round: retryRound(),
    api: {
      retry: vi.fn(async () => {
        throw new ImprovementApiError(409, "conflict", "作れなかった改善案はありません");
      }),
    },
  });
  const settingsCalls = vi.mocked(api.settings).mock.calls.length;
  await act(async () => {
    screen.getByRole("button", { name: "作れなかった改善案をやり直す" }).click();
  });
  expect(controller.snapshot().notice).toEqual({
    message: "作れなかった改善案はありません",
    kind: "error",
  });
  expect(vi.mocked(api.settings).mock.calls.length).toBe(settingsCalls + 1);
});

it("改善案の画面を開くと、変更の単位が 0 件なら見出しの件数の入力欄を選び、それも無ければ見出しの進捗の詳細を選ぶ", async () => {
  const first = await mount({ data: { improvements: [], lastApply: null } });
  await waitFor(() =>
    expect(first.host().getAttribute("data-cursor-stop")).toBe("header:pickLimit"),
  );
  cleanup();
  const running = await mount({
    data: { improvements: [], lastApply: failedApply() },
    round: { ...round(true), enabled: false },
  });
  await waitFor(() =>
    expect(running.host().getAttribute("data-cursor-stop")).toBe("header:progress"),
  );
});

it("改善案の画面の見出しの進捗の詳細を押すと進捗の画面を開き、キーでも開ける", async () => {
  const clicked = await mount();
  await act(async () => {
    screen.getByRole("button", { name: "進捗の詳細 ›" }).click();
  });
  expect(clicked.navigate).toHaveBeenLastCalledWith("/improvements/progress");
  cleanup();
  const keyed = await mount();
  await act(async () => keyed.host().focus());
  await keyed.press("w", { ctrlKey: true });
  await keyed.press("k");
  expect(keyed.host().getAttribute("data-cursor-stop")).toBe("header:progress");
  await keyed.press("Enter");
  expect(keyed.navigate).toHaveBeenLastCalledWith("/improvements/progress");
});

it("見出しの領域から / で検索すると差分の一致へ移り、Esc で検索を始めた領域の要素へ戻り、ボタンと入力欄の文字は探さない", async () => {
  const { controller, host, press } = await mount();
  await act(async () => host().focus());
  await press("w", { ctrlKey: true });
  await press("k");
  expect(host().getAttribute("data-cursor-stop")).toBe("header:progress");
  await press("/");
  const input = screen.getByRole("textbox", { name: "差分とコメントを検索" });
  await act(async () => fireEvent.change(input, { target: { value: "索引" } }));
  expect(host().getAttribute("data-cursor-stop")).toBe("item:i1");
  await act(async () => fireEvent.keyDown(input, { key: "Escape" }));
  expect(host().getAttribute("data-cursor-stop")).toBe("header:progress");
  await press("/");
  const again = screen.getByRole("textbox", { name: "差分とコメントを検索" });
  await act(async () =>
    fireEvent.change(again, { target: { value: "未反映分をまとめて反映する" } }),
  );
  expect(controller.snapshot().notice?.message).toBe("見つかりません: 未反映分をまとめて反映する");
});

it("分割ウィンドウの上下に別の分割ウィンドウがあっても、改善案の主のウィンドウの Ctrl+w j / k は領域の切り替えに使い、分割へは移らない", async () => {
  const { controller, host, press } = await mount();
  await act(async () => {
    await controller.openInNewSplit("vertical", "/other", "none");
  });
  const focused = controller.snapshot().splitId;
  await act(async () => {
    host().focus();
  });
  await press("w", { ctrlKey: true });
  await press("k");
  expect({
    split: controller.snapshot().splitId,
    stop: host().getAttribute("data-cursor-stop"),
  }).toEqual({ split: focused, stop: "header:progress" });
});
