import { ulid } from "ulid";
import { test as base } from "@playwright/test";
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { databasePath } from "./database-path";

export const improvementTitle = "設計の規約に索引の確認を足す";
const longRuleLine =
  "- 検索を足す設計では、使う列の組み合わせごとに索引があるかを確かめ、無ければ設計書に索引の追加と、件数が増えたときの応答時間の見込みと、索引を足したことで書き込みが遅くなる分の見込みを、どちらも数値と単位を添えて書く";

const git = (path: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-C",
      path,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { encoding: "utf8" },
  ).trim();

export type ImprovementFixture = {
  id: string;
  headCommit: string;
  originHead: () => string;
};

export const test = base.extend<{ improvement: ImprovementFixture }>({
  improvement: async ({ browserName }, use, info) => {
    const home = process.env.SUKUNA_E2E_HOME;
    if (!home) throw new Error("E2E のデータディレクトリがありません。");
    const root = realpathSync(mkdtempSync(join(home, `improvement-${browserName}-`)));
    const origin = join(root, "origin.git");
    const repository = join(root, "repo");
    const project = `improvement-${basename(root)}`;
    const lesson = ulid();
    const id = ulid();
    const db = new Database(databasePath(home), { fileMustExist: true });
    db.pragma("foreign_keys = ON");
    try {
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
      execFileSync("git", ["init", "-q", "-b", "main", repository]);
      writeFileSync(join(repository, "rule.md"), "# 規約\n- 既存\n");
      git(repository, "add", ".");
      git(repository, "commit", "-qm", "base");
      git(repository, "remote", "add", "origin", origin);
      git(repository, "push", "-q", "origin", "main");
      git(repository, "fetch", "-q", "origin");
      const baseCommit = git(repository, "rev-parse", "HEAD");
      const branch = `sukuna/improve-${id}`;
      git(repository, "checkout", "-qb", branch);
      writeFileSync(
        join(repository, "rule.md"),
        `# 規約\n- 既存\n- 索引を確かめる\n${longRuleLine}\n`,
      );
      git(repository, "commit", "-qam", improvementTitle);
      const headCommit = git(repository, "rev-parse", "HEAD");
      git(repository, "checkout", "-q", "main");
      const now = Date.now();
      db.transaction(() => {
        db.prepare(
          "INSERT INTO projects (id,name,path,default_branch,auto_stages,workspace_id) VALUES (?, '在庫', ?, 'main', '[]', '01J0000000000000000000000W')",
        ).run(project, repository);
        db.prepare(
          `INSERT INTO lessons (id,project_id,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,created_at,updated_at)
           VALUES (?, ?, 'missing_viewpoint', '検索を足す設計では索引を確かめる', '検索を足すとき', 'absent', 'short', 'design', 'project', ?, ?)`,
        ).run(lesson, project, now, now);
        for (const conversation of ["A", "B"])
          db.prepare(
            `INSERT INTO lesson_candidates (id,conversation_id,project_id,conversation_started_at,conversation_title,seq_from,seq_to,occurred_at,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,flagged,urgency,note,lesson_id,created_at)
             VALUES (?, ?, ?, ?, ?, 1, 2, ?, 'missing_viewpoint', '検索を足す設計では索引を確かめる', '検索を足すとき', 'absent', 'short', 'design', 'project', 0, 'normal', '索引が無かった', ?, ?)`,
          ).run(
            ulid(),
            `${info.testId}-${conversation}`,
            project,
            now,
            `在庫の検索 ${conversation}`,
            now,
            lesson,
            now,
          );
        db.prepare(
          `INSERT INTO improvements (id,lesson_id,kind,target,project_id,repository_path,default_branch,branch,base_commit,head_commit,title,body,loosens_verification,state,created_at,updated_at)
           VALUES (?, ?, 'add', 'project', ?, ?, 'main', ?, ?, ?, ?, '検索を足す設計で索引を確かめる手順を足す。', 0, 'open', ?, ?)`,
        ).run(
          id,
          lesson,
          project,
          repository,
          branch,
          baseCommit,
          headCommit,
          improvementTitle,
          now,
          now,
        );
      })();
      await use({
        id,
        headCommit,
        originHead: () =>
          execFileSync("git", ["-C", origin, "rev-parse", "main"], { encoding: "utf8" }).trim(),
      });
    } finally {
      try {
        db.transaction(() => {
          db.prepare("DELETE FROM improvements WHERE lesson_id=?").run(lesson);
          db.prepare("DELETE FROM lesson_candidates WHERE lesson_id=?").run(lesson);
          db.prepare("DELETE FROM lessons WHERE id=?").run(lesson);
          db.prepare("DELETE FROM projects WHERE id=?").run(project);
        })();
      } finally {
        db.close();
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
});
