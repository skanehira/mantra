import { expect, type Locator, type Page } from "@playwright/test";
import { capture } from "./evidence";
import {
  improvementTitle,
  longDiffMarker,
  ruleChanged,
  secondImprovementTitle,
  test,
} from "./improvement-fixture";

function sectionOf(page: Page, title: string): Locator {
  return page.locator("[data-improvement-item]").filter({
    has: page.getByRole("heading", { name: title }),
  });
}

async function selectItem(page: Page, title: string): Promise<Locator> {
  const heading = page.getByRole("heading", { name: title }).first();
  await expect(heading).toBeVisible();
  const section = sectionOf(page, title).first();
  const toggle = section.locator("[data-thread-toggle]").first();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(section.getByRole("button", { name: /採用する|採用を取り消す/ })).toBeVisible();
  return section;
}

test("（US-089）改善案の画面で変更の単位ごとに採用・却下を選び、採用した未反映分をまとめて反映すると、最新の既定ブランチに当て直した差分が commit・push され、反映した変更の単位は画面から消え、改善案は反映済みになり、教訓が反映済みになる", async ({
  page,
  improvements,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^改善案/ }).click();
  await expect(page).toHaveURL("/improvements");
  await expect(page.getByRole("heading", { name: improvementTitle }).first()).toBeVisible();
  await capture(page, "ツリーの改善案から開くと、反映していない差分が 1 つのバッファに並ぶ");

  const first = await selectItem(page, improvementTitle);
  await first.getByRole("button", { name: "採用する", exact: true }).click();
  await expect(first.getByRole("button", { name: "採用を取り消す" })).toBeVisible();
  await expect(page.getByText("採用済み 1 件")).toBeVisible();

  const second = await selectItem(page, secondImprovementTitle);
  await second.getByRole("button", { name: "却下する", exact: true }).click();
  await page.getByRole("textbox", { name: "却下の理由" }).click();
  await page.keyboard.type("手引きには要らない");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("heading", { name: secondImprovementTitle })).toHaveCount(0);
  await expect(page.getByText("採用済み 1 件")).toBeVisible();

  const base = improvements.originHead();
  improvements.advanceOrigin();
  expect(base).not.toBe(improvements.originHead());
  await capture(page, "採用した変更を残して、別の変更の単位を理由つきで却下した");

  await page.getByRole("button", { name: "未反映分をまとめて反映する" }).click();
  const confirm = page.getByRole("alertdialog", { name: "反映の確認" });
  await expect(confirm.getByRole("button", { name: "いいえ (n)" })).toBeFocused();
  await capture(page, "未反映分をまとめて反映するを押すと、確認が出る");
  await confirm.getByRole("button", { name: "はい (y)" }).click();
  await expect(page.locator("[data-apply-done]")).toBeVisible();
  await expect.poll(improvements.originHead).not.toBe(base);
  await expect(page.getByRole("heading", { name: improvementTitle })).toHaveCount(0);
  expect(improvements.originSubjects()[0]).toBe(improvementTitle);
  expect(improvements.originFile("rule.md")).toBe(ruleChanged.trim());
  await capture(page, "反映すると、反映した変更の単位が画面から消えて結果が出る");
});

