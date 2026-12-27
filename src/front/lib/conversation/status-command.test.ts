import { describe, expect, it, vi } from "vite-plus/test";
import { BufferController, type WindowHandle } from "../../buffer/controller";
import type { ConversationStatus } from "../../../shared/activity/stage";
import type {
  CardSign,
  ColumnName,
  InboxCard,
  InboxResponse,
  ProjectsResponse,
} from "../../../shared/inbox/schema";
import { board } from "../inbox.test-support";
import {
  createStatusCardLookup,
  registerStatusCommand,
  type StatusCardLookup,
} from "./status-command";

const conversationCard = (values: Partial<InboxCard> = {}): InboxCard => ({
  key: "conversation:c",
  id: "c",
  project: { id: "p", name: "p" },
  title: "t",
  sign: "instruction",
  section: "instruction",
  reason: "turn_ended",
  status: "",
  statusDetail: "",
  notice: "",
  stage: null,
  pullRequests: null,
  unread: false,
  lastActivityAt: 100,
  closedAt: null,
  designCompletedAt: null,
  doneAt: null,
  stageLabel: null,
  stageChangedAt: null,
  workDurationMs: null,
  workTime: null,
  threadAnswers: 0,
  activity: null,
  progress: null,
  tree: null,
  merge: null,
  prMerge: null,
  ...values,
});

function handle(view: string, id?: string): WindowHandle {
  return {
    view,
    name: view,
    posKey: view,
    url: "/",
    lines: () => [],
    position: () => ({ line: 0, column: 0, topLine: 0, ...(id === undefined ? {} : { id }) }),
    place: () => {},
    focus: () => {},
    scrollCursor: () => {},
  };
}

function setup(url = "/conversations/c") {
  const notices: { message: string; kind?: "error" | "info" }[] = [];
  const controller = new BufferController({
    url,
    notify: (message, kind) => notices.push({ message, kind }),
  });
  const setStatus = vi.fn(async (_id: string, status: ConversationStatus) => ({ status }));
  const lookup: StatusCardLookup = { card: () => undefined, treeItem: () => undefined };
  registerStatusCommand({ controller, setStatus, lookup });
  const run = async (args: string[]) => {
    await controller.commands.get("status")!.run(args, args.join(" "));
  };
  const main = (view: string, id?: string) => {
    controller.registerWindow("main", handle(view, id));
    controller.update({ active: "main" });
  };
  const tree = (id: string) => {
    controller.registerWindow("tree", handle("tree", id));
    controller.update({ active: "tree" });
  };
  const right = (view: string, target: string) => {
    controller.openRight({ view, target }, { focus: false });
    controller.update({ active: "right" });
  };
  return { controller, setStatus, lookup, notices, run, main, tree, right };
}

const noConversationMessage =
  "ステータスを変える会話がありません。会話を開くか、一覧でカードを選んでから実行してください";

describe(":status の引数の検査", () => {
  it.each([
    ["引数がない", []],
    ["引数が 2 つ以上ある", ["pending", "extra"]],
  ] as const)("%sと、使い方をメッセージに出し、ステータスを変えない", async (_case, args) => {
    const f = setup();
    f.main("conversation");
    await f.run([...args]);
    expect(f.setStatus).not.toHaveBeenCalled();
    expect(f.notices).toEqual([{ message: "使い方: :status <ステータス>", kind: "error" }]);
  });

  it("指定できない値を書くと、エラーのメッセージを出してステータスを変えない", async () => {
    const f = setup();
    f.main("conversation");
    await f.run(["unknown"]);
    expect(f.setStatus).not.toHaveBeenCalled();
    expect(f.notices).toEqual([
      {
        message:
          "ステータスは reply・design・design_review・implement・impl_review・pending・done のどれかを指定してください",
        kind: "error",
      },
    ]);
  });
});

