import { describe, expect, it } from "vitest";
import type { ConversationStore } from "../../../../shared/conversation/store";
import { AppToolRegistry } from "../../../../shared/agent-tools";
import { registerTimelineTools } from "./timeline-tools";

const context = { conversationId: "c1", projectId: "p1" };
function writeTool() {
  const registry = new AppToolRegistry();
  registerTimelineTools(registry, {} as ConversationStore);
  return registry.all().find((tool) => tool.name === "timeline_tasks")!;
}

describe("計画ツールの分類の検査", () => {
  it("分類の表に無い分類を渡すと、理由を示すエラーを返し、同じ呼び出しのほかの操作も受け付けない", async () => {
    const result = await writeTool().handler(
      {
        ops: [
          { op: "add", id: "a", title: "調べる", category: "read" },
          { op: "update", id: "a", category: "deploy" },
        ],
      },
      context,
    );
    expect(result).toEqual({
      isError: true,
      text: "category は read / design / implement / test / review / consult / other / excluded のどれかで指定してください。",
    });
  });

  it("分類の表のキーを渡すと受け付ける", async () => {
    const result = await writeTool().handler(
      { ops: [{ op: "add", id: "a", title: "コミットを作る", category: "excluded" }] },
      context,
    );
    expect(result).toEqual({ isError: false, text: "計画の操作を受け付けました" });
  });

  it("done は数の 2 つの配列だけを受け付ける", async () => {
    const call = (done: unknown) =>
      writeTool().handler({ ops: [{ op: "update", id: "a", done }] }, context);
    expect(await call([1, 2])).toEqual({ isError: false, text: "計画の操作を受け付けました" });
    expect((await call([1])).isError).toBe(true);
    expect((await call([1, 2, 3])).isError).toBe(true);
  });
});
