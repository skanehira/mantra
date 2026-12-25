import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type {
  Improvement,
  ImprovementItemView,
  ImprovementsResponse,
} from "../../../shared/api/improvements";
import {
  createImprovementsStore,
  ImprovementApiError,
  type ImprovementsApi,
} from "../../lib/improvements-api";
import { inboxFixture } from "../../lib/inbox.test-support";
import { fullMotion } from "../../components/working-line";
import { createMemoryNavigation } from "../phone.test-support";
import { createSectionStore } from "../section-store";
import { ImprovementScreen, ImprovementsListScreen, ImprovementsRow } from "./ImprovementScreens";
import { InboxScreen } from "./ListScreens";

afterEach(cleanup);

const item = (id: string, extra: Partial<ImprovementItemView> = {}): ImprovementItemView => ({
  id,
  path: `${id}.md`,
  state: "open" as const,
  conflictResolved: false,
  replying: false,
  rejectReason: null,
  error: null,
  range: { start: 1, end: 2 },
  loosensVerification: false,
  justification: null,
  why: "- **索引を確かめる**\n  当てはまる場面: 検索を足すとき",
  cautions: [],
  diff: {
    path: `${id}.md`,
    status: "modified",
    binary: false,
    hunks: [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 2,
        lines: [
          { kind: "del", oldNo: 1, newNo: null, text: "古い" },
          { kind: "add", oldNo: null, newNo: 1, text: "新しい" },
        ],
      },
    ],
  },
  comments: [
    {
      id: `${id}-c`,
      author: "developer",
      body: "コメント",
      changedDiff: false,
      failed: false,
      createdAt: 100,
    },
  ],
  ...extra,
});

const improvement = (id: string, extra: Partial<Improvement> = {}): Improvement => ({
  id,
  source: "lessons",
  target: "harness",
  project: null,
  title: `改善案 ${id}`,
  body: "本文",
  justification: null,
  repository: "owner/harness",
  repositoryPath: "/repo",
  defaultBranch: "main",
  branch: "main",
  baseCommit: "b",
  headCommit: `${id}-head`,
  state: "open",
  loosensVerification: false,
  createdAt: 1000,
  appliedCommit: null,
  lessons: [],
  judgments: [],
  items: [item(`${id}-i`)],
  ...extra,
});

const round = {
  enabled: true,
  personalRepository: "",
  personalPaths: "",
  state: {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: null,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
  },
};

