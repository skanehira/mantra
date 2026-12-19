import { fc, test } from "@fast-check/vitest";
import { Text } from "@codemirror/state";
import { expect } from "vite-plus/test";
import { markdownRanges } from "./markdown-decorations";
import { fitColumns, resolveTableWidths } from "./markdown-table";

test.prop([
  fc.array(fc.integer({ min: 1, max: 30 }), { minLength: 2, maxLength: 6 }),
  fc.constantFrom("<br>", "<br/>", "<br />", "<BR>"),
])("改行のあるセルの幅は、最も広い行だけを入れたセルと同じになる", (lengths, tag) => {
  const lines = lengths.map((length) => "字".repeat(length) + "**末尾**");
  const widest = lines[lengths.indexOf(Math.max(...lengths))];
  const doc = Text.of(["| a | b |", "| --- | --- |", `| ${lines.join(tag)} | ${widest} |`]);
  const cells = markdownRanges(doc, new Set(), 0, doc.length)
    .filter(({ value }) => value.spec.class?.includes("cm-file-table-cell"))
    .map(({ value }) => value.spec.attributes.style);

  expect(cells).toHaveLength(4);
  expect(cells[2]).toBe(cells[3]);
});

const needs = fc.array(fc.double({ min: 0.5, max: 80, noNaN: true }), {
  minLength: 1,
  maxLength: 8,
});
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

test.prop([needs, fc.double({ min: 1, max: 200, noNaN: true })])(
  "収まらない表は、ちょうど使える幅に収め、どの列も要る幅より広げない",
  (wanted, available) => {
    fc.pre(sum(wanted) > available);
    const fitted = fitColumns(wanted, available);

    expect(sum(fitted)).toBeCloseTo(available, 6);
    fitted.forEach((width, index) => expect(width).toBeLessThanOrEqual(wanted[index] + 1e-9));
  },
);

test.prop([needs, fc.double({ min: 1, max: 200, noNaN: true })])(
  "縮めた列は同じ幅で、縮めなかった列はどれもその幅以下である",
  (wanted, available) => {
    const fitted = fitColumns(wanted, available);
    const shrunk = fitted.filter((width, index) => width < wanted[index] - 1e-9);
    if (shrunk.length === 0) return;
    const share = Math.min(...shrunk);

    shrunk.forEach((width) => expect(width).toBeCloseTo(share, 6));
    wanted.forEach((need, index) => {
      if (fitted[index] >= need - 1e-9) expect(need).toBeLessThanOrEqual(share + 1e-9);
    });
  },
);

test.prop([needs, fc.double({ min: 1, max: 200, noNaN: true })])(
  "収まる表は、置き場所の幅いっぱいに広げ、自然な幅の比で分ける",
  (wanted, extra) => {
    const available = sum(wanted) + extra;
    const fitted = fitColumns(wanted, available);
    const scale = available / sum(wanted);

    expect(sum(fitted)).toBeCloseTo(available, 6);
    fitted.forEach((width, index) => {
      expect(width).toBeCloseTo(wanted[index]! * scale, 6);
      expect(width).toBeGreaterThanOrEqual(wanted[index]! - 1e-9);
    });
  },
);

const contents = fc.array(fc.double({ min: 0.1, max: 40, noNaN: true }), {
  minLength: 1,
  maxLength: 5,
});
const layoutOptions = fc.record({
  padding: fc.double({ min: 0, max: 20, noNaN: true }),
  border: fc.double({ min: 0, max: 2, noNaN: true }),
  cap: fc.option(fc.double({ min: 1, max: 20, noNaN: true }), { nil: undefined }),
});
test.prop([contents, fc.double({ min: 1, max: 400, noNaN: true }), layoutOptions])(
  "表の幅は列の幅の合計で、上限のある列の内容は上限より広げない",
  (wanted, available, options) => {
    const fitted = resolveTableWidths(wanted, available, options);
    const needs = wanted.map(
      (content) =>
        Math.min(content, options.cap ?? Number.POSITIVE_INFINITY) +
        options.padding +
        options.border,
    );
    const wantedSum = sum(needs);

    expect(sum(fitted.columns)).toBeCloseTo(fitted.width, 6);
    if (options.cap !== undefined && wantedSum > available) {
      expect(fitted.width).toBeCloseTo(wantedSum, 6);
      fitted.columns.forEach((width, index) => expect(width).toBeCloseTo(needs[index]!, 6));
      return;
    }
    expect(fitted.width).toBeCloseTo(available, 6);
    if (!Number.isFinite(options.cap ?? Number.POSITIVE_INFINITY) && wantedSum > available) {
      fitted.columns.forEach((width, index) =>
        expect(width).toBeLessThanOrEqual(needs[index]! + 1e-9),
      );
    }
  },
);