describe(":status の対象の会話", () => {
  it("分割ウィンドウに会話の画面を出しているときは、その会話のステータスを変える", async () => {
    const f = setup("/conversations/c");
    f.main("conversation");
    await f.run(["implement"]);
    expect(f.setStatus).toHaveBeenCalledWith("c", "implement");
    expect(f.notices).toEqual([{ message: "ステータスを実装にしました", kind: "info" }]);
  });

  it.each([
    ["会話のファイル", "/conversations/c/file?path=a.ts", "file"],
    ["変更の一覧", "/conversations/c/changes", "file-changes"],
  ] as const)("%sを出しているときも、その会話のステータスを変える", async (_case, url, view) => {
    const f = setup(url);
    f.main(view);
    await f.run(["design_review"]);
    expect(f.setStatus).toHaveBeenCalledWith("c", "design_review");
  });

  it("入力欄にフォーカスがあるときは、送り先の会話のステータスを変える", async () => {
    const f = setup();
    f.controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      submit: () => {},
      close: () => {},
      scope: "c",
    });
    await f.run(["pending"]);
    expect(f.setStatus).toHaveBeenCalledWith("c", "pending");
    expect(f.notices).toEqual([{ message: "ステータスをペンディングにしました", kind: "info" }]);
  });

  it("入力欄の送り先がスレッドのときは、スレッドは変えられないというエラーを出す", async () => {
    const f = setup();
    f.setStatus.mockRejectedValue(new Error("スレッドのステータスは変えられません"));
    f.controller.openPrompt({
      label: "指示",
      target: "スレッド: 会話",
      verb: "送る",
      submit: () => {},
      close: () => {},
      scope: "t",
    });
    await f.run(["pending"]);
    expect(f.notices).toEqual([{ message: "スレッドのステータスは変えられません", kind: "error" }]);
  });

  it("入力欄の送り先の会話が決まらないときは、会話が特定できないというエラーを出す", async () => {
    const f = setup();
    f.controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      submit: () => {},
      close: () => {},
    });
    await f.run(["pending"]);
    expect(f.setStatus).not.toHaveBeenCalled();
    expect(f.notices).toEqual([{ message: noConversationMessage, kind: "error" }]);
  });

  it.each([
    ["タイムライン", "timeline", "c", "c"],
    ["タスクの詳細", "timeline-task", "c", "c"],
    ["サブエージェントの一覧", "subagents", "c", "c"],
    ["サブエージェントの表示", "subagent", "c/agent-1", "c"],
    ["実行中のコマンドの一覧", "commands", "c", "c"],
    ["実行中のコマンドの表示", "command", "c/cmd-1", "c"],
    ["ストックの一覧", "stock-list", "c", "c"],
    ["スレッドの一覧", "stock-thread-list", "c", "c"],
    ["会話の範囲のファイルツリー", "file-tree", "c", "c"],
  ] as const)(
    "右のウィンドウで%sを出しているときは、その会話のステータスを変える",
    async (_case, view, target, id) => {
      const f = setup();
      f.right(view, target);
      await f.run(["pending"]);
      expect(f.setStatus).toHaveBeenCalledWith(id, "pending");
      expect(f.notices).toEqual([{ message: "ステータスをペンディングにしました", kind: "info" }]);
    },
  );

  it.each(["thread", "stock-thread"] as const)(
    "右のウィンドウでスレッドの表示 (%s) を出しているときは、スレッドは変えられないというエラーを出す",
    async (view) => {
      const f = setup();
      f.right(view, "t");
      await f.run(["pending"]);
      expect(f.setStatus).not.toHaveBeenCalled();
      expect(f.notices).toEqual([
        { message: "スレッドのステータスは変えられません", kind: "error" },
      ]);
    },
  );

  it.each([
    ["タイムライン", "timeline", "c"],
    ["ファイルツリー", "file-tree", "c"],
  ] as const)(
    "右のウィンドウで%sの案内を出しているときは、会話が特定できないというエラーを出す",
    async (_case, view, target) => {
      const f = setup("/");
      f.right(view, target);
      await f.run(["pending"]);
      expect(f.setStatus).not.toHaveBeenCalled();
      expect(f.notices).toEqual([{ message: noConversationMessage, kind: "error" }]);
    },
  );

  it("右のウィンドウでストックの 1 件の表示の案内を出しているときは、会話が特定できないというエラーを出す", async () => {
    const f = setup("/");
    f.controller.openRight({ view: "stock-item", target: "item1", parent: "c" }, { focus: false });
    f.controller.update({ active: "right" });
    await f.run(["pending"]);
    expect(f.setStatus).not.toHaveBeenCalled();
    expect(f.notices).toEqual([{ message: noConversationMessage, kind: "error" }]);
  });

  it.each(["thread", "stock-thread"] as const)(
    "右のウィンドウでスレッドの表示 (%s) の案内を出していても、スレッドは変えられないというエラーを出す",
    async (view) => {
      const f = setup("/");
      f.controller.openRight({ view, target: "t", parent: "c" }, { focus: false });
      f.controller.update({ active: "right" });
      await f.run(["pending"]);
      expect(f.setStatus).not.toHaveBeenCalled();
      expect(f.notices).toEqual([
        { message: "スレッドのステータスは変えられません", kind: "error" },
      ]);
    },
  );

  it("右のウィンドウでストックの 1 件の表示を出しているときは、parent の会話のステータスを変える", async () => {
    const f = setup();
    f.controller.openRight({ view: "stock-item", target: "item1", parent: "c" }, { focus: false });
    f.controller.update({ active: "right" });
    await f.run(["pending"]);
    expect(f.setStatus).toHaveBeenCalledWith("c", "pending");
    expect(f.notices).toEqual([{ message: "ステータスをペンディングにしました", kind: "info" }]);
  });

  it.each([
    ["プロジェクトのファイルツリー", "project-file-tree", "p"],
    ["バックアップの一覧", "backups", "settings"],
    ["メッセージの一覧", "messages", ""],
  ] as const)(
    "右のウィンドウで%sを出しているときは、会話が特定できないというエラーを出す",
    async (_case, view, target) => {
      const f = setup();
      f.right(view, target);
      await f.run(["pending"]);
      expect(f.setStatus).not.toHaveBeenCalled();
      expect(f.notices).toEqual([{ message: noConversationMessage, kind: "error" }]);
    },
  );

  it("そのほかの画面では、会話が特定できないというエラーを出す", async () => {
    const f = setup("/settings");
    f.main("settings");
    await f.run(["pending"]);
    expect(f.setStatus).not.toHaveBeenCalled();
    expect(f.notices).toEqual([{ message: noConversationMessage, kind: "error" }]);
  });
});

