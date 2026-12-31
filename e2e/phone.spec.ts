import { randomUUID } from "node:crypto";
import { ulid } from "ulid";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { devices, expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import {
  openNewWeeklyTask,
  recordScheduleWrites,
  verifyTuesdayToggle,
  weekdayTest,
} from "./schedule-weekdays";
import { capture } from "./evidence";
import { checkNewTab, linkPrompt, serveLinkDestinations } from "./web-links";
import {
  cleanupMergeApprovalConversation,
  seedMergeApprovalConversation,
} from "./merge-approval-fixture";
import {
  improvementTitle,
  longBackgroundImprovementTitle,
  longDiffMarker,
  longDiffRuleChanged,
  longEvidenceNote,
  longLessonAppliesWhen,
  longLessonStatement,
  secondImprovementTitle,
  test as improvementTest,
} from "./improvement-fixture";

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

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
    const working = page.getByRole("region", { name: "進行中" });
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
  const decisions = page.getByRole("region", { name: "要対応" });
  const row = decisions.getByRole("link").filter({ hasText: "予約の期限はどうしますか?" });
  await expect(row).toBeVisible();
  await capture(page, "一覧の要対応に質問を待つ会話が出る");

  await row.click();
  const options = page.getByRole("group", { name: "Q1" });
  await expect(options).toBeVisible();
  await expect(page.getByRole("button", { name: /^回答をまとめて送る/ })).toHaveCount(0);
  await capture(page, "会話を開くと AI の質問が出る");
  const pressed = await options.getByRole("button", { name: /A\. 30 分/ }).evaluate((element) => ({
    pressed: element.getAttribute("aria-pressed"),
    height: element.getBoundingClientRect().height,
  }));
  expect({ pressed: pressed.pressed, heightAtLeast44: pressed.height >= 44 }).toEqual({
    pressed: "false",
    heightAtLeast44: true,
  });

  await options.getByRole("button", { name: /A\. 30 分/ }).click();
  await expect(page.getByText("期限を 30 分にして進めます。")).toBeVisible();
  await capture(page, "選択肢を押すとそのまま回答が送られ AI が続きを書く");

  await page.getByRole("textbox", { name: "返事" }).fill("スマホから続きを頼む");
  await page.getByRole("button", { name: "送る", exact: true }).click();
  await expect(page.getByText("続きを進めました。")).toBeVisible();
  await capture(page, "指示を送ると AI が続きを書く");
});

test("（US-016）スマホで質問ツールの質問の自由回答に「+」から画像を選んで答え、「確定」を押すと、質問と回答と画像が会話に残り、AI が続きを進める", async ({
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
        text: "スマホで画像を添えて答える",
        images: [],
        mode: "send",
        clientMessageId: randomUUID(),
      },
    }),
  ).toBeOK();

  await page.goto("/");
  const decisions = page.getByRole("region", { name: "要対応" });
  const row = decisions.getByRole("link").filter({ hasText: "画面の期限はどうしますか?" });
  await expect(row).toBeVisible();
  await row.click();
  const options = page.getByRole("group", { name: "Q1" });
  await expect(options).toBeVisible();
  await capture(page, "スマホで質問と選択肢が出る");

  await options.getByRole("button", { name: /選択肢にない \(自由に書く\)/ }).click();
  const input = page.getByRole("textbox", { name: "Q1 に自由に答える" });
  await expect(input).toBeVisible();
  const screenshot = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#2f6fdf";
    context.fillRect(0, 0, 1280, 720);
    context.fillStyle = "#f4b400";
    context.fillRect(320, 180, 640, 360);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "画像を足す" }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "screen.png",
    mimeType: "image/png",
    buffer: Buffer.from(screenshot, "base64"),
  });
  const thumb = page.getByRole("button", { name: "添えた画像 1" });
  await expect(thumb).toBeVisible();
  const thumbImage = thumb.locator("img");
  await expect
    .poll(() => thumbImage.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await capture(page, "スマホの回答の入力欄に画像を添えた状態");
  await expect(page.getByRole("button", { name: /^回答をまとめて送る/ })).toHaveCount(0);
  const confirm = page.getByRole("button", { name: "確定" });
  await expect(confirm).toBeVisible();
  await expect(confirm).toHaveCSS("min-height", "44px");
  await confirm.click();

  await expect(page.getByText("回答を受け取りました。", { exact: true })).toBeVisible();
  await expect(page.getByText(/画面の期限はどうしますか\?/)).toBeVisible();
  const sent = page.getByRole("button", { name: "画像 1 / 1" });
  await expect(sent).toBeVisible();
  const sentImage = sent.locator("img");
  await expect
    .poll(() => sentImage.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await expect(options.getByRole("button", { name: "添えた画像 1" })).toHaveCount(0);
  await capture(page, "回答を送ると質問と回答の画像が残り AI が続きを書く");
});

