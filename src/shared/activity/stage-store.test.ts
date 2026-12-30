import Database from "better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import {
  appendStageEvent,
  lastStageEventStage,
  readMinimalStagePullRequests,
  recordStageIfChanged,
} from "./stage-store";

function database(): Database.Database {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      stage TEXT,
      stage_changed_at INTEGER,
      stage_manual INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE conversation_pull_requests (
      conversation_id TEXT NOT NULL,
      url TEXT NOT NULL,
      number INTEGER NOT NULL,
      state TEXT,
      merged_at INTEGER
    );
    CREATE TABLE conversation_stage_events (
      conversation_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      stage TEXT NOT NULL,
      trigger TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, seq)
    );
  `);
  return sqlite;
}

function insertConversation(
  sqlite: Database.Database,
  row: {
    id: string;
    kind?: string;
    stage?: string | null;
    stageChangedAt?: number | null;
    stageManual?: number;
  },
): void {
  sqlite
    .prepare(
      "INSERT INTO conversations (id, kind, stage, stage_changed_at, stage_manual) VALUES (?, ?, ?, ?, ?)",
    )
    .run(
      row.id,
      row.kind ?? "chat",
      row.stage ?? null,
      row.stageChangedAt ?? null,
      row.stageManual ?? 0,
    );
}

function stageEvents(sqlite: Database.Database, conversationId: string) {
  return sqlite
    .prepare(
      "SELECT seq, stage, trigger, at FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
    )
    .all(conversationId);
}

describe("会話の工程の記録", () => {
  it("求めた工程が最後の記録と違うとき、指定したきっかけと時刻で 1 行足す", () => {
    const sqlite = database();
    insertConversation(sqlite, { id: "c1", stage: "design" });

    recordStageIfChanged(sqlite, { conversationId: "c1", trigger: "report", at: 100 });

    expect(stageEvents(sqlite, "c1")).toEqual([
      { seq: 1, stage: "design", trigger: "report", at: 100 },
    ]);
  });

  it("求めた工程が最後の記録と同じときは足さない", () => {
    const sqlite = database();
    insertConversation(sqlite, { id: "c1", stage: "design" });
    appendStageEvent(sqlite, { conversationId: "c1", stage: "design", trigger: "report", at: 100 });

    recordStageIfChanged(sqlite, { conversationId: "c1", trigger: "merge", at: 200 });

    expect(stageEvents(sqlite, "c1")).toHaveLength(1);
  });

  it("履歴の続きの番号で足す", () => {
    const sqlite = database();
    insertConversation(sqlite, { id: "c1", stage: "implement" });
    appendStageEvent(sqlite, { conversationId: "c1", stage: "reply", trigger: "report", at: 100 });
    appendStageEvent(sqlite, { conversationId: "c1", stage: "design", trigger: "report", at: 200 });

    recordStageIfChanged(sqlite, { conversationId: "c1", trigger: "merge", at: 300 });

    expect(stageEvents(sqlite, "c1")).toEqual([
      { seq: 1, stage: "reply", trigger: "report", at: 100 },
      { seq: 2, stage: "design", trigger: "report", at: 200 },
      { seq: 3, stage: "implement", trigger: "merge", at: 300 },
    ]);
  });

  it("open の PR がある会話の工程は PR として記録する", () => {
    const sqlite = database();
    insertConversation(sqlite, { id: "c1", stage: "implement", stageChangedAt: 50 });
    sqlite
      .prepare(
        "INSERT INTO conversation_pull_requests (conversation_id, url, number, state, merged_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("c1", "https://github.com/o/r/pull/1", 1, "open", null);

    recordStageIfChanged(sqlite, { conversationId: "c1", trigger: "pull_request", at: 100 });

    expect(stageEvents(sqlite, "c1")).toEqual([
      { seq: 1, stage: "pr", trigger: "pull_request", at: 100 },
    ]);
  });

  it("PR がすべて merge 済みで工程を記録した時刻より後に merge されたときは merge 済みとして記録する", () => {
    const sqlite = database();
    insertConversation(sqlite, { id: "c1", stage: "implement", stageChangedAt: 50 });
    sqlite
      .prepare(
        "INSERT INTO conversation_pull_requests (conversation_id, url, number, state, merged_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("c1", "https://github.com/o/r/pull/1", 1, "merged", 80);

    recordStageIfChanged(sqlite, { conversationId: "c1", trigger: "pull_request", at: 100 });

    expect(stageEvents(sqlite, "c1")).toEqual([
      { seq: 1, stage: "merged", trigger: "pull_request", at: 100 },
    ]);
  });

  it("会話が無いときは何も足さない", () => {
    const sqlite = database();

    recordStageIfChanged(sqlite, { conversationId: "missing", trigger: "report", at: 100 });

    expect(stageEvents(sqlite, "missing")).toEqual([]);
  });

  it("最後の工程の記録が無いときは null を返す", () => {
    const sqlite = database();

    expect(lastStageEventStage(sqlite, "c1")).toBeNull();
  });
});

describe("工程の判定に使う PR の読み取り", () => {
  it("PR を番号と URL の順に読み、判定に使わない項目は既定値にする", () => {
    const sqlite = database();
    const insert = sqlite.prepare(
      "INSERT INTO conversation_pull_requests (conversation_id, url, number, state, merged_at) VALUES (?, ?, ?, ?, ?)",
    );
    insert.run("c1", "https://github.com/o/r/pull/2", 2, "open", null);
    insert.run("c1", "https://github.com/o/r/pull/1", 1, "merged", 90);

    expect(readMinimalStagePullRequests(sqlite, "c1")).toEqual([
      {
        number: 0,
        state: "merged",
        isDraft: false,
        reviewDecision: "",
        reviewRequested: false,
        checks: null,
        mergedAt: 90,
        fetchError: "",
      },
      {
        number: 0,
        state: "open",
        isDraft: false,
        reviewDecision: "",
        reviewRequested: false,
        checks: null,
        mergedAt: null,
        fetchError: "",
      },
    ]);
  });
});
