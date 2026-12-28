import { expect, it } from "vite-plus/test";
import type { Improvement, ImprovementItemView, LastApply } from "../../../shared/api/improvements";
import type { ImprovementView } from "../../../shared/settings/improvement";
import type { LineInfo } from "../../buffer/line";
import type { BufferSelection } from "../../buffer/selection";
import {
  buildImprovementBuffer,
  findQuoteRow,
  improvementsSummary,
  quoteFromSelection,
  type ImprovementBufferInput,
} from "./improvement-buffer";

const item = (extra: Partial<ImprovementItemView> = {}): ImprovementItemView => ({
  id: "i1",
  path: "docs/rule.md",
  state: "open",
  conflictResolved: false,
  replying: false,
  rejectReason: null,
  error: null,
  range: { start: 1, end: 2 },
  loosensVerification: false,
  justification: null,
  why: "- **索引を確かめる**\n  当てはまる場面: 検索を足すとき",
  cautions: [],
  diff: {
    path: "docs/rule.md",
    status: "modified",
    binary: false,
    hunks: [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: [
          { kind: "del", oldNo: 1, newNo: null, text: "古い行" },
          { kind: "add", oldNo: null, newNo: 1, text: "新しい行" },
          { kind: "ctx", oldNo: 2, newNo: 2, text: "そのまま" },
        ],
      },
    ],
  },
  comments: [],
  ...extra,
});

const improvement = (extra: Partial<Improvement> = {}): Improvement => ({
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
  branch: "mantra/improve-1",
  baseCommit: "b1",
  headCommit: "h1",
  state: "open",
  loosensVerification: false,
  createdAt: 1000,
  appliedCommit: null,
  lessons: [],
  judgments: [],
  items: [item()],
  ...extra,
});

const round = (extra: Partial<ImprovementView> = {}): ImprovementView => ({
  enabled: true,
  personalRepository: "",
  personalPaths: "",
  state: {
    lastStartedAt: 1796950000000,
    lastFinishedAt: null,
    lastKind: "daily",
    lastFullStartedAt: null,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: null,
  },
  ...extra,
});

function build(overrides: Partial<ImprovementBufferInput> = {}) {
  return buildImprovementBuffer({
    improvements: [improvement()],
    lastApply: null,
    lastApplyHidden: false,
    round: round(),
    formatTime: (at) => `時刻:${at}`,
    expanded: new Set(),
    fileViews: new Map(),
    failureChatOpen: false,
    failureReplying: false,
    roundSending: false,
    retrySending: false,
    confirmStatus: "idle",
    ...overrides,
  });
}

const texts = (lines: readonly LineInfo[]) => lines.map((line) => line.text);

it("見出しの行とメニューの行とキーの案内を並べ、改善案ごとの見出しと変更の単位と差分とメニューを並べる", () => {
  const view = build();
  const lines = view.lines;
  expect(lines[0]).toMatchObject({
    kind: "heading",
    text: "改善案　1 件・1 ファイル　最後にまとめた時刻: 時刻:1796950000000",
  });
  expect(lines.slice(1, 4).map((line) => [line.kind, line.cols, line.action, line.main])).toEqual([
    ["menu", ["採用した変更を反映する", "採用した変更をまとめて反映する"], undefined, true],
    ["menu", ["今すぐまとめる", "拾う会話の件数から回を始める"], "improvement.round", undefined],
    ["menu", ["進捗の詳細", "改善案の進捗の画面を開く"], "improvement.progress", undefined],
  ]);
  expect(lines[4]).toEqual({
    kind: "note",
    text: "番号を押して Enter で実行　v 選んで Space q 質問 / Space c 指示　K 変更の背景　i コメント　/ 検索",
    id: "header:guide",
  });
  expect(texts(lines)).toContain("改善案 1");
  expect(texts(lines)).toContain("索引の確認を足す　変更 1 件");
  expect(texts(lines)).toContain(
    "AI の開発手順　このアプリの harness/ の mantra/improve-1 ブランチ",
  );
  expect(texts(lines)).toContain("本文");
  expect(texts(lines)).toContain("docs/rule.md　変更、追加 1 行、削除 1 行　レビュー待ち");
  expect(texts(lines)).toContain("1 -古い行");
  expect(texts(lines)).toContain("1 +新しい行");
  expect(texts(lines)).toContain("2  そのまま");
  expect(lines.find((line) => line.id === "diff:i1:2")?.kind).toBe("code-wrap");
  const menus = lines.filter((line) => line.kind === "menu").slice(3);
  expect(menus.map((line) => line.cols)).toEqual([
    ["採用する", "この変更を採用する"],
    ["却下する", "理由を書いてこの変更を却下する"],
    ["ファイル全体を見る", "変更後のファイル全体をこの場所に出す"],
  ]);
  expect(menus.map((line) => line.action)).toEqual([
    "improvement.adopt",
    "improvement.reject",
    "improvement.view-file",
  ]);
  expect(view.quoteRows.get("diff:i1:0")).toEqual({
    itemId: "i1",
    source: "diff",
    path: "docs/rule.md",
    lineNo: 1,
    text: "古い行",
  });
});

