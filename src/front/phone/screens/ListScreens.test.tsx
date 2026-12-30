import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ProgressResponse } from "../../../shared/progress/schema";
import { replayTimeline } from "../../../shared/progress/timeline-replay";
import type { ProgressApi } from "../../lib/conversation/work-monitor";
import type { Event } from "../../lib/conversation/types";
import { fullMotion, type MotionPreference, type Schedule } from "../../components/working-line";
import { appServices, openPhone } from "../app.test-support";
import { InboxApiError } from "../../lib/inbox-store";
import { board, card, inboxFixture } from "../../lib/inbox.test-support";
import { createMemoryNavigation } from "../phone.test-support";
import { createHistoryNavigation } from "../routes";
import { createSectionStore, type SectionStore } from "../section-store";
import {
  InboxScreen,
  ProjectScreen,
  ProjectsScreen,
  SearchScreen,
  inboxSections,
} from "./ListScreens";

afterEach(() => cleanup());

function textWithoutIcons(element: Element | null | undefined) {
  if (!element) return null;
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll(".nf").forEach((icon) => icon.remove());
  return clone.textContent;
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

type MountOptions = {
  sections?: SectionStore;
  expandClosed?: () => Promise<void>;
  motion?: MotionPreference;
  schedule?: Schedule;
};

const noSchedule: Schedule = () => () => {};

async function mountInbox(
  fixture: ReturnType<typeof inboxFixture>,
  progress?: ProgressApi,
  options: MountOptions = {},
) {
  const navigation = createMemoryNavigation("/");
  await act(async () => {
    render(
      <InboxScreen
        inbox={fixture.store}
        navigation={navigation}
        progress={progress}
        sectionStore={options.sections ?? createSectionStore(memoryStorage())}
        expandClosed={options.expandClosed ?? (() => fixture.store.expandClosed())}
        motion={options.motion ?? fullMotion}
        schedule={options.schedule ?? noSchedule}
      />,
    );
  });
  return navigation;
}

it("（US-028）スマホで一覧を開くと、要対応・進行中・マージ承認・完了のセクションに分けて行が並ぶ", async () => {
  await mountInbox(
    inboxFixture(
      board({
        urgent: [
          card({
            id: "c2",
            key: "conversation:c2",
            title: "指示を待つ",
            sign: "instruction",
            section: "instruction",
            reason: "turn_ended",
            status: "終わりました",
            unread: false,
          }),
          card({ id: "c1", key: "conversation:c1", title: "期限を決める" }),
        ],
        implement: [implementing("w1", { key: "conversation:w1", title: "作業の行" })],
        merge: [mergeCard("m1", { title: "マージの行" })],
        done: [
          doneCard("d1", {
            title: "完了の行",
            stageLabel: "完了",
            stageChangedAt: 90000,
            workDurationMs: 120000,
          }),
        ],
        reply: [
          card({ id: "c3", key: "conversation:c3", section: null, reason: null, sign: "waiting" }),
        ],
      }),
    ),
  );

  expect(
    screen.getAllByRole("region").map((section) => ({
      name: section.getAttribute("aria-label"),
      heading: textWithoutIcons(within(section).queryByRole("heading")),
      rows: within(section)
        .queryAllByRole("link")
        .map((row) => row.textContent),
      empty: within(section).queryByRole("note")?.textContent ?? null,
    })),
  ).toEqual([
    {
      name: "要対応",
      heading: "要対応2",
      rows: [
        "›指示を待つ1分前終わりましたshop-api",
        "?期限を決める1分前質問 1 件: 期限は?shop-api",
      ],
      empty: null,
    },
    {
      name: "進行中",
      heading: "進行中1作業 1",
      rows: ["作業の行更新 1分前実装 2分shop-api"],
      empty: null,
    },
    {
      name: "マージ承認",
      heading: "マージ承認1",
      rows: ["マージの行1分前マージ承認 2分shop-api"],
      empty: null,
    },
    {
      name: "完了",
      heading: "完了1",
      rows: ["完了の行完了 作業 2分shop-api"],
      empty: null,
    },
  ]);
});

it("（US-028）スマホの一覧の要対応の行は、最後の更新の時刻が 0 のとき経過の代わりに記録なしと書き、読み上げの名前にも記録なしを含める", async () => {
  await mountInbox(
    inboxFixture(
      board({
        urgent: [
          card({
            id: "empty",
            key: "conversation:empty",
            title: "記録の無い会話",
            lastActivityAt: 0,
          }),
        ],
      }),
    ),
  );
  const link = await screen.findByRole("link", {
    name: "未読記録の無い会話記録なし質問 1 件: 期限は?shop-api",
  });
  expect(textWithoutIcons(link)).toBe("?記録の無い会話記録なし質問 1 件: 期限は?shop-api");
});

it("（US-028）スマホの検索の結果の行は、最後の更新の時刻が 0 のとき経過の代わりに記録なしと書き、読み上げの名前にも記録なしを含める", async () => {
  const navigation = createMemoryNavigation("/search?q=在庫");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SearchScreen
          query="在庫"
          search={async () => ({
            results: [
              {
                type: "conversation",
                projectId: "p",
                kind: "chat",
                id: "empty",
                title: "在庫 記録の無い会話",
                runState: "idle",
                stage: "reply",
                lastActivityAt: 0,
              },
            ],
          })}
          preview={searchPreview("empty")}
          inbox={inboxFixture().store}
          navigation={navigation}
          now={() => 120000}
        />
      </SWRConfig>,
    );
  });
  const link = await screen.findByRole("link", {
    name: "在庫 記録の無い会話記録なし会話shop-api",
  });
  expect(textWithoutIcons(link)).toBe("在庫 記録の無い会話記録なし会話shop-api");
});

it("（US-028）スマホで判断待ちの会話の行を押すと、その会話を未読の先頭から開く URL へ移る", async () => {
  const navigation = await mountInbox(inboxFixture());

  fireEvent.click(screen.getByRole("link", { name: /期限は\?/ }));

  expect(navigation.current()).toBe("/conversations/c");
});

const implementing = (id: string, patch: Parameters<typeof card>[0]) =>
  card({
    id,
    key: `issue:${id}`,
    title: `#${id}`,
    sign: "working",
    section: "working",
    reason: "working",
    status: "",
    unread: false,
    workTime: { workTimeMs: 120_000, growingSince: null },
    activity: {
      stage: "implement",
      stageLabel: "実装",
      lastAction: "Bash(npm test)",
      lastActionAt: 0,
    },
    ...patch,
  });

const mergeCard = (id: string, patch: Parameters<typeof card>[0] = {}) =>
  card({
    id,
    key: `conversation:${id}`,
    title: `マージ ${id}`,
    sign: "waiting",
    section: null,
    reason: null,
    status: "",
    stage: null,
    stageLabel: "マージ承認",
    stageChangedAt: 0,
    workTime: { workTimeMs: 120_000, growingSince: null },
    unread: false,
    ...patch,
  });

const doneCard = (id: string, patch: Parameters<typeof card>[0] = {}) =>
  card({
    id,
    key: `conversation:${id}`,
    title: `完了 ${id}`,
    sign: "done",
    section: null,
    reason: null,
    status: "",
    stage: null,
    stageLabel: null,
    stageChangedAt: null,
    workDurationMs: null,
    pullRequests: null,
    unread: false,
    ...patch,
  });

const sortableCards = () =>
  board({
    urgent: [
      card({ id: "d2", key: "conversation:d2", title: "古い判断待ち", lastActivityAt: 60000 }),
      card({
        id: "d1",
        key: "conversation:d1",
        title: "新しい判断待ち",
        lastActivityAt: 90000,
      }),
      card({
        id: "i2",
        key: "conversation:i2",
        title: "古い指示待ち",
        sign: "instruction",
        section: "instruction",
        reason: "turn_ended",
        status: "終わりました",
        unread: false,
        lastActivityAt: 60000,
      }),
      card({
        id: "i1",
        key: "conversation:i1",
        title: "新しい指示待ち",
        sign: "instruction",
        section: "instruction",
        reason: "turn_ended",
        status: "終わりました",
        unread: false,
        lastActivityAt: 90000,
      }),
    ],
    implement: [
      implementing("w1", {
        key: "conversation:w1",
        title: "先に作った作業",
        lastActivityAt: 90000,
      }),
      implementing("w2", {
        key: "conversation:w2",
        title: "後に作った作業",
        lastActivityAt: 60000,
      }),
    ],
  });

