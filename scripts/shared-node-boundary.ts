import { readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nodeBuiltins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
const nodeOnlyPackages = ["better-sqlite3", "sharp", "node-pty", "drizzle-orm"];

export const nodeOnlySharedModules = [
  "src/shared/activity/stage-store.ts",
  "src/shared/command.ts",
  "src/shared/conversation/event-storage.ts",
  "src/shared/conversation/sqlite-agent-switch.ts",
  "src/shared/conversation/sqlite-draft.ts",
  "src/shared/conversation/sqlite-public-conversation.ts",
  "src/shared/conversation/sqlite-question.ts",
  "src/shared/db/migrate.ts",
  "src/shared/db/open.ts",
  "src/shared/db/restore-state.ts",
  "src/shared/db/schema.ts",
  "src/shared/db/startup.ts",
  "src/shared/db/test-helpers.ts",
  "src/shared/env.ts",
  "src/shared/gh/gh-runner.ts",
  "src/shared/gh/scripted-gh.ts",
  "src/shared/images/store.ts",
  "src/shared/improvements/diff-hash.ts",
  "src/shared/improvements/item-diff.ts",
  "src/shared/improvements/read-repository.ts",
  "src/shared/lessons/lesson-read-repository.ts",
  "src/shared/progress/done-work.ts",
  "src/shared/progress/sqlite-timeline.ts",
  "src/shared/progress/test-helpers.ts",
  "src/shared/project/sqlite-project-run-activity.ts",
  "src/shared/project/stop-targets.ts",
  "src/shared/settings/backup-chunks.ts",
  "src/shared/settings/backup-codec.ts",
  "src/shared/settings/backup-retention.ts",
  "src/shared/settings/backup-store.ts",
  "src/shared/settings/update-result-file.ts",
  "src/shared/stock-send-receipts.ts",
  "src/shared/workspace/file-kind.ts",
  "src/shared/workspace/fs.ts",
  "src/shared/workspace/git-cli.ts",
  "src/shared/workspace/git-registration.ts",
  "src/shared/workspace/git-types.ts",
  "src/shared/workspace/isolated-merge-tree.ts",
  "src/shared/workspace/owned-worktree-directory.ts",
  "src/shared/workspace/path-guard.ts",
  "src/shared/workspace/read-file.ts",
  "src/shared/workspace/recorded-lock.ts",
  "src/shared/workspace/sqlite-worktree-activity.ts",
  "src/shared/workspace/workspace-context.ts",
  "src/shared/workspace/worktree-conversation.ts",
] as const;

export const sharedNodeBoundaryPatterns = nodeOnlySharedModules.map(
  (modulePath) => `**/${modulePath.slice("src/".length).replace(/\.ts$/, "")}`,
);

const staticFrom = /^[ \t]*(?:import|export)\s+(?:type\s+)?[^;]*?from\s*["']([^"']+)["']/gm;
const sideEffect = /^[ \t]*import\s*["']([^"']+)["']/gm;
const dynamicImport = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;

function isNodeOnlySpecifier(specifier: string): boolean {
  if (nodeBuiltins.has(specifier)) return true;
  return nodeOnlyPackages.some((pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`));
}

function resolveRelative(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), specifier);
  for (const candidate of [`${base}.ts`, base, join(base, "index.ts")]) {
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
  }
  return null;
}

function importSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  for (const pattern of [staticFrom, sideEffect, dynamicImport]) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) specifiers.push(match[1]!);
  }
  return specifiers;
}

export function collectNodeOnlySharedModules(root = repositoryRoot): string[] {
  const sharedRoot = join(root, "src", "shared");
  const sharedFiles = readdirSync(sharedRoot, { recursive: true })
    .map((entry) => join(sharedRoot, String(entry)))
    .filter(
      (path) => path.endsWith(".ts") && !path.endsWith(".test.ts") && statSync(path).isFile(),
    );
  const parsed = new Map<string, { deps: string[]; nodeOnly: boolean }>();
  const queue = [...sharedFiles];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (parsed.has(file)) continue;
    const deps: string[] = [];
    let nodeOnly = false;
    for (const specifier of importSpecifiers(readFileSync(file, "utf8"))) {
      if (isNodeOnlySpecifier(specifier)) nodeOnly = true;
      const resolved = resolveRelative(file, specifier);
      if (!resolved) continue;
      deps.push(resolved);
      if (!parsed.has(resolved)) queue.push(resolved);
    }
    parsed.set(file, { deps, nodeOnly });
  }
  const nodeOnly = new Set<string>();
  for (const [file, entry] of parsed) if (entry.nodeOnly) nodeOnly.add(file);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [file, entry] of parsed) {
      if (nodeOnly.has(file)) continue;
      if (entry.deps.some((dep) => nodeOnly.has(dep))) {
        nodeOnly.add(file);
        changed = true;
      }
    }
  }
  const shared = new Set(sharedFiles);
  return [...nodeOnly]
    .filter((file) => shared.has(file))
    .map((file) => relative(root, file).split(sep).join("/"))
    .sort();
}
