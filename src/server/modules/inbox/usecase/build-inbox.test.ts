import { err, ok } from "neverthrow";
import { describe, expect, it } from "vite-plus/test";
import type { InboxCard, InboxResponse } from "../../../../shared/inbox/schema";
import type { InboxConversation, InboxDependencies, InboxProject } from "../domain/ports";
import { decideConversationStage, isEndedStage } from "../../../../shared/activity/stage";
import { buildInbox } from "./build-inbox";

const deps: InboxDependencies = {
  repository: {
    load: () => err({ code: "internal", message: "使わない" }),
    loadSwitcher: () => err({ code: "internal", message: "使わない" }),
    loadDoneWork: () => ok(new Map()),
  },
  resetTime: () => "12:34",
};
function conversation(values: Partial<InboxConversation> = {}): InboxConversation {
  const stage = decideConversationStage({
    conversation: {
      kind: values.kind ?? "chat",
      stage: values.stage ?? null,
      stageChangedAt: values.stageChangedAt ?? null,
      stageManual: values.stageManual ?? false,
    },
    pullRequests: values.pullRequests ?? [],
  }).stage;
  return {
    ended: values.ended ?? isEndedStage(stage),
    id: "impl",
    projectId: "p",
    kind: "chat",
    parentConversationId: null,
    title: null,
    cwd: "/p",
    runState: "working",
    stopReason: null,
    resetsAt: null,
    lastSeq: 0,
    lastReadSeq: 0,
    lastActivityAt: 10,
    closedAt: null,
    stage: null,
    stageChangedAt: null,
    stageManual: false,
    pullRequests: [],
    workTime: null,
    backgroundWait: null,
    backgroundTasks: 0,
    events: [],
    questions: [],
    merge: null,
    ...values,
  };
}
function chatConversation(id: string, values: Partial<InboxConversation> = {}): InboxConversation {
  return conversation({ id, title: id, ...values });
}
function pullRequest(
  values: Partial<InboxConversation["pullRequests"][number]>,
): InboxConversation["pullRequests"][number] {
  return {
    url: "https://github.com/o/r/pull/12",
    number: 12,
    state: "open",
    isDraft: false,
    reviewDecision: "",
    reviewRequested: false,
    mergeable: null,
    checks: "none",
    mergedAt: null,
    headCommit: "abc",
    fetchError: "",
    ...values,
  };
}
function project(values: Partial<InboxProject>): InboxProject {
  return { id: "p", name: "shop-api", closedChatCount: 0, conversations: [], ...values };
}
function card(values: Partial<InboxCard>): InboxCard {
  return {
    key: "conversation:impl",
    id: "impl",
    project: { id: "p", name: "shop-api" },
    title: "impl",
    sign: "done",
    section: null,
    reason: null,
    status: "",
    statusDetail: "",
    notice: "",
    stage: null,
    unread: false,
    lastActivityAt: 10,
    stageLabel: null,
    stageChangedAt: null,
    threadAnswers: 0,
    activity: null,
    progress: null,
    tree: null,
    merge: null,
    prMerge: null,
    pullRequests: null,
    workDurationMs: null,
    workTime: null,
    scheduleTasks: [],
    scheduleTaskCount: 0,
    ...values,
  };
}
const columnOf = (board: InboxResponse, name: string) =>
  board.columns.find((column) => column.name === name);