it("（US-028）スマホの一覧とプロジェクトの画面で、要対応のセクションの中は最後の更新が新しい順に並び、進行中のセクションの中は会話を作った時刻が新しい順に並ぶ", async () => {
  const sections = () =>
    screen.getAllByRole("region").map((section) => ({
      name: section.getAttribute("aria-label"),
      heading: textWithoutIcons(within(section).getByRole("heading")),
      rows: within(section)
        .queryAllByRole("link")
        .map((row) => row.textContent),
    }));
  const expected = (project: string) => [
    {
      name: "要対応",
      heading: "要対応4",
      rows: [
        `›新しい指示待ち30秒前終わりました${project}`,
        `?新しい判断待ち30秒前質問 1 件: 期限は?${project}`,
        `›古い指示待ち1分前終わりました${project}`,
        `?古い判断待ち1分前質問 1 件: 期限は?${project}`,
      ],
    },
    {
      name: "進行中",
      heading: "進行中2作業 2",
      rows: [
        `後に作った作業更新 1分前実装 2分${project}`,
        `先に作った作業更新 30秒前実装 2分${project}`,
      ],
    },
  ];
  await mountInbox(inboxFixture(sortableCards()));
  expect(sections()).toEqual(expected("shop-api"));
  cleanup();
  await mountProject(inboxFixture(sortableCards()));
  expect(sections()).toEqual(expected(""));
});

