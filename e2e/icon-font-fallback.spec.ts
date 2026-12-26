import { expect, test } from "@playwright/test";
import { capture } from "./evidence";

test("（US-002）アイコンの書体を読めないときもアイコンだけが豆腐になり、画面を操作できる", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const blocked: string[] = [];
  await page.route("https://cdn.jsdelivr.net/**", (route) => {
    blocked.push(route.request().url());
    return route.abort();
  });
  await page.goto("/");
  const tree = page.getByRole("region", { name: "mantra", exact: true });
  await expect(tree.getByRole("button", { name: "一覧" })).toBeVisible();
  const icon = tree.locator(".nf").first();
  await expect(icon).toBeVisible();
  expect(blocked.length).toBeGreaterThan(0);
  const fonts = await page.evaluate(() => ({
    statuses: [...document.fonts]
      .filter((face) => face.family.replace(/["']/g, "").includes("Symbols Nerd Font Mono"))
      .map((face) => face.status),
    body: getComputedStyle(document.body).fontFamily,
  }));
  expect(fonts).toEqual({
    statuses: ["error"],
    body: expect.stringContaining("Zen Kaku Gothic New"),
  });
  expect(await icon.boundingBox()).not.toBeNull();
  await capture(page, "アイコンの書体を読めない状態の画面");

  await tree.getByRole("button", { name: "ツリーを検索" }).click();
  const input = page.getByRole("textbox", { name: "題名・プロジェクト名" });
  await input.fill("注文 CSV");
  await expect(tree.getByRole("button").filter({ hasText: "注文 CSV の準備" })).toHaveCount(2);
  await input.press("Escape");
  await expect(tree.getByRole("button", { name: "一覧" })).toBeVisible();
  expect(errors).toEqual([]);
});
