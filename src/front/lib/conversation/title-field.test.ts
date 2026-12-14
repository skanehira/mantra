import { expect, it } from "vite-plus/test";
import { titleFieldNotice, type TitleFieldState } from "./title-field";

const saved = "在庫の調査";

it.each<{ case: string; state: TitleFieldState; notice: string | null }>([
  { case: "空に書き換えた", state: { kind: "editing", saved, text: " " }, notice: null },
  {
    case: "改行を含む",
    state: { kind: "editing", saved, text: "決済\u2028リトライ" },
    notice: "題名は 1 行で入力してください。",
  },
])("題名の欄を $case とき、欄の下の文は $notice になる", ({ state, notice }) => {
  expect(titleFieldNotice(state)).toBe(notice);
});
