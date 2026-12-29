import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { inlineDiffRanges, type InlineDiffLine } from "./diff-inline";

const del = (text: string): InlineDiffLine => ({ kind: "del", text });
const add = (text: string): InlineDiffLine => ({ kind: "add", text });
const ctx = (text: string): InlineDiffLine => ({ kind: "ctx", text });

describe("行の中で変わった範囲", () => {
  it("「在庫は出荷時に減らす。」が「在庫は予約の作成時に引き当て、出荷時に減らす。」に変わると、追加した行の「予約の作成時に引き当て、」だけが濃くなる", () => {
    const lines = [
      del("在庫は出荷時に減らす。"),
      add("在庫は予約の作成時に引き当て、出荷時に減らす。"),
    ];

    const ranges = inlineDiffRanges(lines);

    expect(ranges).toEqual([[], [{ from: 3, to: 15 }]]);
    expect(lines[1].text.slice(3, 15)).toBe("予約の作成時に引き当て、");
  });

  it("共通する語や記号が無い組は行の本文全体が濃くなり、削除した行の語や記号がすべて同じ順で残るときは削除した行に濃い部分が出ない", () => {
    expect(inlineDiffRanges([del("alpha beta"), add("gamma delta")])).toEqual([
      [{ from: 0, to: 10 }],
      [{ from: 0, to: 11 }],
    ]);
    expect(inlineDiffRanges([del("alpha beta"), add("alpha x beta")])).toEqual([
      [],
      [{ from: 6, to: 8 }],
    ]);
  });

  it("削除した行と追加した行の数が違ってもかたまり全体で比べ、共通の部分に 1 つも選ばれなかった行は本文全体が濃くなる", () => {
    expect(inlineDiffRanges([del("alpha beta"), add("alpha"), add("gamma")])).toEqual([
      [{ from: 5, to: 10 }],
      [],
      [{ from: 0, to: 5 }],
    ]);
  });

  it("行をまたいで同じ語や記号が一致することがある", () => {
    const ranges = inlineDiffRanges([
      del("alpha beta"),
      del("gamma delta"),
      add("alpha gamma delta beta"),
    ]);

    expect(ranges).toEqual([[{ from: 6, to: 10 }], [], [{ from: 17, to: 22 }]]);
  });

  it("追加だけ・削除だけの組は行の本文全体が濃くなる", () => {
    expect(inlineDiffRanges([add("new line")])).toEqual([[{ from: 0, to: 8 }]]);
    expect(inlineDiffRanges([del("old")])).toEqual([[{ from: 0, to: 3 }]]);
  });

  it("変わらない行には濃い範囲を返さない", () => {
    expect(inlineDiffRanges([ctx("alpha"), del("beta"), add("gamma"), ctx("delta")])).toEqual([
      [],
      [{ from: 0, to: 4 }],
      [{ from: 0, to: 5 }],
      [],
    ]);
  });

  it("空の行は濃くならず、1 文字の行は変わったときだけ濃くなる", () => {
    expect(inlineDiffRanges([del(""), add("")])).toEqual([[], []]);
    expect(inlineDiffRanges([del("a"), add("b")])).toEqual([
      [{ from: 0, to: 1 }],
      [{ from: 0, to: 1 }],
    ]);
    expect(inlineDiffRanges([del("a"), add("a")])).toEqual([[], []]);
  });

  it("空白だけの行と空白だけの変更では濃い範囲を返さない", () => {
    expect(inlineDiffRanges([del("   "), add("  ")])).toEqual([[], []]);
    expect(inlineDiffRanges([del("foo bar"), add("foo  bar")])).toEqual([[], []]);
    expect(inlineDiffRanges([del("  foo"), add(" foo")])).toEqual([[], []]);
  });

  it("空白だけを共通にして語や記号がすべて変わった組は、間の空白も含めて行の本文全体が濃くなる", () => {
    expect(inlineDiffRanges([del("foo bar"), add("baz qux")])).toEqual([
      [{ from: 0, to: 7 }],
      [{ from: 0, to: 7 }],
    ]);
  });

  it("サロゲートペアは 2 つの添字を占める", () => {
    expect(inlineDiffRanges([del("😀a"), add("😀b")])).toEqual([
      [{ from: 2, to: 3 }],
      [{ from: 2, to: 3 }],
    ]);
  });
});