it("変更の単位の見出しの行の前にバッファの空の行を 1 つ置き、その空の行は引用の対象にならない", () => {
  const view = build({
    improvements: [
      improvement({
        items: [
          item({ id: "i1" }),
          item({
            id: "i2",
            path: "docs/other.md",
            diff: {
              path: "docs/other.md",
              status: "modified",
              binary: false,
              hunks: [
                {
                  oldStart: 10,
                  oldLines: 1,
                  newStart: 10,
                  newLines: 1,
                  lines: [{ kind: "del", oldNo: 10, newNo: null, text: "別の古い" }],
                },
              ],
            },
          }),
        ],
      }),
    ],
  });
  const lines = view.lines;
  const firstHeading = lines.findIndex((line) => line.id === "item:i1");
  expect(lines[firstHeading - 2]?.id).toBe("improvement:imp1:body");
  for (const id of ["i1", "i2"]) {
    const heading = lines.findIndex((line) => line.id === `item:${id}`);
    expect(lines[heading - 1]).toEqual({ kind: "text", text: "", id: `item-gap:${id}` });
  }
  expect(lines.filter((line) => line.text === "").map((line) => line.id)).toEqual([
    "item-gap:i1",
    "item-gap:i2",
  ]);
  const gap = lines.findIndex((line) => line.id === "item-gap:i2");
  expect(quoteFromSelection({ lines, quoteRows: view.quoteRows, cursorLine: gap })).toEqual({
    ok: false,
    reason: "not-quotable",
  });
  const other = lines.findIndex((line) => line.id === "diff:i2:0");
  expect(
    quoteFromSelection({
      lines,
      quoteRows: view.quoteRows,
      selection: selection([gap, other]),
      cursorLine: other,
    }),
  ).toEqual({
    ok: true,
    itemId: "i2",
    quote: { source: "diff", path: "docs/other.md", start: 10, end: 10, lines: ["別の古い"] },
  });
});

it("採用済みの件数があれば反映のボタンに件数を出し、返信中や applying のときは採用と却下を出さずファイルの切り替えだけを出す", () => {
  const adopted = build({
    improvements: [improvement({ items: [item({ state: "adopted" })] })],
  });
  expect(adopted.lines[0]?.text).toContain("採用済み 1 件");
  expect(adopted.lines[1]?.cols?.[0]).toBe("採用した 1 件を反映する");
  expect(adopted.lines[1]?.action).toBe("improvement.apply");
  expect(adopted.lines.find((line) => line.id === "adopt:i1")?.cols?.[0]).toBe("採用を取り消す");

  const replying = build({
    improvements: [improvement({ items: [item({ replying: true, comments: [] })] })],
    fileViews: new Map([
      [
        "i1",
        {
          status: "file",
          file: { path: "docs/rule.md", binary: false, tooLarge: false, lines: [] },
        },
      ],
    ]),
  });
  expect(replying.lines.find((line) => line.id === "adopt:i1")).toBeUndefined();
  expect(replying.lines.find((line) => line.id === "reject:i1")).toBeUndefined();
  expect(replying.lines.find((line) => line.id === "back-to-diff:i1")?.cols?.[0]).toBe(
    "差分だけに戻す",
  );
  expect(replying.lines.find((line) => line.id === "item:i1")?.text).toContain(
    "AI が返信しています",
  );
});

