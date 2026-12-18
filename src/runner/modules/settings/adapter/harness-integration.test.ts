import { historyInstructions } from "../../conversation/domain/history-instructions";
import { timelineInstructions } from "../../conversation/domain/timeline-instructions";
import { mkdirSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { ok, type Result } from "neverthrow";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { settings } from "../../../../shared/db/schema";
import type { StoredEvent } from "../../../../shared/events";
import type { RunnerNotice } from "../../../../shared/ipc";
import { AsyncQueue } from "../../../../shared/async-queue";
import { createSettingsRoutes } from "../../../../server/modules/settings/adapter/routes";
import { createSettingsDependencies } from "../../../../server/modules/settings/adapter/dependencies";
import { RunnerLink } from "../../../../server/runner-link";
import { directoriesIn, testEnvironment } from "../../../../test/directories";
import { startRunnerApp } from "../../../app";
import {
  initOutput,
  noUsageWindows,
  ScriptedAgent,
  turnEnd,
} from "../../conversation/adapter/scripted-agent";
import type {
  AgentError,
  AgentOutput,
  AgentSession,
  Command,
  OpenParams,
} from "../../conversation/domain/agent-port";
import { questionGuidance } from "../../recap/domain/question-guidance";
import { stageInstructions } from "../../conversation/domain/stage-instructions";
import { implementationInstructions } from "../../conversation/domain/implementation-request";
import { harnessInstructions } from "../domain/harness-instructions";
import { FakeHarnessGit } from "./harness-test-support";

const source = "https://github.com/me/harness.git";
const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const ended = (loaded: boolean, agent = "claude") => ({
  agent: {
    agent,
    apiProvider: agent === "codex" ? null : "default",
    model: "fake",
    effort: agent === "codex" ? "high" : null,
  },
  subtype: "success",
  usage: {
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  },
  duration_ms: 0,
  permission_denials: 0,
  harness: { name: "harness", version: "0.1.0", commit: commitA, loaded },
});

let home: string;
let database: OpenedDatabase;
let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  database.close();
  removeTempHome(home);
});

class TurnInitAgent extends ScriptedAgent {
  private turnsWithInit: boolean[];
  constructor(turnsWithInit: boolean[]) {
    super({ rules: [] });
    this.turnsWithInit = turnsWithInit;
  }
  override open(params: OpenParams): AgentSession {
    this.opened.push(params);
    const output = new AsyncQueue<AgentOutput>();
    return {
      output,
      send: () => {
        if (this.turnsWithInit.shift()) {
          if (params.agent === "codex") output.push({ kind: "effort", level: "high" });
          output.push({
            ...initOutput(params.sessionId),
            plugins: [{ name: "harness", path: params.harness!.path, version: "0.1.0" }],
          });
        }
        output.push(turnEnd("success"));
      },
      interrupt: () => Promise.resolve(),
      stopBackgroundTasks: () => Promise.resolve(),
      commands: () => Promise.resolve([]),
      usageWindows: noUsageWindows,
      close: () => output.close(),
    };
  }
}

