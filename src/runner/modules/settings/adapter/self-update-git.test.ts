import { expect, it } from "vite-plus/test";
import { createSelfUpdateGit, type GitCommandRunner } from "./self-update-git";

const FROM = "1".repeat(40);
const TARGET = "2".repeat(40);
const OTHER = "3".repeat(40);

type Result = { ok: boolean; stdout: string; stderr: string };
const ok = (stdout = ""): Result => ({ ok: true, stdout, stderr: "" });
const fail = (stderr = ""): Result => ({ ok: false, stdout: "", stderr });

function gitWith(handler: (args: string[]) => Result) {
  const calls: string[][] = [];
  const run: GitCommandRunner = async (_repository, args) => {
    calls.push(args);
    return handler(args);
  };
  return { git: createSelfUpdateGit(run), calls };
}

it("既定ブランチは origin/HEAD から求め、求められなければ main とする", async () => {
  const branch = (result: Result) =>
    gitWith((args) => (args[0] === "symbolic-ref" ? result : fail())).git.defaultBranch("/repo");

  expect(await branch(ok("origin/trunk\n"))).toBe("trunk");
  expect(await branch(ok("main\n"))).toBe("main");
  expect(await branch({ ok: false, stdout: "origin/trunk\n", stderr: "" })).toBe("main");
  expect(await branch(fail())).toBe("main");
});

it("今のブランチは detached HEAD なら null を返す", async () => {
  const branch = (result: Result) =>
    gitWith((args) => (args[0] === "symbolic-ref" ? result : fail())).git.currentBranch("/repo");

  expect(await branch(ok("feature\n"))).toBe("feature");
  expect(await branch(fail())).toBeNull();
  expect(await branch(ok("\n"))).toBeNull();
});

it("追跡しているファイルの変更は status の出力で判断する", async () => {
  const changed = (result: Result) =>
    gitWith((args) => (args[0] === "status" ? result : fail())).git.hasTrackedChanges("/repo");

  expect(await changed(ok(" M README.md\n"))).toBe(true);
  expect(await changed(ok(""))).toBe(false);
  expect(await changed(ok("  \n"))).toBe(false);
  expect(await changed(fail())).toBe(false);
});

it("origin の取得は成功したかで判断する", async () => {
  const { git, calls } = gitWith((args) => (args[0] === "fetch" ? ok() : fail()));

  expect(await git.fetchOrigin("/repo", "main")).toBe(true);
  expect(calls).toEqual([["fetch", "origin", "main"]]);
  const failed = gitWith(() => fail()).git;
  expect(await failed.fetchOrigin("/repo", "main")).toBe(false);
});

it("tip は完全なコミット ID のときだけ返す", async () => {
  const tip = (result: Result) =>
    gitWith((args) => (args[0] === "rev-parse" ? result : fail())).git.tip(
      "/repo",
      "refs/heads/main",
    );

  expect(await tip(ok(`${FROM}\n`))).toBe(FROM);
  expect(await tip(ok(`${"a".repeat(64)}\n`))).toBe("a".repeat(64));
  expect(await tip(ok("abc123\n"))).toBeNull();
  expect(await tip(ok(`${FROM}0\n`))).toBeNull();
  expect(await tip({ ok: false, stdout: `${FROM}\n`, stderr: "" })).toBeNull();
  expect(await tip(fail())).toBeNull();
});

it("祖先かどうかは merge-base --is-ancestor の成否で判断する", async () => {
  const { git, calls } = gitWith((args) =>
    args[0] === "merge-base" ? (args[2] === FROM ? ok() : fail()) : fail(),
  );

  expect(await git.isAncestor("/repo", FROM, TARGET)).toBe(true);
  expect(await git.isAncestor("/repo", OTHER, TARGET)).toBe(false);
  expect(calls).toEqual([
    ["merge-base", "--is-ancestor", FROM, TARGET],
    ["merge-base", "--is-ancestor", OTHER, TARGET],
  ]);
});

it("依存の定義の差分は diff の出力が空でないかで判断する", async () => {
  const { git, calls } = gitWith((args) => (args[0] === "diff" ? ok("package.json\n") : fail()));

  expect(await git.dependencyDefinitionChanged("/repo", FROM, TARGET)).toBe(true);
  expect(calls).toEqual([
    [
      "diff",
      "--name-only",
      FROM,
      TARGET,
      "--",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "patches",
    ],
  ]);
  expect(
    await gitWith((args) => (args[0] === "diff" ? ok("") : fail())).git.dependencyDefinitionChanged(
      "/repo",
      FROM,
      TARGET,
    ),
  ).toBe(false);
  expect(await gitWith(() => fail()).git.dependencyDefinitionChanged("/repo", FROM, TARGET)).toBe(
    false,
  );
});

it("切り替えの可否は今のブランチと追跡しているファイルの変更を確かめる", async () => {
  const verify = (handler: (args: string[]) => Result) =>
    gitWith(handler).git.verifySwitchable("/repo", "main", TARGET);

  expect(await verify((args) => (args[0] === "symbolic-ref" ? ok("work\n") : fail()))).toEqual({
    ok: false,
    reason: "既定ブランチで動いていないので、切り替えをやめます。",
  });
  expect(
    await verify((args) => {
      if (args[0] === "symbolic-ref") return ok("main\n");
      if (args[0] === "status") return ok(" M README.md\n");
      return fail();
    }),
  ).toEqual({
    ok: false,
    reason: "追跡しているファイルに変更があるので、切り替えをやめます。",
  });
});

it("増えるファイルと追跡していないファイルを確かめられなければ切り替えをやめる", async () => {
  const verify = (handler: (args: string[]) => Result) =>
    gitWith(handler).git.verifySwitchable("/repo", "main", TARGET);

  expect(
    await verify((args) => {
      if (args[0] === "symbolic-ref") return ok("main\n");
      if (args[0] === "status") return ok("");
      return fail();
    }),
  ).toEqual({
    ok: false,
    reason: "対象で増えるファイルを確かめられなかったので、切り替えをやめます。",
  });
  expect(
    await verify((args) => {
      if (args[0] === "symbolic-ref") return ok("main\n");
      if (args[0] === "status") return ok("");
      if (args[0] === "diff") return ok("");
      return fail();
    }),
  ).toEqual({
    ok: false,
    reason: "追跡していないファイルを確かめられなかったので、切り替えをやめます。",
  });
});

it("追跡していないファイルとの衝突は改行を含む名前でも NUL で分けて判断する", async () => {
  const verify = (added: string[], untracked: string[]) => {
    const { git } = gitWith((args) => {
      if (args[0] === "symbolic-ref") return ok("main\n");
      if (args[0] === "status") return ok("");
      if (args[0] === "diff")
        return ok(
          args.includes("-z") ? added.map((path) => `${path}\0`).join("") : `${added.join("\n")}\n`,
        );
      if (args[0] === "ls-files")
        return ok(
          args.includes("-z")
            ? untracked.map((path) => `${path}\0`).join("")
            : `${untracked.join("\n")}\n`,
        );
      return fail();
    });
    return git.verifySwitchable("/repo", "main", TARGET);
  };

  expect(await verify(["dir/a\nb.txt"], ["dir/a\nb.txt"])).toEqual({
    ok: false,
    reason:
      "対象で増えるファイルと同じ名前の追跡していないファイルがあるので、切り替えをやめます: dir/a\nb.txt",
  });
  expect(await verify(["dir/a\nb.txt"], ["dir/a", "b.txt"])).toEqual({ ok: true });
  expect(await verify(["dir/a\nb.txt"], ["other.txt"])).toEqual({ ok: true });
});
