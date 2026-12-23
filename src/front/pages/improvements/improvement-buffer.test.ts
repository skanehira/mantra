import { describe, expect, it } from "vite-plus/test";
import type { Improvement, ImprovementItemView } from "../../../shared/api/improvements";
import {
  buildImprovementBuffer,
  findMatch,
  improvementsSummary,
  searchMatches,
} from "./improvement-buffer";

const line = (kind: "add" | "del" | "ctx", no: number, text: string) => ({
  kind,
  oldNo: kind === "add" ? null : no,
  newNo: kind === "del" ? null : no,
  text,
});

function item(extra: Partial<ImprovementItemView> = {}): ImprovementItemView {
  return {
    id: "i1",
    path: "rule.md",
    state: "open",
    conflictResolved: false,
    replying: false,
    rejectReason: null,
    error: null,
    range: { start: 58, end: 59 },
    loosensVerification: false,
    justification: null,
    why: "- **索引を確かめる**\n  当てはまる場面: 検索を足すとき",
    cautions: [],
    diff: {
      path: "rule.md",
      status: "modified",
      binary: false,
      hunks: [
        {
          oldStart: 58,
          oldLines: 1,
          newStart: 58,
          newLines: 1,
          lines: [line("del", 58, "古い行"), line("add", 58, "索引を確かめる")],
        },
      ],
    },
    comments: [
      {
        id: "c1",
        author: "developer",
        body: "設計でも要りますか?",
        changedDiff: false,
        failed: false,
        createdAt: 100,
      },
    ],
    ...extra,
  };
}

function improvement(extra: Partial<Improvement> = {}): Improvement {
  return {
    id: "imp1",
    source: "lessons",
    target: "harness",
    project: null,
    title: "索引の確認を足す",
    body: "本文",
    justification: null,
    repository: "owner/harness",
    repositoryPath: "/repo",
    defaultBranch: "main",
    branch: "mantra/improve-imp1",
    baseCommit: "a",
    headCommit: "b",
    state: "open",
    loosensVerification: false,
    createdAt: 1000,
    appliedCommit: null,
    lessons: [],
    judgments: [],
    items: [item()],
    ...extra,
  };
}

const build = (overrides: Partial<Parameters<typeof buildImprovementBuffer>[0]> = {}) =>
  buildImprovementBuffer({
    improvements: [improvement()],
    expanded: new Set(),
    ...overrides,
  });

