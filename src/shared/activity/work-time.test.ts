import { describe, expect, it } from "vite-plus/test";
import {
  formatWorkTime,
  normalizedRecords,
  taskWorkTime,
  workTimeFromEvents,
  workTimeTotal,
  type WorkEvent,
} from "./work-time";

const event = (seq: number, type: string, createdAt: number, payload: unknown = {}): WorkEvent => ({
  seq,
  type,
  payload,
  createdAt,
});

const backgroundTasks = (alive: number) =>
  event(0, "background_tasks", 0, {
    tasks: Array.from({ length: alive }, (_, index) => ({
      task_id: `t${index}`,
      task_type: "local_bash",
      subagent_type: null,
      parent_task_id: null,
      description: `task ${index}`,
      counted: "alive",
      started_at: 0,
      last_activity_at: 0,
    })),
  });

describe("作業時間の求め方", () => {
  it("AI の考え中・ツール・サブエージェント・バックグラウンドタスク待ちの時間を合計し、開発者待ちと止まっていた時間は数えない", () => {
    const events: WorkEvent[] = [
      event(1, "user_message", 0),
      event(2, "turn_end", 10_000),
      event(3, "user_message", 20_000),
      event(4, "question", 25_000, { request_id: "q1", questions: [] }),
      event(5, "answer", 30_000, { request_id: "q1", answers: {}, as_message: false }),
      event(6, "tool_use", 35_000, {
        tool_use_id: "call",
        name: "Bash",
        input: {},
        parent_tool_use_id: null,
      }),
      event(7, "tool_result", 40_000, {
        tool_use_id: "call",
        is_error: false,
        truncated: false,
        bytes: 0,
      }),
      event(8, "stopped", 50_000, { reason: "user" }),
      event(9, "resumed", 60_000, { by: "developer" }),
      event(10, "user_message", 70_000),
      event(11, "turn_end", 80_000),
      { ...backgroundTasks(1), seq: 12, createdAt: 85_000 },
      { ...backgroundTasks(0), seq: 13, createdAt: 95_000 },
    ];
    expect(workTimeFromEvents(events)).toEqual({ workTimeMs: 55_000, growingSince: null });
  });

  it("作業時間は、AI が考え中・ツール・サブエージェント・バックグラウンドタスク待ちのあいだ増え、開発者待ちと止まっていたあいだは増えない", () => {
    const thinking = workTimeFromEvents([event(1, "user_message", 0)]);
    expect(thinking).toEqual({ workTimeMs: 0, growingSince: 0 });
    expect(workTimeTotal(thinking, 5_000)).toBe(5_000);
    expect(workTimeTotal(thinking, 10_000)).toBe(10_000);

    const tool = workTimeFromEvents([
      event(1, "user_message", 0),
      event(2, "tool_use", 10_000, {
        tool_use_id: "call",
        name: "Bash",
        input: {},
        parent_tool_use_id: null,
      }),
    ]);
    expect(tool).toEqual({ workTimeMs: 0, growingSince: 0 });
    expect(workTimeTotal(tool, 20_000)).toBe(20_000);

    const subagent = workTimeFromEvents([
      event(1, "user_message", 0),
      event(2, "subagent_started", 10_000, {
        task_id: "a1",
        run_id: null,
        agent_tool_use_id: "a1",
        tool_use_id: "a1",
        background: false,
        description: "調べる",
        subagent_type: "Explore",
        prompt: null,
        prompt_truncated: false,
      }),
      event(3, "tool_use", 10_000, {
        tool_use_id: "a1",
        name: "Task",
        input: {},
        parent_tool_use_id: null,
      }),
    ]);
    expect(subagent).toEqual({ workTimeMs: 0, growingSince: 0 });
    expect(workTimeTotal(subagent, 15_000)).toBe(15_000);

    const background = workTimeFromEvents([
      event(1, "user_message", 0),
      event(2, "turn_end", 10_000),
      { ...backgroundTasks(1), seq: 3, createdAt: 20_000 },
    ]);
    expect(background).toEqual({ workTimeMs: 10_000, growingSince: 20_000 });
    expect(workTimeTotal(background, 30_000)).toBe(20_000);

    const developer = workTimeFromEvents([
      event(1, "user_message", 0),
      event(2, "question", 10_000, { request_id: "q1", questions: [] }),
    ]);
    expect(developer).toEqual({ workTimeMs: 10_000, growingSince: null });
    expect([workTimeTotal(developer, 20_000), workTimeTotal(developer, 30_000)]).toEqual([
      10_000, 10_000,
    ]);

    const stopped = workTimeFromEvents([
      event(1, "user_message", 0),
      event(2, "stopped", 10_000, { reason: "user" }),
    ]);
    expect(stopped).toEqual({ workTimeMs: 10_000, growingSince: null });
    expect([workTimeTotal(stopped, 20_000), workTimeTotal(stopped, 30_000)]).toEqual([
      10_000, 10_000,
    ]);
  });

  it("同時に動くサブエージェントやバックグラウンドタスクが複数あっても、重なっている時間は 1 回だけ数える", () => {
    const events: WorkEvent[] = [
      event(1, "user_message", 0),
      event(2, "tool_use", 1_000, {
        tool_use_id: "a1",
        name: "Task",
        input: {},
        parent_tool_use_id: null,
      }),
      event(3, "subagent_started", 1_000, {
        task_id: "a1",
        run_id: null,
        agent_tool_use_id: "a1",
        tool_use_id: "a1",
        background: true,
        description: "調べる",
        subagent_type: "Explore",
        prompt: null,
        prompt_truncated: false,
      }),
      event(4, "tool_use", 2_000, {
        tool_use_id: "a2",
        name: "Task",
        input: {},
        parent_tool_use_id: null,
      }),
      event(5, "subagent_started", 2_000, {
        task_id: "a2",
        run_id: null,
        agent_tool_use_id: "a2",
        tool_use_id: "a2",
        background: true,
        description: "直す",
        subagent_type: "general-purpose",
        prompt: null,
        prompt_truncated: false,
      }),
      { ...backgroundTasks(2), seq: 6, createdAt: 3_000 },
      event(7, "turn_end", 10_000),
      { ...backgroundTasks(0), seq: 8, createdAt: 20_000 },
    ];
    expect(workTimeFromEvents(events)).toEqual({ workTimeMs: 20_000, growingSince: null });
  });

  it("会話の記録が無い会話の作業時間は 0 で、1分未満と表示される", () => {
    const time = workTimeFromEvents([]);
    expect(time).toEqual({ workTimeMs: 0, growingSince: null });
    expect(formatWorkTime(time, 0)).toBe("1分未満");
  });

  it("取り消した発言で始まった番の時間は、作業時間に数えない", () => {
    const events: WorkEvent[] = [
      event(1, "user_message", 0),
      event(2, "assistant_text", 5_000, { text: "途中", parent_tool_use_id: null }),
      event(3, "tool_use", 6_000, {
        tool_use_id: "call",
        name: "Bash",
        input: {},
        parent_tool_use_id: null,
      }),
      event(4, "retracted", 10_000, { seq: 1, client_id: "one" }),
      event(5, "user_message", 20_000),
    ];
    expect(workTimeFromEvents(events)).toEqual({ workTimeMs: 0, growingSince: 20_000 });
    expect(workTimeTotal(workTimeFromEvents(events), 25_000)).toBe(5_000);
    expect(workTimeFromEvents(events.filter(({ seq }) => seq !== 1))).toEqual({
      workTimeMs: 0,
      growingSince: 20_000,
    });
  });

  it("ランナーが再起動して止まった会話の、最後の記録から再起動までの時間は作業時間に数えない", () => {
    const events: WorkEvent[] = [
      event(1, "user_message", 0),
      event(2, "tool_use", 1_000, {
        tool_use_id: "call",
        name: "Bash",
        input: {},
        parent_tool_use_id: null,
      }),
      event(3, "stopped", 50_000, { reason: "restarted" }),
      event(4, "resumed", 60_000, { by: "developer" }),
    ];
    const time = workTimeFromEvents(events);
    expect(time).toEqual({ workTimeMs: 1_000, growingSince: null });
    expect(workTimeTotal(time, 60_000)).toBe(1_000);
  });

  it("再起動で止まった記録は、サブエージェントの記録を最後に保存していても、その記録の時刻で止まる", () => {
    const events: WorkEvent[] = [
      event(1, "user_message", 0),
      event(2, "tool_use", 1_000, {
        tool_use_id: "call",
        name: "Bash",
        input: {},
        parent_tool_use_id: null,
      }),
      event(3, "assistant_text", 5_000, { text: "調べた", parent_tool_use_id: "call" }),
      event(4, "stopped", 10_000, { reason: "restarted" }),
      event(5, "resumed", 12_000, { by: "developer" }),
    ];
    const time = workTimeFromEvents(events);
    expect(time).toEqual({ workTimeMs: 5_000, growingSince: null });
    expect(workTimeTotal(time, 20_000)).toBe(5_000);
  });

  it("CLI 履歴から引き継いだ会話の作業時間は、取り込み直後は 0 で、その後に保存した記録から数える", () => {
    const imported: WorkEvent[] = [
      event(1, "user_message", 0, {
        text: "昔の指示",
        images: [],
        origin: "developer",
        imported: true,
      }),
      event(2, "assistant_text", 5_000, {
        text: "昔の返事",
        parent_tool_use_id: null,
        imported: true,
      }),
    ];
    expect(workTimeFromEvents(imported)).toEqual({ workTimeMs: 0, growingSince: null });
    const continued = workTimeFromEvents([...imported, event(3, "user_message", 10_000)]);
    expect(continued).toEqual({ workTimeMs: 0, growingSince: 10_000 });
    expect(workTimeTotal(continued, 15_000)).toBe(5_000);
  });

  it("時刻が前後する記録では、前の記録より前の時刻は前の記録の時刻として扱い、区間を 0 とする", () => {
    expect(
      workTimeFromEvents([event(1, "user_message", 10_000), event(2, "turn_end", 5_000)]),
    ).toEqual({ workTimeMs: 0, growingSince: null });
    expect(
      workTimeFromEvents([
        event(1, "user_message", 10_000),
        event(2, "tool_use", 5_000, {
          tool_use_id: "call",
          name: "Bash",
          input: {},
          parent_tool_use_id: null,
        }),
      ]),
    ).toEqual({ workTimeMs: 0, growingSince: 10_000 });
  });

  it("ランナーとつながっていないあいだは、増えている区間を足さない", () => {
    const time = { workTimeMs: 60_000, growingSince: 120_000 };
    expect(workTimeTotal(time, 240_000, true)).toBe(180_000);
    expect(workTimeTotal(time, 240_000, false)).toBe(60_000);
    expect(workTimeTotal({ workTimeMs: 60_000, growingSince: 300_000 }, 240_000, true)).toBe(
      60_000,
    );
  });
});

