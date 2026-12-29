import { expect, it } from "vite-plus/test";
import { changeBackground, commitBackground, itemCautions } from "./background";

it("教訓の背景は、教訓と当てはまる場面と根拠を並べ、直した理由があれば続ける", () => {
  expect(
    changeBackground({
      source: "lessons",
      lessons: [
        {
          statement: "索引を確かめる",
          appliesWhen: "検索を足すとき",
          evidence: [{ note: "索引が無かった", conversationTitle: "在庫の会話" }],
        },
      ],
      judgments: [],
      error: "衝突を直した",
      loosensVerification: false,
      justification: null,
    }),
  ).toBe(
    [
      "- **索引を確かめる**",
      "  当てはまる場面: 検索を足すとき",
      "  根拠 (在庫の会話): 索引が無かった",
      "",
      "直した理由: 衝突を直した",
    ].join("\n"),
  );
});

it("基準を直す案の背景は、もとにした却下の理由を並べる", () => {
  expect(
    changeBackground({
      source: "criteria",
      lessons: [],
      judgments: [{ title: "索引の案", reason: "規則が重なる" }],
      error: null,
      loosensVerification: false,
      justification: null,
    }),
  ).toBe("- 却下の理由 (索引の案): 規則が重なる");
});

it("コミットの背景は、教訓を作った時刻の古い順 (同じ時刻は id 順) に文と当てはまる場面を並べる", () => {
  expect(
    commitBackground({
      source: "lessons",
      lessons: [
        { id: "b", statement: "後の教訓", appliesWhen: "後の場面", createdAt: 20 },
        { id: "a", statement: "先の教訓", appliesWhen: "先の場面", createdAt: 10 },
        { id: "c", statement: "同じ時刻の教訓", appliesWhen: "同じ時刻の場面", createdAt: 20 },
      ],
      judgments: [],
    }),
  ).toBe(
    [
      "- 先の教訓",
      "  当てはまる場面: 先の場面",
      "- 後の教訓",
      "  当てはまる場面: 後の場面",
      "- 同じ時刻の教訓",
      "  当てはまる場面: 同じ時刻の場面",
    ].join("\n"),
  );
});

it("基準を直す案のコミットの背景は、判断の記録を順に並べ、どちらも無ければ空にする", () => {
  expect(
    commitBackground({
      source: "criteria",
      lessons: [],
      judgments: [
        { title: "最初の案", reason: "規則が重なる" },
        { title: "次の案", reason: "重複する" },
      ],
    }),
  ).toBe(["- 却下の理由 (最初の案): 規則が重なる", "- 却下の理由 (次の案): 重複する"].join("\n"));
  expect(commitBackground({ source: "lessons", lessons: [], judgments: [] })).toBe("");
  expect(commitBackground({ source: "criteria", lessons: [], judgments: [] })).toBe("");
});

it("検証を緩める変更は、背景と気を付ける点の両方に印と根拠を付ける", () => {
  expect(
    changeBackground({
      source: "criteria",
      lessons: [],
      judgments: [],
      error: null,
      loosensVerification: true,
      justification: "この規則は判断を変えていない",
    }),
  ).toBe(
    [
      "検証を緩める変更を含む",
      "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。",
      "AI が示した根拠: この規則は判断を変えていない",
    ].join("\n"),
  );
  expect(
    changeBackground({
      source: "criteria",
      lessons: [],
      judgments: [],
      error: null,
      loosensVerification: false,
      justification: "使わない根拠",
    }),
  ).toBe("");
  expect(
    itemCautions({ loosensVerification: true, justification: "この規則は判断を変えていない" }),
  ).toEqual([
    [
      "検証を緩める変更を含む",
      "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。AI が示した根拠: この規則は判断を変えていない",
    ],
  ]);
  expect(itemCautions({ loosensVerification: false, justification: null })).toEqual([]);
});