describe("上限", () => {
  it("変わる区切りが 100 の組は比べ、101 の組は比べない", () => {
    const old100 = "あ、".repeat(25);
    const new100 = "い。".repeat(25);
    expect(inlineDiffRanges([del(old100), add(new100)])).toEqual([
      [{ from: 0, to: 50 }],
      [{ from: 0, to: 50 }],
    ]);
    expect(inlineDiffRanges([del(old100), add(`${new100}う`)])).toEqual([[], []]);
  });

  it("5,000 文字の行は比べ、5,001 文字の行は比べない", () => {
    expect(inlineDiffRanges([del("a".repeat(5000)), add("b".repeat(5000))])).toEqual([
      [{ from: 0, to: 5000 }],
      [{ from: 0, to: 5000 }],
    ]);
    expect(inlineDiffRanges([del("a".repeat(5001)), add("b".repeat(5001))])).toEqual([[], []]);
  });

  it("1 行の文字数はサロゲートペアを含む Unicode コードポイントで数える", () => {
    const old = `${"😀".repeat(4999)}a`;
    const next = `${"😀".repeat(4999)}b`;
    expect(inlineDiffRanges([del(old), add(next)])).toEqual([
      [{ from: 9998, to: 9999 }],
      [{ from: 9998, to: 9999 }],
    ]);
    const overOld = `${"😀".repeat(5000)}a`;
    const overNew = `${"😀".repeat(5000)}b`;
    expect(inlineDiffRanges([del(overOld), add(overNew)])).toEqual([[], []]);
  });

  it("上限を超える行を含む組だけを比べず、ほかの組は比べる", () => {
    const ranges = inlineDiffRanges([
      del("a"),
      add("b"),
      ctx("cut"),
      del("x".repeat(5001)),
      add("y"),
    ]);

    expect(ranges).toEqual([[{ from: 0, to: 1 }], [{ from: 0, to: 1 }], [], [], []]);
  });

  it("1 つの差分で 500 組までは比べ、501 組目からは比べない", () => {
    const lines: InlineDiffLine[] = [];
    for (let group = 0; group < 501; group += 1) {
      lines.push(del("a"), add("b"));
      if (group < 500) lines.push(ctx("ctx"));
    }

    const ranges = inlineDiffRanges(lines);
    const compared = ranges.slice(0, 1500);

    expect(compared.filter((_, index) => index % 3 !== 2).every((line) => line.length === 1)).toBe(
      true,
    );
    expect(compared.filter((_, index) => index % 3 === 2).every((line) => line.length === 0)).toBe(
      true,
    );
    expect(ranges.slice(1500)).toEqual([[], []]);
  });
});

describe("濃い地の色のコントラスト", () => {
  const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");
  const color = (name: string): string => {
    const match = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
    if (match === null) throw new Error(`--color-${name} がありません`);
    return match[1];
  };
  const luminance = (hex: string): number => {
    const channels = [1, 3, 5].map((offset) => {
      const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const contrast = (left: string, right: string): number => {
    const a = luminance(left);
    const b = luminance(right);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  it("文字の色 ink は add-strong と del-strong の上で 4.5:1 以上のコントラストになる", () => {
    const ink = color("ink");
    const addStrong = color("add-strong");
    const delStrong = color("del-strong");

    expect({ addStrong, delStrong }).toEqual({ addStrong: "#93d8aa", delStrong: "#f5a9ba" });
    expect(contrast(ink, addStrong)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(ink, delStrong)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("性能", () => {
  const measure = (run: () => void) => {
    run();
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      run();
      return performance.now() - start;
    }).sort((left, right) => left - right);
    return { median: times[2], max: times[4] };
  };
  const base600 = "在庫は出荷時に減らす。".repeat(60).slice(0, 600);
  const similar600 = `${base600.slice(0, 300)}予約の作成時に引き当て、${base600.slice(312)}`;
  const different600 = "const total = items.reduce((sum, item) => sum + item.price, 0); "
    .repeat(20)
    .slice(0, 600);
  const base4700 = "在庫は出荷時に減らす。".repeat(430).slice(0, 4700);
  const similar4700 = `${base4700.slice(0, 2300)}予約の作成時に引き当て、${base4700.slice(2312)}`;
  const overLimit = "z".repeat(5001);
  const groups600: InlineDiffLine[] = [];
  for (let group = 0; group < 200; group += 1) {
    if (group % 2 === 0) groups600.push(del(base600), add(similar600));
    else groups600.push(del(base600), add(different600));
    groups600.push(ctx("cut"));
  }
  const groups4700: InlineDiffLine[] = [];
  for (let group = 0; group < 50; group += 1) {
    groups4700.push(del(base4700), add(similar4700), ctx("cut"));
  }
  groups4700.push(del(overLimit), add("x"));

  it("600 文字の行を 200 組含む差分は中央値と最も遅い値が 100 ミリ秒以内で、上限を超える組は範囲を返さず、同じ並びは同じ範囲、行が変われば新しい範囲を返す", () => {
    const first = measure(() => inlineDiffRanges(groups600));
    const ranges = inlineDiffRanges(groups600);
    const again = inlineDiffRanges(groups600);
    const changed = groups600.map((line, index) =>
      index === 0 ? { ...line, text: line.text.replace("在庫", "予約") } : line,
    );
    const next = inlineDiffRanges(changed);

    expect(first.median).toBeLessThanOrEqual(100);
    expect(first.max).toBeLessThanOrEqual(100);
    expect(ranges[0].length).toBeGreaterThan(0);
    expect(again).toEqual(ranges);
    expect(next[0]).not.toEqual(ranges[0]);
    expect(next[0].length).toBeGreaterThan(0);
  });

  it("4,700 文字の似た行を 50 組含む差分は中央値と最も遅い値が 100 ミリ秒以内で、上限を超える組は範囲を返さない", () => {
    const measured = measure(() => inlineDiffRanges(groups4700));
    const ranges = inlineDiffRanges(groups4700);

    expect(measured.median).toBeLessThanOrEqual(100);
    expect(measured.max).toBeLessThanOrEqual(100);
    expect(ranges[0].length).toBeGreaterThan(0);
    expect(ranges[1].length).toBeGreaterThan(0);
    expect(ranges.at(-2)).toEqual([]);
    expect(ranges.at(-1)).toEqual([]);
  });
});
