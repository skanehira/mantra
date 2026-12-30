import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { press } from "../../items/item-window.test-support";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type {
  Improvement,
  ImprovementComment,
  ImprovementFile,
  ImprovementItemView,
  ImprovementsResponse,
  LastApply,
} from "../../../shared/api/improvements";
import type { ImprovementView } from "../../../shared/settings/improvement";
import type { ServerMessage } from "../../../shared/ws";
import { BufferController } from "../../buffer/controller";
import type { KeymapConfig } from "../../buffer/keymap/registry";
import { Layout } from "../../buffer/Layout";
import {
  createImprovementsStore,
  createUnconsumedConversationsStore,
  ImprovementApiError,
  type ImprovementsApi,
} from "../../lib/improvements-api";
import { Background, evidenceKey } from "./improvement-parts";
import { ImprovementsPage } from "./improvements-page";

const item = (extra: Partial<ImprovementItemView> = {}): ImprovementItemView => ({
  id: "i1",
  path: "docs/rule.md",
  conflictResolved: false,
  replying: false,
  error: null,
  range: { start: 58, end: 59 },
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
  diffHash: "hash-1",
  state: "open",
  rejectReason: null,
  loosensVerification: false,
  why: "",
  cautions: [],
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

const file = (extra: Partial<ImprovementFile> = {}): ImprovementFile => ({
  path: "docs/rule.md",
  binary: false,
  tooLarge: false,
  lines: [
    { kind: "ctx", lineNo: 51, text: "見出し" },
    { kind: "del", lineNo: 58, text: "古い行" },
    { kind: "add", lineNo: 58, text: "索引を確かめる" },
    { kind: "ctx", lineNo: 59, text: "次の行" },
  ],
  ...extra,
});

const comment = (extra: Partial<ImprovementComment> = {}): ImprovementComment => ({
  id: "c1",
  author: "developer",
  body: "質問です",
  quote: null,
  changedDiff: false,
  failed: false,
  createdAt: 2,
  ...extra,
});

const lastApply = (extra: Partial<LastApply> = {}): LastApply => ({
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
  replying: false,
  createdAt: 10,
  finishedAt: 11,
  closedAt: null,
  ...extra,
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function mount(
  options: {
    data?: ImprovementsResponse;
    round?: ImprovementView;
    api?: Partial<ImprovementsApi>;
    id?: string;
    unconsumed?: number;
    layout?: boolean;
    keymap?: KeymapConfig;
  } = {},
) {
  let state: ImprovementsResponse = structuredClone(
    options.data ?? { improvements: [improvement()], lastApply: null },
  );
  let roundView = options.round ?? round();
  const receivers = new Map<string, Set<(message?: ServerMessage) => void>>();
  const navigate = vi.fn();
  const api = {
    list: vi.fn(async () => structuredClone(state)),
    settings: vi.fn(async () => roundView),
    adopt: vi.fn(async (improvementId: string, adopted: boolean) => {
      const found = state.improvements.find((entry) => entry.id === improvementId);
      if (found) found.state = adopted ? "adopted" : "open";
      return { state: adopted ? ("adopted" as const) : ("open" as const) };
    }),
    reject: vi.fn(async (improvementId: string, reason: string) => {
      void reason;
      state.improvements = state.improvements.filter((entry) => entry.id !== improvementId);
      return { state: "rejected" as const };
    }),
    comment: vi.fn(async (itemId: string, body: string) => {
      const created = comment({ id: `c-${itemId}`, body });
      const owner = state.improvements.find((entry) =>
        entry.items.some((entryItem) => entryItem.id === itemId),
      );
      const target = owner?.items.find((entryItem) => entryItem.id === itemId);
      target?.comments.push(created);
      return { comment: created };
    }),
    file: vi.fn(async () => file()),
    apply: vi.fn(async () => ({ runId: "run1", state: "applying" as const })),
    failureMessage: vi.fn(async (_runId: string, body: string) => ({
      message: {
        id: "m2",
        author: "developer" as const,
        body,
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    })),
    closeApply: vi.fn(async () => ({ closedAt: 100 })),
    round: vi.fn(async () => ({})),
    retry: vi.fn(async () => ({})),
    detail: vi.fn(),
    unconsumedConversations: vi.fn(async () => ({ count: options.unconsumed ?? 0 })),
    ...options.api,
  } as unknown as ImprovementsApi;
  const subscribe = (topic: string, receive: (message?: ServerMessage) => void) => {
    const set = receivers.get(topic) ?? new Set();
    set.add(receive);
    receivers.set(topic, set);
    return () => {
      set.delete(receive);
      if (set.size === 0) receivers.delete(topic);
    };
  };
  const store = createImprovementsStore({ api, subscribe });
  const unconsumed = createUnconsumedConversationsStore({ api, subscribe });
  const controller = new BufferController({
    url: "/improvements",
    navigate,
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
  const page = (
    <ImprovementsPage
      controller={controller}
      store={store}
      unconsumed={unconsumed}
      api={api}
      formatTime={(at) => `時刻:${at}`}
      id={options.id}
    />
  );
  const rendered = options.layout
    ? render(<Layout controller={controller} main={page} />)
    : render(page);
  await waitFor(() => expect(api.list).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByRole("heading", { level: 1, name: "改善案" })).toBeTruthy(),
  );
  if (options.keymap) await act(async () => {});
  return {
    api,
    navigate,
    store,
    unconsumed,
    controller,
    rendered,
    setState: (next: ImprovementsResponse) => {
      state = structuredClone(next);
    },
    setRound: (next: ImprovementView) => {
      roundView = next;
    },
    send: (topic: string, message?: ServerMessage) => {
      for (const receive of receivers.get(topic) ?? []) receive(message);
    },
    updateState: (change: (current: ImprovementsResponse) => void) => {
      change(state);
    },
  };
}

it("題名の行に件数と採用済みの件数と最後にまとめた時刻と進捗の詳細を出し、進捗の詳細で進捗の画面を開く", async () => {
  const { navigate } = await mount({
    data: {
      improvements: [
        improvement({
          id: "imp1",
          state: "adopted",
          items: [item({ id: "i1" }), item({ id: "i2", path: "docs/b.md" })],
        }),
        improvement({
          id: "imp2",
          title: "別の案",
          items: [item({ id: "i3", path: "docs/c.md" })],
        }),
      ],
      lastApply: null,
    },
  });
  expect(screen.getByText("2 件・3 ファイル")).toBeTruthy();
  expect(screen.getByText("採用済み 1 件")).toBeTruthy();
  expect(screen.getByText("最後にまとめた時刻: 時刻:1796950000000")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "進捗の詳細" }));
  expect(navigate).toHaveBeenCalledWith("/improvements/progress");
});

it("題名の行に未処理の会話 c 件を出し、0 件でも出し、一度も読めていなければ出さない", async () => {
  await mount({ unconsumed: 4 });
  const heading = screen.getByRole("heading", { level: 1, name: "改善案" });
  await waitFor(() =>
    expect(within(heading.parentElement!).getByText("未処理の会話 4 件")).toBeTruthy(),
  );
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
  expect(screen.getByRole("heading", { level: 1, name: "改善案" })).toBeTruthy();
  expect(screen.queryByText(/未処理の会話/)).toBeNull();
});

it("改善案のカードは題・状態・直す先・リポジトリとブランチ・説明を出し、注意と返信中の印を出す", async () => {
  await mount({
    data: {
      improvements: [
        improvement({
          title: "索引の確認を足す",
          body: "本文の説明",
          cautions: [
            [
              "検証を緩める変更を含む",
              "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。AI が示した根拠: 根拠",
            ],
          ],
          items: [item({ replying: true })],
        }),
      ],
      lastApply: null,
    },
  });
  expect(screen.getByRole("heading", { level: 2, name: "索引の確認を足す" })).toBeTruthy();
  expect(screen.getByText("変更 1 件")).toBeTruthy();
  const meta = screen.getByText("レビュー待ち").parentElement!.textContent!;
  expect(meta).toContain("AI の開発手順");
  expect(meta).toContain("このアプリの harness/ の mantra/improve-1 ブランチ");
  expect(screen.getByText("本文の説明")).toBeTruthy();
  expect(screen.getByText("検証を緩める変更を含む")).toBeTruthy();
  expect(
    screen.getByText(
      "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。AI が示した根拠: 根拠",
    ),
  ).toBeTruthy();
  expect(screen.getAllByText("AI が返信しています").length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "却下する" })).toBeNull();
  expect(screen.queryByRole("button", { name: "採用する" })).toBeNull();
});

it("改善案の操作は open か adopted で返信中でないときだけ出し、採用済みなら採用を取り消すと出す", async () => {
  await mount({
    data: {
      improvements: [
        improvement({ id: "imp-open", title: "案 1", state: "open", items: [item({ id: "i1" })] }),
        improvement({
          id: "imp-adopted",
          title: "案 2",
          state: "adopted",
          items: [item({ id: "i2" })],
        }),
        improvement({
          id: "imp-applying",
          title: "案 3",
          state: "applying",
          items: [item({ id: "i3" })],
        }),
      ],
      lastApply: null,
    },
  });
  const openCard = screen.getByRole("heading", { level: 2, name: "案 1" }).closest("section")!;
  expect(within(openCard).getByRole("button", { name: "却下する" })).toBeTruthy();
  expect(within(openCard).getByRole("button", { name: "採用する" })).toBeTruthy();
  const adoptedCard = screen.getByRole("heading", { level: 2, name: "案 2" }).closest("section")!;
  expect(within(adoptedCard).getByRole("button", { name: "採用を取り消す" })).toBeTruthy();
  const applyingCard = screen.getByRole("heading", { level: 2, name: "案 3" }).closest("section")!;
  expect(within(applyingCard).queryByRole("button", { name: "却下する" })).toBeNull();
  expect(within(applyingCard).queryByRole("button", { name: "採用する" })).toBeNull();
});

it("変更の背景は根拠を開かずにすべての方針と場面を出し、教訓ごとに根拠を開閉でき、ほかの開閉と採用の状態を変えない", async () => {
  const user = userEvent.setup();
  await mount({
    data: {
      improvements: [
        improvement({
          state: "adopted",
          lessons: [
            lesson("l1", {
              statement: "方針 1",
              appliesWhen: "場面 1",
              evidence: Array.from({ length: 5 }, (_, index) =>
                evidence(`l1-e${index}`, `会話 A${index}`, `要点 1-${index}`),
              ),
            }),
            lesson("l2", {
              statement: "方針 2",
              appliesWhen: "場面 2",
              evidence: Array.from({ length: 2 }, (_, index) =>
                evidence(`l2-e${index}`, `会話 B${index}`, `要点 2-${index}`),
              ),
            }),
          ],
          items: [item({ id: "i1" }), item({ id: "i2", path: "docs/b.md" })],
        }),
      ],
      lastApply: null,
    },
  });
  expect(screen.getByText("方針 1")).toBeTruthy();
  expect(screen.getByText("場面 1")).toBeTruthy();
  expect(screen.getByText("方針 2")).toBeTruthy();
  expect(screen.getByText("場面 2")).toBeTruthy();
  expect(screen.queryAllByText(/^要点 /)).toHaveLength(0);
  const first = screen.getByRole("button", {
    name: "根拠 5 件を見る、改善案 1 件目、索引の確認を足す、教訓 1 件目",
  });
  const second = screen.getByRole("button", {
    name: "根拠 2 件を見る、改善案 1 件目、索引の確認を足す、教訓 2 件目",
  });
  expect(first.getAttribute("aria-expanded")).toBe("false");
  expect(second.getAttribute("aria-expanded")).toBe("false");
  const itemButton = screen.getByRole("button", { name: /docs\/rule\.md/ });
  expect(itemButton.getAttribute("aria-expanded")).toBe("true");

  await user.click(first);
  expect(document.activeElement).toBe(first);
  expect(first.getAttribute("aria-expanded")).toBe("true");
  expect(second.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getAllByText(/^要点 /).map((node) => node.textContent)).toEqual([
    "要点 1-0",
    "要点 1-1",
    "要点 1-2",
    "要点 1-3",
    "要点 1-4",
  ]);
  expect(
    screen.getByRole("button", {
      name: "根拠 5 件を閉じる、改善案 1 件目、索引の確認を足す、教訓 1 件目",
    }),
  ).toBe(first);

  await user.click(second);
  expect(screen.getAllByText(/^要点 /)).toHaveLength(7);
  expect(first.getAttribute("aria-expanded")).toBe("true");
  expect(second.getAttribute("aria-expanded")).toBe("true");

  await user.click(first);
  expect(screen.getAllByText(/^要点 /).map((node) => node.textContent)).toEqual([
    "要点 2-0",
    "要点 2-1",
  ]);
  expect(first.getAttribute("aria-expanded")).toBe("false");
  expect(second.getAttribute("aria-expanded")).toBe("true");
  await user.click(second);
  expect(screen.queryAllByText(/^要点 /)).toHaveLength(0);
  expect(itemButton.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: "採用を取り消す" })).toBeTruthy();
});