it("（US-028）スマホの一覧では実装中の計画の割合と経過を状況の下に出す。裏の作業の待機中もタスクを開ける", async () => {
  const tree = { progress: 53.846, tree: { task: "レビューと修正", startedAt: 0 } };
  await mountInbox(
    inboxFixture(
      board({
        implement: [
          implementing("i1", { ...tree, threadAnswers: 1 }),
          implementing("i2", {}),
          implementing("i4", {
            ...tree,
            progress: 25,
            reason: "background_waiting",
            status: "裏の作業を待っています: サブエージェント 1 体",
          }),
        ],
      }),
    ),
    async () => plan("結果を確認する"),
  );

  const working = within(screen.getByRole("region", { name: "進行中" }));
  expect({
    heading: textWithoutIcons(working.getByRole("heading")),
    rows: working.getAllByRole("link").map((row) => row.textContent),
    progress: working.getAllByRole("button", { name: /のタスク/ }).map((button) => {
      const bar = within(button).getByRole("progressbar");
      return {
        label: button.getAttribute("aria-label"),
        text: button.textContent,
        value: bar.getAttribute("aria-valuenow"),
        width: bar.querySelector("span")?.style.width,
      };
    }),
  }).toEqual({
    heading: "進行中3作業 3",
    rows: [
      "#i4更新 1分前実装 レビューと修正shop-api",
      "#i2更新 1分前実装 2分shop-api",
      "#i1更新 1分前スレッドの回答 1 件実装 レビューと修正shop-api",
    ],
    progress: [
      {
        label: "#i4のタスク、計画全体 25%、2分経過",
        text: "25%2分経過タスク\uEAB4",
        value: "25",
        width: "25%",
      },
      {
        label: "#i1のタスク、計画全体 54%、2分経過",
        text: "54%2分経過タスク\uEAB4",
        value: "54",
        width: "54%",
      },
    ],
  });
  fireEvent.click(working.getByRole("button", { name: /#i4のタスク/ }));
  expect((await working.findByRole("list", { name: "#i4のタスク" })).textContent).toBe(
    "◐結果を確認する進行中50%",
  );
  const opened = working.getByRole("button", {
    name: "#i4のタスク、計画全体 50%、1分経過、閉じる",
    expanded: true,
  });
  const bar = within(opened).getByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("50");
  expect(bar.querySelector("span")?.style.width).toBe("50%");
});

it("設計中は工程と作業時間の後に最後の作業を出す", async () => {
  const stage = {
    stage: "design",
    stageLabel: "設計",
    lastAction: "Read(plan.md)",
    lastActionAt: 0,
  } as const;
  await mountInbox(
    inboxFixture(
      board({
        design: [
          implementing("2", {
            activity: stage,
            workTime: { workTimeMs: 120_000, growingSince: null },
            threadAnswers: 1,
          }),
          implementing("1", {
            activity: stage,
            workTime: { workTimeMs: 120_000, growingSince: null },
          }),
        ],
      }),
    ),
  );
  const working = within(screen.getByRole("region", { name: "進行中" }));
  expect(working.getAllByRole("link").map((row) => row.textContent)).toEqual([
    "#2更新 1分前スレッドの回答 1 件設計 2分 · Read(plan.md)shop-api",
    "#1更新 1分前設計 2分 · Read(plan.md)shop-api",
  ]);
  expect(working.queryAllByRole("button", { name: /のタスク/ })).toEqual([]);
});

const chat = implementing("1", {
  key: "conversation:1",
  title: "注文",
  progress: 0,
  tree: { task: "調査する", startedAt: null },
});

function plan(title: string): ProgressResponse {
  return {
    conversationId: "c",
    activity: null,
    readError: null,
    timeline: replayTimeline({
      journal: [
        { at: 60000, toolUseId: "tool", ops: [{ op: "add", id: "root", title, done: [1, 2] }] },
      ],
    }),
  };
}

it("（US-028）一覧では開いた計画の割合・経過と最初の進行中の末端タスクに揃え、既定の木の子を順に並べる", async () => {
  const fixture = inboxFixture(board({ implement: [chat] }));
  const { services } = appServices("/", { inbox: fixture.store });
  services.conversations.progress = async () => ({
    conversationId: "1",
    activity: null,
    readError: null,
    timeline: replayTimeline({
      journal: [
        {
          at: 60000,
          toolUseId: "tasks",
          ops: [
            { op: "add", id: "csv", title: "CSV" },
            { op: "add", id: "repro", parent: "csv", title: "再現する", status: "completed" },
            { op: "add", id: "fix", parent: "csv", title: "実装する" },
            { op: "add", id: "encoding", parent: "fix", title: "判定を直す", done: [1, 2] },
            { op: "add", id: "test", parent: "fix", title: "確認する", status: "in_progress" },
            { op: "add", id: "pr", parent: "csv", title: "承認を待つ", status: "blocked" },
            { op: "add", id: "merge", parent: "csv", title: "取り込む" },
            { op: "add", id: "other", title: "別の計画" },
          ],
        },
      ],
    }),
  });
  await openPhone(services);
  const working = within(screen.getByRole("region", { name: "進行中" }));
  fireEvent.click(working.getByRole("button", { name: /注文のタスク/ }));
  const tasks = await working.findByRole("list");
  expect(
    within(tasks)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "●再現する完了100%",
    "◐実装する進行中25%",
    "◐判定を直す進行中50%",
    "◐確認する進行中0%",
    "✕承認を待つ停止0%",
    "○取り込む未着手0%",
  ]);
  expect(working.getByRole("link").textContent).toBe("注文更新 1分前実装 判定を直すshop-api");
  expect(working.getByRole("button", { name: /注文のタスク/, expanded: true }).textContent).toBe(
    "31%1分経過閉じる\uEAB7",
  );
  fireEvent.click(working.getByRole("button", { name: /注文のタスク/ }));
  expect(working.getByRole("button", { name: /注文のタスク/ }).textContent).toBe("0%タスク\uEAB4");
});

it("開いた一覧は30秒の時計の更新ではタスクを読まず、同じ進捗率の新しい一覧が届くと入れ替わったタスクを出す", async () => {
  vi.useFakeTimers();
  try {
    const fixture = inboxFixture(board({ implement: [chat] }));
    const { services } = appServices("/", { inbox: fixture.store });
    const progress = vi
      .fn<ProgressApi>()
      .mockResolvedValueOnce(plan("調査する"))
      .mockResolvedValue(plan("更新する"));
    services.conversations.progress = progress;
    await openPhone(services);
    const working = within(screen.getByRole("region", { name: "進行中" }));
    await act(async () => {
      fireEvent.click(working.getByRole("button", { name: /注文のタスク/ }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(working.getByRole("list").textContent).toBe("◐調査する進行中50%");
    expect(progress).toHaveBeenCalledTimes(1);
    fixture.api.inbox.mockResolvedValueOnce(board({ implement: [chat] }));
    await act(() => fixture.store.inbox.refresh());
    expect(working.getByRole("list").textContent).toBe("◐更新する進行中50%");
    expect(progress).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it("5 秒ごとの読み直しでは、開いた行の進捗の割合か進行中のタスクが前と変わったときだけタスクを読み直す", async () => {
  vi.useFakeTimers();
  try {
    const visible = { visible: () => true, subscribe: () => () => {} };
    const fixture = inboxFixture(board({ implement: [chat] }), visible);
    const { services } = appServices("/", { inbox: fixture.store });
    const progress = vi.fn<ProgressApi>().mockResolvedValue(plan("調査する"));
    services.conversations.progress = progress;
    await openPhone(services);
    const working = within(screen.getByRole("region", { name: "進行中" }));
    await act(async () => {
      fireEvent.click(working.getByRole("button", { name: /注文のタスク/ }));
    });
    const polled = async (next: typeof chat) => {
      fixture.api.inbox.mockResolvedValueOnce(board({ implement: [next] }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      return progress.mock.calls.length;
    };

    expect([
      await polled(chat),
      await polled({ ...chat, progress: 25 }),
      await polled({ ...chat, progress: 25, tree: { task: "直す", startedAt: null } }),
    ]).toEqual([1, 2, 3]);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

async function mountProject(fixture: ReturnType<typeof inboxFixture>, options: MountOptions = {}) {
  await act(async () => {
    render(
      <ProjectScreen
        inbox={fixture.store}
        id="p"
        navigation={createMemoryNavigation("/projects/p")}
        sectionStore={options.sections ?? createSectionStore(memoryStorage())}
        expandClosed={options.expandClosed ?? (() => fixture.store.expandClosed("p"))}
        motion={options.motion ?? fullMotion}
        schedule={options.schedule ?? noSchedule}
      />,
    );
  });
}

it("見つからないプロジェクトの画面は、「開いた対象が見つかりません。一覧から選び直してください」を出す", async () => {
  const fixture = inboxFixture();
  fixture.api.inbox.mockRejectedValue(
    new InboxApiError("not_found", "プロジェクトが見つかりません。読み直してください。", 404),
  );

  await mountProject(fixture);

  expect(screen.getByText(/見つかりません/).textContent).toBe(
    "開いた対象が見つかりません。一覧から選び直してください",
  );
});

const searchPreview =
  (id: string, events: Event[] = []) =>
  async () => ({
    id,
    cwd: "/project",
    events,
  });

it("検索の結果のスレッドの行を押すと、元の会話の URL にスレッドを付けて開く", async () => {
  const navigation = createMemoryNavigation("/search?q=t");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SearchScreen
          query="t"
          search={async () => ({
            results: [
              {
                type: "conversation",
                projectId: "p",
                kind: "thread",
                parentId: "c1",
                id: "t1",
                title: "期限",
                runState: "idle",
                closedAt: null,
                lastActivityAt: 60000,
              },
            ],
          })}
          preview={searchPreview("t1")}
          inbox={inboxFixture().store}
          navigation={navigation}
          now={() => 120000}
        />
      </SWRConfig>,
    );
  });

  fireEvent.click(await screen.findByRole("link", { name: /スレッド: 期限/ }));

  expect(navigation.current()).toBe("/conversations/c1?thread=t1");
});

it("検索の語が空なら「会話の題名や本文から探します」を出す", async () => {
  const navigation = createMemoryNavigation("/search");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SearchScreen
          query=""
          search={async () => ({ results: [] })}
          preview={searchPreview("c1")}
          inbox={inboxFixture().store}
          navigation={navigation}
          now={() => 120000}
        />
      </SWRConfig>,
    );
  });
  expect(screen.getByText("会話の題名や本文から探します")).toBeVisible();
});

it("（US-103）スマホの検索の結果の行で、終了していない会話に結び付いた有効な定期タスクがあるときだけ題名の行の右 (経過の左) に時計を出す", async () => {
  const navigation = createMemoryNavigation("/search?q=在庫");
  const base = {
    type: "conversation" as const,
    projectId: "p",
    kind: "chat" as const,
    runState: "idle" as const,
    lastActivityAt: 60000,
  };
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SearchScreen
          query="在庫"
          search={async () => ({
            results: [
              {
                ...base,
                id: "open",
                title: "在庫 開いた会話",
                stage: "reply" as const,
                scheduleTaskCount: 2,
              },
              {
                ...base,
                id: "one",
                title: "在庫 1 件の会話",
                stage: "reply" as const,
                scheduleTaskCount: 1,
              },
              {
                ...base,
                id: "plain",
                title: "在庫 印の無い会話",
                stage: "reply" as const,
                scheduleTaskCount: 0,
              },
              {
                ...base,
                id: "closed",
                title: "在庫 終了した会話",
                stage: "done" as const,
                scheduleTaskCount: 2,
              },
              {
                ...base,
                id: "thread",
                kind: "thread",
                parentId: "open",
                closedAt: 100,
                title: "在庫 スレッドの会話",
                scheduleTaskCount: 2,
              },
            ],
          })}
          preview={searchPreview("open")}
          inbox={inboxFixture().store}
          navigation={navigation}
          now={() => 120000}
        />
      </SWRConfig>,
    );
  });
  const mark = (title: string, count = 2) => {
    const link = screen.getByRole("link", { name: new RegExp(title) });
    const icon = within(link).queryByRole("img", { name: `定期タスク ${count} 件` });
    if (!icon) return null;
    const titleLine = link.firstElementChild!;
    const glyph = icon.querySelector<HTMLElement>(".nf")!;
    return {
      glyph: glyph.textContent,
      size: glyph.style.fontSize,
      children: [...titleLine.children].map((child) =>
        child === icon ? "mark" : child.textContent,
      ),
    };
  };
  expect({
    open: mark("在庫 開いた会話"),
    one: mark("在庫 1 件の会話", 1),
    plain: mark("在庫 印の無い会話"),
    ended: mark("在庫 終了した会話"),
    thread: mark("在庫 スレッドの会話"),
  }).toEqual({
    open: { glyph: "", size: "13px", children: ["在庫 開いた会話", "mark", "1分前"] },
    one: { glyph: "", size: "13px", children: ["在庫 1 件の会話", "mark", "1分前"] },
    plain: null,
    ended: null,
    thread: null,
  });
});

const searchResults = [
  {
    type: "conversation" as const,
    projectId: "p",
    kind: "chat" as const,
    id: "c1",
    title: "在庫の相談",
    runState: "idle" as const,
    stage: "reply" as const,
    lastActivityAt: 60000,
  },
];

const previewEvents: Event[] = [
  {
    seq: 1,
    createdAt: 1000,
    type: "user_message",
    payload: { text: "在庫を確認したい", images: [], origin: "developer" },
  },
  {
    seq: 2,
    createdAt: 2000,
    type: "assistant_text",
    payload: { text: "在庫を確認しました", parent_tool_use_id: null },
  },
  {
    seq: 3,
    createdAt: 3000,
    type: "question",
    payload: {
      request_id: "q1",
      questions: [
        {
          question: "在庫の上限は?",
          header: "",
          multi_select: false,
          options: [{ label: "在庫を残す", description: "" }],
        },
      ],
    },
  },
  {
    seq: 4,
    createdAt: 4000,
    type: "answer",
    payload: {
      request_id: "q1",
      answers: { "0": { choices: ["在庫を残す"], text: "在庫を増やす" } },
      as_message: false,
    },
  },
  {
    seq: 5,
    createdAt: 5000,
    type: "user_message",
    payload: { text: "在庫を消して", images: [], origin: "developer" },
  },
  {
    seq: 6,
    createdAt: 6000,
    type: "retracted",
    payload: { seq: 5, client_id: "x" },
  },
];

it("検索の結果の行の「プレビュー」を押すと、画面下のシートで履歴を読み、一致した単語をハイライトして最初の一致へ移り、「開く」で会話を開く", async () => {
  const navigation = createMemoryNavigation("/search?q=在庫");
  const scrollIntoView = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: scrollIntoView,
  });
  try {
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <SearchScreen
            query="在庫"
            search={async () => ({ results: searchResults })}
            preview={searchPreview("c1", previewEvents)}
            inbox={inboxFixture().store}
            navigation={navigation}
            now={() => 120000}
          />
        </SWRConfig>,
      );
    });
    const row = await screen.findByRole("link", { name: /在庫の相談/ });
    expect([...row.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["在庫"]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "プレビュー" }));
    });
    expect(navigation.current()).toBe("/search?q=%E5%9C%A8%E5%BA%AB");
    const sheet = await screen.findByRole("dialog", { name: "在庫の相談" });
    await within(sheet).findByText("回答済み");
    expect(sheet.textContent).toContain("在庫を確認したい");
    expect(sheet.textContent).toContain("在庫を確認しました");
    expect(sheet.textContent).toContain("在庫の上限は?");
    expect(sheet.textContent).toContain("在庫を残す");
    expect(sheet.textContent).toContain("在庫を増やす");
    expect(sheet.textContent).not.toContain("在庫を消して");
    expect([...sheet.querySelectorAll("mark")].length).toBeGreaterThan(0);
    expect([...sheet.querySelectorAll("mark")].every((mark) => mark.textContent === "在庫")).toBe(
      true,
    );
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect((scrollIntoView.mock.contexts[0] as HTMLElement | undefined)?.textContent).toBe("在庫");
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "開く" }));
    });
    expect(navigation.current()).toBe("/conversations/c1");
    expect(screen.queryByRole("dialog", { name: "在庫の相談" })).toBeNull();
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  }
});

