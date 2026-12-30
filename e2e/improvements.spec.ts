import { expect, type Locator, type Page } from "@playwright/test";
import { capture } from "./evidence";
import {
  improvementTitle,
  longBackgroundImprovementTitle,
  longDiffMarker,
  longEvidenceNote,
  longLessonAppliesWhen,
  longLessonStatement,
  ruleChanged,
  secondImprovementTitle,
  test,
} from "./improvement-fixture";

const card = (page: Page, title: string): Locator =>
  page.locator("section[data-imp]").filter({ hasText: title });
const cardById = (page: Page, id: string): Locator => page.locator(`section[data-imp="${id}"]`);

async function openImprovements(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: /^改善案/ }).click();
  await expect(page).toHaveURL("/improvements");
  await expect(page.getByRole("heading", { level: 1, name: "改善案" })).toBeVisible();
}

async function wrapMetrics(row: Locator) {
  return row.evaluate((element) => {
    const frame = element.parentElement!;
    const text = element.querySelector("span:last-child")!;
    return {
      rowHeight: element.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(element).lineHeight),
      rowRight: element.getBoundingClientRect().right,
      textRight: text.getBoundingClientRect().right,
      frameRight: frame.getBoundingClientRect().right,
      frameOverflow: frame.scrollWidth - frame.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

test("（US-089）改善案の画面で改善案ごとに採用・却下を選び、採用した改善案をまとめて反映すると、最新の既定ブランチに当て直した差分が commit・push され、反映した改善案は画面から消え、教訓が反映済みになる", async ({
  page,
  improvements,
}) => {
  await openImprovements(page);
  const first = card(page, improvementTitle);
  const second = card(page, secondImprovementTitle);
  await expect(first).toBeVisible();
  await expect(first.getByText(/検索を足す設計では索引を確かめる/).first()).toBeVisible();
  await expect(first.getByRole("button", { name: /rule\.md/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(first.getByRole("button", { name: /notes\.md/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await capture(
    page,
    "ツリーの改善案から開くと、改善案ごとのカードに見出しと変更の背景と差分が並ぶ",
  );
  const evidenceButton = first.getByRole("button", { name: /根拠 2 件/ });
  await evidenceButton.focus();
  await page.keyboard.press("Enter");
  await expect(evidenceButton).toHaveAttribute("aria-expanded", "true");
  await expect(first.getByText("索引が無かった").first()).toBeVisible();
  await capture(page, "根拠 2 件を見るを押すと、教訓の根拠の会話の要点と題名が開く");

  await first.getByRole("button", { name: "採用する", exact: true }).click();
  await expect(first.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();

  await second.getByRole("button", { name: "却下する", exact: true }).click();
  const rejectInput = second.getByRole("textbox", { name: "却下の理由 (必須)", exact: true });
  await expect(rejectInput).toBeVisible();
  await rejectInput.fill("手引きには要らない");
  await second.getByRole("button", { name: "却下する", exact: true }).last().click();
  await expect(page.locator("p[role=status]").first()).toBeVisible();
  await expect(second).toHaveCount(0);
  await expect(first.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();

  const base = improvements.originHead();
  improvements.advanceOrigin();
  expect(base).not.toBe(improvements.originHead());
  await capture(page, "採用した改善案を残して、別の改善案を理由つきで却下した");

  await page.getByRole("button", { name: "採用した 1 件を反映する", exact: true }).click();
  await expect(page.getByRole("button", { name: "いいえ (n)", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "はい (y)", exact: true })).toBeVisible();
  await capture(page, "採用した改善案を反映するを押すと、操作の欄に確認が出る");
  await page.keyboard.press("y");
  await expect(page.getByRole("button", { name: "閉じる", exact: true })).toBeVisible();
  await expect.poll(improvements.originHead).not.toBe(base);
  await expect(first).toHaveCount(0);
  expect(improvements.originSubjects()[0]).toBe(`📝 docs: [BEHAVIORAL] ${improvementTitle}`);
  expect(improvements.originFile("rule.md")).toBe(ruleChanged.trim());
  await capture(page, "反映すると、反映した改善案が画面から消えて結果が出る");
});

test("（US-089）変更の単位にコメントすると、AI がリポジトリのファイルを読み取り・検索して返信し、差分を直す指示を書くと差分が更新されて同じ変更の単位のまま確かめ直せる。スレッドは同じ変更の単位で続き、変更背景・差分・基準・スレッドの履歴が AI に渡る", async ({
  page,
  improvement,
}) => {
  await openImprovements(page);
  const first = cardById(page, improvement.id);
  await expect(first.getByText("設計でも確かめますか?")).toBeVisible();
  await first.getByRole("button", { name: "コメントする", exact: true }).click();
  const input = first.getByRole("textbox", { name: "コメント", exact: true });
  await expect(input).toBeVisible();
  await input.fill("設計の確認も手順に足して");
  await first.getByRole("button", { name: "送る", exact: true }).click();
  await expect(
    first.getByText("設計でも確かめる手順を足しました", { exact: true }).last(),
  ).toBeVisible();
  await expect(
    first.getByRole("heading", { level: 2, name: "設計の確認も足した規約" }),
  ).toBeVisible();
  await expect(first.getByText(/設計でも確認する/).first()).toBeVisible();
  await expect(first.getByText("設計の確認も手順に足して")).toBeVisible();
  await capture(page, "コメントに AI が返信して差分が更新され、同じ変更の単位に留まる");

  await first.getByRole("button", { name: "コメントする", exact: true }).click();
  const second = first.getByRole("textbox", { name: "コメント", exact: true });
  await second.fill("ほかにもありますか");
  await first.getByRole("button", { name: "送る", exact: true }).click();
  await expect(first.getByText("ほかにはありません", { exact: true })).toBeVisible();
});

test("（US-089）改善案の画面 (PC とスマホ) の差分と、PC のファイル全体の長い行は、枠の幅で折り返して右端まで見え、横にスクロールせず、ファイル全体のボタンが差分の枠の線に重ならない", async ({
  page,
  longDiffImprovement: _improvement,
}) => {
  await openImprovements(page);
  const first = card(page, improvementTitle);
  const row = first.locator("div.bg-add", { hasText: longDiffMarker }).first();
  await expect(row).toBeVisible();
  const buttonBox = await first
    .getByRole("button", { name: "ファイル全体を見る", exact: true })
    .boundingBox();
  const diffBox = await row.locator("xpath=..").boundingBox();
  expect(buttonBox!.y + buttonBox!.height).toBeLessThan(diffBox!.y);
  const diffMetrics = await wrapMetrics(row);
  expect(diffMetrics.rowHeight).toBeGreaterThan(diffMetrics.lineHeight * 1.5);
  expect(diffMetrics.rowRight).toBeLessThanOrEqual(diffMetrics.frameRight + 1);
  expect(diffMetrics.textRight).toBeLessThanOrEqual(diffMetrics.frameRight + 1);
  expect(diffMetrics.frameOverflow).toBeLessThanOrEqual(1);
  expect(diffMetrics.pageOverflow).toBeLessThanOrEqual(0);
  await capture(page, "改善案の差分の長い行が枠の幅で折り返して右端まで見える");

  await first.getByRole("button", { name: "ファイル全体を見る", exact: true }).click();
  await expect(first.getByRole("button", { name: "差分だけに戻す", exact: true })).toBeVisible();
  await expect(first.getByText(/^ファイル全体 · /)).toBeVisible();
  const fileRow = first.locator("div.bg-add", { hasText: longDiffMarker }).first();
  await expect(fileRow).toBeVisible();
  const fileMetrics = await wrapMetrics(fileRow);
  expect(fileMetrics.rowHeight).toBeGreaterThan(fileMetrics.lineHeight * 1.5);
  expect(fileMetrics.rowRight).toBeLessThanOrEqual(fileMetrics.frameRight + 1);
  expect(fileMetrics.textRight).toBeLessThanOrEqual(fileMetrics.frameRight + 1);
  expect(fileMetrics.frameOverflow).toBeLessThanOrEqual(1);
  expect(fileMetrics.pageOverflow).toBeLessThanOrEqual(0);
  await capture(page, "ファイル全体の長い行も枠の幅で折り返して右端まで見える");
  await first.getByRole("button", { name: "差分だけに戻す", exact: true }).click();
  await expect(
    first.getByRole("button", { name: "ファイル全体を見る", exact: true }),
  ).toBeVisible();
});

test("（US-089）反映に失敗したときは、画面上部の「前回の反映」に失敗が並び、もう一度反映するか、1 つの会話で AI と直せる。直した改善案はレビュー待ちに戻り、差分と変更背景を確かめてもう一度採用できる", async ({
  page,
  improvements,
}) => {
  await openImprovements(page);
  const first = cardById(page, improvements.ids[0]!);
  const second = cardById(page, improvements.ids[1]!);
  await first.getByRole("button", { name: "採用する", exact: true }).click();
  await expect(first.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();
  await second.getByRole("button", { name: "採用する", exact: true }).click();
  await expect(second.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "採用した 2 件を反映する", exact: true }),
  ).toBeVisible();

  improvements.enablePushRejection();
  await page.getByRole("button", { name: "採用した 2 件を反映する", exact: true }).click();
  await page.keyboard.press("y");
  await expect(page.getByRole("button", { name: "もう一度反映する", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "AI と直す", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "閉じる", exact: true })).toBeVisible();
  await capture(page, "反映に失敗すると、前回の反映に失敗の理由が並ぶ");

  await page.getByRole("button", { name: "AI と直す", exact: true }).click();
  const input = page.getByRole("textbox", { name: "失敗を AI と直す", exact: true });
  await expect(input).toBeVisible();
  await input.fill("直して");
  await page.getByRole("button", { name: "送る", exact: true }).click();
  await expect(first.getByText(/失敗を直した/).first()).toBeVisible();
  await expect(first.getByRole("button", { name: "採用する", exact: true })).toBeVisible();
  await capture(page, "AI と直すで差分が直り、改善案がレビュー待ちに戻る");

  improvements.disablePushRejection();
  await first.getByRole("button", { name: "採用する", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "採用した 2 件を反映する", exact: true }),
  ).toBeVisible({ timeout: 10000 });
  const beforeRetry = improvements.originHead();
  await page.getByRole("button", { name: "採用した 2 件を反映する", exact: true }).click();
  await page.keyboard.press("y");
  await expect(page.getByRole("button", { name: "閉じる", exact: true })).toBeVisible();
  await expect.poll(improvements.originHead).not.toBe(beforeRetry);
  await expect(first).toHaveCount(0);
  expect(improvements.originFile("rule.md")).toBe(
    "# 規約\n- 既存\n- 索引を確かめる\n- 失敗を直した",
  );
  await capture(page, "直した差分を採用して反映すると、直す先の既定ブランチに入る");
});

async function resizeBackgroundTo(page: Page, background: Locator, width: number) {
  let viewport = page.viewportSize()!;
  await page.setViewportSize({
    width: Math.min(viewport.width, width + 320),
    height: viewport.height,
  });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const current = await background.evaluate((element) => element.clientWidth);
    if (current === width) return;
    viewport = page.viewportSize()!;
    await page.setViewportSize({
      width: viewport.width + (width - current),
      height: viewport.height,
    });
  }
  await expect.poll(() => background.evaluate((element) => element.clientWidth)).toBe(width);
}

async function backgroundLayout(background: Locator) {
  return background.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const pairs = Array.from(element.querySelectorAll("dl")).flatMap((dl) =>
      Array.from(dl.querySelectorAll("dt")).map((dt) => {
        const dd = dt.nextElementSibling!;
        const dtRect = dt.getBoundingClientRect();
        const ddRect = dd.getBoundingClientRect();
        return {
          horizontal:
            dtRect.right <= ddRect.left && dtRect.top < ddRect.bottom && ddRect.top < dtRect.bottom,
          vertical: dtRect.bottom <= ddRect.top + 1,
        };
      }),
    );
    const heading = element.querySelector("h3")!;
    const note = element.querySelector(".imp-diff-note")!;
    const row = heading.parentElement!;
    const headingRect = heading.getBoundingClientRect();
    const noteRect = note.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const statement = element.querySelector("dl dd")!;
    const evidenceNote = element.querySelector("li p")!;
    const statementRect = statement.getBoundingClientRect();
    const evidenceRect = evidenceNote.getBoundingClientRect();
    const appliesLabel = Array.from(element.querySelectorAll("dt")).find(
      (node) => node.textContent === "当てはまる場面",
    )!;
    const appliesBody = appliesLabel.nextElementSibling!;
    const labelStyle = getComputedStyle(appliesLabel);
    const bodyStyle = getComputedStyle(appliesBody);
    return {
      pairs,
      diffNoteSameLine: noteRect.top < headingRect.bottom,
      diffNoteAtRight: Math.abs(noteRect.right - rowRect.right) <= 1,
      diffNoteAtLeft: Math.abs(noteRect.left - rowRect.left) <= 1,
      overflow: element.scrollWidth - element.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      boxRight: box.right,
      statementHeight: statementRect.height,
      statementLineHeight: parseFloat(getComputedStyle(statement).lineHeight),
      statementRight: statementRect.right,
      statementOverflow: statement.scrollWidth - statement.clientWidth,
      evidenceHeight: evidenceRect.height,
      evidenceLineHeight: parseFloat(getComputedStyle(evidenceNote).lineHeight),
      evidenceRight: evidenceRect.right,
      evidenceOverflow: evidenceNote.scrollWidth - evidenceNote.clientWidth,
      labelColor: labelStyle.color,
      bodyColor: bodyStyle.color,
      labelSize: labelStyle.fontSize,
      labelWeight: labelStyle.fontWeight,
    };
  });
}

test("（US-089）PC の変更の背景は長い方針と場面と根拠を折り返して全文で読み、幅に応じて項目名と本文を横と縦に並べ替えても根拠を開いたままにする", async ({
  page,
  backgroundImprovement: _improvement,
}) => {
  await openImprovements(page);
  const target = card(page, longBackgroundImprovementTitle);
  await expect(target).toBeVisible();
  await expect(target.getByText(longLessonStatement)).toBeVisible();
  await expect(target.getByText(longLessonAppliesWhen)).toBeVisible();
  await expect(target.getByRole("button", { name: /教訓 2 件目/ })).toHaveCount(0);
  const evidenceButton = target.getByRole("button", { name: /根拠 1 件/ });
  await evidenceButton.focus();
  await page.keyboard.press("Enter");
  await expect(evidenceButton).toHaveAttribute("aria-expanded", "true");
  await expect(target.getByText(longEvidenceNote)).toBeVisible();
  await expect(target.getByText("会話「題名なし」")).toBeVisible();
  const background = page.locator(".imp-background");

  for (const width of [640, 639, 640]) {
    await resizeBackgroundTo(page, background, width);
    const metrics = await backgroundLayout(background);
    expect(metrics.pairs.every((pair) => (width >= 640 ? pair.horizontal : pair.vertical))).toBe(
      true,
    );
    expect(metrics.diffNoteSameLine).toBe(width >= 640);
    if (width >= 640) expect(metrics.diffNoteAtRight).toBe(true);
    else expect(metrics.diffNoteAtLeft).toBe(true);
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(metrics.pageOverflow).toBeLessThanOrEqual(0);
    expect(metrics.statementHeight).toBeGreaterThan(metrics.statementLineHeight * 1.5);
    expect(metrics.statementRight).toBeLessThanOrEqual(metrics.boxRight + 1);
    expect(metrics.statementOverflow).toBeLessThanOrEqual(1);
    expect(metrics.evidenceHeight).toBeGreaterThan(metrics.evidenceLineHeight * 1.5);
    expect(metrics.evidenceRight).toBeLessThanOrEqual(metrics.boxRight + 1);
    expect(metrics.evidenceOverflow).toBeLessThanOrEqual(1);
    expect(metrics.labelColor).toBe(metrics.bodyColor);
    expect(metrics.labelSize).toBe("13px");
    expect(metrics.labelWeight).toBe("500");
    await expect(evidenceButton).toHaveAttribute("aria-expanded", "true");
    await expect(target.getByText(longEvidenceNote)).toBeVisible();
  }
});
