import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";
import { checkNewTab, linkPrompt, serveLinkDestinations } from "./web-links";

test("（US-024）PC の会話で同じ行にある別々の原文のリンクにカーソルを置いて go で開き、クリックでは開かない", async ({
  page,
  context,
}) => {
  await serveLinkDestinations(context);
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  const buffer = page
    .getByRole("region", { name: /^会話: / })
    .getByRole("textbox", { name: "バッファ" });
  await expect(buffer).toBeFocused();
  await page.keyboard.press("i");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type(linkPrompt);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  const guideRaw = "[操作ガイド](https://example.com/guide)";
  const faqRaw = "[よくある質問](https://example.com/faq)";
  await expect(buffer.getByText(guideRaw, { exact: true })).toBeVisible();
  await expect(buffer.getByText(faqRaw, { exact: true })).toBeVisible();
  await expect(buffer.locator(".md-link-raw", { hasText: guideRaw })).toBeVisible();
  await capture(page, "PC の会話で 2 つの Markdown のリンクが原文のまま並ぶ");

  await page.keyboard.press("G");
  await page.keyboard.press("0");
  const cursor = buffer.locator(".cm-vimCursorLayer .cm-cursor-primary");
  await expect(cursor).toHaveAttribute("data-char", "[");
  await capture(page, "PC の会話で操作ガイドの原文の先頭にカーソルを置いた状態");
  await checkNewTab(
    page,
    () => page.keyboard.type("go"),
    "/guide",
    "PC で原文の [ の上で go を押して開いた操作ガイドのタブ",
  );
  await expect(buffer).toBeFocused();

  await page.keyboard.type("f)");
  await expect(cursor).toHaveAttribute("data-char", ")");
  await checkNewTab(
    page,
    () => page.keyboard.type("go"),
    "/guide",
    "PC で原文の ) の上で go を押して開いた操作ガイドのタブ",
  );
  await expect(buffer).toBeFocused();

  await page.keyboard.type("llll");
  await expect(cursor).toHaveAttribute("data-char", "[");
  await capture(page, "PC の会話で同じ行のよくある質問の原文の先頭にカーソルを置いた状態");
  await checkNewTab(
    page,
    () => page.keyboard.type("go"),
    "/faq",
    "PC で同じ行のよくある質問の上で go を押して開いたタブ",
  );
  await expect(buffer).toBeFocused();

  const opened = context
    .waitForEvent("page", { timeout: 500 })
    .then(() => true)
    .catch(() => false);
  await buffer.locator(".md-link-raw", { hasText: faqRaw }).click();
  expect(await opened).toBe(false);
  await expect(buffer).toBeVisible();
  await capture(page, "PC の会話は残り、クリックではリンクが開かない状態");
});