describe("改善案の画面の変更の単位とカーソルの止まる行", () => {
  it("見出し・差分の行・「残り n 行を開く」・変更背景とコメントの行の順に止まる", () => {
    const lines = Array.from({ length: 30 }, (_, index) =>
      line("ctx", index + 1, `行${index + 1}`),
    );
    const { cards, stops } = build({
      improvements: [
        improvement({
          items: [
            item({
              diff: {
                path: "rule.md",
                status: "modified",
                binary: false,
                hunks: [{ oldStart: 1, oldLines: 30, newStart: 1, newLines: 30, lines }],
              },
            }),
          ],
        }),
      ],
    });
    const card = cards[0]!;
    expect(card.rows).toHaveLength(10);
    expect(card.hiddenCount).toBe(20);
    expect(card.stopIndex.item).toBe(0);
    expect(card.stopIndex.more).toBe(11);
    expect(card.stopIndex.thread).toBe(12);
    expect(stops[0]).toMatchObject({ id: "item:i1", type: "item" });
    expect(stops[0]?.searchText).toContain("索引の確認を足す");
    expect(stops[0]?.searchText).toContain("［レビュー待ち］");
    expect(stops[0]?.searchText).toContain("このアプリの harness/");
    expect(card.rows[0]).toMatchObject({
      index: 0,
      lineNo: 1,
      kind: "same",
      sign: " ",
      display: " 行1",
    });
    expect(stops[1]).toMatchObject({ id: "diff:i1:0", type: "line" });
    expect(stops[11]).toMatchObject({ id: "more:i1", type: "more" });
    expect(stops[11]?.searchText).toBe("残り 20 行を開く");
    expect(stops[12]).toMatchObject({ id: "thread:i1", type: "thread" });
    expect(stops[12]?.searchText).toContain("変更背景");
    expect(stops[12]?.searchText).toContain("コメント 1 件");
  });

  it("開いた差分は畳まず、25 行以下の差分も畳まず、バイナリは差分を出さない", () => {
    const lines = Array.from({ length: 30 }, (_, index) =>
      line("ctx", index + 1, `行${index + 1}`),
    );
    const opened = build({
      improvements: [
        improvement({
          items: [
            item({
              diff: {
                path: "rule.md",
                status: "modified",
                binary: false,
                hunks: [{ oldStart: 1, oldLines: 30, newStart: 1, newLines: 30, lines }],
              },
            }),
          ],
        }),
      ],
      expanded: new Set(["i1"]),
    });
    expect(opened.cards[0]?.rows).toHaveLength(30);
    expect(opened.cards[0]?.hiddenCount).toBe(0);
    expect(opened.stops.some((stop) => stop.type === "more")).toBe(false);
    const small = build({
      improvements: [
        improvement({
          items: [
            item({
              diff: {
                path: "rule.md",
                status: "modified",
                binary: false,
                hunks: [
                  {
                    oldStart: 1,
                    oldLines: 25,
                    newStart: 1,
                    newLines: 25,
                    lines: lines.slice(0, 25),
                  },
                ],
              },
            }),
          ],
        }),
      ],
    });
    expect(small.cards[0]?.hiddenCount).toBe(0);
    const binary = build({
      improvements: [
        improvement({
          items: [item({ diff: { path: "a.png", status: "modified", binary: true, hunks: [] } })],
        }),
      ],
    });
    expect(binary.cards[0]?.binary).toBe(true);
    expect(binary.cards[0]?.rows).toEqual([]);
    expect(binary.stops.some((stop) => stop.type === "binary")).toBe(true);
    expect(binary.stops.find((stop) => stop.type === "binary")?.searchText).toBe(
      "バイナリのため差分を出しません",
    );
  });

  it("変更背景とコメントは開閉に関わらず検索の対象に含み、返信中も示す", () => {
    const { stops } = build();
    const thread = stops.find((stop) => stop.type === "thread");
    expect(thread?.searchText).toContain("行 58〜59");
    expect(thread?.searchText).toContain("当てはまる場面: 検索を足すとき");
    expect(thread?.searchText).toContain("あなた 設計でも要りますか?");
    const replying = build({
      improvements: [improvement({ items: [item({ replying: true, comments: [] })] })],
    });
    expect(replying.stops.find((stop) => stop.type === "thread")?.searchText).toContain(
      "AI が返信しています",
    );
    expect(replying.cards[0]?.operable).toBe(false);
  });

  it("反映済みと却下した変更の単位は出さない", () => {
    const hidden = build({
      improvements: [improvement({ items: [item({ state: "applied" })] })],
    });
    expect(hidden.cards).toEqual([]);
    expect(hidden.stops).toEqual([]);
  });

  it("件数は反映していない改善案とファイルから数え、採用済みの変更を返す", () => {
    const summary = improvementsSummary([
      improvement({ id: "a", items: [item({ id: "i1", state: "adopted" })] }),
      improvement({ id: "b", items: [item({ id: "i2", path: "other.md" })] }),
      improvement({ id: "c", items: [item({ id: "i3", state: "rejected" })] }),
    ]);
    expect(summary.improvements).toBe(2);
    expect(summary.files).toBe(2);
    expect(summary.adopted.map((entry) => entry.id)).toEqual(["i1"]);
  });

  it("検証を緩める変更は見出しに印を出し、理由の文を検索の対象に含める", () => {
    const loosened = build({
      improvements: [
        improvement({
          items: [
            item({
              loosensVerification: true,
              justification: "判断を変えていない",
              why: "- **索引を確かめる**\n  検証を緩める変更を含みます\n  AI が示した根拠: 判断を変えていない",
            }),
          ],
        }),
      ],
    });
    expect(loosened.stops[0]?.searchText).toContain("検証を緩める変更を含む");
    expect(loosened.stops.find((stop) => stop.type === "thread")?.searchText).toContain(
      "AI が示した根拠: 判断を変えていない",
    );
  });
});

describe("改善案の画面の検索", () => {
  const { stops } = build({
    improvements: [
      improvement({
        items: [
          item({
            diff: {
              path: "rule.md",
              status: "modified",
              binary: false,
              hunks: [
                {
                  oldStart: 1,
                  oldLines: 1,
                  newStart: 1,
                  newLines: 1,
                  lines: [line("add", 1, "DB の索引を確かめる")],
                },
              ],
            },
          }),
        ],
      }),
    ],
  });

  it("差分・見出し・変更背景・折りたたんだコメントの中も探す", () => {
    expect(searchMatches(stops, "索引を確かめる").length).toBeGreaterThan(0);
    expect(searchMatches(stops, "当てはまる場面")).toHaveLength(1);
    expect(searchMatches(stops, "設計でも要りますか")).toHaveLength(1);
    expect(searchMatches(stops, "索引の確認を足す")).toHaveLength(1);
  });

  it("大文字が入っていれば区別し、無ければ区別しない", () => {
    expect(searchMatches(stops, "db")).toHaveLength(1);
    expect(searchMatches(stops, "DB")).toHaveLength(1);
    expect(searchMatches(stops, "Db")).toHaveLength(0);
  });

  it("次・前の一致へ移り、端では反対の端から続ける", () => {
    const matches = searchMatches(stops, "索引");
    expect(matches.length).toBeGreaterThan(1);
    expect(findMatch(stops, "索引", matches[0]! - 1, 1)).toEqual({
      index: matches[0]!,
      wrapped: false,
    });
    expect(findMatch(stops, "索引", matches[matches.length - 1]!, 1)).toEqual({
      index: matches[0]!,
      wrapped: true,
    });
    expect(findMatch(stops, "索引", matches[0]!, -1)).toEqual({
      index: matches[matches.length - 1]!,
      wrapped: true,
    });
    expect(findMatch(stops, "みつからない", 0, 1)).toBeNull();
  });
});
