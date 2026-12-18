import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { worktreeSafety, type WorktreeSafetyInput } from "./worktree-safety";

const safe: WorktreeSafetyInput = {
  main: false,
  conversations: [],
  locked: null,
  uncommittedCount: 0,
  uncommittedSample: [],
  unpushedCount: 0,
};

test.prop([
  fc.array(fc.constantFrom("idle", "stopped", "failed", "usage_limited")),
  fc.integer({ min: 0, max: 100000 }),
  fc.option(fc.string(), { nil: null }),
])("動いている会話が無く、ロックも未 push も無ければ削除を許可する", (runs, count, locked) => {
  if (locked !== null) return;
  expect(
    worktreeSafety({
      ...safe,
      conversations: runs.map((runState) => ({ title: null, runState })),
      unpushedCount: count,
    }),
  ).toEqual(
    count === 0
      ? { allowed: true, conflict: null }
      : {
          allowed: false,
          conflict: {
            code: "conflict",
            message: "未 push のコミットがあるため消していません",
            details: { reason: "unpushed", count, sample: [] },
          },
        },
  );
});

test.prop([
  fc.integer({ min: 1, max: 100000 }),
  fc.array(fc.string(), { minLength: 1, maxLength: 5 }),
])("未コミットの変更があれば件数とサンプルを返して拒否する", (extra, sample) => {
  const count = sample.length + extra;
  expect(
    worktreeSafety({
      ...safe,
      uncommittedCount: count,
      uncommittedSample: sample,
      unpushedCount: extra,
    }),
  ).toEqual({
    allowed: false,
    conflict: {
      code: "conflict",
      message: `未コミットの変更があるため消していません (${sample[0]} ほか ${count - 1} 件)`,
      details: { reason: "uncommitted", count, sample },
    },
  });
});
