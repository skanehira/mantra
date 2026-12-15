import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../db/test-helpers";
import type { OpenedDatabase } from "../db/open";
import { readTimelinePlans } from "./sqlite-timeline";
import { parseTimelineOps } from "./timeline-replay";

let home: string;
let database: OpenedDatabase;
beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

it("引き継いだ操作をすべて当ててから、この会話で成功した呼び出しを結果の記録番号の順に当てる", () => {
  database.sqlite
    .prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, run_state) VALUES ('thread', 'p', 'thread', '/p', 'idle')",
    )
    .run();
  const insert = database.sqlite.prepare(
    "INSERT INTO timeline_entries (conversation_id, phase, seq, at, tool_use_id, agent_id, ops) VALUES ('thread', ?, ?, ?, ?, NULL, ?)",
  );
  const op = (id: string) => JSON.stringify([{ op: "add", id }]);
  insert.run(1, 4, 40, "later", op("later"));
  insert.run(1, 1, 10, "first", op("first"));
  for (const seq of [2, 0, 1]) insert.run(0, seq, seq, `inherited-${seq}`, op(`inherited-${seq}`));

  expect(
    readTimelinePlans(database.sqlite, ["thread"])
      .get("thread")
      ?.map(({ toolUseId }) => toolUseId),
  ).toEqual(["inherited-0", "inherited-1", "inherited-2", "first", "later"]);
});

it("計画の操作を読むと、引き継いだ操作かを見分ける段と記録番号を添えて返す", () => {
  database.sqlite
    .prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, run_state) VALUES ('fork', 'p', 'chat', '/p', 'idle')",
    )
    .run();
  const insert = database.sqlite.prepare(
    "INSERT INTO timeline_entries (conversation_id, phase, seq, at, tool_use_id, agent_id, ops) VALUES ('fork', ?, ?, ?, ?, NULL, ?)",
  );
  const ops = [{ op: "add", id: "a" }];
  insert.run(0, 2, 20, "inherited", JSON.stringify(ops));
  insert.run(1, 5, 50, "own", JSON.stringify(ops));

  expect(readTimelinePlans(database.sqlite, ["fork"]).get("fork")).toEqual([
    { at: 20, toolUseId: "inherited", ops: parseTimelineOps(ops), phase: 0, seq: 2 },
    { at: 50, toolUseId: "own", ops: parseTimelineOps(ops), phase: 1, seq: 5 },
  ]);
});
