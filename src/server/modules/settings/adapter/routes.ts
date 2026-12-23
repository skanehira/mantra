import { Hono } from "hono";
import { z } from "zod";
import { harnessRefreshInput, harnessRefreshErrors } from "../../../../shared/ipc";
import { refreshHarness } from "../usecase/refresh-harness";
import { restoreBackupIdSchema, restoreIdSchema } from "../../../../shared/settings/restore-schema";
import { harnessInputSchema } from "../../../../shared/settings/settings-schema";
import { keymapInputSchema } from "../../../../shared/settings/keymap-schema";
import type { SettingsDependencies } from "../domain/ports";
import { getSettings } from "../usecase/get-settings";
import { saveKeymap } from "../usecase/save-keymap";
import { setDefaultAgent } from "../usecase/set-default-agent";
import { defaultAgentInputSchema } from "../../../../shared/settings/default-agent";
import { invalidHarnessMessage, saveHarness } from "../usecase/save-harness";
import { keymapRevision } from "./keymap-revision";
import { improvementInputSchema } from "../../../../shared/settings/improvement";
import { saveImprovement } from "../usecase/improvement-settings";
import { outsideProd } from "../usecase/request-restore";
import { parseImplementationSkillInput } from "../../../../shared/settings/implementation-skill";
import { saveImplementationSkill } from "../usecase/implementation-skill";
import { listSkillCandidates } from "../usecase/list-skill-candidates";
import {
  boardColumnsInputSchema,
  boardColumnsInvalidMessage,
  boardColumnsSaveFailureMessage,
} from "../../../../shared/settings/board-columns";
import { saveBoardColumns } from "../usecase/save-board-columns";

