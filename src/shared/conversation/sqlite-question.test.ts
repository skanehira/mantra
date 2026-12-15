import { and, asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { questions } from "../db/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../db/test-helpers";
import { awaitingDecision } from "./sqlite-question";

describe("判断待ちの質問の条件", () => {
  let home: string;
  let database: OpenedDatabase;
  beforeEach(() => {
    home = createTempHome();
    database = openMigratedDatabase(home);
    database.sqlite
      .prepare(
        "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','test','/p','main','w')",
      )
      .run();
    database.sqlite
      .prepare("INSERT INTO conversations (id,project_id,kind,cwd) VALUES ('c','p','chat','/p')")
      .run();
  });
  afterEach(() => {
    database.close();
    removeTempHome(home);
  });
  function event(seq: number, type: string, payload: unknown) {
    database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('c',?,?,?,?)",
      )
      .run(seq, type, JSON.stringify(payload), seq * 100);
  }
  function question(id: string, seq: number, kind: "text" | "choice", answered = false) {
    database.sqlite
      .prepare(
        "INSERT INTO questions (id,conversation_id,seq,kind,text,answered) VALUES (?,'c',?,?,?,?)",
      )
      .run(id, seq, kind, `質問 ${id}`, answered ? 1 : 0);
  }
  function questionIds() {
    return database.db
      .select({ id: questions.id })
      .from(questions)
      .where(and(eq(questions.conversationId, "c"), awaitingDecision()))
      .orderBy(asc(questions.seq), sql`${questions}.rowid`)
      .all()
      .map((value) => value.id);
  }
  it.each([
    { origin: "developer", kept: false },
    { origin: "interrupt", kept: false },
    { origin: "stock", kept: false },
    { origin: "answer_text", kept: false },
    { origin: "queued", kept: true },
    { origin: "flow", kept: true },
    { origin: "resume", kept: true },
    { origin: "finish_proposal", kept: true },
  ])(
    "US-073: 文章の質問の後に由来 $origin の発言があると、判断待ちに残る: $kept",
    async ({ origin, kept }) => {
      event(2, "assistant_text", { text: "質問 t", parent_tool_use_id: null });
      question("t", 2, "text");
      event(3, "user_message", { text: "次の指示", origin, images: [] });
      expect(questionIds()).toEqual(kept ? ["t"] : []);
    },
  );
  it("US-073: 選択式の質問と、開発者の発言より後の文章の質問は、発言があっても判断待ちに残り、回答済みの質問は残らない", async () => {
    question("choice", 2, "choice");
    event(3, "user_message", { text: "次の指示", origin: "developer", images: [] });
    question("later", 4, "text");
    question("answered-choice", 5, "choice", true);
    question("answered-text", 6, "text", true);
    expect(questionIds()).toEqual(["choice", "later"]);
  });
  it("US-073: 開発者の発言の後に、更新が前の番の文章の質問を足しても判断待ちに出さない", async () => {
    event(3, "user_message", { text: "次の指示", origin: "developer", images: [] });
    question("earlier", 2, "text");
    question("current", 4, "text");
    expect(questionIds()).toEqual(["current"]);
  });
  it("文章の質問のあとに送った発言を取り消すと、その質問は判断待ちに残る", async () => {
    question("asked", 1, "text");
    event(2, "user_message", { text: "A で", origin: "developer", images: [] });
    event(3, "retracted", { seq: 2, client_id: "reply" });
    expect(questionIds()).toEqual(["asked"]);
  });
  it("取り消した返事を送り直すと、ほかの会話の取り消しに関わらず、文章の質問は判断待ちから外れる", async () => {
    database.sqlite
      .prepare("INSERT INTO conversations (id,project_id,kind,cwd) VALUES ('d','p','chat',?)")
      .run("/p");
    question("asked", 1, "text");
    const reply = { text: "A で", origin: "developer", images: [] };
    event(2, "user_message", reply);
    event(3, "retracted", { seq: 2, client_id: "reply" });
    event(4, "user_message", reply);
    database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('d',1,'retracted',?,1)",
      )
      .run(JSON.stringify({ seq: 4, client_id: "other" }));
    expect(questionIds()).toEqual([]);
  });
});
