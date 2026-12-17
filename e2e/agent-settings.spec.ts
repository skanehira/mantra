import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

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
  await expect(
    agents.getByRole("menuitemradio", { checked: true, name: "全体の設定と同じ (Claude Code)" }),
  ).toBeVisible();
  await capture(page, "Claude Code を使っているプロジェクトのエージェントの選択肢");

  await agents.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  await expect(agents).toBeHidden();
  await expect(settings.getByText("全体の設定と同じ", { exact: true })).toBeVisible();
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

test("（US-096）設定の全体でエージェントを Codex にすると、全体の設定と同じプロジェクトのタブと新しい会話に届く", async ({
  page,
}) => {
  const path = join(process.env.SUKUNA_E2E_HOME!, "global-agent");
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "-b", "main"]);
  const registered = await page.request.post("/api/projects", {
    data: { path, workspaceId: "01J0000000000000000000000W" },
  });
  const { project } = (await registered.json()) as { project: { id: string } };
  try {
    await page.goto(`/settings?project=${encodeURIComponent(project.id)}`);
    const settings = page.getByRole("region", { name: "設定" });
    await settings.getByRole("tab", { name: "全体" }).click();
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/settings/agent" &&
        response.request().method() === "PUT",
    );
    const agents = await openSetting(page, "エージェント");
    await agents.getByRole("menuitemradio", { name: /Codex/ }).click();
    expect((await saved).ok()).toBe(true);
    await expect(settings.getByRole("button", { name: "エージェント" })).toHaveText(/^Codex⌄$/);
    await capture(page, "設定の全体でエージェントに Codex を選んだ状態");

    await settings.getByRole("tab", { name: "global-agent" }).click();
    await expect(settings.getByRole("button", { name: "エージェント" })).toHaveText(
      /^全体の設定と同じ \(Codex\)⌄$/,
    );
    await capture(page, "全体の設定と同じまま Codex になったプロジェクトのタブ");

    await page.goto("/");
    const inbox = page.getByRole("region", { name: "一覧", exact: true });
    await expect(inbox.getByRole("listbox")).toBeFocused();
    await startInProjectDirectory(page, "global-agent");
    await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
    const conversation = page.getByRole("region", { name: /^会話: / });
    await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
    await page.keyboard.press("i");
    await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
    await page.keyboard.insertText("会話の切り替えを試す");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(
      conversation.getByText("Codex で引き継いだ会話を続けました。", { exact: true }),
    ).toBeVisible();
    await capture(page, "全体の設定の Codex で動く新しい会話");
  } finally {
    await page.request.put("/api/settings/agent", {
      data: { agent: "claude", apiProvider: null, model: null },
    });
    await page.request.delete(`/api/projects/${project.id}`);
  }
});

test("（US-096）設定の全体で「すべてのプロジェクトで全体の設定を使う」を押すと確認が出て、確定すると登録中のプロジェクトが全体の設定と同じになる", async ({
  page,
}) => {
  const home = process.env.SUKUNA_E2E_HOME!;
  const paths = ["all-projects-a", "all-projects-b"].map((name) => {
    const path = join(home, name);
    mkdirSync(path, { recursive: true });
    execFileSync("git", ["-C", path, "init", "-b", "main"]);
    return path;
  });
  const ids: string[] = [];
  for (const path of paths) {
    const registered = await page.request.post("/api/projects", {
      data: { path, workspaceId: "01J0000000000000000000000W" },
    });
    const { project } = (await registered.json()) as { project: { id: string } };
    ids.push(project.id);
    const changed = await page.request.patch(`/api/projects/${project.id}`, {
      data: { agent: "claude" },
    });
    expect(changed.ok()).toBe(true);
  }
  try {
    await page.goto(`/settings?project=${encodeURIComponent(ids[0]!)}`);
    const settings = page.getByRole("region", { name: "設定" });
    await settings.getByRole("tab", { name: "全体" }).click();
    await page.keyboard.press("/");
    await page.keyboard.insertText("AI の実行");
    await expect(settings.getByRole("button", { name: "エージェント" }).first()).toBeVisible();
    await capture(page, "設定の検索で AI の実行を出した状態");
    const button = settings.getByRole("button", {
      name: "すべてのプロジェクトで全体の設定を使う",
    });
    await expect(button).toBeVisible();
    await button.focus();
    await expect(button).toBeFocused();
    await capture(page, "設定の全体の「すべてのプロジェクトで全体の設定を使う」を選んだ状態");
    await page.keyboard.press("Enter");
    const listed = (await (await page.request.get("/api/projects")).json()) as {
      projects: { id: string }[];
    };
    const confirmation = page.getByLabel("操作の確認");
    await expect(confirmation).toContainText(
      `${listed.projects.length} 件のプロジェクトのエージェント・API プロバイダー・モデルを、全体の設定と同じにしますか?`,
    );
    await capture(page, "すべてのプロジェクトで全体の設定を使う前の確認");
    const patched: string[] = [];
    page.on("response", (response) => {
      if (
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname.startsWith("/api/projects/")
      )
        patched.push(response.url());
    });
    await page.keyboard.press("y");
    await expect(confirmation).toBeHidden();
    await expect.poll(() => patched.length).toBe(listed.projects.length);
    for (const [index, id] of ids.entries()) {
      await page.goto(`/settings?project=${encodeURIComponent(id)}`);
      const projectSettings = page.getByRole("region", { name: "設定" });
      await projectSettings
        .getByRole("tab", { name: `all-projects-${index === 0 ? "a" : "b"}` })
        .click();
      await expect(projectSettings.getByRole("button", { name: "エージェント" })).toHaveText(
        /^全体の設定と同じ \(/,
      );
    }
    await capture(page, "全体の設定と同じになったプロジェクトのタブ");
  } finally {
    for (const id of ids) await page.request.delete(`/api/projects/${id}`);
  }
});
