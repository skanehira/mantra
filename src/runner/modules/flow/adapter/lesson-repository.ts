import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { withReadSnapshot, type OpenedDatabase } from "../../../../shared/db/open";
import {
  lessonCandidates,
  lessonScans,
  lessons,
  projects,
  settings,
  conversations,
  conversationEvents,
} from "../../../../shared/db/schema";
import {
  improvementAgent,
  improvementSettingsSchema,
  improvementStateSchema,
  initialImprovementState,
} from "../../../../shared/settings/improvement";
import { resolveDefaultAgent } from "../../../../shared/agent";
import { defaultAgentKeys, defaultAgentRead } from "../../../../shared/settings/default-agent";
import { redactLessonText } from "../../../../shared/api/lessons";
import { readLessons } from "../../../../server/modules/flow/adapter/lesson-read-repository";
import type { HarnessLease } from "../../settings/usecase/harness";
import { activeStates } from "../../conversation/usecase/runtime";
import { closedForLessons, type LessonRepository } from "../domain/lessons";

export function readHarnessIndex(root: string) {
  const files = (dir: string) => {
    const path = join(root, dir);
    if (!existsSync(path)) return [];
    return readdirSync(path, { recursive: true, encoding: "utf8" }).sort();
  };
  const names = [
    ...files("skills")
      .filter((p) => p.endsWith("/SKILL.md"))
      .map((p) => join("skills", p)),
    ...files("agents")
      .filter((p) => p.endsWith(".md"))
      .map((p) => join("agents", p)),
  ].flatMap((path) => {
    const header = readFileSync(join(root, path), "utf8").match(
      /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/,
    )?.[1];
    if (!header) return [];
    const document = parseDocument(header);
    const name = document.get("name");
    const value = document.get("description");
    const description =
      document.errors.length && typeof value !== "string"
        ? header.match(/^description:[ \t]*(.+)$/m)?.[1]
        : value;
    return typeof name === "string" && name && typeof description === "string" && description.trim()
      ? [name + " " + description.trim()]
      : [];
  });
  return [
    ...names,
    ...files("guidelines")
      .filter((p) => p.endsWith(".md"))
      .map((p) => join("guidelines", p)),
  ].join("\n");
}

type ConversationRow = Parameters<typeof closedForLessons>[0] & {
  id: string;
  projectId: string;
  projectName: string;
  issueTitle: string | null;
  runState: typeof conversations.$inferSelect.runState;
  throughSeq: number;
};
const unreadSql = `SELECT c.id, c.kind, c.run_state AS runState, c.closed_at AS closedAt, c.project_id AS projectId, p.name AS projectName,
  parent.kind AS parentKind, parent.closed_at AS parentClosedAt, i.state AS issueState,
  i.closed_at AS issueClosedAt, i.title AS issueTitle, coalesce(s.through_seq,0) AS throughSeq
  FROM conversations c
  JOIN projects p ON p.id=c.project_id AND p.removed_at IS NULL
  LEFT JOIN conversations parent ON parent.id=c.parent_conversation_id
  LEFT JOIN issues i ON i.id=CASE WHEN c.kind='thread' THEN parent.issue_id ELSE c.issue_id END
  LEFT JOIN lesson_scans s ON s.conversation_id=c.id
  WHERE c.last_seq>coalesce(s.through_seq,0)`;