it("一覧を読み直しても同じ改善案の同じ教訓は根拠の開閉を保ち、別の改善案と新しい教訓は閉じており、画面を開き直すとすべて閉じている", async () => {
  const state = (extra: { l4Evidence?: number } = {}): ImprovementsResponse => ({
    improvements: [
      improvement({
        id: "imp1",
        createdAt: 2000,
        lessons: [
          lesson("l1", { evidence: [evidence("e1", "会話 1", "要点 1")] }),
          lesson("l2", { evidence: [evidence("e2", "会話 2", "要点 2")] }),
          ...(extra.l4Evidence === undefined
            ? []
            : [
                lesson("l4", {
                  evidence: Array.from({ length: extra.l4Evidence }, (_, index) =>
                    evidence(`e4-${index}`, "会話 4", `要点 4-${index}`),
                  ),
                }),
              ]),
        ],
      }),
      improvement({
        id: "imp2",
        title: "別の案",
        createdAt: 1000,
        lessons: [lesson("l3", { evidence: [evidence("e3", "会話 3", "要点 3")] })],
      }),
    ],
    lastApply: null,
  });
  const view = await mount({ data: state() });
  const first = screen.getByRole("button", {
    name: "根拠 1 件を見る、改善案 1 件目、索引の確認を足す、教訓 1 件目",
  });
  fireEvent.click(first);
  expect(first.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("要点 1")).toBeTruthy();

  view.setState(state({ l4Evidence: 1 }));
  await act(async () => {
    await view.store.reloadList();
  });
  const stillFirst = screen.getByRole("button", {
    name: "根拠 1 件を閉じる、改善案 1 件目、索引の確認を足す、教訓 1 件目",
  });
  expect(stillFirst.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("要点 1")).toBeTruthy();
  const newLesson = screen.getByRole("button", {
    name: "根拠 1 件を見る、改善案 1 件目、索引の確認を足す、教訓 3 件目",
  });
  expect(newLesson.getAttribute("aria-expanded")).toBe("false");
  expect(
    screen
      .getByRole("button", {
        name: "根拠 1 件を見る、改善案 2 件目、別の案、教訓 1 件目",
      })
      .getAttribute("aria-expanded"),
  ).toBe("false");

  fireEvent.click(newLesson);
  expect(newLesson.getAttribute("aria-expanded")).toBe("true");
  view.setState(state({ l4Evidence: 0 }));
  await act(async () => {
    await view.store.reloadList();
  });
  expect(screen.queryByRole("button", { name: /教訓 3 件目/ })).toBeNull();
  view.setState(state({ l4Evidence: 1 }));
  await act(async () => {
    await view.store.reloadList();
  });
  expect(
    screen
      .getByRole("button", {
        name: "根拠 1 件を見る、改善案 1 件目、索引の確認を足す、教訓 3 件目",
      })
      .getAttribute("aria-expanded"),
  ).toBe("false");

  cleanup();
  await mount({ data: state({ l4Evidence: 1 }) });
  expect(screen.queryByText(/^要点 /)).toBeNull();
  expect(
    screen
      .getByRole("button", {
        name: "根拠 1 件を見る、改善案 1 件目、索引の確認を足す、教訓 1 件目",
      })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

it("改善案の題、場面、根拠の件数が同じでも、ボタンの読み上げ名で改善案と教訓を区別でき、開閉状態も分かる", async () => {
  const make = (id: string, createdAt: number) =>
    improvement({
      id,
      title: "同じ題",
      createdAt,
      lessons: [
        lesson(`${id}-l1`, {
          statement: "同じ方針",
          appliesWhen: "同じ場面",
          evidence: [evidence(`${id}-e1`, "会話", "要点 A")],
        }),
        lesson(`${id}-l2`, {
          statement: "同じ方針",
          appliesWhen: "同じ場面",
          evidence: [evidence(`${id}-e2`, "会話", "要点 B")],
        }),
      ],
      items: [item({ id: `${id}-i1` })],
    });
  await mount({
    data: {
      improvements: [make("imp1", 2000), make("imp2", 1000)],
      lastApply: null,
    },
  });
  const names = [
    "根拠 1 件を見る、改善案 1 件目、同じ題、教訓 1 件目",
    "根拠 1 件を見る、改善案 1 件目、同じ題、教訓 2 件目",
    "根拠 1 件を見る、改善案 2 件目、同じ題、教訓 1 件目",
    "根拠 1 件を見る、改善案 2 件目、同じ題、教訓 2 件目",
  ];
  for (const name of names) expect(screen.getByRole("button", { name })).toBeTruthy();
  const target = screen.getByRole("button", { name: names[3]! });
  fireEvent.click(target);
  expect(target.getAttribute("aria-expanded")).toBe("true");
  expect(
    screen
      .getByRole("button", {
        name: "根拠 1 件を閉じる、改善案 2 件目、同じ題、教訓 2 件目",
      })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  for (const name of names.slice(0, 3))
    expect(screen.getByRole("button", { name }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("要点 B")).toBeTruthy();
  expect(screen.queryByText("要点 A")).toBeNull();
});

it("改善案を作る基準の案では却下した案の題と理由を読み、直した理由を背景の末尾に出し、検証を緩める変更の説明は操作の前の注意にだけ出す", async () => {
  await mount({
    data: {
      improvements: [
        improvement({
          source: "criteria",
          target: "app",
          title: "基準を直す",
          loosensVerification: true,
          cautions: [
            [
              "検証を緩める変更を含む",
              "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。AI が示した根拠: 根拠",
            ],
          ],
          judgments: [
            { improvementId: "j1", title: "却下した案 1", reason: "理由 1", rejectedAt: 2 },
            { improvementId: "j2", title: "却下した案 2", reason: "理由 2", rejectedAt: 1 },
          ],
          items: [item({ id: "i1", error: "衝突を直した" })],
        }),
      ],
      lastApply: null,
    },
  });
  expect(screen.getByText("却下の理由 2 件")).toBeTruthy();
  expect(screen.getByText("却下した案 1")).toBeTruthy();
  expect(screen.getByText("理由 1")).toBeTruthy();
  expect(screen.getByText("却下した案 2")).toBeTruthy();
  expect(screen.getByText("理由 2")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /根拠/ })).toBeNull();
  expect(screen.getByText("直した理由")).toBeTruthy();
  expect(screen.getAllByText("衝突を直した")).toHaveLength(2);
  expect(
    screen.getByText("理由 2").compareDocumentPosition(screen.getByText("直した理由")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
  const cautions = screen.getAllByText("検証を緩める変更を含む");
  expect(cautions).toHaveLength(1);
  expect(
    cautions[0]!.compareDocumentPosition(screen.getByRole("button", { name: "却下する" })) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
});

it("変更の単位の見出しのボタンで差分とコメントを開閉し、初めは先頭の改善案の先頭の変更の単位だけを開く", async () => {
  await mount({
    data: {
      improvements: [
        improvement({
          id: "imp1",
          items: [item({ id: "i1", path: "a.md" }), item({ id: "i2", path: "b.md" })],
        }),
        improvement({
          id: "imp2",
          title: "別の案",
          items: [item({ id: "i3", path: "c.md" })],
        }),
      ],
      lastApply: null,
    },
  });
  const first = screen.getByRole("button", { name: /a\.md/ });
  expect(first.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: /b\.md/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: /c\.md/ }).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(first);
  expect(first.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: /b\.md/ }));
  expect(screen.getByRole("button", { name: /b\.md/ }).getAttribute("aria-expanded")).toBe("true");
  expect(
    screen.getByText("まだコメントはありません。コメントを書くと、AI が返信します"),
  ).toBeTruthy();
});

it("最後の改善案を却下すると、開いている変更の単位を閉じて画面の先頭へ戻る", async () => {
  await mount({
    data: {
      improvements: [
        improvement({ id: "imp1", items: [item({ id: "i1", path: "a.md" })] }),
        improvement({
          id: "imp2",
          title: "別の案",
          items: [item({ id: "i3", path: "c.md" })],
        }),
      ],
      lastApply: null,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: /a\.md/ }));
  fireEvent.click(screen.getByRole("button", { name: /c\.md/ }));
  expect(screen.getByRole("button", { name: /c\.md/ }).getAttribute("aria-expanded")).toBe("true");
  const scroll = document.querySelector("[data-improvements-scroll]") as HTMLDivElement;
  scroll.scrollTop = 120;
  const card = document.querySelector('section[data-imp="imp2"]') as HTMLElement;
  fireEvent.click(within(card).getByRole("button", { name: "却下する" }));
  fireEvent.change(within(card).getByRole("textbox", { name: "却下の理由 (必須)" }), {
    target: { value: "要らない" },
  });
  await act(async () => {
    fireEvent.click(within(card).getAllByRole("button", { name: "却下する" }).at(-1)!);
  });
  await waitFor(() => expect(document.querySelector('section[data-imp="imp2"]')).toBeNull());
  expect(screen.getByRole("button", { name: /a\.md/ }).getAttribute("aria-expanded")).toBe("false");
  expect(scroll.scrollTop).toBe(0);
});

it("URL の識別子の改善案の先頭の変更の単位を開き、カードまでスクロールする", async () => {
  const scrollIntoView = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: scrollIntoView,
  });
  try {
    await mount({
      id: "imp2",
      data: {
        improvements: [
          improvement({ id: "imp1", items: [item({ id: "i1", path: "a.md" })] }),
          improvement({
            id: "imp2",
            title: "別の案",
            items: [item({ id: "i2", path: "b.md" }), item({ id: "i3", path: "c.md" })],
          }),
        ],
        lastApply: null,
      },
    });
    expect(screen.getByRole("button", { name: /a\.md/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(screen.getByRole("button", { name: /b\.md/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  }
});

it("コメントと AI の返信は古い順にカードで並べ、引用は引用カードに先頭 5 行まで出し、差分を変えた返信に印を付ける", async () => {
  await mount({
    data: {
      improvements: [
        improvement({
          items: [
            item({
              comments: [
                comment({
                  id: "c1",
                  body: "1 つ目",
                  quote: {
                    source: "diff",
                    path: "docs/rule.md",
                    start: 58,
                    end: 59,
                    lines: ["1", "2", "3", "4", "5", "6"],
                  },
                }),
                comment({
                  id: "c2",
                  author: "ai",
                  body: "直しました",
                  changedDiff: true,
                  failed: false,
                }),
              ],
            }),
          ],
        }),
      ],
      lastApply: null,
    },
  });
  const first = screen.getByText("1 つ目").closest("div")!;
  const second = screen.getByText("直しました").closest("div")!;
  expect(first.className).toContain("bg-raised");
  expect(second.className).toContain("bg-surface");
  expect(within(first).getByText("あなた")).toBeTruthy();
  expect(within(second).getByText("AI")).toBeTruthy();
  expect(within(second).getByText("差分を変えました")).toBeTruthy();
  expect(screen.getByText("行 58〜59 を引用")).toBeTruthy();
  expect(screen.getByText("5")).toBeTruthy();
  expect(screen.getByText("…ほか 1 行")).toBeTruthy();
  expect(screen.queryByText("6")).toBeNull();
});

it("変更の単位のコメントは本文だけを送り、空のあいだは送れず、成功すると入力欄を閉じてコメントを出す", async () => {
  const { api } = await mount();
  fireEvent.click(screen.getByRole("button", { name: "コメントする" }));
  const input = screen.getByRole("textbox", { name: "コメント" });
  expect(input.getAttribute("placeholder")).toBe("コメントを書く");
  expect(input.getAttribute("data-1p-ignore")).toBe("");
  expect(screen.getByRole("button", { name: "送る" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("コメントを書くと送れる")).toBeTruthy();
  fireEvent.change(input, { target: { value: "直して" } });
  fireEvent.click(screen.getByRole("button", { name: "送る" }));
  await waitFor(() => expect(api.comment).toHaveBeenCalledWith("i1", "直して"));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "コメント" })).toBeNull());
  expect(screen.getByText("直して")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "コメントする" }));
  expect((screen.getByRole("textbox", { name: "コメント" }) as HTMLTextAreaElement).value).toBe("");
});

it("コメントを送れなかったときは入力欄を閉じずに本文を残し、入力欄の下に送れなかった文を出す", async () => {
  await mount({
    api: {
      comment: vi.fn(async () => {
        throw new Error("改善案を最新の内容に合わせています");
      }),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "コメントする" }));
  fireEvent.change(screen.getByRole("textbox", { name: "コメント" }), {
    target: { value: "直して" },
  });
  fireEvent.click(screen.getByRole("button", { name: "送る" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "送れませんでした: 改善案を最新の内容に合わせています",
    ),
  );
  expect((screen.getByRole("textbox", { name: "コメント" }) as HTMLTextAreaElement).value).toBe(
    "直して",
  );
  fireEvent.click(screen.getByRole("button", { name: "やめる" }));
  expect(screen.queryByRole("textbox", { name: "コメント" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "コメントする" }));
  expect((screen.getByRole("textbox", { name: "コメント" }) as HTMLTextAreaElement).value).toBe("");
});

it("却下の理由の入力欄は空のあいだは却下できず、別の改善案を開くと前の文を捨て、送ると改善案を消して知らせる", async () => {
  const { api } = await mount({
    data: {
      improvements: [
        improvement({ id: "imp1", title: "案 1" }),
        improvement({ id: "imp2", title: "案 2", createdAt: 900 }),
      ],
      lastApply: null,
    },
  });
  const cards = screen.getAllByRole("heading", { level: 2 });
  const firstCard = cards.find((heading) => heading.textContent === "案 1")!.closest("section")!;
  const secondCard = cards.find((heading) => heading.textContent === "案 2")!.closest("section")!;
  fireEvent.click(within(firstCard).getByRole("button", { name: "却下する" }));
  const input = screen.getByRole("textbox", { name: "却下の理由 (必須)" });
  expect(input.getAttribute("placeholder")).toBe("却下の理由 (必須)");
  const firstForm = input.closest("div")!;
  expect(within(firstForm).getByRole("button", { name: "却下する" }).hasAttribute("disabled")).toBe(
    true,
  );
  expect(screen.getByText("理由を書くと却下できる")).toBeTruthy();
  fireEvent.change(input, { target: { value: "いらない" } });
  fireEvent.click(within(secondCard).getByRole("button", { name: "却下する" }));
  expect(within(firstCard).queryByRole("textbox", { name: "却下の理由 (必須)" })).toBeNull();
  const secondInput = within(secondCard).getByRole("textbox", { name: "却下の理由 (必須)" });
  expect((secondInput as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(secondInput, { target: { value: "重なる" } });
  fireEvent.click(within(secondInput.closest("div")!).getByRole("button", { name: "却下する" }));
  await waitFor(() => expect(api.reject).toHaveBeenCalledWith("imp2", "重なる"));
  await waitFor(() => expect(screen.queryByRole("heading", { level: 2, name: "案 2" })).toBeNull());
  expect(screen.getByRole("status").textContent).toBe("却下しました");
});

it("却下を送れたあと別の改善案の却下の理由を開くと、前の文が残っていない", async () => {
  await mount({
    data: {
      improvements: [
        improvement({ id: "imp1", title: "案 1" }),
        improvement({ id: "imp2", title: "案 2", createdAt: 900 }),
      ],
      lastApply: null,
    },
  });
  const card = (title: string) =>
    screen.getByRole("heading", { level: 2, name: title }).closest("section") as HTMLElement;
  fireEvent.click(within(card("案 1")).getByRole("button", { name: "却下する" }));
  const input = within(card("案 1")).getByRole("textbox", { name: "却下の理由 (必須)" });
  fireEvent.change(input, { target: { value: "いらない" } });
  await act(async () => {
    fireEvent.click(within(input.closest("div")!).getByRole("button", { name: "却下する" }));
  });
  await waitFor(() => expect(screen.queryByRole("heading", { level: 2, name: "案 1" })).toBeNull());
  fireEvent.click(within(card("案 2")).getByRole("button", { name: "却下する" }));
  expect(
    (
      within(card("案 2")).getByRole("textbox", {
        name: "却下の理由 (必須)",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("");
});

it("採用と採用の取り消しは改善案の口へ送り、失敗したら状態を切り替えず 409 は読み直して上のエラーに出す", async () => {
  const adopt = vi.fn(async () => {
    throw new ImprovementApiError(409, "conflict", "改善案を最新の内容に合わせています");
  });
  const { api } = await mount({ api: { adopt } });
  fireEvent.click(screen.getByRole("button", { name: "採用する" }));
  await waitFor(() => expect(adopt).toHaveBeenCalledWith("imp1", true));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("改善案を最新の内容に合わせています"),
  );
  expect(screen.getByRole("button", { name: "採用する" })).toBeTruthy();
  const list = api.list as unknown as { mock: { calls: unknown[] } };
  await waitFor(() => expect(list.mock.calls.length).toBeGreaterThanOrEqual(2));
});

it("採用した改善案を反映するボタンを押すと確認を出し、フォーカスをいいえに置き、y で送り n と Esc でやめる", async () => {
  const base: ImprovementsResponse = {
    improvements: [improvement({ state: "adopted", diffHash: "h1" })],
    lastApply: null,
  };
  const applying: ImprovementsResponse = {
    improvements: base.improvements,
    lastApply: lastApply({ id: "run2", state: "applying", failures: [] }),
  };
  const list = vi
    .fn()
    .mockResolvedValueOnce(structuredClone(base))
    .mockResolvedValue(structuredClone(applying));
  const { api, controller } = await mount({
    data: base,
    api: { list },
    layout: true,
  });
  const button = screen.getByRole("button", { name: "採用した 1 件を反映する" });
  fireEvent.click(button);
  expect(
    screen.getByText("採用した 1 件の改善案をまとめて反映しますか? 取り消せません。"),
  ).toBeTruthy();
  const no = screen.getByRole("button", { name: "いいえ (n)" });
  expect(document.activeElement).toBe(no);
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(no, { key: " " });
  expect(screen.queryByLabelText("続けて押せるキー")).toBeNull();
  expect(controller.snapshot().prefix).toBe("");
  fireEvent.keyDown(no, { key: "m" });
  expect(controller.snapshot().treeOpen).toBe(true);
  expect(api.apply).not.toHaveBeenCalled();
  fireEvent.keyDown(no, { key: "n" });
  expect(screen.queryByText(/まとめて反映しますか/)).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(button));
  fireEvent.click(button);
  fireEvent.keyDown(button, { key: "Escape" });
  expect(screen.queryByText(/まとめて反映しますか/)).toBeNull();
  fireEvent.click(button);
  fireEvent.keyDown(button, { key: "y" });
  await waitFor(() =>
    expect(api.apply).toHaveBeenCalledWith([{ improvementId: "imp1", diffHash: "h1" }], undefined),
  );
  await waitFor(() => expect(screen.getByText("反映しています")).toBeTruthy());
});

it("反映の確認の y と n と Esc はフォーカスが入力欄にあるときは受け取らない", async () => {
  await mount({
    data: {
      improvements: [
        improvement({
          state: "adopted",
          items: [item({ comments: [comment({ id: "c1", body: "前のコメント" })] })],
        }),
      ],
      lastApply: null,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "コメントする" }));
  const input = screen.getByRole("textbox", { name: "コメント" });
  fireEvent.click(screen.getByRole("button", { name: "採用した 1 件を反映する" }));
  expect(screen.getByText(/まとめて反映しますか/)).toBeTruthy();
  input.focus();
  fireEvent.keyDown(input, { key: "n" });
  expect(screen.getByText(/まとめて反映しますか/)).toBeTruthy();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.getByText(/まとめて反映しますか/)).toBeTruthy();
  fireEvent.keyDown(input, { key: "y" });
  expect(screen.getByText(/まとめて反映しますか/)).toBeTruthy();
});

function registerHome(controller: BufferController) {
  controller.actions.register({
    name: "home",
    label: "一覧",
    group: "開く・戻る",
    where: "どこでも",
    run: () => void controller.navigate("/"),
  });
}

it("改善案の画面 (PC) で Space を押すと候補が出て、Space m でツリーを開閉し、Space h で一覧が開く", async () => {
  const { controller, navigate } = await mount({ layout: true });
  act(() => registerHome(controller));
  const root = document.querySelector<HTMLElement>("[data-improvements-scroll]")!;
  press(root, "<Space>");
  expect(screen.getByLabelText("続けて押せるキー").textContent).toContain("m ツリーを開く・閉じる");
  expect(screen.getByLabelText("続けて押せるキー").textContent).toContain("h 一覧");
  press(root, "m");
  expect(controller.snapshot().treeOpen).toBe(false);
  press(root, "<Space>");
  press(root, "m");
  expect(controller.snapshot().treeOpen).toBe(true);
  press(root, "<Space>");
  press(root, "h");
  expect(navigate).toHaveBeenCalledWith("/");
});

it("改善案の画面 (PC) で Space のあとに候補に無いキーか Esc を押すと、何もせずに候補が閉じ、ページのキーも働かない", async () => {
  const { controller, navigate } = await mount({ layout: true });
  act(() => registerHome(controller));
  const root = document.querySelector<HTMLElement>("[data-improvements-scroll]")!;
  press(root, "<Space>");
  expect(screen.getByLabelText("続けて押せるキー")).toBeTruthy();
  press(root, "q");
  expect(screen.queryByLabelText("続けて押せるキー")).toBeNull();
  expect(controller.snapshot().prefix).toBe("");
  expect(controller.snapshot().treeOpen).toBe(true);
  expect(navigate).not.toHaveBeenCalled();
  press(root, "<Space>");
  press(root, "<Esc>");
  expect(screen.queryByLabelText("続けて押せるキー")).toBeNull();
  expect(controller.snapshot().prefix).toBe("");
});

it("改善案の画面 (PC) で Ctrl+w のあとに h を押すとキーの割り当ての続きとして働き、候補に無いキーか Esc を押すと何もせずに続きを待つのをやめる", async () => {
  const { controller } = await mount({ layout: true });
  const root = document.querySelector<HTMLElement>("[data-improvements-scroll]")!;
  const move = vi.spyOn(controller, "move");
  press(root, "<C-w>");
  expect(controller.snapshot().prefix).toBe("<C-w>");
  press(root, "h");
  expect(move.mock.calls).toEqual([[-1]]);
  expect(controller.snapshot().prefix).toBe("");
  press(root, "<C-w>");
  press(root, "G");
  expect(move.mock.calls).toEqual([[-1]]);
  expect(controller.snapshot().prefix).toBe("");
  press(root, "<C-w>");
  press(root, "<Esc>");
  expect(move.mock.calls).toEqual([[-1]]);
  expect(controller.snapshot().prefix).toBe("");
});

it("改善案の画面 (PC) で Space のあとにマウスでページの要素を押すと、待っているキー列と候補を捨てる", async () => {
  const { controller } = await mount({ layout: true });
  const root = document.querySelector<HTMLElement>("[data-improvements-scroll]")!;
  press(root, "<Space>");
  expect(screen.getByLabelText("続けて押せるキー")).toBeTruthy();
  fireEvent.pointerDown(screen.getByRole("heading", { level: 1, name: "改善案" }));
  expect(controller.snapshot().prefix).toBe("");
  expect(controller.snapshot().prefixChoices).toEqual([]);
  expect(screen.queryByLabelText("続けて押せるキー")).toBeNull();
});

it("改善案の画面 (PC) のボタンは Enter で押せ、Space はプレフィックスとして候補を開く。プレフィックスを Space 以外にして Space で始まる固定の割り当ても無ければ Space でボタンを押せる", async () => {
  const user = userEvent.setup();
  const { api, controller } = await mount({ layout: true });
  const button = screen.getByRole("button", { name: "今すぐまとめる" });
  button.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(api.round).toHaveBeenCalledTimes(1));
  button.focus();
  await user.keyboard(" ");
  expect(api.round).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("続けて押せるキー")).toBeTruthy();
  expect(controller.snapshot().prefix).toBe("<Space>");
  cleanup();

  const second = await mount({
    layout: true,
    keymap: { version: 1, leader: ",", entries: [] },
  });
  const other = screen.getByRole("button", { name: "今すぐまとめる" });
  other.focus();
  await user.keyboard(" ");
  await waitFor(() => expect(second.api.round).toHaveBeenCalledTimes(1));
  expect(screen.queryByLabelText("続けて押せるキー")).toBeNull();
  expect(second.controller.snapshot().prefix).toBe("");
});

it("改善案の画面 (PC) で入力欄にフォーカスがあるあいだは、Space や : や j を打つと欄に文字が入り、候補を開かない。値の欄の増減も呼ばない", async () => {
  const user = userEvent.setup();
  const { controller } = await mount({ layout: true });
  fireEvent.click(screen.getByRole("button", { name: "コメントする" }));
  const input = screen.getByRole("textbox", { name: "コメント" });
  input.focus();
  await user.type(input, " :j");
  expect(input).toHaveValue(" :j");
  expect(controller.snapshot().prefix).toBe("");
  expect(screen.queryByLabelText("続けて押せるキー")).toBeNull();
  const run = vi.spyOn(controller, "run");
  const root = document.querySelector<HTMLElement>("[data-improvements-scroll]")!;
  expect(fireEvent.keyDown(root, { key: "a", ctrlKey: true })).toBe(true);
  expect(run).not.toHaveBeenCalled();
});

it("改善案の画面 (PC) で Space を押したときの候補に、会話を開いていないと使えない動作と会話かプロジェクトを開いていないと使えない動作は出ない", async () => {
  const { controller } = await mount({ layout: true });
  const runs = {
    "stock.list": vi.fn(),
    "thread.list": vi.fn(),
    "stock.send.all": vi.fn(),
    "subagent.list": vi.fn(),
    "command.list": vi.fn(),
    "files.tree": vi.fn(),
    "files.grep": vi.fn(),
  };
  act(() => {
    for (const [name, run] of Object.entries(runs)) {
      controller.actions.register({
        name,
        label: name,
        group: "そのほか",
        where: "テスト",
        ...(name.startsWith("files.")
          ? { requiresConversationOrProject: true }
          : { requiresConversation: true }),
        run,
      });
    }
  });
  const root = document.querySelector<HTMLElement>("[data-improvements-scroll]")!;
  press(root, "<Space>");
  const text = screen.getByLabelText("続けて押せるキー").textContent ?? "";
  expect(text).not.toContain("stock.list");
  expect(text).not.toContain("thread.list");
  expect(text).not.toContain("stock.send.all");
  expect(text).not.toContain("subagent.list");
  expect(text).not.toContain("command.list");
  expect(text).not.toContain("files.tree");
  expect(text).not.toContain("files.grep");
  for (const key of ["l", "r", "a", "j", "e", "/"]) {
    press(root, "<Space>");
    press(root, key);
  }
  expect(Object.values(runs).every((run) => run.mock.calls.length === 0)).toBe(true);
});

it("反映の確認中に採用した改善案か diffHash が変わったら確認を消して知らせ、何も送らない", async () => {
  const { api, store, setState } = await mount({
    data: {
      improvements: [improvement({ state: "adopted", diffHash: "h1" })],
      lastApply: null,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "採用した 1 件を反映する" }));
  expect(screen.getByText(/まとめて反映しますか/)).toBeTruthy();
  setState({
    improvements: [improvement({ state: "adopted", diffHash: "h2" })],
    lastApply: null,
  });
  await act(async () => {
    await store.reloadList();
  });
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("採用した変更が変わりました"),
  );
  expect(screen.queryByText(/まとめて反映しますか/)).toBeNull();
  expect(api.apply).not.toHaveBeenCalled();
});

it("前回の反映の失敗は失敗の一覧とボタンを出し、AI と直すで会話の欄と入力欄を開き、返信中は入力欄を置かない", async () => {
  const { api } = await mount({
    data: {
      improvements: [improvement({ state: "adopted" })],
      lastApply: lastApply({
        messages: [
          {
            id: "m1",
            author: "developer",
            body: "直して",
            changedDiff: false,
            failed: false,
            createdAt: 1,
          },
          {
            id: "m2",
            author: "ai",
            body: "原因を確認しました",
            changedDiff: true,
            failed: false,
            createdAt: 2,
          },
        ],
      }),
    },
  });
  expect(screen.getByText("前回の反映に失敗しました")).toBeTruthy();
  expect(
    screen.getByText(/push を拒まれました — owner\/harness の docs\/rule\.md — 行 1〜2/),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "閉じる" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "もう一度反映する" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  expect(screen.getByText("原因を確認しました")).toBeTruthy();
  expect(screen.getByText(/差分を直しました/)).toBeTruthy();
  const input = screen.getByRole("textbox", { name: "失敗を AI と直す" });
  expect(screen.getByRole("button", { name: "送る" }).hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: "直してほしい" } });
  fireEvent.click(screen.getByRole("button", { name: "AI との会話を閉じる" }));
  expect(screen.queryByRole("textbox", { name: "失敗を AI と直す" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  expect(
    (screen.getByRole("textbox", { name: "失敗を AI と直す" }) as HTMLTextAreaElement).value,
  ).toBe("直してほしい");
  fireEvent.click(screen.getByRole("button", { name: "送る" }));
  await waitFor(() => expect(api.failureMessage).toHaveBeenCalledWith("run1", "直してほしい"));
});

it("前回の反映の失敗の会話が返信中なら入力欄を置かず AI が返信していますを出し、もう一度反映するは確認なしで送る", async () => {
  const { api } = await mount({
    data: {
      improvements: [improvement({ state: "adopted" })],
      lastApply: lastApply({ replying: true }),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  expect(screen.queryByRole("textbox", { name: "失敗を AI と直す" })).toBeNull();
  expect(screen.getByText("AI が返信しています…")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "もう一度反映する" }));
  await waitFor(() =>
    expect(api.apply).toHaveBeenCalledWith([{ improvementId: "imp1", diffHash: "hash-1" }], "run1"),
  );
  expect(screen.queryByText(/まとめて反映しますか/)).toBeNull();
});

it("前回の反映の「閉じる」は送信中に押せず、成功するとブロックを消す", async () => {
  const pending = deferred<{ closedAt: number }>();
  const { api, updateState } = await mount({
    data: {
      improvements: [improvement({ state: "adopted" })],
      lastApply: lastApply({ state: "done", appliedCount: 1, failures: [] }),
    },
  });
  expect(screen.getByText("1 件の改善案を反映しました")).toBeTruthy();
  vi.mocked(api.closeApply).mockImplementation(async () => {
    const result = await pending.promise;
    updateState((current) => {
      current.lastApply = { ...current.lastApply!, closedAt: result.closedAt };
    });
    return result;
  });
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.getByRole("button", { name: "閉じる" }).hasAttribute("disabled")).toBe(true);
  await act(async () => {
    pending.resolve({ closedAt: 99 });
  });
  await waitFor(() => expect(screen.queryByText("1 件の改善案を反映しました")).toBeNull());
  expect(api.closeApply).toHaveBeenCalledWith("run1");
});

it("前回の反映の失敗のブロックは AI が返信中でも「閉じる」を押せ、送信中もほかのボタンは押せる", async () => {
  const pending = deferred<{ closedAt: number }>();
  const { api, updateState } = await mount({
    data: {
      improvements: [improvement({ state: "adopted" })],
      lastApply: lastApply({ replying: true }),
    },
  });
  vi.mocked(api.closeApply).mockImplementation(async () => {
    const result = await pending.promise;
    updateState((current) => {
      current.lastApply = { ...current.lastApply!, closedAt: result.closedAt };
    });
    return result;
  });
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.getByRole("button", { name: "閉じる" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "もう一度反映する" }).hasAttribute("disabled")).toBe(
    false,
  );
  expect(screen.getByRole("button", { name: "AI と直す" }).hasAttribute("disabled")).toBe(false);
  await act(async () => {
    pending.resolve({ closedAt: 50 });
  });
  await waitFor(() => expect(screen.queryByText("前回の反映に失敗しました")).toBeNull());
});

it.each([409, 404])(
  "前回の反映の「閉じる」が %i で失敗したらブロックを残してエラーを出し、一覧を読み直す",
  async (status) => {
    const { api } = await mount({
      data: {
        improvements: [improvement({ state: "adopted" })],
        lastApply: lastApply(),
      },
    });
    const list = api.list as ReturnType<typeof vi.fn>;
    vi.mocked(api.closeApply).mockRejectedValueOnce(
      new ImprovementApiError(status, "conflict", "反映しています。終わるまで待ってください"),
    );
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "反映しています。終わるまで待ってください",
      ),
    );
    expect(screen.getByText("前回の反映に失敗しました")).toBeTruthy();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "閉じる" }).hasAttribute("disabled")).toBe(false),
    );
  },
);