describe("タスクの作業時間", () => {
  it("ターンの途中でタスクを進行中にすると、growingSince はタスクを進行中にした時刻になり、質問の答えを待つあいだは増えない", () => {
    const events: WorkEvent[] = [
      event(1, "user_message", 0),
      event(2, "tool_use", 5000, {
        tool_use_id: "plan",
        name: "timeline_tasks",
        input: {},
        parent_tool_use_id: null,
      }),
      event(3, "question", 6000, { request_id: "q1", questions: [] }),
    ];
    expect(taskWorkTime(normalizedRecords(events.slice(0, 2)), 5000, null)).toEqual({
      workTimeMs: 0,
      growingSince: 5000,
    });
    expect(taskWorkTime(normalizedRecords(events), 5000, null)).toEqual({
      workTimeMs: 1000,
      growingSince: null,
    });
  });

  it("完了したタスクは、タスクの区間の作業時間だけを確定分として返す", () => {
    const events: WorkEvent[] = [
      event(1, "user_message", 0),
      event(2, "question", 1000, { request_id: "q1", questions: [] }),
      event(3, "answer", 2000, { request_id: "q1", answers: {}, as_message: false }),
      event(4, "turn_end", 3000),
    ];
    expect(taskWorkTime(normalizedRecords(events), 500, 3000)).toEqual({
      workTimeMs: 1500,
      growingSince: null,
    });
  });
});

describe("作業時間の表示", () => {
  it.each([
    [0, "1分未満"],
    [59_999, "1分未満"],
    [60_000, "1分"],
    [3_599_999, "59分"],
    [3_600_000, "1時間0分"],
    [3_660_000, "1時間1分"],
    [366_000_000, "101時間40分"],
  ])("作業時間 %i ms を %s と書く", (duration, expected) => {
    expect(formatWorkTime({ workTimeMs: duration, growingSince: null }, 0)).toBe(expected);
  });
});
