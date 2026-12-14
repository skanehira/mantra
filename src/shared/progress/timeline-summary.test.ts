import { expect, it } from "vite-plus/test";
import type { TimelineEntry } from "./schema";
import { timelineSummary } from "./timeline-summary";

const add = (id: string, parent: string | null, status: string, weight = 1) => ({
  op: "add" as const,
  id,
  ...(parent === null ? {} : { parent }),
  title: id,
  status,
  weight,
});
const journalOf = (entries: { at: number; ops: object[] }[]) =>
  entries.map((entry, index) => ({ ...entry, toolUseId: `t${index}` })) as TimelineEntry[];

it("（US-078）進行中の末端のタスクが 2 件あれば、木の中を深さ優先にたどって最初のものの題名を返す", () => {
  const journal = journalOf([
    {
      at: 5,
      ops: [
        add("tree", null, "pending"),
        add("review", "tree", "pending"),
        add("fix", "tree", "in_progress"),
      ],
    },
    { at: 9, ops: [add("check", "review", "in_progress")] },
  ]);

  expect(timelineSummary(journal)).toEqual({ completed: 0, task: "check", startedAt: 5 });
});

it("（US-078）選んだ木に進行中の末端が無ければ、ほかの木に進行中の末端があっても題名を返さない", () => {
  const journal = journalOf([
    {
      at: 5,
      ops: [
        add("first", null, "pending"),
        add("done", "first", "completed"),
        add("next", "first", "pending"),
        add("second", null, "pending"),
        add("other", "second", "in_progress"),
      ],
    },
  ]);

  expect(timelineSummary(journal)).toEqual({ completed: 0.5, task: null, startedAt: 5 });
});

it("再生した結果に木が 1 本も無ければ、要約を返さない", () => {
  const journal = journalOf([
    { at: 5, ops: [add("tree", null, "pending")] },
    { at: 6, ops: [{ op: "remove", id: "tree" }] },
  ]);

  expect(timelineSummary(journal)).toBeNull();
});
