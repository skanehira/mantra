import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { timelineSummary } from "./timeline-summary";

const statuses = ["pending", "in_progress", "completed", "blocked"] as const;

test.prop([fc.array(fc.constantFrom(...statuses), { minLength: 1, maxLength: 12 })])(
  "1 本の木の末端の状態から、完了した末端の比と、最初の進行中の末端の題名を求める",
  (leaves) => {
    const summary = timelineSummary([
      {
        at: 7,
        toolUseId: "plan",
        ops: [
          { op: "add", id: "tree", title: "木" },
          ...leaves.map((status, index) => ({
            op: "add" as const,
            id: `leaf${index}`,
            parent: "tree",
            title: `末端${index}`,
            status,
          })),
        ],
      },
    ]);

    const first = leaves.indexOf("in_progress");
    expect(summary).toEqual({
      completed: expect.closeTo(
        leaves.filter((status) => status === "completed").length / leaves.length,
        10,
      ),
      task: first === -1 ? null : `末端${first}`,
      startedAt: 7,
    });
  },
);
