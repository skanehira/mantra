import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { devices, expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { checkNewTab, linkPrompt, serveLinkDestinations } from "./web-links";
import {
  improvementTitle,
  longDiffMarker,
  longDiffRuleChanged,
  test as improvementTest,
} from "./improvement-fixture";

test("（US-028）スマホの一覧でタスクの内訳を開き、題名を押して対象の会話を開く", async ({
  page,
  request,
}) => {
  const result = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  const { conversation } = (await result.json()) as { conversation: { id: string } };
  try {
    await request.post(`/api/conversations/${conversation.id}/messages`, {
      data: {
        text: "スマホで注文 CSV の修正を確認する",
        images: [],
        mode: "send",
        clientMessageId: randomUUID(),
      },
    });

    await page.goto("/");
    const working = page.getByRole("region", { name: "作業中" });
    const tasks = working.getByRole("button", { name: /注文 CSV.*のタスク/ });
    await expect(tasks).toBeVisible();
    await capture(page, "一覧で注文 CSV の作業名の下に計画全体の進捗が出る");
    await tasks.click();
    const list = working.getByRole("list", { name: /注文 CSV.*のタスク/ });
    await expect(list.getByRole("listitem").first()).toBeInViewport();
    await capture(page, "タスクを押すとその行の下に各タスクの状態と進捗が並ぶ");
    await working.getByRole("link", { name: /注文 CSV/ }).click();
    await expect(page).toHaveURL(`/conversations/${conversation.id}?tail=1`);
    await expect(page.getByRole("textbox", { name: "返事" })).toBeVisible();
    await capture(page, "題名を押すと注文 CSV の会話が開く");
  } finally {
    await request.post(`/api/conversations/${conversation.id}/stop`);
  }
});

test("（US-029）スマホで AI の質問に答えるか指示を送ると、AI が続きを行う", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  await expect(
    await request.post(`/api/conversations/${conversation.id}/messages`, {
      data: {
        text: "スマホで期限を決める",
        images: [],
        mode: "send",
        clientMessageId: randomUUID(),
      },
    }),
  ).toBeOK();

  await page.goto("/");
  const decisions = page.getByRole("region", { name: "判断待ち" });
  const row = decisions.getByRole("link").filter({ hasText: "予約の期限はどうしますか?" });
  await expect(row).toBeVisible();
  await capture(page, "一覧の判断待ちに質問を待つ会話が出る");

  await row.click();
  const options = page.getByRole("group", { name: "Q1" });
  await expect(options).toBeVisible();
  await capture(page, "会話を開くと AI の質問が出る");
  // 質問文は枠線の上に重ねず、枠の内側に置く。重なると、折り返した質問文を枠線が横切る。
  const frame = await options.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const text = element.querySelector("legend")!.getBoundingClientRect();
    return {
      textTop: text.top,
      borderBottom: box.top + parseFloat(getComputedStyle(element).borderTopWidth),
    };
  });
  expect(frame.textTop).toBeGreaterThanOrEqual(frame.borderBottom);

  await options.getByRole("button", { name: "30 分" }).click();
  await expect(options.getByRole("button", { name: "✓ 30 分" })).toBeVisible();
  await page.getByRole("button", { name: /^回答をまとめて送る/ }).click();
  await expect(page.getByText("期限を 30 分にして進めます。")).toBeVisible();
  await capture(page, "回答を送ると AI が続きを書く");

  await page.getByRole("textbox", { name: "返事" }).fill("スマホから続きを頼む");
  await page.getByRole("button", { name: "送る", exact: true }).click();
  await expect(page.getByText("続きを進めました。")).toBeVisible();
  await capture(page, "指示を送ると AI が続きを書く");
});