it("検索の結果の行をタップすると、シートを開かずに会話を開く", async () => {
  const navigation = createMemoryNavigation("/search?q=在庫");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SearchScreen
          query="在庫"
          search={async () => ({ results: searchResults })}
          preview={searchPreview("c1", previewEvents)}
          inbox={inboxFixture().store}
          navigation={navigation}
          now={() => 120000}
        />
      </SWRConfig>,
    );
  });
  fireEvent.click(await screen.findByRole("link", { name: /在庫の相談/ }));
  expect(navigation.current()).toBe("/conversations/c1");
  expect(screen.queryByRole("dialog", { name: "在庫の相談" })).toBeNull();
});

it("検索のプレビューの質問と選択肢に相対パスの画像があると、会話の ID で解決した画像を出す", async () => {
  const navigation = createMemoryNavigation("/search?q=在庫");
  const events: Event[] = [
    {
      seq: 1,
      createdAt: 1000,
      type: "question",
      payload: {
        request_id: "q1",
        source: "ask_developer",
        questions: [
          {
            question: "在庫の上限は?",
            header: "",
            multi_select: false,
            images: ["screens/question.png"],
            options: [{ label: "在庫を残す", description: "", images: ["screens/option.png"] }],
          },
        ],
      },
    },
  ];
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SearchScreen
          query="在庫"
          search={async () => ({ results: searchResults })}
          preview={searchPreview("c1", events)}
          inbox={inboxFixture().store}
          navigation={navigation}
          now={() => 120000}
        />
      </SWRConfig>,
    );
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "プレビュー" }));
  });
  const sheet = await screen.findByRole("dialog", { name: "在庫の相談" });
  const questionImage = await within(sheet).findByRole("img", { name: "質問の画像 1 / 1" });
  expect(questionImage.getAttribute("src")).toBe(
    "/api/conversations/c1/files/image?path=screens%2Fquestion.png",
  );
  const optionImage = within(sheet).getByRole("img", { name: "案 A の画像 1 / 1" });
  expect(optionImage.getAttribute("src")).toBe(
    "/api/conversations/c1/files/image?path=screens%2Foption.png",
  );
});

it("検索のプレビューのシートで記録が 0 件なら「表示できる発言はありません」を出し、読めなければ再試行できる", async () => {
  const navigation = createMemoryNavigation("/search?q=在庫");
  let calls = 0;
  const preview = vi.fn(async () => {
    calls++;
    if (calls === 1) throw new Error("offline");
    return { id: "c1", cwd: "/project", events: [] };
  });
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SearchScreen
          query="在庫"
          search={async () => ({ results: searchResults })}
          preview={preview}
          inbox={inboxFixture().store}
          navigation={navigation}
          now={() => 120000}
        />
      </SWRConfig>,
    );
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "プレビュー" }));
  });
  const sheet = await screen.findByRole("dialog", { name: "在庫の相談" });
  expect(await within(sheet).findByText("会話の履歴を取得できませんでした")).toBeVisible();
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "再試行" }));
  });
  expect(await within(sheet).findByText("表示できる発言はありません")).toBeVisible();
  expect(preview).toHaveBeenCalledTimes(2);
});

it("（US-028）スマホの一覧で、要対応の行の題名の前に判断待ちは ?、指示待ちは › の記号が付く", async () => {
  await mountInbox(
    inboxFixture(
      board({
        urgent: [
          card({ id: "d", key: "conversation:d", title: "判断の行", lastActivityAt: 90000 }),
          card({
            id: "i",
            key: "conversation:i",
            title: "指示の行",
            sign: "instruction",
            section: "instruction",
            reason: "turn_ended",
            status: "終わりました",
            unread: false,
          }),
        ],
      }),
    ),
  );
  const [decision, instruction] = within(
    screen.getByRole("region", { name: "要対応" }),
  ).getAllByRole("link");
  const marks = (row: HTMLElement) => {
    const sign = row.querySelector(".phone-sign");
    return {
      mark: sign?.textContent,
      signTone: sign?.className.includes("text-wait")
        ? "wait"
        : sign?.className.includes("text-accent")
          ? "accent"
          : null,
      startsWithMark: row.textContent?.startsWith(sign?.textContent ?? ""),
      statusTone: row.querySelector(".phone-status")?.innerHTML.includes("text-wait")
        ? "wait"
        : row.querySelector(".phone-status")?.innerHTML.includes("text-ink")
          ? "ink"
          : null,
    };
  };
  expect({ decision: marks(decision!), instruction: marks(instruction!) }).toEqual({
    decision: { mark: "?", signTone: "wait", startsWithMark: true, statusTone: "wait" },
    instruction: { mark: "›", signTone: "accent", startsWithMark: true, statusTone: "ink" },
  });
});

