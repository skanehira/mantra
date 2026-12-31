import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";

export function insertWeeklyTask(
  db: Database.Database,
  id: string,
  title: string,
  weekdays: number[],
) {
  const now = Date.now();
  db.prepare(
    "INSERT INTO scheduled_tasks (id, title, prompt, timing, target_kind, target_project_id, status, next_run_at, revision, history_pruned, created_at, updated_at) VALUES (?, ?, ?, ?, 'new_once', 'e2e-shop-api', 'active', ?, 1, 0, ?, ?)",
  ).run(
    id,
    title,
    "デプロイの状態を確認してください。",
    JSON.stringify({ kind: "weekly", weekdays, time: "09:00" }),
    now + 86_400_000,
    now,
    now,
  );
}

export const weekdayTest = test.extend<{ openWeeklyDetail: () => Promise<void> }>({
  openWeeklyDetail: async ({ page }, use) => {
    const home = process.env.MANTRA_E2E_HOME;
    if (!home) throw new Error("E2E のデータの置き場所がありません");
    const db = new Database(databasePath(home), { fileMustExist: true });
    const id = randomUUID();
    try {
      insertWeeklyTask(db, id, "デプロイの確認日", [1, 3, 5]);
      await use(async () => {
        await page.goto(`/schedule/${id}`);
      });
    } finally {
      try {
        db.prepare("DELETE FROM scheduled_tasks WHERE id = ?").run(id);
      } finally {
        db.close();
      }
    }
  },
});

export function recordScheduleWrites(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() !== "GET" &&
      (path.startsWith("/api/schedule/tasks") || path.endsWith("/messages"))
    ) {
      writes.push(`${request.method()} ${path}`);
    }
  });
  return writes;
}

export async function openNewWeeklyTask(page: Page) {
  await page.goto("/schedule/new");
  await page.getByRole("textbox", { name: "定期タスクの名前" }).fill("進捗の確認");
  await page
    .getByRole("textbox", { name: "指示", exact: true })
    .fill("今週の変更点をまとめてください。");
  await page.getByRole("combobox", { name: "プロジェクト" }).selectOption({ label: "shop-api" });
  await page.getByRole("combobox", { name: "実行時刻の種類" }).selectOption({ label: "毎週" });
}

async function measureWeekdays(page: Page, selected: string, phone: boolean) {
  const group = page.getByRole("group", { name: "曜日" });
  const { cells, margin, overflow } = await group.evaluate((element) => {
    const groupBox = element.getBoundingClientRect();
    const relativeBox = (node: Element) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return [left - groupBox.left, top - groupBox.top, width, height];
    };
    const cells = Array.from(element.querySelectorAll("input"), (input) => {
      const label = input.closest("label")!;
      const style = getComputedStyle(label);
      return {
        text: label.innerText,
        name: input.getAttribute("aria-label"),
        checked: input.checked,
        weight: style.fontWeight,
        border: style.borderWidth,
        borderStyle: style.borderStyle,
        outline:
          style.outlineStyle === "none"
            ? null
            : [style.outlineStyle, style.outlineWidth, style.outlineOffset],
        opacity: getComputedStyle(input).opacity,
        label: relativeBox(label),
        target: relativeBox(input),
        colors: [style.color, style.backgroundColor, style.borderColor, style.outlineColor],
        marks: [
          getComputedStyle(label, "::before").content,
          getComputedStyle(label, "::after").content,
        ],
      };
    });
    const clip = element
      .closest("[data-schedule-settings]")
      ?.firstElementChild?.getBoundingClientRect();
    const focused = element.querySelector(":focus")?.closest("label")?.getBoundingClientRect();
    const margin =
      clip && focused
        ? Math.min(
            focused.left - Math.max(0, clip.left),
            Math.min(innerWidth, clip.right) - focused.right,
            focused.top - Math.max(0, clip.top),
            Math.min(innerHeight, clip.bottom) - focused.bottom,
          )
        : null;
    const overflow = Math.max(
      element.scrollWidth - element.clientWidth,
      -groupBox.left,
      groupBox.right - innerWidth,
    );
    return { cells, margin, overflow };
  });
  const width = phone ? 44 : 32;
  const height = phone ? 44 : 36;
  const gap = phone ? 4 : 8;
  const columns = page.viewportSize()?.width === 320 ? 5 : 7;
  expect(overflow).toBe(0);
  if (!phone) expect(margin).toBeGreaterThanOrEqual(4);
  expect(cells).toHaveLength(7);
  for (const [index, text] of ["月", "火", "水", "木", "金", "土", "日"].entries()) {
    const checked = selected.includes(text);
    const box = [
      4 + (index % columns) * (width + gap),
      Math.floor(index / columns) * (height + gap),
      width,
      height,
    ];
    expect(cells[index]).toMatchObject({
      text,
      name: text + "曜日",
      checked,
      weight: checked ? "700" : "400",
      border: checked ? "2px" : "1px",
      borderStyle: "solid",
      outline: !phone && text === "火" ? ["solid", "2px", "2px"] : null,
      opacity: "0",
      label: box,
      target: box,
      marks: ["none", "none"],
    });
  }
  return { cells, margin };
}

