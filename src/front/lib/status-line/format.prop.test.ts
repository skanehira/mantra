import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { formatStatusLine } from "./format";

const text = fc
  .array(fc.constantFrom("a", "Z", "5", ".", "-", " ", "é"), { minLength: 1, maxLength: 8 })
  .map((characters) => characters.join(""))
  .filter((value) => value.trim() !== "");
const amount = fc.option(fc.double({ min: 0, max: 1e7, noNaN: true }), { nil: null });
const usageWindow = fc.option(
  fc.record({
    percent: fc.double({ min: 0, max: 200, noNaN: true }),
    resetsAt: fc.option(fc.integer({ min: 0, max: 4_102_444_800_000 }), { nil: null }),
  }),
  { nil: null },
);
const conversation = fc.option(
  fc.record({
    model: fc.option(text, { nil: null }),
    effort: fc.option(text, { nil: null }),
    thinking: fc.option(fc.boolean(), { nil: null }),
    fast: fc.option(fc.boolean(), { nil: null }),
    apiDurationMs: amount,
    contextPercent: amount,
    sessionId: fc.option(fc.uuid(), { nil: null }),
  }),
  { nil: null },
);
const windows = fc.option(
  fc.record({ fiveHour: usageWindow, sevenDay: usageWindow, observedAt: fc.constant(0) }),
  { nil: null },
);

test.prop([conversation, windows, fc.integer({ min: 0, max: 4_102_444_800_000 })])(
  "` | ` で分けた要素の数は、値のある要素の数と一致する",
  (values, usage, now) => {
    const usageCount = usage && (usage.fiveHour || usage.sevenDay) ? 1 : 0;
    const valued = values
      ? [
          values.apiDurationMs !== null,
          values.contextPercent !== null && values.contextPercent <= 100,
          usageCount === 1,
          values.model !== null ||
            values.effort !== null ||
            values.thinking === true ||
            values.fast === true,
          values.sessionId !== null,
        ].filter(Boolean).length
      : usageCount;
    const line = formatStatusLine({
      conversation: values,
      conversationAgent: "claude",
      conversationApiProvider: "default",
      windows: { claude: usage, codex: null },
      agents: ["claude"],
      now,
      timeZone: "UTC",
    });
    expect(line === "" ? 0 : line.split(" | ").length).toBe(valued);
  },
);

test.prop([fc.double({ min: -1, max: 101, noNaN: true }), fc.integer({ min: 0, max: 2 })])(
  "一覧の月枠は有効期間内の 0〜100% の値だけを切り捨て、対象が複数なら名前を添える",
  (percent, now) => {
    const value = formatStatusLine({
      conversation: null,
      agents: ["codex"],
      providers: ["codex", "ollama-cloud"],
      windows: {
        claude: null,
        codex: null,
        "ollama-cloud": {
          fiveHour: null,
          sevenDay: null,
          monthly: { percent, resetsAt: 1 },
          observedAt: 0,
        },
      },
      now,
      timeZone: "UTC",
    });
    expect(value).toBe(
      now === 0 && percent >= 0 && percent <= 100
        ? `ollama m:${Math.floor(percent)}% →1/1 00:00`
        : "",
    );
  },
);

const fireworksWindow = fc.option(
  fc.record({
    percent: fc.double({ min: 0, max: 200, noNaN: true }),
    resetsAt: fc.integer({ min: 0, max: 4_102_444_800_000 }),
  }),
  { nil: null },
);

test.prop([
  conversation,
  fireworksWindow,
  fireworksWindow,
  fc.integer({ min: 0, max: 4_102_444_800_000 }),
])(
  "Fireworks の要素の数は有効な値のある要素の数と一致し、100% を超える使用率も切り捨てた値で出す",
  (values, fiveHour, monthly, now) => {
    const monthlyShown = monthly !== null && monthly.resetsAt > now;
    const usageCount = fiveHour !== null || monthlyShown ? 1 : 0;
    const valued = values
      ? [
          values.apiDurationMs !== null,
          values.contextPercent !== null && values.contextPercent <= 100,
          usageCount === 1,
          values.model !== null ||
            values.effort !== null ||
            values.thinking === true ||
            values.fast === true,
          values.sessionId !== null,
        ].filter(Boolean).length
      : usageCount;
    const line = formatStatusLine({
      conversation: values,
      conversationAgent: "claude",
      conversationApiProvider: "fireworks",
      windows: {
        claude: null,
        codex: null,
        fireworks: { fiveHour, sevenDay: null, monthly, observedAt: 0 },
      },
      agents: [],
      providers: ["fireworks"],
      now,
      timeZone: "UTC",
    });
    expect(line === "" ? 0 : line.split(" | ").length).toBe(valued);
    if (monthlyShown) expect(line).toContain(`m:${Math.floor(monthly.percent)}%`);
  },
);