it("前回の反映の「閉じる」が 409 と 404 以外で失敗したら、ブロックを残してエラーを出し、一覧は読み直さない", async () => {
  const { api } = await mount({
    data: {
      improvements: [improvement({ state: "adopted" })],
      lastApply: lastApply({ state: "done", appliedCount: 1, failures: [] }),
    },
  });
  const list = api.list as ReturnType<typeof vi.fn>;
  vi.mocked(api.closeApply).mockRejectedValueOnce(
    new ImprovementApiError(500, "internal", "操作に失敗しました。"),
  );
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("操作に失敗しました。"));
  expect(screen.getByText("1 件の改善案を反映しました")).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "閉じる" }).hasAttribute("disabled")).toBe(false),
  );
});

it("前回の反映の閉じた回はブロックを出さない", async () => {
  await mount({
    data: {
      improvements: [improvement({ state: "adopted" })],
      lastApply: lastApply({ state: "done", appliedCount: 1, failures: [], closedAt: 99 }),
    },
  });
  expect(screen.getByRole("heading", { level: 1, name: "改善案" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "採用した 1 件を反映する" })).toBeTruthy();
  expect(screen.queryByText("1 件の改善案を反映しました")).toBeNull();
  expect(screen.queryByRole("button", { name: "閉じる" })).toBeNull();
});