test("（US-016）スマホで「選択肢にない (自由に書く)」から入力欄を開いて答え、質問と回答が会話に残る", async ({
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
        text: "スマホで選択肢にない答えを試す",
        images: [],
        mode: "send",
        clientMessageId: randomUUID(),
      },
    }),
  ).toBeOK();

  await page.goto("/");
  const decisions = page.getByRole("region", { name: "要対応" });
  const row = decisions.getByRole("link").filter({ hasText: "自由記述の期限はどうしますか?" });
  await expect(row).toBeVisible();
  await row.click();
  const options = page.getByRole("group", { name: "Q1" });
  await expect(options).toBeVisible();
  await capture(page, "スマホで質問と選択肢が出る");

  await options.getByRole("button", { name: /選択肢にない \(自由に書く\)/ }).click();
  const input = page.getByRole("textbox", { name: "Q1 に自由に答える" });
  await expect(input).toBeVisible();
  await input.fill("45 分にしたい");
  await capture(page, "選択肢にない自由記述の入力欄を開いて書いた状態");
  await expect(page.getByRole("button", { name: /^回答をまとめて送る/ })).toHaveCount(0);
  await page.getByRole("button", { name: "確定" }).click();

  await expect(page.getByText("回答を受け取りました。", { exact: true })).toBeVisible();
  await expect(page.getByText(/45 分にしたい/).first()).toBeVisible();
  await expect(page.getByText(/自由記述の期限はどうしますか\?/)).toBeVisible();
  await capture(page, "回答を送ると質問と回答が残り AI が続きを書く");
});

test("（US-029）スマホの質問の行は、区切りの無い長い名前と説明でも画面の幅を超えず、横にスクロールしない", async ({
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
          text: "スマホで長い選択肢を見せる",
          images: [],
          mode: "send",
          clientMessageId: randomUUID(),
        },
      }),
    ).toBeOK();

    await page.goto(`/conversations/${conversation.id}`);
    const options = page.getByRole("group", { name: "Q1" });
    await expect(options).toBeVisible();
    const overflow = await options.evaluate((group) => {
      const scroller = group.closest(".phone-chat-scroll")!;
      const overflows = (element: Element) => element.scrollWidth > element.clientWidth;
      const question = group.querySelector("p")!;
      const [choice] = [...group.querySelectorAll("button")];
      const [, name, description] = [...choice!.querySelectorAll("span")];
      const nameRect = name!.getBoundingClientRect();
      const descriptionRect = description!.getBoundingClientRect();
      return {
        question: overflows(question),
        rows: [...group.querySelectorAll("button")].map(overflows),
        scroller: overflows(scroller),
        below: descriptionRect.top >= nameRect.bottom - 1,
        wrapped: descriptionRect.height > 20,
        descriptionOverflow: overflows(description!),
      };
    });
    expect(overflow).toEqual({
      question: false,
      rows: [false, false],
      scroller: false,
      below: true,
      wrapped: true,
      descriptionOverflow: false,
    });
  } finally {
    await request.post(`/api/conversations/${conversation.id}/stop`);
  }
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
  const home = process.env.MANTRA_E2E_HOME;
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
      .getByText("/dev-spec @order-stock.ts を確認して", { exact: true });
    await expect(sent).toBeVisible();
    await capture(page, "送った発言にスキルとファイルパスが残る");
  } finally {
    rmSync(file);
  }
});

test("（US-081）スマホで Markdown の表を開くと、列を揃えた表で出て、画面より広い表は表だけを横に送って読める", async ({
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
});

test("（US-081）スマホの会話で、ツールの実行のまとまりの行をタップすると差分が出て、横に送っても追加行と削除行の背景色が右端まで続く", async ({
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
  const group = page.getByRole("button", { name: "● Edit(reservation.ts)" });
  await expect(group).toBeVisible();
  await capture(page, "会話の差分がまとまりの行に畳まれている状態");
  await group.click();
  const file = page.getByText("reservation.ts", { exact: true });
  await expect(file).toBeVisible();
  await capture(page, "まとまりの行を押して会話の差分が開いた状態");
  const scroller = file.locator("xpath=following-sibling::*");
  await scroller.hover();
  await page.mouse.wheel(1000, 0);
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await capture(page, "会話の差分を右端まで横スクロールした状態");

  const right = await scroller.evaluate((element) => element.getBoundingClientRect().right);
  for (const code of ["getPreviousReservationWindowForCustomer", "getReservationWindow"]) {
    const row = scroller.getByText(code, { exact: true }).locator("xpath=../..");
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
    const pcPrompt = pc.getByRole("textbox", { name: "指示", exact: true });
    await expect(pcPrompt).toBeFocused();
    await pc.keyboard.press("Escape");
    await pc.keyboard.press("Escape");
    await expect(pc.getByRole("textbox", { name: "バッファ" })).toBeFocused();
    await capture(pc, "PC の会話の見出しに会話の設定のボタンも送り先の名前も出ない");
    await pc.keyboard.press("Space");
    await pc.keyboard.press(",");
    const pcDialog = pc.getByRole("dialog", { name: "会話の設定" });
    const pcAgent = pcDialog.getByRole("button", { name: "エージェント" });
    await expect(pcAgent).toBeEnabled();
    await expect(pcAgent).toHaveText(/^Claude Code⌄$/);

    await page.goto(url);
    await page.getByRole("button", { name: "この会話", exact: true }).click();
    await capture(page, "phone の「この会話」メニュー (会話の設定が出ない)");
    await page.getByRole("button", { name: "状況", exact: true }).click();
    await capture(page, "phone の「状況」のシートの末尾に会話の設定が出る");
    await page.getByRole("button", { name: "会話の設定", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "会話の設定" });
    await settings.getByRole("button", { name: "エージェント" }).click();
    await settings
      .getByRole("menu", { name: "エージェントの選択肢" })
      .getByRole("menuitemradio", { name: "Codex", exact: true })
      .click();
    const save = settings.getByRole("button", { name: "切り替える" });
    await capture(page, "phone で Codex を選んだ状態");
    await save.click();
    await expect(pcAgent).toHaveText(/^Codex⌄$/);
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

test("（US-028）スマホの下のタブに一覧・プロジェクト・検索と並んで改善案があり、改善案が 0 件でも押すと改善案の画面が開く", async ({
  page,
}) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "タブ" });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("button")).toHaveCount(5);
  for (const name of ["プロジェクト", "検索", "改善案", "定期タスク"]) {
    const tab = nav.getByRole("button", { name, exact: true });
    await expect(tab).toBeVisible();
    const box = await tab.boundingBox();
    expect(box?.height).toBe(48);
  }
  await capture(page, "下のタブに一覧・プロジェクト・検索・改善案・定期タスクがある");
  await nav.getByRole("button", { name: "改善案", exact: true }).click();
  await expect(page).toHaveURL("/improvements");
  await expect(page.getByRole("heading", { name: "改善案" })).toBeVisible();
  await expect(page.locator("[data-empty-improvements]")).toBeVisible();
  const active = nav.getByRole("button", { name: "改善案", exact: true });
  expect(await active.getAttribute("aria-current")).toBe("page");
  expect(await active.evaluate((element) => getComputedStyle(element).fontWeight)).toBe("700");
  await expect(page.getByRole("button", { name: "戻る", exact: true })).toHaveCount(0);
  await capture(page, "改善案が 0 件でも下のタブから改善案の画面が開く");
});

// AC-UC-019-091 AC-UC-019-093 AC-UC-019-097 AC-UC-019-098 AC-UC-019-099 AC-UC-019-100
weekdayTest(
  "（US-103）毎週の曜日は幅 320px でも 44px 四方以上で画面に収まり、日曜をタップできる",
  async ({ page, openWeeklyDetail }) => {
    const writes = recordScheduleWrites(page);
    await openNewWeeklyTask(page);
    const days = page.getByRole("group", { name: "曜日" });
    await expect(days.getByRole("checkbox")).toHaveCount(7);
    for (const name of ["火曜日", "木曜日"]) await days.getByRole("checkbox", { name }).tap();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await verifyTuesdayToggle(page, "スマホ", "新規");
      const rows = await days.getByRole("checkbox").evaluateAll((inputs) =>
        inputs.map((input) => {
          const { width, height, left, right, top } = input.getBoundingClientRect();
          return { width, height, left, right, top };
        }),
      );
      expect(rows).toHaveLength(7);
      for (const box of rows) {
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
      }
      const firstRow = rows.filter((box) => box.top === rows[0]?.top);
      expect(firstRow).toHaveLength(width === 390 ? 7 : 5);
      expect(rows[5]?.top).toBe(rows[6]?.top);
    }
    const sunday = days.getByRole("checkbox", { name: "日曜日" });
    await days.getByText("日", { exact: true }).tap();
    await expect(sunday).toBeChecked();
    await sunday.tap({ position: { x: 41, y: 41 } });
    await expect(sunday).not.toBeChecked();

    await openWeeklyDetail();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await verifyTuesdayToggle(page, "スマホ", "詳細");
    }
    expect(writes).toEqual([]);
  },
);

