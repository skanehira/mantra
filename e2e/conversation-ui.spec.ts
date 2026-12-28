import { expect, test, type Locator } from "@playwright/test";
import type { Event, Snapshot } from "../src/front/lib/conversation/types";
import type { StockItem } from "../src/shared/stock";
import { capture } from "./evidence";
import { forwardInboxSubscription } from "./fixture-socket";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("質問の選択肢は枠のない行として出て、カーソルの行に sel の地と「›」が付き、ストックの送るボタンは横に並ぶ", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  const now = Date.now();
  const snapshot: Snapshot = {
    conversation: {
      id: "c1",
      projectId: "p1",
      projectName: "shop-api",
      kind: "chat",
      apiProvider: null,
      agent: "claude",
      parentConversationId: null,
      title: "在庫の戻し方",
      cwd: "/fixture/shop-api",
      worktree: null,
      runState: "waiting_answer",
      stopReason: null,
      resetsAt: null,
      lastSeq: 2,
      lastReadSeq: 2,
      lastPosition: null,
      closedAt: null,
    },
    draft: null,
    queue: [],
    pendingAnswers: null,
    pendingPermission: null,
    backgroundWait: null,
  };
  const events: Event[] = [
    {
      seq: 1,
      createdAt: now - 60_000,
      type: "assistant_text",
      payload: { text: "確認したいことがあります。", parent_tool_use_id: null },
    },
    {
      seq: 2,
      createdAt: now - 30_000,
      type: "question",
      payload: {
        request_id: "q1",
        questions: [
          {
            question: "在庫を戻す方法は?",
            header: "方法",
            multi_select: false,
            options: [
              { label: "定期処理", description: "1分ごと" },
              { label: "次の処理", description: "必要なとき" },
            ],
          },
        ],
      },
    },
  ];
  const quote: StockItem["quote"] = {
    kind: "conversation",
    mode: "line",
    text: "確認したいことがあります。",
    start: { seq: 1, line: 0, col: 0 },
    end: { seq: 1, line: 0, col: 13 },
  };
  const stocked = (id: string, kind: StockItem["kind"], text: string): StockItem => ({
    id,
    conversationId: "c1",
    images: [],
    kind,
    text,
    quote,
    state: "stocked",
    stale: false,
    sentAt: null,
    sentSeq: null,
    thread: null,
  });
  const stock = [
    stocked("s1", "question", "定期処理で足りる?"),
    stocked("s2", "instruction", "次の処理で戻す"),
  ];
  await page.routeWebSocket("**/ws", forwardInboxSubscription);
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/conversations/c1/stock") return route.fulfill({ json: { items: stock } });
      if (path === "/api/conversations/c1/threads") return route.fulfill({ json: { threads: [] } });
      if (path === "/api/workspaces")
        return route.fulfill({
          json: {
            workspaces: [{ id: "01J0000000000000000000000W", name: "仕事", projectIds: ["p1"] }],
          },
        });
      if (path === "/api/workspaces/01J0000000000000000000000W/contains")
        return route.fulfill({ json: { included: true } });
      if (
        path === "/api/me" ||
        path === "/api/health" ||
        path === "/api/settings" ||
        path === "/api/improvements" ||
        path === "/api/inbox"
      )
        return route.continue();
      if (path === "/api/projects")
        return route.fulfill({
          json: {
            projects: [{ id: "p1", name: "shop-api", conversations: [] }],
          },
        });
      if (path === "/api/conversations/c1/read") return route.fulfill({ status: 204 });
      if (path === "/api/conversations/c1/events")
        return route.fulfill({ json: { events, lastSeq: 2, hasMore: false } });
      if (path === "/api/conversations/c1/draft")
        return route.fulfill({ json: { draft: null, applied: true } });
      if (path === "/api/conversations/c1/commands")
        return route.fulfill({ json: { commands: [], loading: false } });
      if (path === "/api/conversations/c1") return route.fulfill({ json: snapshot });
      if (path === "/api/usage/windows") return route.fulfill({ json: { windows: null } });
      if (path === "/api/notifications") return route.fulfill({ json: { notifications: [] } });
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: "fixture対象外です" } },
      });
    },
  );
  const style = (locator: Locator) =>
    locator.evaluate((element) => {
      const color = (name: string) => {
        const probe = document.createElement("span");
        probe.style.color = `var(--color-${name})`;
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      const computed = getComputedStyle(element);
      const before = getComputedStyle(element, "::before");
      return {
        selBackground: computed.backgroundColor === color("sel"),
        accentOutline:
          computed.outlineStyle === "solid" &&
          computed.outlineWidth === "2px" &&
          computed.outlineColor === color("accent"),
        arrow: before.content,
      };
    });

  await page.goto("/conversations/c1");
  const conversation = page.getByRole("region", { name: "在庫の戻し方", exact: true });
  await expect(conversation.locator(".cm-menu-button")).toHaveCount(0);
  await conversation.locator(".cm-content").focus();
  await page.keyboard.press("/");
  await page.keyboard.type("定期処理");
  await page.keyboard.press("Enter");
  const choice = conversation.locator(".cm-line.cm-activeLine");
  await expect(choice).toHaveText(/^1\.\s+A\. 定期処理\s+1分ごと$/);
  await expect(choice).toHaveClass(/cm-menu-plain-cursor/);
  const plainStyle = await style(choice);
  expect({
    selBackground: plainStyle.selBackground,
    accentOutline: plainStyle.accentOutline,
    arrow: plainStyle.arrow.includes("›"),
  }).toEqual({ selBackground: true, accentOutline: false, arrow: true });
  await capture(page, "質問の選択肢の行の並び");

  await page.keyboard.press("Space");
  await page.keyboard.press("l");
  const stockWindow = page.getByRole("region", { name: "ストック: 在庫の戻し方", exact: true });
  const buttons = stockWindow.locator('[role="option"][data-kind="menu"]');
  await expect(buttons).toHaveCount(5);
  const selected = stockWindow.locator('[role="option"][aria-selected="true"]');
  const onButton = stockWindow.locator('[role="option"][data-kind="menu"][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  while ((await onButton.count()) === 0) {
    const before = (await selected.textContent()) ?? "";
    await page.keyboard.press("j");
    await expect(selected).not.toHaveText(before);
  }
  await page.keyboard.press("l");
  await expect(onButton).toHaveText(/^2\s+質問だけ送る/);
  expect([await style(buttons.nth(1)), await style(buttons.nth(0))]).toEqual([
    { selBackground: true, accentOutline: true, arrow: "none" },
    { selBackground: false, accentOutline: false, arrow: "none" },
  ]);
  await capture(page, "ストックの送るボタンの並び");
  expect(errors).toEqual([]);
});