export function createLessonRepository(
  database: OpenedDatabase,
  id: () => string,
  borrow: () => HarnessLease | null,
  turnRunning: (id: string) => boolean,
): LessonRepository {
  const { db, sqlite } = database;
  const setting = (key: string) =>
    db.select().from(settings).where(eq(settings.key, key)).get()?.value;
  const c = lessonCandidates;
  const pending = and(isNull(c.lessonId), isNull(c.discardReason));
  const threads = (parent: string) =>
    db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.parentConversationId, parent), eq(conversations.kind, "thread")))
      .all()
      .map((row) => row.id);
  const keys = improvementSettingsSchema.shape;
  let cached: { path: string; index: string } | undefined;
  return {
    enabled: () => keys.improvement_enabled.parse(setting("improvement_enabled")),
    agent() {
      const values = new Map(
        db
          .select()
          .from(settings)
          .where(inArray(settings.key, Object.values(defaultAgentKeys)))
          .all()
          .map(({ key, value }) => [key, value]),
      );
      const storedAgents = db
        .select({ agent: projects.agent })
        .from(projects)
        .where(isNull(projects.removedAt))
        .all()
        .map((project) => project.agent);
      const defaults = defaultAgentRead(values, storedAgents);
      return improvementAgent(resolveDefaultAgent(defaults).agent);
    },
    state: () =>
      improvementStateSchema.safeParse(setting("improvement_state")).data ??
      initialImprovementState,
    writeState(value) {
      db.insert(settings)
        .values({ key: "improvement_state", value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
    },
    conversationIds: (parent) => [parent, ...threads(parent)],
    issueConversations(issueId) {
      const parents = db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.issueId, issueId),
            inArray(conversations.kind, ["triage", "design", "impl"]),
          ),
        )
        .all();
      return parents.flatMap((row) => [row.id, ...threads(row.id)]);
    },
    unread() {
      return sqlite
        .prepare<[], ConversationRow>(unreadSql)
        .all()
        .flatMap((row) => {
          const at = closedForLessons(row);
          return at === null ? [] : [{ id: row.id, at }];
        })
        .sort((a, b) => a.at - b.at)
        .map((row) => row.id);
    },
    read(id) {
      return withReadSnapshot(sqlite, () => {
        const row = sqlite.prepare<[string], ConversationRow>(unreadSql + " AND c.id=?").get(id);
        if (!row || closedForLessons(row) === null) return null;
        if (activeStates.includes(row.runState) || turnRunning(id)) return "active" as const;
        const e = conversationEvents;
        const retained = and(
          eq(e.conversationId, id),
          sql`(${e.type}<>'user_message' OR ${e.seq} NOT IN (
          SELECT json_extract(r.payload, '$.seq') FROM conversation_events r
          WHERE r.conversation_id=${id} AND r.type='retracted'
        ))`,
        );
        const first = db
          .select({ at: e.createdAt })
          .from(e)
          .where(retained)
          .orderBy(e.seq)
          .limit(1)
          .get();
        if (!first) return null;
        const events = db
          .select({
            type: e.type,
            seq: e.seq,
            createdAt: e.createdAt,
            payload:
              sql`CASE WHEN ${e.type} IN ('user_message','assistant_text','question','answer','stopped','turn_end') THEN ${e.payload} ELSE 'null' END`.mapWith(
                e.payload,
              ),
          })
          .from(e)
          .where(and(retained, sql`${e.seq} > ${row.throughSeq}`))
          .orderBy(e.seq)
          .all();
        if (!events.length) return null;
        const { kind, projectName, issueTitle, projectId } = row;
        return {
          id,
          projectId,
          context: { kind, projectName, issueTitle },
          conversationStartedAt: first.at,
          events,
        };
      });
    },
    index() {
      const lease = borrow();
      if (!lease) return null;
      try {
        const path = lease.current.path;
        if (cached?.path !== path) cached = { path, index: readHarnessIndex(path) };
        return cached.index;
      } finally {
        lease.release();
      }
    },
    transaction(action) {
      return sqlite.transaction(action).immediate();
    },
    save(scan, items, now) {
      const conversationId = scan.id;
      const row = db
        .select({ title: conversations.title })
        .from(conversations)
        .innerJoin(projects, eq(conversations.projectId, projects.id))
        .where(
          and(
            eq(conversations.id, conversationId),
            eq(projects.id, scan.projectId),
            isNull(projects.removedAt),
          ),
        )
        .get();
      if (!row) return false;
      const conversationTitle = row.title ? redactLessonText(row.title) : null;
      for (const item of items)
        db.insert(c)
          .values({
            ...item,
            id: id(),
            conversationId,
            projectId: scan.projectId,
            conversationStartedAt: scan.conversationStartedAt,
            conversationTitle,
            createdAt: now,
          })
          .run();
      const progress = { throughSeq: scan.events.at(-1)!.seq, scannedAt: now };
      db.insert(lessonScans)
        .values({ conversationId, ...progress })
        .onConflictDoUpdate({ target: lessonScans.conversationId, set: progress })
        .run();
      return true;
    },
    pending() {
      return db
        .select({
          id: c.id,
          conversationId: c.conversationId,
          projectId: c.projectId,
          projectName: projects.name,
          kind: c.kind,
          statement: c.statement,
          appliesWhen: c.appliesWhen,
          ruleStatus: c.ruleStatus,
          direction: c.direction,
          firstFailedStage: c.firstFailedStage,
          target: c.target,
          seqFrom: c.seqFrom,
          seqTo: c.seqTo,
          flagged: c.flagged,
          urgency: c.urgency,
          note: c.note,
        })
        .from(c)
        .innerJoin(projects, eq(c.projectId, projects.id))
        .where(pending)
        .orderBy(c.createdAt, sql`${c}.rowid`)
        .all();
    },
    hasHigh: () =>
      !!db
        .select({ id: c.id })
        .from(c)
        .where(and(pending, eq(c.urgency, "high")))
        .limit(1)
        .get(),
    lessons: () => readLessons(database),
    apply(group, actions, now) {
      const touched = new Set<string>();
      const attach = (candidate: string, lessonId: string) => {
        touched.add(lessonId);
        db.update(c).set({ lessonId }).where(eq(c.id, candidate)).run();
      };
      for (const action of actions) {
        switch (action.op) {
          case "create": {
            const { op: _op, candidates, ...fields } = action;
            const lessonId = id();
            const projectId =
              fields.target === "project"
                ? group.find((item) => item.id === candidates[0])!.projectId
                : null;
            db.insert(lessons)
              .values({ ...fields, id: lessonId, projectId, createdAt: now, updatedAt: now })
              .run();
            for (const candidate of candidates) attach(candidate, lessonId);
            break;
          }
          case "attach":
            attach(action.candidate, action.lesson);
            break;
          case "revise":
            db.update(lessons)
              .set({ statement: action.statement, appliesWhen: action.appliesWhen, updatedAt: now })
              .where(eq(lessons.id, action.lesson))
              .run();
            break;
          case "discard":
            db.update(c)
              .set({ discardReason: action.reason })
              .where(eq(c.id, action.candidate))
              .run();
            break;
        }
      }
      return [...touched];
    },
  };
}
