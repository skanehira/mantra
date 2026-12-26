import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import Database from "better-sqlite3";
import type { ConversationEventsPage } from "../src/shared/conversation/api";
import { capture } from "./evidence";
import { databasePath } from "./database-path";
import { conversationFrame } from "./start-conversation";

test.use({
  viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1280), height: 410 },
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
});

async function prepareConversation(request: APIRequestContext) {
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const path = `/api/conversations/${conversation.id}`;
  await request.post(`${path}/messages`, {
    data: {
      text: "決済と予約の処理を分担して調べて",
      images: [],
      mode: "send",
      clientMessageId: randomUUID(),
    },
  });
  await expect
    .poll(async () => {
      const { events } = (await (
        await request.get(`${path}/events`)
      ).json()) as ConversationEventsPage;
      return events.some((event) => event.type === "turn_end");
    })
    .toBe(true);
  const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!), { fileMustExist: true });
  try {
    db.prepare(`UPDATE conversation_events SET created_at = created_at - 86400000
      WHERE conversation_id = ? AND type = 'subagent_started' AND json_extract(payload,'$.task_id') = 'stock'`).run(
      conversation.id,
    );
  } finally {
    db.close();
  }
  return conversation.id;
}

async function rowGeometry(list: Locator) {
  return list.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const header = element.closest("section")!.querySelector(".subagent-columns")!;
    const labels = [...header.children].map((child) => child.getBoundingClientRect());
    const rows = [...element.querySelectorAll('[role="option"]')];
    const visible = rows.findIndex((row) => row.getBoundingClientRect().bottom > top + 1);
    const cells = rows.map((row) => {
      const rect = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
      const status = rect(".subagent-status");
      const name = rect(".subagent-name");
      const count = rect(".subagent-count");
      const time = rect("time");
      const work = rect(".subagent-work");
      const timeShown = time.width > 0;
      const center = (box: { top: number; height: number }) => box.top + box.height / 2;
      return {
        columns: [status.left, count.left, ...(timeShown ? [time.right] : []), work.right],
        stacked: name.bottom <= status.top,
        aligned:
          center(status) === center(count) &&
          center(status) === center(work) &&
          (!timeShown || center(status) === center(time)) &&
          (labels[0].width === 0 ||
            (status.left === labels[0].left &&
              name.left === labels[1].left &&
              count.right === labels[2].right &&
              time.right === labels[3].right &&
              work.right === labels[4].right)),
        fits:
          count.right <= work.left &&
          work.right <= row.getBoundingClientRect().right &&
          (!timeShown || (count.right <= time.left && time.left <= work.left)),
        timeShown,
        workShown: work.width > 0,
      };
    });
    return {
      first: visible,
      hidden: top - rows[visible].getBoundingClientRect().top,
      aligned: cells.every((cell) => cell.aligned && cell.fits),
      columns: new Set(cells.map((cell) => cell.columns.join())).size,
      stacked: [...new Set(cells.map((cell) => cell.stacked))],
      timeShown: cells.every((cell) => cell.timeShown),
      workShown: cells.every((cell) => cell.workShown),
    };
  });
}

