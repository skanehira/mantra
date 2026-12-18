import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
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

async function register(page: Page, name: string) {
  const path = join(process.env.SUKUNA_E2E_HOME!, name);
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "-b", "main"]);
  const registered = await page.request.post("/api/projects", {
    data: { path, workspaceId: "01J0000000000000000000000W" },
  });
  expect(registered.ok()).toBe(true);
  const { project } = (await registered.json()) as { project: { id: string } };
  return project.id;
}

async function projectState(page: Page, id: string) {
  const response = await page.request.get(`/api/projects/${id}`);
  expect(response.ok()).toBe(true);
  return response.json();
}

test("エージェントを Codex に替えると、モデルの既定と選択肢が替わる", async ({ page }) => {
  const id = await register(page, "agent-settings");
  const current = await projectState(page, id);
  const patched = await page.request.patch(`/api/projects/${id}`, {
    data: {
      model: "sonnet",
      expectedAgent: current.agent,
      expectedApiProvider: current.apiProvider,
      expectedResolvedAgent: current.resolvedAgent,
      expectedResolvedApiProvider: current.resolvedApiProvider,
    },
  });
  expect(patched.ok()).toBe(true);

  await page.goto(`/settings?project=${encodeURIComponent(id)}`);
  const settings = page.getByRole("region", { name: "設定" });
  await expect(settings.getByRole("button", { name: "エージェント" })).toBeFocused();
  const agents = await openSetting(page, "エージェント");
  await expect(
    agents.getByRole("menuitemradio", { checked: true, name: "全体の設定と同じ (Claude Code)" }),
  ).toBeVisible();
  await capture(page, "Claude Code を使っているプロジェクトのエージェントの選択肢");

  await agents.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  await expect(agents).toBeHidden();
  await expect(settings.getByText(/^全体の設定と同じ/)).toBeVisible();
  await capture(page, "Codex に切り替えた後の設定");

  const models = await openSetting(page, "モデル");
  await expect(models.getByRole("menuitemradio", { checked: true })).toBeVisible();
  await expect(models.getByRole("menuitemradio", { name: /GPT-6.2 Sol/ })).toBeVisible();
  await capture(page, "Codex のモデルの選択肢");
  await page.request.delete(`/api/projects/${id}`);
});

test("（US-096）設定の全体でエージェントを Codex にすると、全体の設定と同じプロジェクトのタブと新しい会話に届く", async ({
  page,
}) => {
  const id = await register(page, "global-agent");
  try {
    await page.goto(`/settings?project=${encodeURIComponent(id)}`);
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
      data: { agent: "claude", apiProvider: "default", model: null },
    });
    await page.request.delete(`/api/projects/${id}`);
  }
});

test("（US-097）設定の全体で Ollama Cloud を選ぶと既定のモデルになり、別のツール対応モデルも選べる", async ({
  page,
}) => {
  const id = await register(page, "global-cloud");
  try {
    await page.goto(`/settings?project=${encodeURIComponent(id)}`);
    const settings = page.getByRole("region", { name: "設定" });
    await settings.getByRole("tab", { name: "全体" }).click();
    await capture(page, "全体の設定を開いた初期表示");
    const providers = await openSetting(page, "API プロバイダー");
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/settings/agent" &&
        response.request().method() === "PUT",
    );
    await providers.getByRole("menuitemradio", { name: "Ollama Cloud" }).click();
    expect((await saved).ok()).toBe(true);
    const modelButton = settings.getByRole("button", { name: "モデル" });
    await expect(modelButton).toHaveText(/^deepseek-v4\.1-flash:1214/);
    await capture(page, "全体の設定で Ollama Cloud を選び既定のモデルが入った状態");
    const models = await openSetting(page, "モデル");
    await expect(models.getByRole("menuitemradio", { name: /qwen3:cloud/ })).toBeVisible();
    const changed = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/settings/agent" &&
        response.request().method() === "PUT",
    );
    await models.getByRole("menuitemradio", { name: /qwen3:cloud/ }).click();
    expect((await changed).ok()).toBe(true);
    await expect(modelButton).toHaveText(/^qwen3:cloud/);
    await capture(page, "全体の設定で別の Ollama Cloud のモデルを選んだ状態");
  } finally {
    await page.request.put("/api/settings/agent", {
      data: { agent: "claude", apiProvider: "default", model: null },
    });
    await page.request.delete(`/api/projects/${id}`);
  }
});