it("（US-028）スマホの一覧で、指示待ちの行に PR の段階があるときは、PR の段階を状況の欄に出し、PC の状況の文をその下の薄い行に出す", async () => {
  await mountInbox(
    inboxFixture(
      board({
        urgent: [
          card({
            id: "d",
            key: "conversation:d",
            title: "判断の行",
            pullRequests: "PR #9 · 確認中",
            lastActivityAt: 90000,
          }),
          card({
            id: "i",
            key: "conversation:i",
            title: "PR を直す",
            sign: "instruction",
            section: "instruction",
            reason: "turn_ended",
            status: "終わりました",
            pullRequests: "PR #142 · CI の失敗",
            unread: false,
          }),
        ],
      }),
    ),
  );
  const [decision, instruction] = within(
    screen.getByRole("region", { name: "要対応" }),
  ).getAllByRole("link");
  const parts = (row: HTMLElement) => {
    const status = row.querySelector(".phone-status")!;
    const secondary = row.querySelector(".phone-secondary");
    return {
      status: status.textContent,
      statusTone: status.innerHTML.includes("text-wait") ? "wait" : null,
      secondary: secondary?.textContent ?? null,
      secondaryStyle: secondary
        ? {
            small: secondary.className.includes("text-[12px]"),
            muted: secondary.className.includes("text-muted"),
            truncate: secondary.className.includes("truncate"),
          }
        : null,
      below:
        secondary !== null &&
        (status.compareDocumentPosition(secondary) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    };
  };
  expect({ decision: parts(decision!), instruction: parts(instruction!) }).toEqual({
    decision: {
      status: "質問 1 件: 期限は?",
      statusTone: "wait",
      secondary: "PR #9 · 確認中",
      secondaryStyle: { small: true, muted: true, truncate: true },
      below: true,
    },
    instruction: {
      status: "PR #142 · CI の失敗",
      statusTone: "wait",
      secondary: "終わりました",
      secondaryStyle: { small: true, muted: true, truncate: true },
      below: true,
    },
  });
});

it("（US-028）スマホの一覧の進行中の見出しに、作業中の行数と PR 待ちの行数が出て、PR 待ちの行の状況の先頭に ○ が付く", async () => {
  const prWait = card({
    id: "p",
    key: "conversation:p",
    title: "PR を待つ",
    sign: "waiting",
    section: "working",
    reason: "pr_waiting",
    status: "PR #131 · CI の実行中",
    pullRequests: "PR #131 · CI の実行中",
    unread: false,
  });
  await mountInbox(
    inboxFixture(
      board({
        implement: [
          implementing("w", { title: "作業の行", pullRequests: "PR #7 · レビュー依頼中" }),
        ],
        pr: [prWait],
      }),
    ),
  );
  const working = within(screen.getByRole("region", { name: "進行中" }));
  const rowOf = (title: string) =>
    working
      .getAllByRole("link")
      .find((row) => row.querySelector(".phone-subject")?.textContent === title)!;
  const prRow = rowOf("PR を待つ");
  const status = prRow.querySelector(".phone-status")!;
  const withPr = {
    heading: textWithoutIcons(working.getByRole("heading")),
    prRow: {
      status: status.textContent,
      muted: status.innerHTML.includes("text-muted"),
      text: prRow.textContent,
    },
    workingRowPr: rowOf("作業の行").querySelector(".phone-secondary")?.textContent,
  };
  cleanup();
  await mountInbox(inboxFixture(board({ pr: [prWait] })));
  const prOnly = textWithoutIcons(
    within(screen.getByRole("region", { name: "進行中" })).getByRole("heading"),
  );

  expect({ withPr, prOnly }).toEqual({
    withPr: {
      heading: "進行中2作業 1・PR 待ち 1",
      prRow: {
        status: "○ PR #131 · CI の実行中",
        muted: true,
        text: "PR を待つ1分前○ PR #131 · CI の実行中shop-api",
      },
      workingRowPr: "PR #7 · レビュー依頼中",
    },
    prOnly: "進行中1PR 待ち 1",
  });
});

it("（US-028）スマホの一覧で、要対応が空のときは見出しを出さずに「要対応はありません」を 1 行出し、進行中・マージ承認・完了が空のときは見出しを出さない", async () => {
  await mountInbox(inboxFixture(board({ implement: [implementing("w", { title: "作業の行" })] })));
  const urgent = screen.getByRole("region", { name: "要対応" });
  const emptyUrgent = {
    heading: within(urgent).queryByRole("heading"),
    note: within(urgent).getByRole("note").textContent,
    rows: within(urgent).queryAllByRole("link").length,
    working: textWithoutIcons(
      within(screen.getByRole("region", { name: "進行中" })).getByRole("heading"),
    ),
  };
  cleanup();
  await mountInbox(
    inboxFixture(board({ urgent: [card({ id: "d", key: "conversation:d", title: "判断の行" })] })),
  );
  const emptyWorking = {
    regions: screen.getAllByRole("region").map((section) => section.getAttribute("aria-label")),
    notes: screen.queryAllByRole("note").length,
  };
  cleanup();
  await mountInbox(inboxFixture(board({})));
  const bothEmpty = {
    regions: screen.getAllByRole("region").map((section) => section.getAttribute("aria-label")),
    note: screen.getByRole("note").textContent,
  };

  expect({ emptyUrgent, emptyWorking, bothEmpty }).toEqual({
    emptyUrgent: { heading: null, note: "要対応はありません", rows: 0, working: "進行中1作業 1" },
    emptyWorking: { regions: ["要対応"], notes: 0 },
    bothEmpty: { regions: ["要対応"], note: "要対応はありません" },
  });
});

it("（US-028）スマホの一覧で、未読の会話の題名は太字になり、題名の行の左に未読の丸が付き、進行中の行には付かない", async () => {
  await mountInbox(
    inboxFixture(
      board({
        urgent: [
          card({ id: "u", key: "conversation:u", title: "未読の会話", unread: true }),
          card({ id: "r", key: "conversation:r", title: "既読の会話", unread: false }),
        ],
        implement: [implementing("w", { title: "作業の行", unread: true })],
      }),
    ),
  );
  const rows = screen.getAllByRole("link");
  const rowOf = (title: string) =>
    rows.find((row) => row.querySelector(".phone-subject")?.textContent === title)!;
  const info = (title: string) => {
    const row = rowOf(title);
    const dot = within(row).queryByRole("img", { name: "未読" });
    const subject = row.querySelector(".phone-subject")!;
    return {
      dot: dot !== null,
      bold: subject.className.includes("font-bold"),
      beforeTitle:
        dot !== null &&
        (dot.compareDocumentPosition(subject) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    };
  };

  expect({
    unread: info("未読の会話"),
    read: info("既読の会話"),
    working: info("作業の行"),
  }).toEqual({
    unread: { dot: true, bold: true, beforeTitle: true },
    read: { dot: false, bold: false, beforeTitle: false },
    working: { dot: false, bold: false, beforeTitle: false },
  });
});

it("（US-028）スマホの一覧の進捗の段とタスクの内訳の割合は整数%で出し、残りがある木とタスクは 99% を上限にする", async () => {
  const almost = implementing("a", {
    title: "もう少し",
    progress: 99.6,
    tree: { task: "終える", startedAt: null },
  });
  const done = implementing("b", {
    title: "終わった",
    progress: 100,
    tree: { task: null, startedAt: null },
  });
  await mountInbox(inboxFixture(board({ implement: [almost, done] })), async (target) => ({
    conversationId: target.kind === "conversation" ? target.id : null,
    activity: null,
    readError: null,
    timeline: replayTimeline({
      journal: [
        {
          at: 60000,
          toolUseId: "t",
          ops:
            target.kind === "conversation" && target.id === "a"
              ? [{ op: "add", id: "r", title: "終える", done: [996, 1000] }]
              : [{ op: "add", id: "r", title: "終える", status: "completed" }],
        },
      ],
    }),
  }));
  const working = within(screen.getByRole("region", { name: "進行中" }));
  const meters = working.getAllByRole("button", { name: /のタスク/ }).map((button) => {
    const bar = within(button).getByRole("progressbar");
    return {
      label: button.getAttribute("aria-label"),
      text: button.textContent,
      value: bar.getAttribute("aria-valuenow"),
      width: bar.querySelector("span")?.style.width,
    };
  });
  fireEvent.click(working.getByRole("button", { name: /もう少しのタスク/ }));
  const tasks = (await working.findByRole("list", { name: "もう少しのタスク" })).textContent;
  const opened = working.getByRole("button", {
    name: "もう少しのタスク、計画全体 99%、1分経過、閉じる",
    expanded: true,
  });
  const openedBar = within(opened).getByRole("progressbar");

  expect({
    meters,
    tasks,
    opened: {
      value: openedBar.getAttribute("aria-valuenow"),
      width: openedBar.querySelector("span")?.style.width,
    },
  }).toEqual({
    meters: [
      {
        label: "終わったのタスク、計画全体 100%",
        text: "100%タスク\uEAB4",
        value: "100",
        width: "100%",
      },
      {
        label: "もう少しのタスク、計画全体 99%",
        text: "99%タスク\uEAB4",
        value: "99",
        width: "99%",
      },
    ],
    tasks: "◐終える進行中99%",
    opened: { value: "99", width: "99%" },
  });
});

it("（US-028）スマホの一覧で、マージ承認の会話はマージ承認のセクションに会話を作った時刻が新しい順に並び、状況の欄に「マージ承認 <作業時間>」を出す。1 段目の右に最後の更新からの経過を出し、タップすると会話が開く", async () => {
  const navigation = await mountInbox(
    inboxFixture(
      board({
        merge: [
          mergeCard("a1", { title: "古い承認", lastActivityAt: 90000 }),
          mergeCard("a2", { title: "新しい承認", lastActivityAt: 60000 }),
        ],
      }),
    ),
  );
  const rows = within(screen.getByRole("region", { name: "マージ承認" })).getAllByRole("link");
  expect(
    rows.map((row) => {
      const status = row.querySelector(".phone-status")!;
      return {
        text: row.textContent,
        statusTone: status.innerHTML.includes("text-muted") ? "muted" : null,
        updated: row.querySelector(".phone-updated")?.textContent ?? null,
      };
    }),
  ).toEqual([
    {
      text: "新しい承認1分前マージ承認 2分shop-api",
      statusTone: "muted",
      updated: "1分前",
    },
    {
      text: "古い承認30秒前マージ承認 2分shop-api",
      statusTone: "muted",
      updated: "30秒前",
    },
  ]);
  fireEvent.click(rows[0]!);
  expect(navigation.current()).toBe("/conversations/a2");
});

it("（US-093）スマホの一覧のマージ承認のセクションに、マージ中の行は「マージ中 <経過> · <段階>」を、失敗した行は「マージ承認 <作業時間>」と wait の「マージに失敗しました」を出す", async () => {
  await mountInbox(
    inboxFixture(
      board({
        merge: [
          mergeCard("a1", {
            title: "マージ中",
            sign: "working",
            merge: { state: "merging", startedAt: 108_000, phase: "pushing", issue: null },
          }),
          mergeCard("a2", {
            title: "失敗した",
            merge: { state: "failed", error: "マージできませんでした。理由" },
          }),
        ],
      }),
    ),
  );
  const rows = within(screen.getByRole("region", { name: "マージ承認" })).getAllByRole("link");
  const byTitle = new Map(
    rows.map((row) => [row.querySelector(".phone-subject")?.textContent ?? "", row]),
  );
  const merging = byTitle.get("マージ中")!;
  const failed = byTitle.get("失敗した")!;
  expect({
    merging: {
      status: merging.querySelector(".phone-status")?.textContent,
      bold: merging.querySelector(".phone-status b")?.textContent,
      tone: merging.querySelector(".phone-status b")?.className.includes("text-doing"),
      secondary: merging.querySelector(".phone-secondary"),
    },
    failed: {
      status: failed.querySelector(".phone-status")?.textContent,
      secondary: failed.querySelector(".phone-secondary")?.textContent,
      tone: failed.querySelector(".phone-secondary")?.className.includes("text-wait"),
    },
  }).toEqual({
    merging: {
      status: "マージ中 12秒 · origin へ push しています",
      bold: "マージ中",
      tone: true,
      secondary: null,
    },
    failed: {
      status: "マージ承認 2分",
      secondary: "マージに失敗しました",
      tone: true,
    },
  });
});

it("（US-093）スマホの一覧のセクション分けは、マージ承認のカラムのカードでも判断待ちなら要対応、作業中なら進行中、行のセクションが無いものだけをマージ承認に置く", () => {
  const sections = inboxSections(
    board({
      urgent: [],
      merge: [
        card({
          id: "m1",
          key: "conversation:m1",
          section: "decision",
          reason: "question",
          merge: { state: "merging", startedAt: 108_000, phase: "closing_issues", issue: 12 },
        }),
        card({
          id: "m2",
          key: "conversation:m2",
          section: "working",
          reason: "working",
          merge: { state: "merging", startedAt: 108_000, phase: "preparing", issue: null },
        }),
        card({
          id: "m3",
          key: "conversation:m3",
          section: null,
          reason: null,
          merge: { state: "merging", startedAt: 108_000, phase: "pushing", issue: null },
        }),
      ],
    }),
  );
  expect({
    urgent: sections.urgent.map(({ card }) => card.id),
    working: sections.working.map(({ card }) => card.id),
    merge: sections.merge.map(({ card }) => card.id),
  }).toEqual({ urgent: ["m1"], working: ["m2"], merge: ["m3"] });
});

it("（US-093）マージ承認のカラムのカードが判断待ちや作業中のセクションに入るときは、マージ中の doing の表示や失敗の補足を出さない", async () => {
  await mountInbox(
    inboxFixture(
      board({
        merge: [
          card({
            id: "m1",
            key: "conversation:m1",
            title: "判断待ちのマージ",
            sign: "decision",
            section: "decision",
            reason: "question",
            status: "質問 1 件: 期限は?",
            merge: { state: "merging", startedAt: 108_000, phase: "pushing", issue: null },
          }),
          card({
            id: "m2",
            key: "conversation:m2",
            title: "作業中のマージ",
            sign: "working",
            section: "working",
            reason: "working",
            status: "作業中です",
            merge: { state: "failed", error: "マージできませんでした。理由" },
          }),
        ],
      }),
    ),
  );
  const urgent = within(screen.getByRole("region", { name: "要対応" }));
  const working = within(screen.getByRole("region", { name: "進行中" }));
  expect({
    mergeSection: screen.queryByRole("region", { name: "マージ承認" }),
    urgentStatusTone: urgent.getByText("質問 1 件: 期限は?").className.includes("text-wait"),
    urgentMerging: urgent.queryByText("マージ中"),
    urgentFailed: urgent.queryByText("マージに失敗しました"),
    workingStatus: working.getByText("作業中です").textContent,
    workingFailed: working.queryByText("マージに失敗しました"),
  }).toEqual({
    mergeSection: null,
    urgentStatusTone: true,
    urgentMerging: null,
    urgentFailed: null,
    workingStatus: "作業中です",
    workingFailed: null,
  });
});

it("（US-028）スマホの一覧の完了のセクションに、完了・設計完了・取り下げの会話が完了の時刻の新しい順に並び、右に最後の更新からの経過を出さず、状況の欄に「完了 作業 <時間>」などを出す。PR が残る取り下げの会話には「PR を残して取り下げの会話」と PR の段階の行も出す", async () => {
  await mountInbox(
    inboxFixture(
      board({
        done: [
          doneCard("a1", {
            title: "取り下げの会話",
            stageLabel: "取り下げ",
            stageChangedAt: 90000,
            workDurationMs: 120000,
          }),
          doneCard("a2", {
            title: "設計完了の会話",
            stageLabel: "設計完了",
            stageChangedAt: 80000,
            workDurationMs: 60000,
          }),
          doneCard("a3", { title: "完了の会話", stageLabel: "完了", stageChangedAt: 70000 }),
          doneCard("a4", {
            title: "PR を残した会話",
            stageLabel: "取り下げ",
            stageChangedAt: 60000,
            workDurationMs: 30000,
            status: "PR を残して取り下げの会話",
            pullRequests: "PR #12 · 確認中",
          }),
          doneCard("a5", {
            title: "merge 済みの PR の会話",
            stageLabel: "完了",
            stageChangedAt: 50000,
            pullRequests: "PR #3 · merge 済み",
          }),
        ],
      }),
    ),
  );
  const done = within(screen.getByRole("region", { name: "完了" }));
  expect(
    done.getAllByRole("link").map((row) => {
      const status = row.querySelector(".phone-status")!;
      return {
        text: row.textContent,
        statusTone: status.innerHTML.includes("text-muted") ? "muted" : null,
        updated: row.querySelector(".phone-updated"),
        secondary: row.querySelector(".phone-secondary")?.textContent ?? null,
      };
    }),
  ).toEqual([
    {
      text: "取り下げの会話取り下げ 作業 2分shop-api",
      statusTone: "muted",
      updated: null,
      secondary: null,
    },
    {
      text: "設計完了の会話設計完了 作業 1分shop-api",
      statusTone: "muted",
      updated: null,
      secondary: null,
    },
    {
      text: "完了の会話完了shop-api",
      statusTone: "muted",
      updated: null,
      secondary: null,
    },
    {
      text: "PR を残した会話取り下げ 作業 1分未満shop-apiPR を残して取り下げの会話 · PR #12 · 確認中",
      statusTone: "muted",
      updated: null,
      secondary: "PR を残して取り下げの会話 · PR #12 · 確認中",
    },
    {
      text: "merge 済みの PR の会話完了shop-apiPR #3 · merge 済み",
      statusTone: "muted",
      updated: null,
      secondary: "PR #3 · merge 済み",
    },
  ]);
});

it("（US-028）スマホの一覧の完了のセクションは、新しい順に 10 件を出し、見出しの件数はまだ読み込んでいない分も含めた件数になる。残りがあれば「ほか <n> 件を表示する」を押すと残りも並ぶ", async () => {
  const all = Array.from({ length: 13 }, (_, index) =>
    doneCard(`c${String(index + 1).padStart(2, "0")}`, {
      title: `終了した会話 ${index + 1}`,
      stageChangedAt: 130000 - index * 1000,
    }),
  );
  const fixture = inboxFixture(board({ done: all.slice(0, 10) }, { totals: { done: 13 } }));
  await mountInbox(fixture);
  const done = within(screen.getByRole("region", { name: "完了" }));
  const titles = () =>
    done.getAllByRole("link").map((row) => row.querySelector(".phone-subject")?.textContent);
  const before = {
    heading: textWithoutIcons(done.getByRole("heading")),
    rows: titles(),
    more: done.getByRole("button", { name: "ほか 3 件を表示する" }).textContent,
  };
  fixture.api.inbox.mockResolvedValueOnce(board({ done: all }));
  await act(async () => {
    fireEvent.click(done.getByRole("button", { name: "ほか 3 件を表示する" }));
  });
  const after = {
    heading: textWithoutIcons(done.getByRole("heading")),
    rows: titles(),
    more: done.queryByRole("button", { name: /ほか .* 件を表示する/ }),
  };
  expect({ before, after, query: fixture.api.inbox.mock.lastCall?.[0] }).toEqual({
    before: {
      heading: "完了13",
      rows: Array.from({ length: 10 }, (_, index) => `終了した会話 ${index + 1}`),
      more: "ほか 3 件を表示する",
    },
    after: {
      heading: "完了13",
      rows: Array.from({ length: 13 }, (_, index) => `終了した会話 ${index + 1}`),
      more: null,
    },
    query: { closed: true },
  });
});

it("（US-028）スマホの一覧で、完了のカラムの会話は AI が作業中でも完了のセクションに置かれ、進行中には入らない", async () => {
  await mountInbox(
    inboxFixture(
      board({
        done: [
          doneCard("w", {
            title: "完了で作業中",
            sign: "working",
            section: "working",
            reason: "working",
            workTime: { workTimeMs: 120_000, growingSince: null },
            activity: {
              stage: "implement",
              stageLabel: "実装",
              lastAction: "Bash(npm test)",
              lastActionAt: 0,
            },
          }),
        ],
      }),
    ),
  );
  expect({
    regions: screen.getAllByRole("region").map((section) => section.getAttribute("aria-label")),
    rows: within(screen.getByRole("region", { name: "完了" }))
      .getAllByRole("link")
      .map((row) => row.textContent),
    working: screen.queryByRole("region", { name: "進行中" }),
  }).toEqual({
    regions: ["要対応", "完了"],
    rows: ["完了で作業中実装 2分 · Bash(npm test)shop-api"],
    working: null,
  });
});

it("（US-028）スマホの一覧とプロジェクトの画面で、セクションの見出しをタップするとそのセクションだけが畳まれ、もう一度タップすると開く。開閉はタブごとに覚え、画面を移ったり読み込み直したりしても保つ", async () => {
  const sections = createSectionStore(memoryStorage());
  const data = () =>
    board({
      urgent: [card({ id: "u", key: "conversation:u", title: "要対応の行" })],
      implement: [implementing("w", { title: "作業の行" })],
      merge: [mergeCard("m", { title: "マージの行" })],
      done: [doneCard("d", { title: "完了の行", stageChangedAt: 90000 })],
    });
  const doneButton = () =>
    within(screen.getByRole("region", { name: "完了" })).getByRole("button", {
      name: /^完了 1 件/,
    });
  const doneRows = () =>
    within(screen.getByRole("region", { name: "完了" })).queryAllByRole("link").length;
  await mountInbox(inboxFixture(data()), undefined, { sections });
  fireEvent.click(doneButton());
  const workingRegion = () => within(screen.getByRole("region", { name: "進行中" }));
  const collapsed = {
    done: doneButton().getAttribute("aria-expanded"),
    doneRows: doneRows(),
    working: workingRegion()
      .getByRole("button", { name: /^進行中 1 件/ })
      .getAttribute("aria-expanded"),
    workingRows: workingRegion().getAllByRole("link").length,
  };
  cleanup();
  await mountProject(inboxFixture(data()), { sections });
  const project = { done: doneButton().getAttribute("aria-expanded"), doneRows: doneRows() };
  fireEvent.click(doneButton());
  const projectCollapsed = {
    done: doneButton().getAttribute("aria-expanded"),
    doneRows: doneRows(),
  };
  cleanup();
  await mountProject(inboxFixture(data()), { sections });
  const projectReloaded = {
    done: doneButton().getAttribute("aria-expanded"),
    doneRows: doneRows(),
  };
  cleanup();
  await mountInbox(inboxFixture(data()), undefined, { sections });
  const reloaded = { done: doneButton().getAttribute("aria-expanded"), doneRows: doneRows() };
  fireEvent.click(doneButton());
  const opened = { done: doneButton().getAttribute("aria-expanded"), doneRows: doneRows() };
  cleanup();
  await mountInbox(inboxFixture(data()), undefined, { sections });
  const inboxReloaded = {
    done: doneButton().getAttribute("aria-expanded"),
    doneRows: doneRows(),
  };
  expect({
    collapsed,
    project,
    projectCollapsed,
    projectReloaded,
    reloaded,
    opened,
    inboxReloaded,
  }).toEqual({
    collapsed: { done: "false", doneRows: 0, working: "true", workingRows: 1 },
    project: { done: "true", doneRows: 1 },
    projectCollapsed: { done: "false", doneRows: 0 },
    projectReloaded: { done: "false", doneRows: 0 },
    reloaded: { done: "false", doneRows: 0 },
    opened: { done: "true", doneRows: 1 },
    inboxReloaded: { done: "true", doneRows: 1 },
  });
});

it("（US-028）セクションの開閉の記録が読めないときは、すべて開いた状態で出す", async () => {
  const data = board({
    urgent: [card({ id: "u", key: "conversation:u", title: "要対応の行" })],
    done: [doneCard("d", { title: "完了の行", stageChangedAt: 90000 })],
  });
  for (const stored of ["{broken", JSON.stringify({ done: "yes" })]) {
    await mountInbox(inboxFixture(data), undefined, {
      sections: createSectionStore({ getItem: () => stored, setItem: () => {} }),
    });
    const done = within(screen.getByRole("region", { name: "完了" }));
    expect({
      stored,
      expanded: done.getByRole("button", { name: /^完了 1 件/ }).getAttribute("aria-expanded"),
      rows: done.getAllByRole("link").length,
    }).toEqual({ stored, expanded: "true", rows: 1 });
    cleanup();
  }
});

it("（US-028）スマホの一覧とプロジェクトの画面のセクションの見出しは高さ 44px 以上のボタンで、開いているときと畳んでいるときで開閉の印が変わり、名前・行数・内訳と開閉状態を読み上げる", async () => {
  const data = () =>
    board({
      urgent: [card({ id: "u", key: "conversation:u", title: "要対応の行" })],
      implement: [implementing("w", { title: "作業の行" })],
      pr: [
        card({
          id: "p",
          key: "conversation:p",
          title: "PR を待つ",
          sign: "waiting",
          section: "working",
          reason: "pr_waiting",
          status: "PR #1 · CI の実行中",
          pullRequests: "PR #1 · CI の実行中",
          unread: false,
        }),
      ],
      merge: [mergeCard("m", { title: "マージの行" })],
      done: [doneCard("d", { title: "完了の行", stageChangedAt: 90000 })],
    });
  const heading = (name: string) =>
    within(screen.getByRole("region", { name })).getByRole("button");
  const info = (name: string) => {
    const button = heading(name);
    const content = document.getElementById(button.getAttribute("aria-controls")!)!;
    return {
      tag: button.tagName,
      tall: button.className.includes("min-h-11"),
      label: button.getAttribute("aria-label"),
      expanded: button.getAttribute("aria-expanded"),
      icons: [...button.querySelectorAll(".nf")].map((icon) => icon.textContent),
      hidden: content.hidden,
    };
  };
  await mountInbox(inboxFixture(data()));
  const open = ["要対応", "進行中", "マージ承認", "完了"].map(info);
  fireEvent.click(heading("完了"));
  const closed = info("完了");
  cleanup();
  await mountProject(inboxFixture(data()));
  const project = info("完了");
  expect({ open, closed, project }).toEqual({
    open: [
      {
        tag: "BUTTON",
        tall: true,
        label: "要対応 1 件",
        expanded: "true",
        icons: ["\uEA6C", "\uEAB4"],
        hidden: false,
      },
      {
        tag: "BUTTON",
        tall: true,
        label: "進行中 2 件、作業 1・PR 待ち 1",
        expanded: "true",
        icons: ["\uEB19", "\uEAB4"],
        hidden: false,
      },
      {
        tag: "BUTTON",
        tall: true,
        label: "マージ承認 1 件",
        expanded: "true",
        icons: ["\uEA64", "\uEAB4"],
        hidden: false,
      },
      {
        tag: "BUTTON",
        tall: true,
        label: "完了 1 件",
        expanded: "true",
        icons: ["\uEAB2", "\uEAB4"],
        hidden: false,
      },
    ],
    closed: {
      tag: "BUTTON",
      tall: true,
      label: "完了 1 件",
      expanded: "false",
      icons: ["\uEAB2", "\uEAB6"],
      hidden: true,
    },
    project: {
      tag: "BUTTON",
      tall: true,
      label: "完了 1 件",
      expanded: "true",
      icons: ["\uEAB2", "\uEAB4"],
      hidden: false,
    },
  });
});

it("（US-028）スマホのプロジェクトの画面にも、要対応・進行中・マージ承認・完了のセクションが並び、見出しをタップして開閉でき、完了の残りを広げられる", async () => {
  const all = Array.from({ length: 12 }, (_, index) =>
    doneCard(`p${String(index + 1).padStart(2, "0")}`, {
      title: `終了した会話 ${index + 1}`,
      stageChangedAt: 120000 - index * 1000,
    }),
  );
  const fixture = inboxFixture(
    board(
      {
        urgent: [card({ id: "u", key: "conversation:u", title: "要対応の行" })],
        implement: [implementing("w", { title: "作業の行" })],
        merge: [mergeCard("m", { title: "マージの行" })],
        done: all.slice(0, 10),
      },
      { totals: { done: 12 } },
    ),
  );
  await mountProject(fixture);
  const done = () => within(screen.getByRole("region", { name: "完了" }));
  const doneButton = () => done().getByRole("button", { name: /^完了 12 件/ });
  const before = {
    regions: screen.getAllByRole("region").map((section) => section.getAttribute("aria-label")),
    heading: textWithoutIcons(done().getByRole("heading")),
    rows: done().getAllByRole("link").length,
    more: done().getByRole("button", { name: "ほか 2 件を表示する" }).textContent,
  };
  fireEvent.click(doneButton());
  const collapsed = {
    expanded: doneButton().getAttribute("aria-expanded"),
    rows: done().queryAllByRole("link").length,
  };
  fireEvent.click(doneButton());
  fixture.api.inbox.mockResolvedValueOnce(board({ done: all }));
  await act(async () => {
    fireEvent.click(done().getByRole("button", { name: "ほか 2 件を表示する" }));
  });
  const expanded = {
    rows: done()
      .getAllByRole("link")
      .map((row) => row.querySelector(".phone-subject")?.textContent),
    more: done().queryByRole("button", { name: /ほか .* 件を表示する/ }),
  };
  expect({ before, collapsed, expanded }).toEqual({
    before: {
      regions: ["要対応", "進行中", "マージ承認", "完了"],
      heading: "完了12",
      rows: 10,
      more: "ほか 2 件を表示する",
    },
    collapsed: { expanded: "false", rows: 0 },
    expanded: {
      rows: Array.from({ length: 12 }, (_, index) => `終了した会話 ${index + 1}`),
      more: null,
    },
  });
});

it("（US-028）スマホのプロジェクトのタブの「会話 <n> 件」は、プロジェクトの画面の 4 つのセクションに出す会話の数になる", async () => {
  const fixture = inboxFixture();
  fixture.api.projects.mockResolvedValueOnce({
    homeTerminals: [],
    urgent: [],
    projects: [
      {
        id: "p",
        name: "shop-api",
        colorIndex: 0,
        counts: { decision: 0, instruction: 0, working: 0 },
        conversationTotal: 6,
        conversations: [{ id: "c", title: "予約 API の壁打ち", sign: "decision", unread: true }],
        terminals: [],
      },
    ],
  });
  await act(async () => {
    render(
      <ProjectsScreen
        inbox={fixture.store}
        navigation={createMemoryNavigation("/?tab=projects")}
      />,
    );
  });
  expect(screen.getByRole("link").textContent).toBe("shop-api会話 6 件");
});

function delayedHistoryWindow(initial: string) {
  const entries: { url: string; state: unknown }[] = [{ url: initial, state: null }];
  let index = 0;
  const listeners = new Set<() => void>();
  const goDeltas: number[] = [];
  let pendingBack: (() => void) | null = null;
  const location = () => new URL(entries[index]!.url, "http://localhost");
  const browser = {
    location: {
      get pathname() {
        return location().pathname;
      },
      get search() {
        return location().search;
      },
    },
    history: {
      get state() {
        return entries[index]!.state;
      },
      pushState(next: unknown, _title: string, to: string) {
        entries.splice(index + 1);
        entries.push({ url: to, state: structuredClone(next) });
        index++;
      },
      replaceState(next: unknown, _title: string, to: string) {
        entries[index] = { url: to, state: structuredClone(next) };
      },
      back() {
        pendingBack = () => {
          index = Math.max(0, index - 1);
          listeners.forEach((listener) => listener());
        };
      },
      go(delta: number) {
        goDeltas.push(delta);
        pendingBack = () => {
          index = Math.min(entries.length - 1, Math.max(0, index + delta));
          listeners.forEach((listener) => listener());
        };
      },
    },
    addEventListener(_type: string, listener: () => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: string, listener: () => void) {
      listeners.delete(listener);
    },
  } as unknown as Parameters<typeof createHistoryNavigation>[0];
  return {
    browser,
    goDeltas,
    completeBack() {
      const run = pendingBack;
      pendingBack = null;
      run?.();
    },
  };
}

it("検索のプレビューのシートを開いたまま語を変えると、戻る操作の完了後に新しい語の URL に置き換えてシートを閉じる", async () => {
  const history = delayedHistoryWindow("/search?q=%E5%9C%A8%E5%BA%AB");
  const navigation = createHistoryNavigation(history.browser, "test");
  const stop = navigation.subscribe(() => {});
  try {
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <SearchScreen
            query="在庫"
            search={async () => ({ results: searchResults })}
            preview={searchPreview("c1", previewEvents)}
            inbox={inboxFixture().store}
            navigation={navigation}
            now={() => 120000}
          />
        </SWRConfig>,
      );
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "プレビュー" }));
    });
    await screen.findByRole("dialog", { name: "在庫の相談" });
    expect(navigation.sheet()).toBe("search-preview");
    const input = screen.getByLabelText("探す語");
    act(() => {
      fireEvent.change(input, { target: { value: "予約" } });
    });
    act(() => {
      fireEvent.change(input, { target: { value: "決済" } });
    });
    act(() => {
      fireEvent.change(input, { target: { value: "注文" } });
    });
    expect({
      url: navigation.current(),
      sheet: navigation.sheet(),
      goDeltas: history.goDeltas,
    }).toEqual({
      url: "/search?q=%E5%9C%A8%E5%BA%AB",
      sheet: "search-preview",
      goDeltas: [-1],
    });
    act(() => history.completeBack());
    expect({
      url: navigation.current(),
      sheet: navigation.sheet(),
      goDeltas: history.goDeltas,
    }).toEqual({
      url: "/search?q=%E6%B3%A8%E6%96%87",
      sheet: null,
      goDeltas: [-1],
    });
    expect(screen.queryByRole("dialog", { name: "在庫の相談" })).toBeNull();
  } finally {
    stop();
  }
});

