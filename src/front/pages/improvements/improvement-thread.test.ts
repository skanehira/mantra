import { expect, it, vi } from "vite-plus/test";
import type { ImprovementItemView } from "../../../shared/api/improvements";
import { buildThreadLines, quoteCardLines } from "./improvement-thread";

const item = (extra: Partial<ImprovementItemView> = {}): ImprovementItemView => ({
  id: "i1",
  path: "docs/rule.md",
  state: "open",
  conflictResolved: false,
  replying: false,
  rejectReason: null,
  error: null,
  range: { start: 58, end: 59 },
  loosensVerification: false,
  justification: null,
  why: "背景",
  cautions: [],
  diff: { path: "docs/rule.md", status: "modified", binary: false, hunks: [] },
  comments: [],
  ...extra,
});

it("あなたと AI の帯に、引用カードと本文と差分を変えた印を古い順に並べ、時刻の行は出さない", () => {
  const quote = {
    source: "diff" as const,
    path: "docs/rule.md",
    start: 58,
    end: 59,
    lines: ["一行目", "二行目"],
  };
  const jump = vi.fn();
  const lines = buildThreadLines({
    item: item({
      comments: [
        {
          id: "c1",
          author: "developer",
          body: "設計でも要りますか?",
          quote,
          changedDiff: false,
          failed: false,
          createdAt: 10,
        },
        {
          id: "c2",
          author: "ai",
          body: "要ります\n足しました",
          quote: null,
          changedDiff: true,
          failed: false,
          createdAt: 20,
        },
        {
          id: "c3",
          author: "ai",
          body: "返信できませんでした: 理由",
          quote: null,
          changedDiff: false,
          failed: true,
          createdAt: 30,
        },
      ],
    }),
    jumpQuote: jump,
  });
  expect(
    lines.map((line) => ({
      kind: line.kind,
      text: line.text,
      tone: line.tone,
      band: line.band,
      hasButton: line.inlineButton?.label,
    })),
  ).toEqual([
    {
      kind: "note",
      text: "行 58〜59 を引用",
      tone: undefined,
      band: "you",
      hasButton: "元の箇所へ",
    },
    { kind: "note", text: "一行目", tone: undefined, band: "you", hasButton: undefined },
    { kind: "note", text: "二行目", tone: undefined, band: "you", hasButton: undefined },
    {
      kind: "text",
      text: "設計でも要りますか?",
      tone: undefined,
      band: "you",
      hasButton: undefined,
    },
    {
      kind: "text",
      text: "差分を変えました",
      tone: "done",
      band: "ai",
      hasButton: undefined,
    },
    { kind: "text", text: "要ります", tone: undefined, band: "ai", hasButton: undefined },
    { kind: "text", text: "足しました", tone: undefined, band: "ai", hasButton: undefined },
    {
      kind: "text",
      text: "返信できませんでした: 理由",
      tone: "wait",
      band: "ai",
      hasButton: undefined,
    },
  ]);
  const head = lines.find((line) => line.inlineButton !== undefined);
  head?.inlineButton?.run();
  expect(jump).toHaveBeenCalledWith(quote);
});

it("AI の返信の最初の本文の行にだけ「•」の印を付け、2 行目以降と開発者の行には付けない", () => {
  const lines = buildThreadLines({
    item: item({
      comments: [
        {
          id: "c1",
          author: "developer",
          body: "直して",
          quote: null,
          changedDiff: false,
          failed: false,
          createdAt: 1,
        },
        {
          id: "c2",
          author: "ai",
          body: "直しました\nほかの行",
          quote: null,
          changedDiff: true,
          failed: false,
          createdAt: 2,
        },
        {
          id: "c3",
          author: "ai",
          body: "返信できませんでした",
          quote: null,
          changedDiff: false,
          failed: true,
          createdAt: 3,
        },
      ],
    }),
  });
  expect(lines.map((line) => ({ id: line.id, aiBullet: line.aiBullet === true }))).toEqual([
    { id: "thread:c1:body:0", aiBullet: false },
    { id: "thread:c2:changed", aiBullet: false },
    { id: "thread:c2:body:0", aiBullet: true },
    { id: "thread:c2:body:1", aiBullet: false },
    { id: "thread:c3:body:0", aiBullet: true },
  ]);
});

it("コメントが 0 件なら案内を出し、返信中は返信中の表示を出す", () => {
  expect(buildThreadLines({ item: item() }).map((line) => line.text)).toEqual([
    "まだコメントはありません。変更の行を選んで Space q 質問 / Space c 指示 を押すか、i でコメントを書くと、AI が返信します",
  ]);
  const replying = buildThreadLines({
    item: item({
      replying: true,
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
      ],
    }),
  });
  expect(replying.at(-1)).toMatchObject({
    text: "◌ AI が返信しています…",
    tone: "doing",
    status: true,
    band: "ai",
  });
});

it("引用カードは背景の引用の見出しを出し、5 行を超える引用は残りの行数を出す", () => {
  const lines = quoteCardLines({
    commentId: "c1",
    quote: { source: "background", lines: ["一", "二", "三", "四", "五", "六"] },
  });
  expect(lines.map((line) => line.text)).toEqual([
    "変更の背景を引用",
    "一",
    "二",
    "三",
    "四",
    "五",
    "…ほか 1 行",
  ]);
  expect(lines[0]?.inlineButton).toBeUndefined();
  expect(
    quoteCardLines({
      commentId: "c1",
      quote: { source: "file", path: "a.md", start: 3, end: 3, lines: ["一行"] },
    }).map((line) => line.text),
  ).toEqual(["行 3 を引用", "一行"]);
});
