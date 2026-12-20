import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { assignTokens, type TokenRecord, type TokenTask } from "./token-assignment";

const tasks: fc.Arbitrary<TokenTask[]> = fc
  .array(
    fc.tuple(
      fc.integer({ min: 0, max: 40 }),
      fc.integer({ min: 0, max: 40 }),
      fc.integer({ min: 0, max: 10 }),
    ),
    { maxLength: 5 },
  )
  .map((items) =>
    items.map(([start, length, inProgressOrder], index) => ({
      id: `t${index}`,
      startedAt: start,
      endedAt: start + length,
      inProgressOrder,
    })),
  );

const records: fc.Arbitrary<TokenRecord[]> = fc
  .array(fc.tuple(fc.integer({ min: 0, max: 80 }), fc.integer({ min: 0, max: 1000 })), {
    maxLength: 30,
  })
  .map((items) => items.map(([at, tokens]) => ({ at, tokens })));

const sum = (values: Iterable<number>) => {
  let total = 0;
  for (const value of values) total += value;
  return total;
};

test.prop([tasks, records])(
  "タスクに割り当てたトークンの合計は、割り当てた記録のトークンの合計に等しい",
  (taskList, recordList) => {
    const totals = assignTokens(recordList, taskList);
    const inside = recordList.filter((record) =>
      taskList.some((task) => record.at >= task.startedAt && record.at <= task.endedAt),
    );
    expect(sum(totals.values())).toBe(sum(inside.map((record) => record.tokens)));
  },
);

const contained = fc.integer({ min: 0, max: 40 }).chain((start) =>
  fc.integer({ min: 0, max: 20 }).chain((length) =>
    fc
      .tuple(
        fc.integer({ min: 0, max: length }),
        fc.integer({ min: 1, max: 1000 }),
        fc.integer({ min: 1, max: 1000 }),
        fc.array(fc.integer({ min: 1, max: 20 }), { maxLength: 4 }),
      )
      .map(([offset, tokens, startTokens, followers]) => {
        const at = start + offset;
        return {
          target: { id: "t", startedAt: start, endedAt: start + length, inProgressOrder: 0 },
          records: [
            { at, tokens },
            { at: start, tokens: startTokens },
          ],
          others: followers.map((gap, index) => ({
            id: `o${index}`,
            startedAt: at + gap,
            endedAt: at + gap + 5,
            inProgressOrder: index + 1,
          })),
        };
      }),
  ),
);

test.prop([contained])(
  "トークンが 0 でない記録が 1 つのタスクの区間だけに入るとき、その記録はそのタスクに割り当てられ、そのタスクに割り当てた記録の合計に含まれる",
  ({ target, records, others }) => {
    const totals = assignTokens(records, [target, ...others]);
    expect(totals.get(target.id)).toBe(sum(records.map((record) => record.tokens)));
  },
);
