import { expect, test } from "@playwright/test";
import { ulid } from "ulid";
import { capture } from "./evidence";
import {
  cleanupMergeApprovalConversation,
  seedMergeApprovalConversation,
} from "./merge-approval-fixture";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-093）PC の一覧のマージ承認のカードで m を押し、確認のモーダルで y を押すと、会話がマージされる", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const projectId = "e2e-merge-pc";
  const conversationId = ulid();
  const title = "注文 CSV の文字化けを直す";
  seedMergeApprovalConversation(home, {
    projectId,
    projectName: "merge-pc",
    conversationId,
    title,
    issues: [519],
  });
  try {
    await page.goto("/");
    const inbox = page.getByRole("region", { name: "一覧", exact: true });
    const board = inbox.getByRole("listbox");
    await expect(board).toBeFocused();
    await page.keyboard.press("/");
    await expect(page.getByRole("textbox", { name: "検索" })).toBeFocused();
    await page.keyboard.insertText(title);
    await page.keyboard.press("Enter");
    await expect(board).toBeFocused();
    const selected = inbox.getByRole("option", { selected: true });
    await expect(selected.getByText(title, { exact: true })).toBeVisible();
    await expect(selected.locator("xpath=ancestor::*[@data-column][1]")).toHaveAttribute(
      "data-column",
      "merge",
    );
    await capture(page, "一覧のマージ承認のカードを選んだ状態");

    await page.keyboard.press("m");
    const dialog = page.getByRole("dialog", { name: `「${title}」を main にマージしますか?` });
    await expect(dialog).toBeVisible();
    await capture(page, "マージの確認のモーダルを出した状態");

    await page.keyboard.press("y");
    await expect(dialog).toHaveCount(0);
    const done = inbox.locator('[data-column="done"]');
    await expect(done.getByText(title, { exact: true })).toBeVisible();
    await expect(
      inbox.locator('[data-column="merge"]').getByText(title, { exact: true }),
    ).toHaveCount(0);
    await capture(page, "マージが済み、カードが完了のカラムへ移った状態");
  } finally {
    cleanupMergeApprovalConversation(home, projectId, conversationId);
  }
});
