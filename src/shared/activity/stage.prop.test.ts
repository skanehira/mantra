import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  conversationStatusOptions,
  filterConversationStatusCandidates,
  formatStageElapsed,
  formatTokenCount,
  formatTurnElapsed,
  resolveStage,
} from "./stage";

const stages = [
  { stage: "reply", stageLabel: "応答" },
  { stage: "design", stageLabel: "設計" },
  { stage: "design_review", stageLabel: "設計レビュー" },
  { stage: "implement", stageLabel: "実装" },
  { stage: "impl_review", stageLabel: "実装レビュー" },
  { stage: "done", stageLabel: "完了" },
  { stage: "pending", stageLabel: "ペンディング" },
  { stage: "pr", stageLabel: "PR" },
  { stage: "merged", stageLabel: "merge 済み" },
] as const;
test.prop([fc.constantFrom(...stages), fc.integer({ min: 1, max: 100000 })])(
  "会話の工程の名前と、知らせた時刻を返す",
  (stage, recorded) => {
    expect(
      resolveStage({
        turnStartedAt: 0,
        conversation: {
          stage: "implement",
          changedAt: recorded,
          conversationStage: {
            stage: stage.stage,
            classification: "reply",
            start: recorded,
          },
        },
      }),
    ).toEqual({ ...stage, stageStartedAt: recorded });
  },
);
test.prop([
  fc.integer({ min: 0, max: 2880 }),
  fc.integer({ min: 0, max: 59999 }),
  fc.integer({ min: 0, max: 100000 }),
])("経過時間を分未満・分・時間と分へ変換する", (minutes, remainder, start) => {
  expect(formatStageElapsed(start, { now: () => start + minutes * 60000 + remainder })).toBe(
    minutes === 0
      ? "1分未満"
      : minutes < 60
        ? `${minutes}分`
        : `${Math.floor(minutes / 60)}時間${minutes % 60}分`,
  );
});
test.prop([
  fc.integer({ min: 0, max: 3599 }),
  fc.integer({ min: 0, max: 999 }),
  fc.integer({ min: 0, max: 100000 }),
])("1 時間未満の番の経過は、書いた文を分と秒に読み戻すと元の秒数になる", (n, remainder, start) => {
  const text = formatTurnElapsed(start, { now: () => start + n * 1000 + remainder });
  const [, minutes, seconds] = /^(?:(\d+)分)?(\d+)秒$/.exec(text) ?? [];
  expect(Number(minutes ?? 0) * 60 + Number(seconds)).toBe(n);
});
test.prop([fc.integer({ min: 0, max: 9_999_999_999 })])(
  "出力トークンの数の書いた文を読み戻すと、元の数を小数 1 桁で切り捨てた値になる",
  (tokens) => {
    const [, value, suffix] = /^(\d+(?:\.\d)?)([kMB]?)$/.exec(formatTokenCount(tokens)) ?? [];
    const unit =
      suffix === "B" ? 1_000_000_000 : suffix === "M" ? 1_000_000 : suffix === "k" ? 1000 : 1;
    const tenths = suffix ? Number(value?.replace(".", "")) : Number(value) * 10;
    expect(tenths).toBe(Math.floor((tokens * 10) / unit));
    expect(unit).toBe(
      tokens < 1000
        ? 1
        : tokens < 1_000_000
          ? 1000
          : tokens < 1_000_000_000
            ? 1_000_000
            : 1_000_000_000,
    );
  },
);

test.prop([
  fc.string({ maxLength: 30 }),
  fc.constantFrom(...conversationStatusOptions.map(({ value }) => value)),
])(
  "ステータスの候補は、打った文字を値に含む候補を残し、候補の値を打ったときはその値を必ず含む",
  (query, value) => {
    const needle = query.toLowerCase();
    const result = filterConversationStatusCandidates(query).map((option) => option.value);
    expect(
      conversationStatusOptions.every(
        ({ value: option }) => result.includes(option) === option.toLowerCase().includes(needle),
      ),
    ).toBe(true);
    expect(filterConversationStatusCandidates(value).map((option) => option.value)).toContain(
      value,
    );
  },
);
