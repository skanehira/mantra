import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SWRConfig } from "swr";
import type {
  Improvement,
  ImprovementItemView,
  ImprovementsProgress,
  ImprovementsResponse,
} from "../../../shared/api/improvements";
import type { ServerMessage } from "../../../shared/ws";
import type { ImprovementView } from "../../../shared/settings/improvement";
import {
  createImprovementsStore,
  createUnconsumedConversationsStore,
  ImprovementApiError,
  type ImprovementsApi,
} from "../../lib/improvements-api";
import { inboxFixture } from "../../lib/inbox.test-support";
import { fullMotion } from "../../components/working-line";
import { createMemoryNavigation } from "../phone.test-support";
import { createSectionStore } from "../section-store";
import { conflictResolvedDescription, conflictResolvedTitle } from "../../lib/improvement-words";
import {
  ImprovementScreen,
  ImprovementsListScreen,
  ImprovementsProgressScreen,
  ImprovementsRow,
} from "./ImprovementScreens";
import { InboxScreen } from "./ListScreens";

afterEach(cleanup);

const item = (id: string, extra: Partial<ImprovementItemView> = {}): ImprovementItemView => ({
  id,
  path: `${id}.md`,
  conflictResolved: false,
  replying: false,
  error: null,
  range: { start: 1, end: 2 },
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
      quote: null,
      changedDiff: false,
      failed: false,
      createdAt: 100,
    },
  ],
  ...extra,
});

const evidence = (
  id: string,
  title: string | null,
  note: string,
): Improvement["lessons"][number]["evidence"][number] => ({
  id,
  conversationId: `conv-${id}`,
  conversationTitle: title,
  seqFrom: 1,
  seqTo: 2,
  occurredAt: 1,
  flagged: false,
  note,
  agent: null,
});

const lesson = (
  id: string,
  extra: Partial<Improvement["lessons"][number]> = {},
): Improvement["lessons"][number] => ({
  id,
  statement: `方針 ${id}`,
  appliesWhen: `場面 ${id}`,
  kind: "scope",
  ruleStatus: "absent",
  direction: "short",
  firstFailedStage: "implementation",
  target: "harness",
  project: null,
  status: "ready",
  strength: "none",
  appliedAt: null,
  dismissedAt: null,
  evidence: [],
  improvementKind: "add",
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
  diffHash: `${id}-hash`,
  state: "open",
  rejectReason: null,
  loosensVerification: false,
  why: "",
  cautions: [],
  createdAt: 1000,
  appliedCommit: null,
  lessons: [lesson(`${id}-l`, { statement: "索引を確かめる", appliesWhen: "検索を足すとき" })],
  judgments: [],
  items: [item(`${id}-i`)],
  ...extra,
});

const round: ImprovementView = {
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
    retry: null,
  },
};

async function mount(
  options: {
    improvements?: Improvement[];
    lastApply?: ImprovementsResponse["lastApply"];
    api?: Partial<ImprovementsApi>;
    round?: ImprovementView;
    unconsumed?: number;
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
        quote: null,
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
    retry: vi.fn(async () => ({})),
    closeApply: vi.fn(async () => ({ closedAt: 100 })),
    settings: vi.fn(async () => options.round ?? round),
    unconsumedConversations: vi.fn(async () => ({ count: options.unconsumed ?? 0 })),
    ...options.api,
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({ api, subscribe: () => () => {} });
  const unconsumed = createUnconsumedConversationsStore({
    api,
    subscribe: () => () => {},
  });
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
          unconsumed,
          formatTime: () => "12/19 04:00",
          flash,
        }}
      />,
    );
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  return { api, flash, navigation, replace, state, store, unconsumed };
}