it("前回の反映の失敗の会話を開いて閉じた後は、次の反映の回が始まっても会話の欄を開かない", async () => {
  const { api, updateState, store } = await mount({
    data: {
      improvements: [improvement({ state: "adopted" })],
      lastApply: lastApply(),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "AI と直す" }));
  expect(screen.getByRole("textbox", { name: "失敗を AI と直す" })).toBeTruthy();
  vi.mocked(api.closeApply).mockImplementation(async () => {
    updateState((current) => {
      current.lastApply = { ...current.lastApply!, closedAt: 50 };
    });
    return { closedAt: 50 };
  });
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  await waitFor(() => expect(screen.queryByText("前回の反映に失敗しました")).toBeNull());
  updateState((current) => {
    current.lastApply = lastApply({ id: "run2", createdAt: 20 });
  });
  await act(async () => {
    await store.reloadList();
  });
  expect(screen.getByText("前回の反映に失敗しました")).toBeTruthy();
  expect(screen.getByRole("button", { name: "AI と直す" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "失敗を AI と直す" })).toBeNull();
});

it("回の行は改善を止めているときに件数を必須にし、検証の文と 202 でまとめていますを出す", async () => {
  const { api, setRound } = await mount({
    round: round({ enabled: false }),
  });
  expect(
    screen.getByText("改善を止めています。件数を入れると、その件数だけまとめます"),
  ).toBeTruthy();
  const input = screen.getByLabelText("拾う会話の件数");
  expect(input.getAttribute("placeholder")).toBe("件数 (必須)");
  expect(input.className).toContain("w-28");
  fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "改善を止めているときは、拾う会話の件数を入れてください",
  );
  expect(api.round).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "拾う会話の件数は 1 以上の整数で入力してください",
  );
  fireEvent.change(input, { target: { value: "  " } });
  expect(screen.queryByRole("alert")).toBeNull();
  setRound(
    round({
      enabled: true,
      state: { ...round().state, running: true },
    }),
  );
  const list = api.settings as ReturnType<typeof vi.fn>;
  list.mockResolvedValueOnce(round({ state: { ...round().state, running: true } }));
  fireEvent.change(input, { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  await waitFor(() => expect(api.round).toHaveBeenCalledWith(3));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("まとめています"));
});

