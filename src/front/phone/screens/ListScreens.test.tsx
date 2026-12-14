import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ProgressResponse } from "../../../shared/progress/schema";
import { replayTimeline } from "../../../shared/progress/timeline-replay";
import { deferred } from "../../deferred.test-support";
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
            title: "会話: 指示を待つ",
            sign: "instruction",
            section: "instruction",
            reason: "turn_ended",
            status: "終わりました",
            unread: false,
          }),
          card({ id: "c1", key: "conversation:c1", title: "会話: 期限を決める" }),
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
    { name: "判断待ち", rows: ["●会話: 期限を決める1分前質問 1 件: 期限は?shop-api"], empty: null },
    { name: "指示待ち", rows: ["会話: 指示を待つ1分前終わりましたshop-api"], empty: null },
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
    kind: "issue",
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
    issue: { number: 1, state: "implementing", stopReason: null },
    ...patch,
  });

it("（US-028）スマホの一覧では実装中の計画の割合と経過を状況の下に出す。反応のある裏の作業の待機中もタスクを開け、反応がなければ進捗を出さずに wait の色で警告する", async () => {
  const tree = { progress: 53.846, tree: { task: "レビューと修正", startedAt: 0 } };
  await mountInbox(
    inboxFixture(
      board({
        implementing: [
          implementing("i1", { ...tree, threadAnswers: 1 }),
          implementing("i2", {}),
          implementing("i3", {
            ...tree,
            reason: "background_waiting",
            status: "裏の作業が反応しません: サブエージェント 1 体",
            waitingAlive: false,
          }),
          implementing("i4", {
            ...tree,
            progress: 25,
            reason: "background_waiting",
            status: "裏の作業を待っています: サブエージェント 1 体",
            waitingAlive: true,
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
    unresponsiveWait: working
      .getByText("裏の作業が反応しません: サブエージェント 1 体", { exact: true })
      .classList.contains("text-wait"),
  }).toEqual({
    rows: [
      "#i41分前実装 レビューと修正shop-api",
      "#i31分前裏の作業が反応しません: サブエージェント 1 体shop-api",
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
    unresponsiveWait: true,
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

it("設計中は工程と経過の後に最後の作業を出し、応答のない作業は設計中でも警告の色で示す", async () => {
  const stage = {
    stage: "design",
    stageLabel: "設計",
    stageStartedAt: 0,
    lastAction: "Read(plan.md)",
    lastActionAt: 0,
  } as const;
  const warning = "裏の作業が反応しません: サブエージェント 2 体";
  await mountInbox(
    inboxFixture(
      board({
        prepare: [
          implementing("2", { activity: stage, threadAnswers: 1 }),
          implementing("1", {
            activity: stage,
            reason: "background_waiting",
            waitingAlive: false,
            status: warning,
          }),
        ],
      }),
    ),
  );
  const working = within(screen.getByRole("region", { name: "作業中" }));
  expect(working.getAllByRole("link").map((row) => row.textContent)).toEqual([
    "#21分前スレッドの回答 1 件設計 2分 · Read(plan.md)shop-api",
    "#11分前裏の作業が反応しません: サブエージェント 2 体shop-api",
  ]);
  expect(working.getByText(warning).classList.contains("text-wait")).toBe(true);
  expect(working.queryAllByRole("button")).toEqual([]);
});

const issue = implementing("1", { progress: 100, tree: { task: null, startedAt: 0 } });
const chat = implementing("1", {
  kind: "conversation",
  key: "conversation:1",
  title: "会話: 注文",
  issue: null,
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

it("（US-028）プロジェクト内では0%と100%でも進捗を出し、同じ識別子の会話から issue に切り替えて閉じると内訳が消える", async () => {
  const fixture = inboxFixture(board({ implementing: [chat, issue] }));
  const { services } = appServices("/projects/p", { inbox: fixture.store });
  const progress = vi.fn<ProgressApi>(async ({ kind }) =>
    plan(kind === "issue" ? "修正する" : "確認する"),
  );
  services.conversations.progress = progress;
  await openPhone(services);

  const working = within(screen.getByRole("region", { name: "作業中" }));
  expect(working.getAllByRole("link").map((row) => row.textContent)).toEqual([
    "会話: 注文1分前実装 調査する",
    "#11分前実装 2分",
  ]);
  expect(progress.mock.calls).toEqual([]);
  fireEvent.click(
    working.getByRole("button", { name: "会話: 注文のタスク、計画全体 0.00%", expanded: false }),
  );
  expect((await working.findByRole("listitem")).textContent).toBe("◐確認する進行中50.00%");
  fireEvent.click(working.getByRole("button", { name: "#1のタスク、計画全体 100.00%、2分経過" }));
  await working.findByRole("list", { name: "#1のタスク" });
  expect(working.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "◐修正する進行中50.00%",
  ]);
  expect(progress.mock.calls).toEqual([
    [{ kind: "conversation", id: "1" }],
    [{ kind: "issue", id: "1" }],
  ]);
  expect(working.getByRole("heading").textContent).toBe("作業中2");
  fireEvent.click(working.getByRole("button", { expanded: true, name: /閉じる$/ }));
  expect(working.queryByRole("list")).toBeNull();
  expect(services.navigation.current()).toBe("/projects/p");
});

it("（US-028）一覧では開いた計画の割合・経過と最初の進行中の末端タスクに揃え、既定の木の子を順に並べる", async () => {
  const fixture = inboxFixture(board({ implementing: [chat] }));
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
  expect(working.getByRole("link").textContent).toBe("会話: 注文1分前実装 判定を直すshop-api");
  expect(working.getByRole("button", { expanded: true }).textContent).toBe("31.25%1分経過閉じる");
  fireEvent.click(working.getByRole("button"));
  expect(working.getByRole("button").textContent).toBe("0.00%タスク");
});

it("開いた一覧は30秒の時計の更新ではタスクを読まず、同じ進捗率の新しい一覧が届くと入れ替わったタスクを出す", async () => {
  vi.useFakeTimers();
  try {
    const fixture = inboxFixture(board({ implementing: [chat] }));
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
    fixture.api.inbox.mockResolvedValueOnce(board({ implementing: [chat] }));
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
    const fixture = inboxFixture(board({ implementing: [chat] }), visible);
    const { services } = appServices("/", { inbox: fixture.store });
    const progress = vi.fn<ProgressApi>().mockResolvedValue(plan("調査する"));
    services.conversations.progress = progress;
    await openPhone(services);
    const working = within(screen.getByRole("region", { name: "作業中" }));
    await act(async () => {
      fireEvent.click(working.getByRole("button"));
    });
    const polled = async (next: typeof chat) => {
      fixture.api.inbox.mockResolvedValueOnce(board({ implementing: [next] }));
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

it("（US-028）一覧で別の会話の棒を押すと内訳が移り、開いた会話が消えたら別の会話や同じ識別子の issue が残っても読み直さない", async () => {
  const delivery = { ...chat, key: "conversation:2", id: "2", title: "会話: 配送" };
  const fixture = inboxFixture(board({ implementing: [chat, delivery, issue] }));
  const { services } = appServices("/", { inbox: fixture.store });
  const progress = vi.fn<ProgressApi>(async ({ id }) => ({
    ...plan(id === "2" ? "発送する" : "受注する"),
    conversationId: id,
  }));
  services.conversations.progress = progress;
  await openPhone(services);
  const working = within(screen.getByRole("region", { name: "作業中" }));
  const lists = () =>
    working
      .queryAllByRole("list")
      .map((list) => [list.getAttribute("aria-label"), list.textContent]);

  fireEvent.click(working.getByRole("button", { name: /会話: 配送/ }));
  await working.findByRole("list", { name: "会話: 配送のタスク" });
  expect(lists()).toEqual([["会話: 配送のタスク", "◐発送する進行中50.00%"]]);
  const order = working.getByRole("button", { name: /会話: 注文/ });
  fireEvent.click(within(order).getByRole("progressbar"));
  await working.findByRole("list", { name: "会話: 注文のタスク" });
  expect(lists()).toEqual([["会話: 注文のタスク", "◐受注する進行中50.00%"]]);

  fixture.api.inbox.mockResolvedValueOnce(board({ implementing: [delivery, issue] }));
  await act(() => fixture.store.inbox.refresh());
  expect(lists()).toEqual([]);
  expect(progress.mock.calls).toEqual([
    [{ kind: "conversation", id: "2" }],
    [{ kind: "conversation", id: "1" }],
  ]);
});

it("（US-028）閉じて同じ行を開き直すと前の要求は捨て、一覧の再取得中に重なった更新を1回だけ読み直す", async () => {
  const fixture = inboxFixture(board({ implementing: [chat, issue] }));
  const { services } = appServices("/", { inbox: fixture.store });
  const old = deferred<ProgressResponse>();
  const pending = deferred<ProgressResponse>();
  const progress = vi
    .fn<ProgressApi>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(plan("判定する"))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(plan("結果を確認する"));
  services.conversations.progress = progress;
  await openPhone(services);
  const working = within(screen.getByRole("region", { name: "作業中" }));
  const button = working.getByRole("button", { name: /会話: 注文/ });
  fireEvent.click(button);
  expect(working.getByRole("status").textContent).toBe("タスクを読み込んでいます");
  fireEvent.click(button);
  fireEvent.click(button);
  await working.findByRole("list");
  await act(async () => old.resolve(plan("過去の計画")));
  expect(working.getByRole("list").textContent).toBe("◐判定する進行中50.00%");

  for (const amount of [0, 25, 75]) {
    fixture.api.inbox.mockResolvedValueOnce(
      board({ implementing: [{ ...chat, progress: amount }, issue] }),
    );
    await act(() => fixture.store.inbox.refresh());
  }
  expect(working.getByRole("list").textContent).toBe("◐判定する進行中50.00%");
  expect(button.textContent).toBe("50.00%1分経過閉じる");
  expect(working.getByRole("link", { name: /会話: 注文/ }).textContent).toBe(
    "会話: 注文1分前実装 判定するshop-api",
  );
  expect(progress).toHaveBeenCalledTimes(3);
  await act(async () => pending.resolve(plan("途中の結果")));
  expect(progress.mock.calls).toEqual(Array(4).fill([{ kind: "conversation", id: "1" }]));
  expect(working.getByRole("list").textContent).toBe("◐結果を確認する進行中50.00%");
  fixture.api.inbox.mockResolvedValueOnce(
    board({ implementing: [{ ...chat, progress: null, tree: null }] }),
  );
  await act(() => fixture.store.inbox.refresh());
  expect(working.queryByRole("list")).toBeNull();
  expect(progress).toHaveBeenCalledTimes(4);
});

it("（US-028）読み直しに失敗した行だけ再読み込みでき、同じ担当のときだけ前の内訳を残し、空の計画なら一覧の値に戻す", async () => {
  const fixture = inboxFixture(board({ implementing: [issue] }));
  const { services } = appServices("/", { inbox: fixture.store });
  const pending = deferred<ProgressResponse>();
  const error = { conversationId: "c", readError: "読み取り失敗", activity: null, timeline: null };
  services.conversations.progress = vi
    .fn<ProgressApi>()
    .mockResolvedValueOnce(plan("調査する"))
    .mockResolvedValueOnce(error)
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error("通信エラー"))
    .mockResolvedValue({ ...error, readError: null });
  await openPhone(services);
  const working = within(screen.getByRole("region", { name: "作業中" }));
  fireEvent.click(working.getByRole("button"));
  await working.findByRole("list");
  fixture.api.inbox.mockResolvedValueOnce(board({ implementing: [issue] }));
  await act(() => fixture.store.inbox.refresh());
  expect(working.getByRole("status").textContent).toBe(
    "タイムラインを読み込めませんでした。前に読めた内容を出しています。",
  );
  expect(working.getByRole("list").textContent).toBe("◐調査する進行中50.00%");
  expect(working.getByRole("button", { expanded: true }).textContent).toBe("100.00%2分経過閉じる");
  fireEvent.click(working.getByRole("button", { name: "再読み込み" }));
  expect(working.getByRole("button", { expanded: true }).textContent).toBe("100.00%2分経過閉じる");
  expect(working.getByRole("link").textContent).toBe("#11分前実装 2分shop-api");
  expect(working.getByRole("list").textContent).toBe("◐調査する進行中50.00%");
  expect(working.queryByRole("status")).toBeNull();
  expect(working.queryByRole("button", { name: "再読み込み" })).toBeNull();
  await act(async () => pending.resolve({ ...error, conversationId: "別の担当" }));
  expect(working.getByRole("status").textContent).toBe("タイムラインを読み込めませんでした。");
  expect(working.queryByRole("list")).toBeNull();
  await act(async () => {
    fireEvent.click(working.getByRole("button", { name: "再読み込み" }));
  });
  expect(working.getByRole("status").textContent).toBe("タイムラインを読み込めませんでした。");
  await act(async () => {
    fireEvent.click(working.getByRole("button", { name: "再読み込み" }));
  });
  expect(working.getByRole("status").textContent).toBe("タスクの木はまだありません。");
  expect(working.getByRole("button").textContent).toBe("100.00%2分経過閉じる");
  expect(services.navigation.current()).toBe("/");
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

it("プロジェクトの画面は、セクションのほかに行のある工程の見出しだけを出す", async () => {
  await mountProject(
    inboxFixture(
      board({
        implementing: [
          card({ id: "i1", key: "issue:i1", kind: "issue", section: "working", sign: "working" }),
        ],
        waiting: [
          card({ id: "i2", key: "issue:i2", kind: "issue", section: null, sign: "waiting" }),
        ],
      }),
    ),
  );

  expect(
    screen.getAllByRole("region").map((section) => section.getAttribute("aria-label")),
  ).toEqual(["判断待ち", "指示待ち", "作業中", "実装待ち"]);
});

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
