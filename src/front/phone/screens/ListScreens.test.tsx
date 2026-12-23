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

it("（US-028）スマホで一覧を開くと、要対応と進行中のセクションに分けて行が並び、空の進行中の見出しは出ない", async () => {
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
        reply: [
          card({ id: "c3", key: "conversation:c3", section: null, reason: null, sign: "waiting" }),
        ],
      }),
    ),
  );

  expect(
    screen.getAllByRole("region").map((section) => ({
      name: section.getAttribute("aria-label"),
      heading: within(section).queryByRole("heading")?.textContent ?? null,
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
    workTime: { workTimeMs: 120_000, growingSince: null },
    activity: {
      stage: "implement",
      stageLabel: "実装",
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

it("（US-028）スマホの一覧とプロジェクトの画面で、要対応のセクションの中は最後の更新が新しい順に並び、進行中のセクションの中は会話を作った時刻が新しい順に並ぶ", async () => {
  const sections = () =>
    screen.getAllByRole("region").map((section) => ({
      name: section.getAttribute("aria-label"),
      heading: within(section).getByRole("heading").textContent,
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
    heading: working.getByRole("heading").textContent,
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
    heading: "進行中3作業 3",
    rows: [
      "#i4更新 1分前実装 レビューと修正shop-api",
      "#i2更新 1分前実装 2分shop-api",
      "#i1更新 1分前スレッドの回答 1 件実装 レビューと修正shop-api",
    ],
    progress: [
      {
        label: "#i4のタスク、計画全体 25%、2分経過",
        text: "25%2分経過タスク",
        value: "25",
        width: "25%",
      },
      {
        label: "#i1のタスク、計画全体 54%、2分経過",
        text: "54%2分経過タスク",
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
  const working = within(screen.getByRole("region", { name: "進行中" }));
  fireEvent.click(working.getByRole("button"));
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
  expect(working.getByRole("button", { expanded: true }).textContent).toBe("31%1分経過閉じる");
  fireEvent.click(working.getByRole("button"));
  expect(working.getByRole("button").textContent).toBe("0%タスク");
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
      fireEvent.click(working.getByRole("button"));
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
    heading: working.getByRole("heading").textContent,
    prRow: {
      status: status.textContent,
      muted: status.innerHTML.includes("text-muted"),
      text: prRow.textContent,
    },
    workingRowPr: rowOf("作業の行").querySelector(".phone-secondary")?.textContent,
  };
  cleanup();
  await mountInbox(inboxFixture(board({ pr: [prWait] })));
  const prOnly = within(screen.getByRole("region", { name: "進行中" })).getByRole(
    "heading",
  ).textContent;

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

it("（US-028）スマホの一覧で、要対応が空のときは見出しを出さずに「要対応はありません」を 1 行出し、進行中が空のときは見出しを出さない", async () => {
  await mountInbox(inboxFixture(board({ implement: [implementing("w", { title: "作業の行" })] })));
  const urgent = screen.getByRole("region", { name: "要対応" });
  const emptyUrgent = {
    heading: within(urgent).queryByRole("heading"),
    note: within(urgent).getByRole("note").textContent,
    rows: within(urgent).queryAllByRole("link").length,
    working: within(screen.getByRole("region", { name: "進行中" })).getByRole("heading")
      .textContent,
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
  const meters = working.getAllByRole("button").map((button) => {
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
        text: "100%タスク",
        value: "100",
        width: "100%",
      },
      {
        label: "もう少しのタスク、計画全体 99%",
        text: "99%タスク",
        value: "99",
        width: "99%",
      },
    ],
    tasks: "◐終える進行中99%",
    opened: { value: "99", width: "99%" },
  });
});
