import { ok } from "neverthrow";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { ConversationStage } from "../../../../shared/activity/stage";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { AppToolRegistry } from "../../../../shared/agent-tools";
import { SqliteConversationStore } from "./sqlite-conversation-store";
import { registerStageTool } from "./stage-tool";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture(stage: ConversationStage | null) {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  cleanups.push(() => {
    database.close();
    removeTempHome(home);
  });
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','p','/tmp','main','w')",
    )
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,cwd,stage,stage_changed_at) VALUES ('c','p','chat','/tmp',?,?)",
    )
    .run(stage, stage === null ? null : 100);
  const changed: string[] = [];
  const registry = new AppToolRegistry();
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  registerStageTool(registry, {
    conversation: () => ({ worktreeId: null, cwd: "/tmp", lastSeq: 0 }),
    worktree: () => null,
    uncommittedChanges: async () => ok([]),
    headCommit: async () => ok("0".repeat(40)),
    countedPullRequests: () => 0,
    resolvingSince: () => null,
    report: (id, next) => {
      const current = store.conversationStage(id);
      if (current === null || current.closedAt !== null || (current.stage ?? "reply") === next)
        return "unchanged";
      store.saveConversationStage(id, next, 500);
      return "recorded";
    },
    changed: (id) => changed.push(id),
    queueChanged: () => {},
    wakeQueue: () => {},
    log: () => {},
  });
  const tool = registry.all("chat").find((t) => t.name === "report_conversation_stage")!;
  return {
    changed,
    registry,
    report: (stage: unknown) => tool.handler({ stage }, { conversationId: "c", projectId: "p" }),
    saved: () =>
      database.sqlite
        .prepare("SELECT stage, stage_changed_at AS changedAt FROM conversations WHERE id='c'")
        .get(),
  };
}

describe("会話の工程を知らせるツール", () => {
  it("開いている会話で、今と違う工程を知らせると、工程と受けた時刻を書いて変化を知らせる", async () => {
    const f = fixture("implement");
    expect(await f.report("impl_review")).toEqual({ text: "記録しました", isError: false });
    expect(f.saved()).toEqual({ stage: "impl_review", changedAt: 500 });
    expect(f.changed).toEqual(["c"]);
  });

  it("完了の工程を知らせると、工程を done に書いて変化を知らせる", async () => {
    const f = fixture("implement");
    expect(await f.report("done")).toEqual({ text: "記録しました", isError: false });
    expect(f.saved()).toEqual({ stage: "done", changedAt: 500 });
    expect(f.changed).toEqual(["c"]);
  });

  it.each([
    ["今と同じ工程", "implement", "implement"],
    ["空の工程に応答", null, "reply"],
  ] as const)(
    "開いている会話で%sを知らせると、何も書かずに記録しましたと返す",
    async (_case, stage, reported) => {
      const f = fixture(stage);
      expect(await f.report(reported)).toEqual({ text: "記録しました", isError: false });
      expect(f.saved()).toEqual({ stage, changedAt: stage === null ? null : 100 });
      expect(f.changed).toEqual([]);
    },
  );

  it.each(["triage", "design_completed"] as const)(
    "範囲の外の工程 %s は受け付けず、工程を変えない",
    async (stage) => {
      const f = fixture(null);
      expect(await f.report(stage)).toEqual({
        text: "工程は reply・design・design_review・implement・impl_review・merge_approval・done のどれかを指定してください",
        isError: true,
      });
      expect(f.saved()).toEqual({ stage: null, changedAt: null });
      expect(f.changed).toEqual([]);
    },
  );

  it("開発者が始めた会話には、許可の確認なしで使えるツールとして渡す", () => {
    const f = fixture(null);
    expect(f.registry.all("chat").map((t) => [t.name, t.autoAllow])).toEqual([
      ["report_conversation_stage", true],
    ]);
  });

  it("入力スキーマは issues を正の整数の配列として AI に伝える", () => {
    const f = fixture(null);
    const tool = f.registry.all("chat").find((t) => t.name === "report_conversation_stage")!;
    expect(z.toJSONSchema(z.strictObject(tool.input), { io: "input" })).toMatchObject({
      properties: {
        issues: {
          type: "array",
          items: { type: "integer", exclusiveMinimum: 0 },
        },
      },
    });
  });

  it("入力スキーマは auto_merge を真偽値として AI に伝え、auto_merge 付きの入力を受け付ける", () => {
    const f = fixture(null);
    const tool = f.registry.all("chat").find((t) => t.name === "report_conversation_stage")!;
    expect(z.toJSONSchema(z.strictObject(tool.input), { io: "input" })).toMatchObject({
      properties: {
        auto_merge: { type: "boolean" },
      },
    });
    expect(
      z.strictObject(tool.input).safeParse({ stage: "merge_approval", auto_merge: true }).success,
    ).toBe(true);
  });
});
