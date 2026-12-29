import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { conversationSection, type ConversationFacts } from "./section";
const facts = fc.record({
  runState: fc.constantFrom(
    "working",
    "idle",
    "waiting_answer",
    "waiting_permission",
    "failed",
    "usage_limited",
    "stopped",
  ),
  stopReason: fc.constantFrom(null, "user", "restarted"),
  ended: fc.boolean(),
  unansweredQuestions: fc.nat(20),
  backgroundAlive: fc.boolean(),
  backgroundTasks: fc.nat(3),
});
test.prop([facts])(
  "会話の状態に関係なく開いたスレッドの判断待ちを優先する",
  (c: ConversationFacts) => {
    expect(conversationSection(c, true)).toEqual(
      c.ended ? null : { section: "decision", reason: "thread" },
    );
  },
);
test.prop([facts])("終了した会話はいつもセクションを持たない", (c: ConversationFacts) => {
  expect(conversationSection({ ...c, ended: true }, false)).toBeNull();
});
test.prop([facts])(
  "スレッドの判断待ちが無ければ、答えの無い質問が生きている裏のタスクより先に来る",
  (c: ConversationFacts) => {
    if (c.ended || c.runState !== "idle") return;
    const result = conversationSection(c, false);
    if (c.unansweredQuestions > 0)
      expect(result).toEqual({ section: "decision", reason: "question" });
    else if (c.backgroundAlive)
      expect(result).toEqual({ section: "working", reason: "background_waiting" });
    else if (c.backgroundTasks > 0)
      expect(result).toEqual({ section: "working", reason: "background_finished" });
    else expect(result).toEqual({ section: "instruction", reason: "turn_ended" });
  },
);