test("（US-029）スマホで日本語を確定して次の文字を入力しても、返事の欄が同じ位置に見える", async ({
  page,
  request,
}) => {
  const result = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(result).toBeOK();
  const { conversation } = (await result.json()) as { conversation: { id: string } };
  await page.goto(`/conversations/${conversation.id}`);
  const reply = page.getByRole("textbox", { name: "返事" });
  await reply.tap();

  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.6 });
  await reply.evaluate((element) => element.scrollIntoView({ block: "center" }));
  const gapBelowReply = () =>
    reply.evaluate((element) => {
      const viewport = window.visualViewport!;
      return viewport.offsetTop + viewport.height - element.getBoundingClientRect().bottom;
    });
  expect(await page.evaluate(() => window.visualViewport!.offsetTop)).toBeGreaterThan(0);
  const before = await gapBelowReply();
  expect(before).toBeGreaterThanOrEqual(0);

  await session.send("Input.imeSetComposition", {
    text: "にほん",
    selectionStart: 3,
    selectionEnd: 3,
  });
  await expect(reply).toHaveValue("にほん");
  expect(await gapBelowReply()).toBe(before);
  await page.keyboard.insertText("日本");
  await expect(reply).toHaveValue("日本");
  expect(await gapBelowReply()).toBe(before);
  await session.send("Input.imeSetComposition", { text: "ご", selectionStart: 1, selectionEnd: 1 });
  await expect(reply).toHaveValue("日本ご");
  expect(await gapBelowReply()).toBe(before);
});

test("（US-081）スマホで会話を始めると、その会話の画面が開き、入力欄から画像を添えて最初の指示を送れる", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "作る" }).click();
  await page.getByRole("button", { name: "会話を始める" }).click();
  await page.getByRole("combobox", { name: "プロジェクト" }).selectOption({ label: "shop-api" });
  await page.getByRole("combobox", { name: "作業する場所" }).selectOption("project");
  await capture(page, "会話を始めるでプロジェクトと作業する場所を選ぶ");

  await page.getByRole("button", { name: "始める", exact: true }).click();
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const reply = page.getByRole("textbox", { name: "返事" });
  await expect(reply).toBeFocused();
  await capture(page, "始めると空の会話の画面が開き、入力欄にフォーカスが置かれる");

  await page.getByRole("button", { name: "足す" }).click();
  const screenshot = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 1200;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#2f6fdf";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.getByLabel("画像").setInputFiles({
    name: "screen.png",
    mimeType: "image/png",
    buffer: Buffer.from(screenshot, "base64"),
  });
  await expect(page.getByRole("button", { name: "添えた画像 1" })).toBeVisible();
  await reply.fill("この画面の崩れを直して");
  await capture(page, "入力欄の + から画像を添えて最初の指示を書く");

  await page.getByRole("button", { name: "送る", exact: true }).click();
  const opened = page.getByRole("button", { name: "画像 1 / 1" });
  await expect(opened).toBeVisible();
  await expect(page.getByText("画像を見て、崩れを直します。")).toBeVisible();
  await capture(page, "画像を添えた最初の指示が会話に並び、AI が作業を始める");

  await opened.click();
  const viewer = page.getByRole("dialog", { name: "画像のビューア" });
  await expect(viewer).toBeVisible();
  const picture = viewer.getByRole("img");
  await expect
    .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalHeight))
    .toBe(1200);
  const fit = () =>
    viewer.evaluate((dialog) => {
      const area = dialog.querySelector("[data-viewer-area]")!.getBoundingClientRect();
      const image = dialog.querySelector("img")!.getBoundingClientRect();
      return {
        inside:
          image.left >= area.left - 0.5 &&
          image.top >= area.top - 0.5 &&
          image.right <= area.right + 0.5 &&
          image.bottom <= area.bottom + 0.5,
        centered:
          Math.abs(image.left + image.width / 2 - (area.left + area.width / 2)) <= 1 &&
          Math.abs(image.top + image.height / 2 - (area.top + area.height / 2)) <= 1,
        height: Math.round(image.height),
        areaHeight: Math.round(area.height),
      };
    });
  await expect.poll(async () => (await fit()).inside).toBe(true);
  const fitted = await fit();
  expect({
    centered: fitted.centered,
    fullHeight: Math.abs(fitted.height - fitted.areaHeight) <= 1,
  }).toEqual({ centered: true, fullHeight: true });
  await capture(page, "画像のビューアを開くと縦長の画像が画面に収まって真ん中に出る");
});

