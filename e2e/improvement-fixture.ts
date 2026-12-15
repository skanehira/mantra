import { ulid } from "ulid";
import { test as base, type TestInfo } from "@playwright/test";
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { databasePath } from "./database-path";

export const improvementTitle = "設計の規約に索引の確認を足す";
export const secondImprovementTitle = "設計の手引きに索引の例を足す";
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
export const issueDraftTitle = "自動フローの指示で、検査の結果を待ってから報告させる";

export type ImprovementBatchFixture = {
  ids: string[];
  originSubjects: () => string[];
  originRefUpdates: () => number;
};
type Change = { title: string; file: string; content: string };

async function seedImprovements<T>(
  browserName: string,
  info: TestInfo,
  changes: Change[],
  use: (seeded: { ids: string[]; heads: string[]; origin: string }) => Promise<T>,
) {
  const home = process.env.SUKUNA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const root = realpathSync(mkdtempSync(join(home, `improvement-${browserName}-`)));
  const origin = join(root, "origin.git");
  const repository = join(root, "repo");
  const project = `improvement-${basename(root)}`;
  const lessons = changes.map(() => ulid());
  const ids = changes.map(() => ulid());
  const db = new Database(databasePath(home), { fileMustExist: true });
  db.pragma("foreign_keys = ON");
  try {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    git(origin, "config", "core.logAllRefUpdates", "always");
    execFileSync("git", ["init", "-q", "-b", "main", repository]);
    writeFileSync(join(repository, "rule.md"), "# 規約\n- 既存\n");
    git(repository, "add", ".");
    git(repository, "commit", "-qm", "base");
    git(repository, "remote", "add", "origin", origin);
    git(repository, "push", "-q", "origin", "main");
    git(repository, "fetch", "-q", "origin");
    const baseCommit = git(repository, "rev-parse", "HEAD");
    const heads = changes.map((change, index) => {
      git(repository, "checkout", "-qb", `sukuna/improve-${ids[index]}`, baseCommit);
      writeFileSync(join(repository, change.file), change.content);
      git(repository, "add", ".");
      git(repository, "commit", "-qm", change.title);
      return git(repository, "rev-parse", "HEAD");
    });
    git(repository, "checkout", "-q", "main");
    const now = Date.now();
    db.transaction(() => {
      db.prepare(
        "INSERT INTO projects (id,name,path,default_branch,auto_stages,workspace_id) VALUES (?, '在庫', ?, 'main', '[]', '01J0000000000000000000000W')",
      ).run(project, repository);
      changes.forEach((change, index) => {
        const lesson = lessons[index]!;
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
            `${info.testId}-${index}-${conversation}`,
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
          ids[index],
          lesson,
          project,
          repository,
          `sukuna/improve-${ids[index]}`,
          baseCommit,
          heads[index],
          change.title,
          now - changes.length + index,
          now,
        );
      });
    })();
    await use({ ids, heads, origin });
  } finally {
    try {
      db.transaction(() => {
        for (const lesson of lessons) {
          db.prepare("DELETE FROM improvements WHERE lesson_id=?").run(lesson);
          db.prepare("DELETE FROM lesson_candidates WHERE lesson_id=?").run(lesson);
          db.prepare("DELETE FROM lessons WHERE id=?").run(lesson);
        }
        db.prepare("DELETE FROM projects WHERE id=?").run(project);
      })();
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

export const test = base.extend<{
  improvement: ImprovementFixture;
  improvements: ImprovementBatchFixture;
  issueDraft: { id: string };
}>({
  issueDraft: async ({ browserName }, use, info) => {
    const home = process.env.SUKUNA_E2E_HOME;
    if (!home) throw new Error("E2E のデータディレクトリがありません。");
    const root = realpathSync(mkdtempSync(join(home, `issue-draft-${browserName}-`)));
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    const project = `sukuna-${basename(root)}`;
    const lesson = ulid();
    const id = ulid();
    const db = new Database(databasePath(home), { fileMustExist: true });
    db.pragma("foreign_keys = ON");
    try {
      const now = Date.now();
      db.transaction(() => {
        db.prepare(
          "INSERT INTO projects (id,name,path,default_branch,auto_stages,workspace_id) VALUES (?, 'sukuna', ?, 'main', '[]', '01J0000000000000000000000W')",
        ).run(project, root);
        db.prepare(
          "INSERT INTO settings (key,value) VALUES ('sukuna_project', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        ).run(JSON.stringify(project));
        db.prepare(
          `INSERT INTO lessons (id,project_id,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,created_at,updated_at)
           VALUES (?, NULL, 'stop_position', '別のコンテキストの検査を起動したら、結果を受け取ってから報告する', '検査のサブエージェントを起動したとき', 'not_followed', 'short', 'report', 'sukuna', ?, ?)`,
        ).run(lesson, now, now);
        for (const conversation of ["A", "B"])
          db.prepare(
            `INSERT INTO lesson_candidates (id,conversation_id,project_id,conversation_started_at,conversation_title,seq_from,seq_to,occurred_at,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,flagged,urgency,note,lesson_id,created_at)
             VALUES (?, ?, ?, ?, ?, 1, 2, ?, 'stop_position', '別のコンテキストの検査を起動したら、結果を受け取ってから報告する', '検査のサブエージェントを起動したとき', 'not_followed', 'short', 'report', 'sukuna', 0, 'normal', '検査の結果を待たずに報告した', ?, ?)`,
          ).run(
            ulid(),
            `${info.testId}-${conversation}`,
            project,
            now,
            `設計 ${conversation}`,
            now,
            lesson,
            now,
          );
        db.prepare(
          `INSERT INTO improvements (id,lesson_id,kind,target,title,body,loosens_verification,issue_kind,issue_body,state,created_at,updated_at)
           VALUES (?, ?, 'enforce', 'sukuna', ?, '報告したら番を終える指示が、検査の完了を待つ手順より先に効いている。', 0, 'enhancement', ?, 'open', ?, ?)`,
        ).run(
          id,
          lesson,
          issueDraftTitle,
          "## いま困っていること\n検査の結果を待たずに設計を報告する。\n\n## こうなる\n- 検査の結果を受け取ってから報告する\n\n## 資料\n- 教訓: 別のコンテキストの検査を起動したら、結果を受け取ってから報告する",
          now,
          now,
        );
      })();
      await use({ id });
    } finally {
      try {
        db.transaction(() => {
          db.prepare("DELETE FROM improvements WHERE lesson_id=?").run(lesson);
          db.prepare("DELETE FROM lesson_candidates WHERE lesson_id=?").run(lesson);
          db.prepare("DELETE FROM lessons WHERE id=?").run(lesson);
          db.prepare("DELETE FROM settings WHERE key='sukuna_project'").run();
          db.prepare("DELETE FROM issues WHERE project_id=?").run(project);
          db.prepare("DELETE FROM projects WHERE id=?").run(project);
        })();
      } finally {
        db.close();
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
  improvement: async ({ browserName }, use, info) => {
    await seedImprovements(
      browserName,
      info,
      [
        {
          title: improvementTitle,
          file: "rule.md",
          content: `# 規約\n- 既存\n- 索引を確かめる\n${longRuleLine}\n`,
        },
      ],
      ({ ids, heads, origin }) =>
        use({
          id: ids[0]!,
          headCommit: heads[0]!,
          originHead: () =>
            execFileSync("git", ["-C", origin, "rev-parse", "main"], { encoding: "utf8" }).trim(),
        }),
    );
  },
  improvements: async ({ browserName }, use, info) => {
    await seedImprovements(
      browserName,
      info,
      [
        { title: improvementTitle, file: "rule.md", content: "# 規約\n- 既存\n- 索引を確かめる\n" },
        { title: secondImprovementTitle, file: "guide.md", content: "# 手引き\n- 索引の例\n" },
      ],
      ({ ids, origin }) => {
        const refUpdates = () =>
          git(origin, "reflog", "show", "--format=%H", "refs/heads/main").split("\n").length;
        const seeded = refUpdates();
        return use({
          ids,
          originSubjects: () => git(origin, "log", "-2", "--format=%s", "main").split("\n"),
          originRefUpdates: () => refUpdates() - seeded,
        });
      },
    );
  },
});
