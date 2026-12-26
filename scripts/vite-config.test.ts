import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

type BuildConfig = {
  environments: Record<string, { build: { outDir: string } }>;
};

async function loadConfig(buildOutDir: string | undefined): Promise<BuildConfig> {
  if (buildOutDir === undefined) delete process.env.MANTRA_BUILD_OUT_DIR;
  else process.env.MANTRA_BUILD_OUT_DIR = buildOutDir;
  vi.resetModules();
  const module = await import("../vite.config");
  return module.default as unknown as BuildConfig;
}

afterEach(() => {
  delete process.env.MANTRA_BUILD_OUT_DIR;
  vi.resetModules();
});

describe("ビルドの出力先", () => {
  it("MANTRA_BUILD_OUT_DIR が無ければ各環境の出力先は dist の下になる", async () => {
    const config = await loadConfig(undefined);
    expect(config.environments.client.build.outDir).toBe("dist/client");
    expect(config.environments.server.build.outDir).toBe("dist/server");
    expect(config.environments.restore.build.outDir).toBe("dist/server");
    expect(config.environments.update.build.outDir).toBe("dist/server");
    expect(config.environments.runner.build.outDir).toBe("dist/runner");
  });

  it.each([
    ["相対パス", ".mantra-prod/dist", resolve(repositoryRoot, ".mantra-prod/dist")],
    ["絶対パス", "/tmp/mantra-build-out", "/tmp/mantra-build-out"],
  ] as const)(
    "MANTRA_BUILD_OUT_DIR が%sのとき各環境の出力先はその下の client・server・runner になる",
    async (_, value, base) => {
      const config = await loadConfig(value);
      expect(config.environments.client.build.outDir).toBe(join(base, "client"));
      expect(config.environments.server.build.outDir).toBe(join(base, "server"));
      expect(config.environments.restore.build.outDir).toBe(join(base, "server"));
      expect(config.environments.update.build.outDir).toBe(join(base, "server"));
      expect(config.environments.runner.build.outDir).toBe(join(base, "runner"));
    },
  );

  it("相対パスの MANTRA_BUILD_OUT_DIR は cwd ではなくリポジトリのルートから解く", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "mantra-vite-config-"));
    const previous = process.cwd();
    try {
      process.chdir(elsewhere);
      const config = await loadConfig(".mantra-prod/dist");
      expect(config.environments.client.build.outDir).toBe(
        join(repositoryRoot, ".mantra-prod/dist/client"),
      );
      expect(config.environments.server.build.outDir).toBe(
        join(repositoryRoot, ".mantra-prod/dist/server"),
      );
      expect(config.environments.runner.build.outDir).toBe(
        join(repositoryRoot, ".mantra-prod/dist/runner"),
      );
    } finally {
      process.chdir(previous);
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
