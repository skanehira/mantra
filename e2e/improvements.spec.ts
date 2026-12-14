import { expect } from "@playwright/test";
import { capture } from "./evidence";
import { improvementTitle, test } from "./improvement-fixture";

test("（US-089）改善案の画面で「反映する」を選んで確かめると、改善案の差分が直す先のリポジトリの既定ブランチに commit・push され、改善案は反映済みになる", async ({
  page,
  improvement,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: /改善案/ }).click();
  await expect(page).toHaveURL("/improvements");
  const detail = page.locator("[data-improvement-detail]");
  await expect(detail.getByRole("heading", { name: improvementTitle })).toBeVisible();
  await expect(page.locator(`[data-improvement-card="${improvement.id}"]`)).toBeFocused();
  await capture(page, "ツリーの改善案から開くと、一覧の最初の改善案の詳細が出る");

  await detail.getByRole("button", { name: "反映する" }).click();
  const confirm = detail.getByRole("alertdialog", { name: "確認" });
  await expect(confirm.getByRole("button", { name: "いいえ (n)" })).toBeFocused();
  await capture(page, "反映するを押すと、操作の節に確認が出る");

  await confirm.getByRole("button", { name: "はい (y)" }).click();
  await expect(detail.getByText(/^反映しました/)).toBeVisible();
  await expect(page.locator(`[data-improvement-card="${improvement.id}"]`)).toContainText(
    "反映しました",
  );
  await expect.poll(improvement.originHead).toBe(improvement.headCommit);
  await detail.evaluate((element) => element.scrollTo({ top: 0 }));
  await capture(page, "はいを押すと既定ブランチへ push され、反映しましたが出る");
});
