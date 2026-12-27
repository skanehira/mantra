import { describe, expect, it } from "vite-plus/test";
import type { Improvement, ImprovementItemView, LastApply } from "../../../shared/api/improvements";
import {
  buildHeaderStops,
  buildImprovementBuffer,
  buildLastApplyStops,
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

  it("折り返す長い行を含む差分でも、差分の行は 1 行につき 1 つの止まる位置で、j / k の移動先と / の一致は元の行のまま", () => {
    const long = (no: number) => line("add", no, `折り返す語折り返す語${"長い語".repeat(40)}`);
    const lines = [long(1), long(2), long(3)];
    const { cards, stops } = build({
      improvements: [
        improvement({
          items: [
            item({
              diff: {
                path: "rule.md",
                status: "modified",
                binary: false,
                hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 3, lines }],
              },
            }),
          ],
        }),
      ],
    });
    expect(cards[0]?.rows).toHaveLength(3);
    expect(stops.filter((stop) => stop.type === "line").map((stop) => stop.id)).toEqual([
      "diff:i1:0",
      "diff:i1:1",
      "diff:i1:2",
    ]);
    const matches = searchMatches(stops, "折り返す語");
    expect(matches).toEqual([1, 2, 3]);
    expect(findMatch(stops, "折り返す語", 1, 1)).toEqual({ index: 2, wrapped: false });
    expect(findMatch(stops, "折り返す語", 2, -1)).toEqual({ index: 1, wrapped: false });
  });

  it("25 行の畳み方は折り返した後の見た目の行数ではなく元の行数で数える", () => {
    const long = (no: number) => line("add", no, `${"折り返す語".repeat(2)}${"長い語".repeat(40)}`);
    const withLines = (count: number) =>
      build({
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
                      oldLines: 0,
                      newStart: 1,
                      newLines: count,
                      lines: Array.from({ length: count }, (_, index) => long(index + 1)),
                    },
                  ],
                },
              }),
            ],
          }),
        ],
      });
    const at25 = withLines(25);
    expect(at25.cards[0]?.rows).toHaveLength(25);
    expect(at25.cards[0]?.hiddenCount).toBe(0);
    expect(at25.stops.some((stop) => stop.type === "more")).toBe(false);
    const at26 = withLines(26);
    expect(at26.cards[0]?.rows).toHaveLength(10);
    expect(at26.cards[0]?.hiddenCount).toBe(16);
    expect(at26.stops.find((stop) => stop.type === "more")?.searchText).toBe("残り 16 行を開く");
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

