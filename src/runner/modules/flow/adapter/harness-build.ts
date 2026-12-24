import { err, ok } from "neverthrow";
import { runCommand } from "../../../../shared/command";
import type { HarnessBuild } from "../domain/harness-build-port";

const buildTimeoutMs = 300_000;

export function createHarnessBuild(
  options: { stop?: AbortSignal; timeoutMs?: number } = {},
): HarnessBuild {
  const stop = options.stop ?? new AbortController().signal;
  return {
    async build(workspace) {
      const result = await runCommand(
        "deno",
        ["run", "-A", "harness/tools/build-codex-agents.ts"],
        {
          cwd: workspace,
          signal: AbortSignal.any([stop, AbortSignal.timeout(options.timeoutMs ?? buildTimeoutMs)]),
        },
      );
      if (result.exitCode === 0) return ok(undefined);
      const lines = `${result.stderr}\n${result.stdout}`
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      return err({ message: lines.at(-1) ?? `終了コード ${result.exitCode}` });
    },
  };
}