test("500 字の説明の選択肢は名前の下の段で折り返し、横スクロールが出ない", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  const now = Date.now();
  const description = "あ".repeat(500);
  const snapshot: Snapshot = {
    conversation: {
      id: "c1",
      projectId: "p1",
      projectName: "shop-api",
      kind: "chat",
      apiProvider: null,
      agent: "claude",
      parentConversationId: null,
      title: "在庫の戻し方",
      cwd: "/fixture/shop-api",
      worktree: null,
      runState: "waiting_answer",
      stopReason: null,
      resetsAt: null,
      lastSeq: 2,
      lastReadSeq: 2,
      lastPosition: null,
      closedAt: null,
    },
    draft: null,
    queue: [],
    pendingAnswers: null,
    pendingPermission: null,
    backgroundWait: null,
  };
  const events: Event[] = [
    {
      seq: 1,
      createdAt: now - 60_000,
      type: "assistant_text",
      payload: { text: "確認したいことがあります。", parent_tool_use_id: null },
    },
    {
      seq: 2,
      createdAt: now - 30_000,
      type: "question",
      payload: {
        request_id: "q1",
        questions: [
          {
            question: "在庫を戻す方法は?",
            header: "方法",
            multi_select: false,
            options: [{ label: "長い説明", description, recommended: true }],
          },
        ],
      },
    },
  ];
  await page.routeWebSocket("**/ws", forwardInboxSubscription);
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/conversations/c1/stock") return route.fulfill({ json: { items: [] } });
      if (path === "/api/conversations/c1/threads") return route.fulfill({ json: { threads: [] } });
      if (path === "/api/workspaces")
        return route.fulfill({
          json: {
            workspaces: [{ id: "01J0000000000000000000000W", name: "仕事", projectIds: ["p1"] }],
          },
        });
      if (path === "/api/workspaces/01J0000000000000000000000W/contains")
        return route.fulfill({ json: { included: true } });
      if (
        path === "/api/me" ||
        path === "/api/health" ||
        path === "/api/settings" ||
        path === "/api/improvements" ||
        path === "/api/inbox"
      )
        return route.continue();
      if (path === "/api/projects")
        return route.fulfill({
          json: { projects: [{ id: "p1", name: "shop-api", conversations: [] }] },
        });
      if (path === "/api/conversations/c1/read") return route.fulfill({ status: 204 });
      if (path === "/api/conversations/c1/events")
        return route.fulfill({ json: { events, lastSeq: 2, hasMore: false } });
      if (path === "/api/conversations/c1/draft")
        return route.fulfill({ json: { draft: null, applied: true } });
      if (path === "/api/conversations/c1/commands")
        return route.fulfill({ json: { commands: [], loading: false } });
      if (path === "/api/conversations/c1") return route.fulfill({ json: snapshot });
      if (path === "/api/usage/windows") return route.fulfill({ json: { windows: null } });
      if (path === "/api/notifications") return route.fulfill({ json: { notifications: [] } });
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: "fixture対象外です" } },
      });
    },
  );

  await page.goto("/conversations/c1");
  const conversation = page.getByRole("region", { name: "在庫の戻し方", exact: true });
  await expect(conversation.getByText("A. 長い説明").first()).toBeVisible();
  const layout = await conversation.evaluate((root) => {
    const row = [...root.querySelectorAll<HTMLElement>(".cm-line")].find((line) =>
      line.textContent?.includes("長い説明"),
    )!;
    const name = [...row.querySelectorAll<HTMLElement>("span")].find((span) =>
      span.textContent?.includes("A. 長い説明"),
    )!;
    const description = row.querySelector<HTMLElement>(".cm-menu-plain-description")!;
    const style = getComputedStyle(description);
    const nameRect = name.getBoundingClientRect();
    const descriptionRect = description.getBoundingClientRect();
    const scroller = root.querySelector<HTMLElement>(".cm-scroller")!;
    return {
      below: descriptionRect.top >= nameRect.bottom - 1,
      wrapped: descriptionRect.height > 20,
      descriptionWidth: descriptionRect.width,
      indent: Math.abs(descriptionRect.left + parseFloat(style.paddingLeft) - nameRect.left),
      horizontalOverflow: scroller.scrollWidth - scroller.clientWidth,
    };
  });
  expect({
    below: layout.below,
    wrapped: layout.wrapped,
    withinMaxWidth: layout.descriptionWidth <= 46 * 16 + 1,
    aligned: layout.indent <= 4,
    horizontalOverflow: layout.horizontalOverflow,
  }).toEqual({
    below: true,
    wrapped: true,
    withinMaxWidth: true,
    aligned: true,
    horizontalOverflow: 0,
  });
  await capture(page, "500 字の説明の選択肢が名前の下の段で折り返した状態");
  expect(errors).toEqual([]);
});

