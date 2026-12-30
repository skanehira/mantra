import { completion } from "../../../../test/completion";
import { err, ok } from "neverthrow";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import {
  conversations,
  projects,
  taskCategories,
  timelineEntries,
} from "../../../../shared/db/schema";
import { ManualClock } from "../../../../test/manual-clock";
import type { CompleteParams } from "../../../../shared/agent-port";
import {
  classificationTargets,
  classifyIntervalMs,
  createTaskCategoryClassifier,
} from "../usecase/classify-task-categories";
import { taskCategoryPrompt, taskCategorySystem } from "../domain/task-category-prompt";
import { createTaskCategoryRepository } from "./sqlite-task-categories";

let home: string;
let database: OpenedDatabase;
beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  database.db
    .insert(projects)
    .values({ id: "p", workspaceId: "w", name: "在庫", path: home, defaultBranch: "main" })
    .run();
  database.db
    .insert(conversations)
    .values({ id: "c1", projectId: "p", kind: "chat", cwd: home })
    .run();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

function entry(seq: number, ops: unknown[]) {
  database.db
    .insert(timelineEntries)
    .values({ conversationId: "c1", phase: 1, seq, at: seq, toolUseId: `call-${seq}`, ops })
    .run();
}

it("分類の無い完了したタスクを、起動のときと 10 分ごとに小さいモデルで振り分けて保存し、題名を変えると振り分け直す", async () => {
  entry(1, [
    { op: "add", id: "a", title: "調べる", status: "completed" },
    { op: "add", id: "b", title: "試す", status: "completed", category: "test" },
    { op: "add", id: "c", title: "書く", status: "in_progress" },
  ]);
  const clock = new ManualClock(1_000);
  const calls: Omit<CompleteParams, "signal">[] = [];
  const answers = ['[{"id":1,"category":"read"}]', '[{"id":1,"category":"review"}]'];
  const classifier = createTaskCategoryClassifier({
    repo: createTaskCategoryRepository(() => database),
    agent: {
      async complete({ signal: _signal, ...params }) {
        calls.push(params);
        return ok(completion(answers[calls.length - 1]!, 1, 1));
      },
    },
    clock,
    log: () => {},
  });
  const rows = () => database.db.select().from(taskCategories).all();

  classifier.start();
  await classifier.idle();
  const first = rows();
  entry(2, [{ op: "update", id: "a", title: "調べ直す" }]);
  await clock.advance(classifyIntervalMs - 1);
  const callsBeforeInterval = calls.length;
  await clock.advance(1);
  await classifier.idle();
  await classifier.stop();

  expect({ first, callsBeforeInterval, last: rows(), calls }).toEqual({
    first: [
      {
        conversationId: "c1",
        taskId: "a",
        title: "調べる",
        category: "read",
        failures: 0,
        classifiedAt: 1_000,
      },
    ],
    callsBeforeInterval: 1,
    last: [
      {
        conversationId: "c1",
        taskId: "a",
        title: "調べ直す",
        category: "review",
        failures: 0,
        classifiedAt: 1_000 + classifyIntervalMs,
      },
    ],
    calls: ["調べる", "調べ直す"].map((title) => ({
      agent: "claude",
      apiProvider: "default",
      selectedModel: null,
      model: "small",
      purpose: "task_category",
      title: "タスクの分類を振り分ける",
      system: taskCategorySystem,
      prompt: taskCategoryPrompt([{ number: 1, title, parentTitle: null, kind: "chat" }]),
    })),
  });
});

it("前の振り分けが終わる前に次の 10 分が来たら、その回は飛ばす", async () => {
  entry(1, [{ op: "add", id: "a", title: "調べる", status: "completed" }]);
  const clock = new ManualClock(1_000);
  let calls = 0;
  let answer: (text: string) => void = () => {};
  const classifier = createTaskCategoryClassifier({
    repo: createTaskCategoryRepository(() => database),
    agent: {
      complete() {
        calls++;
        return new Promise((resolve) => {
          answer = (text) => resolve(ok(completion(text, 1, 1)));
        });
      },
    },
    clock: {
      now: clock.now,
      setTimeout: (callback, ms) =>
        ms === classifyIntervalMs ? clock.setTimeout(callback, ms) : () => {},
    },
    log: () => {},
  });

  classifier.start();
  await clock.advance(classifyIntervalMs);
  const whileRunning = calls;
  answer('[{"id":1,"category":"read"}]');
  await classifier.idle();
  await classifier.stop();

  expect({
    whileRunning,
    categories: database.db
      .select()
      .from(taskCategories)
      .all()
      .map((row) => row.category),
  }).toEqual({
    whileRunning: 1,
    categories: ["read"],
  });
});

it("応答が組の並びとして読めなければ、渡したタスクの題名を書いて失敗の回数を 1 足す", async () => {
  entry(1, [{ op: "add", id: "a", title: "調べる", status: "completed" }]);
  const classifier = createTaskCategoryClassifier({
    repo: createTaskCategoryRepository(() => database),
    agent: {
      complete: async () => ok(completion("分類できません", 1, 1)),
    },
    clock: new ManualClock(1_000),
    log: () => {},
  });
  classifier.start();
  await classifier.idle();
  await classifier.stop();
  expect(database.db.select().from(taskCategories).all()).toEqual([
    {
      conversationId: "c1",
      taskId: "a",
      title: "調べる",
      category: null,
      failures: 1,
      classifiedAt: null,
    },
  ]);
});