it("回の行は通常の説明と幅 7rem の件数欄を右に並べ、空なら件数なしで送る", async () => {
  const { api } = await mount();
  expect(screen.getByText("毎日 04:00 と、会話が完了したときに教訓をまとめます")).toBeTruthy();
  const input = screen.getByLabelText("拾う会話の件数");
  expect(input.className).toContain("w-28");
  expect(input.getAttribute("placeholder")).toBe("空なら全部");
  fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  await waitFor(() => expect(api.round).toHaveBeenCalledWith(undefined));
});

it("回の失敗とやり直しの枠は最後の回の失敗とやり直すを出し、失敗の行は進捗の画面を開き、やり直すは回の要求を送る", async () => {
  const { api, navigate } = await mount({
    round: round({
      state: {
        ...round().state,
        lastError: "改善案を作る基準のファイルを読めませんでした。",
        retry: { candidates: 1, lessons: 2 },
      },
    }),
  });
  const failure = screen.getByRole("button", {
    name: /最後の回の失敗: 改善案を作る基準のファイルを読めませんでした。/,
  });
  fireEvent.click(failure);
  expect(navigate).toHaveBeenCalledWith("/improvements/progress");
  const retry = screen.getByRole("button", { name: "作れなかった改善案をやり直す" });
  expect(retry.textContent).toBe("やり直す");
  fireEvent.click(retry);
  await waitFor(() => expect(api.retry).toHaveBeenCalled());
});

