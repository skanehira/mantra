import { expect, it } from "vite-plus/test";
import { endsPartialReply, eventSchema, type ConversationEvent } from "./events";

it("書きかけを消すのは会話の AI の発言と番の終わりで、サブエージェントの発言では消さない", () => {
  const text = (parent: string | null): ConversationEvent => ({
    type: "assistant_text",
    payload: { text: "発言", parent_tool_use_id: parent },
  });
  const end: ConversationEvent = {
    type: "turn_end",
    payload: {
      subtype: "success",
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      duration_ms: 0,
      permission_denials: 0,
    },
  };
  expect([text(null), end, text("agent")].map(endsPartialReply)).toEqual([true, true, false]);
});

it("background_tasks の古い記録は tool_use_id が無くても読め、background_command_ended を読める", () => {
  expect(
    eventSchema.parse({
      type: "background_tasks",
      payload: {
        tasks: [
          {
            task_id: "c1",
            task_type: "local_bash",
            subagent_type: null,
            parent_task_id: null,
            description: "",
            counted: "alive",
            started_at: 1,
            last_activity_at: null,
          },
        ],
      },
    }),
  ).toEqual({
    type: "background_tasks",
    payload: {
      tasks: [
        {
          task_id: "c1",
          task_type: "local_bash",
          subagent_type: null,
          parent_task_id: null,
          description: "",
          counted: "alive",
          started_at: 1,
          last_activity_at: null,
        },
      ],
    },
  });
  expect(
    eventSchema.parse({
      type: "background_command_ended",
      payload: { task_id: "c1", status: "stopped" },
    }),
  ).toEqual({
    type: "background_command_ended",
    payload: { task_id: "c1", status: "stopped" },
  });
});
