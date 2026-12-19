import { err } from "neverthrow";
import { describe, expect, it } from "vite-plus/test";
import type { InboxCard, InboxResponse } from "../../../../shared/inbox/schema";
import type { InboxConversation, InboxDependencies, InboxProject } from "../domain/ports";
import { buildInbox } from "./build-inbox";

const deps: InboxDependencies = {
  repository: {
    load: () => err({ code: "internal", message: "使わない" }),
    loadSwitcher: () => err({ code: "internal", message: "使わない" }),
  },
  resetTime: () => "12:34",
};
function conversation(values: Partial<InboxConversation> = {}): InboxConversation {
  return {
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
    pullRequests: [],
    stageEvents: [],
    backgroundWait: null,
    backgroundTasks: 0,
    events: [],
    questions: [],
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
    checks: "none",
    mergedAt: null,
    headCommit: "abc",
    fetchError: "",
    ...values,
  };
}
function project(values: Partial<InboxProject>): InboxProject {
  return { id: "p", name: "shop-api", conversations: [], ...values };
}
function card(values: Partial<InboxCard>): InboxCard {
  return {
    key: "conversation:impl",
    id: "impl",
    project: { id: "p", name: "shop-api" },
    title: "会話: impl",
    sign: "done",
    section: null,
    reason: null,
    status: "",
    notice: "",
    stage: null,
    unread: false,
    lastActivityAt: 10,
    closedAt: null,
    designCompletedAt: null,
    threadAnswers: 0,
    activity: null,
    progress: null,
    tree: null,
    pullRequests: null,
    doneAt: null,
    ...values,
  };
}
const columnOf = (board: InboxResponse, name: string) =>
  board.columns.find((column) => column.name === name);

describe("ボードの組み立て", () => {
  it("（US-002）一覧のボードは 6 つのカラムを左から決まった順で返す", async () => {
    const board = await buildInbox({ projects: [project({})] }, deps, { allClosed: false });
    expect(board.columns.map(({ name }) => name)).toEqual([
      "urgent",
      "reply",
      "design",
      "implement",
      "pr",
      "done",
    ]);
  });
  it("（US-002）開いたままの会話のカードは、AI が作業を進めても、読んでもカラムと並びが変わらない", async () => {
    const chat = (id: string, runState: string, lastReadSeq: number, lastActivityAt: number) =>
      chatConversation(id, {
        runState,
        lastSeq: 1,
        lastReadSeq,
        lastActivityAt,
        events: [{ seq: 1, type: "assistant_text", payload: {}, createdAt: 10 }],
      });
    const columns = async (conversations: InboxConversation[]) => {
      const board = await buildInbox({ projects: [project({ conversations })] }, deps, {
        allClosed: false,
      });
      return ["urgent", "reply"].map((name) =>
        columnOf(board, name)?.cards.map((c) => [c.key, c.section, c.unread, c.lastActivityAt]),
      );
    };
    const before = await columns([
      chat("c1", "idle", 1, 10),
      chat("c2", "idle", 1, 10),
      chat("c3", "idle", 1, 10),
      chat("c4", "working", 1, 10),
      chat("c5", "working", 1, 10),
    ]);
    const after = await columns([
      chat("c1", "idle", 0, 10),
      chat("c2", "idle", 1, 50),
      chat("c3", "idle", 1, 10),
      chat("c4", "working", 1, 60),
      chat("c5", "working", 1, 10),
    ]);
    expect([before, after]).toEqual([
      [
        [
          ["conversation:c3", "instruction", false, 10],
          ["conversation:c2", "instruction", false, 10],
          ["conversation:c1", "instruction", false, 10],
        ],
        [
          ["conversation:c5", "working", false, 10],
          ["conversation:c4", "working", false, 10],
        ],
      ],
      [
        [
          ["conversation:c3", "instruction", false, 10],
          ["conversation:c2", "instruction", false, 50],
          ["conversation:c1", "instruction", true, 10],
        ],
        [
          ["conversation:c5", "working", false, 10],
          ["conversation:c4", "working", false, 60],
        ],
      ],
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
                  stage: "implement",
                  closedAt: i + 1,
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
        title: "会話: credits",
        sign: "decision",
        section: "decision",
        reason: "failed",
        status: "失敗: クレジットの購入が要ります",
        notice: "失敗: クレジットの購入が要ります",
        stage: "応答",
      }),
    ]);
  });
  it("（US-002）会話のカードは工程でカラムが決まり、要対応では補足に工程を出し、閉じた会話は工程の分類によらず完了に出す", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("waiting-impl", { runState: "idle", stage: "implement" }),
              chatConversation("working-design", { stage: "design", stageChangedAt: 30 }),
              chatConversation("closed-impl", { closedAt: 50, stage: "implement" }),
              chatConversation("closed-design", { closedAt: 50, stage: "design" }),
              chatConversation("closed-reply", { closedAt: 50 }),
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
      ["pr", []],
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
  it("実装の工程のまま閉じた会話の完了のカードは、会話の閉じた時刻と最後の更新を持ち、状況の文を持たない", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("closed-impl", {
                closedAt: 50,
                lastActivityAt: 40,
                stage: "impl_review",
                stageChangedAt: 30,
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
        title: "会話: closed-impl",
        lastActivityAt: 40,
        closedAt: 50,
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
        title: "会話: pr-open",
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
                stageEvents: [{ stage: "merged", at: 5_000 }],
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
        title: "会話: merged",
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
                stageEvents: [{ stage: "merged", at: 5_000 }],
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
        title: "会話: merged-working",
        sign: "working",
        section: "working",
        reason: "working",
        pullRequests: "PR #12 · merge 済み",
        activity: {
          stage: "merged",
          stageLabel: "merge 済み",
          stageStartedAt: 5_000,
          lastAction: "応答を作成中",
          lastActionAt: null,
        },
      }),
    ]);
  });
  it("完了の工程を知らせた閉じていない会話のカードは、完了カラムに完了として出て、完了を知らせた時刻を持つ", async () => {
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
        title: "会話: done",
        sign: "done",
        section: null,
        reason: null,
        doneAt: 300,
      }),
    ]);
  });
  it("PR を残したまま閉じた会話のカードは、完了カラムに出て、PR の段階の行と PR を残して閉じた文を持つ", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("closed-pr", {
                closedAt: 40,
                stage: "implement",
                pullRequests: [pullRequest({ checks: "running" })],
              }),
              chatConversation("closed-merged", {
                closedAt: 40,
                stage: "implement",
                pullRequests: [pullRequest({ state: "merged", mergedAt: 5_000 })],
                stageEvents: [{ stage: "merged", at: 5_000 }],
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
        title: "会話: closed-pr",
        sign: "done",
        status: "PR を残して閉じた会話",
        pullRequests: "PR #12 · CI の実行中",
        closedAt: 40,
      }),
      card({
        key: "conversation:closed-merged",
        id: "closed-merged",
        title: "会話: closed-merged",
        sign: "done",
        pullRequests: "PR #12 · merge 済み",
        closedAt: 40,
      }),
    ]);
  });
});