it("25 行を超える差分は先頭 10 行と残りの行に畳み、開くとすべてを出し、zo の動作を持つ", () => {
  const lines = Array.from({ length: 26 }, (_, index) => ({
    kind: "ctx" as const,
    oldNo: index + 1,
    newNo: index + 1,
    text: `行 ${index + 1}`,
  }));
  const long = item({
    diff: {
      path: "docs/rule.md",
      status: "modified",
      binary: false,
      hunks: [{ oldStart: 1, oldLines: 26, newStart: 1, newLines: 26, lines }],
    },
  });
  const folded = build({ improvements: [improvement({ items: [long] })] });
  expect(folded.lines.filter((line) => line.id?.startsWith("diff:i1:"))).toHaveLength(10);
  const more = folded.lines.find((line) => line.id === "more:diff:i1");
  expect(more?.text).toBe("残り 16 行 (Enter か zo で開く)");
  expect(more?.action).toBe("improvement.expand");
  const opened = build({
    improvements: [improvement({ items: [long] })],
    expanded: new Set(["i1"]),
  });
  expect(opened.lines.filter((line) => line.id?.startsWith("diff:i1:"))).toHaveLength(26);
  expect(opened.lines.find((line) => line.id === "more:diff:i1")).toBeUndefined();
});

it("ファイル全体の表示では注記と行番号と差分の記号を出し、バイナリと大きすぎるファイルは文だけを出す", () => {
  const file = {
    path: "docs/rule.md",
    binary: false,
    tooLarge: false,
    lines: [
      { kind: "ctx" as const, lineNo: 1, text: "見出し" },
      { kind: "del" as const, lineNo: 2, text: "古い行" },
      { kind: "add" as const, lineNo: 2, text: "新しい行" },
    ],
  };
  const view = build({
    fileViews: new Map([["i1", { status: "file", file }]]),
  });
  expect(texts(view.lines)).toContain(
    "ファイル全体 · 3 行 (変更後のファイル。削除した行は元の位置に差し込む)",
  );
  expect(texts(view.lines)).toContain("1  見出し");
  expect(texts(view.lines)).toContain("2 -古い行");
  expect(texts(view.lines)).toContain("2 +新しい行");
  expect(view.lines.find((line) => line.id === "file:i1:0")?.kind).toBe("code-wrap");
  expect(view.quoteRows.get("file:i1:1")).toEqual({
    itemId: "i1",
    source: "file",
    path: "docs/rule.md",
    lineNo: 2,
    text: "古い行",
  });
  expect(texts(view.lines)).not.toContain("1 -古い行");
  const deleted = build({
    improvements: [
      improvement({
        items: [
          item({ diff: { path: "docs/rule.md", status: "deleted", binary: false, hunks: [] } }),
        ],
      }),
    ],
    fileViews: new Map([
      [
        "i1",
        { status: "file", file: { ...file, lines: [{ kind: "del", lineNo: 1, text: "消した" }] } },
      ],
    ]),
  });
  expect(texts(deleted.lines)).toContain("ファイル全体 · 1 行 (変更前のファイル)");
  const binary = build({
    fileViews: new Map([
      [
        "i1",
        {
          status: "file",
          file: { path: "docs/rule.md", binary: true, tooLarge: false, lines: [] },
        },
      ],
    ]),
  });
  expect(
    binary.lines.find((line) => line.text === "バイナリのためファイル全体を出しません"),
  ).toMatchObject({
    alert: true,
  });
  const tooLarge = build({
    fileViews: new Map([
      [
        "i1",
        {
          status: "file",
          file: { path: "docs/rule.md", binary: false, tooLarge: true, lines: [] },
        },
      ],
    ]),
  });
  expect(
    tooLarge.lines.find((line) => line.text === "ファイルが大きいため、ファイル全体は出しません"),
  ).toMatchObject({
    alert: true,
  });
});