class VersionListAgent extends ScriptedAgent {
  readonly listed: string[] = [];
  private pending: (() => void)[] = [];
  constructor() {
    super({ rules: [], fallback: [{ end: "success" }] });
  }
  override commands(params: {
    cwd: string;
    harness?: OpenParams["harness"];
  }): Promise<Result<Command[], AgentError>> {
    const name = basename(params.harness!.path);
    this.listed.push(name);
    return new Promise<Result<Command[], AgentError>>((resolve) => {
      this.pending.push(() => resolve(ok([{ name, description: "" }])));
    });
  }
  async settle() {
    for (const resolve of this.pending.splice(0)) resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
  override open(params: OpenParams): AgentSession {
    const session = super.open(params);
    const commands = [{ name: basename(params.harness!.path), description: "" }];
    return { ...session, commands: () => Promise.resolve(commands) };
  }
}

async function startWithHarness(
  plugin_load?: "fail",
  agent: ScriptedAgent = new ScriptedAgent({
    ...(plugin_load ? { plugin_load } : {}),
    rules: [],
    fallback: [{ text: "了解しました。" }, { end: "success" }],
  }),
) {
  home = createTempHome();
  database = openMigratedDatabase(home);
  database.db.insert(settings).values({ key: "harness_repository", value: "me/harness" }).run();
  const git = new FakeHarnessGit();
  git.plugin(source, commitA, { name: "harness", version: "0.1.0" });
  const app = await startRunnerApp({
    database,
    environment: testEnvironment(home),
    agent,
    harnessGit: git,
    log: () => {},
  });
  stop = app.shutdown;
  const notices: RunnerNotice[] = [];
  app.changes.subscribe((notice) => notices.push(notice));
  await app.harness.idle();
  const versions = join(home, "state", "harness", "versions");
  const chat = async (message: string) => {
    const id = (
      await app.runtime.start({ projectId: "p", kind: "chat", title: "会話", cwd: home, message })
    )._unsafeUnwrap().conversationId;
    await expect.poll(() => turnEnd(id)).toBeDefined();
    return id;
  };
  const turnEnds = (id: string) =>
    app.runtime.store
      .events(id)
      .filter((event: StoredEvent) => event.type === "turn_end")
      .map((event) => event.payload);
  const turnEnd = (id: string) => turnEnds(id)[0];
  return { app, agent, git, versions, chat, turnEnd, turnEnds, notices };
}

it("ハーネスを設定すると、次に開く会話の実行に最新の版をプラグインとして渡し、新しい版を取得した後に開く実行には新しい版を渡し、前の版は実行を閉じるまで残す", async () => {
  const t = await startWithHarness();
  const first = await t.chat("最初の相談");

  t.git.plugin(source, commitB, { name: "harness", version: "0.2.0" });
  t.app.harness.refresh();
  await t.app.harness.idle();
  await t.chat("次の相談");

  expect(t.agent.opened.map((opened) => opened.harness)).toEqual([
    { path: join(t.versions, commitA), name: "harness", version: "0.1.0" },
    { path: join(t.versions, commitB), name: "harness", version: "0.2.0" },
  ]);
  const instructions = () =>
    [
      questionGuidance({ kind: "chat" }),
      stageInstructions({ kind: "chat" }),
      implementationInstructions({ kind: "chat" }),
      timelineInstructions("claude"),
      historyInstructions,
      harnessInstructions({ name: "harness" }),
    ].join("\n\n");
  expect(t.agent.opened.map((opened) => opened.appendSystemPrompt)).toEqual([
    instructions(),
    instructions(),
  ]);
  expect(readdirSync(t.versions).sort()).toEqual([commitA, commitB]);
  (await t.app.runtime.release(first))._unsafeUnwrap();
  await t.app.harness.idle();
  expect(readdirSync(t.versions)).toEqual([commitB]);
});

it("Claude Code は版が替わっても会話の続きには元の版を使い、失敗から再開するときに同じセッションを新版で開き直す", async () => {
  const t = await startWithHarness(
    undefined,
    new ScriptedAgent({
      rules: [{ match: "^続き", steps: [{ end: "error_during_execution" }] }],
      fallback: [{ end: "success" }],
    }),
  );
  const first = join(t.versions, commitA, "claude");
  const next = join(t.versions, commitB, "claude");
  mkdirSync(first);
  const id = await t.chat("最初の相談");
  const sessionId = t.app.runtime.store.get(id)!.sessionId;

  t.git.plugin(source, commitB, { name: "harness", version: "0.2.0" });
  t.app.harness.refresh();
  await t.app.harness.idle();
  mkdirSync(next);
  (await t.app.runtime.send(id, { text: "続き", images: [], origin: "developer" }))._unsafeUnwrap();
  await expect.poll(() => t.app.runtime.store.get(id)?.runState).toBe("failed");
  (await t.app.runtime.resume(id))._unsafeUnwrap();
  await expect.poll(() => t.turnEnds(id).length).toBe(3);
  await t.app.harness.idle();

  expect(t.agent.opened.map((p) => [p.sessionId, p.resume, p.harness?.path])).toEqual([
    [sessionId, false, first],
    [sessionId, true, next],
  ]);
  expect(t.turnEnds(id).map((turn) => turn.harness?.commit)).toEqual([commitA, commitA, commitB]);
  expect(readdirSync(t.versions)).toEqual([commitB]);
});

it("一覧と会話と issue の型に同じ生成物を使い、そのパスで読み込みを記録する", async () => {
  const t = await startWithHarness();
  const path = join(t.versions, commitA, "claude");
  mkdirSync(path);
  const harness = { path, name: "harness", version: "0.1.0" };
  const commands = vi.spyOn(t.agent, "commands");
  const id = (
    await t.app.runtime.start({ projectId: "p", kind: "chat", title: "会話", cwd: home })
  )._unsafeUnwrap().conversationId;
  await t.app.runtime.commands(id);
  expect(commands.mock.calls).toEqual([
    [{ cwd: home, agent: "claude", apiProvider: "default", model: null, harness }],
  ]);

  await t.app.runtime.send(id, { text: "相談", images: [], origin: "developer" });
  await expect.poll(() => t.turnEnd(id)).toEqual(ended(true));
  expect(t.agent.opened[0].harness).toEqual(harness);
  expect(t.agent.opened[0].appendSystemPrompt.split("\n\n")[0]).toBe(
    questionGuidance({ kind: "chat" }),
  );
});

it("番が終わると、その番で使った版とコミットと、プラグインを読み込めたことを会話の記録に残す", async () => {
  const t = await startWithHarness();
  const id = await t.chat("相談");

  expect(t.turnEnd(id)).toEqual(ended(true));
});

it("プラグインを読み込めなかった番は、読み込めなかったと記録し、理由を会話の知らせに 1 回だけ出す", async () => {
  const t = await startWithHarness("fail");
  const id = await t.chat("相談");

  expect(t.turnEnd(id)).toEqual(ended(false));
  expect(t.notices.filter((notice) => notice.kind === "notice")).toEqual([
    {
      kind: "notice",
      level: "error",
      conversation_id: id,
      message: "ハーネスのプラグインを読み込めませんでした: 読み込みに失敗しました",
    },
  ]);
});

it("番ごとに、その番の init でプラグインを読み込めたかを決め直し、init を受けずに終わった番は読み込めなかったと記録する", async () => {
  const t = await startWithHarness(undefined, new TurnInitAgent([true, false, true]));
  const id = await t.chat("1 番目");

  for (const [index, text] of ["2 番目", "3 番目"].entries()) {
    await t.app.runtime.send(id, { text, images: [], origin: "developer" });
    await expect.poll(() => t.turnEnds(id).length).toBe(index + 2);
  }

  expect(t.turnEnds(id)).toEqual([ended(true), ended(false), ended(true)]);
});

describe("版が替わったときの候補の一覧", () => {
  const idle = async (t: Awaited<ReturnType<typeof startWithHarness>>) =>
    (
      await t.app.runtime.start({ projectId: "p", kind: "chat", title: "会話", cwd: home })
    )._unsafeUnwrap().conversationId;
  const fetchB = async (t: Awaited<ReturnType<typeof startWithHarness>>) => {
    t.git.plugin(source, commitB, { name: "harness", version: "0.2.0" });
    t.app.harness.refresh();
    await t.app.harness.idle();
  };
  const listOf = (name: string) => ({ commands: [{ name, description: "" }], loading: false });
  const loading = { commands: [], loading: true };

  it("版が替わる前に始めた一覧だけを取る呼び出しの結果は覚えず、次の問い合わせで新しい版の一覧を取り直す", async () => {
    const agent = new VersionListAgent();
    const t = await startWithHarness(undefined, agent);
    const id = await idle(t);
    const commands = async () => (await t.app.runtime.commands(id))._unsafeUnwrap();

    const before = await commands();
    await fetchB(t);
    await agent.settle();
    const afterChange = await commands();
    await agent.settle();

    expect({ before, afterChange, after: await commands(), listed: agent.listed }).toEqual({
      before: loading,
      afterChange: loading,
      after: listOf(commitB),
      listed: [commitA, commitB],
    });
  });

  it("前の版で開いた実行の一覧は、その会話にだけ返して覚えず、同じプロジェクトのほかの会話には新しい版の一覧を取る", async () => {
    const agent = new VersionListAgent();
    const t = await startWithHarness(undefined, agent);
    const opened = await t.chat("前の版の相談");
    await fetchB(t);

    const live = (await t.app.runtime.commands(opened))._unsafeUnwrap();
    const other = await idle(t);
    const otherBefore = (await t.app.runtime.commands(other))._unsafeUnwrap();
    await agent.settle();

    expect({
      live,
      otherBefore,
      otherAfter: (await t.app.runtime.commands(other))._unsafeUnwrap(),
    }).toEqual({ live: listOf(commitA), otherBefore: loading, otherAfter: listOf(commitB) });
  });
});

it("Codex は実行を開いたときに読み込んだハーネスの版を次の番にも記録する", async () => {
  const t = await startWithHarness(undefined, new TurnInitAgent([true, false]));
  database.sqlite
    .prepare(
      "INSERT INTO projects (id, name, path, default_branch, agent, workspace_id) VALUES ('p', 'Project', ?, 'main', 'codex', 'w')",
    )
    .run(home);
  const id = await t.chat("1 番目");

  await t.app.runtime.send(id, { text: "2 番目", images: [], origin: "developer" });
  await expect.poll(() => t.turnEnds(id).length).toBe(2);

  expect(t.turnEnds(id)).toEqual([ended(true, "codex"), ended(true, "codex")]);
});

it("（US-086）手動更新は同一版の使用開始日時を保ち、失敗しても前の版で取り直せる", async () => {
  const t = await startWithHarness();
  let signal!: () => void;
  const connected = new Promise<void>((resolve) => {
    signal = resolve;
  });
  const link = new RunnerLink({
    socket: join(home, "runner.sock"),
    log: () => {},
    notice: () => {},
    connection: (active) => {
      if (active) signal();
    },
  });
  const api = createSettingsRoutes(
    createSettingsDependencies(
      () => database.db,
      directoriesIn(home),
      () => {},
      undefined,
      { runner: () => link, inboxChanged: () => {} },
    ),
  );
  const repository = "me/harness";
  const refresh = async () => {
    const response = await api.request("/settings/harness/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  link.start();
  try {
    await connected;
    const lease = t.app.harness.borrow()!;
    const { preparedAt } = lease.current;
    lease.release();
    const ready = {
      repository,
      status: "ready",
      current: { name: "harness", version: "0.1.0", commit: commitA, preparedAt },
      error: null,
    };
    expect(await refresh()).toEqual({ harness: ready });
    t.git.plugin(source, "c".repeat(64), { name: "harness", version: "0.2.0" });
    expect(await refresh()).toEqual({
      harness: {
        ...ready,
        status: "failed",
        error: {
          at: expect.any(Number),
          message: "このコミットの形式には対応していません。SHA-1 のリポジトリを指定してください。",
        },
      },
    });
    expect(readdirSync(t.versions)).toEqual([commitA]);
    const retained = t.app.harness.borrow()!;
    expect(retained.current).toEqual({ ...ready.current, path: join(t.versions, commitA) });
    retained.release();
    t.git.sources.get(source)!.failure = "offline";
    expect(await refresh()).toEqual({
      harness: {
        ...ready,
        status: "failed",
        error: { at: expect.any(Number), message: "offline" },
      },
    });
    t.git.plugin(source, commitB, { name: "harness", version: "0.1.0" });
    expect(await refresh()).toEqual({
      harness: {
        ...ready,
        current: { ...ready.current, commit: commitB, preparedAt: expect.any(Number) },
      },
    });
  } finally {
    link.stop();
  }
});
