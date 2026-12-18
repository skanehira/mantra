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
    threadAnswers: 0,
    activity: null,
    progress: null,
    tree: null,
    pullRequests: null,
    mergedAt: null,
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
  it("（US-002）会話のカードは工程でカラムが決まり、要対応では補足に工程を出し、閉じた会話は PR・実装・完了の分類だけを完了に出す", async () => {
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
      ["done", [["conversation:closed-impl", "done", null, null]]],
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
  it("すべて merge された PR を持つ閉じていない会話のカードは、完了カラムに完了として出て、merge の時刻を持つ", async () => {
    const board = await buildInbox(
      {
        projects: [
          project({
            conversations: [
              chatConversation("merged", {
                runState: "idle",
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
        key: "conversation:merged",
        id: "merged",
        title: "会話: merged",
        sign: "done",
        section: null,
        reason: null,
        mergedAt: 5_000,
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