test("（US-103）スマホの下のタブに一覧・プロジェクト・検索・改善案と並んで定期タスクがあり、押すと定期タスクの一覧が開き、幅 320px でも 5 つのラベルが折り返さずはみ出さない", async ({
  page,
}) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "タブ" });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("button")).toHaveCount(5);
  const scheduleTab = nav.getByRole("button", { name: "定期タスク", exact: true });
  await expect(scheduleTab).toBeVisible();
  await capture(page, "下のタブに一覧・プロジェクト・検索・改善案と並んで定期タスクがある");
  await scheduleTab.click();
  await expect(page).toHaveURL("/schedule");
  await expect(page.getByRole("heading", { name: "定期タスク", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "状態" })).toBeVisible();
  expect(await scheduleTab.getAttribute("aria-current")).toBe("page");
  expect(await scheduleTab.evaluate((element) => getComputedStyle(element).fontWeight)).toBe("700");
  await expect(page.getByRole("button", { name: "戻る", exact: true })).toHaveCount(0);
  await capture(page, "定期タスクのタブを押すと定期タスクの一覧が開く");
  await page.setViewportSize({ width: 320, height: 844 });
  await expect(nav.getByRole("button")).toHaveCount(5);
  const tabs = await nav.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      const text = Array.from(button.childNodes).find(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
      );
      const range = document.createRange();
      range.selectNodeContents(text ?? button);
      const line = range.getClientRects()[0];
      const style = getComputedStyle(button);
      return {
        label: text?.textContent ?? "",
        whiteSpace: style.whiteSpace,
        fontSize: parseFloat(style.fontSize),
        lineCount: range.getClientRects().length,
        scrollWidth: button.scrollWidth,
        clientWidth: button.clientWidth,
        left: rect.left,
        right: rect.right,
        textLeft: line?.left ?? 0,
        textRight: line?.right ?? 0,
      };
    }),
  );
  expect(
    tabs.map(
      ({
        label,
        whiteSpace,
        lineCount,
        scrollWidth,
        clientWidth,
        left,
        right,
        textLeft,
        textRight,
      }) => ({
        label,
        nowrap: whiteSpace === "nowrap",
        oneLine: lineCount === 1,
        fits: scrollWidth <= clientWidth + 1,
        inside: left >= 0 && right <= 320 && textLeft >= left - 1 && textRight <= right + 1,
      }),
    ),
  ).toEqual([
    { label: "一覧", nowrap: true, oneLine: true, fits: true, inside: true },
    { label: "プロジェクト", nowrap: true, oneLine: true, fits: true, inside: true },
    { label: "検索", nowrap: true, oneLine: true, fits: true, inside: true },
    { label: "改善案", nowrap: true, oneLine: true, fits: true, inside: true },
    { label: "定期タスク", nowrap: true, oneLine: true, fits: true, inside: true },
  ]);
  expect(tabs.every((tab) => tab.fontSize >= 10 && tab.fontSize <= 12)).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await capture(page, "幅 320px でも下のタブの 5 つのラベルが折り返さずはみ出さない");
});

