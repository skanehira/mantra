import { expect, type BrowserContext, type Page } from "@playwright/test";
import { capture } from "./evidence";

export const linkPrompt = "https://example.com/demo で予約の変更手順を確認して";

export async function serveLinkDestinations(context: BrowserContext) {
  const pages = new Map([
    ["/guide", ["操作ガイド", "予約一覧から変更する予約を選び、日時を指定して保存します。"]],
    ["/faq", ["よくある質問", "予約の変更期限は、予約一覧で確認できます。"]],
    ["/demo", ["予約の変更", "予約日時の変更手順と、よくある質問を確認できます。"]],
  ]);
  await context.route("https://example.com/**", (route) => {
    const target = new URL(route.request().url());
    const entry = pages.get(target.pathname);
    if (!entry) return route.abort();
    const [title, body] = entry;
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!DOCTYPE html>
      <html lang="ja"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${title}</title><style>body{font:16px/1.7 sans-serif;color:#21304a;margin:0}main{max-width:42rem;margin:10vh auto;padding:1.5rem}small{color:#405c8c}h1{font-size:1.8rem}</style>
      <main><small>example.com · 予約ヘルプ</small><h1>${title}</h1><p>${body}</p></main></html>`,
    });
  });
}

export async function checkNewTab(
  page: Page,
  operation: () => Promise<void>,
  path: string,
  state: string,
) {
  const origin = page.url();
  const next = page.context().waitForEvent("page");
  await operation();
  const target = await next;
  await expect(target).toHaveURL("https://example.com" + path);
  await expect(target.getByRole("heading")).toBeVisible();
  await capture(target, state);
  await target.close();
  await page.bringToFront();
  await expect(page).toHaveURL(origin);
}
