import { expect } from "@playwright/test";
import { capture } from "./evidence";
import {
  improvementTitle,
  issueDraftTitle,
  secondImprovementTitle,
  test,
} from "./improvement-fixture";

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

test("改善案の差分を横に送っても、追加行の背景色が右端まで続く", async ({ page, improvement }) => {
  await page.goto("/improvements");
  const detail = page.locator("[data-improvement-detail]");
  await expect(page.locator(`[data-improvement-card="${improvement.id}"]`)).toBeVisible();
  const scroller = detail.locator('[id="improvement-file-rule.md"] .overflow-x-auto');
  await scroller.scrollIntoViewIfNeeded();
  const width = await scroller.evaluate((element) => ({
    client: element.clientWidth,
    scroll: element.scrollWidth,
  }));
  expect(width.scroll).toBeGreaterThan(width.client);
  await scroller.evaluate((element) => element.scrollTo({ left: element.scrollWidth }));
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await capture(page, "改善案の差分を右端まで横スクロールした状態");

  const right = await scroller.evaluate((element) => element.getBoundingClientRect().right);
  const row = scroller.getByText("索引を確かめる", { exact: false }).locator("xpath=..");
  const background = await row.evaluate((element) => ({
    right: element.getBoundingClientRect().right,
    color: getComputedStyle(element).backgroundColor,
  }));
  expect(background.color).not.toBe("rgba(0, 0, 0, 0)");
  expect(background.right).toBeGreaterThanOrEqual(right - 1);
});

test("（US-089）issue の下書きの改善案で「反映する」を選んで確かめると、sukuna のプロジェクトに精査待ちの issue ができ、改善案は反映済みになる", async ({
  page,
  issueDraft,
}) => {
  await page.goto(`/improvements/${issueDraft.id}`);
  const detail = page.locator("[data-improvement-detail]");
  await expect(detail.getByRole("heading", { name: issueDraftTitle })).toBeVisible();
  await expect(detail.locator("[data-issue-draft]")).toBeVisible();
  await detail.locator("[data-issue-draft]").scrollIntoViewIfNeeded();
  await capture(page, "issue の下書きの改善案を開くと、作る issue と本文の下書きが出る");

  await detail.getByRole("button", { name: "反映する" }).click();
  const confirm = detail.getByRole("alertdialog", { name: "確認" });
  await expect(confirm.getByRole("button", { name: "いいえ (n)" })).toBeFocused();
  await capture(page, "反映するを押すと、issue を作るかの確認が出る");

  await confirm.getByRole("button", { name: "はい (y)" }).click();
  const created = detail.getByRole("button", { name: /^#\d+$/ });
  await expect(created).toBeVisible();
  await expect(page.locator(`[data-improvement-card="${issueDraft.id}"]`)).toContainText(
    "反映しました",
  );
  await detail.evaluate((element) => element.scrollTo({ top: 0 }));
  await capture(page, "はいを押すと issue ができ、作った issue の番号が出る");

  await page.goto("/");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  await expect(
    inbox
      .getByRole("group", { name: "精査・設計", exact: true })
      .getByRole("option")
      .filter({ hasText: issueDraftTitle }),
  ).toBeVisible();
  await capture(page, "一覧の精査・設計のカラムに、作った精査待ちの issue が出る");
});

test("（US-089）改善案の画面で複数の改善案にチェックを付けて「チェックした n 件を反映する」を確かめると、改善案ごとのコミットが直す先のリポジトリの既定ブランチに入り、push はリポジトリごとに 1 回だけ行われ、どの改善案も反映済みになる", async ({
  page,
  improvements,
}) => {
  const [first, second] = improvements.ids as [string, string];
  await page.goto("/improvements");
  const card = (id: string) => page.locator(`[data-improvement-card="${id}"]`);
  await expect(card(second)).toBeVisible();
  await capture(page, "改善案の画面を開くと、チェックできるカードの左にチェックボックスが出る");

  await page.getByRole("checkbox", { name: `「${improvementTitle}」をチェック` }).click();
  await card(second).focus();
  await page.keyboard.press("x");
  const band = page.getByText("2 件をチェックしています");
  await expect(band).toBeVisible();
  await capture(
    page,
    "チェックボックスと x で 2 件にチェックすると、一覧の下にチェックした改善案の帯が出る",
  );

  await page.getByRole("button", { name: "チェックした 2 件を反映する" }).click();
  const confirm = page.getByRole("alertdialog", { name: "まとめた反映の確認" });
  await expect(confirm.getByRole("button", { name: "いいえ (n)" })).toBeFocused();
  await capture(page, "チェックした 2 件を反映するを押すと、帯にリポジトリごとの件数の確認が出る");

  await confirm.getByRole("button", { name: "はい (y)" }).click();
  await expect(band).toBeHidden();
  await expect(card(first)).toContainText("反映しました");
  await expect(card(second)).toContainText("反映しました");
  await expect
    .poll(improvements.originSubjects)
    .toEqual([secondImprovementTitle, improvementTitle]);
  expect(improvements.originRefUpdates()).toBe(1);
  await capture(
    page,
    "はいを押すと 2 件が 1 回の push で既定ブランチに入り、どちらも反映しましたになる",
  );
});
