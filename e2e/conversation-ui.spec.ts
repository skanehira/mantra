import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Event, Snapshot } from "../src/front/lib/conversation/types";
import type { StockItem } from "../src/shared/stock";
import { capture } from "./evidence";
import { forwardInboxSubscription } from "./fixture-socket";

test.use({
  viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 },
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
});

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
          json: {
            urgent: [],
            projects: [
              {
                id: "p1",
                name: "shop-api",
                colorIndex: 0,
                counts: { decision: 0, instruction: 0, working: 0 },
                conversationTotal: 0,
                conversations: [],
                terminals: [],
              },
            ],
            homeTerminals: [],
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

const svgImage = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#2f6fdf"/></svg>`;

const conversationSnapshot = (overrides: Record<string, unknown> = {}) => {
  return {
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
      ...overrides,
    },
    draft: null,
    queue: [],
    pendingAnswers: null,
    pendingPermission: null,
    backgroundWait: null,
  };
};

async function mockConversationApi(
  page: Page,
  options: {
    snapshot?: Record<string, unknown>;
    events: unknown[];
    stock?: unknown[];
    threads?: unknown[];
    images?: string;
    threadSnapshot?: Record<string, unknown>;
    threadEvents?: unknown[];
  },
) {
  await page.routeWebSocket("**/ws", forwardInboxSubscription);
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/conversations/c1/stock")
        return route.fulfill({ json: { items: options.stock ?? [] } });
      if (path === "/api/conversations/c1/threads")
        return route.fulfill({ json: { threads: options.threads ?? [] } });
      if (path.startsWith("/api/conversations/c1/images/"))
        return route.fulfill({
          contentType: "image/svg+xml",
          body: options.images ?? svgImage(1200, 800),
        });
      if (path === "/api/conversations/c1/files/image")
        return route.fulfill({
          contentType: "image/svg+xml",
          body: options.images ?? svgImage(1200, 800),
        });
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
            urgent: [],
            projects: [
              {
                id: "p1",
                name: "shop-api",
                colorIndex: 0,
                counts: { decision: 0, instruction: 0, working: 0 },
                conversationTotal: 0,
                conversations: [],
                terminals: [],
              },
            ],
            homeTerminals: [],
          },
        });
      if (path === "/api/conversations/c1/read") return route.fulfill({ status: 204 });
      if (path === "/api/conversations/c1/events")
        return route.fulfill({
          json: { events: options.events, lastSeq: options.events.length, hasMore: false },
        });
      if (path === "/api/conversations/c1/draft")
        return route.fulfill({ json: { draft: null, applied: true } });
      if (path === "/api/conversations/c1/commands")
        return route.fulfill({ json: { commands: [], loading: false } });
      if (path === "/api/conversations/c1")
        return route.fulfill({ json: options.snapshot ?? conversationSnapshot() });
      if (path === "/api/conversations/t1/stock") return route.fulfill({ json: { items: [] } });
      if (path === "/api/conversations/t1/threads") return route.fulfill({ json: { threads: [] } });
      if (path === "/api/conversations/t1/read") return route.fulfill({ status: 204 });
      if (path === "/api/conversations/t1/events")
        return route.fulfill({
          json: {
            events: options.threadEvents ?? [],
            lastSeq: (options.threadEvents ?? []).length,
            hasMore: false,
          },
        });
      if (path === "/api/conversations/t1/draft")
        return route.fulfill({ json: { draft: null, applied: true } });
      if (path === "/api/conversations/t1/commands")
        return route.fulfill({ json: { commands: [], loading: false } });
      if (path === "/api/conversations/t1")
        return route.fulfill({
          json: options.threadSnapshot ?? conversationSnapshot({ id: "t1" }),
        });
      if (path === "/api/usage/windows") return route.fulfill({ json: { windows: null } });
      if (path === "/api/notifications") return route.fulfill({ json: { notifications: [] } });
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: "fixture対象外です" } },
      });
    },
  );
}