it("一覧の改善案の行は、状態が open の改善案の件数を出し、押すと履歴を積まずに改善案の画面に移る", async () => {
  const state: ImprovementsResponse = {
    improvements: [improvement("a"), improvement("b", { state: "applying" })],
    lastApply: null,
  };
  const api = {
    list: vi.fn(async () => state),
    settings: vi.fn(async () => round),
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({ api, subscribe: () => () => {} });
  const replace = vi.fn();
  await act(async () => {
    render(<ImprovementsRow store={store} navigation={{ open: vi.fn(), replace }} />);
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
  expect(replace).toHaveBeenCalledWith("/improvements");
});

it("改善案の画面の上の帯の下に、レビューを待つ件数と並べて未処理の会話 c 件を出し、0 件でも出し、一度も読めていなければ出さない", async () => {
  await mount({ unconsumed: 4 });
  await waitFor(() => expect(screen.getByText("未処理の会話 4 件")).toBeTruthy());
  const review = screen.getByText("レビューを待つ 2 件");
  const row = review.parentElement!;
  expect(row.className).toContain("flex-wrap");
  expect(screen.getByText("未処理の会話 4 件").parentElement).toBe(row);
  cleanup();
  await mount({ unconsumed: 0 });
  await waitFor(() => expect(screen.getByText("未処理の会話 0 件")).toBeTruthy());
  cleanup();
  await mount({
    api: {
      unconsumedConversations: vi.fn(async () => {
        throw new Error("失敗");
      }),
    },
  });
  expect(screen.getByText("レビューを待つ 2 件")).toBeTruthy();
  expect(screen.queryByText(/未処理の会話/)).toBeNull();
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

it("（US-089）スマホの改善案の画面は、コンフリクトを自動で直したブロックを反映のボタンの下に出し、conflictResolved が偽になると消す", async () => {
  const view = await mount({
    improvements: [
      improvement("a", {
        items: [item("a-i", { conflictResolved: true, range: { start: 2, end: 3 } })],
      }),
    ],
  });
  const apply = screen.getByRole("button", { name: "未反映分をまとめて反映する" });
  const title = screen.getByText(conflictResolvedTitle);
  expect(screen.getByText("改善案「改善案 a」 · a-i.md 行 2〜3")).toBeTruthy();
  expect(screen.getByText(conflictResolvedDescription)).toBeTruthy();
  expect((apply.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(
    true,
  );
  view.state.improvements[0]!.items[0]!.conflictResolved = false;
  await act(async () => {
    await view.store.reloadList();
  });
  await waitFor(() => expect(screen.queryByText(conflictResolvedTitle)).toBeNull());
});

it("（US-089）スマホで改善案を採用して未反映分をまとめて反映するを押すと、確認なしで反映が始まる", async () => {
  const view = await mount();
  vi.mocked(view.api.adopt).mockImplementation(async () => {
    view.state.improvements[0]!.state = "adopted";
    return { state: "adopted" };
  });
  await act(async () => {
    fireEvent.click(screen.getAllByRole("button", { name: "採用する" })[0]!);
  });
  expect(view.api.adopt).toHaveBeenCalledWith("a", true);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "未反映分をまとめて反映する" }));
  });
  expect(view.api.apply).toHaveBeenCalledWith([{ improvementId: "a", diffHash: "a-hash" }]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("（US-089）スマホで反映が終わると反映した件数の完了の欄を出し、閉じるを押すと送信が成功した後に消える", async () => {
  const view = await mount({
    lastApply: {
      id: "run-1",
      state: "done",
      appliedCount: 1,
      failures: [],
      messages: [],
      replying: false,
      createdAt: 1,
      finishedAt: 2,
      closedAt: null,
    },
  });
  expect(screen.getByText("1 件の改善案を反映しました")).toBeTruthy();
  expect(
    screen.getByText("1 件の改善案を反映しました").closest("[data-apply-done]"),
  ).not.toBeNull();
  const pending = deferred<{ closedAt: number }>();
  vi.mocked(view.api.closeApply).mockImplementation(async () => {
    const result = await pending.promise;
    view.state.lastApply = { ...view.state.lastApply!, closedAt: result.closedAt };
    return result;
  });
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.getByRole("button", { name: "閉じる" }).hasAttribute("disabled")).toBe(true);
  await act(async () => {
    pending.resolve({ closedAt: 9 });
  });
  await waitFor(() => expect(screen.queryByText("1 件の改善案を反映しました")).toBeNull());
  expect(view.api.closeApply).toHaveBeenCalledWith("run-1");
});

it.each([409, 404])(
  "（US-089）スマホの前回の反映の「閉じる」が %i で失敗したらブロックを残してメッセージを出し、一覧を読み直す",
  async (status) => {
    const view = await mount({
      lastApply: {
        id: "r1",
        state: "failed",
        appliedCount: 0,
        failures: [],
        messages: [],
        replying: false,
        createdAt: 1,
        finishedAt: 2,
        closedAt: null,
      },
    });
    vi.mocked(view.api.closeApply).mockRejectedValueOnce(
      new ImprovementApiError(status, "conflict", "反映しています。終わるまで待ってください"),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    });
    expect(view.flash).toHaveBeenCalledWith("反映しています。終わるまで待ってください");
    expect(screen.getByText("前回の反映に失敗しました")).toBeTruthy();
    expect(screen.getByRole("button", { name: "閉じる" }).hasAttribute("disabled")).toBe(false);
    expect(view.api.list).toHaveBeenCalledTimes(2);
  },
);

it("（US-089）スマホの前回の反映の「閉じる」が 409 と 404 以外で失敗したら、ブロックを残してメッセージを出し、一覧は読み直さない", async () => {
  const view = await mount({
    lastApply: {
      id: "r1",
      state: "done",
      appliedCount: 1,
      failures: [],
      messages: [],
      replying: false,
      createdAt: 1,
      finishedAt: 2,
      closedAt: null,
    },
  });
  vi.mocked(view.api.closeApply).mockRejectedValueOnce(
    new ImprovementApiError(500, "internal", "操作に失敗しました。"),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  });
  expect(view.flash).toHaveBeenCalledWith("操作に失敗しました。");
  expect(screen.getByText("1 件の改善案を反映しました")).toBeTruthy();
  expect(view.api.list).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "閉じる" }).hasAttribute("disabled")).toBe(false);
});

it("（US-089）スマホの前回の反映の失敗のブロックは AI が返信中でも「閉じる」を押せ、送信中もほかのボタンは押せる", async () => {
  const pending = deferred<{ closedAt: number }>();
  const view = await mount({
    improvements: [improvement("a", { state: "adopted" })],
    lastApply: {
      id: "r1",
      state: "failed",
      appliedCount: 0,
      failures: [],
      messages: [],
      replying: true,
      createdAt: 1,
      finishedAt: 2,
      closedAt: null,
    },
  });
  vi.mocked(view.api.closeApply).mockImplementation(async () => {
    const result = await pending.promise;
    view.state.lastApply = { ...view.state.lastApply!, closedAt: result.closedAt };
    return result;
  });
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.getByRole("button", { name: "閉じる" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "もう一度反映する" }).hasAttribute("disabled")).toBe(
    false,
  );
  expect(screen.getByRole("button", { name: "AI と直す" }).hasAttribute("disabled")).toBe(false);
  await act(async () => {
    pending.resolve({ closedAt: 20 });
  });
  await waitFor(() => expect(screen.queryByText("前回の反映に失敗しました")).toBeNull());
});

