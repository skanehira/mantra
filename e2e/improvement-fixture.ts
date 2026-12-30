import { ulid } from "ulid";
import { test as base, type TestInfo } from "@playwright/test";
import Database from "better-sqlite3";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { execFileSync } from "node:child_process";
import { databasePath } from "./database-path";

export const improvementTitle = "設計の規約に索引の確認を足す";
export const secondImprovementTitle = "設計の手引きに索引の例を足す";
export const longBackgroundImprovementTitle = "長い背景の改善案";
export const ruleBase = "# 規約\n- 既存\n";
export const ruleChanged = "# 規約\n- 既存\n- 索引を確かめる\n";
export const longDiffMarker = "長い差分の行";
export const longDiffRuleChanged = `# 規約\n- 置き換えた規則\n- ${longDiffMarker}は検索を足す設計で索引を確かめる手順を右端まで読み、追加した行と削除した行の色が画面の端まで続くことを確かめる。追加した行と削除した行の色が画面の端まで続くことを確かめる。\n`;

const padTo = (text: string, length: number) => {
  const count = Array.from(text).length;
  return count >= length
    ? Array.from(text).slice(0, length).join("")
    : text + "あ".repeat(length - count);
};
export const longLessonStatement = padTo(`検索を足す設計では索引を確かめる ${"x".repeat(80)}`, 200);
export const longLessonAppliesWhen = padTo(`検索を足すとき ${"y".repeat(80)}`, 200);
export const longEvidenceNote = padTo(`索引が無かった ${"z".repeat(120)}`, 300);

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
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { encoding: "utf8" },
  ).trim();

type EvidenceSeed = { conversationTitle: string | null; note: string };
type LessonSeed = { statement: string; appliesWhen: string; evidence: EvidenceSeed[] };
const defaultLessons: LessonSeed[] = [
  {
    statement: "検索を足す設計では索引を確かめる",
    appliesWhen: "検索を足すとき",
    evidence: [
      { conversationTitle: "在庫の検索 A", note: "索引が無かった" },
      { conversationTitle: "在庫の検索 B", note: "索引が無かった" },
    ],
  },
];
const longBackgroundLessons: LessonSeed[] = [
  {
    statement: longLessonStatement,
    appliesWhen: longLessonAppliesWhen,
    evidence: [{ conversationTitle: null, note: longEvidenceNote }],
  },
  {
    statement: "根拠のない教訓",
    appliesWhen: "根拠が無いとき",
    evidence: [],
  },
];

type Change = {
  title: string;
  file: string;
  content: string;
  extraFiles?: { file: string; content: string }[];
  lessons?: LessonSeed[];
};
export type SeededImprovement = { id: string; itemId: string; lessonId: string; head: string };