async function mount(
  options: {
    improvements?: Improvement[];
    lastApply?: ImprovementsResponse["lastApply"];
    api?: Partial<ImprovementsApi>;
    round?: typeof round;
  } = {},
) {
  const state: ImprovementsResponse = {
    improvements: options.improvements ?? [improvement("a"), improvement("b")],
    lastApply: options.lastApply ?? null,
  };
  const api = {
    list: vi.fn(async () => structuredClone(state)),
    detail: vi.fn(),
    adopt: vi.fn(async (_id: string, adopted: boolean) => ({
      state: adopted ? ("adopted" as const) : ("open" as const),
    })),
    reject: vi.fn(async () => ({ state: "rejected" as const })),
    comment: vi.fn(async () => ({
      comment: {
        id: "c",
        author: "developer" as const,
        body: "本文",
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    })),
    apply: vi.fn(async () => ({ runId: "r", state: "applying" as const })),
    failureMessage: vi.fn(async () => ({
      message: {
        id: "m",
        author: "developer" as const,
        body: "直して",
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    })),
    round: vi.fn(async () => ({})),
    settings: vi.fn(async () => options.round ?? round),
    ...options.api,
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({ api, subscribe: () => () => {} });
  const flash = vi.fn();
  const navigation = createMemoryNavigation("/improvements");
  const replace = vi.spyOn(navigation, "replace");
  await act(async () => {
    render(
      <ImprovementsListScreen
        navigation={navigation}
        services={{
          api,
          subscribe: () => () => {},
          count: store,
          formatTime: () => "12/19 04:00",
          flash,
        }}
      />,
    );
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  return { api, flash, navigation, replace, state, store };
}

it("一覧の改善案の行は、状態が open の改善案の件数を出し、押すと改善案の画面を開く", async () => {
  const state: ImprovementsResponse = {
    improvements: [improvement("a"), improvement("b", { state: "applying" })],
    lastApply: null,
  };
  const api = {
    list: vi.fn(async () => state),
    settings: vi.fn(async () => round),
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({ api, subscribe: () => () => {} });
  const open = vi.fn();
  await act(async () => {
    render(<ImprovementsRow store={store} navigation={{ open }} />);
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  const band = screen.getByRole("button", { name: "改善案 1 件レビューを待っています" });
  expect({
    raised: band.className.includes("bg-raised"),
    tall: band.className.includes("min-h-11"),
  }).toEqual({ raised: true, tall: true });
  fireEvent.click(band);
  expect(open).toHaveBeenCalledWith("/improvements");
});

it("（US-028）一覧の改善案の帯は、セクションの上に出る", async () => {
  const state: ImprovementsResponse = {
    improvements: [improvement("a")],
    lastApply: null,
  };
  const api = {
    list: vi.fn(async () => state),
    settings: vi.fn(async () => round),
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({ api, subscribe: () => () => {} });
  const navigation = createMemoryNavigation("/");
  const fixture = inboxFixture();
  await act(async () => {
    render(
      <InboxScreen
        inbox={fixture.store}
        navigation={navigation}
        header={<ImprovementsRow store={store} navigation={navigation} />}
        sectionStore={createSectionStore({ getItem: () => null, setItem: () => {} })}
        expandClosed={() => fixture.store.expandClosed()}
        motion={fullMotion}
        schedule={() => () => {}}
      />,
    );
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  const band = screen.getByRole("button", { name: "改善案 1 件レビューを待っています" });
  const section = screen.getByRole("region", { name: "要対応" });
  expect((band.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(
    true,
  );
});

it("（US-089）スマホで変更の単位を採用して未反映分をまとめて反映するを押すと、確認なしで反映が始まる", async () => {
  const view = await mount();
  vi.mocked(view.api.adopt).mockImplementation(async () => {
    view.state.improvements[0]!.items[0]!.state = "adopted";
    return { state: "adopted" };
  });
  await act(async () => {
    fireEvent.click(screen.getAllByRole("button", { name: "採用する" })[0]!);
  });
  expect(view.api.adopt).toHaveBeenCalledWith("a-i", true);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "未反映分をまとめて反映する" }));
  });
  expect(view.api.apply).toHaveBeenCalledWith([{ itemId: "a-i", headCommit: "a-head" }]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("変更の単位ごとに却下・採用・コメントのボタンを出し、最初の変更の単位だけ開く", async () => {
  await mount();
  expect(screen.getByText("改善案 a")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "却下する" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "採用する" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "コメントする" })).toHaveLength(2);
  expect(screen.getAllByText("-古い").length).toBeGreaterThanOrEqual(1);
  expect(screen.getByText("索引を確かめる")).toBeTruthy();
  expect(screen.queryByText(/\*\*/)).toBeNull();
  expect(screen.getByText("改善案 b").closest("button")!.getAttribute("aria-expanded")).toBe(
    "false",
  );
});

it("（US-089）スマホの却下のシートは理由を書くまで却下できず、書くと却下を送って一覧へ戻る", async () => {
  const view = await mount();
  fireEvent.click(screen.getAllByRole("button", { name: "却下する" })[0]!);
  const sheet = screen.getByRole("dialog", { name: "却下の理由" });
  expect(within(sheet).getByText("理由を書くと却下できる")).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "却下する" })).toBeDisabled();
  fireEvent.change(within(sheet).getByRole("textbox", { name: "却下の理由 (必須)" }), {
    target: { value: "要らない" },
  });
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "却下する" }));
  });
  expect(view.api.reject).toHaveBeenCalledWith("a-i", "要らない");
  expect(view.replace).toHaveBeenCalledWith("/improvements");
  expect(view.flash).toHaveBeenCalledWith("却下しました");
});

it("スマホで却下を送れなかったら、シートを開いたまま書いた理由を残し、シートの中に送れなかったことを出す", async () => {
  const view = await mount();
  vi.mocked(view.api.reject).mockRejectedValueOnce(
    new ImprovementApiError(409, "conflict", "AI が返信しています。終わるまで待ってください"),
  );
  fireEvent.click(screen.getAllByRole("button", { name: "却下する" })[0]!);
  const sheet = screen.getByRole("dialog", { name: "却下の理由" });
  const input = within(sheet).getByRole("textbox", { name: "却下の理由 (必須)" });
  fireEvent.change(input, { target: { value: "要らない" } });
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "却下する" }));
  });
  expect(
    within(sheet).getByText("送れませんでした: AI が返信しています。終わるまで待ってください"),
  ).toBeTruthy();
  expect((input as HTMLTextAreaElement).value).toBe("要らない");
});