test("（US-089）改善案の画面の差分の長い行は差分の枠の幅で折り返して右端まで見え、横にスクロールせず、h / l と ← / → を押しても差分もカーソルも動かない", async ({
  page,
  longDiffImprovement: _improvement,
}) => {
  await page.goto("/improvements");
  await expect(page.getByRole("heading", { name: improvementTitle }).first()).toBeVisible();
  const row = page.locator("[data-diff-row]").filter({ hasText: longDiffMarker }).first();
  await expect(row).toBeVisible();
  const metrics = await row.evaluate((element) => {
    const text = element.querySelector("span:last-child")!;
    const frame = element.parentElement!;
    return {
      rowHeight: element.getBoundingClientRect().height,
      rowRight: element.getBoundingClientRect().right,
      textRight: text.getBoundingClientRect().right,
      textOverflow: text.scrollWidth - text.clientWidth,
      frameRight: frame.getBoundingClientRect().right,
      frameOverflow: frame.scrollWidth - frame.clientWidth,
      lineHeight: parseFloat(getComputedStyle(element).lineHeight),
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(metrics.rowHeight).toBeGreaterThan(metrics.lineHeight * 1.5);
  expect(metrics.textRight).toBeLessThanOrEqual(metrics.frameRight + 1);
  expect(metrics.rowRight).toBeLessThanOrEqual(metrics.frameRight + 1);
  expect(metrics.textOverflow).toBeLessThanOrEqual(1);
  expect(metrics.frameOverflow).toBeLessThanOrEqual(1);
  expect(metrics.pageOverflow).toBeLessThanOrEqual(0);
  await capture(page, "改善案の差分の長い行が差分の枠の幅で折り返して右端まで見える");

  const buffer = page.locator('[role="group"][aria-label="バッファ"]');
  await buffer.focus();
  await page.keyboard.press("j");
  await expect(buffer).toHaveAttribute("data-cursor-stop", /^diff:/);
  const stop = await buffer.getAttribute("data-cursor-stop");
  for (const key of ["l", "h", "ArrowLeft", "ArrowRight"]) {
    await page.keyboard.press("3");
    await page.keyboard.press(key);
    expect(await buffer.getAttribute("data-cursor-stop")).toBe(stop);
    expect(await row.evaluate((element) => element.parentElement!.scrollLeft)).toBe(0);
  }
  await capture(page, "h / l と ← / → を押しても差分もカーソルも動かない");
});

test("（US-089）変更の単位にコメントすると、AI が返信し、直したい点を書くと差分が更新されて同じ変更の単位のまま確かめ直せる", async ({
  page,
  improvement: _improvement,
}) => {
  await page.goto("/improvements");
  const toggle = page.locator("[data-thread-toggle]").first();
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toContainText("Enter 閉じる");
  await capture(page, "変更背景とコメントを開いた状態");

  await page.keyboard.press("i");
  const input = page.getByRole("textbox", { name: /コメント \(行 .* への返信\)/ });
  await expect(input).toBeVisible();
  await page.keyboard.type("設計の確認も手順に足して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(page.getByText("設計でも確かめる手順を足しました")).toBeVisible();
  await expect(page.getByRole("heading", { name: "設計の確認も足した規約" }).first()).toBeVisible();
  await expect(
    page.locator("[data-diff-row]").filter({ hasText: "設計でも確認する" }).first(),
  ).toBeVisible();
  await expect(
    page.locator("[data-comment]").filter({ hasText: "設計の確認も手順に足して" }).first(),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "採用する", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返信する", exact: true }).click();
  await page.keyboard.type("ほかにもありますか");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(page.getByText("ほかにはありません", { exact: true })).toBeVisible();
  await expect(
    page.locator("[data-comment]").filter({ hasText: "設計の確認も手順に足して" }).first(),
  ).toBeVisible();
  await expect(page.getByText("rule.md:3:- 索引を確かめる")).toHaveCount(0);
  await capture(page, "コメントに AI が返信して差分が更新され、同じ変更の単位に留まる");
});

test("コメントの入力欄は、Ctrl+Enter でもすぐ送れ、書いたコメントが同じ変更の単位に並ぶ", async ({
  page,
  improvement: _improvement,
}) => {
  await page.goto("/improvements");
  await expect(page.getByRole("heading", { name: improvementTitle }).first()).toBeVisible();
  const section = await selectItem(page, improvementTitle);
  await section.getByRole("button", { name: "返信する", exact: true }).click();
  const input = page.getByRole("textbox", { name: /コメント \(行 .* への返信\)/ });
  await expect(input).toBeVisible();
  await page.keyboard.type("確認したい点があります");
  await page.keyboard.press("Control+Enter");
  await expect(
    page.locator("[data-comment]").filter({ hasText: "確認したい点があります" }).first(),
  ).toBeVisible();
});

test("（US-089）反映に失敗したときは、画面上部の「前回の反映」に複数の失敗が並び、もう一度反映するか、1 つの会話で AI と直せる。直した変更の単位は未判定に戻り、差分と変更背景を確かめてもう一度採用できる", async ({
  page,
  improvements,
}) => {
  await page.goto("/improvements");
  await expect(page.getByRole("heading", { name: improvementTitle }).first()).toBeVisible();
  const first = await selectItem(page, improvementTitle);
  await first.getByRole("button", { name: "採用する", exact: true }).click();
  const second = await selectItem(page, secondImprovementTitle);
  await second.getByRole("button", { name: "採用する", exact: true }).click();
  await expect(page.getByText("採用済み 2 件")).toBeVisible();

  improvements.enablePushRejection();
  await page.getByRole("button", { name: "未反映分をまとめて反映する" }).click();
  await page
    .getByRole("alertdialog", { name: "反映の確認" })
    .getByRole("button", { name: "はい (y)" })
    .click();
  await expect(page.locator("[data-last-apply-failed]")).toBeVisible();
  await expect(page.getByRole("list", { name: "失敗の一覧" }).getByRole("listitem")).toHaveCount(2);
  await capture(page, "反映に失敗すると、画面上部に複数の失敗の理由が並ぶ");

  await page.getByRole("button", { name: "AI と直す", exact: true }).click();
  const input = page.getByRole("textbox", { name: "失敗を AI と直す" });
  await expect(input).toBeVisible();
  await page.keyboard.type("直して");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText("差分を直して提案しなおしました", { exact: true })).toBeVisible();
  await expect(page.locator("[data-diff-fixed]")).toBeVisible();
  await expect(page.locator("[data-conflict-panel]")).toBeVisible();
  await expect(
    page.locator("[data-diff-row]").filter({ hasText: "失敗を直した" }).first(),
  ).toBeVisible();
  const fixed = await selectItem(page, improvementTitle);
  await expect(fixed.getByRole("button", { name: "採用する", exact: true })).toBeVisible();
  await capture(page, "AI と直すで差分が直り、変更の単位が未判定に戻る");

  improvements.disablePushRejection();
  await fixed.getByRole("button", { name: "採用する", exact: true }).click();
  await expect(fixed.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();
  await expect(page.getByText("採用済み 2 件")).toBeVisible();
  const beforeRetry = improvements.originHead();
  await page.getByRole("button", { name: "未反映分をまとめて反映する" }).click();
  await page
    .getByRole("alertdialog", { name: "反映の確認" })
    .getByRole("button", { name: "はい (y)" })
    .click();
  await expect(page.locator("[data-apply-done]")).toBeVisible();
  await expect.poll(improvements.originHead).not.toBe(beforeRetry);
  await expect(page.getByRole("heading", { name: improvementTitle })).toHaveCount(0);
  expect(improvements.originFile("rule.md")).toBe(
    "# 規約\n- 既存\n- 索引を確かめる\n- 失敗を直した",
  );
  await capture(page, "直した差分を採用して反映すると、直す先の既定ブランチに入る");
});
