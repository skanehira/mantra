import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createShellCompletionWorker, type ShellCompletionWorker } from "./shell-completion-worker";

const zsh = existsSync("/bin/zsh");

describe.skipIf(!zsh)("本物の zsh の補完", () => {
  let root = "";
  let worker: ShellCompletionWorker | undefined;

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = "";
  });

  function setup(zshenv = "", zshrc = "") {
    root = mkdtempSync(join(tmpdir(), "mantra-zsh-completion-"));
    const home = join(root, "home");
    const project = join(root, "project");
    mkdirSync(home);
    mkdirSync(project);
    mkdirSync(join(project, "src"));
    writeFileSync(join(home, ".zshenv"), zshenv);
    writeFileSync(join(home, ".zshrc"), zshrc);
    worker = createShellCompletionWorker({
      env: { ...process.env, HOME: home, SHELL: "/bin/zsh" },
      home,
      shell: "/bin/zsh",
    });
    return { home, project };
  }

  it("zsh の標準の補完から git p の候補を zsh の順で返し、ディレクトリの候補に / と印を付ける", async () => {
    const { project } = setup();
    const result = await worker!.complete({ id: "r1", cwd: project, text: "git p" });
    expect(result.status).toBe("listed");
    if (result.status !== "listed") return;
    expect(result.candidates.map((candidate) => candidate.text).slice(0, 4)).toEqual([
      "pull",
      "push",
      "pack-refs",
      "prune",
    ]);
    const directory = await worker!.complete({ id: "r2", cwd: project, text: "cat sr" });
    expect(directory.status).toBe("listed");
    if (directory.status === "listed")
      expect(directory.candidates).toContainEqual({ text: "src/", directory: true });
  });

  it("利用者の .zshenv を読み、.zshrc に書いた別名と補完の設定は読まない", async () => {
    const { home, project } = setup();
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin", "shop-zshenv-cmd"), "#!/bin/sh\n");
    chmodSync(join(home, "bin", "shop-zshenv-cmd"), 0o755);
    writeFileSync(join(home, ".zshenv"), 'export PATH="$HOME/bin:$PATH"\n');
    writeFileSync(
      join(home, ".zshrc"),
      "alias show=cat\nzstyle ':completion:*:*:git:*' user-commands hiddencmd:'hidden'\n",
    );
    await worker!.close();
    worker = createShellCompletionWorker({
      env: { ...process.env, HOME: home, SHELL: "/bin/zsh" },
      home,
      shell: "/bin/zsh",
    });
    const command = await worker.complete({ id: "r1", cwd: project, text: "shop-zshenv" });
    expect(command.status).toBe("listed");
    if (command.status === "listed")
      expect(command.candidates.map((candidate) => candidate.text)).toContain("shop-zshenv-cmd");
    const hidden = await worker.complete({ id: "r2", cwd: project, text: "git hid" });
    expect(hidden.status).toBe("listed");
    if (hidden.status === "listed")
      expect(hidden.candidates.map((candidate) => candidate.text)).not.toContain("hiddencmd");
    const alias = await worker.complete({ id: "r3", cwd: project, text: "sh" });
    expect(alias.status).toBe("listed");
    if (alias.status === "listed")
      expect(alias.candidates.map((candidate) => candidate.text)).not.toContain("show");
  });

  it(".zshenv に書いた補完の設定は読み、.zshenv の変更はプロセスを作り直すまで反映しない", async () => {
    const { home, project } = setup(
      "zstyle ':completion:*:*:git:*' user-commands shopcmd:'shop command'\n",
    );
    const listed = await worker!.complete({ id: "r1", cwd: project, text: "git shop" });
    expect(listed.status).toBe("listed");
    if (listed.status === "listed")
      expect(listed.candidates.map((candidate) => candidate.text)).toContain("shopcmd");
    writeFileSync(
      join(home, ".zshenv"),
      "zstyle ':completion:*:*:git:*' user-commands newcmd:'new command'\n",
    );
    const cached = await worker!.complete({ id: "r2", cwd: project, text: "git new" });
    expect(cached.status).toBe("listed");
    if (cached.status === "listed")
      expect(cached.candidates.map((candidate) => candidate.text)).not.toContain("newcmd");
    await worker!.close();
    worker = createShellCompletionWorker({
      env: { ...process.env, HOME: home, SHELL: "/bin/zsh" },
      home,
      shell: "/bin/zsh",
    });
    const restarted = await worker.complete({ id: "r3", cwd: project, text: "git new" });
    expect(restarted.status).toBe("listed");
    if (restarted.status === "listed")
      expect(restarted.candidates.map((candidate) => candidate.text)).toContain("newcmd");
  });

  it("候補が多い補完の後でも次の問い合わせに答え、RCS を無効にした .zshenv でも起動する", async () => {
    const { project } = setup("unsetopt RCS\n");
    const push = await worker!.complete({ id: "r1", cwd: project, text: "git push --" });
    expect(push.status).toBe("listed");
    if (push.status === "listed")
      expect(push.candidates.map((candidate) => candidate.text)).toContain("--force");
    const next = await worker!.complete({ id: "r2", cwd: project, text: "git p" });
    expect(next.status).toBe("listed");
    if (next.status === "listed")
      expect(next.candidates.map((candidate) => candidate.text).slice(0, 4)).toEqual([
        "pull",
        "push",
        "pack-refs",
        "prune",
      ]);
  });

  it("実行先へ移れないときは gone を返す", async () => {
    const { project } = setup();
    rmSync(project, { recursive: true, force: true });
    expect(await worker!.complete({ id: "r1", cwd: project, text: "git p" })).toEqual({
      status: "gone",
    });
  });
});
