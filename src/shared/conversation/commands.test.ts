import { describe, expect, it } from "vite-plus/test";
import type { ConversationEvent } from "../events";
import { collectCommands, type RecordedEvent } from "./commands";

function log(...events: ConversationEvent[]): RecordedEvent[] {
  return events.map((event, index) => ({
    ...event,
    seq: index + 1,
    createdAt: 1_000 + index * 1_000,
  }));
}
const bashTool = (id: string, command: string) =>
  ({
    type: "tool_use",
    payload: { tool_use_id: id, name: "Bash", input: { command }, parent_tool_use_id: null },
  }) satisfies ConversationEvent;
const task = (
  taskId: string,
  extra: Partial<{
    task_type: string;
    counted: "alive" | "unresponsive" | "child" | "ambient" | "stopped";
    started_at: number | null;
    description: string;
    tool_use_id: string | null | undefined;
  }> = {},
) => ({
  task_id: taskId,
  task_type: "local_bash",
  subagent_type: null,
  parent_task_id: null,
  description: "バックグラウンドのテスト",
  counted: "alive" as const,
  started_at: 5_000,
  last_activity_at: null,
  ...extra,
});
const tasks = (...entries: ReturnType<typeof task>[]): ConversationEvent => ({
  type: "background_tasks",
  payload: { tasks: entries },
});
const ended = (taskId: string, status: "completed" | "failed" | "stopped"): ConversationEvent => ({
  type: "background_command_ended",
  payload: { task_id: taskId, status },
});
const stopped = (reason: "user" | "restarted" | "error" = "user"): ConversationEvent => ({
  type: "stopped",
  payload: { reason },
});
const interrupt: ConversationEvent = {
  type: "user_message",
  payload: { text: "止めて", images: [], origin: "interrupt" },
};

