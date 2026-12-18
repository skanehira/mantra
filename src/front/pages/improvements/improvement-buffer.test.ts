import { describe, expect, it, vi } from "vite-plus/test";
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
    branch: "sukuna/improve-imp1",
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
    openThreads: new Set(),
    onExpand: vi.fn(),
    onToggleThread: vi.fn(),
    formatTime: () => "12/19 04:00",
    ...overrides,
  });

describe("改善案のバッファの行", () => {
  it("見出し・差分の行・「残り n 行を開く」・変更背景とコメントの行の順に並ぶ", () => {
    const lines = Array.from({ length: 30 }, (_, index) =>
      line("ctx", index + 1, `行${index + 1}`),
    );
    const { lines: rows, meta } = build({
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
    expect(rows[0]).toMatchObject({ kind: "text", strong: true, id: "item:i1" });
    expect(rows[0]?.text).toContain("索引の確認を足す");
    expect(rows[0]?.text).toContain("［レビュー待ち］");
    expect(rows[0]?.text).toContain("rule.md");
    expect(rows.slice(1, 11)).toHaveLength(10);
    expect(rows[11]).toMatchObject({ kind: "note", text: "残り 20 行を開く", id: "more:i1" });
    expect(rows[12]?.text).toContain("変更背景・コメント 1 件");
    expect(meta[12]?.type).toBe("thread");
  });

  it("25 行以下の差分は畳まず、バイナリは差分を出さない", () => {
    const lines = Array.from({ length: 25 }, (_, index) =>
      line("ctx", index + 1, `行${index + 1}`),
    );
    const small = build({
      improvements: [
        improvement({
          items: [
            item({
              diff: {
                path: "rule.md",
                status: "modified",
                binary: false,
                hunks: [{ oldStart: 1, oldLines: 25, newStart: 1, newLines: 25, lines }],
              },
            }),
          ],
        }),
      ],
    });
    expect(small.lines.some((row) => row.text.startsWith("残り "))).toBe(false);
    const binary = build({
      improvements: [
        improvement({
          items: [
            item({
              diff: { path: "a.png", status: "modified", binary: true, hunks: [] },
            }),
          ],
        }),
      ],
    });
    expect(binary.lines.some((row) => row.text === "バイナリのため差分を出しません")).toBe(true);
  });

  it("変更背景とコメントは閉じており、開くと背景とコメントを出す", () => {
    const closed = build();
    expect(closed.lines[closed.lines.length - 1]?.text).toBe(
      "▸ 行 58〜59 変更背景・コメント 1 件　Enter 開く",
    );
    expect(closed.lines.some((row) => row.text.includes("当てはまる場面"))).toBe(false);
    const opened = build({ openThreads: new Set(["i1"]) });
    expect(opened.lines.some((row) => row.text.includes("索引を確かめる"))).toBe(true);
    expect(opened.lines.some((row) => row.text === "設計でも要りますか?")).toBe(true);
    expect(opened.lines.some((row) => row.text.includes("あなた"))).toBe(true);
  });

  it("コメントが無いときは案内を出し、返信中は表示を出す", () => {
    const none = build({
      improvements: [improvement({ items: [item({ comments: [] })] })],
      openThreads: new Set(["i1"]),
    });
    expect(
      none.lines.some((row) => row.text.startsWith("まだコメントはありません。この行範囲について")),
    ).toBe(true);
    const replying = build({
      improvements: [improvement({ items: [item({ replying: true })] })],
      openThreads: new Set(["i1"]),
    });
    expect(replying.lines.some((row) => row.text === "AI が返信しています…")).toBe(true);
  });

  it("反映済みと却下した変更の単位は出さず、0 件なら案内を出す", () => {
    const hidden = build({
      improvements: [improvement({ items: [item({ state: "applied" })] })],
    });
    expect(hidden.lines[0]?.text).toBe("反映していない差分はありません");
    expect(hidden.lines[1]?.text).toContain(
      "04:00 を待たずに作るときは「今すぐまとめる」を押します。",
    );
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

  it("検証を緩める変更は見出しに印を出し、変更背景を Markdown の行としてまとめる", () => {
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
      openThreads: new Set(["i1"]),
    });
    expect(loosened.lines[0]?.text).toContain("検証を緩める変更を含む");
    const backgrounds = loosened.lines.filter((row) => row.markdown);
    expect(backgrounds.map((row) => row.text)).toEqual([
      "- **索引を確かめる**",
      "  検証を緩める変更を含みます",
      "  AI が示した根拠: 判断を変えていない",
    ]);
    expect(new Set(backgrounds.map((row) => row.seq)).size).toBe(1);
  });
});

describe("改善案のバッファの検索", () => {
  const { meta } = build({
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
    expect(searchMatches(meta, "索引を確かめる").length).toBeGreaterThan(0);
    expect(searchMatches(meta, "当てはまる場面")).toHaveLength(1);
    expect(searchMatches(meta, "設計でも要りますか")).toHaveLength(1);
    expect(searchMatches(meta, "索引の確認を足す")).toHaveLength(1);
  });

  it("大文字が入っていれば区別し、無ければ区別しない", () => {
    expect(searchMatches(meta, "db")).toHaveLength(1);
    expect(searchMatches(meta, "DB")).toHaveLength(1);
    expect(searchMatches(meta, "Db")).toHaveLength(0);
  });

  it("次・前の一致へ移り、端では反対の端から続ける", () => {
    const matches = searchMatches(meta, "索引");
    expect(matches.length).toBeGreaterThan(1);
    expect(findMatch(meta, "索引", matches[0]! - 1, 1)).toEqual({
      index: matches[0]!,
      wrapped: false,
    });
    expect(findMatch(meta, "索引", matches[matches.length - 1]!, 1)).toEqual({
      index: matches[0]!,
      wrapped: true,
    });
    expect(findMatch(meta, "索引", matches[0]!, -1)).toEqual({
      index: matches[matches.length - 1]!,
      wrapped: true,
    });
    expect(findMatch(meta, "みつからない", 0, 1)).toBeNull();
  });
});
