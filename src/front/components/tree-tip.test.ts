import { describe, expect, it } from "vite-plus/test";
import { placeTreeTip } from "./tree-tip";

describe("左のツリーの全文のカードの置き場所", () => {
  it("ツリーの右端から 12px 空けた左端に最大 18rem の幅のカードを置き、カードの中央の高さをボタンの中央に合わせる", () => {
    expect(
      placeTreeTip({
        treeRight: 240,
        buttonTop: 60,
        buttonHeight: 55,
        cardHeight: 60,
        screenWidth: 1440,
        screenHeight: 900,
        rem: 16,
      }),
    ).toEqual({ left: 252, top: 57.5, arrow: 30, width: 288 });
  });

  it("画面の下端に近いボタンではカードの下端を画面の下端から 8px に置き、三角の中心をカードの下端から 12px に置く", () => {
    expect(
      placeTreeTip({
        treeRight: 240,
        buttonTop: 380,
        buttonHeight: 26,
        cardHeight: 60,
        screenWidth: 1440,
        screenHeight: 400,
        rem: 16,
      }),
    ).toEqual({ left: 252, top: 332, arrow: 48, width: 288 });
  });
});