describe(":status のボードとツリーの対象", () => {
  const cardOn = (
    f: ReturnType<typeof setup>,
    section: InboxCard["section"],
    column: ColumnName,
    sign: CardSign = "working",
    id = "c",
  ) => {
    f.lookup.card = () => ({
      card: conversationCard({ id, key: `conversation:${id}`, section, sign }),
      column,
    });
  };

  it("一覧のボードではカーソルのカードの会話のステータスを変え、カードが別のカラムへ移るときはメッセージを出さない", async () => {
    const f = setup("/");
    f.main("inbox", "conversation:c");
    cardOn(f, "instruction", "urgent", "instruction");
    await f.run(["pending"]);
    expect(f.setStatus).toHaveBeenCalledWith("c", "pending");
    expect(f.notices).toEqual([]);
  });

  it("プロジェクトのボードでも、カーソルのカードの会話のステータスを変える", async () => {
    const f = setup("/projects/p");
    f.main("project", "conversation:c");
    cardOn(f, "working", "design");
    await f.run(["implement"]);
    expect(f.setStatus).toHaveBeenCalledWith("c", "implement");
    expect(f.notices).toEqual([]);
  });

  it("判断待ちのカードは要対応に残るので、成功のメッセージを出す", async () => {
    const f = setup("/");
    f.main("inbox", "conversation:c");
    cardOn(f, "decision", "urgent", "decision");
    await f.run(["design_review"]);
    expect(f.setStatus).toHaveBeenCalledWith("c", "design_review");
    expect(f.notices).toEqual([{ message: "ステータスを設計レビューにしました", kind: "info" }]);
  });

  it("指定したステータスのカラムが今のカラムと同じなら、成功のメッセージを出す", async () => {
    const f = setup("/");
    f.main("inbox", "conversation:c");
    cardOn(f, "working", "implement");
    await f.run(["impl_review"]);
    expect(f.setStatus).toHaveBeenCalledWith("c", "impl_review");
    expect(f.notices).toEqual([{ message: "ステータスを実装レビューにしました", kind: "info" }]);
  });

  it("ボードのカーソルが「ほか N 件を表示する」や「会話を始める」のカードのときは、会話が特定できないというエラーを出す", async () => {
    const f = setup("/");
    f.main("inbox", "expand:done");
    await f.run(["pending"]);
    expect(f.setStatus).not.toHaveBeenCalled();
    expect(f.notices).toEqual([{ message: noConversationMessage, kind: "error" }]);
  });

  it.each([
    ["プロジェクトの下の行", "project:p:conversation:c", "instruction"],
    ["要対応の行", "urgent:conversation:c", "instruction"],
    ["PR 待ちの行", "project:p:conversation:c", "waiting"],
    ["マージ承認待ちの行", "project:p:conversation:c", "merge_approval"],
  ] as const)(
    "左のツリーでフォーカスした会話の行 (%s) は手動のステータスでツリーから消えるので、成功のメッセージを出さない",
    async (_case, line, sign) => {
      const f = setup("/");
      f.tree(line);
      f.lookup.treeItem = () => sign;
      await f.run(["pending"]);
      expect(f.setStatus).toHaveBeenCalledWith("c", "pending");
      expect(f.notices).toEqual([]);
    },
  );

  it.each(["decision", "working"] as const)(
    "左のツリーの行が %s のときはツリーに残るので、成功のメッセージを出す",
    async (sign) => {
      const f = setup("/");
      f.tree("project:p:conversation:c");
      f.lookup.treeItem = () => sign;
      await f.run(["pending"]);
      expect(f.setStatus).toHaveBeenCalledWith("c", "pending");
      expect(f.notices).toEqual([{ message: "ステータスをペンディングにしました", kind: "info" }]);
    },
  );

  it.each([
    "project:p",
    "urgent",
    "toggle:p",
    "project:p:terminal:t1",
    "search",
    "workspace",
  ] as const)(
    "左のツリーでフォーカスが会話の行でない (%s) ときは、会話が特定できないというエラーを出す",
    async (line) => {
      const f = setup("/");
      f.tree(line);
      await f.run(["pending"]);
      expect(f.setStatus).not.toHaveBeenCalled();
      expect(f.notices).toEqual([{ message: noConversationMessage, kind: "error" }]);
    },
  );
});

