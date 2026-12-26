import { join } from "node:path";
import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { conversationFrame, startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: 1000, height: 900 } });

test("（US-014）AI の発言に、ローカルの画像のファイルを絶対パスで指す画像の記法があると、その行の下に画像が表示される", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type("撮った画面を Markdown で報告して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  const image = conversation.locator(".cm-md-images").getByRole("img", { name: "変更後の画面" });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await capture(page, "AI の発言の画像の記法の行の下に、ローカルの画像が出た状態");
});

test("（US-077）AI の発言に、ローカルの WebM の動画を絶対パスで指す画像の記法があると、その行の下で自動で繰り返し再生され、モーダルでも操作付きで再生される", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type("撮った動画を Markdown で報告して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  const video = conversation.locator(".cm-md-images video");
  await expect(video).toBeVisible();
  await expect(video).not.toHaveAttribute("controls");
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  const inline = await video.evaluate((element: HTMLVideoElement) => ({
    paused: element.paused,
    loop: element.loop,
    muted: element.muted,
    playsInline: element.playsInline,
  }));
  expect(inline).toEqual({ paused: false, loop: true, muted: true, playsInline: true });
  await capture(page, "AI の発言の動画の記法の行の下で、ローカルの WebM が自動で再生された状態");

  await video.click();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "画像 1 / 1" });
  await expect(dialog).toBeVisible();
  const modal = dialog.locator("video");
  await expect(modal).toBeVisible();
  const modalAttributes = await modal.evaluate((element: HTMLVideoElement) => ({
    controls: element.controls,
    autoplay: element.autoplay,
    loop: element.loop,
    muted: element.muted,
    playsInline: element.playsInline,
    preload: element.getAttribute("preload"),
  }));
  expect(modalAttributes).toEqual({
    controls: true,
    autoplay: true,
    loop: true,
    muted: true,
    playsInline: true,
    preload: "metadata",
  });
  await expect
    .poll(() => modal.evaluate((element: HTMLVideoElement) => element.videoWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await capture(page, "動画の記法の行で Enter を押して、モーダルで動画が再生された状態");
});

test("（US-077）入れ子のリストの画像の並びは、項目の文の頭にそろえる", async ({
  page,
  request,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES(?,1,'assistant_text',?,?)",
    ).run(
      conversation.id,
      JSON.stringify({
        text: `- 親の項目\n  - [リンク](https://example.com/) と ![変更後の画面](${join(home, "markdown-image", "shot.png")})`,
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
    const frame = conversationFrame(page);
    const row = frame.locator(".cm-md-images");
    await expect(row).toHaveCount(1);
    await expect(row.getByRole("img", { name: "変更後の画面" })).toBeVisible();
    const measured = await frame.evaluate((element) => {
      const link = [...element.querySelectorAll<HTMLElement>(".cm-web-link")].find(
        (node) => node.textContent === "リンク",
      )!;
      const image = element.querySelector<HTMLElement>(".cm-md-images .cm-image-frame")!;
      return { link: link.getBoundingClientRect().left, image: image.getBoundingClientRect().left };
    });
    expect(Math.abs(measured.image - measured.link)).toBeLessThanOrEqual(1);
    await capture(page, "入れ子のリストの画像がリンクと同じ字下げで並ぶ");
  } finally {
    await request.delete(`/api/conversations/${conversation.id}`);
  }
});