it("（US-089）スマホの前回の反映は閉じた回のブロックを出さず、開いている失敗の会話のシートも閉じる", async () => {
  const closed = await mount({
    lastApply: {
      id: "r1",
      state: "failed",
      appliedCount: 0,
      failures: [],
      messages: [],
      replying: false,
      createdAt: 1,
      finishedAt: 2,
      closedAt: 10,
    },
  });
  expect(closed.api.list).toHaveBeenCalledTimes(1);
  expect(screen.getByText("改善案 a")).toBeTruthy();
  expect(screen.queryByText("前回の反映に失敗しました")).toBeNull();
  expect(screen.queryByRole("button", { name: "閉じる" })).toBeNull();
  cleanup();
  const open = await mount({
    lastApply: {
      id: "r1",
      state: "failed",
      appliedCount: 0,
      failures: [],
      messages: [],
      replying: false,
      createdAt: 1,
      finishedAt: 2,
      closedAt: null,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  expect(screen.getByRole("dialog", { name: "失敗を AI と直す" })).toBeTruthy();
  open.state.lastApply = { ...open.state.lastApply!, closedAt: 10 };
  await act(async () => {
    await open.store.reloadList();
  });
  expect(screen.queryByRole("dialog", { name: "失敗を AI と直す" })).toBeNull();
  expect(screen.queryByText("前回の反映に失敗しました")).toBeNull();
});

it("（US-089）スマホで前回の反映の失敗の会話のシートを開いて閉じた後は、次の反映の回が始まってもシートを開かない", async () => {
  const view = await mount({
    lastApply: {
      id: "r1",
      state: "failed",
      appliedCount: 0,
      failures: [],
      messages: [],
      replying: false,
      createdAt: 1,
      finishedAt: 2,
      closedAt: null,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  expect(screen.getByRole("dialog", { name: "失敗を AI と直す" })).toBeTruthy();
  view.state.lastApply = { ...view.state.lastApply!, closedAt: 10 };
  await act(async () => {
    await view.store.reloadList();
  });
  expect(screen.queryByRole("dialog", { name: "失敗を AI と直す" })).toBeNull();
  view.state.lastApply = {
    id: "r2",
    state: "failed",
    appliedCount: 0,
    failures: [],
    messages: [],
    replying: false,
    createdAt: 3,
    finishedAt: 4,
    closedAt: null,
  };
  await act(async () => {
    await view.store.reloadList();
  });
  expect(screen.getByText("前回の反映に失敗しました")).toBeTruthy();
  expect(screen.getByRole("button", { name: "AI と直す" })).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "失敗を AI と直す" })).toBeNull();
});

it("改善案ごとに却下・採用のボタンを出し、変更の単位ごとにコメントのボタンを出し、最初の変更の単位だけ開く", async () => {
  await mount();
  expect(screen.getByText("改善案 a")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "却下する" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "採用する" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "コメントする" })).toHaveLength(1);
  const delLine = screen.getByText("古い");
  expect(delLine.parentElement?.textContent).toBe("-古い");
  expect(delLine.className).toContain("bg-del-strong");
  expect(screen.getAllByText("索引を確かめる").length).toBeGreaterThan(0);
  expect(screen.queryByText(/\*\*/)).toBeNull();
  expect(screen.getByRole("button", { name: /a-i\.md/ }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(screen.getByRole("button", { name: /b-i\.md/ }).getAttribute("aria-expanded")).toBe(
    "false",
  );
});

it("（US-089）スマホの変更の背景は根拠を開かずにすべての方針と場面を出し、教訓ごとに根拠を開閉でき、読み直しても同じ教訓の開閉を保つ", async () => {
  const withLessons = (id: string, createdAt: number) =>
    improvement(id, {
      title: "同じ題",
      createdAt,
      lessons: [
        lesson(`${id}-l1`, {
          statement: "方針 1",
          appliesWhen: "場面 1",
          evidence: Array.from({ length: 5 }, (_, index) =>
            evidence(`${id}-e1-${index}`, `会話 A${index}`, `要点 1-${index}`),
          ),
        }),
        lesson(`${id}-l2`, {
          statement: "方針 2",
          appliesWhen: "場面 2",
          evidence: Array.from({ length: 2 }, (_, index) =>
            evidence(`${id}-e2-${index}`, `会話 B${index}`, `要点 2-${index}`),
          ),
        }),
        lesson(`${id}-l3`, { statement: "根拠なし", appliesWhen: "根拠なしのとき" }),
      ],
    });
  const view = await mount({
    improvements: [withLessons("a", 2000), withLessons("b", 1000)],
  });
  expect(screen.getAllByText("方針 1")).toHaveLength(2);
  expect(screen.getAllByText("場面 1")).toHaveLength(2);
  expect(screen.getAllByText("方針 2")).toHaveLength(2);
  expect(screen.getAllByText("場面 2")).toHaveLength(2);
  expect(screen.queryAllByRole("button", { name: /教訓 3 件目/ })).toHaveLength(0);
  expect(screen.queryAllByText(/^要点 /)).toHaveLength(0);
  const names = [
    "根拠 5 件を見る、改善案 1 件目、同じ題、教訓 1 件目",
    "根拠 2 件を見る、改善案 1 件目、同じ題、教訓 2 件目",
    "根拠 5 件を見る、改善案 2 件目、同じ題、教訓 1 件目",
    "根拠 2 件を見る、改善案 2 件目、同じ題、教訓 2 件目",
  ];
  for (const name of names) expect(screen.getByRole("button", { name })).toBeTruthy();
  const first = screen.getByRole("button", { name: names[0]! });
  fireEvent.click(first);
  expect(first.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getAllByText(/^要点 /)).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: names[1]! }));
  expect(screen.getAllByText(/^要点 /)).toHaveLength(7);
  fireEvent.click(first);
  expect(screen.getAllByText(/^要点 /)).toHaveLength(2);
  expect(
    screen
      .getByRole("button", {
        name: "根拠 2 件を閉じる、改善案 1 件目、同じ題、教訓 2 件目",
      })
      .getAttribute("aria-expanded"),
  ).toBe("true");

  await act(async () => {
    await view.store.reloadList();
  });
  expect(
    screen
      .getByRole("button", {
        name: "根拠 5 件を見る、改善案 1 件目、同じ題、教訓 1 件目",
      })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(
    screen
      .getByRole("button", {
        name: "根拠 2 件を閉じる、改善案 1 件目、同じ題、教訓 2 件目",
      })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.getAllByText(/^要点 /)).toHaveLength(2);
  fireEvent.click(
    screen.getByRole("button", {
      name: "根拠 2 件を閉じる、改善案 1 件目、同じ題、教訓 2 件目",
    }),
  );
  expect(screen.queryAllByText(/^要点 /)).toHaveLength(0);
});

it("（US-089）スマホの改善案の画面の差分で、行の中で変わった語や記号だけが濃い地の色になる", async () => {
  await mount({
    improvements: [
      improvement("a", {
        items: [
          item("a-i", {
            diff: {
              path: "a-i.md",
              status: "modified",
              binary: false,
              hunks: [
                {
                  oldStart: 1,
                  oldLines: 1,
                  newStart: 1,
                  newLines: 1,
                  lines: [
                    { kind: "del", oldNo: 1, newNo: null, text: "在庫は出荷時に減らす。" },
                    {
                      kind: "add",
                      oldNo: null,
                      newNo: 1,
                      text: "在庫は予約の作成時に引き当て、出荷時に減らす。",
                    },
                  ],
                },
              ],
            },
          }),
        ],
      }),
    ],
  });

  expect({
    del: [...document.querySelectorAll(".bg-del-strong")].map((span) => span.textContent),
    add: [...document.querySelectorAll(".bg-add-strong")].map((span) => span.textContent),
    delLine: screen.getByText("-在庫は出荷時に減らす。").textContent,
    addLine: screen.getByText("+在庫は出荷時に減らす。").textContent,
  }).toEqual({
    del: [],
    add: ["予約の作成時に引き当て、"],
    delLine: "-在庫は出荷時に減らす。",
    addLine: "+在庫は予約の作成時に引き当て、出荷時に減らす。",
  });
});

it("（US-089）スマホの却下のシートは理由を書くまで却下できず、書くと却下を送って改善案を画面から消す", async () => {
  const view = await mount();
  vi.mocked(view.api.reject).mockImplementation(async () => {
    view.state.improvements = view.state.improvements.filter((entry) => entry.id !== "a");
    return { state: "rejected" };
  });
  fireEvent.click(screen.getAllByRole("button", { name: "却下する" })[0]!);
  const sheet = screen.getByRole("dialog", { name: "却下の理由" });
  expect(within(sheet).getByText("改善案 a")).toBeTruthy();
  expect(within(sheet).getByText("理由を書くと却下できる")).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "却下する" })).toBeDisabled();
  fireEvent.change(within(sheet).getByRole("textbox", { name: "却下の理由 (必須)" }), {
    target: { value: "要らない" },
  });
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "却下する" }));
  });
  expect(view.api.reject).toHaveBeenCalledWith("a", "要らない");
  expect(view.flash).toHaveBeenCalledWith("却下しました");
  expect(screen.queryByRole("dialog", { name: "却下の理由" })).toBeNull();
  expect(screen.queryByText("改善案 a")).toBeNull();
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

