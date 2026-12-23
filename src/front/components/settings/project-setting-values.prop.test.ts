import { expect } from "vite-plus/test";
import { fc, test } from "@fast-check/vitest";
import type { ProjectSettings } from "../../../shared/api/project";
import { projectField, projectPatch, projectSettings } from "./project-setting-values";

const nameArbitrary = fc
  .array(fc.constantFrom("a", "7", "-", "_", "東", "京"), { minLength: 1, maxLength: 40 })
  .map((characters) => characters.join(""));

const editable = fc.record({
  agent: fc.constantFrom(null, "claude", "codex"),
  model: fc.constantFrom(null, "opus", "sonnet", "haiku"),
  modelApiProvider: fc.constantFrom(null, "default"),
  permissionMode: fc.constantFrom("bypassPermissions", "acceptEdits", "default"),
  name: nameArbitrary,
  defaultBranch: nameArbitrary.map((value) => `feature/${value}`),
});

const providers = fc.constantFrom("default", "ollama-cloud", "fireworks");

test.prop([editable, providers, providers])(
  "設定の欄の値を変えずに保存すると、表示していた値と同じ値を送る",
  (values, provider, resolvedProvider) => {
    const agent = values.agent ?? "claude";
    const apiProvider = agent === "codex" ? null : provider;
    const resolvedApiProvider = agent === "codex" ? null : resolvedProvider;
    const individual =
      values.model !== null &&
      (agent === "codex" || (values.modelApiProvider ?? "default") === resolvedApiProvider);
    const project: ProjectSettings = {
      ...values,
      apiProvider,
      modelApiProvider: agent === "claude" ? values.modelApiProvider : null,
      resolvedAgent: agent,
      resolvedApiProvider,
      resolvedModel: individual ? values.model : null,
      id: "fixture",
      path: "/tmp/fixture",
      settingsRevision: 0,
      stopTargetCount: 0,
    };
    for (const setting of projectSettings) {
      if (setting.key === "path") continue;
      if (setting.key === "apiProvider" && agent === "codex") continue;
      const field = projectField(setting, project);
      const patch = projectPatch(field.name, field.value);
      if (setting.key === "agent")
        expect(patch).toEqual({ id: "fixture", patch: { agent: values.agent } });
      else if (setting.key === "apiProvider")
        expect(patch).toEqual({ id: "fixture", patch: { apiProvider } });
      else if (setting.key === "model")
        expect(patch).toEqual({
          id: "fixture",
          patch: { model: individual ? values.model : null },
        });
      else expect(patch).toEqual({ id: "fixture", patch: { [setting.key]: values[setting.key] } });
    }
  },
);