describe(":status の失敗", () => {
  it("API がエラーを返したら、そのメッセージを出して成功のメッセージは出さない", async () => {
    const f = setup();
    f.main("conversation");
    f.setStatus.mockRejectedValue(
      new Error("閉じた会話のステータスは変えられません。開き直してから変更してください"),
    );
    await f.run(["pending"]);
    expect(f.notices).toEqual([
      {
        message: "閉じた会話のステータスは変えられません。開き直してから変更してください",
        kind: "error",
      },
    ]);
  });
});

describe(":status の対象を引く lookup", () => {
  const homeCard = conversationCard({
    key: "conversation:home",
    id: "home",
    section: "working",
    sign: "working",
  });
  const projectCard = conversationCard({
    key: "conversation:proj",
    id: "proj",
    section: "instruction",
    sign: "instruction",
  });
  const home = board({ implement: [homeCard] });
  const projectBoards: Record<string, InboxResponse> = { p: board({ reply: [projectCard] }) };
  const projects: ProjectsResponse = {
    homeTerminals: [],
    urgent: [
      {
        key: "conversation:urgent",
        id: "urgent",
        project: { id: "p", name: "p" },
        title: "u",
        lastActivityAt: 1,
        sign: "decision",
        unread: false,
      },
    ],
    projects: [
      {
        id: "p",
        name: "p",
        colorIndex: 0,
        counts: { decision: 0, instruction: 0, working: 0 },
        conversationTotal: 1,
        conversations: [
          { id: "tree", title: "t", sign: "waiting", unread: false },
          { id: "merge", title: "m", sign: "merge_approval", unread: false },
        ],
        terminals: [],
      },
    ],
  };

  it("一覧のボードのカードは、その列と一緒に返す", () => {
    const lookup = createStatusCardLookup({
      url: () => "/",
      inbox: () => home,
      board: () => null,
      projects: () => projects,
    });
    expect(lookup.card("conversation:home", "inbox")).toEqual({
      card: homeCard,
      column: "implement",
    });
    expect(lookup.card("expand:done", "inbox")).toBeUndefined();
  });

  it("プロジェクトのボードのカードは、呼び出したときの URL のプロジェクトのボードから返す", () => {
    let url = "/projects/p";
    const lookup = createStatusCardLookup({
      url: () => url,
      inbox: () => home,
      board: (id) => projectBoards[id] ?? null,
      projects: () => projects,
    });
    expect(lookup.card("conversation:proj", "project")).toEqual({
      card: projectCard,
      column: "reply",
    });
    url = "/projects/q";
    expect(lookup.card("conversation:proj", "project")).toBeUndefined();
    url = "/";
    expect(lookup.card("conversation:proj", "project")).toBeUndefined();
  });

  it.each([
    ["要対応の行", "urgent:conversation:urgent", "decision"],
    ["プロジェクトの会話の行", "project:p:conversation:tree", "waiting"],
    ["マージ承認待ちの行", "project:p:conversation:merge", "merge_approval"],
  ] as const)("ツリーの%sから記号を返す", (_case, id, sign) => {
    const lookup = createStatusCardLookup({
      url: () => "/",
      inbox: () => home,
      board: () => null,
      projects: () => projects,
    });
    expect(lookup.treeItem(id)).toBe(sign);
  });

  it("ツリーをまだ読み込んでいなければ、記号を返さない", () => {
    const lookup = createStatusCardLookup({
      url: () => "/",
      inbox: () => null,
      board: () => null,
      projects: () => null,
    });
    expect(lookup.treeItem("urgent:conversation:urgent")).toBeUndefined();
  });
});