it("スマホの却下とコメントのシートは、送信に成功したあと開き直すと前の文が残っていない", async () => {
  const view = await mount();
  vi.mocked(view.api.reject).mockImplementation(async () => {
    view.state.improvements = view.state.improvements.filter((entry) => entry.id !== "a");
    return { state: "rejected" };
  });
  fireEvent.click(screen.getAllByRole("button", { name: "却下する" })[0]!);
  const rejectSheet = screen.getByRole("dialog", { name: "却下の理由" });
  fireEvent.change(within(rejectSheet).getByRole("textbox", { name: "却下の理由 (必須)" }), {
    target: { value: "要らない" },
  });
  await act(async () => {
    fireEvent.click(within(rejectSheet).getByRole("button", { name: "却下する" }));
  });
  expect(screen.queryByRole("dialog", { name: "却下の理由" })).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "却下する" })[0]!);
  const nextReject = screen.getByRole("dialog", { name: "却下の理由" });
  expect(
    (within(nextReject).getByRole("textbox", { name: "却下の理由 (必須)" }) as HTMLTextAreaElement)
      .value,
  ).toBe("");
  fireEvent.click(within(nextReject).getByRole("button", { name: "やめる" }));
  expect(screen.queryByRole("dialog", { name: "却下の理由" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /b-i\.md/ }));
  fireEvent.click(screen.getByRole("button", { name: "コメントする" }));
  const commentSheet = screen.getByRole("dialog", { name: "コメント" });
  fireEvent.change(within(commentSheet).getByRole("textbox", { name: "コメント" }), {
    target: { value: "質問です" },
  });
  await act(async () => {
    fireEvent.click(within(commentSheet).getByRole("button", { name: "送る" }));
  });
  expect(screen.queryByRole("dialog", { name: "コメント" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "コメントする" }));
  const nextComment = screen.getByRole("dialog", { name: "コメント" });
  expect(
    (within(nextComment).getByRole("textbox", { name: "コメント" }) as HTMLTextAreaElement).value,
  ).toBe("");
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
      closedAt: null,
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
          unconsumed: createUnconsumedConversationsStore({
            api: { unconsumedConversations: async () => ({ count: 0 }) },
            subscribe: () => () => {},
          }),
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