it("コンフリクトを自動で直したブロックは題とファイルと行範囲と説明を出し、その改善案の conflictResolved が偽になると消える", async () => {
  const { store, updateState } = await mount({
    data: {
      improvements: [
        improvement({
          items: [item({ conflictResolved: true, range: { start: 12, end: 18 } })],
        }),
      ],
      lastApply: null,
    },
  });
  expect(screen.getByText("コンフリクトを自動で直して提案しなおしました")).toBeTruthy();
  expect(screen.getByText("改善案「索引の確認を足す」 · docs/rule.md 行 12〜18")).toBeTruthy();
  expect(
    screen.getByText(
      "最新の内容に合わせて差分を直しました。ぶつかった箇所を含めた差分と、直した理由を変更背景に書いています。読んでから改善案を採用するか却下するかを選んでください",
    ),
  ).toBeTruthy();
  updateState((current) => {
    current.improvements[0]!.items[0]!.conflictResolved = false;
  });
  await act(async () => {
    await store.reloadList();
  });
  await waitFor(() =>
    expect(screen.queryByText("コンフリクトを自動で直して提案しなおしました")).toBeNull(),
  );
});

it("反映していない改善案が 0 件なら空の案内を出す", async () => {
  await mount({ data: { improvements: [], lastApply: null } });
  expect(screen.getByText("反映していない改善案はありません")).toBeTruthy();
  expect(
    screen.getByText(
      "完了した会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。",
    ),
  ).toBeTruthy();
});

it("ファイル全体を見るボタンで読み込み中は差分を残し、届いたら変更後のファイル全体を出し、差分だけに戻すで差分に戻す", async () => {
  const pending = deferred<ImprovementFile>();
  const fileApi = vi.fn(async () => pending.promise);
  await mount({ api: { file: fileApi } });
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  expect(screen.getByRole("button", { name: "差分だけに戻す" })).toBeTruthy();
  expect(screen.getByText("ファイル全体を読み込んでいます…")).toBeTruthy();
  expect(screen.getByText("古い").parentElement?.textContent).toBe("-古い行");
  await act(async () => {
    pending.resolve(
      file({
        lines: [
          { kind: "ctx", lineNo: 51, text: "見出し" },
          { kind: "del", lineNo: 58, text: "古い行" },
          { kind: "add", lineNo: 58, text: "索引を確かめる" },
          { kind: "ctx", lineNo: 59, text: "次の行" },
        ],
      }),
    );
  });
  await waitFor(() =>
    expect(
      screen.getByText("ファイル全体 · 4 行 (変更後のファイル。削除した行は元の位置に差し込む)"),
    ).toBeTruthy(),
  );
  expect(screen.queryByText("ファイル全体を読み込んでいます…")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "差分だけに戻す" }));
  expect(screen.getByRole("button", { name: "ファイル全体を見る" })).toBeTruthy();
  expect(screen.queryByText(/ファイル全体 · /)).toBeNull();
});

