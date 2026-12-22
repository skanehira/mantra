import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ProgressResponse } from "../../../shared/progress/schema";
import { replayTimeline } from "../../../shared/progress/timeline-replay";
import type { ProgressApi } from "../../lib/conversation/work-monitor";
import { appServices, openPhone } from "../app.test-support";
import { InboxApiError } from "../../lib/inbox-store";
import { board, card, inboxFixture } from "../../lib/inbox.test-support";
import { createMemoryNavigation } from "../phone.test-support";
import { InboxScreen, ProjectScreen, SearchScreen } from "./ListScreens";

afterEach(() => cleanup());

async function mountInbox(fixture: ReturnType<typeof inboxFixture>, progress?: ProgressApi) {
  const navigation = createMemoryNavigation("/");
  await act(async () => {
    render(<InboxScreen inbox={fixture.store} navigation={navigation} progress={progress} />);
  });
  return navigation;
}

it("（US-028）スマホで一覧を開くと、判断待ち・指示待ち・作業中のセクションに分けて行が並び、空のセクションにはないことが出る", async () => {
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
        reply: [
          card({ id: "c3", key: "conversation:c3", section: null, reason: null, sign: "waiting" }),
        ],
      }),
    ),
  );

  expect(
    screen.getAllByRole("region").map((section) => ({
      name: section.getAttribute("aria-label"),
      rows: within(section)
        .queryAllByRole("link")
        .map((row) => row.textContent),
      empty: within(section).queryByRole("note")?.textContent ?? null,
    })),
  ).toEqual([
    { name: "判断待ち", rows: ["●期限を決める1分前質問 1 件: 期限は?shop-api"], empty: null },
    { name: "指示待ち", rows: ["指示を待つ1分前終わりましたshop-api"], empty: null },
    { name: "作業中", rows: [], empty: "作業中はありません" },
  ]);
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
    activity: {
      stage: "implement",
      stageLabel: "実装",
      stageStartedAt: 0,
      lastAction: "Bash(npm test)",
      lastActionAt: 0,
    },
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

it("（US-028）スマホの一覧とプロジェクトの画面で、判断待ちと指示待ちのセクションの中は最後の更新が新しい順に並び、作業中は作った時刻が新しい順に並ぶ", async () => {
  const sections = () =>
    screen.getAllByRole("region").map((section) => ({
      name: section.getAttribute("aria-label"),
      rows: within(section)
        .queryAllByRole("link")
        .map((row) => row.textContent),
    }));
  const expected = (project: string) => [
    {
      name: "判断待ち",
      rows: [
        `●新しい判断待ち30秒前質問 1 件: 期限は?${project}`,
        `●古い判断待ち1分前質問 1 件: 期限は?${project}`,
      ],
    },
    {
      name: "指示待ち",
      rows: [
        `新しい指示待ち30秒前終わりました${project}`,
        `古い指示待ち1分前終わりました${project}`,
      ],
    },
    {
      name: "作業中",
      rows: [`後に作った作業1分前実装 2分${project}`, `先に作った作業30秒前実装 2分${project}`],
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

  const working = within(screen.getByRole("region", { name: "作業中" }));
  expect({
    rows: working.getAllByRole("link").map((row) => row.textContent),
    progress: working.getAllByRole("button").map((button) => {
      const bar = within(button).getByRole("progressbar");
      return {
        label: button.getAttribute("aria-label"),
        text: button.textContent,
        value: bar.getAttribute("aria-valuenow"),
        width: bar.querySelector("span")?.style.width,
      };
    }),
  }).toEqual({
    rows: [
      "#i41分前実装 レビューと修正shop-api",
      "#i21分前実装 2分shop-api",
      "#i11分前スレッドの回答 1 件実装 レビューと修正shop-api",
    ],
    progress: [
      {
        label: "#i4のタスク、計画全体 25.00%、2分経過",
        text: "25.00%2分経過タスク",
        value: "25",
        width: "25%",
      },
      {
        label: "#i1のタスク、計画全体 53.85%、2分経過",
        text: "53.85%2分経過タスク",
        value: "53.846",
        width: "53.846%",
      },
    ],
  });
  fireEvent.click(working.getByRole("button", { name: /#i4のタスク/ }));
  expect((await working.findByRole("list", { name: "#i4のタスク" })).textContent).toBe(
    "◐結果を確認する進行中50.00%",
  );
  const opened = working.getByRole("button", {
    name: "#i4のタスク、計画全体 50.00%、1分経過、閉じる",
    expanded: true,
  });
  const bar = within(opened).getByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("50");
  expect(bar.querySelector("span")?.style.width).toBe("50%");
});

it("設計中は工程と経過の後に最後の作業を出す", async () => {
  const stage = {
    stage: "design",
    stageLabel: "設計",
    stageStartedAt: 0,
    lastAction: "Read(plan.md)",
    lastActionAt: 0,
  } as const;
  await mountInbox(
    inboxFixture(
      board({
        design: [
          implementing("2", { activity: stage, threadAnswers: 1 }),
          implementing("1", { activity: stage }),
        ],
      }),
    ),
  );
  const working = within(screen.getByRole("region", { name: "作業中" }));
  expect(working.getAllByRole("link").map((row) => row.textContent)).toEqual([
    "#21分前スレッドの回答 1 件設計 2分 · Read(plan.md)shop-api",
    "#11分前設計 2分 · Read(plan.md)shop-api",
  ]);
  expect(working.queryAllByRole("button")).toEqual([]);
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
  const working = within(screen.getByRole("region", { name: "作業中" }));
  fireEvent.click(working.getByRole("button"));
  const tasks = await working.findByRole("list");
  expect(
    within(tasks)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "●再現する完了100.00%",
    "◐実装する進行中25.00%",
    "◐判定を直す進行中50.00%",
    "◐確認する進行中0.00%",
    "✕承認を待つ停止0.00%",
    "○取り込む未着手0.00%",
  ]);
  expect(working.getByRole("link").textContent).toBe("注文1分前実装 判定を直すshop-api");
  expect(working.getByRole("button", { expanded: true }).textContent).toBe("31.25%1分経過閉じる");
  fireEvent.click(working.getByRole("button"));
  expect(working.getByRole("button").textContent).toBe("0.00%タスク");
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
    const working = within(screen.getByRole("region", { name: "作業中" }));
    await act(async () => {
      fireEvent.click(working.getByRole("button"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(working.getByRole("list").textContent).toBe("◐調査する進行中50.00%");
    expect(progress).toHaveBeenCalledTimes(1);
    fixture.api.inbox.mockResolvedValueOnce(board({ implement: [chat] }));
    await act(() => fixture.store.inbox.refresh());
    expect(working.getByRole("list").textContent).toBe("◐更新する進行中50.00%");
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
    const working = within(screen.getByRole("region", { name: "作業中" }));
    await act(async () => {
      fireEvent.click(working.getByRole("button"));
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

async function mountProject(fixture: ReturnType<typeof inboxFixture>) {
  await act(async () => {
    render(
      <ProjectScreen
        inbox={fixture.store}
        id="p"
        navigation={createMemoryNavigation("/projects/p")}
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
                title: "スレッド: 期限",
                runState: "idle",
                closedAt: null,
                lastActivityAt: 60000,
              },
            ],
          })}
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
