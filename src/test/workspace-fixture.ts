import { ok } from "neverthrow";
import { WsHub } from "../server/ws-hub";
import { createApp } from "../server/app";
import { incomingWith } from "../server/modules/identity/test-support";
import { createInboxRepository } from "../server/modules/inbox/adapter/inbox-repository";
import { createSettingsDependencies } from "../server/modules/settings/adapter/dependencies";
import { createProjectDependencies } from "../server/modules/workspace/adapter/project-dependencies";
import { createWorktreeDependencies } from "../server/modules/workspace/adapter/worktree-dependencies";
import { createConversationWorkspacePort } from "../server/modules/workspace/adapter/conversation-workspace-port";
import { createLifecycleDependencies } from "../server/modules/conversation/adapter/lifecycle-dependencies";
import { createUsageDependencies } from "../server/modules/conversation/adapter/usage-routes";
import { createConversationDependencies } from "../server/modules/conversation/adapter/dependencies";
import { createPtySessions } from "../server/modules/workspace/adapter/pty-session";
import { fakePtySpawner } from "../server/modules/workspace/adapter/fake-pty";
import { WorkspaceClock } from "../server/modules/workspace/adapter/worktree-conversation-test-support";
import { startRunnerApp } from "../runner/app";
import { ScriptedAgent } from "../runner/modules/conversation/adapter/scripted-agent";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../shared/db/test-helpers";
import { testEnvironment } from "./directories";
import { FakeGit } from "./fake-git";

