import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { conversationFrame, startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-047）PC の入力欄にブラウザから画像を貼ると、縮小が番号付きで並び、送ると発言の下に画像が出る", async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-write"], { origin: baseURL });
  await page.goto("/");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  await expect(inbox.getByRole("listbox")).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();

  await page.evaluate(async () => {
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
  await page.keyboard.type("この画面を確認して");
  await page.keyboard.press("ControlOrMeta+v");

  const first = page
    .getByRole("listbox", { name: "貼った画像" })
    .getByRole("option", { name: "画像 1" });
  await expect(first.getByText("1", { exact: true })).toBeVisible();
  const thumbnail = first.getByRole("img", { name: "画像 1" });
  await expect(thumbnail).toBeVisible();
  await expect
    .poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await capture(page, "ブラウザから貼った画像の縮小が番号 1 で並んだ状態");

  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(conversation.locator(".cm-line.cm-kind-image.cm-band-you")).toBeVisible();
  const sent = conversation.locator(".cm-kind-image").getByRole("img", { name: "画像 1 / 1" });
  await expect(sent).toBeVisible();
  await expect
    .poll(() => sent.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await capture(page, "送った発言の下の画像の並びに画像が出た状態");

  await page.setViewportSize({ width: 520, height: 900 });
  const row = conversation.locator(".cm-line.cm-kind-image");
  const fit = () =>
    row.evaluate((element: HTMLElement) => ({
      overflow: element.scrollWidth - element.clientWidth,
      spare:
        element.clientWidth -
        32 -
        element.querySelector(".cm-image-item")!.getBoundingClientRect().width,
      inset:
        element.querySelector(".cm-image-item")!.getBoundingClientRect().left -
        (element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft)),
    }));
  await expect.poll(async () => (await fit()).overflow).toBe(0);
  await expect.poll(async () => Math.abs((await fit()).spare)).toBeLessThanOrEqual(1);
  await expect.poll(async () => (await fit()).inset).toBe(0);
  await capture(page, "幅 520px で、送った横長の画像 1 枚が並びに収まった状態");
});
