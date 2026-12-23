import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { projects } from "../../../../shared/db/schema";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import { directoriesIn } from "../../../../test/directories";
import { createSettingsDependencies } from "./dependencies";
import type { SkillDirectoryReader } from "../domain/ports";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function skill(directory: string, name: string) {
  mkdirSync(join(directory, name), { recursive: true });
  writeFileSync(join(directory, name, "SKILL.md"), `# ${name}\n`);
}

function folder(directory: string, name: string) {
  mkdirSync(join(directory, name), { recursive: true });
}

function fixture(
  options: {
    home?: string;
    claudeConfigDir?: string | null;
    codexHome?: string | null;
    directories?: SkillDirectoryReader;
    wait?: (ms: number, signal: AbortSignal) => Promise<void>;
    skillLocationLimit?: number;
  } = {},
) {
  const home = realpathSync(options.home ?? createTempHome());
  cleanups.push(() => removeTempHome(home));
  const database: OpenedDatabase = openMigratedDatabase(home);
  cleanups.push(() => database.close());
  const appRepository = join(home, "app");
  mkdirSync(appRepository, { recursive: true });
  const app = createApp({
    build: "test",
    settings: createSettingsDependencies(
      () => database.db,
      directoriesIn(home),
      () => {},
      undefined,
      undefined,
      {
        home,
        appRepository,
        claudeConfigDir: options.claudeConfigDir,
        codexHome: options.codexHome,
        directories: options.directories,
        wait: options.wait,
        skillLocationLimit: options.skillLocationLimit,
      },
    ),
  });
  const candidates = async (query = "") => {
    const response = await app.request(
      `/api/skill-candidates${query}`,
      {},
      incomingWith("127.0.0.1", 1234),
    );
    return { status: response.status, body: await response.json() };
  };
  return { home, appRepository, database, candidates };
}