describe("設計完了のカード", () => {
  it("設計完了で AI が止まった会話は完了のカラムに設計完了として出し、確定時刻を持ち、閉じた会話と完了時刻の新しい順に並べる", async () => {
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
                stage: "implement",
                stageChangedAt: 100,
                closedAt: 200,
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
        title: "会話: design",
        sign: "done",
        section: null,
        reason: null,
        status: "",
        stage: null,
        closedAt: null,
        designCompletedAt: 300,
        doneAt: null,
        activity: null,
      }),
      card({
        key: "conversation:closed",
        id: "closed",
        title: "会話: closed",
        sign: "done",
        section: null,
        reason: null,
        status: "",
        stage: null,
        closedAt: 200,
        designCompletedAt: null,
        doneAt: null,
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
                  stage: "implement",
                  closedAt: index + 1,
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

  it("閉じた設計完了の会話は完了のカラムに出し、設計完了の確定時刻は持たない", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("closed-design", {
                runState: "idle",
                stage: "design_completed",
                stageChangedAt: 100,
                closedAt: 200,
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
        title: "会話: closed-design",
        closedAt: 200,
        designCompletedAt: null,
        status: "",
      }),
    ]);
  });

  it("設計完了の会話でも判断が必要なら要対応に出し、完了のカラムには出さない", async () => {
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
    expect(columnOf(board, "urgent")?.cards).toEqual([
      card({
        key: "conversation:design-question",
        id: "design-question",
        title: "会話: design-question",
        sign: "decision",
        section: "decision",
        reason: "question",
        status: "質問 1 件: 続けますか?",
        notice: "続けますか?",
        stage: "設計完了",
        designCompletedAt: 100,
      }),
    ]);
    expect(columnOf(board, "done")?.cards).toEqual([]);
  });
});