test("（US-081）スマホの最初の指示でスキルとファイルを絞ってタップし、送ると両方を含む文が会話に届く", async ({
  page,
  request,
}) => {
  const home = process.env.SUKUNA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(created).toBeOK();
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const file = join(home, "shop-api", "order-stock.ts");
  writeFileSync(file, "export const stock = 0;", { flag: "wx" });
  try {
    await page.goto(`/conversations/${conversation.id}`);
    const reply = page.getByRole("textbox", { name: "返事" });
    await reply.tap();
    await capture(page, "空の会話で最初の指示を書き始める");
    await page.keyboard.insertText("/dev");
    const candidates = page.getByRole("group", { name: "補完の候補" });
    const skill = candidates.getByRole("button", { name: "/dev-spec", exact: true });
    await expect(skill).toBeVisible();
    await capture(page, "/dev でスキルの候補を絞る");
    await skill.tap();
    await expect(candidates).toBeHidden();
    await expect(reply).toBeFocused();
    await page.keyboard.insertText("@stock");
    const path = candidates.getByRole("button", { name: "order-stock.ts" });
    await expect(path).toBeVisible();
    await capture(page, "スキルを選び、続けて @stock でファイルの候補を絞る");
    await path.tap();
    await expect(candidates).toBeHidden();
    await expect(reply).toBeFocused();
    await page.keyboard.insertText("を確認して");
    await capture(page, "パスを選び、同じ入力欄で続きを書く");
    await page.getByRole("button", { name: "送る", exact: true }).tap();
    const sent = page
      .getByRole("main")
      .locator("p")
      .filter({ hasText: /^あなた · / })
      .locator("xpath=following-sibling::*[1][self::div]")
      .filter({ hasText: /^\/dev-spec @order-stock\.ts を確認して$/ });
    await expect(sent).toBeVisible();
    await capture(page, "送った発言にスキルとファイルパスが残る");
  } finally {
    rmSync(file);
  }
});

