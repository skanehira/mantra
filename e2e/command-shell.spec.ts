import { expect, test } from "@playwright/test";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test("（US-101）コマンド行で :! のコマンドを補完して実行し、結果を確かめて Enter で元の画面に戻る", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const file = join(home, "shop-api", "hello.txt");
  const text = "hello from command";
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) errors.push(message.text());
  });
  writeFileSync(file, `${text}\n`);
  try {
    await page.goto("/");
    await expect(
      page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
    ).toBeFocused();
    await startInProjectDirectory(page, "shop-api");
    await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press(":");
    const input = page.getByRole("textbox", { name: "コマンド", exact: true });
    await expect(input).toBeFocused();

    await page.keyboard.type("!ca");
    const list = page.getByRole("listbox", { name: "補完の候補の一覧" });
    await expect(list).toBeVisible();
    await capture(page, "コマンド行でコマンド名の候補を出した状態");
    await page.keyboard.type("t");
    await expect(list.getByRole("option", { name: "cat", exact: true })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(input).toHaveValue("!cat ");

    await page.keyboard.type("hel");
    await expect(list.getByRole("option", { name: "hello.txt", exact: true })).toBeVisible();
    await capture(page, "コマンド行でファイル名の候補を出した状態");
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue("!cat hello.txt ");
    await page.keyboard.type("; exit 3");
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "コマンドの実行結果" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("region", { name: "出力" })).toContainText(text);
    await expect(dialog.locator("header .ml-auto")).toHaveText(/\S/);
    await capture(page, "コマンドの実行結果を重ねて表示した状態");

    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
    await capture(page, "結果を閉じて元の会話の画面に戻った状態");
    expect(errors).toEqual([]);
  } finally {
    unlinkSync(file);
  }
});