it("ファイル全体を読み込んでいるあいだは差分の行を残して読み込み中の文を出し、メニューを差分だけに戻すに替える", () => {
  const view = build({
    fileViews: new Map([["i1", { status: "loading", file: null }]]),
  });
  expect(texts(view.lines)).toContain("1 -古い行");
  const loading = view.lines.find((line) => line.text === "ファイル全体を読み込んでいます…");
  expect(loading).toMatchObject({ status: true });
  expect(view.lines.find((line) => line.id === "back-to-diff:i1")?.cols).toEqual([
    "差分だけに戻す",
    "差分の表示に戻す",
  ]);
});

it("コメントがあるか返信中ならコメントの行を出し、Enter で開く動作を持つ", () => {
  const view = build({
    improvements: [
      improvement({
        items: [
          item({
            comments: [
              {
                id: "c1",
                author: "developer",
                body: "質問",
                quote: null,
                changedDiff: false,
                failed: false,
                createdAt: 1,
              },
              {
                id: "c2",
                author: "ai",
                body: "返信",
                quote: null,
                changedDiff: false,
                failed: false,
                createdAt: 2,
              },
            ],
          }),
        ],
      }),
    ],
  });
  const row = view.lines.find((line) => line.id === "comment:i1");
  expect(row).toMatchObject({
    text: "コメント 2 件　AI が返信しました　Enter で開く",
    action: "improvement.open-thread",
    clickable: true,
  });
  const replying = build({
    improvements: [improvement({ items: [item({ replying: true, comments: [] })] })],
  });
  expect(replying.lines.find((line) => line.id === "comment:i1")).toMatchObject({
    text: "コメント 0 件　AI が返信しています…　Enter で開く",
    tone: "doing",
  });
  expect(build().lines.find((line) => line.id === "comment:i1")).toBeUndefined();
});

it("反映していない改善案が 0 件なら空の案内を出し、回の失敗とやり直しと停止の文を出す", () => {
  const empty = build({ improvements: [] });
  expect(texts(empty.lines)).toContain("反映していない改善案はありません");
  expect(texts(empty.lines)).toContain(
    "閉じた会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。",
  );
  const failed = build({
    round: round({
      enabled: false,
      state: {
        ...round().state,
        lastError: "基準を読めませんでした",
        retry: { candidates: 1, lessons: 2 },
      },
    }),
  });
  expect(texts(failed.lines)).toContain("最後の回の失敗: 基準を読めませんでした");
  expect(texts(failed.lines)).toContain("次の回が始まると消えます");
  expect(texts(failed.lines)).toContain("作れなかった改善案があります");
  expect(texts(failed.lines)).toContain(
    "改善を止めています。件数を入れると、その件数だけまとめます",
  );
  expect(
    failed.lines.find((line) => line.id === "header:retry" && line.kind === "menu"),
  ).toMatchObject({
    cols: ["やり直す", "作れなかった改善案をやり直す"],
    action: "improvement.retry",
    ariaLabel: "作れなかった改善案をやり直す",
  });
  const running = build({
    round: round({
      state: {
        ...round().state,
        running: true,
        progress: { step: "propose", done: 3, total: 8 },
      },
    }),
  });
  expect(running.lines.find((line) => line.id === "header:round")).toBeUndefined();
  expect(running.lines.find((line) => line.id === "header:running")).toMatchObject({
    text: "◌ まとめています　3 / 8 件 · 37.50%",
    tone: "doing",
    status: true,
  });
  const runningLine = running.lines.find((line) => line.id === "header:running");
  expect(runningLine?.progressBar).toBe(37.5);
  expect(runningLine?.progress).toBeUndefined();
});

