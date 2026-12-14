import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { matchedPositions, searchResumeCandidates } from "./resume-search";

test.prop([
  fc
    .array(fc.tuple(fc.constantFrom("a", "Ｂ", "予", "🙂"), fc.boolean()), {
      minLength: 1,
      maxLength: 20,
    })
    .filter((letters) => letters.some(([, selected]) => selected)),
])(
  "題名から順に抜き出した文字を正規化して探すと、無関係な候補を除いて元の会話を見つける",
  (letters) => {
    const candidate = { title: letters.map(([letter]) => letter).join("") };
    const query = letters
      .filter(([, selected]) => selected)
      .map(([letter]) => letter)
      .join("");
    expect(
      searchResumeCandidates(
        [{ title: "無関係" }, candidate],
        " " + query.normalize("NFKC").toUpperCase() + " ",
      ),
    ).toEqual([candidate]);
  },
);

test("題名の一致順、範囲、位置が同じなら元の一覧の順を保つ", () => {
  const titles = ["xAxB", "AxB2", "AxB1", "xAB", "ABx", "AB", "AxxB", "xAByAB"];
  const candidates = titles.map((title) => ({ title }));
  expect(searchResumeCandidates(candidates, "ab").map(({ title }) => title)).toEqual([
    "AB",
    "ABx",
    "xAB",
    "xAByAB",
    "AxB2",
    "AxB1",
    "xAxB",
    "AxxB",
  ]);
});

test("部分一致の位置は絵文字を一文字として比べる", () => {
  const candidates = [{ title: "xxab" }, { title: "🙂ab" }];
  expect(searchResumeCandidates(candidates, "ab")).toEqual([candidates[1], candidates[0]]);
});

test.prop([
  fc
    .array(fc.tuple(fc.constantFrom("a", "Ｂ", "予", "🙂", " "), fc.boolean()), {
      minLength: 1,
      maxLength: 20,
    })
    .filter((letters) => letters.some(([letter, selected]) => selected && letter !== " ")),
])("下線を引く文字を題名から順に拾って正規化すると、検索語になる", (letters) => {
  const title = letters.map(([letter]) => letter).join("");
  const query = letters
    .filter(([, selected]) => selected)
    .map(([letter]) => letter)
    .join("")
    .trim();
  const characters = Array.from(title);
  const positions = matchedPositions(title, query.toUpperCase())!;
  expect(
    positions
      .map((index) => characters[index])
      .join("")
      .normalize("NFKC")
      .toLowerCase(),
  ).toBe(query.normalize("NFKC").toLowerCase());
});

test.each([
  ["離れた文字は、範囲がいちばん短い一致に引く", "予a予約x壁", "予壁", [2, 5]],
  ["同じ長さの離れた一致が複数あれば、先頭に近いものに引く", "予x壁 予y壁", "予壁", [0, 2]],
  ["正規化で文字数が変わる文字も、題名の文字の位置で引く", "ﬁ予約", "予", [1]],
  ["順位を決めた題名全体の正規化での一致に引く", "ﾃﾞ テ", "テ", [3]],
  ["語末で形の変わる文字も、題名全体の正規化で一致を探す", "ΟΔΟΣ ΚΑΙ", "οδος", [0, 1, 2, 3]],
  [
    "隣り合う字母が正規化で 1 文字に合わさる題名も、合わさる前の文字すべてに引く",
    "ㄱㅏ x",
    "가",
    [0, 1],
  ],
  ["一致しなければ位置を返さない", "予約", "壁", null],
])("%s", (_name, title, query, expected) => {
  expect(matchedPositions(title, query)).toEqual(expected);
});
