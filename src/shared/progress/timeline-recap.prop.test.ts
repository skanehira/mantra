import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { readRecapReply } from "./timeline-recap";

const tidy = fc
  .string({ minLength: 1, maxLength: 40 })
  .map((value) => value.trim())
  .filter((value) => value.length > 0 && !/[{}]/.test(value));
const items = fc.array(tidy, { maxLength: 5 });
const reply = fc.record({
  recap: fc.record({
    purpose: tidy,
    status: tidy,
    decisions: items,
    pending: items,
    next: items,
  }),
  report: tidy,
});
const space = fc.constantFrom("", " ", "\n", "\t ");
const padded = (value: string, before: string, after: string) => `${before}${value}${after}`;

test.prop([reply])("整えた後の形の返事は、そのままの値で読める", (value) => {
  expect(readRecapReply(JSON.stringify(value))).toEqual(value);
});

test.prop([reply, fc.string({ maxLength: 20 }).filter((value) => !/[{}]/.test(value))])(
  "コードの囲みや前置きを付けた返事も、最初の { から最後の } までを読む",
  (value, before) => {
    expect(readRecapReply(`${before}\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\`\n`)).toEqual(
      value,
    );
  },
);

test.prop([reply, space, space])("文字列の前後の空白を除く", (value, before, after) => {
  const raw = {
    recap: {
      ...value.recap,
      purpose: padded(value.recap.purpose, before, after),
      decisions: value.recap.decisions.map((item) => padded(item, before, after)),
    },
    report: padded(value.report, before, after),
  };
  expect(readRecapReply(JSON.stringify(raw))).toEqual(value);
});

test.prop([reply, fc.array(tidy, { minLength: 6, maxLength: 12 })])(
  "5 件を超える配列は、最後の 5 件を元の順で残す",
  (value, decisions) => {
    const raw = { ...value, recap: { ...value.recap, decisions } };
    expect(readRecapReply(JSON.stringify(raw))?.recap.decisions).toEqual(decisions.slice(-5));
  },
);

test.prop([reply, fc.array(fc.oneof(tidy, space), { maxLength: 5 })])(
  "配列の空の文字列を除く",
  (value, next) => {
    const raw = { ...value, recap: { ...value.recap, next } };
    expect(readRecapReply(JSON.stringify(raw))?.recap.next).toEqual(
      next.filter((item) => item.trim() !== ""),
    );
  },
);

test.prop([reply, fc.constantFrom("purpose", "status", "report"), space])(
  "目的・現状・報告のどれかが空なら、返す形に合わない",
  (value, field, blank) => {
    const raw =
      field === "report"
        ? { ...value, report: blank }
        : { ...value, recap: { ...value.recap, [field]: blank } };
    expect(readRecapReply(JSON.stringify(raw))).toBeNull();
  },
);
