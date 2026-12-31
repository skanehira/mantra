import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vite-plus/test";
import { parse } from "yaml";

it("pre-push は PATH に別の vp があっても作業ツリーの vp で check と build を実行する", () => {
  const root = mkdtempSync(join(tmpdir(), "mantra-lefthook-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "worktree");
  const bin = join(cwd, "node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  const stub = (file: string, label: string) =>
    writeFileSync(file, `#!/bin/sh\nif read -r ref; then exit 1; fi\necho "${label} $*"\n`, {
      mode: 0o755,
    });
  stub(join(root, "vp"), "other");
  stub(join(root, "deno"), "deno");
  stub(join(bin, "vp"), "local");

  const yaml = readFileSync(new URL("../lefthook.yml", import.meta.url), "utf8");
  const jobs: { run: string }[] = parse(yaml)["pre-push"].jobs;
  const output = jobs.map(({ run }) =>
    execSync(run, { cwd, env: { PATH: root }, input: "ref\n", encoding: "utf8" }),
  );

  expect(output).toEqual([
    "local check\n",
    "deno run -A harness/tools/build-codex-agents.ts --check\n",
    "local build\n",
  ]);
});
