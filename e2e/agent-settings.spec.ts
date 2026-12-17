import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

async function openSetting(page: Page, label: string) {
  const setting = page.getByRole("region", { name: "設定" }).getByRole("button", { name: label });
  await setting.click();
  await expect(setting).toHaveAttribute("aria-expanded", "true");
  return page.getByRole("menu", { name: `${label}の選択肢` });
}

test("エージェントを Codex に替えると、モデルの既定と選択肢が替わる", async ({ page }) => {
  const path = join(process.env.SUKUNA_E2E_HOME!, "agent-settings");
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "-b", "main"]);
  const registered = await page.request.post("/api/projects", {
    data: { path, workspaceId: "01J0000000000000000000000W" },
  });
  const { project } = (await registered.json()) as { project: { id: string } };
  await page.request.patch(`/api/projects/${project.id}`, { data: { model: "sonnet" } });

  await page.goto(`/settings?project=${encodeURIComponent(project.id)}`);
  const settings = page.getByRole("region", { name: "設定" });
  await expect(settings.getByRole("button", { name: "エージェント" })).toBeFocused();
  const agents = await openSetting(page, "エージェント");
  await expect(agents.getByRole("menuitemradio", { checked: true })).toBeVisible();
  await capture(page, "Claude Code を使っているプロジェクトのエージェントの選択肢");

  await agents.getByRole("menuitemradio", { name: /Codex/ }).click();
  await expect(agents).toBeHidden();
  await expect(settings.getByText("Codex の既定", { exact: true })).toBeVisible();
  await capture(page, "Codex に切り替えた後の設定");

  const models = await openSetting(page, "モデル");
  await expect(models.getByRole("menuitemradio", { checked: true })).toBeVisible();
  await expect(models.getByRole("menuitemradio", { name: /GPT-6.2 Sol/ })).toBeVisible();
  await capture(page, "Codex のモデルの選択肢");
});

test("DeepSeek Harness を選ぶと接続先を選べて DGX Spark のモデルが出る", async ({ page }) => {
  const home = process.env.SUKUNA_E2E_HOME!;
  const path = join(home, "dsh-project");
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "-b", "main"]);
  const clone = join(home, "dsh");
  mkdirSync(join(clone, "apps/cli/lib"), { recursive: true });
  writeFileSync(join(clone, "apps/cli/lib/bin.js"), "");
  writeFileSync(join(clone, "apps/cli/package.json"), '{"version":"1.2.3"}');
  const registered = await page.request.post("/api/projects", {
    data: { path, workspaceId: "01J0000000000000000000000W" },
  });
  const { project } = await registered.json();
  try {
    await page.goto("/settings?project=" + project.id);
    const settings = page.getByRole("region", { name: "設定" });
    await settings.getByRole("tab", { name: "全体" }).click();
    await settings.getByRole("button", { name: "置き場所" }).click();
    const input = settings.getByRole("textbox", { name: "置き場所" });
    await input.fill(clone);
    await input.press("Enter");
    await expect(input).toBeHidden();
    await capture(page, "全体タブに保存した DeepSeek Harness の置き場所と版");
    await settings.getByRole("tab", { name: "dsh-project" }).click();
    const agents = await openSetting(page, "エージェント");
    const dsh = agents.getByRole("menuitemradio", { name: "DeepSeek Harness" });
    await expect(dsh).toBeEnabled();
    await capture(page, "切り替え前のエージェントの選択肢");
    await dsh.click();
    const providers = await openSetting(page, "API プロバイダー");
    await expect(
      providers.getByRole("menuitemradio", { checked: true, name: "DGX Spark" }),
    ).toBeVisible();
    await capture(page, "DeepSeek Harness に切り替えた後の接続先");
    await page.keyboard.press("Escape");
    const models = await openSetting(page, "モデル");
    await expect(
      models.getByRole("menuitemradio", { name: "DeepSeek-V4.1-Flash-1017" }),
    ).toBeVisible();
    await capture(page, "DGX Spark で使えるモデルの選択肢");
  } finally {
    await page.request.put("/api/settings/dsh", { data: { path: null } });
    await page.request.delete("/api/projects/" + project.id);
  }
});
