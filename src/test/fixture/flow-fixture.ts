import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach } from "vite-plus/test";
import { randomUUID } from "node:crypto";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../shared/db/test-helpers";
import { projects } from "../../shared/db/schema";
import type { AgentScript } from "../../shared/agent-script";
import type { RunnerNotice } from "../../shared/ipc";
import { startRunnerApp } from "../../runner/app";
import { ScriptedAgent } from "../../runner/modules/conversation/adapter/scripted-agent";
import { RunnerLink } from "../../server/runner-link";
import { WsHub } from "../../server/ws-hub";
import { testEnvironment } from "../directories";
import { FakeGit } from "../fake-git";
import { registeredCommands, type RegisteredCommand } from "../registered-commands";
import type { ImprovementGitHub } from "../../runner/modules/flow/domain/improvement-github-port";
import type { HarnessBuild } from "../../runner/modules/flow/domain/harness-build-port";

const defaultCriteria = readFileSync(
  resolve(import.meta.dirname, "../../../docs/improvement-criteria.md"),
  "utf8",
);

export function flowFixture(
  script: AgentScript = { rules: [], fallback: [{ hold: true }] },
  options: {
    commands?: (git: FakeGit) => Record<string, RegisteredCommand>;
    improvementGithub?: ImprovementGitHub;
    harnessBuild?: HarnessBuild;
  } = {},
) {
  let fake = new FakeGit();
  let home: string;
  let opened: OpenedDatabase;
  let runnerDatabase: OpenedDatabase;
  let runner: Awaited<ReturnType<typeof startRunnerApp>>;
  let agent: ScriptedAgent;
  const timers = new Map<() => unknown, number>();
  let link: RunnerLink;
  let time = 1000000;
  let lessonGroupSize: number | undefined;
  let hub: WsHub;
  const notices: RunnerNotice[] = [];
  const logs: string[] = [];
  const noticeListeners = new Set<() => void>();
  const start = async () => {
    runnerDatabase = openMigratedDatabase(home);
    agent = new ScriptedAgent(
      script,
      randomUUID,
      options.commands ? registeredCommands(options.commands(fake)) : undefined,
    );
    const appRepository = join(home, "app");
    if (!fake.hasRepository(appRepository))
      fake.init(appRepository, { files: { "docs/improvement-criteria.md": defaultCriteria } });
    runner = await startRunnerApp({
      lessonGroupSize,
      database: runnerDatabase,
      environment: testEnvironment(home),
      agent,
      appRepository,
      improvementGithub: options.improvementGithub,
      ...(options.harnessBuild ? { harnessBuild: options.harnessBuild } : {}),
      git: () => fake.runnerPorts(),
      clock: {
        now: () => time,
        setTimeout: (callback, delay) => {
          timers.set(callback, time + delay);
          return () => {
            timers.delete(callback);
          };
        },
      },
      log: (entry) => {
        logs.push(JSON.stringify(entry));
      },
    });
  };
  beforeEach(async () => {
    home = createTempHome();
    fake = new FakeGit();
    opened = openMigratedDatabase(home);
    time = 1000000;
    lessonGroupSize = undefined;
    timers.clear();
    notices.length = 0;
    logs.length = 0;
    noticeListeners.clear();
    hub = new WsHub(opened.sqlite);
    opened.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "p",
        name: "確認",
        path: home,
        defaultBranch: "main",
      })
      .run();
    await start();
    await new Promise<void>((resolve) => {
      link = new RunnerLink({
        socket: `${home}/runner.sock`,
        log: () => {},
        notice: (notice) => {
          notices.push(notice);
          hub.notice(notice);
          for (const listener of noticeListeners) listener();
        },
        connection: (connected) => {
          if (connected) resolve();
        },
      });
      link.start();
    });
  });
  afterEach(async () => {
    link?.stop();
    await runner?.shutdown();
    runnerDatabase?.close();
    opened?.close();
    if (home) removeTempHome(home);
  });
  return {
    notices,
    logs,
    get git() {
      return fake;
    },
    get hub() {
      return hub;
    },
    async waitNotice(predicate: () => boolean) {
      if (predicate()) return;
      await new Promise<void>((resolve) => {
        const listen = () => {
          if (predicate()) {
            noticeListeners.delete(listen);
            resolve();
          }
        };
        noticeListeners.add(listen);
      });
    },
    get db() {
      return opened.db;
    },
    get opened() {
      return opened;
    },
    get agent() {
      return agent;
    },
    async restart(next: { lessonGroupSize?: number } = {}) {
      lessonGroupSize = next.lessonGroupSize ?? lessonGroupSize;
      await runner.shutdown();
      runnerDatabase.close();
      await start();
    },
    async advanceTo(value: number) {
      time = value;
      const scheduled = Array.from(timers.entries());
      for (const [callback, due] of scheduled) {
        if (due > time) continue;
        timers.delete(callback);
        await callback();
      }
    },
    get runner() {
      return runner;
    },
    get home() {
      return home;
    },
    get appRepository() {
      return join(home, "app");
    },
    get link() {
      return link;
    },
    setTime(value: number) {
      time = value;
    },
    async until(predicate: () => boolean) {
      if (predicate()) return;
      await new Promise<void>((resolve) => {
        const off = runner.runtime.subscribe(() => {
          if (predicate()) {
            off();
            resolve();
          }
        });
      });
    },
  };
}
