import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test("（US-078）AI が Bash を裏で動かしている会話で Space j を押すと右にコマンドの一覧が開き、Enter で選んだコマンドの詳細に出力の末尾が出て、止めると状態が止まったに変わって AI の番は続く", async ({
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
  await page.keyboard.type("裏でテストを流して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  const conversationLines = conversation.locator(".cm-line");
  await expect(
    conversationLines.filter({ hasText: "テストを裏で流しています。終わりを待ちます。" }),
  ).toBeVisible();
  const waiting = conversation.locator('[aria-label="裏の作業を待っている状況"]');
  await expect(waiting).toBeVisible();
  await capture(page, "待っている行の右に一覧を開くキーが案内された状態");

  await page.keyboard.press("Space");
  await page.keyboard.press("j");
  const list = page.getByRole("region", { name: /^コマンド: / });
  await expect(list.getByRole("listbox")).toBeFocused();
  const rows = list.getByRole("option");
  await expect(rows).toHaveCount(2);
  const row = list.getByRole("option", { name: /実行中.*vp run test -- --watch/ });
  await expect(row).toHaveAttribute("aria-selected", "true");
  await capture(page, "Space j で開いたコマンドの一覧");

  await page.keyboard.press("Enter");
  const detail = page.getByRole("region", { name: "コマンド: vp run test -- --watch" });
  await expect(detail.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  const shownLines = detail.locator(".cm-line");
  await expect(shownLines.filter({ hasText: "テストが通りました" })).toBeVisible();
  await expect(shownLines.filter({ hasText: "状態  実行中" })).toBeVisible();
  await expect(shownLines.filter({ hasText: "出力" })).toBeVisible();
  await capture(page, "Enter で開いたコマンドの詳細と色の付いた出力の末尾");

  await page.keyboard.press("x");
  await expect(shownLines.filter({ hasText: "状態  止まった" })).toBeVisible();
  await expect(shownLines.filter({ hasText: "このコマンドを止める" })).toHaveCount(0);
  await expect(
    conversationLines.filter({ hasText: "コマンドを止めたので続きを進めます。" }),
  ).toBeVisible();
  await expect(conversation.locator('[aria-label="裏の作業を待っている状況"]')).toHaveCount(0);
  await capture(page, "x で止めると状態が止まったに変わり AI の番が続いた状態");
});
