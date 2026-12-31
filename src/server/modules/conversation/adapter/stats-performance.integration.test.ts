import assert from "node:assert/strict";
import { copyFileSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { expect, it } from "vite-plus/test";
import {
  statsDays,
  statsGroups,
  statsResponseSchema,
  type StatsGroup,
} from "../../../../shared/api/stats";
import * as schema from "../../../../shared/db/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { directoriesIn } from "../../../../test/directories";
import { createStatsDependencies } from "./stats-repository";
import { createStatsRoutes } from "./stats-routes";

const baseline = process.env.MANTRA_STORAGE_BASELINE_DIR;
const day = 86_400_000;
const workspace = "01VERJFY00000000000000000W";
const ids = Array.from({ length: 588 }, (_, i) => `01VERJFY${String(i).padStart(18, "0")}`);

const fixtures = {
  category: {
    conversations: 588,
    keys: ["read", "design", "implement", "test", "review", "consult", "other"],
    windows: [
      [1, 216, 98, 0, 1001, 249321, 149],
      [2, 233, 74, 0, 1384, 350630, 192],
      [7, 1293, 493, 0, 6891, 1627003, 958],
      [14, 1062, 382, 0, 6054, 1461201, 795],
      [30, 589, 94, 0, 4482, 1055112, 529],
      [60, 116, 14, 0, 980, 223441, 107],
    ],
    table: "stats_tasks",
    insert: `INSERT INTO stats_tasks (conversation_id, task_id, category, title, seq, started_at, ended_at,
      duration_ms, tokens, think, tool, agent, background, calls) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  },
  agent: {
    conversations: 504,
    keys: ["review-impl", "explorer", "default", "worker", "review-bugfix"],
    windows: [
      [1, 171, 0, 1, 1414, 324787, 171],
      [2, 202, 0, 2, 1611, 376398, 202],
      [7, 969, 0, 7, 7729, 1803877, 969],
      [14, 857, 0, 4, 6732, 1674684, 857],
      [30, 445, 10, 6, 3493, 860792, 445],
    ],
    table: "stats_subagent_rounds",
    insert: `INSERT INTO stats_subagent_rounds (conversation_id, start_seq, subagent_type, description,
      started_at, ended_at, duration_ms, tokens, think, tool, calls, no_record) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  },
} as const;

const share = (index: number, total: number, slots: number) =>
  Math.floor(((index + 1) * total) / slots) - Math.floor((index * total) / slots);

function fixtureRows(group: StatsGroup, now: number) {
  const { conversations, keys, windows } = fixtures[group];
  const task = group === "category";
  const rows: [string, ...(string | number | null)[]][] = [];
  let previous = 0;
  for (const [days, n, missingCount, empty, count, bytes, times] of windows) {
    const filled = n - missingCount - empty;
    const contentBytes =
      bytes - 2 * (empty + (task ? missingCount : 0)) - 2 * filled - (count - filled);
    let present = 0;
    let callIndex = 0;
    let actualBytes = 0;
    for (let i = 0; i < n; i++) {
      const j = rows.length;
      const time = Math.floor((i * times) / n);
      const end =
        now - Math.floor(day * (previous + (days - previous) * (0.2 + (0.6 * time) / times)));
      const duration = 90_000 + ((j * 7919) % 800_000);
      const id = ids[(j * 137) % conversations];
      const key = keys[(j + Math.floor(j / 13)) % keys.length];
      const seq = (j + 1) * 20;
      const missing = share(i, missingCount, n) === 1;
      const length = missing || present >= filled ? 0 : share(present, count, filled);
      if (!missing) present++;
      assert(length <= 10);
      const calls = Array.from({ length }, (_, h) => {
        const size = share(callIndex++, contentBytes, count);
        const call = {
          seq: seq + h + 1,
          tool: "Bash",
          text: "",
          count: 1,
          durationMs: Math.floor(duration / (h + 2)),
          endedAt: end - (length - h) * 100,
        };
        const padding = size - Buffer.byteLength(JSON.stringify(call));
        call.text = "計測".repeat(Math.floor(padding / 6)) + "a".repeat(padding % 6);
        assert(call.text.length <= 200);
        return call;
      });
      const json = missing && !task ? null : JSON.stringify(calls);
      actualBytes += Buffer.byteLength(json ?? "");
      if (task) {
        rows.push([
          id,
          `task-${j}`,
          key,
          `統計の検証用にタスクを実行 ${j}`,
          missing ? null : seq,
          missing ? null : end - duration,
          end,
          missing ? null : duration,
          missing ? 0 : j * 20,
          missing ? 0 : duration - 4000,
          missing ? 0 : 4000,
          0,
          0,
          json,
        ]);
      } else {
        rows.push([
          id,
          seq,
          key,
          `統計の検証用に調査 ${j}`,
          end - duration,
          end,
          missing ? null : duration,
          missing ? null : j * 20,
          missing ? null : duration - 4000,
          missing ? null : 4000,
          json,
          Number(missing),
        ]);
      }
    }
    assert.equal(callIndex, count);
    assert.equal(actualBytes, bytes);
    previous = days;
  }
  return rows.sort(([a], [b]) => a.localeCompare(b));
}

function createFixture(home: string, now: number) {
  const opened = openMigratedDatabase(home);
  const { sqlite } = opened;
  try {
    sqlite.transaction(() => {
      sqlite.exec(`
        INSERT INTO workspaces (id, name, created_at)
          VALUES ('${workspace}', '動作確認', 1), ('w2', '検証2', 2), ('w3', '検証3', 3);
        INSERT INTO projects (id, name, path, default_branch, workspace_id)
          VALUES ('verify-app', 'verify-app', '/not-accessed', 'main', '${workspace}'),
                 ('p2', '検証2', '/not-accessed-2', 'main', 'w2'),
                 ('p3', '検証3', '/not-accessed-3', 'main', 'w3');
      `);
      const conversation =
        sqlite.prepare(`INSERT INTO conversations (id, project_id, kind, agent, title, cwd)
        VALUES (?, ?, 'chat', 'codex', '新しい会話', ?)`);
      for (const [i, id] of ids.entries())
        conversation.run(id, i < 410 ? "verify-app" : "p2", home);
      sqlite
        .prepare("INSERT INTO settings (key,value) VALUES ('stats_aggregated_at',?)")
        .run(String(now));
      for (const group of statsGroups) {
        const insert = sqlite.prepare(fixtures[group].insert);
        const rows = fixtureRows(group, now);
        assert.equal(new Set(rows.map(([id]) => id)).size, fixtures[group].conversations);
        assert.equal(rows.length, group === "category" ? 3509 : 2644);
        for (const row of rows) insert.run(...row);
      }
    })();
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
    assert.equal(sqlite.pragma("quick_check", { simple: true }), "ok");
    return sqlite.name;
  } finally {
    opened.close();
  }
}

type Version = {
  createStatsDependencies: typeof createStatsDependencies;
  createStatsRoutes: typeof createStatsRoutes;
};

async function readBaseline(root: string): Promise<Version> {
  const dir = join(root, "src/server/modules/conversation/adapter");
  assert.notEqual(realpathSync(root), realpathSync(process.cwd()));
  const repository = await import(join(dir, "stats-repository.ts"));
  const routes = await import(join(dir, "stats-routes.ts"));
  return {
    createStatsDependencies: repository.createStatsDependencies,
    createStatsRoutes: routes.createStatsRoutes,
  };
}

function open(path: string, options: Database.Options) {
  const sqlite = new Database(path, { ...options, fileMustExist: true });
  try {
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("busy_timeout = 5000");
    sqlite.pragma("foreign_keys = ON");
    return sqlite;
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

function handler(version: Version, sqlite: Database.Database, now: () => number) {
  const database = {
    sqlite,
    db: drizzle(sqlite, { schema }),
    directories: directoriesIn(dirname(sqlite.name)),
    close: () => sqlite.close(),
  };
  const deps = version.createStatsDependencies(
    () => database,
    () => {
      throw new Error("統計の取得ではランナーを呼びません");
    },
    now,
  );
  return version.createStatsRoutes(deps);
}

type App = ReturnType<typeof createStatsRoutes>;

function insertEdges(sqlite: Database.Database, group: StatsGroup, now: number, days: number) {
  const { table, insert } = fixtures[group];
  const from = now - days * day;
  sqlite.exec(`DELETE FROM ${table} WHERE conversation_id = 'edges'`);
  const statement = sqlite.prepare(insert);
  const dates = [from - days * day, from, now].flatMap((t) => [t - 1, t, t + 1]);
  for (const [i, end] of dates.entries()) {
    const calls = JSON.stringify([
      { seq: i + 1, tool: "Bash", text: "検証", count: 1, durationMs: 40, endedAt: end - 10 },
    ]);
    if (group === "category") {
      statement.run(
        "edges",
        `task${i}`,
        "read",
        "計測",
        i + 1,
        end - 100,
        end,
        100,
        10,
        60,
        40,
        0,
        0,
        calls,
      );
    } else {
      statement.run("edges", i + 1, "worker", "計測", end - 100, end, 100, 10, 60, 40, calls, 0);
    }
  }
}

async function compareResponses(path: string, versions: Version[], now: number) {
  type Row = { endedAt: number; calls: string | null };
  const statements: { sql: string; parameters: unknown[]; rows: Row[] }[] = [];
  const sqlite = open(path, {});
  const recording = new Proxy(sqlite, {
    get(target, key) {
      if (key === "prepare")
        return (sql: string) => {
          const statement = target.prepare<unknown[], Row>(sql);
          if (!/\bFROM stats_(tasks|subagent_rounds)\b/i.test(sql)) return statement;
          return {
            all(...parameters: unknown[]) {
              const rows = statement.all(...parameters);
              statements.push({ sql, parameters, rows });
              return rows;
            },
          };
        };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  let time = now;
  const filters = [
    "",
    "&project=verify-app",
    "&project=p2",
    "&project=p3",
    `&workspaces=${workspace}`,
    "&workspaces=w2",
    `&workspaces=${workspace},w2`,
    "&project=p2&workspaces=w2",
  ];
  const checks: Record<string, unknown>[] = [];
  async function inspect(app: App, query: string, group: StatsGroup) {
    statements.length = 0;
    const response = await app.request(`/stats?${query}`);
    const body = Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, 200);
    assert.equal(statements.length, 1);
    const { sql, parameters, rows } = statements[0];
    const plan = sqlite
      .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...parameters)
      .map((row) => row.detail);
    assert(
      plan.some((detail) =>
        detail.includes(`USING INDEX ${fixtures[group].table}_ended_at_index `),
      ),
      plan.join("\n"),
    );
    const bytes = rows.reduce((n, row) => n + Buffer.byteLength(row.calls ?? ""), 0);
    return { body, rows, plan, bytes };
  }
  try {
    const [oldApp, newApp] = versions.map((version) => handler(version, recording, () => time));
    async function compare(group: StatsGroup, days: number, filter: string) {
      const query = `group=${group}&days=${days}${filter}`;
      const before = await inspect(oldApp, query, group);
      const after = await inspect(newApp, query, group);
      assert(before.body.equals(after.body), query);
      const body = statsResponseSchema.parse(JSON.parse(before.body.toString()));
      const from = time - day * days;
      assert.deepEqual([body.from, body.to, body.aggregatedAt], [from, time, now]);
      assert.deepEqual(
        after.rows,
        before.rows.map((row) => (row.endedAt < from ? { ...row, calls: null } : row)),
      );
      const previousRows = before.rows.filter((row) => row.endedAt < from).length;
      const compared = body.rows.reduce((n, row) => n + (row.previous?.count ?? 0), 0);
      if (!filter && days === 7) {
        assert.deepEqual(
          [before.bytes, after.bytes, previousRows, compared, body.total.count],
          group === "category"
            ? [3_688_155, 2_226_954, 1062, 680, 1077]
            : [4_179_746, 2_505_062, 857, 857, 1342],
        );
      }
      checks.push({
        query,
        time,
        responseBytes: before.body.length,
        previousRows,
        compared,
        before: { bytes: before.bytes, plan: before.plan },
        after: { bytes: after.bytes, plan: after.plan },
      });
      return body;
    }
    for (const group of statsGroups) {
      for (const days of statsDays) {
        for (const filter of filters) {
          const body = await compare(group, days, filter);
          assert.equal(body.rows.length === 0, filter === "&project=p3");
        }
      }
    }
    assert.equal(checks.length, 64);
    sqlite.exec(
      "INSERT INTO conversations(id,project_id,kind,cwd) VALUES ('edges','p3','chat','/not-accessed')",
    );
    for (const group of statsGroups) {
      for (const days of statsDays) {
        insertEdges(sqlite, group, now, days);
        for (const shift of [0, -1, 1]) {
          time = now + shift;
          const body = await compare(group, days, "&project=p3");
          if (shift === 0) {
            assert.deepEqual(body.rows[0].previous, {
              count: 3,
              percentiles: { p25: 100, p50: 100, p75: 100, p90: 100 },
            });
            assert.deepEqual(body.total, {
              count: 4,
              durationMs: 400,
              previousDurationMs: 300,
              tokens: 40,
            });
            assert.deepEqual(
              body.rows[0].calls.map((c) => c.seq),
              [8, 7, 6, 5],
            );
          }
        }
      }
    }
    assert.equal(checks.length, 88);
    return checks;
  } finally {
    sqlite.close();
  }
}

async function seedVerificationServer(root: string, fixture: string) {
  const verifyHome = process.env.MANTRA_VERIFY_HOME;
  assert(verifyHome);
  const dir = join(realpathSync(verifyHome), "mantra-verify", basename(root));
  const project = join(dir, "project");
  const state = readFileSync(join(dir, "state"), "utf8");
  assert(state.split("\n").includes(`check_project=${project}`));
  const port = Number(/^check_port=(\d+)$/m.exec(state)?.[1]);
  assert(port >= 5180 && port <= 65535);
  const base = `http://localhost:${port}`;
  const path = join(dir, "home/data/mantra/mantra.db");
  assert.equal(realpathSync(path), path);
  const sqlite = open(path, {});
  try {
    assert.deepEqual(sqlite.prepare("SELECT id, path FROM projects").all(), [
      { id: "verify-app", path: project },
    ]);
    assert.equal(sqlite.prepare("SELECT count(*) FROM conversations").pluck().get(), 0);
    const response = await fetch(`${base}/api/projects`, {
      headers: { connection: "close" },
      redirect: "error",
    });
    assert.equal(response.status, 200);
    const { projects } = (await response.json()) as { projects: { id: string }[] };
    assert.deepEqual(
      projects.map((p) => p.id),
      ["verify-app"],
    );
    sqlite.prepare("ATTACH DATABASE ? AS fixture").run(fixture);
    sqlite.transaction(() => {
      sqlite.exec(`
        INSERT INTO workspaces SELECT * FROM fixture.workspaces WHERE id IN ('w2','w3');
        INSERT INTO projects SELECT * FROM fixture.projects WHERE id IN ('p2','p3');
      `);
      sqlite
        .prepare(`INSERT INTO conversations (id, project_id, kind, agent, title, cwd)
          SELECT id, project_id, kind, agent, title, ? FROM fixture.conversations`)
        .run(project);
      sqlite.exec(`
        INSERT INTO stats_tasks SELECT * FROM fixture.stats_tasks;
        INSERT INTO stats_subagent_rounds SELECT * FROM fixture.stats_subagent_rounds;
        INSERT OR REPLACE INTO settings SELECT * FROM fixture.settings WHERE key='stats_aggregated_at';
      `);
    })();
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
    return base;
  } finally {
    sqlite.close();
  }
}

function summarize(ms: number[]) {
  const sorted = ms.toSorted((a, b) => a - b);
  const middle = ms.length / 2;
  return {
    ms,
    median: (sorted[middle - 1] + sorted[middle]) / 2,
    p95: sorted[Math.ceil(ms.length * 0.95) - 1],
  };
}

async function read(request: () => Response | Promise<Response>) {
  const start = performance.now();
  const response = await request();
  const body = await response.arrayBuffer();
  const ms = performance.now() - start;
  assert.equal(response.status, 200);
  return { ms, body: Buffer.from(body) };
}

async function measure(apps: App[], query: string, hosts?: string[]) {
  const path = `/stats?${query}`;
  const requests = hosts
    ? hosts.map(
        (host) => () =>
          fetch(`${host}/api${path}`, { headers: { connection: "close" }, redirect: "error" }),
      )
    : apps.map((app) => () => app.request(path));
  const warmup = hosts ? 4 : 6;
  const rounds = hosts ? 16 : 40;
  const samples: number[][] = [[], []];
  const bodies: Buffer[] = [];
  for (let i = 0; i < warmup + rounds; i++) {
    for (const index of i % 2 === 0 ? [0, 1] : [1, 0]) {
      const { ms, body } = await read(requests[index]);
      if (i >= warmup) samples[index].push(ms);
      bodies.push(body);
    }
  }
  const before = summarize(samples[0]);
  const after = summarize(samples[1]);
  const primary = !hosts && query.endsWith("&days=7");
  const passed = primary ? after.median < before.median : after.median <= before.median;
  return {
    bodies,
    summary: { mode: hosts ? "http" : "handler", query, warmup, rounds, before, after, passed },
  };
}

async function benchmark(
  versions: Version[],
  copies: Database.Database[],
  now: number,
  hosts?: string[],
) {
  let time = now;
  const apps = versions.map((version, i) => handler(version, copies[i], () => time));
  const results = [];
  for (const group of statsGroups) {
    for (const days of [7, 1, 30, 90]) {
      for (const filter of hosts ? [""] : ["", "&project=p2", "&workspaces=w2"]) {
        const query = `group=${group}&days=${days}${filter}`;
        const { bodies, summary } = await measure(apps, query, hosts);
        for (const body of bodies) {
          if (hosts) {
            const { to, from } = JSON.parse(body.toString()) as { to: number; from: number };
            assert.equal(to - from, days * day);
            time = to;
            for (const app of apps) {
              const control = await read(() => app.request(`/stats?${query}`));
              assert(body.equals(control.body), query);
            }
          } else {
            assert(body.equals(bodies[0]), query);
          }
        }
        results.push(summary);
      }
    }
  }
  return results;
}

// MANTRA_STORAGE_BASELINE_DIR=<変更前の絶対パス> CI=1 vp test --run src/server/modules/conversation/adapter/stats-performance.integration.test.ts
// HTTP は同じ MANTRA_VERIFY_HOME で両版の verify-app/start.sh を別ポートで起動し、上のコマンドに MANTRA_STATS_HTTP=1 を付ける。終了時は両版を start.sh stop で片付ける。
// AC-UC-018-001, AC-UC-018-002, BR-155
it.skipIf(!baseline)(
  "同じ統計を返し、両集計単位の7日の中央値を短縮して他の条件の中央値も保つ",
  async () => {
    const home = createTempHome();
    const copies: Database.Database[] = [];
    try {
      const roots = [baseline!, process.cwd()];
      const versions = [
        await readBaseline(roots[0]),
        { createStatsDependencies, createStatsRoutes },
      ];
      const now = Date.now();
      const fixture = createFixture(home, now);
      const hosts: string[] = [];
      for (const [i, root] of roots.entries()) {
        const path = join(home, `copy-${i}.db`);
        copyFileSync(fixture, path);
        copies.push(open(path, { readonly: true }));
        if (process.env.MANTRA_STATS_HTTP === "1")
          hosts.push(await seedVerificationServer(root, fixture));
      }
      const runtime = roots.map((root, i) => ({
        node: process.version,
        driver: createRequire(join(root, "package.json"))("better-sqlite3/package.json")
          .version as string,
        sqlite: copies[i].prepare("SELECT sqlite_version()").pluck().get(),
      }));
      assert.deepEqual(runtime[0], runtime[1]);
      const checks = await compareResponses(fixture, versions, now);
      const results = await benchmark(versions, copies, now);
      if (hosts.length) results.push(...(await benchmark(versions, copies, now, hosts)));
      console.log(
        `MANTRA_STATS_PERFORMANCE ${JSON.stringify({ now, runtime, hosts, checks, results })}`,
      );
      expect(
        results
          .filter((r) => !r.passed)
          .map((r) => ({
            mode: r.mode,
            query: r.query,
            before: r.before.median,
            after: r.after.median,
          })),
      ).toEqual([]);
    } finally {
      for (const copy of copies) copy.close();
      removeTempHome(home);
    }
  },
  180_000,
);