it("（US-093）スマホの一覧のマージ承認のセクションにマージ待ちの行を出し、PR の自動マージの人間の判断待ちは要対応のセクションに理由を出し、進行中の行は PR の段階を出す", async () => {
  await mountInbox(
    inboxFixture(
      board({
        urgent: [
          card({
            id: "w1",
            key: "conversation:w1",
            title: "判断待ちの PR",
            sign: "instruction",
            section: "instruction",
            reason: "turn_ended",
            status: "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
            notice: "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
            stage: "PR",
            pullRequests: "PR #42 · レビューの依頼が要る",
            prMerge: {
              state: "waiting_human",
              number: 42,
              reason: "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
              cause: null,
            },
          }),
        ],
        merge: [
          mergeCard("m1", {
            title: "マージ待ち",
            status: "マージ待ち (2番目)",
            merge: { state: "queued", position: 2 },
          }),
        ],
        pr: [
          card({
            id: "p1",
            key: "conversation:p1",
            title: "コンフリクトした PR",
            sign: "waiting",
            section: "working",
            reason: "pr_waiting",
            status: "PR #42 · コンフリクト",
            pullRequests: "PR #42 · コンフリクト",
          }),
        ],
      }),
    ),
  );
  const urgent = within(screen.getByRole("region", { name: "要対応" })).getAllByRole("link");
  expect(urgent[0]!.textContent).toContain(
    "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
  );
  expect(urgent[0]!.textContent).toContain("PR #42 · レビューの依頼が要る");
  const merge = within(screen.getByRole("region", { name: "マージ承認" })).getAllByRole("link");
  expect(merge[0]!.querySelector(".phone-status")?.textContent).toBe("マージ待ち (2番目)");
  const working = within(screen.getByRole("region", { name: "進行中" })).getAllByRole("link");
  expect(working[0]!.querySelector(".phone-status")?.textContent).toContain(
    "PR #42 · コンフリクト",
  );
});

