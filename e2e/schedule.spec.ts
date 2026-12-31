import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { capture } from "./evidence";
import { databasePath } from "./database-path";
import {
  insertWeeklyTask,
  openNewWeeklyTask,
  recordScheduleWrites,
  verifyTuesdayToggle,
  weekdayTest,
} from "./schedule-weekdays";
import { conversationFrame, startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

const editTaskId = "e2e-schedule-edit";
const editTaskTitle = "E2E 編集用のタスク";
test.beforeAll(() => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  insertWeeklyTask(db, editTaskId, editTaskTitle, [1, 2, 3, 4, 5]);
  db.close();
});
test.afterAll(() => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) return;
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  const rows = db
    .prepare(
      "SELECT id, edit_conversation_id AS editConversationId FROM scheduled_tasks WHERE id = ? OR title = ?",
    )
    .all(editTaskId, "平日の CI") as { id: string; editConversationId: string | null }[];
  for (const row of rows) {
    if (row.editConversationId)
      db.prepare("DELETE FROM conversations WHERE id = ?").run(row.editConversationId);
    db.prepare("DELETE FROM scheduled_tasks WHERE id = ?").run(row.id);
  }
  db.close();
});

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

// AC-UC-019-089 AC-UC-019-093 AC-UC-019-099 AC-UC-019-100
test("（US-103）毎週の曜日に Tab で移ると枠が付き、Space でその曜日だけを切り替えられる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1020 });
  const writes = recordScheduleWrites(page);
  await openNewWeeklyTask(page);
  const days = page.getByRole("group", { name: "曜日" });
  const monday = days.getByRole("checkbox", { name: "月曜日" });
  await page.getByRole("textbox", { name: "時刻", exact: true }).press("Tab");
  await expect(monday).toBeFocused();
  await expect(monday).toBeChecked();
  const mondayLabel = days.getByText("月", { exact: true });
  await expect(mondayLabel).toBeInViewport({ ratio: 1 });
  await expect(mondayLabel).toHaveCSS("outline-style", "solid");
  await expect(mondayLabel).toHaveCSS("font-weight", "700");
  await expect(mondayLabel).toHaveCSS("border-top-width", "2px");
  await page.keyboard.press("Space");
  await expect(monday).not.toBeChecked();
  await expect(mondayLabel).toHaveCSS("border-top-width", "1px");
  await page.keyboard.press("Tab");
  const tuesday = days.getByRole("checkbox", { name: "火曜日" });
  await expect(tuesday).toBeFocused();
  await expect(tuesday).toBeChecked();
  await expect(mondayLabel).toHaveCSS("outline-style", "none");
  await expect(days.getByText("火", { exact: true })).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Shift+Tab");
  await expect(monday).toBeFocused();
  await page.keyboard.press("Space");
  await tuesday.uncheck();
  await days.getByRole("checkbox", { name: "木曜日" }).uncheck();
  for (const height of [1020, 900]) {
    await page.setViewportSize({ width: 1440, height });
    const time = page.getByRole("textbox", { name: "時刻", exact: true });
    await time.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(days.getByRole("checkbox", { name: "水曜日" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(tuesday).toBeFocused();
    await verifyTuesdayToggle(page, "PC", "新規");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(time).toBeFocused();
    const outlines = await days
      .locator("label")
      .evaluateAll(
        (labels) =>
          labels.filter((label) => getComputedStyle(label).outlineStyle !== "none").length,
      );
    expect(outlines).toBe(0);
  }
  expect(writes).toEqual([]);
});

// AC-UC-019-090 AC-UC-019-093 AC-UC-019-099 AC-UC-019-100
weekdayTest(
  "（US-103）毎週の曜日を詳細で変えたとき、保存の行が現れても操作中の曜日が見える",
  async ({ page, openWeeklyDetail }) => {
    const writes = recordScheduleWrites(page);
    await openWeeklyDetail();
    for (const height of [900, 1020]) {
      await page.setViewportSize({ width: 1440, height });
      await page.getByRole("textbox", { name: "時刻", exact: true }).press("Tab");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("checkbox", { name: "火曜日" })).toBeFocused();
      await verifyTuesdayToggle(page, "PC", "詳細");
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/schedule/${editTaskId}`);
    const monday = page.getByRole("checkbox", { name: "月曜日" });
    await page.getByRole("textbox", { name: "時刻", exact: true }).press("Tab");
    await expect(monday).toBeFocused();
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "保存する" })).toBeVisible();
    await expect(monday).toBeFocused();
    await expect(monday).not.toBeChecked();
    const label = page.getByRole("group", { name: "曜日" }).getByText("月", { exact: true });
    await expect(label).toBeInViewport({ ratio: 1 });
    expect(writes).toEqual([]);
  },
);

test("（US-103）時刻になると、プロジェクトの新しい worktree で作った会話に「定期タスク」の札の指示が届き、会話の AI がその指示を読んで作業を始める", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  await page.keyboard.type("予約の確認を準備して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  const conversation = conversationFrame(page);
  await expect(conversation.getByText("準備ができました。", { exact: false })).toBeVisible();

  await page.getByRole("button", { name: "定期タスク", exact: true }).click();
  await expect(page).toHaveURL("/schedule");
  await page.getByRole("button", { name: "新しい定期タスク" }).click();
  await expect(page).toHaveURL("/schedule/new");
  await page.getByRole("combobox", { name: /^プロジェクト/ }).selectOption({ label: "shop-api" });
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
  await capture(page, "新しい会話を作って使い回す定期タスクを作った詳細");

  await page.request.post("/api/test/clock/advance", { data: { ms: due - runnerNow } });
  const openConversation = page.getByRole("button", { name: "作った会話へ　デプロイの確認" });
  await expect(openConversation).toBeVisible();
  await capture(page, "時刻が来て作った会話ができた定期タスクの詳細");
  await openConversation.click();
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  await expect(conversation.getByText("定期タスクの指示を確認しました。").first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(conversation.getByText("定期タスク", { exact: true }).first()).toBeVisible();
  await capture(
    page,
    "時刻が来て worktree で作った会話に定期タスクの指示が届き、AI が作業を始めた状態",
  );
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

test("（US-103）編集の会話の AI が schedule_edit でタスクの項目を変えると、詳細の設定の欄は表示のあいだは新しい値に変わり、書き換えている途中なら既存の競合の表示になる", async ({
  page,
}) => {
  await page.goto(`/schedule/${editTaskId}`);
  await expect(page.getByRole("heading", { name: editTaskTitle })).toBeVisible();
  const settings = page.locator("[data-schedule-settings]");
  await expect(settings.getByRole("textbox", { name: "指示", exact: true })).toHaveValue(
    "デプロイの状態を確認してください。",
  );
  await expect(page.getByRole("button", { name: "会話を始める" })).toBeVisible();
  await capture(page, "編集の会話がまだ無い定期タスクの詳細 (2 列)");

  await page.getByRole("button", { name: "会話を始める" }).click();
  const conversation = page.locator("[data-schedule-conversation]");
  await expect(conversation.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await capture(page, "会話を始めた定期タスクの詳細 (入力欄が開いた状態)");
  await page.keyboard.type("指示をもっと短くして、毎朝 8 時にして");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(settings.getByRole("textbox", { name: "指示", exact: true })).toHaveValue(
    "短い指示",
  );
  await expect(settings.getByRole("textbox", { name: "時刻", exact: true })).toHaveValue("08:00");
  await expect(
    conversation.getByText("指示を短くして、毎朝 8 時にしました。", { exact: true }),
  ).toBeVisible();
  await capture(page, "会話の AI が schedule_edit で変えたあとの設定の欄");

  const title = settings.getByRole("textbox", { name: "定期タスクの名前", exact: true });
  await title.fill("書きかけの題名");
  await conversation.locator(".cm-content").first().click();
  await page.keyboard.press("i");
  await expect(conversation.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type("題名も変えて");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(settings.getByRole("alert")).toBeVisible();
  await expect(title).toHaveValue("書きかけの題名");
  await capture(page, "書き換えている途中に会話の AI が変えたときの競合の表示");
});

test("（US-103）新規作成の画面で会話の AI が schedule_create でタスクを作ると、その会話がタスクの編集の会話になり、画面は作ったタスクの詳細を開く", async ({
  page,
}) => {
  await page.goto("/schedule/new");
  await expect(page.getByRole("heading", { name: "新しい定期タスク" })).toBeVisible();
  await expect(page.getByRole("button", { name: "会話を始める" })).toBeVisible();
  await capture(page, "新規作成の画面の会話がまだ無い状態 (2 列)");

  await page.getByRole("button", { name: "会話を始める" }).click();
  const conversation = page.locator("[data-schedule-conversation]");
  await expect(conversation.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await expect(page).toHaveURL(/\/schedule\/new\?chat=/);
  await expect(
    page.locator("[data-schedule-settings]").getByRole("combobox", { name: "プロジェクト" }),
  ).toBeDisabled();
  await capture(page, "新規作成の画面で会話を始めた状態");
  await page.keyboard.type("平日の朝 9 時に CI を確かめるタスクを作って");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/schedule\/[^/?]+$/);
  await expect(page.getByRole("heading", { name: "平日の CI" })).toBeVisible();
  await expect(
    page.locator("[data-schedule-conversation]").getByText("作りました。", { exact: true }),
  ).toBeVisible();
  await capture(page, "会話から作った定期タスクの詳細 (左の列に同じ会話)");
});