it("スマホのコメントのシートは、空のあいだ送れず、書くとコメントを送る", async () => {
  const view = await mount();
  fireEvent.click(screen.getAllByRole("button", { name: "コメントする" })[0]!);
  const sheet = screen.getByRole("dialog", { name: "コメント" });
  expect(within(sheet).getByText("コメントを書くと送れる")).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "送る" })).toBeDisabled();
  fireEvent.change(within(sheet).getByRole("textbox", { name: "コメント" }), {
    target: { value: "質問です" },
  });
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "送る" }));
  });
  expect(view.api.comment).toHaveBeenCalledWith("a-i", "質問です");
  expect(screen.queryByRole("dialog", { name: "コメント" })).toBeNull();
});

it("前回の反映に失敗しているときは、失敗の一覧と「AI と直す」を出し、シートから会話を送れる", async () => {
  const view = await mount({
    lastApply: {
      id: "r1",
      state: "failed",
      appliedCount: 0,
      failures: [
        {
          repository: "owner/harness",
          path: "a.md",
          range: { start: 1, end: 2 },
          itemId: "a-i",
          reason: "push を拒まれました",
        },
      ],
      messages: [],
      createdAt: 1,
      replying: false,
      finishedAt: 2,
    },
  });
  expect(screen.getByText("前回の反映に失敗しました")).toBeTruthy();
  expect(screen.getByText(/push を拒まれました/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  const sheet = screen.getByRole("dialog", { name: "失敗を AI と直す" });
  fireEvent.change(within(sheet).getByRole("textbox", { name: "失敗を AI と直す" }), {
    target: { value: "直してください" },
  });
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "送る" }));
  });
  expect(view.api.failureMessage).toHaveBeenCalledWith("r1", "直してください");
});

