import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

const prompt = "実装して PR を作って";
const mergedPrompt = "PR を merge した";
const donePrompt = "完了を知らせて";

test("（US-093）AI が依頼された作業のゴールを達成して完了を知らせると、会話の工程が完了になり、カードが完了のカラムへ移る", async ({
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
  await page.keyboard.type(prompt);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(conversation.getByText("実装して PR を作りました。", { exact: true })).toBeVisible();

  await page.keyboard.press("Space");
  await page.keyboard.press("h");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  const pullRequest = inbox.locator('[data-column="pr"]');
  const card = pullRequest.getByText(`会話: ${prompt}`, { exact: true });
  await expect(card).toBeVisible();
  await capture(page, "PR が open のあいだは PR のカラムに待ちの記号で出る状態");

  await page.keyboard.press("/");
  await expect(page.getByRole("textbox", { name: "検索" })).toBeFocused();
  await page.keyboard.insertText(prompt);
  await page.keyboard.press("Enter");
  await expect(inbox.getByRole("listbox")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  await page.keyboard.press("i");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type(mergedPrompt);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(conversation.getByText("merge しました。", { exact: true })).toBeVisible();

  await page.keyboard.press("Space");
  await page.keyboard.press("h");
  await expect(
    inbox.locator('[data-column="urgent"]').getByText(`会話: ${prompt}`, { exact: true }),
  ).toBeVisible();
  await expect(
    inbox.locator('[data-column="done"]').getByText(`会話: ${prompt}`, { exact: true }),
  ).toHaveCount(0);
  await capture(page, "PR が merge されても完了のカラムへ移らず要対応に指示待ちで残る状態");

  await page.keyboard.press("/");
  await expect(page.getByRole("textbox", { name: "検索" })).toBeFocused();
  await page.keyboard.insertText(prompt);
  await page.keyboard.press("Enter");
  await expect(inbox.getByRole("listbox")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  await page.keyboard.press("i");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type(donePrompt);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(conversation.getByText("完了を知らせました。", { exact: true })).toBeVisible();

  await page.keyboard.press("Space");
  await page.keyboard.press("h");
  const done = inbox.locator('[data-column="done"]');
  await expect(done.getByText(`会話: ${prompt}`, { exact: true })).toBeVisible();
  await capture(page, "AI が完了を知らせて完了のカラムへ移った状態");
});
