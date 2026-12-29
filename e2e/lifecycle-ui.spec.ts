import { expect, test } from "@playwright/test";
import type { Snapshot } from "../src/front/lib/conversation/types";
import type { RemainingSummary } from "../src/shared/lifecycle";
import { capture } from "./evidence";
import { replaceSearchText } from "./ime";
import { forwardInboxSubscription } from "./fixture-socket";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("残りのある会話で取り下げ前の確認を n でやめて指示を書き、検索からスレッドの記録を開く", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  const mainTitle = "予約 API の壁打ち";
  const threadTitle = "在庫が足りないときの応答は?";
  const project = "shop-api";
  const snapshot: Snapshot = {
    conversation: {
      id: "c1",
      projectId: "p1",
      projectName: project,
      kind: "chat",
      apiProvider: null,
      agent: "claude",
      parentConversationId: null,
      title: "予約 API の壁打ち",
      cwd: "/fixture/shop-api",
      worktree: null,
      runState: "idle",
      stopReason: null,
      resetsAt: null,
      lastSeq: 1,
      lastReadSeq: 0,
      lastPosition: null,
      closedAt: null,
      ended: false,
    },
    draft: null,
    queue: [],
    pendingAnswers: null,
    pendingPermission: null,
    backgroundWait: null,
  };
  const now = Date.now();
  const thread = {
    id: "t1",
    title: threadTitle,
    runState: "idle",
    closedAt: now - 90_000,
    lastActivityAt: now - 90_000,
  };
  const chat = {
    id: "c1",
    title: snapshot.conversation.title,
    runState: "idle",
    stage: "reply",
    lastActivityAt: now - 30_000,
  };
  const summary: RemainingSummary = {
    runState: "idle",
    git: true,
    remaining: {
      uncommitted: { ok: true, items: ["docs/design/reserve.md"], more: 0 },
      unpushed: { ok: true, count: 1, upstream: false },
      stock: { questions: 0, instructions: 1 },
      runningThreads: [],
    },
  };
  await page.routeWebSocket("**/ws", forwardInboxSubscription);
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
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
                name: project,
                colorIndex: 0,
                counts: { decision: 0, instruction: 0, working: 0 },
                conversationTotal: 2,
                conversations: [],
                terminals: [],
              },
            ],
            homeTerminals: [],
          },
        });
      if (path === "/api/projects/p1/conversations")
        return route.fulfill({
          json: {
            conversations: [
              { ...chat, threads: [thread] },
              {
                ...chat,
                id: "closed",
                title: "決済フローの相談",
                stage: "done",
                lastActivityAt: now - 180_000,
                threads: [],
              },
            ],
          },
        });
      if (path === "/api/conversations/c1/remaining") return route.fulfill({ json: summary });
      if (path === "/api/conversations/c1/read") return route.fulfill({ status: 204 });
      if (path === "/api/conversations/t1/read") return route.fulfill({ status: 204 });
      if (path === "/api/conversations/c1") return route.fulfill({ json: snapshot });
      if (path === "/api/conversations/t1")
        return route.fulfill({
          json: {
            ...snapshot,
            conversation: {
              ...snapshot.conversation,
              ...thread,
              kind: "thread",
              parentConversationId: "c1",
            },
          },
        });
      if (path.endsWith("/events")) {
        const text = path.includes("/t1/")
          ? "在庫不足のときは確保せず、品切れを返します。"
          : "予約 API の設計を整理しました。";
        return route.fulfill({
          json: {
            events: [
              {
                seq: 1,
                createdAt: now - 30_000,
                type: "assistant_text",
                payload: { text, parent_tool_use_id: null },
              },
            ],
            lastSeq: 1,
            hasMore: false,
          },
        });
      }
      if (path.endsWith("/draft")) return route.fulfill({ json: { draft: null, applied: true } });
      if (path.endsWith("/commands"))
        return route.fulfill({ json: { commands: [], loading: false } });
      if (path === "/api/search" && url.searchParams.get("q") === "在庫")
        return route.fulfill({
          json: {
            results: [
              { ...thread, type: "conversation", kind: "thread", projectId: "p1", parentId: "c1" },
            ],
            truncated: false,
          },
        });
      if (path === "/api/usage/windows") return route.fulfill({ json: { windows: null } });
      if (path === "/api/notifications") return route.fulfill({ json: { notifications: [] } });
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: "fixture 対象外" } },
      });
    },
  );

  await page.goto("/conversations/c1");
  const conversation = page.getByRole("region", { name: mainTitle, exact: true });
  await expect(conversation.getByText("予約 API の設計を整理しました。")).toBeVisible();
  await conversation.locator(".cm-content").focus();
  await capture(page, "会話の表示（API fixture）");
  await page.keyboard.press("Space");
  await page.keyboard.press("z");
  const confirm = page.getByRole("dialog", { name: "会話を取り下げますか?" });
  await expect(confirm).toBeVisible();
  await capture(page, "残っているものを並べた取り下げ前の確認");
  await page.keyboard.press("n");
  await expect(confirm).toHaveCount(0);
  await page.keyboard.press("i");
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeVisible();
  await capture(page, "取り下げずに会話へ戻り、指示の入力欄を開いた状態");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(prompt).toHaveCount(0);
  await page.keyboard.press("Space");
  await page.keyboard.press("f");
  const finder = page.getByRole("dialog", { name: "会話を検索", exact: true });
  await expect(finder).toBeVisible();
  await replaceSearchText(
    page,
    finder.getByRole("combobox", { name: "会話の題名や本文を検索" }),
    "在庫",
  );
  const option = finder.getByRole("option", { name: new RegExp(threadTitle) });
  await expect(option).toBeVisible();
  await expect(option).toHaveAttribute("aria-selected", "true");
  await expect(
    finder.locator(".cm-line", { hasText: "在庫不足のときは確保せず、品切れを返します。" }),
  ).toBeVisible();
  await capture(page, "会話の検索の fuzzy finder にスレッドが並び、右にプレビューを表示した状態");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/conversations/c1?thread=t1");
  const threadRegion = page.getByRole("region", { name: "スレッド: " + threadTitle });
  await expect(
    threadRegion.getByText("在庫不足のときは確保せず、品切れを返します。"),
  ).toBeVisible();
  await page.reload();
  await expect(conversation.getByText("ここから未読", { exact: true })).toBeVisible();
  await expect(
    threadRegion.getByText("在庫不足のときは確保せず、品切れを返します。"),
  ).toBeVisible();
  await capture(page, "元の会話と、右に表示したスレッドの記録");
  expect(errors).toEqual([]);
});
