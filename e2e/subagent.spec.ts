import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test("（US-082）会話の AI が 2 体を起動し、Space a で開いた一覧の先頭で Enter を押すと最後に起動した作業の依頼・発言・ツールの実行・報告が並ぶ", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = page.getByRole("region", { name: /^会話: / });
  await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  await page.keyboard.press("i");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type("決済の方法と期限を別々のサブエージェントに調べさせて");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  const lines = conversation.locator(".cm-line");
  await expect(lines.filter({ hasText: "期限は 30 日でした。" })).toBeVisible();
  await expect(lines.filter({ hasText: "期限の定数を探します。" })).toHaveCount(0);
  await capture(page, "サブエージェントに任せた会話");

  await page.keyboard.press("Space");
  await page.keyboard.press("a");
  const list = page.getByRole("region", { name: /^サブエージェント: / });
  await expect(list.getByRole("listbox")).toBeFocused();
  const rows = list.getByRole("option");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await expect(rows.first()).toHaveAccessibleName(/決済の期限の扱いを調べる/);
  await capture(page, "新しい順に並び、先頭の作業を選択した一覧");

  await page.keyboard.press("Enter");
  const shown = page.getByRole("region", { name: "サブエージェント: 決済の期限の扱いを調べる" });
  const shownLines = shown.locator(".cm-line");
  await expect(shown.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  const sections = [
    shownLines.filter({ hasText: "依頼" }).first(),
    shownLines.filter({ hasText: "期限の定数を探します。" }),
    shownLines.filter({ hasText: "ツールの実行を表示" }),
    shownLines.filter({ hasText: "期限は 30 日の定数です。" }),
    shownLines.filter({ hasText: "完了しました" }),
  ];
  let previousY = -Infinity;
  for (const section of sections) {
    await expect(section).toBeVisible();
    const y = (await section.boundingBox())!.y;
    expect(y).toBeGreaterThan(previousY);
    previousY = y;
  }
  await capture(page, "Enter で開いた最新の作業の依頼と報告");

  await page.keyboard.press("Control+h");
  await expect(list.getByRole("listbox")).toBeFocused();
  await capture(page, "Ctrl+h で一覧に戻った状態");
});
