import { expect, test } from "@playwright/test";
import { capture } from "./evidence";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

const pasteScreenshot = (page: import("@playwright/test").Page) =>
  page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#2f6fdf";
    context.fillRect(0, 0, 1280, 720);
    context.fillStyle = "#f4b400";
    context.fillRect(320, 180, 640, 360);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("no png"))), "image/png"),
    );
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  });

test("画像を添えた質問と指示をストックして送ると、スレッドの見出しと会話の発言に画像が並ぶ", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const response = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(response).toBeOK();
  const { conversation } = (await response.json()) as { conversation: { id: string } };
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  const enterPrompt = async (label: string, text: string) => {
    await expect(page.getByRole("textbox", { name: label, exact: true })).toBeFocused();
    await page.keyboard.insertText(text);
    await press("Escape", "Enter");
  };

  await page.goto(`/conversations/${conversation.id}`);
  const main = page.getByRole("region", { name: /^会話: / });
  const mainBuffer = main.getByRole("textbox", { name: "バッファ", exact: true });
  const marks = main.locator(".cm-gutter");
  await expect(mainBuffer).toBeFocused();
  await press("i");
  await enterPrompt("指示", "ストックの確認を始める");
  await expect(main.getByText("結果を返します。", { exact: true })).toBeVisible();
  const line = mainBuffer.locator(".cm-line").filter({ hasText: "在庫を記録します。" });
  await expect(line).toBeVisible();
  await press("Shift+KeyG", "k", "k", "0");

  await press("Space", "q");
  await expect(page.getByRole("textbox", { name: "質問", exact: true })).toBeFocused();
  await pasteScreenshot(page);
  await press("Control+v");
  const questionThumbnail = page
    .getByRole("listbox", { name: "貼った画像" })
    .getByRole("option", { name: "画像 1" })
    .getByRole("img", { name: "画像 1" });
  await expect(questionThumbnail).toBeVisible();
  await expect
    .poll(() => questionThumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await page.keyboard.insertText("この画面を見て回答して");
  await capture(page, "質問の入力欄に画像を貼ると縮小が番号付きで並ぶ");
  await press("Escape", "Enter");
  await expect(marks.getByText("?", { exact: true })).toBeVisible();

  await press("j");
  await press("Space", "c");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await press("Control+v");
  const instructionThumbnail = page
    .getByRole("listbox", { name: "貼った画像" })
    .getByRole("option", { name: "画像 1" })
    .getByRole("img", { name: "画像 1" });
  await expect(instructionThumbnail).toBeVisible();
  await expect
    .poll(() => instructionThumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await page.keyboard.insertText("エラー画面はこのとおり");
  await press("Escape", "Enter");
  await expect(marks.getByText("!", { exact: true }).first()).toBeVisible();

  await press("Space", "s", "a");
  await expect(marks.getByText("»", { exact: true })).toBeVisible();
  const thread = page.getByRole("region", {
    name: "スレッド: この画面を見て回答して",
    exact: true,
  });
  await expect(thread).toBeVisible();
  const headImages = thread.getByRole("group", { name: "質問の画像" });
  const headImage = headImages.getByRole("img", { name: "質問の画像 1" });
  await expect(headImage).toBeVisible();
  await expect
    .poll(() => headImage.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  const sentImages = main.locator(".cm-kind-image").getByRole("img", { name: "画像 1 / 1" });
  await expect(sentImages).toBeVisible();
  await expect
    .poll(() => sentImages.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await capture(page, "送ったあとのスレッドの見出しと会話の発言に画像の縮小が並ぶ");
  expect(errors).toEqual([]);
});