it("前回の反映の失敗と会話とコンフリクトの知らせを出し、閉じるを押すと前回の表示を消す", () => {
  const lastApply: LastApply = {
    id: "run1",
    state: "failed",
    appliedCount: 0,
    failures: [
      {
        repository: "在庫",
        path: "a.md",
        range: { start: 1, end: 2 },
        itemId: "i1",
        reason: "push を拒まれました",
      },
    ],
    messages: [
      {
        id: "m1",
        author: "developer",
        body: "直して",
        changedDiff: false,
        failed: false,
        createdAt: 5,
      },
      {
        id: "m2",
        author: "ai",
        body: "直しました",
        changedDiff: true,
        failed: false,
        createdAt: 6,
      },
    ],
    replying: false,
    createdAt: 1,
    finishedAt: 2,
  };
  const view = build({
    lastApply,
    failureChatOpen: true,
    improvements: [improvement({ items: [item({ conflictResolved: true })] })],
  });
  expect(texts(view.lines)).toContain("前回の反映に失敗しました");
  expect(texts(view.lines)).toContain("・push を拒まれました — 在庫 の a.md — 行 1〜2");
  expect(texts(view.lines)).toContain("コンフリクトを自動で直して提案しなおしました");
  expect(texts(view.lines)).toContain("直して");
  expect(texts(view.lines)).toContain("差分を変えました");
  expect(
    view.lines
      .filter((line) => line.id?.startsWith("failure:"))
      .map((line) => ({ id: line.id, aiBullet: line.aiBullet === true })),
  ).toEqual([
    { id: "failure:body:m1:0", aiBullet: false },
    { id: "failure:changed:m2", aiBullet: false },
    { id: "failure:body:m2:0", aiBullet: true },
  ]);
  const menus = view.lines.filter((line) => line.group === "lastApply");
  expect(menus.map((line) => line.cols?.[0])).toEqual([
    "もう一度反映する",
    "AI との会話を閉じる",
    "閉じる",
  ]);
  const hidden = build({ lastApply, lastApplyHidden: true });
  expect(texts(hidden.lines)).not.toContain("前回の反映に失敗しました");
});

function selection(lines: number[]): BufferSelection {
  return {
    mode: "line",
    ranges: lines.map((line) => ({ line, from: 0, to: 1 })),
  };
}

it("差分の行を選んで引用すると、行番号と本文の配列を返し、空の行も含め、複数の変更の単位にまたがるときはカーソルの単位だけを引用する", () => {
  const view = build({
    improvements: [
      improvement({
        items: [
          item({ id: "i1" }),
          item({
            id: "i2",
            path: "docs/other.md",
            diff: {
              path: "docs/other.md",
              status: "modified",
              binary: false,
              hunks: [
                {
                  oldStart: 10,
                  oldLines: 1,
                  newStart: 10,
                  newLines: 1,
                  lines: [
                    { kind: "del", oldNo: 10, newNo: null, text: "別の古い" },
                    { kind: "add", oldNo: null, newNo: 10, text: "" },
                  ],
                },
              ],
            },
          }),
        ],
      }),
    ],
  });
  const lines = view.lines;
  const oldLine = lines.findIndex((line) => line.id === "diff:i1:0");
  const addLine = lines.findIndex((line) => line.id === "diff:i1:1");
  expect(
    quoteFromSelection({
      lines,
      quoteRows: view.quoteRows,
      selection: selection([oldLine, addLine]),
      cursorLine: oldLine,
    }),
  ).toEqual({
    ok: true,
    itemId: "i1",
    quote: {
      source: "diff",
      path: "docs/rule.md",
      start: 1,
      end: 1,
      lines: ["古い行", "新しい行"],
    },
  });
  const otherLine = lines.findIndex((line) => line.id === "diff:i2:1");
  expect(
    quoteFromSelection({
      lines,
      quoteRows: view.quoteRows,
      selection: selection([addLine, otherLine]),
      cursorLine: addLine,
    }),
  ).toMatchObject({
    ok: true,
    itemId: "i1",
    quote: { lines: ["新しい行"] },
  });
  expect(
    quoteFromSelection({
      lines,
      quoteRows: view.quoteRows,
      selection: selection([oldLine, otherLine]),
      cursorLine: otherLine,
    }),
  ).toEqual({
    ok: true,
    itemId: "i2",
    quote: { source: "diff", path: "docs/other.md", start: 10, end: 10, lines: [""] },
  });
});