test("（US-014）PC の会話の本文はウィンドウの左右いっぱいに広がり、端から 3px 空けて帯と本文が並ぶ。あなたの帯の角は丸めない。印の桁はなく、ストックの引用の印は行の左の余白に重ねて描かれる", async ({
  page,
}) => {
  const now = Date.now();
  const quote: StockItem["quote"] = {
    kind: "conversation",
    mode: "line",
    text: "確認したいことがあります。",
    start: { seq: 2, line: 0, col: 0 },
    end: { seq: 2, line: 0, col: 13 },
  };
  await mockConversationApi(page, {
    snapshot: conversationSnapshot({ lastSeq: 3, lastReadSeq: 3 }),
    events: [
      {
        seq: 1,
        createdAt: now - 60_000,
        type: "user_message",
        payload: { text: "在庫を戻す方法を教えて", images: [], origin: "developer" },
      },
      {
        seq: 2,
        createdAt: now - 30_000,
        type: "assistant_text",
        payload: { text: "確認したいことがあります。", parent_tool_use_id: null },
      },
      {
        seq: 3,
        createdAt: now - 20_000,
        type: "assistant_text",
        payload: { text: "もう一度確認します。", parent_tool_use_id: null },
      },
    ],
    stock: [
      {
        id: "s1",
        conversationId: "c1",
        kind: "instruction",
        text: "直して",
        images: [],
        quote,
        state: "stocked",
        stale: false,
        sentAt: null,
        sentSeq: null,
        thread: null,
      },
    ],
  });
  await page.goto("/conversations/c1");
  const conversation = page.getByRole("region", { name: "在庫の戻し方", exact: true });
  await expect(conversation.locator(".cm-line-mark")).toHaveCount(1);
  const layout = await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("[data-main-window]")!;
    const rect = main.getBoundingClientRect();
    const lines = [...main.querySelectorAll<HTMLElement>(".cm-line")];
    const left = Math.max(
      ...lines.map((line) => Math.abs(line.getBoundingClientRect().left - (rect.left + 3))),
    );
    const right = Math.max(
      ...lines.map((line) => Math.abs(rect.right - line.getBoundingClientRect().right - 3)),
    );
    const you = lines.find((line) => line.classList.contains("cm-band-you"))!;
    const marked = main.querySelector<HTMLElement>(".cm-line-mark")!;
    const before = getComputedStyle(marked, "::before");
    return {
      left,
      right,
      radius: getComputedStyle(you).borderRadius,
      gutters: main.querySelectorAll(".cm-gutters").length,
      markLeft: Math.abs(marked.getBoundingClientRect().left - (rect.left + 3)),
      mark: marked.getAttribute("data-mark"),
      markContent: before.content,
      markLeftStyle: before.left,
    };
  });
  expect({
    leftWithin1: layout.left <= 1,
    rightWithin1: layout.right <= 1,
    radius: layout.radius,
    gutters: layout.gutters,
    markLeftWithin1: layout.markLeft <= 1,
    mark: layout.mark,
    markLeftStyle: layout.markLeftStyle,
    bullet: layout.markContent.includes("•"),
  }).toEqual({
    leftWithin1: true,
    rightWithin1: true,
    radius: "0px",
    gutters: 0,
    markLeftWithin1: true,
    mark: "!",
    markLeftStyle: "0px",
    bullet: false,
  });
  await conversation.locator(".cm-content").focus();
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await capture(page, "PC の会話の本文が左右 3px の余白で並び、ストックの印が行の左の余白に出る");
});

const scrollbarSizes = (root: Locator) =>
  root.evaluate((element) => {
    const host = element as HTMLElement;
    const nodes = [host, ...host.querySelectorAll<HTMLElement>("*")];
    const border = (style: CSSStyleDeclaration, side: string) =>
      Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0;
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
      return [
        {
          tag: node.tagName,
          className: node.getAttribute("class") ?? "",
          width,
          height,
        },
      ];
    });
    const overflowing = nodes.filter((node) => {
      const style = getComputedStyle(node);
      return (
        (/(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1) ||
        (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1)
      );
    }).length;
    return { scrollbars, overflowing };
  });