improvementTest(
  "（US-089）スマホで改善案を採用して未反映分をまとめて反映するを押すと、確認なしで反映が始まる",
  async ({ page, longDiffImprovement: improvement }) => {
    await page.goto("/");
    const row = page.getByRole("button", { name: /改善案 \d+ 件/ });
    await expect(row).toBeVisible();
    await capture(page, "一覧のセクションの上に改善案の帯が出る");
    await row.click();
    await expect(page).toHaveURL("/improvements");
    await expect(page.getByText(improvementTitle)).toBeVisible();
    const evidenceButton = page.getByRole("button", { name: /根拠 2 件/ });
    await evidenceButton.scrollIntoViewIfNeeded();
    await capture(
      page,
      "スマホの改善案の変更の背景に反映後の方針と当てはまる場面があり、根拠は閉じている",
    );
    await evidenceButton.tap();
    await expect(evidenceButton).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("索引が無かった").first()).toBeVisible();
    await expect(page.getByText(/会話「在庫の検索/).first()).toBeVisible();
    await capture(page, "根拠をタップすると、教訓の根拠の会話の要点と題名が開く");

    const section = page.locator("section").filter({ hasText: longDiffMarker });
    const longRow = section.locator("div.bg-add", { hasText: longDiffMarker }).first();
    const metrics = await longRow.evaluate((element) => {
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
    await capture(page, "改善案の差分の長い行が画面の幅で折り返して右端まで見える");
    const rows = [
      longRow,
      section.locator("div.bg-del", { hasText: "既存" }).first(),
      section.locator("div.bg-add", { hasText: "置き換えた規則" }).first(),
    ];
    for (const row of rows) {
      const background = await row.evaluate((element) => ({
        right: element.getBoundingClientRect().right,
        color: getComputedStyle(element).backgroundColor,
      }));
      expect(background.color).not.toBe("rgba(0, 0, 0, 0)");
      expect(background.right).toBeGreaterThanOrEqual(metrics.frameRight - 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0);

    await page.getByRole("button", { name: "採用する", exact: true }).click();
    await expect(page.getByRole("button", { name: "採用を取り消す", exact: true })).toBeVisible();
    await capture(page, "改善案を採用すると、未反映分をまとめて反映するを押せる");
    const before = improvement.originHead();
    await page.getByRole("button", { name: "未反映分をまとめて反映する" }).click();
    expect(await page.getByRole("alertdialog").count()).toBe(0);
    await expect(page.locator("[data-apply-done]")).toBeVisible();
    await expect.poll(improvement.originHead).not.toBe(before);
    expect(improvement.originFile("rule.md")).toBe(longDiffRuleChanged.trim());
    await expect(page.locator("[data-empty-improvements]")).toBeVisible();
    await capture(page, "未反映分をまとめて反映するを押すと、確認なしで反映が始まる");
  },
);

improvementTest(
  "（US-089）スマホの改善案の画面は、改善案ごとのカードが PC と同じ枠線と地と角の丸みで、間隔と左右の余白が 12px、長い題と本文も折り返す",
  async ({ page, browser, improvements: _improvements }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /改善案 \d+ 件/ }).click();
    await expect(page).toHaveURL("/improvements");
    const cards = page.locator("[data-improvement-cards] > section");
    await expect(cards).toHaveCount(2);
    await expect(page.getByRole("heading", { level: 2, name: improvementTitle })).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: secondImprovementTitle }),
    ).toBeVisible();
    await expect(cards.nth(0).getByRole("button", { name: /\.md/ })).toHaveCount(2);
    await expect(cards.nth(1).getByRole("button", { name: /\.md/ })).toHaveCount(1);
    const phone = await page.locator("[data-improvement-cards]").evaluate((container) => {
      const viewport = document.querySelector(".phone-viewport")!;
      const list = Array.from(container.querySelectorAll(":scope > section"));
      const rects = list.map((card) => card.getBoundingClientRect());
      const cardStyle = getComputedStyle(list[0]!);
      const containerStyle = getComputedStyle(container);
      const viewportRect = viewport.getBoundingClientRect();
      const probe = document.createElement("div");
      document.body.append(probe);
      const colorOf = (name: string) => {
        probe.style.backgroundColor = `var(${name})`;
        return getComputedStyle(probe).backgroundColor;
      };
      const colors = {
        line: colorOf("--color-line"),
        surface: colorOf("--color-surface"),
        ground: colorOf("--color-ground"),
      };
      probe.remove();
      const wrap = list.map((card) => {
        const heading = card.querySelector("h2")!;
        const body = heading.nextElementSibling!.nextElementSibling!;
        const measure = (element: Element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return {
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            height: rect.height,
            lineHeight: parseFloat(style.lineHeight),
            right: rect.right,
            cardRight: card.getBoundingClientRect().right,
          };
        };
        return { heading: measure(heading), body: measure(body) };
      });
      return {
        borderColor: cardStyle.borderColor,
        backgroundColor: cardStyle.backgroundColor,
        borderRadius: cardStyle.borderRadius,
        containerBackground: containerStyle.backgroundColor,
        viewportBackground: getComputedStyle(viewport).backgroundColor,
        colors,
        gap: rects[1]!.top - rects[0]!.bottom,
        left: rects[0]!.left - viewportRect.left,
        right: viewportRect.right - rects[0]!.right,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        wrap,
      };
    });
    expect(phone.borderColor).toBe(phone.colors.line);
    expect(phone.backgroundColor).toBe(phone.colors.surface);
    expect(phone.borderRadius).toBe("8px");
    expect(phone.containerBackground).toBe(phone.colors.ground);
    expect(phone.viewportBackground).toBe(phone.colors.ground);
    expect(phone.gap).toBe(12);
    expect(phone.left).toBe(12);
    expect(phone.right).toBe(12);
    expect(phone.pageOverflow).toBeLessThanOrEqual(0);
    for (const item of phone.wrap) {
      for (const text of [item.heading, item.body]) {
        expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth + 1);
        expect(text.right).toBeLessThanOrEqual(text.cardRight + 1);
      }
    }
    for (const text of [phone.wrap[1]!.heading, phone.wrap[1]!.body]) {
      expect(text.height).toBeGreaterThan(text.lineHeight * 1.5);
    }
    const origin = new URL(page.url()).origin;
    const pcContext = await browser.newContext({
      ...devices["Desktop Chrome"],
      viewport: { width: 1280, height: 800 },
      hasTouch: false,
      isMobile: false,
    });
    try {
      const pcPage = await pcContext.newPage();
      await pcPage.goto(`${origin}/`);
      await pcPage.getByRole("button", { name: /^改善案/ }).click();
      await expect(pcPage).toHaveURL(/\/improvements$/);
      const pcCard = pcPage.locator("section[data-imp]").first();
      await expect(pcCard).toBeVisible();
      const pc = await pcCard.evaluate((card) => {
        const style = getComputedStyle(card);
        return {
          borderColor: style.borderColor,
          backgroundColor: style.backgroundColor,
          borderRadius: style.borderRadius,
        };
      });
      expect({
        borderColor: phone.borderColor,
        backgroundColor: phone.backgroundColor,
        borderRadius: phone.borderRadius,
      }).toEqual(pc);
    } finally {
      await pcContext.close();
    }
    await cards
      .nth(0)
      .getByRole("button", { name: /rule\.md/ })
      .click();
    await page.locator("[data-improvement-cards]").scrollIntoViewIfNeeded();
    await capture(page, "スマホの改善案の画面に改善案が 2 件、カードで区切られて並ぶ");
  },
);