it("選ばずに引用するとカーソルの行を引用し、変更の行以外と矩形選択では理由を返す", () => {
  const view = build();
  const lines = view.lines;
  const line = lines.findIndex((entry) => entry.id === "diff:i1:0");
  expect(quoteFromSelection({ lines, quoteRows: view.quoteRows, cursorLine: line })).toEqual({
    ok: true,
    itemId: "i1",
    quote: { source: "diff", path: "docs/rule.md", start: 1, end: 1, lines: ["古い行"] },
  });
  expect(
    quoteFromSelection({
      lines,
      quoteRows: view.quoteRows,
      cursorLine: 0,
    }),
  ).toEqual({ ok: false, reason: "not-quotable" });
  expect(
    quoteFromSelection({
      lines,
      quoteRows: view.quoteRows,
      selection: { mode: "block", ranges: [{ line, from: 0, to: 2 }] },
      cursorLine: line,
    }),
  ).toEqual({ ok: false, reason: "not-quotable" });
  expect(
    quoteFromSelection({
      lines,
      quoteRows: view.quoteRows,
      selection: selection([0, line]),
      cursorLine: 0,
    }),
  ).toEqual({ ok: false, reason: "not-quotable" });
});

it("引用が 200 行か合計 20,000 文字を超えると上限の理由を返す", () => {
  const lines: LineInfo[] = Array.from({ length: 201 }, (_, index) => ({
    kind: "text",
    text: `行 ${index + 1}`,
    id: `diff:i1:${index}`,
  }));
  const quoteRows = new Map(
    lines.map((line, index) => [
      line.id!,
      {
        itemId: "i1",
        source: "diff" as const,
        path: "a.md",
        lineNo: index + 1,
        text: index === 0 ? "あ".repeat(20001) : "あ",
      },
    ]),
  );
  expect(
    quoteFromSelection({
      lines,
      quoteRows,
      selection: selection(lines.map((_, index) => index)),
      cursorLine: 0,
    }),
  ).toEqual({ ok: false, reason: "limit" });
  const exactly200 = lines.slice(0, 200);
  const exactRows = new Map(
    exactly200.map((line, index) => [
      line.id!,
      {
        itemId: "i1",
        source: "diff" as const,
        path: "a.md",
        lineNo: index + 1,
        text: "あ",
      },
    ]),
  );
  expect(
    quoteFromSelection({
      lines: exactly200,
      quoteRows: exactRows,
      selection: selection(exactly200.map((_, index) => index)),
      cursorLine: 0,
    }),
  ).toMatchObject({ ok: true, quote: { start: 1, end: 200 } });
});

it("引用した行を、行番号と本文の並びで見つける", () => {
  const view = build();
  const lines = view.lines;
  expect(
    findQuoteRow({
      lines,
      quoteRows: view.quoteRows,
      itemId: "i1",
      quote: {
        source: "diff",
        path: "docs/rule.md",
        start: 1,
        end: 2,
        lines: ["新しい行", "そのまま"],
      },
    }),
  ).toBe(lines.findIndex((line) => line.id === "diff:i1:1"));
  expect(
    findQuoteRow({
      lines,
      quoteRows: view.quoteRows,
      itemId: "i1",
      quote: { source: "diff", path: "docs/rule.md", start: 1, end: 1, lines: ["別の行"] },
    }),
  ).toBeNull();
  expect(
    findQuoteRow({
      lines,
      quoteRows: view.quoteRows,
      itemId: "i1",
      quote: { source: "background", lines: ["背景"] },
    }),
  ).toBeNull();
});