test("（US-014）PC とスマホのどの画面でも、スクロールする場所にスクロールバーが出ない。PC の会話とファイルの画像の並びが枠に収まらないときだけ、横のスクロールバーが常に出る", async ({
  page,
  request,
}) => {
  const now = Date.now();
  const events: Event[] = [
    {
      seq: 1,
      createdAt: now - 60_000,
      type: "assistant_text",
      payload: {
        text: "画像です\n![A](a.svg) ![B](b.svg)",
        parent_tool_use_id: null,
      },
    },
    ...Array.from({ length: 80 }, (_, index): Event => ({
      seq: index + 2,
      createdAt: now - 59_000 + index,
      type: "assistant_text",
      payload: { text: `行 ${index + 1}`, parent_tool_use_id: null },
    })),
  ];
  await mockConversationApi(page, {
    events,
    snapshot: conversationSnapshot({ lastSeq: events.length }),
    images: svgImage(4000, 1200),
  });
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.goto("/conversations/c1");
  const conversation = page.getByRole("region", { name: "在庫の戻し方", exact: true });
  const imageRow = conversation.locator(".cm-md-images").first();
  await expect(imageRow).toBeVisible();
  await expect
    .poll(() => imageRow.evaluate((element) => element.scrollWidth > element.clientWidth))
    .toBe(true);
  const imageRowSize = await imageRow.evaluate((element) => {
    const row = element as HTMLElement;
    return {
      scrollbar: row.offsetHeight - row.clientHeight,
      overflow: row.scrollWidth > row.clientWidth,
    };
  });
  expect(imageRowSize).toEqual({ scrollbar: 8, overflow: true });
  const conversationReport = await scrollbarSizes(conversation);
  expect({
    scrollbars: conversationReport.scrollbars.filter(
      (entry) => !entry.className.includes("cm-md-images"),
    ),
    overflowing: conversationReport.overflowing > 0,
  }).toEqual({ scrollbars: [], overflowing: true });
  const scroller = conversation.locator(".cm-scroller");
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await scroller.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await conversation.locator(".cm-content").focus();
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  const viewer = page.getByRole("dialog");
  await expect(viewer).toBeVisible();
  expect((await scrollbarSizes(viewer)).scrollbars).toEqual([]);

  await page.unrouteAll({ behavior: "ignoreErrors" });
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const file = join(home, "shop-api", "scroll-check.txt");
  writeFileSync(file, Array.from({ length: 200 }, (_, index) => `行 ${index + 1}`).join("\n"));
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(created).toBeOK();
  const { conversation: fileConversation } = (await created.json()) as {
    conversation: { id: string };
  };
  try {
    await page.goto(`/conversations/${fileConversation.id}/file?path=scroll-check.txt`);
    const fileRegion = page.getByRole("region", { name: /^scroll-check\.txt\b/ });
    await expect(fileRegion.getByText("行 1", { exact: true })).toBeVisible();
    const fileReport = await scrollbarSizes(fileRegion);
    expect({
      scrollbars: fileReport.scrollbars,
      overflowing: fileReport.overflowing > 0,
    }).toEqual({ scrollbars: [], overflowing: true });
  } finally {
    rmSync(file, { force: true });
  }

  await page.goto("/");
  const list = page.getByRole("region", { name: "一覧", exact: true });
  await expect(list).toBeVisible();
  const listReport = await scrollbarSizes(list);
  expect({ scrollbars: listReport.scrollbars, overflowing: listReport.overflowing > 0 }).toEqual({
    scrollbars: [],
    overflowing: true,
  });

  await page.goto("/settings");
  const settings = page.getByRole("region", { name: "設定", exact: true });
  await expect(settings).toBeVisible();
  const settingsReport = await scrollbarSizes(settings);
  expect({
    scrollbars: settingsReport.scrollbars,
    overflowing: settingsReport.overflowing > 0,
  }).toEqual({ scrollbars: [], overflowing: true });
});

test("右のウィンドウのスレッドの見出しの質問の画像の並びは、細いスクロールバーを出す", async ({
  page,
}) => {
  const now = Date.now();
  const imageIds = Array.from({ length: 4 }, () => "01J0000000000000000000000A");
  const quote: StockItem["quote"] = {
    kind: "conversation",
    mode: "line",
    text: "確認したいことがあります。",
    start: { seq: 2, line: 0, col: 0 },
    end: { seq: 2, line: 0, col: 13 },
  };
  await mockConversationApi(page, {
    events: [
      {
        seq: 1,
        createdAt: now - 60_000,
        type: "user_message",
        payload: { text: "在庫を確認する", images: [], origin: "developer" },
      },
      {
        seq: 2,
        createdAt: now - 30_000,
        type: "assistant_text",
        payload: { text: "確認したいことがあります。", parent_tool_use_id: null },
      },
    ],
    stock: [
      {
        id: "stock-t1",
        conversationId: "c1",
        kind: "question",
        text: "質問です",
        images: imageIds,
        quote,
        state: "sent",
        stale: false,
        sentAt: 1,
        sentSeq: 2,
        thread: { id: "t1", title: "質問です", runState: "idle", closed: false },
      },
    ],
    threads: [
      {
        id: "t1",
        title: "質問です",
        stockId: "stock-t1",
        quote,
        runState: "idle",
        closedAt: null,
        lastActivityAt: now,
        latestAnswer: "回答します。",
        unread: false,
      },
    ],
    threadSnapshot: conversationSnapshot({
      id: "t1",
      kind: "thread",
      parentConversationId: "c1",
      title: "質問です",
    }),
    threadEvents: [
      {
        seq: 1,
        createdAt: now - 30_000,
        type: "user_message",
        payload: {
          text: "次の箇所について質問です。\n\n> 確認したいことがあります。\n\n質問です",
          images: [],
          origin: "stock",
        },
      },
      {
        seq: 2,
        createdAt: now - 20_000,
        type: "assistant_text",
        payload: { text: "回答します。", parent_tool_use_id: null },
      },
    ],
    images: svgImage(400, 200),
  });
  await page.goto("/conversations/c1?thread=t1");
  const thread = page.getByRole("region", { name: "スレッド: 質問です", exact: true });
  const strip = thread.getByRole("group", { name: "質問の画像" });
  await expect(strip).toBeVisible();
  await expect
    .poll(() => strip.evaluate((element) => element.scrollWidth > element.clientWidth))
    .toBe(true);
  const stripStyle = await strip.evaluate((element) => ({
    scrollbarWidth: getComputedStyle(element).scrollbarWidth,
    overflow: element.scrollWidth > element.clientWidth,
  }));
  expect(stripStyle).toEqual({ scrollbarWidth: "thin", overflow: true });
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