describe("ボードの組み立て", () => {
  it("（US-002）一覧のボードは 8 つのカラムを左から決まった順で返す", async () => {
    const board = await buildInbox({ projects: [project({})] }, deps, { allClosed: false });
    expect(board.columns.map(({ name }) => name)).toEqual([
      "urgent",
      "reply",
      "design",
      "implement",
      "merge",
      "pr",
      "pending",
      "done",
    ]);
  });
  it("（US-002）要対応のカラムのカードは、判断待ちと指示待ちを分けずに、最後の更新が新しいものが上に並ぶ", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("d1", { runState: "failed", lastActivityAt: 10 }),
              chatConversation("i1", { runState: "idle", lastActivityAt: 30 }),
              chatConversation("d2", { runState: "failed", lastActivityAt: 20 }),
              chatConversation("i2", { runState: "idle", lastActivityAt: 20 }),
              chatConversation("none", { runState: "idle", lastActivityAt: null }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(
      columnOf(board, "urgent")?.cards.map(({ id, section, lastActivityAt }) => [
        id,
        section,
        lastActivityAt,
      ]),
    ).toEqual([
      ["i1", "instruction", 30],
      ["i2", "instruction", 20],
      ["d2", "decision", 20],
      ["d1", "decision", 10],
      ["none", "instruction", 0],
    ]);
  });
  it("（US-002）一覧を開いたまま、開発者が要対応のカードを開いて読んでも、そのカードの並びは変わらない", async () => {
    const chat = (id: string, lastActivityAt: number, lastReadSeq: number) =>
      chatConversation(id, {
        runState: "idle",
        lastSeq: 1,
        lastReadSeq,
        lastActivityAt,
        events: [{ seq: 1, type: "assistant_text", payload: {}, createdAt: 10 }],
      });
    const urgent = async (readIds: string[]) => {
      const board = await buildInbox(
        {
          projects: [
            project({
              conversations: [
                chat("c1", 10, readIds.includes("c1") ? 1 : 0),
                chat("c2", 50, readIds.includes("c2") ? 1 : 0),
                chat("c3", 30, readIds.includes("c3") ? 1 : 0),
              ],
            }),
          ],
        },
        deps,
        { allClosed: false },
      );
      return columnOf(board, "urgent")?.cards.map(({ id, unread, lastActivityAt }) => [
        id,
        unread,
        lastActivityAt,
      ]);
    };
    expect([await urgent([]), await urgent(["c2"])]).toEqual([
      [
        ["c2", true, 50],
        ["c3", true, 30],
        ["c1", true, 10],
      ],
      [
        ["c2", false, 50],
        ["c3", true, 30],
        ["c1", true, 10],
      ],
    ]);
  });
  it("（US-002）一覧の要対応のカードは、スレッドに回答が届くなどして最後の更新が変わると、最後の更新が新しい順の位置へ移る", async () => {
    const thread = (parentId: string, lastActivityAt: number) =>
      conversation({
        id: `${parentId}-thread`,
        kind: "thread",
        parentConversationId: parentId,
        title: "スレッド",
        runState: "idle",
        lastActivityAt,
      });
    const urgent = async (threadActivity: number) => {
      const board = await buildInbox(
        {
          projects: [
            project({
              conversations: [
                chatConversation("c1", { runState: "idle", lastActivityAt: 10 }),
                chatConversation("c2", { runState: "idle", lastActivityAt: 50 }),
                thread("c1", threadActivity),
              ],
            }),
          ],
        },
        deps,
        { allClosed: false },
      );
      return columnOf(board, "urgent")?.cards.map(({ id, lastActivityAt }) => [id, lastActivityAt]);
    };
    expect([await urgent(10), await urgent(60)]).toEqual([
      [
        ["c2", 50],
        ["c1", 10],
      ],
      [
        ["c1", 60],
        ["c2", 50],
      ],
    ]);
  });
  it("（US-002）一覧を開いたまま、AI が作業を進めても、開発者が要対応のカードを開いて読んでも、応答・設計・実装・PR のカラムで、カラムが変わらないカードの並びは変わらない", async () => {
    const working = (id: string, values: Partial<InboxConversation>, updated: boolean) =>
      chatConversation(id, {
        runState: "working",
        lastSeq: 1,
        lastReadSeq: updated ? 1 : 0,
        lastActivityAt: updated ? 60 : 10,
        events: [{ seq: 1, type: "assistant_text", payload: {}, createdAt: 10 }],
        ...values,
      });
    const conversations = (progressed: boolean) => [
      chatConversation("u", {
        runState: "idle",
        lastSeq: 1,
        lastReadSeq: progressed ? 1 : 0,
        lastActivityAt: 10,
        events: [{ seq: 1, type: "assistant_text", payload: {}, createdAt: 10 }],
      }),
      working("reply-1", {}, progressed),
      working("reply-2", {}, false),
      working("design-1", { stage: "design", stageChangedAt: 30 }, progressed),
      working("design-2", { stage: "design", stageChangedAt: 30 }, false),
      working("implement-1", { stage: "implement", stageChangedAt: 30 }, progressed),
      working("implement-2", { stage: "implement", stageChangedAt: 30 }, false),
      working(
        "pr-1",
        { stage: "implement", stageChangedAt: 30, pullRequests: [pullRequest({})] },
        progressed,
      ),
      working(
        "pr-2",
        { stage: "implement", stageChangedAt: 30, pullRequests: [pullRequest({})] },
        false,
      ),
    ];
    const boardOf = async (progressed: boolean) => {
      const board = await buildInbox(
        { projects: [project({ conversations: conversations(progressed) })] },
        deps,
        { allClosed: false },
      );
      return {
        urgent: columnOf(board, "urgent")?.cards.map(({ id, unread }) => [id, unread]),
        columns: ["reply", "design", "implement", "pr"].map((name) =>
          columnOf(board, name)?.cards.map(({ id, lastActivityAt }) => [id, lastActivityAt]),
        ),
      };
    };
    expect([await boardOf(false), await boardOf(true)]).toEqual([
      {
        urgent: [["u", true]],
        columns: [
          [
            ["reply-2", 10],
            ["reply-1", 10],
          ],
          [
            ["design-2", 10],
            ["design-1", 10],
          ],
          [
            ["implement-2", 10],
            ["implement-1", 10],
          ],
          [
            ["pr-2", 10],
            ["pr-1", 10],
          ],
        ],
      },
      {
        urgent: [["u", false]],
        columns: [
          [
            ["reply-2", 10],
            ["reply-1", 60],
          ],
          [
            ["design-2", 10],
            ["design-1", 60],
          ],
          [
            ["implement-2", 10],
            ["implement-1", 60],
          ],
          [
            ["pr-2", 10],
            ["pr-1", 60],
          ],
        ],
      },
    ]);
  });
  it.each([
    [10, false, 10],
    [11, false, 10],
    [11, true, 11],
  ])(
    "完了が %i 件のとき、全件の指定 %s では %i 枚を返し、枚数は全件を数える",
    async (count, allClosed, shown) => {
      const board = await buildInbox(
        {
          projects: [
            project({
              conversations: Array.from({ length: count }, (_, i) =>
                chatConversation(`c${i + 1}`, {
                  runState: "idle",
                  stage: "done",
                  stageManual: true,
                  stageChangedAt: i + 1,
                }),
              ),
            }),
          ],
        },
        deps,
        { allClosed },
      );
      const done = columnOf(board, "done");
      expect([done?.total, done?.cards.length, done?.cards[0]?.id, done?.cards.at(-1)?.id]).toEqual(
        [count, shown, `c${count}`, `c${count - shown + 1}`],
      );
    },
  );
  it("（US-078）実装のカードは、担当の会話のタイムラインの木の進捗の割合と、進行中のタスクの題名と木を足した時刻を持ち、読めなければどれも持たない", async () => {
    const read: string[] = [];
    const snapshot = {
      projects: [
        project({
          conversations: [chatConversation("impl", { runState: "working", stage: "implement" })],
        }),
      ],
    };
    const progressOf = async (value: import("../domain/ports").CardProgress | null) =>
      columnOf(
        await buildInbox(
          snapshot,
          {
            ...deps,
            progress: (ids) => {
              read.push(...ids);
              return value ? new Map(ids.map((id) => [id, value])) : new Map();
            },
          },
          { allClosed: false },
        ),
        "implement",
      )?.cards.map((c) => [c.progress, c.tree]);
    expect([
      await progressOf({ progress: 37.5, task: "レビューと修正", startedAt: 5 }),
      await progressOf(null),
      read,
    ]).toEqual([
      [[37.5, { task: "レビューと修正", startedAt: 5 }]],
      [[null, null]],
      ["impl", "impl"],
    ]);
  });
  it("（US-034）クレジットの購入が要るため会話が止まると、カードの状況の文と通知の本文に失敗の理由を出す", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("credits", { runState: "failed", stopReason: "credits_required" }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "urgent")?.cards).toEqual([
      card({
        key: "conversation:credits",
        id: "credits",
        title: "credits",
        sign: "decision",
        section: "decision",
        reason: "failed",
        status: "失敗: クレジットの購入が要ります",
        notice: "失敗: クレジットの購入が要ります",
        stage: "応答",
      }),
    ]);
  });
  it("（US-002）会話のカードは工程でカラムが決まり、要対応では補足に工程を出し、終了した会話は工程の分類によらず完了に出す", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("waiting-impl", { runState: "idle", stage: "implement" }),
              chatConversation("working-design", { stage: "design", stageChangedAt: 30 }),
              chatConversation("closed-impl", {
                stage: "done",
                stageManual: true,
                stageChangedAt: 50,
              }),
              chatConversation("closed-design", {
                stage: "design_completed",
                stageManual: true,
                stageChangedAt: 50,
              }),
              chatConversation("closed-reply", {
                stage: "done",
                stageManual: true,
                stageChangedAt: 50,
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(
      board.columns.map(({ name, cards }) => [
        name,
        cards.map((c) => [c.key, c.sign, c.stage, c.activity?.stageLabel ?? null]),
      ]),
    ).toEqual([
      ["urgent", [["conversation:waiting-impl", "instruction", "実装", null]]],
      ["reply", []],
      ["design", [["conversation:working-design", "working", null, "設計"]]],
      ["implement", []],
      ["merge", []],
      ["pr", []],
      ["pending", []],
      [
        "done",
        [
          ["conversation:closed-reply", "done", null, null],
          ["conversation:closed-impl", "done", null, null],
          ["conversation:closed-design", "done", null, null],
        ],
      ],
    ]);
  });
  it("完了にした会話の完了のカードは、完了にした時刻と最後の更新を持ち、状況の文を持たない", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("closed-impl", {
                lastActivityAt: 40,
                stage: "done",
                stageManual: true,
                stageChangedAt: 50,
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "done")?.cards).toEqual([
      card({
        key: "conversation:closed-impl",
        id: "closed-impl",
        title: "closed-impl",
        lastActivityAt: 40,
        stageLabel: "完了",
        stageChangedAt: 50,
      }),
    ]);
  });
  it("開いた PR を持つ会話のカードは、PR のカラムに待ちとして出て、PR の段階の行を持つ", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("pr-open", {
                runState: "idle",
                stage: "implement",
                pullRequests: [pullRequest({ checks: "running" })],
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "pr")?.cards).toEqual([
      card({
        key: "conversation:pr-open",
        id: "pr-open",
        title: "pr-open",
        sign: "waiting",
        section: "working",
        reason: "pr_waiting",
        status: "PR #12 · CI の実行中",
        pullRequests: "PR #12 · CI の実行中",
      }),
    ]);
  });
  it("すべて merge された PR を持つ閉じていない会話で完了も設計完了も知らせていないカードは、完了カラムに出ず要対応に指示待ちで出る", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("merged", {
                runState: "idle",
                stage: "implement",
                stageChangedAt: 100,
                pullRequests: [pullRequest({ state: "merged", mergedAt: 5_000 })],
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "done")?.cards).toEqual([]);
    expect(columnOf(board, "urgent")?.cards).toEqual([
      card({
        key: "conversation:merged",
        id: "merged",
        title: "merged",
        sign: "instruction",
        section: "instruction",
        reason: "turn_ended",
        stage: null,
        notice: "PR #12 · merge 済み",
        pullRequests: "PR #12 · merge 済み",
      }),
    ]);
  });
  it("すべて merge された PR を持つ作業中の会話のカードは、PR のカラムに残り PR の段階の行を持つ", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("merged-working", {
                runState: "working",
                stage: "implement",
                stageChangedAt: 100,
                pullRequests: [pullRequest({ state: "merged", mergedAt: 5_000 })],
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "pr")?.cards).toEqual([
      card({
        key: "conversation:merged-working",
        id: "merged-working",
        title: "merged-working",
        sign: "working",
        section: "working",
        reason: "working",
        pullRequests: "PR #12 · merge 済み",
        activity: {
          stage: "merged",
          stageLabel: "merge 済み",
          lastAction: "応答を作成中",
          lastActionAt: null,
        },
      }),
    ]);
  });
  it("完了の工程を知らせた会話のカードは、完了カラムに完了として出て、完了を知らせた時刻を持つ", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("done", {
                runState: "idle",
                stage: "done",
                stageChangedAt: 300,
                pullRequests: [pullRequest({ state: "merged", mergedAt: 5_000 })],
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "urgent")?.cards).toEqual([]);
    expect(columnOf(board, "pr")?.cards).toEqual([]);
    expect(columnOf(board, "done")?.cards).toEqual([
      card({
        key: "conversation:done",
        id: "done",
        title: "done",
        sign: "done",
        section: null,
        reason: null,
        stageLabel: "完了",
        stageChangedAt: 300,
        pullRequests: "PR #12 · merge 済み",
      }),
    ]);
  });
  it("PR を残したまま終了した会話のカードは、完了カラムに出て、PR の段階の行と PR を残した文を持つ", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("closed-pr", {
                stage: "done",
                stageManual: true,
                stageChangedAt: 40,
                pullRequests: [pullRequest({ checks: "running" })],
              }),
              chatConversation("closed-merged", {
                stage: "done",
                stageManual: true,
                stageChangedAt: 40,
                pullRequests: [pullRequest({ state: "merged", mergedAt: 5_000 })],
              }),
              chatConversation("withdrawn-pr", {
                stage: "withdrawn",
                stageManual: true,
                stageChangedAt: 30,
                pullRequests: [pullRequest({ checks: "failed" })],
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "done")?.cards).toEqual([
      card({
        key: "conversation:closed-pr",
        id: "closed-pr",
        title: "closed-pr",
        sign: "done",
        status: "PR を残して完了にした会話",
        pullRequests: "PR #12 · CI の実行中",
        stageLabel: "完了",
        stageChangedAt: 40,
      }),
      card({
        key: "conversation:closed-merged",
        id: "closed-merged",
        title: "closed-merged",
        sign: "done",
        pullRequests: "PR #12 · merge 済み",
        stageLabel: "完了",
        stageChangedAt: 40,
      }),
      card({
        key: "conversation:withdrawn-pr",
        id: "withdrawn-pr",
        title: "withdrawn-pr",
        sign: "done",
        status: "PR を残して取り下げの会話",
        pullRequests: "PR #12 · CI の失敗",
        stageLabel: "取り下げ",
        stageChangedAt: 30,
      }),
    ]);
  });
});