it("（US-089）改善案の画面の差分とファイル全体の表示で、行の中で変わった語や記号だけが濃い地の色になる", async () => {
  const strong = () => ({
    del: [...document.querySelectorAll(".bg-del-strong")].map((span) => span.textContent),
    add: [...document.querySelectorAll(".bg-add-strong")].map((span) => span.textContent),
  });
  await mount({
    data: {
      improvements: [
        improvement({
          items: [
            item({
              diff: {
                path: "docs/rule.md",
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
      lastApply: null,
    },
    api: {
      file: vi.fn(async () =>
        file({
          lines: [
            { kind: "ctx", lineNo: 1, text: "見出し" },
            { kind: "del", lineNo: 2, text: "在庫は出荷時に減らす。" },
            { kind: "add", lineNo: 2, text: "在庫は予約の作成時に引き当て、出荷時に減らす。" },
          ],
        }),
      ),
    },
  });

  expect({
    strong: strong(),
    del: screen.getByText("-在庫は出荷時に減らす。").textContent,
    add: screen.getByText("+在庫は出荷時に減らす。").textContent,
  }).toEqual({
    strong: { del: [], add: ["予約の作成時に引き当て、"] },
    del: "-在庫は出荷時に減らす。",
    add: "+在庫は予約の作成時に引き当て、出荷時に減らす。",
  });

  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() =>
    expect(
      screen.getByText("ファイル全体 · 3 行 (変更後のファイル。削除した行は元の位置に差し込む)"),
    ).toBeTruthy(),
  );

  expect({
    strong: strong(),
    del: screen.getByText("-在庫は出荷時に減らす。").textContent,
    add: screen.getByText("+在庫は出荷時に減らす。").textContent,
  }).toEqual({
    strong: { del: [], add: ["予約の作成時に引き当て、"] },
    del: "-在庫は出荷時に減らす。",
    add: "+在庫は予約の作成時に引き当て、出荷時に減らす。",
  });
});

it("ファイル全体を読み込めなかったときは行を残してボタンの近くに文を出し、もう一度押せる", async () => {
  const file = vi.fn(async () => {
    throw new Error("読めない");
  });
  await mount({ api: { file } });
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() => expect(screen.getByText("ファイル全体を読み込めませんでした")).toBeTruthy());
  expect(screen.getByText("古い").parentElement?.textContent).toBe("-古い行");
  expect(screen.getByRole("button", { name: "ファイル全体を見る" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() => expect(file).toHaveBeenCalledTimes(2));
});

it("ファイル全体の表示は変更の単位を閉じて開き直しても保ち、バイナリと大きすぎるファイルは文だけを出す", async () => {
  await mount({
    data: {
      improvements: [
        improvement({
          items: [item({ id: "i1", path: "a.md" }), item({ id: "i2", path: "b.md" })],
        }),
      ],
      lastApply: null,
    },
    api: {
      file: vi.fn(async (itemId: string) =>
        itemId === "i1" ? file({ binary: true, lines: [] }) : file({ tooLarge: true, lines: [] }),
      ),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() =>
    expect(screen.getByText("バイナリのためファイル全体を出しません")).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: /a\.md/ }));
  expect(screen.queryByText("バイナリのためファイル全体を出しません")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /a\.md/ }));
  await waitFor(() =>
    expect(screen.getByText("バイナリのためファイル全体を出しません")).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: /b\.md/ }));
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() =>
    expect(screen.getByText("ファイルが大きいため、ファイル全体は出しません")).toBeTruthy(),
  );
});

it("25 行を超える差分とファイル全体は先頭 10 行と残りを開くに畳み、押すと残りを出す", async () => {
  const manyLines = Array.from({ length: 30 }, (_, index) => ({
    kind: "ctx" as const,
    oldNo: index + 1,
    newNo: index + 1,
    text: `行 ${index + 1}`,
  }));
  await mount({
    data: {
      improvements: [
        improvement({
          items: [
            item({
              diff: {
                path: "docs/rule.md",
                status: "modified",
                binary: false,
                hunks: [{ oldStart: 1, oldLines: 30, newStart: 1, newLines: 30, lines: manyLines }],
              },
            }),
          ],
        }),
      ],
      lastApply: null,
    },
  });
  expect(screen.getByText(/行 10$/)).toBeTruthy();
  expect(screen.queryByText(/行 11$/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "残り 20 行を開く" }));
  expect(screen.getByText(/行 30$/)).toBeTruthy();
});

it("ファイル全体は削除したファイルの注記を変更前のファイルにする", async () => {
  await mount({
    data: {
      improvements: [
        improvement({
          items: [
            item({
              diff: { ...item().diff, status: "deleted" },
            }),
          ],
        }),
      ],
      lastApply: null,
    },
    api: {
      file: vi.fn(async () =>
        file({
          lines: [
            { kind: "del", lineNo: 1, text: "消した" },
            { kind: "del", lineNo: 2, text: "行" },
          ],
        }),
      ),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() =>
    expect(screen.getByText("ファイル全体 · 2 行 (変更前のファイル)")).toBeTruthy(),
  );
});

it("ファイル全体は 0 行なら注記だけを出し、行を出さない", async () => {
  await mount({
    data: {
      improvements: [improvement()],
      lastApply: null,
    },
    api: {
      file: vi.fn(async () => file({ lines: [] })),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() => expect(screen.getByText("ファイル全体 · 0 行")).toBeTruthy());
  expect(screen.queryByText("古い行")).toBeNull();
});

it("知らせは 3 秒ほどで消え、エラーは次に同じ操作を始めるまで残る", async () => {
  const timers: (() => void)[] = [];
  const original = window.setTimeout;
  const spy = vi.spyOn(window, "setTimeout").mockImplementation(((
    handler: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    if (delay === 3000) {
      timers.push(() => {
        if (typeof handler === "function") handler(...args);
      });
      return 1 as unknown as number;
    }
    return original(handler, delay, ...args);
  }) as typeof window.setTimeout);
  try {
    await mount({
      data: {
        improvements: [improvement({ id: "imp1" })],
        lastApply: null,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "却下する" }));
    fireEvent.change(screen.getByRole("textbox", { name: "却下の理由 (必須)" }), {
      target: { value: "いらない" },
    });
    fireEvent.click(
      within(screen.getByRole("textbox", { name: "却下の理由 (必須)" }).closest("div")!).getByRole(
        "button",
        { name: "却下する" },
      ),
    );
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("却下しました"));
    expect(timers.length).toBeGreaterThan(0);
    act(() => {
      timers[0]!();
    });
    expect(screen.queryByRole("status")).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

it("ファイル全体の表示でも 25 行を超えるファイルは先頭 10 行と残りを開くに畳み、押すと残りを出す", async () => {
  const many = Array.from({ length: 30 }, (_, index) => ({
    kind: "ctx" as const,
    lineNo: index + 1,
    text: `ファイルの行 ${index + 1}`,
  }));
  await mount({
    api: { file: vi.fn(async () => file({ lines: many })) },
  });
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() =>
    expect(
      screen.getByText("ファイル全体 · 30 行 (変更後のファイル。削除した行は元の位置に差し込む)"),
    ).toBeTruthy(),
  );
  expect(screen.getByText(/ファイルの行 10$/)).toBeTruthy();
  expect(screen.queryByText(/ファイルの行 11$/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "残り 20 行を開く" }));
  expect(screen.getByText(/ファイルの行 30$/)).toBeTruthy();
});

it("ファイル全体の読み込み中に差分だけに戻すと、後から届いた応答を捨てる", async () => {
  const pending = deferred<ImprovementFile>();
  const fileApi = vi.fn(async () => pending.promise);
  await mount({ api: { file: fileApi } });
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  expect(screen.getByText("ファイル全体を読み込んでいます…")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "差分だけに戻す" }));
  expect(screen.queryByText("ファイル全体を読み込んでいます…")).toBeNull();
  await act(async () => {
    pending.resolve(file({ lines: [{ kind: "add", lineNo: 1, text: "後から届いた行" }] }));
  });
  expect(screen.queryByText(/後から届いた行/)).toBeNull();
  expect(screen.getByRole("button", { name: "ファイル全体を見る" })).toBeTruthy();
});

it("ファイル全体の表示中に配信の更新を受けると、読み込み中になってファイル全体を求め直す", async () => {
  const fileApi = vi
    .fn()
    .mockResolvedValueOnce(file({ lines: [{ kind: "add", lineNo: 1, text: "最初の行" }] }))
    .mockResolvedValueOnce(file({ lines: [{ kind: "add", lineNo: 1, text: "更新後の行" }] }));
  const { store, setState } = await mount({ api: { file: fileApi } });
  fireEvent.click(screen.getByRole("button", { name: "ファイル全体を見る" }));
  await waitFor(() => expect(screen.getByText(/最初の行/)).toBeTruthy());
  setState({
    improvements: [improvement()],
    lastApply: null,
  });
  await act(async () => {
    await store.reloadList();
  });
  await waitFor(() => expect(fileApi).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByText(/更新後の行/)).toBeTruthy());
});

const renderBackground = (
  data: Improvement,
  options: { phone?: boolean; open?: ReadonlySet<string>; proposalNumber?: number } = {},
) =>
  render(
    <Background
      improvement={data}
      proposalNumber={options.proposalNumber ?? 1}
      phone={options.phone ?? false}
      openEvidence={options.open ?? new Set()}
      onToggleEvidence={() => {}}
    />,
  );

it("変更の背景は見出しと教訓の件数を出し、記録も直した理由も無ければ何も出さない", () => {
  const { container, rerender } = renderBackground(
    improvement({
      lessons: [lesson("l1"), lesson("l2")],
      items: [item()],
    }),
  );
  const heading = screen.getByText("変更の背景");
  expect(heading.className).toContain("text-[14px]");
  expect(heading.className).toContain("font-bold");
  const count = screen.getByText("会話から得た教訓 2 件");
  expect(count.className).toContain("text-[13px]");
  expect(count.className).toContain("text-muted");
  const note = screen.getByText("実際の変更は差分で確認できます。");
  expect(note.className).toContain("text-[13px]");
  expect(note.className).toContain("text-muted");
  expect(note.className).toContain("imp-diff-note");

  rerender(
    <Background
      improvement={improvement({ lessons: [lesson("l1")], items: [] })}
      proposalNumber={1}
      phone={false}
      openEvidence={new Set()}
      onToggleEvidence={() => {}}
    />,
  );
  expect(screen.getByText("会話から得た教訓 1 件")).toBeTruthy();
  expect(screen.queryByText("実際の変更は差分で確認できます。")).toBeNull();

  rerender(
    <Background
      improvement={improvement({
        why: "- **why の文**",
        lessons: [],
        judgments: [],
        items: [item()],
      })}
      proposalNumber={1}
      phone={false}
      openEvidence={new Set()}
      onToggleEvidence={() => {}}
    />,
  );
  expect(container.innerHTML).toBe("");

  rerender(
    <Background
      improvement={improvement({
        lessons: [],
        judgments: [],
        items: [item({ error: "衝突を直した" })],
      })}
      proposalNumber={1}
      phone={false}
      openEvidence={new Set()}
      onToggleEvidence={() => {}}
    />,
  );
  expect(screen.getByText("変更の背景")).toBeTruthy();
  expect(screen.queryByText(/会話から得た教訓/)).toBeNull();
  expect(screen.getByText("直した理由")).toBeTruthy();
  expect(screen.getByText("衝突を直した")).toBeTruthy();
});

it("変更の背景は教訓ごとに反映後の方針と当てはまる場面をこの順で全文で出し、PC とスマホで項目名の並べ方を変える", () => {
  renderBackground(
    improvement({
      lessons: [
        lesson("l1", { statement: "方針1\n続き", appliesWhen: "場面1\n続き" }),
        lesson("l2"),
      ],
      items: [item()],
    }),
  );
  const labels = screen.getAllByText("反映後の方針");
  expect(labels).toHaveLength(2);
  const firstDl = labels[0]!.parentElement!;
  expect(firstDl.className).toBe("imp-lesson imp-lesson-pc");
  expect(Array.from(firstDl.children).map((child) => child.textContent)).toEqual([
    "反映後の方針",
    "方針1\n続き",
    "当てはまる場面",
    "場面1\n続き",
  ]);
  expect(labels[0]!.className).toContain("text-[13px]");
  expect(labels[0]!.className).toContain("font-bold");
  expect(labels[0]!.className).toContain("text-accent");
  const statement = within(firstDl).getByText(/^方針1/);
  expect(statement.textContent).toBe("方針1\n続き");
  expect(statement.className).toContain("text-[15px]");
  expect(statement.className).toContain("font-bold");
  expect(statement.className).toContain("leading-6");
  expect(statement.className).toContain("whitespace-pre-wrap");
  const appliesLabel = within(firstDl).getByText("当てはまる場面");
  expect(appliesLabel.className).toContain("text-[13px]");
  expect(appliesLabel.className).toContain("font-medium");
  expect(appliesLabel.className).toContain("text-ink");
  const applies = within(firstDl).getByText(/^場面1/);
  expect(applies.textContent).toBe("場面1\n続き");
  expect(applies.className).toContain("whitespace-pre-wrap");
  const container = labels[0]!.closest(".imp-background")!;
  expect(container.className).toContain("text-[14px]");
  expect(container.className).toContain("leading-[23px]");
  expect(container.className).toContain("[overflow-wrap:anywhere]");
  expect(screen.getAllByText(/^方針/).map((node) => node.textContent)).toEqual([
    "方針1\n続き",
    "方針 l2",
  ]);

  cleanup();
  renderBackground(improvement({ lessons: [lesson("l1")], items: [item()] }), { phone: true });
  expect(screen.getByText("反映後の方針").parentElement!.className).toBe("imp-lesson");
});

it("根拠は教訓ごとに 1 件ずつ数え、題名が無ければ題名なしと出し、根拠が 0 件の教訓には開閉ボタンを出さない", () => {
  const data = improvement({
    lessons: [
      lesson("l1", {
        evidence: [
          evidence("e1", "在庫の会話", "要点1"),
          { ...evidence("e2", null, "要点2"), conversationId: "conv-e1" },
        ],
      }),
      lesson("l2", { evidence: [] }),
    ],
    items: [item()],
  });
  const { rerender } = renderBackground(data);
  const button = screen.getByRole("button", {
    name: "根拠 2 件を見る、改善案 1 件目、索引の確認を足す、教訓 1 件目",
  });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(button.className).toContain("w-full");
  expect(button.className).toContain("min-h-8");
  expect(button.textContent).toContain("根拠 2 件を見る");
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.queryByText("要点1")).toBeNull();
  expect(screen.queryByText("要点2")).toBeNull();

  rerender(
    <Background
      improvement={data}
      proposalNumber={1}
      phone={false}
      openEvidence={new Set([evidenceKey("imp1", "l1")])}
      onToggleEvidence={() => {}}
    />,
  );
  const closeButton = screen.getByRole("button", {
    name: "根拠 2 件を閉じる、改善案 1 件目、索引の確認を足す、教訓 1 件目",
  });
  expect(closeButton.getAttribute("aria-expanded")).toBe("true");
  const notes = screen.getAllByText(/^要点/).map((node) => node.textContent);
  expect(notes).toEqual(["要点1", "要点2"]);
  expect(screen.getByText("会話「在庫の会話」")).toBeTruthy();
  expect(screen.getByText("会話「題名なし」")).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);

  cleanup();
  renderBackground(data, {
    phone: true,
    open: new Set([evidenceKey("imp1", "l1")]),
  });
  expect(
    screen.getByRole("button", {
      name: "根拠 2 件を閉じる、改善案 1 件目、索引の確認を足す、教訓 1 件目",
    }).className,
  ).toContain("min-h-11");
});

