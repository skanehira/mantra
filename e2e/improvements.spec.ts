import { expect, type Locator, type Page } from "@playwright/test";
import { capture } from "./evidence";
import {
  improvementTitle,
  longDiffMarker,
  ruleChanged,
  secondImprovementTitle,
  test,
} from "./improvement-fixture";

const main = (page: Page) => page.locator('section[aria-label="改善案"]');
const buffer = (page: Page) => main(page).getByRole("textbox", { name: "バッファ" });
const thread = (page: Page, path = "rule.md"): Locator =>
  page.locator(`section[aria-label="スレッド: ${path}"]`);

async function openImprovements(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: /^改善案/ }).click();
  await expect(page).toHaveURL("/improvements");
  await expect(buffer(page)).toBeVisible();
}

async function wrapMetrics(line: Locator) {
  return line.evaluate((element) => {
    const scroller = element.closest(".cm-scroller")!;
    const row = element.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    return {
      rowHeight: row.height,
      lineHeight: parseFloat(getComputedStyle(element).lineHeight),
      rowRight: row.right,
      scrollerRight: scrollerRect.right,
      scrollerOverflow: scroller.scrollWidth - scroller.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

test("（US-089）改善案の画面で変更の単位ごとに採用・却下を選び、採用した変更をまとめて反映すると、最新の既定ブランチに当て直した差分が commit・push され、反映した変更の単位は画面から消え、改善案は反映済みになり、教訓が反映済みになる", async ({
  page,
  improvements,
}) => {
  await openImprovements(page);
  await expect(main(page).getByText(improvementTitle)).toBeVisible();
  await capture(page, "ツリーの改善案から開くと、改善案の見出しと差分が 1 つのバッファに並ぶ");

  await page.getByRole("button", { name: "採用する", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "却下する", exact: true }).last().click();
  const rejectInput = page.getByRole("textbox", { name: "却下の理由", exact: true });
  await expect(rejectInput).toBeVisible();
  await page.keyboard.type("手引きには要らない");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Enter");
  await expect(main(page).getByText(secondImprovementTitle)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();

  const base = improvements.originHead();
  improvements.advanceOrigin();
  expect(base).not.toBe(improvements.originHead());
  await capture(page, "採用した変更を残して、別の変更の単位を理由つきで却下した");

  await page.getByRole("button", { name: "採用した 1 件を反映する", exact: true }).click();
  await expect(page.getByLabel("操作の確認")).toBeVisible();
  await capture(page, "採用した変更を反映するを押すと、下の行に確認が出る");
  await page.keyboard.press("y");
  await expect(page.getByRole("button", { name: "閉じる", exact: true })).toBeVisible();
  await expect.poll(improvements.originHead).not.toBe(base);
  await expect(main(page).getByText(improvementTitle)).toHaveCount(0);
  expect(improvements.originSubjects()[0]).toBe(improvementTitle);
  expect(improvements.originFile("rule.md")).toBe(ruleChanged.trim());
  await capture(page, "反映すると、反映した変更の単位が画面から消えて結果が出る");
});

test("（US-089）変更の単位にコメントすると、AI が返信し、直したい点を書くと差分が更新されて同じ変更の単位のまま確かめ直せる", async ({
  page,
  improvement: _improvement,
}) => {
  await openImprovements(page);
  await main(page)
    .locator(".cm-line.cm-kind-add")
    .filter({ hasText: "索引を確かめる" })
    .first()
    .click();
  await page.keyboard.press("i");
  const input = page.getByRole("textbox", { name: "コメント (rule.md)", exact: true });
  await expect(input).toBeVisible();
  await page.keyboard.type("設計の確認も手順に足して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  const threadRegion = thread(page);
  await expect(threadRegion).toBeVisible();
  await expect(threadRegion.getByText("設計でも確かめる手順を足しました")).toBeVisible();
  await expect(main(page).getByText("設計の確認も足した規約")).toBeVisible();
  await expect(
    main(page).locator(".cm-line.cm-kind-add").filter({ hasText: "設計でも確認する" }).first(),
  ).toBeVisible();
  await expect(threadRegion.getByText("設計の確認も手順に足して")).toBeVisible();
  await capture(page, "コメントに AI が返信して差分が更新され、同じ変更の単位に留まる");

  await threadRegion.getByRole("button", { name: "返信する", exact: true }).click();
  const replyInput = page.getByRole("textbox", { name: "返信する", exact: true });
  await expect(replyInput).toBeVisible();
  await page.keyboard.type("ほかにもありますか");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(threadRegion.getByText("ほかにはありません", { exact: true })).toBeVisible();
  await expect(main(page).getByText("rule.md:3:- 索引を確かめる")).toHaveCount(0);
});

test("（US-089）改善案の画面で差分の範囲を引用して AI に指示すると、右のウィンドウのスレッドに引用カードと返信が出る", async ({
  page,
  longDiffImprovement: _improvement,
}) => {
  await openImprovements(page);
  await main(page)
    .locator(".cm-line.cm-kind-add")
    .filter({ hasText: "置き換えた規則" })
    .first()
    .click();
  await page.keyboard.press("v");
  await page.keyboard.press("j");
  await page.keyboard.press("Space");
  await page.keyboard.press("c");
  const input = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(input).toBeVisible();
  await page.keyboard.type("この 2 行を直して");
  await page.keyboard.press("Control+Enter");
  const threadRegion = thread(page);
  await expect(threadRegion).toBeVisible();
  await expect(threadRegion.getByRole("button", { name: "元の箇所へ", exact: true })).toHaveCount(
    2,
  );
  await expect(threadRegion.getByText("- 置き換えた規則", { exact: true })).toBeVisible();
  await expect(threadRegion.getByText("この 2 行を直して")).toBeVisible();
  await expect(threadRegion.getByText("直します", { exact: true })).toBeVisible();
  await capture(page, "差分の範囲を引用して指示すると、右のスレッドに引用カードと返信が出る");
});

test("（US-089）改善案の画面で変更の背景をモーダルで確かめ、モーダルから引用せずにコメントを送ってやりとりできる", async ({
  page,
  improvement: _improvement,
}) => {
  await openImprovements(page);
  await main(page).locator(".cm-line").filter({ hasText: "rule.md" }).first().click();
  await page.keyboard.press("K");
  const dialog = page.getByRole("dialog", { name: "変更の背景" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/検索を足す設計では索引を確かめる/)).toBeVisible();
  await expect(dialog.getByText("この変更のやりとり")).toBeVisible();
  await expect(dialog.getByText("設計でも確かめますか?")).toBeVisible();
  await capture(page, "変更の行で K を押すと、変更の背景のモーダルが開く");
  await page.keyboard.press("i");
  const input = dialog.getByRole("textbox", { name: "コメント", exact: true });
  await expect(input).toBeVisible();
  await page.keyboard.type("ほかにもありますか");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(dialog.getByText("ほかにはありません", { exact: true })).toBeVisible();
  await expect(thread(page).getByText("ほかにはありません", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("（US-089）改善案の画面 (PC) で変更の単位のメニューの行の「ファイル全体を見る」を押し、ファイル全体の行を選んで引用して AI に送り、メニューの行の「差分だけに戻す」で差分の表示に戻れる", async ({
  page,
  improvement: _improvement,
}) => {
  await openImprovements(page);
  await page.getByRole("button", { name: "ファイル全体を見る", exact: true }).click();
  await expect(page.getByRole("button", { name: "差分だけに戻す", exact: true })).toBeVisible();
  await expect(
    main(page).locator(".cm-line.cm-kind-add").filter({ hasText: "索引を確かめる" }).first(),
  ).toBeVisible();
  await main(page)
    .locator(".cm-line.cm-kind-add")
    .filter({ hasText: "索引を確かめる" })
    .first()
    .click();
  await page.keyboard.press("Space");
  await page.keyboard.press("q");
  const input = page.getByRole("textbox", { name: "質問", exact: true });
  await expect(input).toBeVisible();
  await page.keyboard.type("この行を残して");
  await page.keyboard.press("Control+Enter");
  const threadRegion = thread(page);
  await expect(threadRegion).toBeVisible();
  await expect(threadRegion.getByRole("button", { name: "元の箇所へ", exact: true })).toHaveCount(
    2,
  );
  await expect(threadRegion.getByText("- 索引を確かめる", { exact: true })).toBeVisible();
  await expect(threadRegion.getByText("この行を残して")).toBeVisible();
  await expect(threadRegion.getByText("残します", { exact: true })).toBeVisible();
  await capture(page, "ファイル全体の行を引用して AI に送ると、右のスレッドに引用カードが出る");
  await page.getByRole("button", { name: "差分だけに戻す", exact: true }).click();
  await expect(page.getByRole("button", { name: "差分だけに戻す", exact: true })).toHaveCount(0);
  await expect(
    main(page).locator(".cm-line.cm-kind-add").filter({ hasText: "索引を確かめる" }).first(),
  ).toBeVisible();
});

test("（US-089）改善案の画面 (PC とスマホ) の差分とファイル全体の長い行は、枠の幅で折り返して右端まで見え、横にスクロールしない", async ({
  page,
  longDiffImprovement: _improvement,
}) => {
  await openImprovements(page);
  const row = main(page)
    .locator(".cm-line.cm-kind-add")
    .filter({ hasText: longDiffMarker })
    .first();
  await expect(row).toBeVisible();
  const diffMetrics = await wrapMetrics(row);
  expect(diffMetrics.rowHeight).toBeGreaterThan(diffMetrics.lineHeight * 1.5);
  expect(diffMetrics.rowRight).toBeLessThanOrEqual(diffMetrics.scrollerRight + 1);
  expect(diffMetrics.scrollerOverflow).toBeLessThanOrEqual(1);
  expect(diffMetrics.pageOverflow).toBeLessThanOrEqual(0);
  await capture(page, "改善案の差分の長い行が枠の幅で折り返して右端まで見える");

  await page.getByRole("button", { name: "ファイル全体を見る", exact: true }).click();
  const fileRow = main(page)
    .locator(".cm-line.cm-kind-add")
    .filter({ hasText: longDiffMarker })
    .first();
  await expect(fileRow).toBeVisible();
  const fileMetrics = await wrapMetrics(fileRow);
  expect(fileMetrics.rowHeight).toBeGreaterThan(fileMetrics.lineHeight * 1.5);
  expect(fileMetrics.rowRight).toBeLessThanOrEqual(fileMetrics.scrollerRight + 1);
  expect(fileMetrics.scrollerOverflow).toBeLessThanOrEqual(1);
  expect(fileMetrics.pageOverflow).toBeLessThanOrEqual(0);
  await capture(page, "ファイル全体の長い行も枠の幅で折り返して右端まで見える");
});

test("（US-089）反映に失敗したときは、画面上部の「前回の反映」に失敗が並び、もう一度反映するか、1 つの会話で AI と直せる。直した変更の単位は未判定に戻り、差分と変更背景を確かめてもう一度採用できる", async ({
  page,
  improvements,
}) => {
  await openImprovements(page);
  await page.getByRole("button", { name: "採用する", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "採用する", exact: true }).first().click();
  await expect(
    page.getByRole("button", { name: "採用した 2 件を反映する", exact: true }),
  ).toBeVisible();

  improvements.enablePushRejection();
  await page.getByRole("button", { name: "採用した 2 件を反映する", exact: true }).click();
  await page.locator('[aria-label="操作の確認"]').waitFor();
  await page.keyboard.press("y");
  await expect(page.getByRole("button", { name: "もう一度反映する", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "AI と直す", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "閉じる", exact: true })).toBeVisible();
  await expect(main(page).locator(".cm-line.cm-tone-wait")).toHaveCount(3);
  await capture(page, "反映に失敗すると、前回の反映に失敗の理由が並ぶ");

  await page.getByRole("button", { name: "AI と直す", exact: true }).click();
  const input = page.getByRole("textbox", { name: "失敗を AI と直す", exact: true });
  await expect(input).toBeVisible();
  await page.keyboard.type("直して");
  await page.keyboard.press("Control+Enter");
  await expect(
    main(page).getByText("差分を直して提案しなおしました", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    main(page).locator(".cm-line.cm-kind-add").filter({ hasText: "失敗を直した" }).first(),
  ).toBeVisible();
  await capture(page, "AI と直すで差分が直り、変更の単位が未判定に戻る");

  improvements.disablePushRejection();
  await page.getByRole("button", { name: "採用する", exact: true }).first().click();
  await expect(
    page.getByRole("button", { name: "採用した 2 件を反映する", exact: true }),
  ).toBeVisible({ timeout: 10000 });
  const beforeRetry = improvements.originHead();
  await page.getByRole("button", { name: "採用した 2 件を反映する", exact: true }).click();
  await page.locator('[aria-label="操作の確認"]').waitFor();
  await page.keyboard.press("y");
  await expect(page.getByRole("button", { name: "閉じる", exact: true })).toBeVisible();
  await expect.poll(improvements.originHead).not.toBe(beforeRetry);
  await expect(main(page).getByText(improvementTitle)).toHaveCount(0);
  expect(improvements.originFile("rule.md")).toBe(
    "# 規約\n- 既存\n- 索引を確かめる\n- 失敗を直した",
  );
  await capture(page, "直した差分を採用して反映すると、直す先の既定ブランチに入る");
});

test("（US-089）コメントの入力欄は会話と同じ画面下の入力欄で、i で開き、Esc で閉じても書きかけが残り、Alt+Enter ですぐ送れる", async ({
  page,
  improvement: _improvement,
}) => {
  await openImprovements(page);
  await main(page)
    .locator(".cm-line.cm-kind-add")
    .filter({ hasText: "索引を確かめる" })
    .first()
    .click();
  await page.keyboard.press("i");
  const input = page.getByRole("textbox", { name: "コメント (rule.md)", exact: true });
  await expect(input).toBeVisible();
  await page.keyboard.type("ほかにもありますか");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await page.keyboard.press("i");
  const reopened = page.getByRole("textbox", { name: "コメント (rule.md)", exact: true });
  await expect(reopened).toHaveText("ほかにもありますか");
  await page.keyboard.press("Alt+Enter");
  const threadRegion = thread(page);
  await expect(threadRegion).toBeVisible();
  await expect(threadRegion.getByText("ほかにもありますか")).toBeVisible();
});
