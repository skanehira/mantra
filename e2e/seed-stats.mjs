import { join } from "node:path";
import Database from "better-sqlite3";

const [home, mode] = process.argv.slice(2);
const id = "00000000000000000000000136";
const hour = 3_600_000;
const planTool = "mcp__mantra__timeline_tasks";
const database = new Database(join(home, "data", "mantra", "mantra.db"), { fileMustExist: true });
database.pragma("foreign_keys = ON");

const call = (toolUseId, name, input) => ({
  tool_use_id: toolUseId,
  name,
  input,
  parent_tool_use_id: null,
});
const result = (toolUseId) => ({
  tool_use_id: toolUseId,
  is_error: false,
  content: "ok",
  truncated: false,
  bytes: 2,
});

try {
  database.transaction(() => {
    database.prepare("DELETE FROM conversations WHERE id=?").run(id);
    if (mode === "remove") {
      database.prepare("DELETE FROM settings WHERE key='stats_aggregated_at'").run();
      return;
    }
    const now = Date.now();
    const t0 = now - 6 * hour;
    const add = [
      {
        op: "add",
        id: "review",
        title: "差分をレビューする",
        category: "review",
        status: "in_progress",
      },
      { op: "add", id: "test", title: "テストを流して確かめる", category: "test" },
    ];
    const switchTasks = [
      { op: "update", id: "review", status: "completed" },
      { op: "update", id: "test", status: "in_progress" },
    ];
    const finish = [{ op: "update", id: "test", status: "completed" }];
    const events = [
      [t0, "user_message", { text: "統計を確かめる", images: [], origin: "developer" }],
      [t0 + 1000, "tool_use", call("plan-1", planTool, { ops: add })],
      [t0 + 1000, "tool_result", result("plan-1")],
      [
        t0 + 2000,
        "tool_use",
        call("agent-1", "Agent", { subagent_type: "review-impl", description: "差分を見る" }),
      ],
      [
        t0 + 2000,
        "subagent_started",
        {
          task_id: "task-1",
          run_id: null,
          agent_tool_use_id: "agent-1",
          tool_use_id: null,
          background: false,
          description: "差分を見る",
          subagent_type: "review-impl",
          prompt: null,
          prompt_truncated: false,
        },
      ],
      [
        t0 + 3 * hour - 1000,
        "subagent_ended",
        {
          task_id: "task-1",
          run_id: null,
          agent_tool_use_id: "agent-1",
          status: "completed",
          summary: "",
          truncated: false,
          usage: null,
          tokens: {
            input_tokens: 700_000_000,
            output_tokens: 98_900_000,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            agent: "claude",
            api_provider: "default",
            model: "claude-sonnet-4",
          },
        },
      ],
      [t0 + 3 * hour, "tool_result", result("agent-1")],
      [t0 + 3 * hour + 1000, "tool_use", call("plan-2", planTool, { ops: switchTasks })],
      [t0 + 3 * hour + 1000, "tool_result", result("plan-2")],
      [t0 + 3 * hour + 2000, "tool_use", call("bash-1", "Bash", { command: "vp test --run" })],
      [t0 + 5 * hour, "tool_result", result("bash-1")],
      [
        t0 + 5 * hour,
        "turn_end",
        {
          subtype: "success",
          usage: {
            input_tokens: 350_000_000,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          duration_ms: 5000,
          permission_denials: 0,
        },
      ],
      [t0 + 5 * hour + 1000, "tool_use", call("plan-3", planTool, { ops: finish })],
      [t0 + 5 * hour + 1000, "tool_result", result("plan-3")],
    ];
    database
      .prepare(
        "INSERT INTO conversations (id, project_id, kind, cwd, title, last_seq, closed_at) VALUES (?, 'e2e-shop-api', 'chat', ?, '統計の確かめ', ?, ?)",
      )
      .run(id, join(home, "shop-api"), events.length, t0 + 5 * hour + 2000);
    const event = database.prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    events.forEach(([at, type, payload], index) =>
      event.run(id, index + 1, type, JSON.stringify(payload), at),
    );
    const entry = database.prepare(
      "INSERT INTO timeline_entries (conversation_id, phase, seq, at, tool_use_id, agent_id, ops) VALUES (?, 1, ?, ?, ?, NULL, ?)",
    );
    const planEntries = { "plan-1": add, "plan-2": switchTasks, "plan-3": finish };
    for (const [toolUseId, ops] of Object.entries(planEntries)) {
      const at = events.find(
        ([, type, payload]) => type === "tool_use" && payload.tool_use_id === toolUseId,
      )[0];
      const resultSeq =
        events.findIndex(
          ([, type, payload]) => type === "tool_result" && payload.tool_use_id === toolUseId,
        ) + 1;
      entry.run(id, resultSeq, at, toolUseId, JSON.stringify(ops));
    }
    const reviewEnd = t0 + 3 * hour + 1000;
    const testEnd = t0 + 5 * hour + 1000;
    const planText = (ops) => JSON.stringify({ ops }).slice(0, 200);
    const task = database.prepare(
      `INSERT INTO stats_tasks (
         conversation_id, task_id, category, title, seq, started_at, ended_at, duration_ms,
         tokens, think, tool, agent, developer, background, stopped, calls
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    task.run(
      id,
      "review",
      "review",
      "差分をレビューする",
      2,
      t0 + 1000,
      reviewEnd,
      3 * hour,
      798_900_000,
      2000,
      0,
      3 * hour - 2000,
      0,
      0,
      0,
      JSON.stringify([
        {
          seq: 4,
          tool: "Agent",
          text: "review-impl: 差分を見る",
          count: 1,
          durationMs: 3 * hour - 2000,
          endedAt: t0 + 3 * hour,
        },
        {
          seq: 8,
          tool: planTool,
          text: planText(switchTasks),
          count: 1,
          durationMs: 0,
          endedAt: reviewEnd,
        },
        {
          seq: 2,
          tool: planTool,
          text: planText(add),
          count: 1,
          durationMs: 0,
          endedAt: t0 + 1000,
        },
      ]),
    );
    task.run(
      id,
      "test",
      "test",
      "テストを流して確かめる",
      8,
      t0 + 3 * hour + 1000,
      testEnd,
      2 * hour,
      350_000_000,
      1000,
      2 * hour - 2000,
      0,
      1000,
      0,
      0,
      JSON.stringify([
        {
          seq: 10,
          tool: "Bash",
          text: "vp test --run",
          count: 1,
          durationMs: 2 * hour - 2000,
          endedAt: t0 + 5 * hour,
        },
        {
          seq: 13,
          tool: planTool,
          text: planText(finish),
          count: 1,
          durationMs: 0,
          endedAt: testEnd,
        },
        {
          seq: 8,
          tool: planTool,
          text: planText(switchTasks),
          count: 1,
          durationMs: 0,
          endedAt: t0 + 3 * hour + 1000,
        },
      ]),
    );
    database
      .prepare(
        `INSERT INTO stats_subagent_rounds (
           conversation_id, start_seq, subagent_type, description, started_at, ended_at,
           duration_ms, tokens, think, tool, calls, no_record
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        5,
        "review-impl",
        "差分を見る",
        t0 + 2000,
        t0 + 3 * hour - 1000,
        3 * hour - 3000,
        798_900_000,
        3 * hour - 3000,
        0,
        JSON.stringify([]),
        0,
      );
    database
      .prepare(
        `INSERT INTO stats_conversations (
           conversation_id, last_seq, agent, timeline_entries, classified_at, usage_rows,
           usage_finalized
         ) VALUES (?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(id, events.length, "claude", 3, 0, 0);
    database
      .prepare(
        `INSERT INTO settings (key, value) VALUES ('stats_aggregated_at', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(JSON.stringify(now));
  })();
} finally {
  database.close();
}