export async function verifyTuesdayToggle(
  page: Page,
  device: "PC" | "スマホ",
  view: "新規" | "詳細",
) {
  const phone = device === "スマホ";
  const days = page.getByRole("group", { name: "曜日" });
  const tuesday = days.getByRole("checkbox", { name: "火曜日" });
  const save = page.getByRole("button", { name: "保存する" });
  await expect(days.getByRole("checkbox")).toHaveCount(7);
  for (const forcedColors of ["none", "active"] as const) {
    await page.emulateMedia({ forcedColors });
    if (view === "詳細") await expect(save).toHaveCount(0);
    const before = await measureWeekdays(page, "月水金", phone);
    if (
      !phone &&
      view === "新規" &&
      forcedColors === "none" &&
      page.viewportSize()?.height === 900
    ) {
      await capture(page, "PC の新規で月・水・金を選び、操作先を火曜に移した状態");
    }
    if (phone) await tuesday.tap();
    else await page.keyboard.press("Space");
    if (view === "詳細") await expect(save).toBeVisible();
    const after = await measureWeekdays(page, "月火水金", phone);
    const positions = (state: typeof before) => state.cells.map(({ target }) => target);
    expect(positions(after)).toEqual(positions(before));
    if (forcedColors === "none") {
      expect(after.cells[1].colors[1]).not.toBe(before.cells[1].colors[1]);
      if (!phone && view === "詳細" && page.viewportSize()?.height === 900) {
        await capture(page, "PC の詳細で Space で火曜も選び、保存の行と外枠が見える状態");
      }
      if (phone && page.viewportSize()?.width === 320) {
        await days.scrollIntoViewIfNeeded();
        await capture(page, `スマホの${view}で火曜を選び、土日が次の行に並ぶ`);
      }
    }
    const today = await page.evaluate(() => new Date());
    await page.clock.setFixedTime(today.getTime() + 86_400_000);
    expect(await page.evaluate(() => new Date().getUTCDay())).not.toBe(today.getUTCDay());
    expect((await measureWeekdays(page, "月火水金", phone)).cells).toEqual(after.cells);
    if (phone) await tuesday.tap({ position: { x: 43, y: 22 } });
    else await page.keyboard.press("Space");
    if (view === "詳細") await expect(save).toHaveCount(0);
    expect((await measureWeekdays(page, "月水金", phone)).cells).toEqual(before.cells);
    console.log(
      JSON.stringify({
        device,
        view,
        viewport: page.viewportSize(),
        forcedColors,
        before: positions(before),
        after: positions(after),
        focusMargin: after.margin,
      }),
    );
  }
  await page.emulateMedia({ forcedColors: "none" });
}