describe("実行中のコマンドの一覧の組み立て", () => {
  it("親の無いコマンドだけを新しい順に並べ、最初の記録の開始時刻とコマンドの文を使う", () => {
    const events = log(
      bashTool("first", "echo first"),
      tasks(task("first", { tool_use_id: "first", started_at: 3_000 })),
      tasks(
        task("first", { tool_use_id: "first", started_at: 3_000 }),
        task("newer", {
          tool_use_id: null,
          description: "見出しだけのコマンド",
          started_at: null,
        }),
      ),
      tasks(
        task("first", { tool_use_id: "first", started_at: 3_000 }),
        task("newer", {
          tool_use_id: null,
          description: "見出しだけのコマンド",
          started_at: null,
        }),
        task("child", { counted: "child" }),
        task("ambient", { counted: "ambient" }),
      ),
    );

    expect(collectCommands(events)).toEqual([
      {
        id: "newer",
        command: "見出しだけのコマンド",
        status: "running",
        startedAt: 3_000,
        startSeq: 3,
        endedAt: null,
      },
      {
        id: "first",
        command: "echo first",
        status: "running",
        startedAt: 3_000,
        startSeq: 2,
        endedAt: null,
      },
    ]);
  });

  it("コマンドの文は最後に tool_use_id がある記録の Bash の入力を使い、無いか空なら説明を使い、説明も空なら (コマンドなし) とする", () => {
    const events = log(
      bashTool("old", "echo old"),
      bashTool("new", "echo new"),
      {
        type: "tool_use",
        payload: {
          tool_use_id: "not-bash",
          name: "Read",
          input: { command: "echo other" },
          parent_tool_use_id: null,
        },
      },
      tasks(task("t", { tool_use_id: "old", description: "説明" })),
      tasks(task("t", { tool_use_id: "new", description: "説明" })),
      tasks(task("empty", { tool_use_id: "missing", description: "説明" })),
      tasks(task("none", { tool_use_id: "not-bash", description: "" })),
    );

    expect(collectCommands(events).map((command) => [command.id, command.command])).toEqual([
      ["none", "(コマンドなし)"],
      ["empty", "説明"],
      ["t", "echo new"],
    ]);
  });

  it("終わりの記録があれば完了・失敗・止まったになり、終わりの時刻はその記録の時刻を使う", () => {
    const events = log(
      tasks(task("done"), task("failed"), task("stopped")),
      ended("done", "completed"),
      ended("failed", "failed"),
      ended("stopped", "stopped"),
    );

    expect(
      Object.fromEntries(
        collectCommands(events).map(({ id, status, endedAt }) => [id, [status, endedAt]]),
      ),
    ).toEqual({
      done: ["completed", 2_000],
      failed: ["failed", 3_000],
      stopped: ["stopped", 4_000],
    });
  });

  it("終わりの記録が無くても、最後にそのコマンドを含む記録のあとで消える前に止まる点があれば止まったになり、止まる点の時刻を使う", () => {
    const events = log(
      tasks(task("a"), task("b"), task("c")),
      ended("c", "completed"),
      interrupt,
      tasks(task("a"), task("b"), task("c", { counted: "stopped" })),
      stopped("user"),
      tasks(task("c")),
      stopped("user"),
    );

    expect(
      Object.fromEntries(
        collectCommands(events).map(({ id, status, endedAt }) => [id, [status, endedAt]]),
      ),
    ).toEqual({
      c: ["completed", 2_000],
      b: ["stopped", 5_000],
      a: ["stopped", 5_000],
    });
  });

  it.each([
    { stop: "アプリの再起動", event: stopped("restarted") },
    {
      stop: "タスクを止める失敗",
      event: {
        type: "stopped",
        payload: { reason: "error", tasks_stopped: true },
      } satisfies ConversationEvent,
    },
    { stop: "割り込み", event: interrupt },
  ])(
    "$stop は、最後にそのコマンドを含む記録のあとで消える前にあれば、実行中か反応なしのコマンドを止まったにする",
    ({ event }) => {
      const events = log(
        tasks(task("running"), task("unresponsive", { counted: "unresponsive" })),
        event,
      );

      expect(
        Object.fromEntries(
          collectCommands(events).map(({ id, status, endedAt }) => [id, [status, endedAt]]),
        ),
      ).toEqual({
        running: ["stopped", 2_000],
        unresponsive: ["stopped", 2_000],
      });
    },
  );

  it("最新の記録にあり、終わりの記録も止まる点も無いコマンドは、最後の記録の counted に応じて実行中・反応なし・止まったになる", () => {
    const events = log(
      tasks(
        task("alive"),
        task("unresponsive", { counted: "unresponsive" }),
        task("stopped", { counted: "stopped" }),
      ),
    );

    expect(
      Object.fromEntries(
        collectCommands(events).map(({ id, status, endedAt }) => [id, [status, endedAt]]),
      ),
    ).toEqual({
      alive: ["running", null],
      unresponsive: ["unresponsive", null],
      stopped: ["stopped", null],
    });
  });

  it("最新の記録に無く、終わりの記録も止まる点も無いコマンドは不明になる", () => {
    const events = log(tasks(task("gone")), tasks());

    expect(collectCommands(events).map(({ id, status, endedAt }) => [id, status, endedAt])).toEqual(
      [["gone", "unknown", null]],
    );
  });

  it("最後にそのコマンドを含む記録の counted が child か ambient なら、終わりの記録があっても一覧に出さない", () => {
    const events = log(
      tasks(task("child", { counted: "child" }), task("ambient", { counted: "ambient" })),
      ended("child", "completed"),
      ended("ambient", "failed"),
    );

    expect(collectCommands(events)).toEqual([]);
  });

  it("background_tasks に現れないタスクの終わりの記録は一覧にしない", () => {
    expect(collectCommands(log(ended("unknown", "completed")))).toEqual([]);
  });

  it("local_bash 以外のタスクは一覧に出さない", () => {
    const events = log(
      tasks(
        task("agent", { task_type: "local_agent" }),
        task("monitor", { task_type: "monitor" }),
        task("command"),
      ),
    );

    expect(collectCommands(events).map(({ id }) => id)).toEqual(["command"]);
  });
});