test("（US-016）選択肢の画像をモーダルに開くと、長い説明のキャプションが折り返して地の高さの 3 割を超えず、20 枚の選択肢の画像は画像 20 / 20 まで切り替えられる", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  const now = Date.now();
  const description = "あ".repeat(500);
  const twenty = Array.from({ length: 20 }, (_, index) => `/tmp/question-${index}.png`);
  const snapshot: Snapshot = {
    conversation: {
      id: "c1",
      projectId: "p1",
      projectName: "shop-api",
      kind: "chat",
      apiProvider: null,
      agent: "claude",
      parentConversationId: null,
      title: "在庫の戻し方",
      cwd: "/fixture/shop-api",
      worktree: null,
      runState: "waiting_answer",
      stopReason: null,
      resetsAt: null,
      lastSeq: 2,
      lastReadSeq: 2,
      lastPosition: null,
      closedAt: null,
    },
    draft: null,
    queue: [],
    pendingAnswers: null,
    pendingPermission: null,
    backgroundWait: null,
  };
  const events: Event[] = [
    {
      seq: 1,
      createdAt: now - 60_000,
      type: "assistant_text",
      payload: { text: "確認したいことがあります。", parent_tool_use_id: null },
    },
    {
      seq: 2,
      createdAt: now - 30_000,
      type: "question",
      payload: {
        request_id: "q1",
        source: "ask_developer",
        questions: [
          {
            question: "在庫を戻す方法は?",
            header: "方法",
            multi_select: false,
            images: ["/tmp/question-main.png"],
            options: [
              {
                label: "長い説明",
                description,
                recommended: true,
                images: ["/tmp/question-long.png"],
              },
              { label: "短い説明", description: "短く戻す", images: ["/tmp/question-short.png"] },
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
      },
    },
  ];
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.routeWebSocket("**/ws", forwardInboxSubscription);
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/local-images")
        return route.fulfill({ contentType: "image/png", body: png });
      if (path === "/api/conversations/c1/stock") return route.fulfill({ json: { items: [] } });
      if (path === "/api/conversations/c1/threads") return route.fulfill({ json: { threads: [] } });
      if (path === "/api/workspaces")
        return route.fulfill({
          json: {
            workspaces: [{ id: "01J0000000000000000000000W", name: "仕事", projectIds: ["p1"] }],
          },
        });
      if (path === "/api/workspaces/01J0000000000000000000000W/contains")
        return route.fulfill({ json: { included: true } });
      if (
        path === "/api/me" ||
        path === "/api/health" ||
        path === "/api/settings" ||
        path === "/api/improvements" ||
        path === "/api/inbox"
      )
        return route.continue();
      if (path === "/api/projects")
        return route.fulfill({
          json: { projects: [{ id: "p1", name: "shop-api", conversations: [] }] },
        });
      if (path === "/api/conversations/c1/read") return route.fulfill({ status: 204 });
      if (path === "/api/conversations/c1/events")
        return route.fulfill({ json: { events, lastSeq: 2, hasMore: false } });
      if (path === "/api/conversations/c1/draft")
        return route.fulfill({ json: { draft: null, applied: true } });
      if (path === "/api/conversations/c1/commands")
        return route.fulfill({ json: { commands: [], loading: false } });
      if (path === "/api/conversations/c1") return route.fulfill({ json: snapshot });
      if (path === "/api/usage/windows") return route.fulfill({ json: { windows: null } });
      if (path === "/api/notifications") return route.fulfill({ json: { notifications: [] } });
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: "fixture対象外です" } },
      });
    },
  );

  await page.goto("/conversations/c1");
  const conversation = page.getByRole("region", { name: "在庫の戻し方", exact: true });
  await expect(conversation.getByText("Q1. 在庫を戻す方法は?")).toBeVisible();
  const optionRows = conversation.locator(".cm-question-images-option");
  const longRow = optionRows.first();
  const longImage = longRow.locator(".cm-question-image-frame img");
  await expect
    .poll(() => longImage.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
  const longFrame = longRow.locator(".cm-question-image-frame");
  await longFrame.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(longFrame).toBeInViewport();
  await longFrame.dblclick();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("画像 1 / 2");
  const caption = await dialog.evaluate((root) => {
    const paragraphs = [...root.querySelectorAll<HTMLElement>("p")];
    const longest = paragraphs.reduce((best, current) =>
      (current.textContent?.length ?? 0) > (best.textContent?.length ?? 0) ? current : best,
    );
    const rect = longest.getBoundingClientRect();
    return {
      textLength: longest.textContent?.length ?? 0,
      height: rect.height,
      width: rect.width,
      wrapped: rect.height > 20,
      horizontalOverflow: longest.scrollWidth - longest.clientWidth,
      groundHeight: root.clientHeight,
    };
  });
  expect({
    textLength: caption.textLength,
    wrapped: caption.wrapped,
    withinMaxWidth: caption.width <= 48 * 16 + 1,
    withinHeight: caption.height <= Math.floor(caption.groundHeight * 0.3) + 1,
    horizontalOverflow: caption.horizontalOverflow,
  }).toEqual({
    textLength: 500,
    wrapped: true,
    withinMaxWidth: true,
    withinHeight: true,
    horizontalOverflow: 0,
  });
  await page.keyboard.press("Control+l");
  await expect(dialog).toHaveAccessibleName("画像 2 / 2");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const questionFrame = conversation
    .locator(".cm-question-images-question .cm-question-image-frame")
    .first();
  await questionFrame.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(questionFrame).toBeInViewport();
  await questionFrame.dblclick();
  const questionDialog = page.getByRole("dialog");
  await expect(questionDialog).toHaveAccessibleName("画像 1 / 1");
  const questionLongest = await questionDialog.evaluate((root) =>
    Math.max(
      ...[...root.querySelectorAll("p")].map((paragraph) => paragraph.textContent?.length ?? 0),
    ),
  );
  expect(questionLongest).toBeLessThan(20);
  await page.keyboard.press("Escape");
  await expect(questionDialog).toHaveCount(0);

  await conversation.locator(".cm-scroller").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(conversation.getByText("Q2. 20 枚の画像")).toBeVisible();
  await expect
    .poll(async () =>
      (
        await optionRows.evaluateAll((elements) =>
          elements.map((element) => element.querySelectorAll(".cm-question-image-frame").length),
        )
      ).some((count) => count === 10),
    )
    .toBe(true);
  const frameCounts = await optionRows.evaluateAll((elements) =>
    elements.map((element) => element.querySelectorAll(".cm-question-image-frame").length),
  );
  const twentyRow = optionRows.nth(frameCounts.findIndex((count) => count === 10));
  const twentyImage = twentyRow.locator(".cm-question-image-frame img").first();
  await expect
    .poll(() => twentyImage.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
  const twentyFrame = twentyRow.locator(".cm-question-image-frame").first();
  await twentyFrame.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(twentyFrame).toBeInViewport();
  await twentyFrame.dblclick();
  const twentyDialog = page.getByRole("dialog");
  await expect(twentyDialog).toHaveAccessibleName("画像 1 / 20");
  for (let index = 0; index < 19; index += 1) await page.keyboard.press("Control+l");
  await expect(twentyDialog).toHaveAccessibleName("画像 20 / 20");
  await page.keyboard.press("Escape");
  await expect(twentyDialog).toHaveCount(0);
  expect(errors).toEqual([]);
});