test("（US-097）プロジェクトで Ollama Cloud のモデルを個別に選ぶと、新しい会話でそのモデルを使い、全体設定と他のプロジェクトは変わらない", async ({
  page,
}) => {
  const first = await register(page, "project-cloud-a");
  const second = await register(page, "project-cloud-b");
  try {
    await page.goto(`/settings?project=${encodeURIComponent(first)}`);
    const settings = page.getByRole("region", { name: "設定" });
    await expect(settings.getByRole("button", { name: "エージェント" })).toBeFocused();
    await capture(page, "プロジェクトの設定を開いた初期表示");
    const providers = await openSetting(page, "API プロバイダー");
    const firstSave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/projects/${first}` &&
        response.request().method() === "PATCH",
    );
    await providers.getByRole("menuitemradio", { name: "Ollama Cloud" }).click();
    expect((await firstSave).ok()).toBe(true);
    const modelButton = settings.getByRole("button", { name: "モデル" });
    await expect(modelButton).toHaveText(/^deepseek-v4\.1-flash:1214/);
    await capture(page, "プロジェクトで Ollama Cloud を選び既定のモデルになった状態");
    const models = await openSetting(page, "モデル");
    const secondSave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/projects/${first}` &&
        response.request().method() === "PATCH",
    );
    await models.getByRole("menuitemradio", { name: /qwen3:cloud/ }).click();
    expect((await secondSave).ok()).toBe(true);
    await expect(modelButton).toHaveText(/^qwen3:cloud/);
    await capture(page, "プロジェクトで Ollama Cloud の別モデルを選んだ状態");

    await page.goto(`/settings?project=${encodeURIComponent(second)}`);
    await expect(settings.getByRole("button", { name: "API プロバイダー" })).toHaveText(
      /^全体の設定と同じ \(デフォルト\)/,
    );
    await settings.getByRole("tab", { name: "全体" }).click();
    await expect(settings.getByRole("button", { name: "API プロバイダー" })).toHaveText(
      /^デフォルト/,
    );

    await page.goto("/");
    const inbox = page.getByRole("region", { name: "一覧", exact: true });
    await expect(inbox.getByRole("listbox")).toBeFocused();
    await startInProjectDirectory(page, "project-cloud-a");
    await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
    const conversation = page.getByRole("region", { name: /^会話: / });
    await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
    await page.keyboard.press("i");
    await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
    await page.keyboard.insertText("使用量を測る クラウド");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(conversation.getByText("クラウドで動きました。", { exact: true })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Ollama Cloud / qwen3:cloud");
    await capture(page, "プロジェクトの Ollama Cloud のモデルで動く新しい会話");
  } finally {
    await page.request.delete(`/api/projects/${first}`);
    await page.request.delete(`/api/projects/${second}`);
  }
});

test("（US-097）設定の全体で「すべてのプロジェクトで全体の設定を使う」を押すと確認が出て、確定すると登録中のプロジェクトが全体の設定と同じになる", async ({
  page,
}) => {
  const ids: string[] = [];
  for (const name of ["all-projects-a", "all-projects-b"]) {
    const id = await register(page, name);
    ids.push(id);
    const current = await projectState(page, id);
    const changed = await page.request.patch(`/api/projects/${id}`, {
      data: {
        agent: "claude",
        expectedAgent: current.agent,
        expectedApiProvider: current.apiProvider,
        expectedResolvedAgent: current.resolvedAgent,
        expectedResolvedApiProvider: current.resolvedApiProvider,
      },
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

test("（US-095）PC の設定で利用量を見ると、同じ会話で変えた接続先とモデルの組ごとにトークン数が表示され、開き直しても変わらない", async ({
  page,
}) => {
  const created = await page.request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const url = `/conversations/${conversation.id}`;
  await page.goto(url);
  const keyboard = page
    .getByRole("region", { name: /^会話:/ })
    .getByRole("textbox", { name: "バッファ" });
  await expect(keyboard).toBeFocused();
  await capture(page, "会話を開いた初期表示");
  const replies: Record<string, number> = {};
  const send = async (text: string, reply: string) => {
    replies[reply] = (replies[reply] ?? 0) + 1;
    await page.keyboard.press("i");
    await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
    await page.keyboard.insertText(text);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(page.getByText(reply, { exact: true })).toHaveCount(replies[reply]!);
  };
  await send("使用量を測る デフォルト", "デフォルトで動きました。");
  const switchTo = async (provider: string, model?: string) => {
    await page.keyboard.press("Space");
    await page.keyboard.press(",");
    const dialog = page.getByRole("dialog", { name: "会話の設定" });
    await dialog.getByRole("combobox", { name: "API プロバイダー" }).selectOption(provider);
    if (model) await dialog.getByRole("combobox", { name: "モデル" }).selectOption(model);
    const switched = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/conversations/${conversation.id}/agent` &&
        response.request().method() === "PUT",
    );
    await dialog.getByRole("button", { name: "切り替える" }).click();
    expect((await switched).ok()).toBe(true);
    await dialog.getByRole("button", { name: "閉じる" }).click();
  };
  await switchTo("ollama-cloud");
  await send("使用量を測る クラウド", "クラウドで動きました。");
  await switchTo("ollama-cloud", "qwen3:cloud");
  await send("使用量を測る クラウド", "クラウドで動きました。");

  await page.goto("/settings?project=e2e-shop-api");
  const settings = page.getByRole("region", { name: "設定" });
  await settings.getByRole("button", { name: "利用量を見る" }).click();
  const usage = page.getByRole("region", { name: "利用量" });
  const lines = usage.getByRole("listbox");
  await expect(
    lines.getByRole("option", { name: /Ollama Cloud.*deepseek-v4\.1-flash:1214.*4\.0k.*4\.0k/ }),
  ).toBeVisible();
  await expect(
    lines.getByRole("option", { name: /Ollama Cloud.*qwen3:cloud.*4\.0k.*4\.0k/ }),
  ).toBeVisible();
  await expect(
    lines.getByRole("option", { name: /デフォルト.*claude-opus-5-5.*2\.0k.*2\.0k/ }),
  ).toBeVisible();
  await expect(lines).not.toContainText("$");
  await expect(usage).not.toContainText("料金");
  await capture(page, "プロバイダーとモデル別にトークン数が分かれた利用量画面");
  await page.reload();
  await expect(
    page
      .getByRole("region", { name: "利用量" })
      .getByRole("option", { name: /qwen3:cloud.*4\.0k/ }),
  ).toBeVisible();
});
