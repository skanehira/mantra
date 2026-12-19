import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

async function openPrompt(page: Page) {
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
  return prompt;
}

test("（US-025）入力欄の Normal から Ctrl+v で 3 行の先頭を矩形で選び、d で各行の先頭 2 文字だけを消す", async ({
  page,
}) => {
  const prompt = await openPrompt(page);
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

test("（US-025）矩形のファイル補完を . で繰り返すと、4 行の @order がすべて @src/order.ts に替わる", async ({
  page,
}) => {
  const home = process.env.SUKUNA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const src = join(home, "shop-api", "src");
  mkdirSync(src);
  try {
    writeFileSync(join(src, "order.ts"), "export const order = 1;");
    const prompt = await openPrompt(page);
    const lines = prompt.locator(".cm-line");
    const before = ["@order 注文", "@order 在庫", "@order 発送", "@order 支払"];
    const after = [
      "@src/order.ts 注文",
      "@src/order.ts 在庫",
      "@src/order.ts 発送",
      "@src/order.ts 支払",
    ];
    await page.keyboard.insertText(before.join("\n"));
    for (const key of ["Escape", "g", "g", "0", "5", "l", "Control+v", "j", "Shift+KeyA"])
      await page.keyboard.press(key);
    await expect(page.getByLabel("補完の候補", { exact: true }).getByRole("option")).toBeVisible();
    await capture(page, "先頭 2 行の r を矩形で選んで A を押し、src/order.ts が候補に出た状態");

    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect
      .poll(() => lines.allTextContents())
      .toEqual([...after.slice(0, 2), ...before.slice(2)]);
    await capture(page, "Tab で先頭 2 行を @src/order.ts に補完して Normal に戻った状態");

    for (const key of ["3", "Shift+KeyG", "0", "5", "l", "."]) await page.keyboard.press(key);
    await expect.poll(() => lines.allTextContents()).toEqual(after);
    await capture(
      page,
      "3 行目の r で . を押し、4 行とも @src/order.ts で始まり後ろの文が残った状態",
    );
  } finally {
    rmSync(src, { recursive: true });
  }
});
