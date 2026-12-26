import { expect, it } from "vite-plus/test";
import type { PathCandidates } from "../../../shared/api/project";
import type { CompletionAnswer } from "../../buffer/completion-window";
import {
  completionForLine,
  createPathCompletion,
  insertLineCompletion,
  pathLineAt,
} from "./path-completion";

const loading: CompletionAnswer = { kind: "message", text: "ディレクトリを読み込んでいます…" };
const listing = (patch: Partial<PathCandidates>): PathCandidates => ({
  entries: [{ name: "shop-api", repository: true }],
  truncated: false,
  status: "listed",
  repository: false,
  ...patch,
});

it.each([
  {
    name: "読む権限が無いと返ったら、読めないことの案内",
    read: () => Promise.resolve(listing({ entries: [], status: "unreadable" })),
    answer: { kind: "message", text: "ディレクトリを読めません: ~/work/" },
  },
  {
    name: "API が失敗したら、失敗の案内",
    read: () => Promise.reject(new Error("つながりません")),
    answer: {
      kind: "message",
      text: "ディレクトリの一覧を読み込めませんでした: つながりません",
    },
  },
  {
    name: "5,000 件で切れていたら、候補と下の段の説明",
    read: () => Promise.resolve(listing({ truncated: true })),
    answer: {
      kind: "items",
      items: [
        { insert: "~/work/shop-api/", label: "~/work/shop-api/", description: "Git リポジトリ" },
      ],
      note: "項目が多いため、名前の順の先頭 5,000 件から探しています",
    },
  },
] satisfies { name: string; read: () => Promise<PathCandidates>; answer: CompletionAnswer }[])(
  "読み込み中の案内を出し、読み終えて候補の元が変わったと知らせたときは、$name を出す",
  async ({ read, answer }) => {
    const result = read();
    const completion = createPathCompletion(() => result);
    const [source] = completion.sources;
    const answers: CompletionAnswer[] = [];
    completion.subscribe(() => answers.push(source.query("~/work/")));
    answers.push(source.query("~/work/"));
    await result.catch(() => undefined);
    expect(answers).toEqual([loading, answer]);
  },
);

it("複数行のパスでは、カーソルのある行の文字だけで語を読み、その行だけを置き換える", async () => {
  const completion = createPathCompletion(async () => ({
    entries: [
      { name: "shop-api", repository: true },
      { name: "shop-notes", repository: false },
    ],
    truncated: false,
    status: "listed",
    repository: false,
  }));
  const value = "~/src/shop-api/\n~/src/sh\n~/src/other/";
  const cursor = value.indexOf("\n~/src/sh") + 1 + "~/src/sh".length;
  completionForLine(value, cursor, completion);
  await Promise.resolve();
  const found = completionForLine(value, cursor, completion);
  expect({
    line: found?.line,
    word: found?.word,
    answer: found?.answer,
  }).toEqual({
    line: { start: 16, end: 24, text: "~/src/sh", cursor: 8 },
    word: { index: 0, from: 0, to: 8, query: "~/src/sh", whole: true },
    answer: {
      kind: "items",
      items: [
        { insert: "~/src/shop-api/", label: "~/src/shop-api/", description: "Git リポジトリ" },
        {
          insert: "~/src/shop-notes/",
          label: "~/src/shop-notes/",
          description: "",
          continues: true,
        },
      ],
    },
  });
  expect(insertLineCompletion(value, found!.line, found!.word, "~/src/shop-notes/", true)).toEqual({
    text: "~/src/shop-api/\n~/src/shop-notes/\n~/src/other/",
    cursor: 16 + "~/src/shop-notes/".length,
  });
  expect(pathLineAt("a\nbc\nd", 3)).toEqual({ start: 2, end: 4, text: "bc", cursor: 1 });
});

it("カーソルのある行が空でも、その行の空の語で候補を求められる", async () => {
  const completion = createPathCompletion(async () => ({
    entries: [{ name: "src", repository: false }],
    truncated: false,
    status: "listed",
    repository: false,
  }));
  const value = "~/src/shop-api/\n";
  completionForLine(value, value.length, completion);
  await Promise.resolve();
  const found = completionForLine(value, value.length, completion);
  expect({ line: found?.line, word: found?.word }).toEqual({
    line: { start: value.length, end: value.length, text: "", cursor: 0 },
    word: { index: 0, from: 0, to: 0, query: "", whole: true },
  });
});