it("スマホの改善案の画面の今すぐまとめるでも、件数が空なら上限なし、1 以上の整数なら件数を送り、それ以外は入力欄の下に理由を出して回を始めない", async () => {
  const state: ImprovementsResponse = { improvements: [improvement("a")], lastApply: null };
  const api = {
    list: vi.fn(async () => structuredClone(state)),
    settings: vi.fn(async () => round),
    adopt: vi.fn(),
    reject: vi.fn(),
    comment: vi.fn(),
    apply: vi.fn(),
    failureMessage: vi.fn(),
    detail: vi.fn(),
    round: vi.fn(async () => ({})),
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({ api, subscribe: () => () => {} });
  await act(async () => {
    render(
      <ImprovementScreen
        id="a"
        navigation={createMemoryNavigation("/improvements/a")}
        services={{
          api,
          subscribe: () => () => {},
          count: store,
          formatTime: () => "12/19 04:00",
          flash: vi.fn(),
        }}
      />,
    );
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  const input = screen.getByRole("textbox", { name: "拾う会話の件数" }) as HTMLInputElement;
  expect(input.placeholder).toBe("空なら全部");
  await act(async () => {
    fireEvent.change(input, { target: { value: " 4 " } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  });
  expect(api.round).toHaveBeenLastCalledWith(4);
  await act(async () => {
    fireEvent.change(input, { target: { value: " " } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  });
  expect(api.round).toHaveBeenLastCalledWith(undefined);
  vi.mocked(api.round).mockClear();
  await act(async () => {
    fireEvent.change(input, { target: { value: "0" } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  });
  expect(api.round).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe(
    "拾う会話の件数は 1 以上の整数で入力してください",
  );
  await act(async () => {
    fireEvent.change(input, { target: { value: "2" } });
  });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("（US-089）スマホの改善案で改善を止めているときは、件数の欄と今すぐまとめるを出し、空なら回を始めず入力欄の下に理由を出し、件数を入れるとその件数で回を始める", async () => {
  const stopped = { ...round, enabled: false };
  const view = await mount({ round: stopped });
  expect(
    screen.getByText("改善を止めています。件数を入れると、その件数だけまとめます"),
  ).toBeTruthy();
  const input = screen.getByRole("textbox", { name: "拾う会話の件数" }) as HTMLInputElement;
  expect(input.placeholder).toBe("件数 (必須)");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  });
  expect(view.api.round).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe(
    "改善を止めているときは、拾う会話の件数を入れてください",
  );
  await act(async () => {
    fireEvent.change(input, { target: { value: " 3 " } });
  });
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  });
  expect(view.api.round).toHaveBeenLastCalledWith(3);
});

it("改善案の ID を指定して開くと、その改善案の先頭の変更の単位だけを開き、その要素へスクロールする", async () => {
  const scrollIntoView = vi.fn();
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: scrollIntoView,
  });
  try {
    const store = createImprovementsStore({
      api: {
        list: vi.fn(async () => ({
          improvements: [improvement("a"), improvement("b")],
          lastApply: null,
        })),
        settings: vi.fn(async () => round),
      } as unknown as ImprovementsApi,
      subscribe: () => () => {},
    });
    const navigation = createMemoryNavigation("/improvements/b");
    await act(async () => {
      render(
        <ImprovementScreen
          id="b"
          navigation={navigation}
          services={{
            api: {
              list: vi.fn(),
              settings: vi.fn(async () => round),
            } as unknown as ImprovementsApi,
            subscribe: () => () => {},
            count: store,
            formatTime: () => "12/19 04:00",
            flash: vi.fn(),
          }}
        />,
      );
    });
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    const target = screen.getByText("改善案 b").closest("button")!;
    const other = screen.getByText("改善案 a").closest("button")!;
    expect(target.getAttribute("aria-expanded")).toBe("true");
    expect(other.getAttribute("aria-expanded")).toBe("false");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(target.closest("section"));
  } finally {
    if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  }
});

it("却下とコメントのシートは、開くと入力欄にフォーカスを置き、送信中は閉じられないことを説明する", async () => {
  await mount();
  fireEvent.click(screen.getAllByRole("button", { name: "却下する" })[0]!);
  const rejectSheet = screen.getByRole("dialog", { name: "却下の理由" });
  const input = within(rejectSheet).getByRole("textbox", { name: "却下の理由 (必須)" });
  expect(document.activeElement).toBe(input);
  expect(rejectSheet.getAttribute("aria-describedby")).toBeTruthy();
  expect(document.getElementById(rejectSheet.getAttribute("aria-describedby")!)?.textContent).toBe(
    "送信中は閉じられません",
  );
  fireEvent.click(within(rejectSheet).getByRole("button", { name: "やめる" }));
  expect(screen.queryByRole("dialog", { name: "却下の理由" })).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "コメントする" })[0]!);
  const commentSheet = screen.getByRole("dialog", { name: "コメント" });
  expect(document.activeElement).toBe(
    within(commentSheet).getByRole("textbox", { name: "コメント" }),
  );
});

it("シートを開いている間に別の端末で操作され、変更の単位が返信中になると、シートを閉じて知らせる", async () => {
  const view = await mount();
  fireEvent.click(screen.getAllByRole("button", { name: "却下する" })[0]!);
  expect(screen.getByRole("dialog", { name: "却下の理由" })).toBeTruthy();
  view.state.improvements[0]!.items[0]!.replying = true;
  await act(async () => {
    await view.store.reloadList();
  });
  expect(screen.queryByRole("dialog", { name: "却下の理由" })).toBeNull();
  expect(view.flash).toHaveBeenCalledWith("AI が返信しています");
});

it("シートを開いている間に変更の単位が画面から消えると、シートを閉じてほかの端末で操作されたと知らせる", async () => {
  const view = await mount();
  fireEvent.click(screen.getAllByRole("button", { name: "コメントする" })[0]!);
  expect(screen.getByRole("dialog", { name: "コメント" })).toBeTruthy();
  view.state.improvements[0]!.items[0]!.state = "applied";
  await act(async () => {
    await view.store.reloadList();
  });
  expect(screen.queryByRole("dialog", { name: "コメント" })).toBeNull();
  expect(view.flash).toHaveBeenCalledWith("ほかの端末で操作されました");
});

it("失敗を AI と直すシートは、送信中に閉じられず、送れなかったら閉じられるようになる", async () => {
  let rejectSend!: (error: Error) => void;
  await mount({
    lastApply: {
      id: "r1",
      state: "failed",
      appliedCount: 0,
      failures: [
        {
          repository: "owner/harness",
          path: "a.md",
          range: { start: 1, end: 2 },
          itemId: "a-i",
          reason: "push を拒まれました",
        },
      ],
      messages: [],
      createdAt: 1,
      replying: false,
      finishedAt: 2,
    },
    api: {
      failureMessage: vi.fn(
        () =>
          new Promise<{
            message: {
              id: string;
              author: "developer" | "ai";
              body: string;
              changedDiff: boolean;
              failed: boolean;
              createdAt: number;
            };
          }>((_resolve, reject) => {
            rejectSend = reject;
          }),
      ),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  const sheet = screen.getByRole("dialog", { name: "失敗を AI と直す" });
  expect(document.activeElement).toBe(
    within(sheet).getByRole("textbox", { name: "失敗を AI と直す" }),
  );
  fireEvent.change(within(sheet).getByRole("textbox", { name: "失敗を AI と直す" }), {
    target: { value: "直してください" },
  });
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "送る" }));
  });
  fireEvent.click(within(sheet).getByRole("button", { name: "やめる" }));
  expect(screen.getByRole("dialog", { name: "失敗を AI と直す" })).toBeTruthy();
  await act(async () => {
    rejectSend(new Error("送れません"));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "失敗を AI と直す" })).getByRole("button", {
      name: "やめる",
    }),
  );
  expect(screen.queryByRole("dialog", { name: "失敗を AI と直す" })).toBeNull();
});

