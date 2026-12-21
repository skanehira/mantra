import { expect, test, type Locator, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { databasePath } from "./database-path";
import { capture } from "./evidence";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("キーだけで作業中の会話を見て、タイムラインを開き、AI を止める", async ({ page }) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const id = "00000000000000000000000101";
  const db = new Database(databasePath(home), { fileMustExist: true });
  db.prepare(
    "INSERT INTO timeline_reports (conversation_id, through_seq, created_at, text, recap) VALUES (?, 0, ?, ?, ?)",
  ).run(
    id,
    Date.now(),
    "- 文字コードの判定を決めた",
    JSON.stringify({
      purpose: "注文 CSV を Excel で開いたときに文字化けしないようにする",
      status: "文字コードの判定を決め、項目の並びを整えています。",
      decisions: ["書き出しは UTF-8 の BOM 付きにする"],
      pending: [],
      next: ["BOM 付きのときのテストを書く"],
    }),
  );
  try {
    await watchAndStop(page, home);
  } finally {
    db.prepare("DELETE FROM timeline_reports WHERE conversation_id = ? AND through_seq = 0").run(
      id,
    );
    db.close();
  }
});

async function watchAndStop(page: Page, home: string) {
  writeFileSync(join(home, "shop-api", "monitor-notes.md"), "CSV の検証手順");
  const started = await page.request.post(
    "/api/conversations/00000000000000000000000101/messages",
    {
      data: {
        text: "タイムラインの作業を始める",
        images: [],
        mode: "send",
        clientMessageId: "e2e-timeline-start",
      },
    },
  );
  expect(started.ok()).toBe(true);
  await page.goto("/conversations/00000000000000000000000101");
  const conversation = page.getByRole("region", { name: /^会話: / });
  const working = conversation.getByLabel("作業中の状況");
  await expect(working).toBeVisible();
  await expect(conversation.getByRole("textbox")).toBeFocused();
  await capture(page, "作業中の会話");

  await page.keyboard.press("Space");
  await page.keyboard.press("t");
  const timeline = page.getByRole("region", { name: "タイムライン", exact: true });
  await expect(timeline.getByRole("listbox")).toBeFocused();
  await expect(timeline.getByText("報告 (3 分ごと)", { exact: true })).toBeVisible();
  await expect(timeline.getByText(/^概要 .*にまとめた/)).toBeVisible();
  await capture(page, "タイムラインを開き、先頭に会話の概要が出た状態");

  const row = timeline.locator('[role="option"][aria-selected="true"]');
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await row.textContent())?.includes("CSV の書き出し")) break;
    await page.keyboard.press("j");
  }
  await expect(row).toContainText("CSV の書き出し");
  await page.keyboard.press("Enter");
  const details = page.getByRole("region", { name: "タスクの詳細", exact: true });
  await expect(details.getByRole("listbox")).toBeFocused();
  await capture(page, "タスクの詳細を開いた状態");
  await page.keyboard.press("Control+h");
  await expect(timeline.getByRole("listbox")).toBeFocused();

  await page.keyboard.press("Space");
  await page.keyboard.press("e");
  const files = page.getByRole("region", { name: "ファイル", exact: true });
  await expect(files.getByRole("listbox")).toBeFocused();
  await expect(files.getByText("monitor-notes.md", { exact: false })).toBeVisible();
  const fileRow = files.locator('[role="option"][aria-selected="true"]');
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await fileRow.textContent())?.includes("monitor-notes.md")) break;
    await page.keyboard.press("j");
  }
  await expect(fileRow).toContainText("monitor-notes.md");
  await page.keyboard.press("Enter");
  const file = page.getByRole("region", { name: /^monitor-notes\.md / });
  await expect(file.getByText("CSV の検証手順")).toBeVisible();
  await page.keyboard.press("Control+w");
  await page.keyboard.press("o");
  await expect(page).toHaveURL(/\/file\?path=monitor-notes\.md/);
  await expect(file.getByText("CSV の検証手順")).toBeVisible();
  await page.keyboard.press("Control+w");
  await page.keyboard.press("l");
  await expect(files.getByRole("listbox")).toBeFocused();
  await page.reload();
  await expect(files.getByRole("listbox")).toBeFocused();
  await page.keyboard.press("Control+h");
  await expect(timeline.getByRole("listbox")).toBeFocused();
  const update1 = timeline.getByText(/書き出しの形式を検証/);
  await expect(update1).toHaveCount(0);
  writeFileSync(join(home, "shop-api", ".monitor-plan-1"), "");
  await expect(update1).toBeVisible();
  await page.reload();
  await expect(timeline.getByRole("listbox")).toBeFocused();
  await expect(timeline.getByText(/書き出しの形式を検証/)).toBeVisible();
  const update2 = timeline.getByText(/書き出し結果を再確認/);
  await expect(update2).toHaveCount(0);
  writeFileSync(join(home, "shop-api", ".monitor-plan-2"), "");
  await expect(update2).toBeVisible();
  await capture(page, "ファイルを開いたまま更新した計画");

  await page.keyboard.press("Control+w");
  await page.keyboard.press("h");
  await expect(file.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("-");
  await expect(conversation.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Control+w");
  await page.keyboard.press("l");
  await page.keyboard.press("Control+h");
  await expect(timeline.getByRole("listbox")).toBeFocused();
  const update3 = timeline.getByText(/会話に戻って検証/);
  await expect(update3).toHaveCount(0);
  writeFileSync(join(home, "shop-api", ".monitor-plan-3"), "");
  await expect(update3).toBeVisible();

  await page.goForward();
  await expect(file.getByText("CSV の検証手順")).toBeVisible();
  await expect(file.getByRole("textbox")).toBeFocused();
  unlinkSync(join(home, "shop-api", "monitor-notes.md"));
  await page.reload();
  await expect(timeline).toHaveCount(0);
  await expect(file.getByRole("textbox")).toBeFocused();
  await capture(page, "削除されたファイルの表示で主に戻った状態");
  await page.keyboard.press("-");
  await expect(timeline.getByRole("listbox")).toBeFocused();

  const stopped = page.waitForResponse(
    (response) =>
      response.url().endsWith("/conversations/00000000000000000000000101/stop") &&
      response.request().method() === "POST",
  );
  await page.keyboard.press("Space");
  await page.keyboard.press("x");
  await stopped;
  await expect(working).toHaveCount(0);
  await expect(timeline).toBeVisible();
  await capture(page, "AI を止めて指示待ちになった会話");
}

test("（US-078）作業中の会話で G を押して末尾に戻ると、作業中の表示が見える", async ({
  page,
  request,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  expect(created.ok()).toBe(true);
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const id = conversation.id;
  const gates = [".monitor-plan-1", ".monitor-plan-2", ".monitor-plan-3"].map((name) =>
    join(home, "shop-api", name),
  );
  const clearGates = () => {
    for (const path of gates) {
      try {
        unlinkSync(path);
      } catch {}
    }
  };
  clearGates();
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.transaction(() => {
      db.prepare(
        "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
      ).run(
        id,
        JSON.stringify({
          text: Array.from(
            { length: 120 },
            (_, index) => "履歴 " + String(index + 1).padStart(5, "0"),
          ).join("\n"),
          parent_tool_use_id: null,
        }),
        Date.now(),
      );
      db.prepare("UPDATE conversations SET last_seq = 1, last_read_seq = 1 WHERE id = ?").run(id);
    })();
  } finally {
    db.close();
  }
  try {
    const started = await request.post(`/api/conversations/${id}/messages`, {
      data: {
        text: "タイムラインの作業を始める",
        images: [],
        mode: "send",
        clientMessageId: "e2e-tail-g",
      },
    });
    expect(started.ok()).toBe(true);
    await page.goto(`/conversations/${id}?tail=1`);
    const conversation = page.getByRole("region", { name: /^会話: / });
    const working = conversation.getByLabel("作業中の状況");
    const active = conversation.locator(".cm-line.cm-activeLine");
    const workingInView = async () => {
      if (!(await working.isVisible())) return false;
      const scroller = await conversation.locator(".cm-scroller").first().boundingBox();
      const box = await working.boundingBox();
      if (!scroller || !box) return false;
      return box.y >= scroller.y - 1 && box.y + box.height <= scroller.y + scroller.height + 1;
    };
    await expect(working).toBeVisible();
    await expect(
      conversation.getByRole("textbox", { name: "バッファ", exact: true }),
    ).toBeFocused();
    await expect(active).not.toHaveText("履歴 00001");
    const tailText = (await active.textContent()) ?? "";
    await expect.poll(workingInView).toBe(true);
    await capture(page, "作業中の会話を末尾から開いた状態");

    await page.keyboard.press("g");
    await page.keyboard.press("g");
    await expect(active).toHaveText("履歴 00001");
    expect(await workingInView()).toBe(false);

    await page.keyboard.press("Shift+KeyG");
    await expect(active).toHaveText(tailText);
    await expect.poll(workingInView).toBe(true);
    await capture(page, "G を押して末尾に戻り、作業中の表示が見える状態");

    await conversation.locator(".cm-scroller").first().hover();
    await page.mouse.wheel(0, -600);
    await expect.poll(workingInView).toBe(false);
    await page.keyboard.press("Shift+KeyG");
    await expect.poll(workingInView).toBe(true);

    writeFileSync(gates[0]!, "");
    await expect.poll(async () => (await active.textContent()) ?? "").not.toBe(tailText);
    await expect.poll(workingInView).toBe(true);
    await capture(page, "新しい出力が届き、末尾について行った状態");
  } finally {
    clearGates();
    await request.post(`/api/conversations/${id}/stop`);
  }
});

test("（US-069）タイムラインを狭めてもタスク名と番号は同じ行に残り、広げると題名の末尾まで見える", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const path = `/api/conversations/${conversation.id}`;
  try {
    await request.post(`${path}/messages`, {
      data: {
        text: "注文 CSV の文字化けを直して",
        images: [],
        mode: "send",
        clientMessageId: "e2e-timeline-name",
      },
    });
    await page.goto(`/conversations/${conversation.id}`);
    const main = page.getByRole("region", { name: /^会話: / });
    await expect(main.getByRole("textbox")).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("t");
    const timeline = page.getByRole("region", { name: "タイムライン", exact: true });
    const name = timeline.getByRole("option", { name: /^タスク名/ });
    const status = timeline.getByRole("option", { name: /^状態/ });
    await expect(name).toBeVisible();
    await capture(page, "タイムラインを既定の幅で開いた状態");

    const edge = page.getByRole("separator", { name: "右のウィンドウの幅" });
    const resizeRight = async (width: number, window = timeline) => {
      const pane = window.locator("..");
      const box = (await edge.boundingBox())!;
      const delta = (await pane.boundingBox())!.width - width * 16;
      await edge.hover();
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await pane.boundingBox())!.width).toBe(width * 16);
    };
    for (const [width, clipped, state] of [
      [16, true, "右を 16rem に狭め、番号と題名の先頭が同じ行に見える状態"],
      [35, false, "右を広げ、題名の末尾まで見える状態"],
    ] as const) {
      await resizeRight(width);

      const row = (await name.boundingBox())!;
      const next = (await status.boundingBox())!;
      expect(next.y - row.y).toBe(next.height);
      const label = (await name.getByText("タスク名").boundingBox())!;
      const number = (await name.getByText(/^\d+ \/ \d+$/).boundingBox())!;
      const value = (await status.getByText("進行中").boundingBox())!;
      const title = name.getByText(/^注文 CSV/);
      const shown = (await title.boundingBox())!;
      expect([number.y, shown.y, number.x]).toEqual([label.y, label.y, value.x]);
      expect(number.x).toBeGreaterThanOrEqual(label.x + label.width);
      expect(shown.x).toBeGreaterThanOrEqual(number.x + number.width);
      const em = await title.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
      expect(shown.width).toBeGreaterThanOrEqual(2 * em);
      await expect(title).toBeInViewport({ ratio: 1 });
      await expect(title).toHaveCSS("text-overflow", "ellipsis");
      await expect(title).toHaveCSS("overflow", "hidden");
      expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(clipped);
      await capture(page, state);
    }

    await page.keyboard.press("j");
    await expect(name).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("]");
    await page.keyboard.press("t");
    const pending = timeline.getByRole("option", { name: /^状態\s+未着手/ });
    await expect(pending).toBeVisible();
    await expect(name).toHaveAttribute("aria-selected", "true");
    await capture(page, "未着手の計画に切り替えた状態");
    await page.keyboard.press("/");
    await page.getByRole("textbox", { name: "検索" }).fill("状態  未着手");
    await expect(pending).toHaveAttribute("aria-selected", "true");
    await expect(pending.locator("mark").first()).toBeVisible();
    await capture(page, "状態と未着手を続けて検索し、一致した文字と区切りに色が付いた状態");

    const purpose = "注文の文字化けを直し書き出しを確かめる。".repeat(5);
    const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!), { fileMustExist: true });
    try {
      db.prepare(
        "INSERT INTO timeline_reports (conversation_id, through_seq, created_at, text, recap) VALUES (?, 0, ?, ?, ?)",
      ).run(
        conversation.id,
        Date.now(),
        "- 文字コードの判定を始めた",
        JSON.stringify({
          purpose,
          status: "文字コードの判定を調べています。",
          decisions: [],
          pending: [],
          next: [],
        }),
      );
    } finally {
      db.close();
    }
    await page.reload();
    const purposeRow = timeline.getByRole("option", { name: /^目的/ });
    await expect(purposeRow).toBeVisible();
    for (const [width, state] of [
      [43.75, "右を 700px に広げ、概要の目的が右端まで使って折り返す状態"],
      [16, "右を 16rem に狭め、概要の目的が右端まで使って折り返す状態"],
    ] as const) {
      await resizeRight(width);
      await expectValueToRightEdge(purposeRow, "目的", purposeRow.getByText(purpose));
      await capture(page, state);
    }

    await timeline.getByRole("listbox").focus();
    await page.keyboard.press("[");
    await page.keyboard.press("t");
    const cursor = timeline.locator('[role="option"][aria-selected="true"]');
    for (let attempt = 0; attempt < 20; attempt++) {
      if ((await cursor.textContent())?.includes("文字コードの判定")) break;
      await page.keyboard.press("j");
    }
    await expect(cursor).toContainText("文字コードの判定");
    await page.keyboard.press("Enter");
    const details = page.getByRole("region", { name: "タスクの詳細", exact: true });
    const descriptionRow = details.getByRole("option", { name: /^説明/ });
    await expect(descriptionRow).toBeVisible();
    for (const [width, state] of [
      [16, "右を 16rem に狭め、タスクの説明が右端まで使って折り返す状態"],
      [43.75, "右を 700px に広げ、タスクの説明が右端まで使って折り返す状態"],
    ] as const) {
      await resizeRight(width, details);
      await expectValueToRightEdge(descriptionRow, "説明", descriptionRow.getByText(/^BOM の有無/));
      await capture(page, state);
    }
  } finally {
    await request.post(`${path}/stop`);
  }
});

async function expectValueToRightEdge(row: Locator, label: string, value: Locator) {
  const line = (await row.boundingBox())!;
  const name = (await row.getByText(label, { exact: true }).boundingBox())!;
  const shown = (await value.boundingBox())!;
  const em = await value.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
  const gap = Math.abs(line.x + line.width - 12 - (shown.x + shown.width));
  expect({ withinTwoEm: gap <= 2 * em, top: shown.y }).toEqual({ withinTwoEm: true, top: name.y });
}