it("（US-093）スマホの一覧のマージ承認のセクションは、行のセクションが作業中でもマージ待ちと PR 作成中の行を入れ、状況の欄にマージ待ちと PR を作っています…を出す", async () => {
  const data = board({
    merge: [
      mergeCard("q1", {
        title: "作業中のマージ待ち",
        sign: "working",
        section: "working",
        reason: "working",
        status: "マージ待ち (2番目)",
        merge: { state: "queued", position: 2 },
      }),
      card({
        id: "c1",
        key: "conversation:c1",
        title: "PR 作成中の行",
        sign: "working",
        section: "working",
        reason: "working",
        status: "PR を作っています…",
        prMerge: { state: "creating", number: null, reason: null, cause: null },
      }),
    ],
  });
  const sections = inboxSections(data);
  expect({
    working: sections.working.map(({ card }) => card.id),
    merge: sections.merge.map(({ card }) => card.id),
  }).toEqual({ working: [], merge: ["q1", "c1"] });
  await mountInbox(inboxFixture(data));
  const rows = within(screen.getByRole("region", { name: "マージ承認" })).getAllByRole("link");
  expect(
    rows.map((row) => ({
      status: row.querySelector(".phone-status")?.textContent,
      updated: row.querySelector(".phone-updated")?.textContent,
    })),
  ).toEqual([
    { status: "マージ待ち (2番目)", updated: "1分前" },
    { status: "· PR を作っています…", updated: "1分前" },
  ]);
  expect(screen.queryByRole("region", { name: "進行中" })).toBeNull();
});