improvementTest(
  "（US-089）スマホの変更の背景は長い方針と場面と根拠を縦に並べて折り返し、44px 以上のボタンで根拠を開閉できる",
  async ({ page, backgroundImprovement: _improvement }) => {
    await page.goto("/");
    const row = page.getByRole("button", { name: /改善案 \d+ 件/ });
    await expect(row).toBeVisible();
    await row.click();
    await expect(page).toHaveURL("/improvements");
    const card = page.locator("section").filter({ hasText: longBackgroundImprovementTitle });
    await expect(card.getByText(longLessonStatement)).toBeVisible();
    await expect(card.getByText(longLessonAppliesWhen)).toBeVisible();
    await expect(card.getByRole("button", { name: /教訓 2 件目/ })).toHaveCount(0);
    const button = card.getByRole("button", { name: /根拠 1 件/ });
    const box = await button.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
    const vertical = await page.locator(".imp-background").evaluate((element) => {
      const pairs = Array.from(element.querySelectorAll("dl")).flatMap((dl) =>
        Array.from(dl.querySelectorAll("dt")).map((dt) => {
          const dd = dt.nextElementSibling!;
          return dt.getBoundingClientRect().bottom <= dd.getBoundingClientRect().top + 1;
        }),
      );
      const appliesLabel = Array.from(element.querySelectorAll("dt")).find(
        (node) => node.textContent === "当てはまる場面",
      )!;
      const body = appliesLabel.nextElementSibling!;
      return {
        pairs,
        labelColor: getComputedStyle(appliesLabel).color,
        bodyColor: getComputedStyle(body).color,
        labelSize: getComputedStyle(appliesLabel).fontSize,
        labelWeight: getComputedStyle(appliesLabel).fontWeight,
      };
    });
    expect(vertical.pairs.every(Boolean)).toBe(true);
    expect(vertical.labelColor).toBe(vertical.bodyColor);
    expect(vertical.labelSize).toBe("13px");
    expect(vertical.labelWeight).toBe("500");
    await button.tap();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(card.getByText(longEvidenceNote)).toBeVisible();
    await expect(card.getByText("会話「題名なし」")).toBeVisible();
    const metrics = await page.locator(".imp-background").evaluate((element) => {
      const box = element.getBoundingClientRect();
      const statement = element.querySelector("dl dd")!;
      const note = element.querySelector("li p")!;
      const statementRect = statement.getBoundingClientRect();
      const noteRect = note.getBoundingClientRect();
      return {
        overflow: element.scrollWidth - element.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        boxRight: box.right,
        statementHeight: statementRect.height,
        statementLineHeight: parseFloat(getComputedStyle(statement).lineHeight),
        statementRight: statementRect.right,
        statementOverflow: statement.scrollWidth - statement.clientWidth,
        noteHeight: noteRect.height,
        noteLineHeight: parseFloat(getComputedStyle(note).lineHeight),
        noteRight: noteRect.right,
        noteOverflow: note.scrollWidth - note.clientWidth,
      };
    });
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(metrics.pageOverflow).toBeLessThanOrEqual(0);
    expect(metrics.statementHeight).toBeGreaterThan(metrics.statementLineHeight * 1.5);
    expect(metrics.statementRight).toBeLessThanOrEqual(metrics.boxRight + 1);
    expect(metrics.statementOverflow).toBeLessThanOrEqual(1);
    expect(metrics.noteHeight).toBeGreaterThan(metrics.noteLineHeight * 1.5);
    expect(metrics.noteRight).toBeLessThanOrEqual(metrics.boxRight + 1);
    expect(metrics.noteOverflow).toBeLessThanOrEqual(1);
    await button.tap();
    await expect(button).toHaveAttribute("aria-expanded", "false");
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
    await expect(pc.getByText("会話の切り替えを試す", { exact: true }).first()).toBeVisible();
    await pc.getByRole("textbox", { name: "バッファ" }).focus();
    await pc.keyboard.press("Space");
    await pc.keyboard.press(",");
    const pcDialog = pc.getByRole("dialog", { name: "会話の設定" });
    const pcModel = pcDialog.getByRole("button", { name: "モデル" });
    await expect(pcDialog.getByRole("button", { name: "API プロバイダー" })).toHaveText(
      /^デフォルト⌄$/,
    );
    await expect(pcModel).toBeEnabled();

    await page.goto(url);
    await expect(
      page.getByText("Claude Code で会話の前提を整理しました。", { exact: true }).first(),
    ).toBeVisible();
    await capture(page, "スマホで会話を開いた初期表示");
    await page.getByRole("button", { name: "この会話", exact: true }).click();
    await page.getByRole("button", { name: "状況", exact: true }).click();
    await page.getByRole("button", { name: "会話の設定", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "会話の設定" });
    const model = settings.getByRole("button", { name: "モデル" });
    await expect(model).toBeEnabled();
    await model.click();
    await settings
      .getByRole("menu", { name: "モデルの選択肢" })
      .getByRole("menuitemradio", { name: "sonnet", exact: true })
      .click();
    const save = settings.getByRole("button", { name: "切り替える" });
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/conversations/${conversation.id}/agent` &&
        response.request().method() === "PUT",
    );
    await capture(page, "スマホで Claude Code のモデルに sonnet を選んだ状態");
    await save.click();
    expect((await saved).ok()).toBe(true);
    await expect(pcModel).toHaveText(/^sonnet⌄$/);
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
    expect(
      (
        await request.post(`/api/conversations/${conversation.id}/stock`, {
          data: {
            kind: "instruction",
            text: "期限は設定で変えられるようにして",
            quote: { kind: "terminal", mode: "line", text: "期限" },
          },
        })
      ).status(),
    ).toBe(201);

    await page.goto(`/conversations/${conversation.id}`);

    const band = page.getByRole("button", { name: "スレッド 1 件。スレッドの一覧を開く" });
    await expect(band).toBeVisible();
    await expect(
      page.getByRole("button", { name: "ストック 1 件。ストックの一覧を開く" }),
    ).toBeVisible();
    await capture(page, "入力欄の上にスレッドとストックの帯が出た会話の画面");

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

test("（US-093）スマホのマージ承認の会話の画面で「マージ」ボタンを押すと、確認なしで会話がマージされる", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const projectId = "e2e-merge-phone";
  const conversationId = ulid();
  const title = "注文 CSV の文字化けを直す";
  seedMergeApprovalConversation(home, {
    projectId,
    projectName: "merge-phone",
    conversationId,
    title,
    issues: [519],
  });
  try {
    await page.goto(`/conversations/${conversationId}`);
    const button = page.getByRole("button", { name: "マージ", exact: true });
    await expect(button).toBeVisible();
    await expect(page.getByRole("button", { name: "PRマージ", exact: true })).toBeVisible();
    await capture(page, "マージ承認の会話の画面にマージと PRマージのボタンが出た状態");

    await button.click();
    await expect(button).toHaveCount(0);
    await capture(page, "マージを押したあと、マージのボタンが消えた状態");
    await page.goto("/");
    const done = page.getByRole("region", { name: "完了" });
    await expect(done.getByRole("link", { name: new RegExp(title) })).toBeVisible();
    await capture(page, "マージが済み、一覧の完了のセクションにカードが出た状態");
  } finally {
    cleanupMergeApprovalConversation(home, projectId, conversationId);
  }
});

test("（US-028）スマホの一覧で、マージ承認と完了のセクションの見出しをタップして開閉でき、完了の残りを広げて会話を開ける", async ({
  page,
}) => {
  const home = realpathSync(process.env.MANTRA_E2E_HOME!);
  const projectId = "e2e-phone-sections";
  const conversationId = ulid();
  const title = "注文 CSV の文字化けを直す";
  const { projectPath } = seedMergeApprovalConversation(home, {
    projectId,
    projectName: "phone-sections",
    conversationId,
    title,
  });
  const now = Date.now();
  const closed = Array.from({ length: 3 }, (_, index) => ({
    id: ulid(),
    title: `終了した会話 ${String(index + 1).padStart(2, "0")}`,
    closedAt: now - index * 1000,
  }));
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    const insert = db.prepare(
      "INSERT INTO conversations (id, project_id, kind, title, cwd, run_state, stage, stage_changed_at, stage_manual, last_seq, last_read_seq, last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 'done', ?, 1, 0, 0, ?)",
    );
    for (const chat of closed) {
      insert.run(chat.id, projectId, chat.title, projectPath, chat.closedAt, chat.closedAt);
    }
  } finally {
    db.close();
  }
  const cleanup = () => {
    const closing = new Database(databasePath(home), { fileMustExist: true });
    try {
      closing.pragma("foreign_keys = ON");
      closing.prepare("DELETE FROM conversations WHERE project_id = ?").run(projectId);
    } finally {
      closing.close();
    }
    cleanupMergeApprovalConversation(home, projectId, conversationId);
  };
  try {
    await page.goto("/");
    const merge = page.getByRole("region", { name: "マージ承認" });
    const done = page.getByRole("region", { name: "完了" });
    await expect(merge.getByRole("link", { name: new RegExp(title) })).toBeVisible();
    await expect(done.getByRole("link").filter({ hasText: /^終了した会話 01/ })).toBeVisible();
    await capture(page, "一覧にマージ承認と完了のセクションが並ぶ");

    const mergeButton = merge.getByRole("button", { name: /^マージ承認 / });
    await mergeButton.click();
    await expect(mergeButton).toHaveAttribute("aria-expanded", "false");
    await expect(merge.getByRole("link", { name: new RegExp(title) })).toBeHidden();
    await mergeButton.click();
    await expect(mergeButton).toHaveAttribute("aria-expanded", "true");
    await expect(merge.getByRole("link", { name: new RegExp(title) })).toBeVisible();

    const doneButton = done.getByRole("button", { name: /^完了 / });
    await doneButton.click();
    await expect(doneButton).toHaveAttribute("aria-expanded", "false");
    await expect(done.getByRole("link").filter({ hasText: /^終了した会話 01/ })).toBeHidden();
    await capture(page, "完了の見出しをタップして完了のセクションを畳んだ状態");
    await doneButton.click();
    await expect(doneButton).toHaveAttribute("aria-expanded", "true");
    await expect(done.getByRole("link").filter({ hasText: /^終了した会話 01/ })).toBeVisible();

    const oldest = done.getByRole("link").filter({ hasText: /^終了した会話 03/ });
    await expect(oldest).toBeHidden();
    await done.getByRole("button", { name: /ほか \d+ 件を表示する/ }).click();
    await expect(oldest).toBeVisible();
    await capture(page, "ほか n 件を表示するを押して完了の残りを広げた状態");

    await oldest.click();
    await expect(page).toHaveURL(`/conversations/${closed[2]!.id}`);
    await expect(page.getByRole("heading", { name: "終了した会話 03", exact: true })).toBeVisible();
    await capture(page, "残りを広げて開いた終了した会話の画面");
  } finally {
    cleanup();
  }
});

test("（US-081）スマホの会話で、入れ子のリストの画像の並びは項目の文の頭にそろう", async ({
  page,
  request,
}) => {
  const home = realpathSync(process.env.MANTRA_E2E_HOME!);
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  const image = join(home, "markdown-image", "shot.png");
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES(?,1,'assistant_text',?,?)",
    ).run(
      conversation.id,
      JSON.stringify({
        text: `- 親の項目\n  - [リンク](https://example.com/) と ![画像](${image})\n    - [深いリンク](https://example.com/2) と ![深い画像](${image})`,
        parent_tool_use_id: null,
      }),
      Date.now(),
    );
    db.prepare("UPDATE conversations SET last_seq = 1, last_read_seq = 1 WHERE id = ?").run(
      conversation.id,
    );
  } finally {
    db.close();
  }
  try {
    await page.goto(`/conversations/${conversation.id}`);
    await expect(page.getByRole("link", { name: "リンク", exact: true })).toBeVisible();
    const measured = await page.evaluate(() => {
      const linkLeft = (text: string) =>
        [...document.querySelectorAll<HTMLElement>('[role="link"]')]
          .find((node) => node.textContent === text)!
          .getBoundingClientRect().left;
      const strips = [...document.querySelectorAll<HTMLElement>('[aria-label="画像の並び"]')];
      return {
        links: [linkLeft("リンク"), linkLeft("深いリンク")],
        strips: strips.map((strip) => strip.getBoundingClientRect().left),
      };
    });
    expect(measured.strips).toHaveLength(2);
    for (const [index, left] of measured.links.entries())
      expect(Math.abs(measured.strips[index]! - left)).toBeLessThanOrEqual(1);
    await capture(page, "入れ子のリストの画像の並びがリンクと同じ字下げで並ぶ");
  } finally {
    await request.delete(`/api/conversations/${conversation.id}`);
  }
});