export function createSettingsRoutes(deps: SettingsDependencies) {
  const app = new Hono();
  app.get("/settings", async (c) => {
    try {
      const result = await getSettings(deps);
      if (result.isErr()) return c.json({ error: result.error }, 503);
      const settings = result.value;
      return c.json(settings, 200, {
        "Cache-Control": "no-store",
        "X-Keymap-Revision": keymapRevision(settings.keymap),
      });
    } catch {
      return c.json(
        {
          error: { code: "internal", message: "設定を読み込めませんでした。読み直してください。" },
        },
        500,
      );
    }
  });
  app.put("/settings/keymap", async (c) => {
    const parsed = keymapInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        { error: { code: "invalid_input", message: "キーの割り当ての形が正しくありません。" } },
        400,
      );
    try {
      const saved = saveKeymap(parsed.data, deps, c.req.header("If-Match"));
      return saved === null
        ? c.json(
            { error: { code: "keymap_changed", message: "キーの割り当てが変更されました。" } },
            412,
          )
        : c.json(saved);
    } catch {
      return c.json(
        { error: { code: "internal", message: "キーの割り当てを保存できませんでした。" } },
        500,
      );
    }
  });
  app.put("/settings/board-columns", async (c) => {
    const parsed = boardColumnsInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: { code: "invalid_input", message: boardColumnsInvalidMessage } }, 400);
    try {
      return c.json(saveBoardColumns(parsed.data.columns, deps));
    } catch {
      return c.json({ error: { code: "internal", message: boardColumnsSaveFailureMessage } }, 500);
    }
  });
  app.put("/settings/agent", async (c) => {
    const parsed = defaultAgentInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        {
          error: {
            code: "invalid_input",
            message: "エージェント・API プロバイダー・モデルの値を確認してください。",
          },
        },
        400,
      );
    try {
      const result = await setDefaultAgent(parsed.data, deps);
      return result.ok
        ? c.json(result.value)
        : c.json({ error: result.error }, result.error.code === "runner_unavailable" ? 503 : 400);
    } catch {
      return c.json(
        { error: { code: "internal", message: "全体の AI の設定を保存できませんでした。" } },
        500,
      );
    }
  });
  app.put("/settings/harness", async (c) => {
    const parsed = harnessInputSchema.safeParse(await c.req.json().catch(() => null));
    const invalid = { error: { code: "invalid_input", message: invalidHarnessMessage } };
    if (!parsed.success) return c.json(invalid, 400);
    try {
      const saved = await saveHarness(parsed.data.repository, deps);
      return saved === null ? c.json(invalid, 400) : c.json(saved);
    } catch {
      return c.json(
        { error: { code: "internal", message: "ハーネスの設定を保存できませんでした。" } },
        500,
      );
    }
  });
  app.put("/settings/improvement", async (c) => {
    const parsed = improvementInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        {
          error: {
            code: "invalid_input",
            message:
              "個人の指示のリポジトリは owner/repo、git の URL、/ か ~/ で始まる絶対パスのどれかで、対象のパスは / で始まらず .. を含まない相対パスで書いてください。",
          },
        },
        400,
      );
    try {
      return c.json(saveImprovement(parsed.data, deps));
    } catch {
      return c.json(
        { error: { code: "internal", message: "改善の設定を保存できませんでした。" } },
        500,
      );
    }
  });
  app.put("/settings/implementation-skill", async (c) => {
    const parsed = parseImplementationSkillInput(await c.req.json().catch(() => null));
    if (!parsed.ok)
      return c.json({ error: { code: "invalid_input", message: parsed.message } }, 400);
    try {
      return c.json(saveImplementationSkill(parsed.skill, deps));
    } catch {
      return c.json(
        { error: { code: "internal", message: "実装スキルを保存できませんでした。" } },
        500,
      );
    }
  });
  app.get("/skill-candidates", async (c) => {
    const raw = c.req.query("projectId");
    const projectId = raw === undefined || raw === "" ? undefined : raw;
    try {
      const result = await listSkillCandidates(projectId, deps);
      return result.isOk() ? c.json(result.value) : c.json({ error: result.error }, 404);
    } catch {
      return c.json(
        { error: { code: "internal", message: "スキルの候補を読み込めませんでした。" } },
        500,
      );
    }
  });
  app.post("/settings/harness/refresh", async (c) => {
    const input = harnessRefreshInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: harnessRefreshErrors.invalid_input }, 400);
    try {
      const result = await refreshHarness(input.data.repository, deps);
      if (result.isOk()) return c.json({ harness: result.value });
      const status = {
        conflict: 409,
        runner_unavailable: 503,
        unsupported: 503,
        internal: 500,
      } as const;
      return c.json({ error: harnessRefreshErrors[result.error] }, status[result.error]);
    } catch {
      return c.json({ error: harnessRefreshErrors.internal }, 500);
    }
  });
  app.post("/backup/restore", async (c) => {
    const input = z
      .strictObject({ backupId: restoreBackupIdSchema })
      .safeParse(await c.req.json().catch(() => null));
    if (!input.success)
      return c.json(
        { error: { code: "invalid_input", message: "復元するバックアップを選び直してください。" } },
        400,
      );
    if (!deps.requestRestore) return c.json({ error: outsideProd }, 409);
    try {
      const result = await deps.requestRestore(input.data.backupId);
      if (result.isOk()) return c.json(result.value, 202);
      return c.json({ error: result.error }, result.error.code === "not_found" ? 404 : 409);
    } catch {
      return c.json(
        {
          error: {
            code: "internal",
            message: "復元の処理を起動できませんでした。ログを確かめてください。",
          },
        },
        500,
      );
    }
  });
  app.get("/backup/restore/:requestId", (c) => {
    const id = restoreIdSchema.safeParse(c.req.param("requestId"));
    if (!id.success)
      return c.json(
        { error: { code: "invalid_input", message: "復元の依頼を識別できませんでした。" } },
        400,
      );
    try {
      const result = deps.restoreResult?.(id.data);
      return result
        ? c.json(result, 200, { "Cache-Control": "no-store" })
        : c.json(
            {
              error: {
                code: "not_found",
                message: "この復元の結果を確認できませんでした。設定を読み直してください。",
              },
            },
            404,
            { "Cache-Control": "no-store" },
          );
    } catch {
      return c.json(
        { error: { code: "internal", message: "復元の結果を読み出せませんでした。" } },
        500,
      );
    }
  });
  return app;
}
