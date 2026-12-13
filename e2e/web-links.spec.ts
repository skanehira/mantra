import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";
import { checkNewTab, linkPrompt, serveLinkDestinations } from "./web-links";

test("（US-024）PC の会話からクリックと go で同じ行の別々の Web リンクを開く", async ({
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
  const faq = buffer.getByRole("link", { name: "よくある質問" });
  await expect(faq).toBeVisible();
  await page.keyboard.press("k");
  await capture(page, "PC の会話で同じ行に操作ガイドとよくある質問が並ぶ");
  await checkNewTab(
    page,
    () => faq.click(),
    "/faq",
    "PC でよくある質問をクリックして開いた新しいタブ",
  );
  await expect(buffer).toBeFocused();
  await page.keyboard.type("0lll");
  await capture(page, "PC の会話で操作ガイドの「ガ」にカーソルを移した状態");
  await checkNewTab(
    page,
    () => page.keyboard.type("go"),
    "/guide",
    "PC で go を押して開いた操作ガイドのタブ",
  );
  await expect(buffer).toBeFocused();
  await capture(page, "PC で新しいタブを閉じた後も元の会話が残る");
});
