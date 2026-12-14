import { expect, it } from "vite-plus/test";
import type { TaskStatus } from "../../shared/progress/schema";
import { taskElapsed } from "./timeline-lines";

const minute = 60_000;
const start = 13 * 60 * minute;
const now = start + 40 * minute;

it.each<{
  name: string;
  status: TaskStatus;
  firstInProgressAt: number | null;
  lastCompletedAt: number | null;
  expected: string;
}>([
  {
    name: "停止で始まりが分かるタスクは、始まりから今までの時間",
    status: "blocked",
    firstInProgressAt: start,
    lastCompletedAt: null,
    expected: "40分",
  },
  {
    name: "完了で始まりが分かり終わりが分からないタスクは —",
    status: "completed",
    firstInProgressAt: start,
    lastCompletedAt: null,
    expected: "—",
  },
  {
    name: "完了で終わりが始まりより前のタスクは 1分未満",
    status: "completed",
    firstInProgressAt: start,
    lastCompletedAt: start - 5 * minute,
    expected: "1分未満",
  },
])("$name", ({ expected, ...task }) => {
  expect(taskElapsed(task, now)).toBe(expected);
});