it("改善案を作る基準の案では却下した案の題と理由を新しい順に読み、直した理由を同じ文 1 回だけ末尾に出す", () => {
  renderBackground(
    improvement({
      source: "criteria",
      lessons: [lesson("l1", { evidence: [evidence("e1", "会話", "要点")] })],
      judgments: [
        { improvementId: "j1", title: "却下した案 1", reason: "理由 1", rejectedAt: 2 },
        { improvementId: "j2", title: "却下した案 2", reason: "理由 2", rejectedAt: 1 },
      ],
      items: [
        item({ id: "i1", path: "docs/a.md", error: "直した理由 A" }),
        item({ id: "i2", path: "docs/b.md", error: null }),
        item({ id: "i3", path: "docs/c.md", error: "  " }),
        item({ id: "i4", path: "docs/d.md", error: "直した理由 B" }),
        item({ id: "i5", path: "docs/e.md", error: "直した理由 A" }),
      ],
    }),
  );
  expect(screen.getByText("却下の理由 2 件")).toBeTruthy();
  expect(screen.queryByText("実際の変更は差分で確認できます。")).toBeNull();
  expect(screen.queryByRole("button", { name: /根拠/ })).toBeNull();
  const titles = screen.getAllByText(/^却下した案/).map((node) => node.textContent);
  expect(titles).toEqual(["却下した案 1", "却下した案 2"]);
  expect(screen.getByText("却下した案 1").className).toContain("font-bold");
  const reasons = screen.getAllByText(/^直した理由 [AB]$/).map((node) => node.textContent);
  expect(reasons).toEqual(["直した理由 A", "直した理由 B"]);
  expect(
    screen.getByText("理由 2").compareDocumentPosition(screen.getByText("直した理由")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
});