describe("実装スキルの候補", () => {
  it("ハーネス・プロジェクト・グローバルの置き場所から SKILL.md のあるディレクトリだけを集め、名前でまとめ、出どころを順に添える", async () => {
    const f = fixture();
    const harnessSkills = join(f.appRepository, "harness", "skills");
    skill(harnessSkills, "shared");
    skill(harnessSkills, "alpha");
    skill(harnessSkills, "beta");

    const projectPath = join(f.home, "project");
    const projectSkills = join(projectPath, ".claude", "skills");
    const projectAgentSkills = join(projectPath, ".agents", "skills");
    skill(projectSkills, "shared");
    skill(projectSkills, "project-only");
    skill(projectSkills, ".hidden");
    skill(projectSkills, "with space");
    folder(projectSkills, "no-skill");
    writeFileSync(join(projectSkills, "file-name"), "file\n");
    const external = join(f.home, "external-skill");
    skill(f.home, "external-skill");
    symlinkSync(external, join(projectSkills, "linked"));
    skill(projectAgentSkills, "agent-skill");
    f.database.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "p1",
        name: "project",
        path: projectPath,
        defaultBranch: "main",
      })
      .run();
    f.database.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "removed",
        name: "removed",
        path: join(f.home, "removed"),
        defaultBranch: "main",
        removedAt: 1,
      })
      .run();

    const globalClaude = join(f.home, ".claude", "skills");
    skill(globalClaude, "alpha");
    skill(globalClaude, "global-only");
    skill(join(f.home, ".agents", "skills"), "agents-only");
    skill(join(f.home, ".codex", "skills"), "codex-global");

    expect(await f.candidates("?projectId=p1")).toEqual({
      status: 200,
      body: {
        skills: [
          { name: "agent-skill", sources: ["project"] },
          { name: "agents-only", sources: ["global"] },
          { name: "alpha", sources: ["harness", "global"] },
          { name: "beta", sources: ["harness"] },
          { name: "codex-global", sources: ["global"] },
          { name: "global-only", sources: ["global"] },
          { name: "linked", sources: ["project"] },
          { name: "project-only", sources: ["project"] },
          { name: "shared", sources: ["harness", "project"] },
        ],
        truncated: false,
      },
    });
    expect(await f.candidates("?projectId=missing")).toEqual({
      status: 404,
      body: {
        error: {
          code: "not_found",
          message: "プロジェクトが見つかりません。一覧から選び直してください。",
        },
      },
    });
    expect(await f.candidates("?projectId=removed")).toEqual({
      status: 404,
      body: {
        error: {
          code: "not_found",
          message: "プロジェクトが見つかりません。一覧から選び直してください。",
        },
      },
    });
  });

  it("ハーネスの置き場所が無いときは、ハーネスの候補を返さない", async () => {
    const f = fixture();
    mkdirSync(join(f.appRepository, "harness", "skills", "no-skill"), { recursive: true });
    expect(await f.candidates()).toEqual({
      status: 200,
      body: { skills: [], truncated: false },
    });
  });

  it("ハーネスの skills が読めないときは、その置き場所を飛ばす", async () => {
    const f = fixture();
    mkdirSync(join(f.appRepository, "harness"), { recursive: true });
    writeFileSync(join(f.appRepository, "harness", "skills"), "file\n");
    skill(join(f.home, ".claude", "skills"), "global-only");
    expect(await f.candidates()).toEqual({
      status: 200,
      body: { skills: [{ name: "global-only", sources: ["global"] }], truncated: false },
    });
  });

  it("プロジェクトの指定には空文字を省略と同じに扱い、置き場所が無いときはほかの候補だけを返す", async () => {
    const f = fixture();
    const projectPath = join(f.home, "project");
    skill(join(projectPath, ".claude", "skills"), "project-only");
    f.database.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "p1",
        name: "project",
        path: projectPath,
        defaultBranch: "main",
      })
      .run();
    expect(await f.candidates("?projectId=")).toEqual({
      status: 200,
      body: { skills: [], truncated: false },
    });
    expect(await f.candidates()).toEqual({
      status: 200,
      body: { skills: [], truncated: false },
    });
    expect(await f.candidates("?projectId=p1")).toEqual({
      status: 200,
      body: { skills: [{ name: "project-only", sources: ["project"] }], truncated: false },
    });
  });

  it("CLAUDE_CONFIG_DIR と CODEX_HOME が指定されていれば、グローバルの置き場所の代わりに使う", async () => {
    const root = realpathSync(createTempHome());
    cleanups.push(() => removeTempHome(root));
    const customClaude = join(root, "custom-claude");
    const customCodex = join(root, "custom-codex");
    skill(join(customClaude, "skills"), "from-config-dir");
    skill(join(customCodex, "skills"), "from-codex-home");
    const f = fixture({ claudeConfigDir: customClaude, codexHome: customCodex });
    skill(join(f.home, ".claude", "skills"), "default-claude");
    skill(join(f.home, ".codex", "skills"), "default-codex");
    skill(join(f.home, ".agents", "skills"), "agents");
    expect(await f.candidates()).toEqual({
      status: 200,
      body: {
        skills: [
          { name: "agents", sources: ["global"] },
          { name: "from-codex-home", sources: ["global"] },
          { name: "from-config-dir", sources: ["global"] },
        ],
        truncated: false,
      },
    });
  });

  it("置き場所の名前の順の先頭で切ったときは truncated を真にし、`.` で始まる名前は数えない", async () => {
    const f = fixture({ skillLocationLimit: 2 });
    const globalClaude = join(f.home, ".claude", "skills");
    skill(globalClaude, ".hidden");
    skill(globalClaude, "c-skill");
    skill(globalClaude, "a-skill");
    skill(globalClaude, "b-skill");
    expect(await f.candidates()).toEqual({
      status: 200,
      body: {
        skills: [
          { name: "a-skill", sources: ["global"] },
          { name: "b-skill", sources: ["global"] },
        ],
        truncated: true,
      },
    });
    const onlyLimit = fixture({ home: createTempHome(), skillLocationLimit: 2 });
    const dir = join(onlyLimit.home, ".claude", "skills");
    skill(dir, ".hidden");
    skill(dir, "a-skill");
    skill(dir, "b-skill");
    expect(await onlyLimit.candidates()).toEqual({
      status: 200,
      body: {
        skills: [
          { name: "a-skill", sources: ["global"] },
          { name: "b-skill", sources: ["global"] },
        ],
        truncated: false,
      },
    });
  });

  it("置き場所が無い・読めないときは、その置き場所を飛ばしてほかの候補を返す", async () => {
    const root = realpathSync(createTempHome());
    cleanups.push(() => removeTempHome(root));
    writeFileSync(join(root, "not-a-directory"), "file\n");
    const f = fixture({ claudeConfigDir: join(root, "not-a-directory") });
    skill(join(f.home, ".agents", "skills"), "ok");
    expect(await f.candidates()).toEqual({
      status: 200,
      body: { skills: [{ name: "ok", sources: ["global"] }], truncated: false },
    });
  });

  it("置き場所の読み取りが 3 秒で終わらないときは、その置き場所を飛ばす", async () => {
    const waits: number[] = [];
    let started = () => {};
    const hanging = new Promise<void>((resolve) => {
      started = resolve;
    });
    const root = realpathSync(createTempHome());
    cleanups.push(() => removeTempHome(root));
    const hang = join(root, "hang");
    skill(join(hang, "skills"), "stuck");
    const f = fixture({
      claudeConfigDir: hang,
      directories: {
        readdir: (path) => readdir(path, { withFileTypes: true }),
        stat: (path) => {
          if (path.startsWith(hang)) {
            started();
            return new Promise(() => {});
          }
          return stat(path);
        },
      },
      wait: async (ms) => {
        waits.push(ms);
        await hanging;
      },
    });
    expect(await f.candidates()).toEqual({
      status: 200,
      body: { skills: [], truncated: false },
    });
    expect(waits.length).toBeGreaterThan(0);
    expect(waits.every((ms) => ms === 3000)).toBe(true);
  });
});