describe("改善案の画面の3つの領域と操作の要素", () => {
  it("見出しの領域は、進捗の詳細を常に先頭に置き、回が動いていないときは件数の入力欄と今すぐまとめるを、採用した変更があるときは反映のボタンを置き、回が動いているときは入力欄と回のボタンを置かず、やり直しの対象があるときはやり直すを置く", () => {
    const ids = (input: Parameters<typeof buildHeaderStops>[0]) =>
      buildHeaderStops(input).map((stop) => stop.id);
    expect(
      ids({
        running: false,
        roundSending: false,
        retryAvailable: false,
        adoptedCount: 0,
        sendingApply: false,
      }),
    ).toEqual(["header:progress", "header:pickLimit", "header:round"]);
    expect(
      ids({
        running: false,
        roundSending: true,
        retryAvailable: false,
        adoptedCount: 1,
        sendingApply: false,
      }),
    ).toEqual(["header:progress", "header:pickLimit", "header:apply"]);
    expect(
      ids({
        running: true,
        roundSending: false,
        retryAvailable: true,
        adoptedCount: 1,
        sendingApply: false,
      }),
    ).toEqual(["header:progress", "header:apply"]);
    expect(
      ids({
        running: true,
        roundSending: false,
        retryAvailable: true,
        adoptedCount: 0,
        sendingApply: false,
      }),
    ).toEqual(["header:progress"]);
    expect(
      ids({
        running: false,
        roundSending: false,
        retryAvailable: false,
        adoptedCount: 1,
        sendingApply: true,
      }),
    ).toEqual(["header:progress", "header:pickLimit", "header:round"]);
    expect(
      ids({
        running: false,
        roundSending: false,
        retryAvailable: true,
        adoptedCount: 1,
        sendingApply: false,
      }),
    ).toEqual([
      "header:progress",
      "header:pickLimit",
      "header:round",
      "header:apply",
      "header:retry",
    ]);
    expect(
      ids({
        running: false,
        roundSending: true,
        retryAvailable: true,
        adoptedCount: 0,
        sendingApply: false,
      }),
    ).toEqual(["header:progress", "header:pickLimit"]);
  });

  it("前回の反映の領域は、完了と失敗のときだけボタンを置き、反映中と閉じたときは置かない", () => {
    const done: LastApply = {
      id: "r1",
      state: "done",
      appliedCount: 1,
      failures: [],
      messages: [],
      replying: false,
      createdAt: 1,
      finishedAt: 2,
    };
    const failed: LastApply = { ...done, state: "failed", appliedCount: 0 };
    const applying: LastApply = { ...done, state: "applying", finishedAt: null };
    const ids = (
      lastApply: LastApply | null,
      extra: Partial<Parameters<typeof buildLastApplyStops>[0]> = {},
    ) =>
      buildLastApplyStops({
        lastApply,
        hidden: false,
        adoptedCount: 0,
        retrySending: false,
        chatOpen: false,
        failureReplying: false,
        ...extra,
      }).map((stop) => stop.id);
    expect(ids(null)).toEqual([]);
    expect(ids(done)).toEqual(["lastApply:close"]);
    expect(ids(done, { hidden: true })).toEqual([]);
    expect(ids(applying)).toEqual([]);
    expect(ids(failed)).toEqual(["lastApply:close", "lastApply:toggleChat"]);
    expect(ids(failed, { adoptedCount: 2 })).toEqual([
      "lastApply:close",
      "lastApply:retry",
      "lastApply:toggleChat",
    ]);
    expect(
      ids(failed, {
        adoptedCount: 2,
        retrySending: true,
        chatOpen: true,
        failureReplying: false,
      }),
    ).toEqual(["lastApply:close", "lastApply:toggleChat", "lastApply:reply"]);
    expect(ids(failed, { chatOpen: true, failureReplying: true })).toEqual([
      "lastApply:close",
      "lastApply:toggleChat",
    ]);
  });

  it("変更背景とコメントを開いている操作できる変更の単位にだけ、採用・却下・返信の要素を並べ、その文字は検索の対象にしない", () => {
    const closed = build();
    expect(closed.stops.map((stop) => stop.type)).not.toContain("adopt");
    const opened = build({ openThreads: new Set(["i1"]) });
    expect(opened.stops.map((stop) => stop.id)).toEqual([
      "item:i1",
      "diff:i1:0",
      "diff:i1:1",
      "thread:i1",
      "adopt:i1",
      "reject:i1",
      "reply:i1",
    ]);
    expect(opened.stops.slice(-3).every((stop) => stop.searchText === "")).toBe(true);
    expect(searchMatches(opened.stops, "採用する")).toEqual([]);
    const replying = build({
      openThreads: new Set(["i1"]),
      improvements: [improvement({ items: [item({ replying: true })] })],
    });
    expect(replying.stops.map((stop) => stop.id)).not.toContain("adopt:i1");
    const replyOpen = build({
      openThreads: new Set(["i1"]),
      composer: { kind: "reply", itemId: "i1" },
    });
    expect(replyOpen.stops.map((stop) => stop.id)).toEqual([
      "item:i1",
      "diff:i1:0",
      "diff:i1:1",
      "thread:i1",
      "adopt:i1",
      "reject:i1",
    ]);
    const rejectOpen = build({
      openThreads: new Set(["i1"]),
      composer: { kind: "reject", itemId: "i1" },
    });
    expect(rejectOpen.stops.map((stop) => stop.id)).toEqual([
      "item:i1",
      "diff:i1:0",
      "diff:i1:1",
      "thread:i1",
    ]);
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