test("（US-081）スマホで Markdown の表を開くと、列を揃えた表で出て、置き場所に収まるときは幅いっぱいに広げ、収まらないときは表だけを横に送って読める", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  await expect(
    await request.post(`/api/conversations/${conversation.id}/messages`, {
      data: { text: "スマホで表を見せて", images: [], mode: "send", clientMessageId: randomUUID() },
    }),
  ).toBeOK();

  await page.goto(`/conversations/${conversation.id}`);
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  const status = table.getByRole("cell").filter({ hasText: "引き当て済み" });
  expect((await status.innerText()).split("\n")).toHaveLength(2);
  const scroller = table.locator("xpath=..");
  const lastColumn = table.getByRole("columnheader", { name: "次に起きること" });
  await expect(lastColumn).not.toBeInViewport({ ratio: 1 });
  await expect(page.locator('[data-shadow="right"]')).toBeVisible();
  await capture(page, "会話を開くと AI の発言の表が列を揃えて出て、右端に影が出る");

  await scroller.hover();
  await page.mouse.wheel(1000, 0);
  await expect(lastColumn).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[data-shadow="left"]')).toBeVisible();
  const others = await scroller.evaluate((element) => {
    const scrolled = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement)
      if (parent.scrollLeft !== 0) scrolled.push(parent.tagName);
    return {
      scrolled,
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  expect(others).toEqual({ scrolled: [], pageOverflow: false });
  await capture(page, "表を左に送ると右の列が見え、会話の画面は横に動かない");

  const fittingStarted = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(fittingStarted).toBeOK();
  const fitting = (await fittingStarted.json()) as { conversation: { id: string } };
  await expect(
    await request.post(`/api/conversations/${fitting.conversation.id}/messages`, {
      data: {
        text: "スマホで収まる表を見せて",
        images: [],
        mode: "send",
        clientMessageId: randomUUID(),
      },
    }),
  ).toBeOK();
  await page.goto(`/conversations/${fitting.conversation.id}`);
  const fitTable = page.getByRole("table");
  await expect(fitTable).toBeVisible();
  const fit = await fitTable.evaluate((table) => {
    const scroller = table.parentElement!;
    return {
      width: table.getBoundingClientRect().width,
      available: scroller.clientWidth,
      scrollWidth: scroller.scrollWidth,
    };
  });
  expect(Math.abs(fit.width - fit.available)).toBeLessThanOrEqual(2);
  expect(fit.scrollWidth).toBeLessThanOrEqual(fit.available);
  await expect(page.locator('[data-shadow="right"]')).toHaveCount(0);
  await expect(page.locator('[data-shadow="left"]')).toHaveCount(0);
  await capture(page, "置き場所に収まる表が幅いっぱいに広がる");
});

test("スマホで会話の差分を横に送っても、追加行と削除行の背景色が右端まで続く", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  await expect(
    await request.post(`/api/conversations/${conversation.id}/messages`, {
      data: {
        text: "スマホで予約の差分を見せて",
        images: [],
        mode: "send",
        clientMessageId: randomUUID(),
      },
    }),
  ).toBeOK();

  await page.goto(`/conversations/${conversation.id}`);
  const file = page.getByText("reservation.ts", { exact: true });
  await expect(file).toBeVisible();
  const scroller = file.locator("xpath=following-sibling::*");
  await scroller.hover();
  await page.mouse.wheel(1000, 0);
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await capture(page, "会話の差分を右端まで横スクロールした状態");

  const right = await scroller.evaluate((element) => element.getBoundingClientRect().right);
  for (const code of [/getPreviousReservationWindowForCustomer/, /getReservationWindow\(item\)/]) {
    const row = scroller.getByText(code).locator("xpath=../..");
    const background = await row.evaluate((element) => ({
      right: element.getBoundingClientRect().right,
      color: getComputedStyle(element).backgroundColor,
    }));
    expect(background.color).not.toBe("rgba(0, 0, 0, 0)");
    expect(background.right).toBeGreaterThanOrEqual(right - 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0);
});

test("（US-081）スマホで AI の発言に Mermaid の図があると、図が描かれ、押すと画面いっぱいに出る", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  await expect(
    await request.post(`/api/conversations/${conversation.id}/messages`, {
      data: {
        text: "スマホで予約の流れを図にして",
        images: [],
        mode: "send",
        clientMessageId: randomUUID(),
      },
    }),
  ).toBeOK();

  await page.goto(`/conversations/${conversation.id}`);
  const diagram = page.getByRole("button", { name: "図 1 / 1" });
  await expect(diagram).toBeVisible();
  await expect
    .poll(() => diagram.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  expect((await diagram.boundingBox())?.height).toBe(256);
  await capture(page, "AI の発言の Mermaid の図が高さをそろえた枠に描かれる");

  await diagram.click();
  const viewer = page.getByRole("dialog", { name: "画像のビューア" });
  await expect(viewer.getByRole("heading", { name: "図 1 / 1" })).toBeVisible();
  await capture(page, "図を押すと図のビューアに画面いっぱいに出る");
});

test("（US-088）スマホからエージェントを切り替えると、同じ会話を開いた PC に届く", async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(created).toBeOK();
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const url = `/conversations/${conversation.id}`;
  const desktop = await browser.newContext({
    ...devices["Desktop Chrome"],
    baseURL,
    viewport: { width: 1200, height: 850 },
  });
  try {
    const pc = await desktop.newPage();
    await pc.goto(url);
    await pc.getByRole("button", { name: "会話の設定" }).click();
    const pcDialog = pc.getByRole("dialog", { name: "会話の設定" });
    const pcSelect = pcDialog.getByRole("combobox", { name: "エージェント" });
    await expect(pcSelect).toBeEnabled();
    await expect(pcSelect).toHaveValue("claude");

    await page.goto(url);
    await page.getByRole("button", { name: "この会話", exact: true }).click();
    await capture(page, "phone の「この会話」メニュー");
    await page.getByRole("button", { name: "会話の設定", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "会話の設定" });
    await settings.getByRole("combobox", { name: "エージェント" }).selectOption("codex");
    const save = settings.getByRole("button", { name: "切り替える" });
    await capture(page, "phone で Codex を選んだ状態");
    await save.click();
    await expect(pcSelect).toHaveValue("codex");
    await expect(pcDialog.getByRole("button", { name: "切り替える" })).toBeDisabled();
    await capture(pc, "スマホの変更後、desktop の設定も Codex になる");
    await settings.getByRole("button", { name: "閉じる" }).click();
    await expect(settings).toBeHidden();
    await expect(
      page.locator('[data-event-type="agent_changed"]').filter({ hasText: "Codex" }),
    ).toBeVisible();
    await expect(page.getByText("Codex", { exact: true })).toBeVisible();
    await capture(page, "phone で会話に戻ると切り替えの区切りが出る");
  } finally {
    await desktop.close();
  }
});