it("25 行ちょうどの差分は畳まず、折り返す長い行を含む 26 行は元の行数で先頭 10 行と残り 16 行に畳む", () => {
  const longLine = (no: number) => ({
    kind: "ctx" as const,
    oldNo: no,
    newNo: no,
    text: `${"折り返す語".repeat(2)}${"長い語".repeat(40)}`,
  });
  const withCount = (count: number) =>
    build({
      improvements: [
        improvement({
          items: [
            item({
              diff: {
                path: "docs/rule.md",
                status: "modified",
                binary: false,
                hunks: [
                  {
                    oldStart: 1,
                    oldLines: count,
                    newStart: 1,
                    newLines: count,
                    lines: Array.from({ length: count }, (_, index) => longLine(index + 1)),
                  },
                ],
              },
            }),
          ],
        }),
      ],
    });
  const at25 = withCount(25);
  expect(at25.lines.filter((line) => line.id?.startsWith("diff:i1:"))).toHaveLength(25);
  expect(at25.lines.find((line) => line.id === "more:diff:i1")).toBeUndefined();
  const at26 = withCount(26);
  expect(at26.lines.filter((line) => line.id?.startsWith("diff:i1:"))).toHaveLength(10);
  expect(at26.lines.find((line) => line.id === "more:diff:i1")?.text).toBe(
    "残り 16 行 (Enter か zo で開く)",
  );
});

it("反映済みと却下した変更の単位は出さず、件数は反映していない改善案とファイルから数え、採用済みの変更を返す", () => {
  const hidden = build({
    improvements: [improvement({ items: [item({ state: "applied" })] })],
  });
  expect(texts(hidden.lines)).toContain("反映していない改善案はありません");
  const summary = improvementsSummary([
    improvement({ id: "a", items: [item({ id: "i1", state: "adopted" })] }),
    improvement({ id: "b", items: [item({ id: "i2", path: "other.md" })] }),
    improvement({ id: "c", items: [item({ id: "i3", state: "rejected" })] }),
  ]);
  expect(summary.improvements).toBe(2);
  expect(summary.files).toBe(2);
  expect(summary.adopted).toEqual([{ itemId: "i1", headCommit: "h1", improvementId: "a" }]);
});

it("バイナリのファイルは差分を出さず、バイナリのため差分を出しませんと出す", () => {
  const binary = build({
    improvements: [
      improvement({
        items: [item({ diff: { path: "a.png", status: "modified", binary: true, hunks: [] } })],
      }),
    ],
  });
  expect(binary.lines.find((line) => line.id === "diff-binary:i1")?.text).toBe(
    "バイナリのため差分を出しません",
  );
  expect(binary.lines.some((line) => line.id?.startsWith("diff:i1:"))).toBe(false);
});

it("前回の反映が反映中のときはメニューの行を置かず、完了で閉じるを置く", () => {
  const applying: LastApply = {
    id: "r1",
    state: "applying",
    appliedCount: 0,
    failures: [],
    messages: [],
    replying: false,
    createdAt: 1,
    finishedAt: null,
  };
  const view = build({ lastApply: applying });
  expect(texts(view.lines)).toContain("◌ 反映しています");
  expect(texts(view.lines)).toContain("終わると自動で読み直します");
  expect(view.lines.filter((line) => line.group === "lastApply")).toEqual([]);
  const done: LastApply = { ...applying, state: "done", appliedCount: 1, finishedAt: 2 };
  const doneView = build({ lastApply: done });
  expect(
    doneView.lines.filter((line) => line.group === "lastApply").map((line) => line.cols?.[0]),
  ).toEqual(["閉じる"]);
});