const roundRetry: ImprovementView = {
  ...round,
  state: { ...round.state, retry: { candidates: 1, lessons: 1 } },
};

it("スマホの改善案の画面の回の行にも「作れなかった改善案をやり直す」が出て、押すとやり直しの回を始める要求を送る", async () => {
  const view = await mount({ round: roundRetry });
  expect(screen.getByText("作れなかった改善案があります")).toBeTruthy();
  const button = screen.getByRole("button", { name: "作れなかった改善案をやり直す" });
  expect(button.textContent).toBe("やり直す");
  await act(async () => button.click());
  expect(view.api.retry).toHaveBeenCalledTimes(1);
  cleanup();
  await mount({ round: roundFailed });
  expect(screen.queryByRole("button", { name: "作れなかった改善案をやり直す" })).toBeNull();
  cleanup();
  await mount({ round: { ...roundRetry, state: { ...roundRetry.state, running: true } } });
  expect(screen.queryByRole("button", { name: "作れなかった改善案をやり直す" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "拾う会話の件数" })).toBeNull();
  expect(screen.queryByRole("button", { name: "今すぐまとめる" })).toBeNull();
});

it("スマホの改善案の画面でやり直すの要求が 409 なら、メッセージを出して設定を読み直す", async () => {
  const view = await mount({
    round: roundRetry,
    api: {
      retry: vi.fn(async () => {
        throw new ImprovementApiError(409, "conflict", "作れなかった改善案はありません");
      }),
    },
  });
  await act(async () => {
    screen.getByRole("button", { name: "作れなかった改善案をやり直す" }).click();
  });
  expect(view.flash).toHaveBeenCalledWith("作れなかった改善案はありません");
  expect(view.api.settings).toHaveBeenCalledTimes(2);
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
            unconsumed: createUnconsumedConversationsStore({
              api: { unconsumedConversations: async () => ({ count: 0 }) },
              subscribe: () => () => {},
            }),
            formatTime: () => "12/19 04:00",
            flash: vi.fn(),
          }}
        />,
      );
    });
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    const target = screen.getByRole("button", { name: /b-i\.md/ });
    const other = screen.getByRole("button", { name: /a-i\.md/ });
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
  view.state.improvements = view.state.improvements.filter((entry) => entry.id !== "a");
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
      closedAt: null,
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
      closedAt: null,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  const sheet = screen.getByRole("dialog", { name: "失敗を AI と直す" });
  expect(within(sheet).getByRole("status").textContent).toBe("◌AI が返信しています…");
  expect(within(sheet).queryByRole("textbox", { name: "失敗を AI と直す" })).toBeNull();
  expect(within(sheet).queryByRole("button", { name: "送る" })).toBeNull();
  expect(within(sheet).getByText("直してください")).toBeTruthy();
});

it("反映していない改善案が 0 件なら、空の案内を出す", async () => {
  await mount({ improvements: [] });
  expect(screen.getByText("反映していない改善案はありません")).toBeTruthy();
  expect(
    screen.getByText(
      "完了した会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。",
    ),
  ).toBeTruthy();
});

it("スマホの改善案の画面は、改善案ごとに PC と同じ角の丸いカードにまとめ、題を h2 の見出しにする", async () => {
  await mount({ improvements: [improvement("a"), improvement("b")] });
  const headingA = screen.getByRole("heading", { level: 2, name: "改善案 a" });
  const headingB = screen.getByRole("heading", { level: 2, name: "改善案 b" });
  const cardA = headingA.closest("section")!;
  const cardB = headingB.closest("section")!;
  expect([cardA.className, cardB.className]).toEqual([
    "overflow-hidden rounded-lg border border-line bg-surface",
    "overflow-hidden rounded-lg border border-line bg-surface",
  ]);
  const container = cardA.parentElement!;
  expect(cardB.parentElement).toBe(container);
  expect(container.className).toBe("flex flex-col gap-3 bg-ground px-3 py-3");
  expect(container.querySelectorAll("section")).toHaveLength(2);
});