it("失敗を AI と直すシートは、サーバーが返信中なら入力欄と送るボタンを出さず、AI が返信していることを出す", async () => {
  await mount({
    lastApply: {
      id: "r1",
      state: "failed",
      appliedCount: 0,
      failures: [
        {
          repository: "owner/harness",
          path: "a.md",
          range: { start: 1, end: 2 },
          itemId: "a-i",
          reason: "push を拒まれました",
        },
      ],
      messages: [
        {
          id: "m1",
          author: "developer",
          body: "直してください",
          changedDiff: false,
          failed: false,
          createdAt: 1,
        },
      ],
      createdAt: 1,
      replying: true,
      finishedAt: 2,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  const sheet = screen.getByRole("dialog", { name: "失敗を AI と直す" });
  expect(within(sheet).getByRole("status").textContent).toBe("◌AI が返信しています…");
  expect(within(sheet).queryByRole("textbox", { name: "失敗を AI と直す" })).toBeNull();
  expect(within(sheet).queryByRole("button", { name: "送る" })).toBeNull();
  expect(within(sheet).getByText("直してください")).toBeTruthy();
});

it("反映していない差分が 0 件なら、空の案内を出す", async () => {
  await mount({ improvements: [] });
  expect(screen.getByText("反映していない差分はありません")).toBeTruthy();
  expect(
    screen.getByText(
      "閉じた会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。",
    ),
  ).toBeTruthy();
});
