import { expect, test } from "@playwright/test";
import { ulid } from "ulid";
import { capture } from "./evidence";
import {
  cleanupMergeApprovalConversation,
  seedMergeApprovalConversation,
} from "./merge-approval-fixture";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-093）PC のマージ承認の会話の画面で「マージ」ボタンを押し、確認のモーダルで y を押すと、会話がマージされる", async ({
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
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`/conversations/${conversationId}`);
    const button = page
      .locator(".cm-menu-button")
      .filter({ hasText: "マージ" })
      .filter({ hasNotText: "PR" });
    await expect(button).toBeVisible();
    await expect(page.locator(".cm-menu-button", { hasText: "PRマージ" })).toBeVisible();
    await capture(page, "マージ承認の会話の画面にマージと PRマージのボタンが出た状態");

    await button.click();
    const dialog = page.getByRole("dialog", { name: `「${title}」を main にマージしますか?` });
    await expect(dialog).toBeVisible();
    await capture(page, "マージの確認のモーダルを出した状態");

    await page.keyboard.press("y");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".cm-kind-note:not([role='status'])")).toBeVisible();
    await expect(button).toHaveCount(0);
    await capture(page, "マージが済み、会話にマージした文が出た状態");
    await page.goBack();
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

test("（US-093）PC のマージ承認の会話の画面で「PRマージ」を押して確認し、PR が作られて CI がパスすると、会話が完了になる", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const projectId = "e2e-pr-merge-pc";
  const conversationId = ulid();
  const title = "在庫 CSV の集計を直す";
  seedMergeApprovalConversation(home, {
    projectId,
    projectName: "pr-merge-pc",
    conversationId,
    title,
    issues: [519],
  });
  try {
    await page.goto(`/conversations/${conversationId}`);
    const button = page.locator(".cm-menu-button", { hasText: "PRマージ" });
    await expect(button).toBeVisible();
    await capture(page, "マージ承認の会話の画面に PRマージのボタンが出た状態");

    await button.click();
    const dialog = page.getByRole("dialog", {
      name: `「${title}」の PR を出して、CI がパスしたら main にマージしますか?`,
    });
    await expect(dialog).toBeVisible();
    await capture(page, "PRマージの確認のモーダルを出した状態");

    await page.keyboard.press("y");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".cm-kind-note:not([role='status'])")).toBeVisible();
    await expect(button).toHaveCount(0);
    await capture(page, "PR が作られて CI がパスし、会話が完了になった状態");
    await page.goto("/");
    const inbox = page.getByRole("region", { name: "一覧", exact: true });
    await expect(
      inbox.locator('[data-column="done"]').getByText(title, { exact: true }),
    ).toBeVisible();
  } finally {
    cleanupMergeApprovalConversation(home, projectId, conversationId);
  }
});
