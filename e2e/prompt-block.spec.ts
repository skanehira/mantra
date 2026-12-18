import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-025）入力欄の Normal から Ctrl+v で 3 行の先頭を矩形で選び、d で各行の先頭 2 文字だけを消す", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(
    page.getByRole("region", { name: /^会話: / }).getByRole("textbox", { name: "バッファ" }),
  ).toBeFocused();
  await page.keyboard.press("i");
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await page.keyboard.insertText("仮：在庫の確認\n仮：注文の登録\n仮：決済の取消");
  for (const key of ["Escape", "g", "g", "0"]) await page.keyboard.press(key);
  await expect(prompt.locator(".cm-line")).toHaveCount(3);
  await capture(page, "「仮：」で始まる 3 行の先頭で Normal にした状態");

  for (const key of ["Control+v", "j", "j", "l"]) await page.keyboard.press(key);
  const editor = page.locator(".cm-editor").filter({ has: prompt });
  await expect(editor.locator(".cm-selectionBackground:visible")).toHaveCount(3);
  await capture(page, "Ctrl+v で各行の「仮：」を矩形で選んだ状態");

  await page.keyboard.press("d");
  await expect(prompt.locator(".cm-line")).toHaveText(["在庫の確認", "注文の登録", "決済の取消"]);
  await capture(page, "d で各行の「仮：」だけを消した状態");
});
