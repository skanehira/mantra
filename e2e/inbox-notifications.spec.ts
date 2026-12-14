import { expect, test as base } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

const test = base.extend<{ noticeProject: { name: string; marker: string } }>({
  noticeProject: async ({ request }, use) => {
    const seed = await request.get("/api/projects/e2e-shop-api");
    await expect(seed).toBeOK();
    const fixture = realpathSync(((await seed.json()) as { path: string }).path);
    expect(fixture.startsWith(realpathSync(tmpdir()) + sep)).toBe(true);
    expect(basename(fixture)).toBe("shop-api");

    const cwd = mkdtempSync(join(fixture, "notice-"));
    const name = basename(cwd);
    let workspaceId: string | undefined;
    let projectId: string | undefined;
    try {
      const created = await request.post("/api/workspaces", { data: { name: "個人開発" } });
      await expect(created).toBeOK();
      workspaceId = ((await created.json()) as { id: string }).id;
      execFileSync("git", ["init", "-q", "-b", "main", cwd]);
      const response = await request.post("/api/projects", {
        data: { path: cwd, name, workspaceId },
      });
      await expect(response).toBeOK();
      projectId = ((await response.json()) as { project: { id: string } }).project.id;
      await use({ name, marker: join(cwd, ".e2e-notice-ready") });
    } finally {
      try {
        if (projectId) await expect(await request.delete("/api/projects/" + projectId)).toBeOK();
        if (workspaceId)
          await expect(await request.delete("/api/workspaces/" + workspaceId)).toBeOK();
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }
  },
});

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-034）表示中でないワークスペースの会話が判断待ちになると、右上にそのワークスペースの名前を添えた通知が出る。Space u で開いた通知の一覧からその通知を選ぶと、表示先がそのワークスペースに切り替わってその会話が開き、キー操作を続けられる", async ({
  page,
  context,
  noticeProject,
}) => {
  const prompt = "予約 API の通知を確認 " + noticeProject.name;
  const title = "会話: " + prompt;
  const card = "判断待ち: " + prompt + " (" + noticeProject.name + ") (個人開発)";
  const workspace = (target: typeof page) =>
    target
      .locator("[data-tree-panel]")
      .getByRole("button", { name: "ワークスペース", exact: true });
  await page.goto("/");
  await page.getByRole("button", { name: "仕事" }).click();
  await expect(workspace(page)).toHaveText(/仕事/);

  const author = await context.newPage();
  let shown: string[] | undefined;
  author.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/ws") return;
    socket.on("framesent", ({ payload }) => {
      const frame = JSON.parse(payload.toString()) as { op: string; topics?: string[] };
      if (frame.op === "shown") shown = frame.topics;
    });
  });
  await author.goto("/");
  await author.getByRole("button", { name: "個人開発" }).click();
  await expect(
    author.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(author, noticeProject.name);

  await expect(author).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversationUrl = new URL(author.url());
  const id = conversationUrl.pathname.split("/").at(-1)!;
  await expect.poll(() => shown).toEqual(["conversation:" + id]);
  await author.keyboard.press("i");
  await expect(author.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await author.keyboard.type(prompt);
  await author.keyboard.press("Escape");
  const submitted = author.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api" + conversationUrl.pathname + "/messages" &&
      response.ok(),
  );
  await author.keyboard.press("Enter");
  await submitted;
  await expect(
    author.getByRole("region", { name: /^会話: / }).getByRole("textbox", { name: "バッファ" }),
  ).toBeFocused();

  await author.keyboard.press("-");
  await expect(author).toHaveURL(/\/$/);
  await expect.poll(() => shown).toEqual([]);
  await page.bringToFront();
  writeFileSync(noticeProject.marker, "");

  const banner = page.getByRole("region", { name: "新しい通知" });
  await expect(banner.getByRole("option", { name: card })).toBeVisible();
  await capture(page, "表示中でない個人開発の会話の判断待ちの通知が、名前付きで右上に出た状態");

  await page.keyboard.press("Space");
  await page.keyboard.press("u");
  const list = page.getByRole("listbox", { name: "通知の一覧" });
  await expect(list).toBeFocused();
  await expect(list.getByRole("option", { name: card })).toHaveAttribute("aria-selected", "true");
  await capture(page, "Space u で開いた通知の一覧");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(conversationUrl.href);
  await expect(workspace(page)).toHaveText(/個人開発/);
  await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: title, exact: true })
      .getByRole("textbox", { name: "バッファ" }),
  ).toBeFocused();
  await capture(page, "個人開発に切り替わって判断待ちの会話を開いた状態");
});
