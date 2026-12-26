#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

const isTestFile = (file) =>
  /\.test\.(ts|tsx)$/.test(file) ||
  /test-support|test-fixture/.test(file) ||
  file.split(sep).includes("test");

const isSource = (file) => /\.(ts|tsx)$/.test(file) && !isTestFile(file);

function imports(file) {
  const text = readFileSync(file, "utf8");
  const specs = [];
  for (const match of text.matchAll(/(?:from|import)\s+"([^"]+)"/g)) specs.push(match[1]);
  return specs;
}

function targetPath(file, spec) {
  if (!spec.startsWith(".")) return null;
  return resolve(dirname(file), spec);
}

function repoPath(file) {
  return relative(root, file).split(sep).join("/");
}

const sourceFiles = walk(join(root, "src")).filter(isSource);

const processBoundary = [];
for (const file of sourceFiles) {
  const from = repoPath(file);
  for (const spec of imports(file)) {
    const target = targetPath(file, spec);
    if (!target) continue;
    const to = repoPath(target);
    const violation =
      (from.startsWith("src/server/") && to.startsWith("src/runner/")) ||
      (from.startsWith("src/runner/") && to.startsWith("src/server/")) ||
      (from.startsWith("src/shared/") && /^src\/(front|server|runner)\//.test(to));
    if (violation) processBoundary.push(`${from} -> ${to}`);
  }
}

const contextEdges = new Map();
const adapterImports = [];
for (const proc of ["server", "runner"]) {
  const modules = join(root, "src", proc, "modules");
  for (const file of walk(modules).filter(isSource)) {
    const rel = relative(modules, file);
    const [fromContext] = rel.split(sep);
    for (const spec of imports(file)) {
      const target = targetPath(file, spec);
      if (!target) continue;
      const targetRel = relative(modules, target);
      if (targetRel.startsWith("..")) continue;
      const [toContext] = targetRel.split(sep);
      if (toContext === fromContext) continue;
      const key = `${proc}: ${fromContext} -> ${toContext}`;
      const entry = contextEdges.get(key) ?? { count: 0, examples: [] };
      entry.count += 1;
      if (entry.examples.length < 3) entry.examples.push(`${repoPath(file)}: ${spec}`);
      contextEdges.set(key, entry);
      if (targetRel.split(sep).includes("adapter"))
        adapterImports.push(`${proc}: ${repoPath(file)} -> ${repoPath(target)}`);
    }
  }
}

function cyclesFor(proc) {
  const graph = new Map();
  for (const key of contextEdges.keys()) {
    const [p, edge] = key.split(": ");
    if (p !== proc) continue;
    const [from, to] = edge.split(" -> ");
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from).add(to);
  }
  const found = new Set();
  const visit = (node, stack) => {
    if (stack.includes(node)) {
      const cycle = stack.slice(stack.indexOf(node));
      const canonical = [...cycle].sort().join("|");
      found.add(canonical);
      return;
    }
    for (const next of graph.get(node) ?? []) visit(next, [...stack, node]);
  };
  for (const node of graph.keys()) visit(node, []);
  return [...found].map((item) => item.split("|"));
}

const largeFiles = sourceFiles
  .map((file) => ({ file: repoPath(file), lines: readFileSync(file, "utf8").split("\n").length }))
  .sort((left, right) => right.lines - left.lines)
  .slice(0, 15);

const docFiles = walk(join(root, "docs")).filter((file) => file.endsWith(".md"));
const missingPaths = new Map();
for (const file of docFiles) {
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/`(src\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|mjs))`/g)) {
    const path = match[1];
    if (path.includes("*") || path.includes("<")) continue;
    if (existsSync(join(root, path))) continue;
    const where = repoPath(file);
    const list = missingPaths.get(path) ?? [];
    list.push(where);
    missingPaths.set(path, list);
  }
}

const allFiles = walk(join(root, "src"));
const count = (pattern) => allFiles.filter((file) => pattern.test(file)).length;
const e2e = walk(join(root, "e2e")).filter((file) => file.endsWith(".spec.ts")).length;

console.log("# mantra architecture audit");
console.log("");
console.log("## Process boundary imports");
console.log(processBoundary.length ? processBoundary.join("\n") : "none");
console.log("");
console.log("## Context dependencies");
for (const [key, entry] of [...contextEdges.entries()].sort())
  console.log(`${key} (${entry.count})`);
console.log("");
console.log("## Context cycles");
for (const proc of ["server", "runner"]) {
  const cycles = cyclesFor(proc);
  console.log(
    `${proc}: ${cycles.length ? cycles.map((cycle) => cycle.join(" <-> ")).join("; ") : "none"}`,
  );
}
console.log("");
console.log("## Cross-context adapter imports");
console.log(adapterImports.length ? adapterImports.join("\n") : "none");
console.log("");
console.log("## Largest source files");
for (const entry of largeFiles) console.log(`${entry.lines}\t${entry.file}`);
console.log("");
console.log("## Missing source paths in docs");
if (missingPaths.size === 0) console.log("none");
else
  for (const [path, where] of [...missingPaths.entries()].sort())
    console.log(`${path} (${where.slice(0, 3).join(", ")}${where.length > 3 ? ", ..." : ""})`);
console.log("");
console.log("## Test inventory");
console.log(`unit/integration files: ${count(/\.test\.(ts|tsx)$/)}`);
console.log(`property tests: ${count(/\.prop\.test\./)}`);
console.log(`integration tests: ${count(/\.integration\.test\./)}`);
console.log(`e2e specs: ${e2e}`);
