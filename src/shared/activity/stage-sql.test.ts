import Database from "better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { decideConversationStage, type StageConversation, type StagePullRequest } from "./stage";
import { chatCompletedSql, conversationEndedSql } from "./stage-sql";

const pr = (state: string | null): StagePullRequest => ({
  number: 1,
  state,
  isDraft: false,
  reviewDecision: "",
  reviewRequested: false,
  checks: null,
  mergedAt: 100,
  fetchError: "",
});

function database(): Database.Database {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      parent_conversation_id TEXT,
      stage TEXT,
      stage_manual INTEGER NOT NULL DEFAULT 0,
      closed_at INTEGER
    );
    CREATE TABLE conversation_pull_requests (
      conversation_id TEXT NOT NULL,
      state TEXT
    );
  `);
  return sqlite;
}

function decided(conversation: StageConversation, prStates: (string | null)[]) {
  const { stage } = decideConversationStage({
    conversation,
    pullRequests: prStates.map(pr),
  });
  return {
    ended: stage === "done" || stage === "design_completed" || stage === "withdrawn",
    completed: stage === "done" || stage === "design_completed",
  };
}

type ChatCase = {
  name: string;
  stage: StageConversation["stage"];
  manual: boolean;
  prStates: (string | null)[];
};

describe("工程の終了と完了の SQL は会話の工程の決め方と一致する", () => {
  it.each<ChatCase>([
    { name: "完了で PR が無い", stage: "done", manual: false, prStates: [] },
    { name: "完了で PR をまだ読めていない", stage: "done", manual: false, prStates: [null] },
    { name: "完了で open の PR がある", stage: "done", manual: false, prStates: ["open"] },
    { name: "完了で PR が merge 済み", stage: "done", manual: false, prStates: ["merged"] },
    { name: "完了で PR が閉じている", stage: "done", manual: false, prStates: ["closed"] },
    { name: "完了で PR が見つからない", stage: "done", manual: false, prStates: ["not_found"] },
    {
      name: "完了で merge 済みと読めていない PR が混ざる",
      stage: "done",
      manual: false,
      prStates: ["merged", null],
    },
    {
      name: "設計完了で PR をまだ読めていない",
      stage: "design_completed",
      manual: false,
      prStates: [null],
    },
    {
      name: "設計完了で PR が merge 済み",
      stage: "design_completed",
      manual: false,
      prStates: ["merged"],
    },
    {
      name: "完了で手動の印があり open の PR がある",
      stage: "done",
      manual: true,
      prStates: ["open"],
    },
    {
      name: "取り下げで PR をまだ読めていない",
      stage: "withdrawn",
      manual: false,
      prStates: [null],
    },
    { name: "実装で PR をまだ読めていない", stage: "implement", manual: false, prStates: [null] },
    { name: "工程が空で PR をまだ読めていない", stage: null, manual: false, prStates: [null] },
  ])(
    "チャットが $name のとき、終了と完了は工程の決め方と一致する",
    ({ stage, manual, prStates }) => {
      const sqlite = database();
      try {
        sqlite
          .prepare(
            "INSERT INTO conversations (id, kind, stage, stage_manual) VALUES ('c', 'chat', ?, ?)",
          )
          .run(stage, manual ? 1 : 0);
        const insertPr = sqlite.prepare(
          "INSERT INTO conversation_pull_requests (conversation_id, state) VALUES ('c', ?)",
        );
        for (const state of prStates) insertPr.run(state);
        const row = sqlite
          .prepare(
            `SELECT ${conversationEndedSql("c")} AS ended, ${chatCompletedSql("c")} AS completed FROM conversations c WHERE c.id = 'c'`,
          )
          .get();
        const expected = decided(
          { kind: "chat", stage, stageChangedAt: null, stageManual: manual },
          prStates,
        );
        expect(row).toEqual({
          ended: expected.ended ? 1 : 0,
          completed: expected.completed ? 1 : 0,
        });
      } finally {
        sqlite.close();
      }
    },
  );

  it.each<{
    name: string;
    closedAt: number | null;
    parentStage: StageConversation["stage"];
    parentManual: boolean;
    prStates: (string | null)[];
  }>([
    {
      name: "閉じておらず、元の会話が完了で PR をまだ読めていない",
      closedAt: null,
      parentStage: "done",
      parentManual: false,
      prStates: [null],
    },
    {
      name: "閉じておらず、元の会話が完了で PR が merge 済み",
      closedAt: null,
      parentStage: "done",
      parentManual: false,
      prStates: ["merged"],
    },
    {
      name: "閉じておらず、元の会話が完了で手動の印があり open の PR がある",
      closedAt: null,
      parentStage: "done",
      parentManual: true,
      prStates: ["open"],
    },
    {
      name: "閉じておらず、元の会話が取り下げ",
      closedAt: null,
      parentStage: "withdrawn",
      parentManual: false,
      prStates: [null],
    },
    {
      name: "閉じておらず、元の会話が実装",
      closedAt: null,
      parentStage: "implement",
      parentManual: false,
      prStates: [null],
    },
    {
      name: "閉じていて、元の会話が実装",
      closedAt: 50,
      parentStage: "implement",
      parentManual: false,
      prStates: [],
    },
    {
      name: "閉じておらず、元の会話が完了で PR が無い",
      closedAt: null,
      parentStage: "done",
      parentManual: false,
      prStates: [],
    },
  ])(
    "スレッドが $name のとき、終了は元の会話の終了と一致し、完了にならない",
    ({ closedAt, parentStage, parentManual, prStates }) => {
      const sqlite = database();
      try {
        sqlite
          .prepare(
            "INSERT INTO conversations (id, kind, stage, stage_manual) VALUES ('p', 'chat', ?, ?)",
          )
          .run(parentStage, parentManual ? 1 : 0);
        sqlite
          .prepare(
            "INSERT INTO conversations (id, kind, parent_conversation_id, closed_at) VALUES ('t', 'thread', 'p', ?)",
          )
          .run(closedAt);
        const insertPr = sqlite.prepare(
          "INSERT INTO conversation_pull_requests (conversation_id, state) VALUES ('p', ?)",
        );
        for (const state of prStates) insertPr.run(state);
        const row = sqlite
          .prepare(
            `SELECT ${conversationEndedSql("t")} AS ended, ${chatCompletedSql("t")} AS completed FROM conversations t WHERE t.id = 't'`,
          )
          .get();
        const parent = decided(
          { kind: "chat", stage: parentStage, stageChangedAt: null, stageManual: parentManual },
          prStates,
        );
        expect(row).toEqual({
          ended: closedAt !== null || parent.ended ? 1 : 0,
          completed: 0,
        });
      } finally {
        sqlite.close();
      }
    },
  );
});
