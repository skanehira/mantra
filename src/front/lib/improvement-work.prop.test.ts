import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { improvementWork } from "./improvement-work";

const progress = fc.integer({ min: 1, max: 100000 }).chain((total) =>
  fc.record({
    step: fc.constantFrom("pick", "summarize", "propose"),
    done: fc.integer({ min: 0, max: total + 3 }),
    total: fc.constant(total),
  }),
);

test.prop([progress])(
  "回の件数は終えた件数を全件数で止め、割合は 0.00% 以上 100.00% 以下の切り捨てで、全件を終えるまで 100.00% にならない",
  (value) => {
    const state = {
      lastStartedAt: 1,
      lastFinishedAt: null,
      lastKind: "manual" as const,
      lastFullStartedAt: 1,
      running: true,
      lastError: null,
      progress: value,
      criteriaCheckedAt: null,
      retry: null,
    };
    const work = improvementWork(state, []);
    const match = /^(\d+) \/ (\d+) 件 · (\d+\.\d\d)%$/.exec(work?.count ?? "");
    const done = Math.min(value.done, value.total);
    const shown = Number(match?.[3]);
    const exact = (done / value.total) * 100;
    expect({
      done: Number(match?.[1]),
      total: Number(match?.[2]),
      percent: work?.percent,
      inRange: shown >= 0 && shown <= 100,
      truncated: shown <= exact + 1e-9 && exact < shown + 0.01,
      full: shown === 100,
    }).toEqual({
      done,
      total: value.total,
      percent: shown,
      inRange: true,
      truncated: true,
      full: done === value.total,
    });
  },
);
