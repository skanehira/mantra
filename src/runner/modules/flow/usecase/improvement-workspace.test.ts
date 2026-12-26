import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { workspaceRoots } from "./improvement-workspace";

it("個人の指示の作業場所の roots は対象のパスだけにし、ほかの直す先は作業場所のルートにする", () => {
  expect(
    workspaceRoots("/work", { target: "personal", personalPaths: ["agents", "single.md"] }),
  ).toEqual([join("/work", "agents"), join("/work", "single.md")]);
  expect(workspaceRoots("/work", { target: "personal", personalPaths: [] })).toEqual(["/work"]);
  for (const target of ["harness", "project", "app"] as const)
    expect(workspaceRoots("/work", { target, personalPaths: ["agents"] })).toEqual(["/work"]);
});
