import { expect, it } from "vite-plus/test";
import { changeBackground, itemCautions } from "./background";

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
      "検証を緩める変更を含みます",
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
      "検証を緩める変更を含みます",
      "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。 AI が示した根拠: この規則は判断を変えていない",
    ],
  ]);
  expect(itemCautions({ loosensVerification: false, justification: null })).toEqual([]);
});