test("（US-014）スマホの会話の画面でも、スクロールする場所にスクロールバーが出ない", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(created).toBeOK();
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.transaction(() => {
      const insert = db.prepare(
        "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES(?,?,?,?,?)",
      );
      for (let index = 0; index < 60; index += 1)
        insert.run(
          conversation.id,
          index + 1,
          "assistant_text",
          JSON.stringify({ text: `スマホの行 ${index + 1}`, parent_tool_use_id: null }),
          Date.now() + index,
        );
      db.prepare("UPDATE conversations SET last_seq = 60, last_read_seq = 60 WHERE id = ?").run(
        conversation.id,
      );
    })();
  } finally {
    db.close();
  }
  try {
    await page.goto(`/conversations/${conversation.id}`);
    await expect(page.getByText("スマホの行 60", { exact: true })).toBeVisible();
    const report = await page.evaluate(() => {
      const border = (style: CSSStyleDeclaration, side: string) =>
        Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0;
      const nodes = [document.body, ...document.body.querySelectorAll<HTMLElement>("*")];
      const scrollbars = nodes.flatMap((node) => {
        const style = getComputedStyle(node);
        const scrollable =
          /(auto|scroll)/.test(style.overflowX) || /(auto|scroll)/.test(style.overflowY);
        if (!scrollable) return [];
        const width =
          node.offsetWidth - node.clientWidth - border(style, "left") - border(style, "right");
        const height =
          node.offsetHeight - node.clientHeight - border(style, "top") - border(style, "bottom");
        if (width === 0 && height === 0) return [];
        return [{ className: node.getAttribute("class") ?? "", width, height }];
      });
      const scroller = document.querySelector<HTMLElement>("main");
      return {
        scrollbars,
        overflow: scroller ? scroller.scrollHeight > scroller.clientHeight + 1 : false,
        scrollerScrollbar: scroller ? scroller.offsetHeight - scroller.clientHeight : null,
      };
    });

    expect({
      scrollbars: report.scrollbars,
      overflow: report.overflow,
      scrollerScrollbar: report.scrollerScrollbar,
    }).toEqual({ scrollbars: [], overflow: true, scrollerScrollbar: 0 });
  } finally {
    await request.delete(`/api/conversations/${conversation.id}`);
  }
});