test("（US-082）幅を変えても状態・回数・作業時間が揃い、最小幅では開始時刻を省き、2 段表示でも選んだ作業を Enter で開ける", async ({
  page,
  request,
}) => {
  const id = await prepareConversation(request);
  try {
    await page.route("https://cdn.jsdelivr.net/**", (route) => route.abort());
    await page.goto(`/conversations/${id}`);
    await page.addStyleTag({
      content: '[role="listbox"]:has(.subagent-grid)::-webkit-scrollbar { width: 15px; }',
    });
    const conversation = conversationFrame(page);
    await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("a");
    const panel = page.getByRole("region", { name: /^サブエージェント: / });
    const list = panel.getByRole("listbox");
    await expect(list).toBeFocused();
    await expect(list.getByRole("option", { selected: true, name: /決済履歴/ })).toBeInViewport({
      ratio: 1,
    });
    await expect
      .poll(() => list.evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth))
      .toBeGreaterThan(0);
    await capture(page, "決済と予約の作業の一覧");
    const edge = page.getByRole("separator", { name: "右のウィンドウの幅" });
    const pane = panel.locator("..");
    const resize = async (width: number) => {
      const box = (await edge.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const delta = (await pane.boundingBox())!.width - width;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + delta, y, { steps: 6 });
      await page.mouse.up();
      await page.mouse.move(0, 0);
      await expect.poll(async () => (await pane.boundingBox())!.width).toBe(width);
    };
    await page.keyboard.press("G");
    const last = list.getByRole("option", { selected: true, name: /カートを確認/ });
    await expect(last).toBeInViewport({ ratio: 1 });
    const tail = await rowGeometry(list);
    await capture(page, "2 段の一覧で最後の作業を選択");
    for (const width of [504, 368]) {
      await resize(width);
      await expect.poll(async () => (await rowGeometry(list)).first).toBe(tail.first);
      await expect(last).toBeInViewport();
      if (width === 504) await capture(page, "5 列に広げても同じ行から始まる一覧の末尾");
    }
    const stock = list.getByRole("option", { name: /在庫の引き当て/ });
    const status = stock.locator(".subagent-status");
    const iconWidth = (await status.locator(".nf").boundingBox())!.width;
    await page.keyboard.press("/");
    await page.getByRole("textbox", { name: "検索" }).fill("ま");
    await page.keyboard.press("Enter");
    await expect(status.locator("mark")).toBeVisible();
    expect((await status.locator(".nf").boundingBox())!.width).toBe(iconWidth);
    for (const key of ["z", "t", "k"]) await page.keyboard.press(key);
    const chosen = list.getByRole("option", { selected: true, name: /設定値の読み込み/ });
    await list.hover();
    const booking = list.getByRole("option", { name: /予約の取り消し/ });
    const offset = (await booking.boundingBox())!.y - (await list.boundingBox())!.y;
    await page.mouse.wheel(0, offset + 40);
    const expected = { first: 6, aligned: true, columns: 1 };
    await expect
      .poll(() => rowGeometry(list))
      .toEqual({ ...expected, hidden: 40, stacked: [true], timeShown: true, workShown: true });
    for (const [width, state] of [
      [504, "5 列で決済の子の作業を選んだ状態"],
      [368, "既定幅の 2 段の一覧"],
      [256, "最小幅でツールの回数と作業時間を表示"],
    ] as const) {
      await resize(width);
      await expect(panel.locator(".subagent-columns")).toBeVisible({ visible: width === 504 });
      await expect
        .poll(() => rowGeometry(list))
        .toEqual({
          ...expected,
          hidden: 0,
          stacked: [width !== 504],
          timeShown: width !== 256,
          workShown: true,
        });
      await expect(chosen.locator(".subagent-wrench")).toBeVisible({ visible: width === 256 });
      await expect(chosen.locator("time")).toBeVisible({ visible: width !== 256 });
      await expect(chosen.locator(".subagent-work")).toBeVisible();
      await expect(chosen).toBeInViewport();
      await expect(chosen).toHaveCSS("background-color", "rgb(228, 232, 250)");
      await expect(chosen).toHaveCSS("border-left-width", "0px");
      await expect(chosen).toHaveCSS("border-radius", "0px");
      await capture(page, state);
    }
    await page.keyboard.press("Enter");
    const detail = page.getByRole("region", {
      name: "サブエージェント: 設定値の読み込みと決済の期限を過ぎたときの処理を確かめる",
    });
    await expect(detail.getByRole("textbox", { name: "バッファ" })).toBeFocused();
    await capture(page, "選んだ子の作業の依頼と報告");
  } finally {
    await request.post(`/api/conversations/${id}/stop`);
  }
});
