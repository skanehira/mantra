import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { conversationFrame, startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-103）左のツリーから定期タスクを開き、題名・指示・配達先・実行時刻を入れて作成すると、一覧に並び、詳細に次に実行する時刻が出る", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "定期タスク", exact: true }).click();
  await expect(page).toHaveURL("/schedule");
  await expect(page.getByRole("heading", { name: "定期タスク" })).toBeVisible();
  await capture(page, "左のツリーから開いた定期タスクの一覧");

  await page.getByRole("button", { name: "新しい定期タスク" }).click();
  await expect(page).toHaveURL("/schedule/new");
  await page.getByRole("textbox", { name: "定期タスクの名前", exact: true }).fill("デプロイの確認");
  await page
    .getByRole("textbox", { name: "指示", exact: true })
    .fill("デプロイの状態を確認してください。");
  await capture(page, "題名と指示を入れた新しい定期タスクの画面");
  await page.getByRole("button", { name: "作成する" }).click();
  await expect(page).toHaveURL(/\/schedule\/[^/?]+$/);
  await expect(page.getByRole("heading", { name: "デプロイの確認" })).toBeVisible();
  await expect(page.getByText(/^次 /)).toBeVisible();
  await capture(page, "作成した定期タスクの詳細に次に実行する時刻が出る");

  await page.getByRole("button", { name: "‹ 一覧へ戻る" }).click();
  await expect(page).toHaveURL("/schedule");
  await expect(page.getByRole("button", { name: /デプロイの確認|デプロイの確認/ })).toBeVisible();
  await capture(page, "一覧に並んだ作った定期タスク");
});

test("（US-103）時刻になると、選んだ会話に定期タスクの札の指示が届き、会話の AI がその指示を読んで作業を始める", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversationUrl = page.url();
  await page.keyboard.type("予約の確認を準備して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  const conversation = conversationFrame(page);
  await expect(conversation.getByText("準備ができました。", { exact: false })).toBeVisible();

  await page.getByRole("button", { name: "定期タスク", exact: true }).click();
  await expect(page).toHaveURL("/schedule");
  await page.getByRole("button", { name: "新しい定期タスク" }).click();
  await expect(page).toHaveURL("/schedule/new");
  await page.getByRole("combobox", { name: /^配達先/ }).selectOption("conversation");
  await page.getByRole("combobox", { name: /^プロジェクト/ }).selectOption({ label: "shop-api" });
  const conversationSelect = page.getByRole("combobox", { name: /^会話/ });
  await expect(
    conversationSelect.locator("option", { hasText: "予約の確認を準備して" }),
  ).toHaveCount(1);
  await conversationSelect.selectOption({ label: "予約の確認を準備して" });
  const clock = await page.request.post("/api/test/clock/advance", { data: { ms: 0 } });
  const { now: runnerNow } = (await clock.json()) as { now: number };
  const due = Math.ceil((runnerNow + 2 * 60 * 1000) / 60_000) * 60_000;
  const dueDate = new Date(due);
  const pad = (value: number) => String(value).padStart(2, "0");
  const dateText = `${dueDate.getFullYear()}-${pad(dueDate.getMonth() + 1)}-${pad(dueDate.getDate())}`;
  const timeText = `${pad(dueDate.getHours())}:${pad(dueDate.getMinutes())}`;
  await page.getByRole("textbox", { name: "日付", exact: true }).fill(dateText);
  await page.getByRole("textbox", { name: "時刻", exact: true }).fill(timeText);
  await page.getByRole("textbox", { name: "定期タスクの名前", exact: true }).fill("デプロイの確認");
  await page
    .getByRole("textbox", { name: "指示", exact: true })
    .fill("デプロイの状態を確認してください。");
  await page.getByRole("button", { name: "作成する" }).click();
  await expect(page).toHaveURL(/\/schedule\/[^/?]+$/);
  await expect(page.getByRole("heading", { name: "デプロイの確認" })).toBeVisible();
  await capture(page, "既存の会話に届ける定期タスクを作った詳細");

  await page.goto(conversationUrl);
  await expect(
    conversation.getByText("予約の確認を準備して", { exact: true }).first(),
  ).toBeVisible();
  await page.request.post("/api/test/clock/advance", { data: { ms: due - runnerNow } });
  await expect(conversation.getByText("定期タスクの指示を確認しました。").first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(conversation.getByText("定期タスク", { exact: true }).first()).toBeVisible();
  await capture(page, "時刻が来て選んだ会話に定期タスクの指示が届き、AI が作業を始めた状態");
});

test("（US-103）会話で AI に頼むと、AI が schedule_create で定期タスクを作り、会話の見出しの時計からそのタスクの詳細を開ける", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  await page.keyboard.type("毎日 9 時にデプロイの状態を確認して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  const conversation = conversationFrame(page);
  await expect(
    conversation.getByText("定期タスクを作りました。", { exact: true }).first(),
  ).toBeVisible();
  const clock = page.getByRole("button", { name: "定期タスク 1 件", exact: true });
  await expect(clock).toBeVisible();
  await capture(page, "会話の見出しに定期タスクの時計が出た状態");
  await clock.click();
  await expect(page).toHaveURL(/\/schedule\/[^/?]+$/);
  await expect(page.getByRole("heading", { name: "デプロイの確認" })).toBeVisible();
  await capture(page, "時計から開いた定期タスクの詳細");
});
