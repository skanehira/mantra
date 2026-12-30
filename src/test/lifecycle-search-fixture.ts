import { createApp } from "../server/app";
import { createLifecycleDependencies } from "../server/modules/conversation/adapter/lifecycle-dependencies";
import { incomingWith } from "../server/modules/identity/test-support";
import { createWorktreeDependencies } from "../server/modules/workspace/adapter/worktree-dependencies";
import { createConversationWorkspacePort } from "../server/modules/workspace/adapter/conversation-workspace-port";
import { FakeGit } from "./fake-git";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../shared/db/test-helpers";

export function createLifecycleSearchFixture() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const { sqlite } = database;
  sqlite
    .prepare(
      "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES ('p1','予約',?,'main','w')",
    )
    .run(home);
  const insert = sqlite.prepare(
    "INSERT INTO conversations(id,project_id,kind,parent_conversation_id,title,cwd,run_state,closed_at,last_activity_at) VALUES (?,'p1',?,?,?,?,'idle',?,?)",
  );
  insert.run("closed", "chat", null, "在庫の閉じた相談", home, 2000, 2000);
  insert.run("t1", "thread", "closed", "在庫の終えたスレッド", home, 3000, 3000);
  const app = createApp({
    build: "test",
    lifecycle: createLifecycleDependencies({
      database: () => database,
      runner: {
        async forward() {
          throw new Error("検索ではランナーを呼びません");
        },
      },
      workspace: createConversationWorkspacePort(
        createWorktreeDependencies(() => database, {
          git: new FakeGit().worktreePort(),
          inboxChanged: () => {},
        }),
      ),
      log: () => {},
      now: () => 100_000,
      withdraw: async () => {},
      changed: () => {},
      conversationChanged: () => {},
    }),
  });
  return {
    request: (path: string) => app.request(path, {}, incomingWith("127.0.0.1", 1)),
    close() {
      database.close();
      removeTempHome(home);
    },
  };
}