describe("設計完了のカード", () => {
  it("設計完了で AI が止まった会話は完了のカラムに設計完了として出し、確定時刻を持ち、終了した会話と完了時刻の新しい順に並べる", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("design", {
                runState: "idle",
                stage: "design_completed",
                stageChangedAt: 300,
              }),
              chatConversation("closed", {
                runState: "idle",
                stage: "done",
                stageManual: true,
                stageChangedAt: 200,
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "design")?.cards).toEqual([]);
    expect(columnOf(board, "urgent")?.cards).toEqual([]);
    expect(columnOf(board, "done")?.cards).toEqual([
      card({
        key: "conversation:design",
        id: "design",
        title: "design",
        sign: "done",
        section: null,
        reason: null,
        status: "",
        stage: null,
        stageLabel: "設計完了",
        stageChangedAt: 300,
        activity: null,
      }),
      card({
        key: "conversation:closed",
        id: "closed",
        title: "closed",
        sign: "done",
        section: null,
        reason: null,
        status: "",
        stage: null,
        stageLabel: "完了",
        stageChangedAt: 200,
        activity: null,
      }),
    ]);
  });

  it("設計完了も含めて完了のカラムは新しい順に 10 件を表示し、11 件目から畳む", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("design", {
                runState: "idle",
                stage: "design_completed",
                stageChangedAt: 100,
              }),
              ...Array.from({ length: 10 }, (_, index) =>
                chatConversation(`c${index + 1}`, {
                  runState: "idle",
                  stage: "done",
                  stageManual: true,
                  stageChangedAt: index + 1,
                }),
              ),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    const done = columnOf(board, "done")!;
    expect(done.total).toBe(11);
    expect(done.cards).toHaveLength(10);
    expect(done.cards.some((entry) => entry.id === "design")).toBe(true);
    expect(done.cards.every((entry) => entry.sign === "done")).toBe(true);
  });

  it("設計完了にした設計完了の会話も完了のカラムに出し、確定時刻を持つ", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("closed-design", {
                runState: "idle",
                stage: "design_completed",
                stageManual: true,
                stageChangedAt: 200,
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "done")?.cards).toEqual([
      card({
        key: "conversation:closed-design",
        id: "closed-design",
        title: "closed-design",
        stageLabel: "設計完了",
        stageChangedAt: 200,
        status: "",
      }),
    ]);
  });

  it("設計完了の会話は判断待ちの質問があっても終了した会話として完了のカラムに出し、要対応には出さない", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("design-question", {
                runState: "waiting_answer",
                stage: "design_completed",
                stageChangedAt: 100,
                questions: ["続けますか?"],
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "urgent")?.cards).toEqual([]);
    expect(columnOf(board, "done")?.cards).toEqual([
      card({
        key: "conversation:design-question",
        id: "design-question",
        title: "design-question",
        sign: "done",
        section: null,
        reason: null,
        status: "",
        stage: null,
        stageLabel: "設計完了",
        stageChangedAt: 100,
      }),
    ]);
  });

  it("（US-078）閉じていないカードに会話の作業時間を入れ、閉じたカードでは null にする", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("open", {
                runState: "working",
                stage: "implement",
                stageChangedAt: 10,
                workTime: { workTimeMs: 60_000, growingSince: 20 },
              }),
              chatConversation("closed", {
                stage: "done",
                stageManual: true,
                stageChangedAt: 30,
                workTime: { workTimeMs: 60_000, growingSince: null },
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    const cards = board.columns.flatMap((column) => column.cards);
    expect({
      open: cards.find(({ id }) => id === "open")?.workTime,
      closed: cards.find(({ id }) => id === "closed")?.workTime,
    }).toEqual({
      open: { workTimeMs: 60_000, growingSince: 20 },
      closed: null,
    });
  });

  it("（US-093）マージ中の閉じていない会話は、工程が完了でもセクションによらずマージ承認のカラムに作業中の記号で置き、閉じた会話は完了のカラムに置く", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("done-merging", {
                runState: "idle",
                stage: "done",
                stageChangedAt: 100,
                merge: {
                  state: "merging",
                  startedAt: 1000,
                  phase: "closing_issues",
                  issue: 12,
                },
              }),
              chatConversation("section-merging", {
                runState: "waiting_answer",
                stage: "merge_approval",
                stageChangedAt: 100,
                questions: ["まだ?"],
                merge: { state: "merging", startedAt: 2000, phase: "pushing", issue: null },
              }),
              chatConversation("closed-merging", {
                stage: "done",
                stageManual: true,
                stageChangedAt: 50,
                merge: { state: "merging", startedAt: 3000, phase: "preparing", issue: null },
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(
      Object.fromEntries(
        (columnOf(board, "merge")?.cards ?? []).map(({ id, sign, merge }) => [id, { sign, merge }]),
      ),
    ).toEqual({
      "done-merging": {
        sign: "working",
        merge: { state: "merging", startedAt: 1000, phase: "closing_issues", issue: 12 },
      },
      "section-merging": {
        sign: "working",
        merge: { state: "merging", startedAt: 2000, phase: "pushing", issue: null },
      },
    });
    expect(columnOf(board, "done")?.cards.map(({ id, sign }) => ({ id, sign }))).toEqual([
      { id: "closed-merging", sign: "done" },
    ]);
    expect(columnOf(board, "urgent")?.cards).toEqual([]);
  });

  it("（US-093）マージ待ちのカードは、会話が作業中でも idle でも status に「マージ待ち (<位置>番目)」を入れる", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("waiting-idle", {
                runState: "idle",
                stage: "merge_approval",
                merge: { state: "queued", position: 2 },
              }),
              chatConversation("waiting-working", {
                runState: "working",
                stage: "merge_approval",
                merge: { state: "queued", position: 1 },
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(
      Object.fromEntries(
        (columnOf(board, "merge")?.cards ?? []).map(({ id, status, section, reason }) => [
          id,
          { status, section, reason },
        ]),
      ),
    ).toEqual({
      "waiting-idle": { status: "マージ待ち (2番目)", section: null, reason: null },
      "waiting-working": { status: "マージ待ち (1番目)", section: "working", reason: "working" },
    });
  });
});

describe("PR の自動マージの人間の判断待ちのカード", () => {
  it("（US-093）判断待ちの行を除き、要対応の指示待ちに出して理由を出し、PR の段階の行を添える", async () => {
    const reason = "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。";
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              conversation({
                id: "waiting",
                title: "レビュー待ち",
                runState: "idle",
                stage: "merge_approval",
                pullRequests: [pullRequest({ reviewDecision: "REVIEW_REQUIRED" })],
                prMerge: { state: "waiting_human", number: 12, reason, cause: null },
              }),
              conversation({
                id: "decision",
                title: "質問待ち",
                runState: "waiting_answer",
                stage: "merge_approval",
                questions: ["どれにしますか?"],
                pullRequests: [pullRequest({ reviewDecision: "REVIEW_REQUIRED" })],
                prMerge: { state: "waiting_human", number: 12, reason, cause: null },
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    const urgent = columnOf(board, "urgent")?.cards ?? [];
    expect(urgent.map((entry) => [entry.id, entry.sign, entry.status])).toEqual([
      ["waiting", "instruction", reason],
      ["decision", "decision", "質問 1 件: どれにしますか?"],
    ]);
    expect(urgent[0]).toMatchObject({
      pullRequests: "PR #12 · レビューの依頼が要る",
      notice: reason,
      prMerge: { state: "waiting_human", number: 12, reason, cause: null },
    });
    expect(columnOf(board, "merge")?.cards).toEqual([]);
  });
});

describe("PR の自動マージ中で完了になったカード", () => {
  it("（US-093）PR をマージして issue を閉じているあいだは、PR のカラムに置き、PR の段階の行を状況の欄に出す", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              conversation({
                id: "merging",
                title: "在庫 CSV を直す",
                runState: "idle",
                stage: "done",
                stageChangedAt: 100,
                pullRequests: [pullRequest({ state: "merged", mergedAt: 100 })],
                prMerge: { state: "merging", number: 12, reason: null, cause: null },
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(columnOf(board, "pr")?.cards).toEqual([
      expect.objectContaining({
        id: "merging",
        sign: "waiting",
        status: "PR #12 · merge 済み",
        pullRequests: "PR #12 · merge 済み",
      }),
    ]);
    expect(columnOf(board, "done")?.cards).toEqual([]);
    expect(columnOf(board, "urgent")?.cards).toEqual([]);
  });
});

describe("worktree の準備のカード", () => {
  it("作成中と失敗の会話は、カードの状況を準備の状態にし、失敗の理由を 120 字で切って statusDetail に入れる", async () => {
    const long = `fatal: ${"x".repeat(200)}`;
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("prep", {
                runState: "idle",
                lastActivityAt: 10,
                worktreePreparation: { state: "preparing", error: null },
              }),
              chatConversation("fail", {
                runState: "idle",
                lastActivityAt: 20,
                worktreePreparation: { state: "failed", error: long },
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    const urgent = columnOf(board, "urgent")?.cards ?? [];
    expect(
      urgent
        .map(({ id, sign, status, statusDetail }) => ({ id, sign, status, statusDetail }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual([
      {
        id: "fail",
        sign: "instruction",
        status: "worktree を作成できませんでした",
        statusDetail: `${long.slice(0, 120)}…`,
      },
      {
        id: "prep",
        sign: "instruction",
        status: "worktree を作成中",
        statusDetail: "",
      },
    ]);
  });
  it("手動でステータスを設定した会話では、そのステータスのカラムと記号を優先する", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("manual", {
                runState: "idle",
                stage: "implement",
                stageManual: true,
                worktreePreparation: { state: "preparing", error: null },
              }),
            ],
          }),
        ],
      },
      deps,
      { allClosed: false },
    );
    expect(
      columnOf(board, "implement")?.cards.map(({ id, sign, status }) => ({ id, sign, status })),
    ).toEqual([{ id: "manual", sign: "waiting", status: "worktree を作成中" }]);
  });
});