export function workspaceFixture() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const { sqlite } = database;
  const work = "01J0000000000000000000000W";
  const personal = "00000000000000000000000001";
  const other = "00000000000000000000000002";
  const clock = new WorkspaceClock();
  const pty = fakePtySpawner();
  const sessions = createPtySessions(pty);
  const git = new FakeGit();
  const inbox = { repository: createInboxRepository(() => database.db), resetTime: () => "" };
  const hub = new WsHub(sqlite, { inbox, now: clock.now, id: () => "notice" });
  const worktrees = createWorktreeDependencies(() => database, {
    terminals: sessions,
    git: git.worktreePort(),
    home,
    inboxChanged: () => {},
  });
  const app = createApp({
    build: __MANTRA_BUILD_ID__,
    usage: createUsageDependencies(() => database, clock.now),
    conversations: createConversationDependencies({
      sqlite,
      runner: { call: async () => ok({ status: 200, body: {} }) },
      id: () => "00000000000000000000000099",
      now: clock.now,
      changed: () => {},
      reopened: () => {},
    }),
    settings: createSettingsDependencies(
      () => database.db,
      database.directories,
      () => {},
    ),
    projects: createProjectDependencies(() => database, {
      runner: () => ({
        forward: async (method: string, path: string) =>
          method === "POST" && /^\/flow\/projects\/[^/]+\/stop$/.test(path)
            ? Response.json({ stopped_conversation_ids: [] })
            : Response.json({}),
      }),
      git: git.projectPort(),
      terminals: () => sessions,
      changed: () => {},
      workspacesChanged: (ids) => hub.inbox([], ids),
    }),
    worktrees,
    lifecycle: createLifecycleDependencies({
      database: () => database,
      runner: {
        async forward() {
          throw new Error("テストではランナーを呼びません");
        },
      },
      workspace: createConversationWorkspacePort(worktrees),
      log: () => {},
      now: clock.now,
      withdraw: async () => {},
      changed: () => {},
      conversationChanged: () => {},
    }),
    inbox: {
      ...inbox,
      notifications: {
        list: (limit, scope) => hub.listNotifications(limit, scope),
        dismiss: (ids) => hub.dismissNotifications(ids),
      },
    },
  });
  sqlite
    .prepare("INSERT INTO workspaces VALUES (?, '仕事', 0), (?, '個人', 10), (?, '別の所属', 20)")
    .run(work, personal, other);
  const project = sqlite.prepare(
    "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES(?,?,?,'main',?)",
  );
  project.run("p", "予約", home, work);
  project.run("q", "注文", home + "/orders", personal);
  let runner: Awaited<ReturnType<typeof startRunnerApp>> | undefined;
  return {
    work,
    personal,
    other,
    hub,
    sqlite,
    request: (path: string, init?: RequestInit) =>
      app.request(path, init, incomingWith("127.0.0.1", 1)),
    move(this: void, id: string, destination: string) {
      sqlite.prepare("UPDATE projects SET workspace_id = ? WHERE id = ?").run(destination, id);
    },
    unregister(this: void, id: string) {
      sqlite.prepare("UPDATE projects SET removed_at = 1 WHERE id = ?").run(id);
    },
    seedTargets(this: void) {
      const conversation = "00000000000000000000000011";
      sqlite
        .prepare(
          "INSERT INTO conversations(id,project_id,kind,cwd,title) VALUES(?,'q','chat','/','注文の会話')",
        )
        .run(conversation);
      return { conversation };
    },
    seedConversation(this: void, id: string, projectId: string, title: string, text: string) {
      sqlite
        .prepare(
          "INSERT INTO conversations(id,project_id,kind,cwd,title,last_seq) VALUES(?,?,'chat','/',?,1)",
        )
        .run(id, projectId, title);
      sqlite
        .prepare(
          "INSERT INTO conversation_events(conversation_id,seq,type,created_at,payload) VALUES(?,1,'assistant_text',1,?)",
        )
        .run(id, JSON.stringify({ text, parent_tool_use_id: null }));
    },
    notify(this: void, conversation: string) {
      sqlite
        .prepare(
          "INSERT INTO notifications(id,target_kind,target_id,reason,title,body,created_at) VALUES('n-other','conversation',?,'alert_info','注文の会話 (注文)','画像を外して届けました',1)",
        )
        .run(conversation);
    },
    awaitDecision(this: void, id: string, projectId: string) {
      sqlite
        .prepare(
          "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq) VALUES(?,?,'chat','/','判断待ち','waiting_permission',1)",
        )
        .run(id, projectId);
      sqlite
        .prepare(
          "INSERT INTO conversation_events(conversation_id,seq,type,created_at,payload) VALUES(?,1,'turn_end',1,'{}')",
        )
        .run(id);
    },
    setKeymap() {
      sqlite.prepare("INSERT INTO settings(key,value) VALUES ('keymap',?)").run(
        JSON.stringify({
          version: 1,
          entries: [{ context: "normal", keys: "<Space>m", to: null }],
        }),
      );
    },
    seedUsage() {
      sqlite.exec(
        "INSERT INTO conversations(id,project_id,kind,cwd,title) VALUES('chat','q','chat','/','作業')",
      );
      sqlite
        .prepare(
          "INSERT INTO conversation_events(conversation_id,seq,type,created_at,payload) VALUES('chat',1,'turn_end',?,?)",
        )
        .run(
          clock.now(),
          JSON.stringify({
            subtype: "success",
            agent: {
              agent: "claude",
              api_provider: "default",
              model: "claude-opus-5-5",
              effort: null,
            },
            usage: {
              input_tokens: 1,
              output_tokens: 2,
              cache_read_input_tokens: 3,
              cache_creation_input_tokens: 4,
            },
            duration_ms: 10,
            permission_denials: 0,
          }),
        );
      sqlite
        .prepare(
          "INSERT INTO conversation_events(conversation_id,seq,type,created_at,payload) VALUES('chat',2,'subagent_ended',?,?)",
        )
        .run(
          clock.now(),
          JSON.stringify({
            task_id: "child",
            run_id: null,
            agent_tool_use_id: "launch",
            status: "completed",
            summary: "",
            truncated: false,
            usage: null,
            tokens: {
              agent: "claude",
              api_provider: "default",
              model: "claude-opus-5-5",
              input_tokens: 10,
              output_tokens: 1,
              cache_creation_input_tokens: 2,
              cache_read_input_tokens: 7,
            },
          }),
        );
      sqlite
        .prepare(
          "INSERT INTO completion_usage(id,agent,purpose,conversation_id,input_tokens,output_tokens,cache_creation_input_tokens,cache_read_input_tokens,cost_usd,created_at) VALUES('call','claude','title','chat',6,2,0,0,0.5,?)",
        )
        .run(clock.now());
    },
    async startWork() {
      runner = await startRunnerApp({
        database,
        clock,
        environment: testEnvironment(home),
        log: () => {},
        agent: new ScriptedAgent({ rules: [], fallback: [{ text: "作業中" }, { hold: true }] }),
      });
      const { conversationId } = (
        await runner.runtime.start({
          projectId: "p",
          kind: "chat",
          cwd: home,
          title: "処理中",
          message: "作業",
        })
      )._unsafeUnwrap();
      sqlite
        .prepare(
          "INSERT INTO drafts(conversation_id,text,updated_at,updated_by) VALUES (?,'下書き',1,'pc')",
        )
        .run(conversationId);
      sqlite
        .prepare(
          "INSERT INTO notifications(id,target_kind,target_id,reason,title,body,created_at) VALUES('n','conversation',?,'alert_info','連絡','本文',1)",
        )
        .run(conversationId);
      const terminal = sessions
        .open(
          { projectId: "p", worktreeId: null, name: "作業端末", path: home, label: "作業端末" },
          { cols: 80, rows: 24, conversationId: null },
        )
        ._unsafeUnwrap();
      return {
        terminal: terminal.id,
        read: () => ({
          record: sqlite
            .prepare(
              "SELECT d.text, c.last_seq > c.last_read_seq AS unread, n.dismissed_at FROM conversations c JOIN drafts d ON d.conversation_id=c.id JOIN notifications n ON n.target_id=c.id WHERE c.id=?",
            )
            .get(conversationId),
          state: runner?.runtime.store.get(conversationId)?.runState,
          terminal: sessions.runningId(home),
        }),
      };
    },
    async close() {
      await sessions.close();
      await runner?.shutdown();
      database.close();
      removeTempHome(home);
    },
  };
}