it("スマホの改善案の画面は、改善案が 0 件のときはカードの入れ物を出さない", async () => {
  await mount({ improvements: [improvement("a")] });
  expect(document.querySelector("[data-improvement-cards]")).not.toBeNull();
  cleanup();
  await mount({ improvements: [] });
  expect(screen.getByText("反映していない改善案はありません")).toBeTruthy();
  expect(document.querySelector("[data-improvement-cards]")).toBeNull();
});

const roundFailed: ImprovementView = {
  ...round,
  state: {
    ...round.state,
    running: false,
    lastError: "改善案を作る基準のファイルを読めませんでした。",
  },
};

async function mountProgressRow(options: {
  improvements?: Improvement[];
  settings?: ImprovementView;
}) {
  const state: ImprovementsResponse = {
    improvements: options.improvements ?? [],
    lastApply: null,
  };
  const api = {
    list: vi.fn(async () => structuredClone(state)),
    settings: vi.fn(async () => options.settings ?? round),
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({ api, subscribe: () => () => {} });
  const open = vi.fn();
  const replace = vi.fn();
  await act(async () => {
    render(<ImprovementsRow store={store} navigation={{ open, replace }} />);
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  return { open, replace };
}

it("（US-089）スマホの一覧で、改善案が 0 件でもやり直しの対象があるあいだは「改善案」の帯が出て、押すと改善案の画面が開く", async () => {
  const { replace } = await mountProgressRow({ improvements: [], settings: roundRetry });
  const band = screen.getByRole("button", {
    name: "改善案作れなかった改善案をやり直せます",
  });
  expect(band.textContent).toBe("改善案作れなかった改善案をやり直せます›");
  fireEvent.click(band);
  expect(replace).toHaveBeenCalledWith("/improvements");
  cleanup();
  await mountProgressRow({ improvements: [], settings: round });
  expect(
    screen.queryByRole("button", { name: "改善案作れなかった改善案をやり直せます" }),
  ).toBeNull();
});

it("（US-089）スマホの一覧で、最後の回に失敗しているあいだ改善案の回に失敗しましたの帯が出て、押すと失敗した回の進捗の画面が開く", async () => {
  const { open } = await mountProgressRow({ settings: roundFailed });
  const band = screen.getByRole("button", {
    name: "改善案の回に失敗しました 改善案を作る基準のファイルを読めませんでした。",
  });
  expect({
    raised: band.className.includes("bg-raised"),
    tall: band.className.includes("min-h-11"),
  }).toEqual({ raised: true, tall: true });
  expect(band.textContent).toContain("改善案の回に失敗しました");
  expect(band.textContent).toContain("改善案を作る基準のファイルを読めませんでした。");
  fireEvent.click(band);
  expect(open).toHaveBeenCalledWith("/improvements/progress");
});

it("（US-028）一覧の失敗の帯は改善案の帯の上に出て、回が動いているあいだや失敗が無いときは出ない", async () => {
  const fixture = inboxFixture();
  const state: ImprovementsResponse = { improvements: [improvement("a")], lastApply: null };
  const api = {
    list: vi.fn(async () => state),
    settings: vi.fn(async () => roundFailed),
  } as unknown as ImprovementsApi;
  const store = createImprovementsStore({ api, subscribe: () => () => {} });
  const navigation = createMemoryNavigation("/");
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
  const failed = screen.getByRole("button", {
    name: "改善案の回に失敗しました 改善案を作る基準のファイルを読めませんでした。",
  });
  const count = screen.getByRole("button", { name: "改善案 1 件レビューを待っています" });
  expect((failed.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(
    true,
  );
  cleanup();
  const running = await mountProgressRow({
    improvements: [improvement("a")],
    settings: { ...roundFailed, state: { ...roundFailed.state, running: true } },
  });
  expect(running.open).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "改善案 1 件レビューを待っています" })).toBeTruthy();
  expect(
    screen.queryByRole("button", {
      name: "改善案の回に失敗しました 改善案を作る基準のファイルを読めませんでした。",
    }),
  ).toBeNull();
  cleanup();
  await mountProgressRow({ improvements: [improvement("a")], settings: round });
  expect(screen.getByRole("button", { name: "改善案 1 件レビューを待っています" })).toBeTruthy();
  expect(
    screen.queryByRole("button", {
      name: "改善案の回に失敗しました 改善案を作る基準のファイルを読めませんでした。",
    }),
  ).toBeNull();
});

it("（US-089）スマホの改善案の画面の最後の回の失敗を押すと、失敗した回の進捗の画面が開く", async () => {
  const view = await mount({ round: roundFailed });
  const row = screen.getByRole("button", {
    name: "最後の回の失敗: 改善案を作る基準のファイルを読めませんでした。",
  });
  expect(row.className.includes("min-h-11")).toBe(true);
  fireEvent.click(row);
  expect(view.navigation.current()).toBe("/improvements/progress");
  cleanup();
  const running = await mount({
    round: { ...roundFailed, state: { ...roundFailed.state, running: true } },
  });
  expect(running.navigation.current()).toBe("/improvements");
  expect(screen.getByRole("status").textContent).toBe("◌まとめています");
  expect(
    screen.queryByRole("button", {
      name: "最後の回の失敗: 改善案を作る基準のファイルを読めませんでした。",
    }),
  ).toBeNull();
});

function progressFixture(over: Partial<ImprovementsProgress> = {}): ImprovementsProgress {
  return {
    round: {
      kind: "daily",
      startedAt: 100,
      finishedAt: null,
      running: true,
      error: null,
      steps: [
        { step: "pick", state: "done", done: 12, total: 12 },
        { step: "summarize", state: "done", done: 2, total: 2 },
        { step: "propose", state: "doing", done: 3, total: 8 },
      ],
      events: [
        {
          id: "r1",
          at: 200,
          kind: "proposal_created",
          improvementId: "i1",
          title: "案 A",
          lessons: 2,
        },
        {
          id: "r2",
          at: 199,
          kind: "pick_failed",
          conversationId: "c1",
          title: "注文",
          reason: "エージェントに接続できませんでした。",
        },
      ],
    },
    proposalEvents: [
      {
        id: "p1",
        at: 204,
        improvement: {
          id: "imp1",
          title: "案 A",
          source: "lessons",
          target: "harness",
          project: null,
          repository: "owner/harness",
          state: "open",
        },
        event: { kind: "created", lessons: 2 },
      },
      {
        id: "p2",
        at: 203,
        improvement: {
          id: "imp2",
          title: "案 B",
          source: "lessons",
          target: "harness",
          project: null,
          repository: "owner/harness",
          state: "applied",
        },
        event: { kind: "apply_succeeded", count: 2 },
      },
    ],
    proposalEventsMore: true,
    ...over,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function mountProgressScreen(
  progress: () => Promise<ImprovementsProgress>,
  options: {
    subscribe?: (topic: string, receive: (message?: ServerMessage) => void) => () => void;
    initial?: string;
  } = {},
) {
  const progressMock = vi.fn(progress);
  const api = { progress: progressMock } as unknown as ImprovementsApi;
  const count = createImprovementsStore({
    api: {
      list: vi.fn(async () => ({ improvements: [], lastApply: null })),
      settings: vi.fn(async () => round),
    } as unknown as ImprovementsApi,
    subscribe: () => () => {},
  });
  const navigation = createMemoryNavigation(options.initial ?? "/improvements/progress");
  if (options.initial) navigation.open("/improvements/progress");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ImprovementsProgressScreen
          navigation={navigation}
          services={{
            api,
            subscribe: options.subscribe ?? (() => () => {}),
            count,
            unconsumed: createUnconsumedConversationsStore({
              api: { unconsumedConversations: async () => ({ count: 0 }) },
              subscribe: () => () => {},
            }),
            formatTime: (at) => `T${at}`,
            flash: vi.fn(),
          }}
        />
      </SWRConfig>,
    );
  });
  return { progress: progressMock, navigation };
}

it("スマホの改善案の進捗の画面の「改善案の画面へ」を押すと、積んだ画面を戻って改善案の画面に着き、ブラウザの戻るで進捗の画面に戻らない", async () => {
  const { navigation } = await mountProgressScreen(async () => progressFixture(), {
    initial: "/improvements",
  });
  await screen.findByText("毎日の回 · T100 に開始");
  fireEvent.click(screen.getByRole("button", { name: "改善案の画面へ" }));
  const arrived = navigation.current();
  navigation.browserBack();
  expect({ arrived, afterBack: navigation.current() }).toEqual({
    arrived: "/improvements",
    afterBack: "/improvements",
  });
});

it("スマホの改善案の進捗の画面は、回の進捗と改善案の動きを PC と同じ文と色で並べ、配信の更新を受けて読み直す", async () => {
  const receivers = new Map<string, (message?: ServerMessage) => void>();
  let current = progressFixture();
  const { progress } = await mountProgressScreen(async () => structuredClone(current), {
    subscribe: (topic, receive) => {
      receivers.set(topic, receive);
      return () => receivers.delete(topic);
    },
  });
  await screen.findByText("毎日の回 · T100 に開始");
  expect(screen.getByRole("heading", { name: "改善案の進捗" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "戻る" })).toBeTruthy();
  expect(screen.getByText("毎日の回 · T100 に開始")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("◌改善案を作っています 3 / 8 件 · 37.50%");
  const stepRow = (name: string) => screen.getByText(name).parentElement?.textContent;
  expect(stepRow("会話から教訓を拾う")).toBe("会話から教訓を拾う完了12 / 12 件");
  expect(stepRow("教訓をまとめる")).toBe("教訓をまとめる完了2 / 2 件");
  expect(stepRow("改善案を作る")).toBe("改善案を作る進行中3 / 8 件");
  expect(screen.getByText("教訓 2 件から改善案「案 A」を作りました")).toBeTruthy();
  const failed = screen.getByText(
    "会話「注文」の教訓を拾えませんでした: エージェントに接続できませんでした。",
  );
  expect(failed.className.includes("text-wait")).toBe(true);
  expect(
    screen.getByText(
      "改善案ができたとき、採用・却下を選んだとき、反映したときの記録です。新しいものが上です",
    ),
  ).toBeTruthy();
  expect(screen.getByText("改善案「案 A」ができました").closest("div")?.textContent).toBe(
    "T204改善案「案 A」ができましたAI の開発手順",
  );
  expect(
    screen.getByText("改善案「案 B」の変更 2 件を反映しました").className.includes("text-done"),
  ).toBe(true);
  expect(screen.getByText("古い動きは省いています")).toBeTruthy();
  current = progressFixture({
    round: {
      ...progressFixture().round!,
      steps: [
        { step: "pick", state: "done", done: 12, total: 12 },
        { step: "summarize", state: "done", done: 2, total: 2 },
        { step: "propose", state: "doing", done: 5, total: 8 },
      ],
      events: [
        {
          id: "r3",
          at: 210,
          kind: "picked",
          conversationId: "c2",
          title: "在庫",
          candidates: 2,
        },
        ...progressFixture().round!.events,
      ],
    },
  });
  await act(async () => {
    receivers.get("improvements")!({
      topic: "improvements",
      seq: 1,
      type: "changed",
      payload: {},
    });
  });
  await screen.findByText("会話「在庫」から教訓を 2 件拾いました");
  expect(screen.getByRole("status").textContent).toBe("◌改善案を作っています 5 / 8 件 · 62.50%");
  const callsBeforeRunner = progress.mock.calls.length;
  await act(async () => {
    receivers.get("app")!({
      topic: "app",
      seq: 2,
      type: "runner",
      payload: { connected: true },
    });
  });
  expect(progress.mock.calls.length).toBe(callsBeforeRunner);
  current = progressFixture({
    round: {
      ...progressFixture().round!,
      steps: [
        { step: "pick", state: "done", done: 12, total: 12 },
        { step: "summarize", state: "done", done: 2, total: 2 },
        { step: "propose", state: "doing", done: 8, total: 8 },
      ],
    },
  });
  await act(async () => {
    receivers.get("app")!({
      topic: "app",
      seq: 3,
      type: "settings_changed",
      payload: {},
    });
  });
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("◌改善案を作っています 8 / 8 件 · 100.00%"),
  );
  expect(progress.mock.calls.length).toBeGreaterThanOrEqual(3);
});

it("スマホの改善案の進捗の画面は、失敗して終わった回の失敗の理由と手順の中断を出し、動いているときの状態は出さない", async () => {
  await mountProgressScreen(async () =>
    progressFixture({
      round: {
        ...progressFixture().round!,
        running: false,
        finishedAt: 150,
        error: "改善案を作る基準のファイルを読めませんでした。",
        steps: [
          { step: "pick", state: "done", done: 12, total: 12 },
          { step: "summarize", state: "interrupted", done: 1, total: 2 },
          { step: "propose", state: "pending", done: 0, total: 0 },
        ],
        events: [],
      },
    }),
  );
  await screen.findByText("毎日の回 · T100 に開始");
  expect(screen.getByText("失敗しました")).toBeTruthy();
  expect(
    screen.getByText("最後の回の失敗: 改善案を作る基準のファイルを読めませんでした。"),
  ).toBeTruthy();
  expect(screen.getByText("次の回が始まると消えます")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
  const stepRow = (name: string) => screen.getByText(name).parentElement?.textContent;
  expect(stepRow("会話から教訓を拾う")).toBe("会話から教訓を拾う完了12 / 12 件");
  expect(stepRow("教訓をまとめる")).toBe("教訓をまとめる中断1 / 2 件");
  expect(stepRow("改善案を作る")).toBe("改善案を作る未着手");
  expect(screen.getByText("まだできごとはありません")).toBeTruthy();
});

it("スマホの改善案の進捗の画面は、読み込めなかったら文と再読み込みのボタンを出し、押すと読み直す", async () => {
  const first = deferred<ImprovementsProgress>();
  const second = deferred<ImprovementsProgress>();
  const serve = vi
    .fn<() => Promise<ImprovementsProgress>>()
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  const { progress } = await mountProgressScreen(serve);
  expect(screen.getByText("読み込んでいます…")).toBeTruthy();
  await act(async () => {
    first.reject(new Error("つながりません"));
  });
  const retry = await screen.findByRole("button", { name: "再読み込み" });
  expect(retry.className.includes("h-11")).toBe(true);
  expect(screen.getByText("進捗を読み込めませんでした")).toBeTruthy();
  await act(async () => {
    fireEvent.click(retry);
  });
  expect(progress).toHaveBeenCalledTimes(2);
  expect(screen.getByText("読み込んでいます…")).toBeTruthy();
  await act(async () => {
    second.resolve(progressFixture());
  });
  await screen.findByText("毎日の回 · T100 に開始");
  expect(screen.queryByText("進捗を読み込めませんでした")).toBeNull();
});

it("コメントに引用があれば引用カードを出し、元の箇所へは出さない", async () => {
  const quote = {
    source: "file" as const,
    path: "a.md",
    start: 5,
    end: 6,
    lines: ["引用の一行", "引用の二行"],
  };
  await mount({
    improvements: [
      improvement("a", {
        items: [
          item("a-i", {
            comments: [
              {
                id: "a-c",
                author: "developer",
                body: "引用の質問",
                quote,
                changedDiff: false,
                failed: false,
                createdAt: 100,
              },
            ],
          }),
        ],
      }),
    ],
  });
  expect(screen.getByText("行 5〜6 を引用")).toBeTruthy();
  expect(screen.getByText("引用の一行")).toBeTruthy();
  expect(screen.getByText("引用の二行")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "元の箇所へ" })).toBeNull();
});

it("コメントが 0 件の変更の単位では、コメントを書くと AI が返信することを案内する", async () => {
  await mount({
    improvements: [improvement("a", { items: [item("a-i", { comments: [] })] })],
  });
  expect(
    screen.getByText("まだコメントはありません。コメントを書くと、AI が返信します"),
  ).toBeTruthy();
});