it("振り分けの呼び出しが 30 秒以内に終わらなければ、何も保存せずにその回を終え、次の 10 分の回で振り分け直す。ランナーを止めて中断した呼び出しは時間切れとしてログに書かない", async () => {
  database.db
    .insert(conversations)
    .values({ id: "c2", projectId: "p", kind: "chat", cwd: home, agent: "codex" })
    .run();
  database.db
    .insert(timelineEntries)
    .values({
      conversationId: "c2",
      phase: 1,
      seq: 1,
      at: 1,
      toolUseId: "call-c2",
      ops: [{ op: "add", id: "b", title: "試す", status: "completed" }],
    })
    .run();
  entry(1, [{ op: "add", id: "a", title: "調べる", status: "completed" }]);
  const clock = new ManualClock(1_000);
  const calls: string[] = [];
  const logs: string[] = [];
  const classifier = createTaskCategoryClassifier({
    repo: createTaskCategoryRepository(() => database),
    agent: {
      complete({ agent }) {
        calls.push(agent);
        return new Promise(() => {});
      },
    },
    clock,
    log: (message) => logs.push(message),
  });

  classifier.start();
  await clock.advance(30_000);
  await classifier.idle();
  const afterTimeout = { calls: [...calls], logs: [...logs] };
  await clock.advance(classifyIntervalMs - 30_000);
  const nextRound = [...calls];
  await classifier.stop();

  expect({
    afterTimeout,
    nextRound,
    logs,
    rows: database.db.select().from(taskCategories).all(),
  }).toEqual({
    afterTimeout: {
      calls: ["claude"],
      logs: ["タスクの分類の振り分けが 30 秒以内に終わりませんでした。"],
    },
    nextRound: ["claude", "claude"],
    logs: ["タスクの分類の振り分けが 30 秒以内に終わりませんでした。"],
    rows: [],
  });
});

it("呼び出しに失敗すると何も保存せず、その回の残りの呼び出しもしない", async () => {
  database.db
    .insert(conversations)
    .values({ id: "c2", projectId: "p", kind: "chat", cwd: home, agent: "codex" })
    .run();
  database.db
    .insert(timelineEntries)
    .values({
      conversationId: "c2",
      phase: 1,
      seq: 1,
      at: 1,
      toolUseId: "call-c2",
      ops: [{ op: "add", id: "b", title: "試す", status: "completed" }],
    })
    .run();
  entry(1, [{ op: "add", id: "a", title: "調べる", status: "completed" }]);
  let calls = 0;
  const classifier = createTaskCategoryClassifier({
    repo: createTaskCategoryRepository(() => database),
    agent: {
      complete: async () => {
        calls++;
        return err({ message: "利用枠を使い切りました", kind: "usage_limit" as const });
      },
    },
    clock: new ManualClock(1_000),
    log: () => {},
  });
  classifier.start();
  await classifier.idle();
  await classifier.stop();
  expect({ calls, rows: database.db.select().from(taskCategories).all() }).toEqual({
    calls: 1,
    rows: [],
  });
});

it("Ollama Cloud の会話のタスク分類には、その会話の接続先とモデルの個別指定を使う", async () => {
  database.db
    .update(conversations)
    .set({ agent: "claude", apiProvider: "ollama-cloud", modelOverride: "qwen3:cloud" })
    .run();
  entry(1, [{ op: "add", id: "a", title: "調べる", status: "completed" }]);
  const calls: Omit<CompleteParams, "signal">[] = [];
  const classifier = createTaskCategoryClassifier({
    repo: createTaskCategoryRepository(() => database),
    agent: {
      async complete({ signal: _signal, ...params }) {
        calls.push(params);
        return ok(completion('[{"id":1,"category":"read"}]', 1, 1));
      },
    },
    clock: new ManualClock(1_000),
    log: () => {},
  });
  classifier.start();
  await classifier.idle();
  await classifier.stop();
  expect(calls[0]).toMatchObject({
    agent: "claude",
    apiProvider: "ollama-cloud",
    selectedModel: "qwen3:cloud",
    purpose: "task_category",
  });
});

it("分類の対象を作った後に会話の接続先が変わったら、古い接続先のモデルで分類しない", async () => {
  entry(1, [{ op: "add", id: "a", title: "調べる", status: "completed" }]);
  const repo = createTaskCategoryRepository(() => database);
  const read = repo.read();
  const targets = classificationTargets(read.conversations, read.saved);
  expect(repo.valid(targets)).toBe(true);
  database.db.update(conversations).set({ apiProvider: "ollama-cloud" }).run();
  expect(repo.valid(targets)).toBe(false);
  const calls: Omit<CompleteParams, "signal">[] = [];
  const classifier = createTaskCategoryClassifier({
    repo: { ...repo, valid: () => false },
    agent: {
      async complete({ signal: _signal, ...params }) {
        calls.push(params);
        return ok(completion('[{"id":1,"category":"read"}]', 1, 1));
      },
    },
    clock: new ManualClock(1_000),
    log: () => {},
  });
  classifier.start();
  await classifier.idle();
  await classifier.stop();
  expect(calls).toEqual([]);
  expect(database.db.select().from(taskCategories).all()).toEqual([]);
});