async function seedImprovements<T>(
  browserName: string,
  info: TestInfo,
  changes: Change[],
  use: (seeded: {
    improvements: SeededImprovement[];
    ids: string[];
    heads: string[];
    origin: string;
    repository: string;
    project: string;
    lessonIds: string[];
    enablePushRejection: () => void;
    disablePushRejection: () => void;
  }) => Promise<T>,
) {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const root = realpathSync(mkdtempSync(join(home, `improvement-${browserName}-`)));
  const origin = join(root, "origin.git");
  const repository = join(root, "repo");
  const project = `improvement-${basename(root)}`;
  const lessonIdsByChange = changes.map((change) =>
    (change.lessons ?? defaultLessons).map(() => ulid()),
  );
  const lessons = lessonIdsByChange.flat();
  const ids = changes.map(() => ulid());
  const itemIds = changes.map(() => ulid());
  const db = new Database(databasePath(home), { fileMustExist: true });
  db.pragma("foreign_keys = ON");
  const marker = join(root, "reject-push");
  try {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    git(origin, "config", "core.logAllRefUpdates", "always");
    const hook = join(origin, "hooks", "pre-receive");
    writeFileSync(
      hook,
      `#!/bin/sh\nif [ -f '${marker}' ]; then echo "push を拒みました" >&2; exit 1; fi\n`,
    );
    chmodSync(hook, 0o755);
    execFileSync("git", ["init", "-q", "-b", "main", repository]);
    writeFileSync(join(repository, "rule.md"), ruleBase);
    git(repository, "add", ".");
    git(repository, "commit", "-qm", "base");
    git(repository, "remote", "add", "origin", origin);
    git(repository, "push", "-q", "origin", "main");
    git(repository, "fetch", "-q", "origin");
    const baseCommit = git(repository, "rev-parse", "HEAD");
    const heads = changes.map((change, index) => {
      git(repository, "checkout", "-qb", `mantra/improve-${ids[index]}`, baseCommit);
      writeFileSync(join(repository, change.file), change.content);
      for (const extra of change.extraFiles ?? [])
        writeFileSync(join(repository, extra.file), extra.content);
      git(repository, "add", ".");
      git(repository, "commit", "-qm", change.title);
      return git(repository, "rev-parse", "HEAD");
    });
    git(repository, "checkout", "-q", "main");
    const now = Date.now();
    db.transaction(() => {
      db.prepare(
        "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES (?, '在庫', ?, 'main', '01J0000000000000000000000W')",
      ).run(project, repository);
      changes.forEach((change, index) => {
        const seeds = change.lessons ?? defaultLessons;
        const lessonIds = lessonIdsByChange[index]!;
        seeds.forEach((seed, lessonIndex) => {
          const lessonId = lessonIds[lessonIndex]!;
          db.prepare(
            `INSERT INTO lessons (id,project_id,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,created_at,updated_at)
             VALUES (?, ?, 'missing_viewpoint', ?, ?, 'absent', 'short', 'design', 'project', ?, ?)`,
          ).run(lessonId, project, seed.statement, seed.appliesWhen, now + lessonIndex, now);
          seed.evidence.forEach((evidence, evidenceIndex) => {
            db.prepare(
              `INSERT INTO lesson_candidates (id,conversation_id,project_id,conversation_started_at,conversation_title,seq_from,seq_to,occurred_at,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,flagged,urgency,note,lesson_id,created_at)
               VALUES (?, ?, ?, ?, ?, 1, 2, ?, 'missing_viewpoint', ?, ?, 'absent', 'short', 'design', 'project', 0, 'normal', ?, ?, ?)`,
            ).run(
              ulid(),
              `${info.testId}-${index}-${lessonIndex}-${evidenceIndex}`,
              project,
              now,
              evidence.conversationTitle,
              now + evidenceIndex,
              seed.statement,
              seed.appliesWhen,
              evidence.note,
              lessonId,
              now,
            );
          });
        });
        db.prepare(
          `INSERT INTO improvements (id,source,target,project_id,repository_path,default_branch,branch,base_commit,head_commit,title,body,loosens_verification,state,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          ids[index]!,
          "lessons",
          "project",
          project,
          repository,
          "main",
          `mantra/improve-${ids[index]}`,
          baseCommit,
          heads[index]!,
          change.title,
          "検索を足す設計で索引を確かめる手順を足す。",
          0,
          "open",
          now - index,
          now - index,
        );
        for (const lessonId of lessonIds)
          db.prepare("INSERT INTO improvement_lessons (improvement_id,lesson_id) VALUES (?,?)").run(
            ids[index]!,
            lessonId,
          );
        db.prepare(
          `INSERT INTO improvement_items (id,improvement_id,path,conflict_resolved,created_at,updated_at)
           VALUES (?,?,?,0,?,?)`,
        ).run(itemIds[index]!, ids[index]!, change.file, now, now);
        for (const extra of change.extraFiles ?? [])
          db.prepare(
            `INSERT INTO improvement_items (id,improvement_id,path,conflict_resolved,created_at,updated_at)
             VALUES (?,?,?,0,?,?)`,
          ).run(ulid(), ids[index]!, extra.file, now, now);
        db.prepare(
          `INSERT INTO improvement_comments (id,item_id,author,body,changed_diff,failed,created_at)
           VALUES (?,?,'developer','設計でも確かめますか?',0,0,?)`,
        ).run(ulid(), itemIds[index]!, now);
      });
    })();
    await use({
      improvements: changes.map((_, index) => ({
        id: ids[index]!,
        itemId: itemIds[index]!,
        lessonId: lessonIdsByChange[index]![0]!,
        head: heads[index]!,
      })),
      ids,
      heads,
      origin,
      repository,
      project,
      lessonIds: lessons,
      enablePushRejection: () => writeFileSync(marker, ""),
      disablePushRejection: () => rmSync(marker, { force: true }),
    });
  } finally {
    try {
      db.transaction(() => {
        for (const id of ids) {
          db.prepare("DELETE FROM improvements WHERE id=?").run(id);
        }
        for (const lesson of lessons) {
          db.prepare("DELETE FROM lesson_candidates WHERE lesson_id=?").run(lesson);
          db.prepare("DELETE FROM lessons WHERE id=?").run(lesson);
        }
        db.prepare("DELETE FROM projects WHERE id=?").run(project);
        db.prepare("DELETE FROM improvement_failure_messages").run();
        db.prepare("DELETE FROM improvement_apply_runs").run();
      })();
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

type ImprovementFixture = {
  id: string;
  itemId: string;
  lessonId: string;
  headCommit: string;
  originHead: () => string;
  originFile: (path: string) => string;
  advanceOrigin: () => void;
};
type ImprovementsFixture = {
  ids: string[];
  itemIds: string[];
  lessonIds: string[];
  originSubjects: () => string[];
  originRefUpdates: () => number;
  originHead: () => string;
  originFile: (path: string) => string;
  advanceOrigin: () => void;
  enablePushRejection: () => void;
  disablePushRejection: () => void;
};

const singleImprovementFixture = (seeded: {
  ids: string[];
  heads: string[];
  improvements: SeededImprovement[];
  origin: string;
  repository: string;
}): ImprovementFixture => ({
  id: seeded.ids[0]!,
  itemId: seeded.improvements[0]!.itemId,
  lessonId: seeded.improvements[0]!.lessonId,
  headCommit: seeded.heads[0]!,
  originHead: () =>
    execFileSync("git", ["-C", seeded.origin, "rev-parse", "main"], {
      encoding: "utf8",
    }).trim(),
  originFile: (path) => git(seeded.origin, "show", `main:${path}`),
  advanceOrigin: () => {
    execFileSync("git", ["-C", seeded.repository, "checkout", "-q", "main"]);
    writeFileSync(join(seeded.repository, "other.md"), "別\n");
    git(seeded.repository, "add", ".");
    git(seeded.repository, "commit", "-qm", "別の変更");
    git(seeded.repository, "push", "-q", "origin", "main");
  },
});

export const test = base.extend<{
  improvement: ImprovementFixture;
  longDiffImprovement: ImprovementFixture;
  backgroundImprovement: ImprovementFixture;
  improvements: ImprovementsFixture;
}>({
  improvement: async ({ browserName }, use, info) => {
    await seedImprovements(
      browserName,
      info,
      [
        {
          title: improvementTitle,
          file: "rule.md",
          content: ruleChanged,
        },
      ],
      async (seeded) => use(singleImprovementFixture(seeded)),
    );
  },
  longDiffImprovement: async ({ browserName }, use, info) => {
    await seedImprovements(
      browserName,
      info,
      [
        {
          title: improvementTitle,
          file: "rule.md",
          content: longDiffRuleChanged,
        },
      ],
      async (seeded) => use(singleImprovementFixture(seeded)),
    );
  },
  backgroundImprovement: async ({ browserName }, use, info) => {
    await seedImprovements(
      browserName,
      info,
      [
        {
          title: longBackgroundImprovementTitle,
          file: "rule.md",
          content: ruleChanged,
          lessons: longBackgroundLessons,
        },
      ],
      async (seeded) => use(singleImprovementFixture(seeded)),
    );
  },
  improvements: async ({ browserName }, use, info) => {
    await seedImprovements(
      browserName,
      info,
      [
        {
          title: improvementTitle,
          file: "rule.md",
          content: ruleChanged,
          extraFiles: [{ file: "z-notes.md", content: "# メモ\n" }],
        },
        {
          title: secondImprovementTitle,
          file: "guide.md",
          content: "# 手引き\n- 索引の例\n",
        },
      ],
      async (seeded) =>
        use({
          ids: seeded.ids,
          itemIds: seeded.improvements.map((entry) => entry.itemId),
          lessonIds: seeded.lessonIds,
          originSubjects: () => git(seeded.origin, "log", "-2", "--format=%s", "main").split("\n"),
          originRefUpdates: () =>
            git(seeded.origin, "reflog", "show", "--format=%H", "refs/heads/main").split("\n")
              .length,
          originHead: () =>
            execFileSync("git", ["-C", seeded.origin, "rev-parse", "main"], {
              encoding: "utf8",
            }).trim(),
          originFile: (path) => git(seeded.origin, "show", `main:${path}`),
          advanceOrigin: () => {
            execFileSync("git", ["-C", seeded.repository, "checkout", "-q", "main"]);
            writeFileSync(join(seeded.repository, "other.md"), "別\n");
            git(seeded.repository, "add", ".");
            git(seeded.repository, "commit", "-qm", "別の変更");
            git(seeded.repository, "push", "-q", "origin", "main");
          },
          enablePushRejection: seeded.enablePushRejection,
          disablePushRejection: seeded.disablePushRejection,
        }),
    );
  },
});