test("（US-016）スマホで選択肢の画像をビューアに開くと、長い説明のキャプションが折り返して画面の高さの 3 割を超えず、20 枚の選択肢の画像は画像 20 / 20 まで切り替えられる", async ({
  page,
  request,
}) => {
  const home = realpathSync(process.env.MANTRA_E2E_HOME!);
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  const image = join(home, "markdown-image", "shot.png");
  const description = "あ".repeat(500);
  const twenty = Array.from({ length: 20 }, () => image);
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES(?,1,'question',?,?)",
    ).run(
      conversation.id,
      JSON.stringify({
        request_id: "q-images",
        source: "ask_developer",
        questions: [
          {
            question: "在庫を戻す方法は?",
            header: "方法",
            multi_select: false,
            images: [image],
            options: [
              { label: "長い説明", description, recommended: true, images: [image] },
              { label: "短い説明", description: "短く戻す", images: [image] },
            ],
          },
          {
            question: "20 枚の画像",
            header: "画像",
            multi_select: false,
            options: [
              { label: "最初", description: "最初の選択肢", images: twenty.slice(0, 10) },
              { label: "次", description: "次の選択肢", images: twenty.slice(10) },
            ],
          },
        ],
      }),
      Date.now(),
    );
    db.prepare(
      "UPDATE conversations SET last_seq = 1, last_read_seq = 1, run_state = 'waiting_answer' WHERE id = ?",
    ).run(conversation.id);
  } finally {
    db.close();
  }
  try {
    await page.goto(`/conversations/${conversation.id}`);
    const first = page.getByRole("group", { name: "Q1" });
    await expect(first.getByRole("button", { name: "案 A の画像 1 / 1" })).toBeVisible();
    await first.getByRole("button", { name: "案 A の画像 1 / 1" }).click();
    const viewer = page.getByRole("dialog", { name: "画像のビューア" });
    await expect(viewer.getByRole("heading")).toHaveText("画像 1 / 2");
    const caption = await viewer.evaluate((root) => {
      const paragraph = root.querySelector<HTMLElement>("p");
      if (!paragraph) return null;
      const rect = paragraph.getBoundingClientRect();
      return {
        textLength: paragraph.textContent?.length ?? 0,
        height: rect.height,
        width: rect.width,
        wrapped: rect.height > 20,
        horizontalOverflow: paragraph.scrollWidth - paragraph.clientWidth,
        viewportWidth: window.innerWidth,
        screenHeight: window.innerHeight,
      };
    });
    expect({
      textLength: caption?.textLength,
      wrapped: caption?.wrapped,
      withinWidth: caption ? caption.width <= caption.viewportWidth : false,
      withinHeight: caption ? caption.height <= Math.floor(caption.screenHeight * 0.3) + 1 : false,
      horizontalOverflow: caption?.horizontalOverflow,
    }).toEqual({
      textLength: 500,
      wrapped: true,
      withinWidth: true,
      withinHeight: true,
      horizontalOverflow: 0,
    });
    const firstCaption = await viewer.locator("p").textContent();
    await viewer.getByRole("button", { name: "次の画像" }).click();
    await expect(viewer.getByRole("heading")).toHaveText("画像 2 / 2");
    expect(await viewer.locator("p").textContent()).not.toBe(firstCaption);
    await viewer.getByRole("button", { name: "前の画像" }).click();
    await expect(viewer.getByRole("heading")).toHaveText("画像 1 / 2");
    await viewer.getByRole("button", { name: "閉じる" }).click();
    await expect(viewer).toHaveCount(0);

    await first.getByRole("button", { name: "質問の画像 1 / 1" }).click();
    const questionViewer = page.getByRole("dialog", { name: "画像のビューア" });
    await expect(questionViewer.getByRole("heading")).toHaveText("画像 1 / 1");
    expect(await questionViewer.locator("p").count()).toBe(0);
    await questionViewer.getByRole("button", { name: "閉じる" }).click();
    await expect(questionViewer).toHaveCount(0);

    const second = page.getByRole("group", { name: "Q2" });
    await expect(second.getByRole("button", { name: "案 A の画像 1 / 10" })).toBeVisible();
    await second.getByRole("button", { name: "案 A の画像 1 / 10" }).click();
    const twentyViewer = page.getByRole("dialog", { name: "画像のビューア" });
    await expect(twentyViewer.getByRole("heading")).toHaveText("画像 1 / 20");
    for (let index = 0; index < 19; index += 1)
      await twentyViewer.getByRole("button", { name: "次の画像" }).click();
    await expect(twentyViewer.getByRole("heading")).toHaveText("画像 20 / 20");
    await twentyViewer.getByRole("button", { name: "閉じる" }).click();
  } finally {
    await request.delete(`/api/conversations/${conversation.id}`);
  }
});
