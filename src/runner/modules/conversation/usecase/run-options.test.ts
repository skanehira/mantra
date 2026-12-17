import { expect, it } from "vite-plus/test";
import { runtimeHarness } from "./run-options";

const current = {
  name: "fork",
  version: null,
  path: "/versions/abc",
  commit: "a".repeat(40),
  preparedAt: 0,
};

it.each([
  {
    agent: "claude",
    directories: ["/versions/abc/codex", "/versions/abc/claude"],
    path: "/versions/abc/claude",
  },
  { agent: "codex", directories: ["/versions/abc/codex"], path: "/versions/abc/codex" },
  { agent: "codex", directories: [], path: "/versions/abc" },
] as const)(
  "（US-086）生成物が $directories の版では $agent に $path と版の情報を渡す",
  ({ agent, directories, path }) => {
    expect(
      runtimeHarness(current, agent, (dir) => directories.some((entry) => entry === dir)),
    ).toEqual({
      name: "fork",
      version: null,
      path,
    });
  },
);
