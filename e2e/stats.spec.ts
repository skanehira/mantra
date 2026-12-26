import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { capture } from "./evidence";

const conversationId = "00000000000000000000000136";
const seed = (mode?: string) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  execFileSync("node", ["e2e/seed-stats.mjs", home, ...(mode ? [mode] : [])]);
};

test.beforeAll(() => seed());
test.afterAll(() => seed("remove"));

test("（US-092）:stats で統計を開き、キーボードだけで左の表の j / k で分類を選び、l で右の欄へ移って時間の長いタスクの行で Enter を押すと、そのタスクを始めた箇所から会話が開く", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "統計", exact: true })).toBeVisible();
  await page.keyboard.press(":");
  await page.keyboard.insertText("stats");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/stats");
  const review = page.locator('[data-stats-row="review"]');
  await expect(review).toHaveAttribute("aria-current", "true");
  await expect(review).toBeFocused();
  await capture(page, ":stats で開くと、合計の長い「レビュー」が選ばれた統計の画面が出る");

  await page.keyboard.press("j");
  const testing = page.locator('[data-stats-row="test"]');
  await expect(testing).toBeFocused();
  await expect(testing).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("k");
  await expect(review).toBeFocused();
  await page.keyboard.press("j");
  await expect(testing).toHaveAttribute("aria-current", "true");
  await capture(page, "j で「テスト」を選ぶと、図の枠と右の欄が「テスト」に替わる");

  await page.keyboard.press("l");
  const task = page.locator("[data-stats-side]").first();
  await expect(task).toBeFocused();
  await capture(page, "l で右の欄の先頭にある時間の長いタスクの行へ移る");

  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/conversations/${conversationId}?seq=8`);
  await expect(page.getByRole("heading", { name: "統計の確かめ" }).first()).toBeVisible();
  await capture(page, "Enter でタスクを始めた計画の呼び出しの行から会話が開く");
});