test("（US-081）スマホの会話からリンク名と直接書いた Web リンクをタップして開く", async ({
  page,
  context,
  request,
}) => {
  await serveLinkDestinations(context);
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  await page.goto(`/conversations/${conversation.id}`);
  const reply = page.getByRole("textbox", { name: "返事" });
  await reply.fill(linkPrompt);
  await page.getByRole("button", { name: "送る", exact: true }).click();
  const guide = page.getByRole("link", { name: "操作ガイド" });
  await expect(guide).toBeVisible();
  await capture(page, "スマホでリンクを含む会話を表示");
  await checkNewTab(
    page,
    () => guide.tap(),
    "/guide",
    "スマホで操作ガイドをタップして開いた新しいタブ",
  );
  const direct = page.getByRole("link", { name: "https://example.com/demo" });
  await checkNewTab(
    page,
    () => direct.tap(),
    "/demo",
    "スマホで直接書いた URL をタップして開いた新しいタブ",
  );
  await expect(reply).toBeVisible();
  await expect(guide).toBeVisible();
  await capture(page, "スマホで新しいタブを閉じた後も元の会話が残る");
});

improvementTest(
  "（US-089）スマホで変更の単位を採用して未反映分をまとめて反映するを押すと、確認なしで反映が始まる",
  async ({ page, longDiffImprovement: improvement }) => {
    await page.goto("/");
    const row = page.getByRole("button", { name: /改善案 \d+ 件/ });
    await expect(row).toBeVisible();
    await capture(page, "一覧のセクションの上に改善案の件数の行が出る");
    await row.click();
    await expect(page).toHaveURL("/improvements");
    await expect(page.getByText(improvementTitle)).toBeVisible();

    const scroller = page.locator("div.overflow-x-auto").filter({ hasText: longDiffMarker });
    await scroller.hover();
    await page.mouse.wheel(1000, 0);
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await capture(page, "改善案の差分を右端まで横スクロールした状態");
    const right = await scroller.evaluate((element) => element.getBoundingClientRect().right);
    const rows = [
      scroller.getByText(new RegExp(longDiffMarker)),
      scroller.getByText("-- 既存", { exact: true }),
      scroller.getByText("+- 置き換えた規則", { exact: true }),
    ];
    for (const row of rows) {
      const background = await row.locator("xpath=..").evaluate((element) => ({
        right: element.getBoundingClientRect().right,
        color: getComputedStyle(element).backgroundColor,
      }));
      expect(background.color).not.toBe("rgba(0, 0, 0, 0)");
      expect(background.right).toBeGreaterThanOrEqual(right - 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0);

    await page.getByRole("button", { name: "採用する", exact: true }).click();
    await expect(page.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();
    await capture(page, "変更の単位を採用すると、未反映分をまとめて反映するを押せる");
    const before = improvement.originHead();
    await page.getByRole("button", { name: "未反映分をまとめて反映する" }).click();
    expect(await page.getByRole("alertdialog").count()).toBe(0);
    await expect.poll(improvement.originHead).not.toBe(before);
    expect(improvement.originFile("rule.md")).toBe(longDiffRuleChanged.trim());
    await expect(page.locator("[data-empty-improvements]")).toBeVisible();
    await capture(page, "未反映分をまとめて反映するを押すと、確認なしで反映が始まる");
  },
);

test("（US-097）スマホの会話の設定で Claude Code のモデルだけを変えると PC にも届き、次の指示に前の文脈が残る", async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  expect(created.ok()).toBe(true);
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const url = `/conversations/${conversation.id}`;
  const sent = await request.post(`/api/conversations/${conversation.id}/messages`, {
    data: {
      text: "会話の切り替えを試す",
      images: [],
      mode: "send",
      clientMessageId: randomUUID(),
    },
  });
  expect(sent.ok()).toBe(true);
  const turns = async () => {
    const response = await request.get(`/api/conversations/${conversation.id}/events?after=0`);
    const body = (await response.json()) as { events: { type: string }[] };
    return body.events.filter((event) => event.type === "turn_end").length;
  };
  await expect.poll(turns).toBe(1);
  const desktop = await browser.newContext({
    ...devices["Desktop Chrome"],
    baseURL,
    viewport: { width: 1200, height: 850 },
  });
  try {
    const pc = await desktop.newPage();
    await pc.goto(url);
    await pc.getByRole("button", { name: "会話の設定" }).click();
    const pcDialog = pc.getByRole("dialog", { name: "会話の設定" });
    const pcModel = pcDialog.getByRole("combobox", { name: "モデル" });
    await expect(pcDialog.getByRole("combobox", { name: "API プロバイダー" })).toHaveValue(
      "default",
    );
    await expect(pcModel).toBeEnabled();

    await page.goto(url);
    await expect(
      page.getByText("Claude Code で会話の前提を整理しました。", { exact: true }).first(),
    ).toBeVisible();
    await capture(page, "スマホで会話を開いた初期表示");
    await page.getByRole("button", { name: "この会話", exact: true }).click();
    await page.getByRole("button", { name: "会話の設定", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "会話の設定" });
    const model = settings.getByRole("combobox", { name: "モデル" });
    await expect(model).toBeEnabled();
    await model.selectOption("sonnet");
    const save = settings.getByRole("button", { name: "切り替える" });
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/conversations/${conversation.id}/agent` &&
        response.request().method() === "PUT",
    );
    await capture(page, "スマホで Claude Code のモデルに sonnet を選んだ状態");
    await save.click();
    expect((await saved).ok()).toBe(true);
    await expect(pcModel).toHaveValue("sonnet");
    await expect(pcDialog.getByRole("button", { name: "切り替える" })).toBeDisabled();
    await capture(pc, "スマホのモデル変更が desktop の会話の設定に届く");
    await settings.getByRole("button", { name: "閉じる" }).click();
    await expect(settings).toBeHidden();
    await expect(page.getByText("モデルを sonnet に切り替えました", { exact: true })).toBeVisible();

    const reply = page.getByRole("textbox", { name: "返事" });
    await reply.fill("会話の切り替えを試す");
    await page.getByRole("button", { name: "送る", exact: true }).click();
    await expect.poll(turns).toBe(2);
    await expect(
      page.getByText("Claude Code で会話の前提を整理しました。", { exact: true }).first(),
    ).toBeVisible();
    await capture(page, "モデルを変えたあとも前の文脈と同じ会話で続ける");
  } finally {
    await desktop.close();
  }
});

test("（US-081）スマホの会話で GitHub の体裁の Markdown を読み、折りたたみを開いて閉じられる", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  await expect(
    await request.post(`/api/conversations/${conversation.id}/messages`, {
      data: {
        text: "Markdown の見本を返して",
        images: [],
        mode: "send",
        clientMessageId: randomUUID(),
      },
    }),
  ).toBeOK();
  await page.goto(`/conversations/${conversation.id}`);
  const main = page.getByRole("main");
  await expect(main.getByText("これは「重要」です。", { exact: true })).toBeVisible();
  await expect(main.locator("strong").filter({ hasText: "「重要」" })).toBeVisible();
  await expect(main.locator("ul li").filter({ hasText: "親の項目" })).toBeVisible();
  await expect(main.locator("ul ul li").filter({ hasText: "子の項目" })).toBeVisible();
  const listLayout = () =>
    page.evaluate(() => {
      const list = document.querySelector("main .markdown-body ul")!;
      const nested = document.querySelector("main .markdown-body ul ul")!;
      const parent = Array.from(list.querySelectorAll(":scope > li")).find((item) =>
        item.textContent?.includes("長い項目の文"),
      )!;
      const child = nested.querySelector(":scope > li")!;
      const lines = (element: Element, text: string) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let found: Text | null = null;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.textContent?.includes(text)) {
            found = node as Text;
            break;
          }
        }
        if (!found) throw new Error("対象の文字がありません");
        const range = document.createRange();
        range.selectNodeContents(found);
        const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
        return {
          lefts: [...new Set(rects.map((rect) => Math.round(rect.left)))],
          lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
        };
      };
      return {
        padding: getComputedStyle(list).paddingLeft,
        marker: getComputedStyle(list).listStyleType,
        nestedPadding: getComputedStyle(nested).paddingLeft,
        parentLeft: Math.round(parent.getBoundingClientRect().left),
        childLeft: Math.round(child.getBoundingClientRect().left),
        parent: lines(parent, "長い項目の文"),
        child: lines(child, "子の項目"),
      };
    });
  const wide = await listLayout();
  expect(wide.padding).toBe("28px");
  expect(wide.marker).toBe("disc");
  expect(wide.nestedPadding).toBe("28px");
  expect(wide.childLeft - wide.parentLeft).toBe(28);
  expect(wide.parent.lefts).toHaveLength(1);
  expect(wide.parent.lines).toBeGreaterThan(1);
  expect(wide.child.lefts).toHaveLength(1);
  expect(wide.child.lines).toBeGreaterThan(1);
  await page.setViewportSize({ width: 320, height: 740 });
  await expect.poll(async () => (await listLayout()).child.lines).toBeGreaterThan(wide.child.lines);
  const narrow = await listLayout();
  expect(narrow.parent.lefts).toHaveLength(1);
  expect(narrow.child.lefts).toHaveLength(1);
  await expect.poll(async () => (await listLayout()).parent.lefts).toEqual(wide.parent.lefts);
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "スマホでも折り返した箇条書きの続きが項目の文頭に揃う");
  await expect(main.locator("blockquote").filter({ hasText: "引用の文" })).toBeVisible();
  await expect(main.locator("ol li").nth(1)).toHaveText("次");
  await expect(main.locator("pre code")).toContainText("const a = 1;");
  await expect(main.getByRole("link", { name: "操作ガイド" })).toBeVisible();
  await expect(main.locator("del").filter({ hasText: "旧" })).toBeVisible();
  const fold = main.getByRole("button", { name: "補足" });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(main.getByRole("cell", { name: "秘密" })).toBeHidden();
  await capture(page, "スマホで GitHub の体裁の Markdown と閉じた節を表示");
  await fold.click();
  await expect(main.getByRole("cell", { name: "秘密" })).toBeVisible();
  await capture(page, "折りたたみを開いて節の中の表を表示");
  await fold.click();
  await expect(main.getByRole("cell", { name: "秘密" })).toBeHidden();
  await expect(main.getByText("次の文です。", { exact: true })).toBeVisible();
  await capture(page, "折りたたみを閉じて後ろの文を表示");
});

test("（US-081）スマホで確定した AI の発言を文字単位で引用し、スレッドから戻ると、必要な節が開き、横に長い表でも対象の文字が見える", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  try {
    await expect(
      await request.post(`/api/conversations/${conversation.id}/messages`, {
        data: {
          text: "折りたたんだ表を見せて",
          images: [],
          mode: "send",
          clientMessageId: randomUUID(),
        },
      }),
    ).toBeOK();
    await page.goto(`/conversations/${conversation.id}`);
    const main = page.getByRole("main");
    const fold = main.getByRole("button", { name: "引き当ての表" });
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    const target = main.getByRole("cell", { name: /遠い列の目印がここにあります/ });
    await expect(target).toBeHidden();
    await capture(page, "スマホで閉じた節の中にある横に長い表");

    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(target).toBeVisible();
    await page.evaluate(() => {
      const root = document.querySelector("main")!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let found: Text | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.includes("遠い列の目印")) {
          found = node as Text;
          break;
        }
      }
      if (!found) throw new Error("引用する文字が見つかりません");
      const at = found.data.indexOf("遠い列の目印");
      const range = document.createRange();
      range.setStart(found, at);
      range.setEnd(found, at + "遠い列の目印".length);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const ask = page.getByRole("button", { name: "質問" });
    await expect(ask).toBeVisible();
    await capture(page, "横に長い表の文字を選んで引用する");
    await ask.click();
    const question = page.getByRole("textbox", { name: "質問", exact: true });
    await expect(question).toBeVisible();
    await question.fill("期限の理由を教えて");
    const added = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/conversations/${conversation.id}/stock`) &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "ストックする" }).click();
    expect((await added).ok()).toBe(true);
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect(target).toBeHidden();

    await page.getByRole("button", { name: "この会話" }).click();
    await expect(page.getByRole("button", { name: /^ストック \(1 件\)$/ })).toBeVisible();
    await page.getByRole("button", { name: /^ストック \(1 件\)$/ }).click();
    const sent = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/conversations/${conversation.id}/stock/send`) &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "全部送る" }).click();
    expect((await sent).ok()).toBe(true);
    await page
      .getByRole("dialog", { name: /^ストック / })
      .getByRole("button", { name: "閉じる" })
      .click();
    await page.getByRole("button", { name: "この会話" }).click();
    await expect(page.getByRole("button", { name: /^スレッド \(1 件\)$/ })).toBeVisible();
    await page.getByRole("button", { name: /^スレッド \(1 件\)$/ }).click();
    const sheet = page.getByRole("dialog", { name: "スレッド" });
    await expect(sheet.getByRole("button", { name: /期限の理由を教えて/ })).toBeVisible();
    await sheet.getByRole("button", { name: /期限の理由を教えて/ }).click();
    const head = page.getByRole("region", { name: "スレッドの見出し" });
    await expect(head).toBeVisible();
    await head.getByRole("button", { name: "元の箇所へ" }).click();
    await expect(page).toHaveURL(new RegExp(`/conversations/${conversation.id}\\?seq=`));
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(target).toBeVisible();
    await expect(target).toBeInViewport();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const scroller = document.querySelector(".md-table-scroll") as HTMLElement | null;
          return scroller ? Math.round(scroller.scrollLeft) : 0;
        }),
      )
      .toBeGreaterThan(0);
    await expect(
      page.locator(".phone-quote-target").filter({ hasText: "遠い列の目印" }).first(),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "質問" })).toHaveCount(0);
    await capture(page, "スレッドから戻って節が開き横に長い表の対象の文字が見えた画面");
  } finally {
    await request.post(`/api/conversations/${conversation.id}/stop`);
  }
});

test("（US-081）スマホの会話のスレッドの帯を押すとスレッドの一覧が開き、スレッドを選んで会話を開き、戻ると元の会話に戻る", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  try {
    await expect(
      await request.post(`/api/conversations/${conversation.id}/messages`, {
        data: {
          text: "期限の理由を教えて",
          images: [],
          mode: "send",
          clientMessageId: randomUUID(),
        },
      }),
    ).toBeOK();
    await expect
      .poll(async () => {
        const { events } = (await (
          await request.get(`/api/conversations/${conversation.id}/events`)
        ).json()) as { events: { type: string }[] };
        return events.filter((event) => event.type === "turn_end").length;
      })
      .toBe(1);
    expect(
      (
        await request.post(`/api/conversations/${conversation.id}/stock`, {
          data: {
            kind: "question",
            text: "期限の理由を教えて",
            quote: { kind: "terminal", mode: "line", text: "期限" },
          },
        })
      ).status(),
    ).toBe(201);
    await expect(
      await request.post(`/api/conversations/${conversation.id}/stock/send`, {
        data: { kinds: "questions" },
      }),
    ).toBeOK();

    await page.goto(`/conversations/${conversation.id}`);

    const band = page.getByRole("button", { name: /^スレッド 1 件、新しい回答 1 件/ });
    await expect(band).toBeVisible();
    await capture(page, "入力欄の上にスレッドの帯が出た会話の画面");

    await band.click();
    const sheet = page.getByRole("dialog", { name: "スレッド" });
    const listed = sheet.getByRole("button", { name: /期限の理由を教えて/ });
    await expect(listed).toBeVisible();
    await capture(page, "スレッドの一覧のシートを開いた画面");

    await listed.click();
    await expect(page).toHaveURL(new RegExp(`/conversations/${conversation.id}\\?thread=`));
    const head = page.getByRole("region", { name: "スレッドの見出し" });
    await expect(head).toBeVisible();
    await capture(page, "スレッドを選んで開いたスレッドの会話の画面");

    await page.getByRole("button", { name: "戻る" }).click();
    await expect(page).toHaveURL(new RegExp(`/conversations/${conversation.id}$`));
    await expect(page.getByRole("textbox", { name: "返事" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^スレッド 1 件/ })).toBeVisible();
    await capture(page, "元の会話に戻った画面");
  } finally {
    await request.post(`/api/conversations/${conversation.id}/stop`).catch(() => {});
  }
});