it("（US-093）スマホの一覧の PR を作成中の行は、動きを減らす設定では回る印を止める", async () => {
  await mountInbox(
    inboxFixture(
      board({
        merge: [
          card({
            id: "c1",
            key: "conversation:c1",
            title: "PR 作成中の行",
            sign: "working",
            section: "working",
            reason: "working",
            status: "PR を作っています…",
            prMerge: { state: "creating", number: null, reason: null, cause: null },
          }),
        ],
      }),
    ),
    undefined,
    { motion: { subscribe: () => () => {}, snapshot: () => true } },
  );
  expect(
    within(screen.getByRole("region", { name: "マージ承認" }))
      .getByRole("link")
      .querySelector(".phone-status")?.textContent,
  ).toBe("✻ PR を作っています…");
});

it("スマホの一覧の行で、閉じていない会話に結び付いた有効な定期タスクがあるときだけ時計の印を件数の読み上げ名で出す", async () => {
  const scheduleTasks = [
    { id: "t1", title: "デプロイの確認", frequency: "毎日 09:00", nextRunAt: 1000 },
    { id: "t2", title: "見張り", frequency: "15 分ごと", nextRunAt: 2000 },
  ];
  const fixture = inboxFixture(
    board({
      urgent: [
        card({
          id: "open",
          key: "conversation:open",
          title: "開いた会話",
          scheduleTasks,
          scheduleTaskCount: 2,
        }),
      ],
      done: [
        doneCard("closed", {
          title: "終了した会話",
          stageChangedAt: 100,
          scheduleTasks,
          scheduleTaskCount: 2,
        }),
      ],
    }),
  );
  await mountInbox(fixture);
  expect(screen.getByRole("img", { name: "定期タスク 2 件" })).toBeInTheDocument();
  expect(screen.getAllByRole("img", { name: "定期タスク 2 件" })).toHaveLength(1);
});
