import { describe, expect, it } from "vite-plus/test";
import {
  buildImplementationRequest,
  implementationInstructions,
  implementationRequestTooLong,
  implementationTitle,
  mentionsSkill,
  parseCompleteDesignInput,
  skillCommandName,
} from "./implementation-request";

const commit = "a".repeat(40);
const base = {
  mode: "implement" as const,
  approval_seq: 2,
  skill: "api-build",
  skill_source: { seq: 3 },
  subject: "予約の取消期限",
  base_commit: commit,
  documents: ["docs/design/booking.md"],
};

describe("設計の完了の入力", () => {
  it("design_only は mode と approval_seq だけを受け付ける", () => {
    expect(parseCompleteDesignInput({ mode: "design_only", approval_seq: 4 })).toEqual({
      ok: true,
      request: { mode: "design_only", approvalSeq: 4 },
    });
    expect(
      parseCompleteDesignInput({ mode: "design_only", approval_seq: 4, subject: "x" }),
    ).toEqual({
      ok: false,
      message:
        "design_only は mode と approval_seq だけを指定してください。実装へ進むときは mode を implement にしてください。",
    });
  });

  it("実装に進む入力は対象、設計書、issue、要件、スキル、指示を正規化する", () => {
    expect(
      parseCompleteDesignInput({
        ...base,
        mode: "implement",
        subject: " 予約の取消期限 ",
        skill: " api-build ",
        requirements: " 24 時間前まで ",
        instructions: " 期限切れもテスト ",
        issues: [12, 13],
      }),
    ).toEqual({
      ok: true,
      request: {
        mode: "implement",
        approvalSeq: 2,
        skill: "api-build",
        skillSource: { seq: 3 },
        subject: "予約の取消期限",
        baseCommit: commit,
        documents: ["docs/design/booking.md"],
        issues: [12, 13],
        requirements: "24 時間前まで",
        instructions: "期限切れもテスト",
      },
    });
  });

  it("プロジェクトの指示は AGENTS.md か CLAUDE.md だけを指定元にできる", () => {
    for (const path of ["AGENTS.md", "CLAUDE.md"])
      expect(parseCompleteDesignInput({ ...base, skill_source: { path } }).ok).toBe(true);
    for (const path of ["README.md", "docs/AGENTS.md", "./AGENTS.md", "AGENTS.md "])
      expect(parseCompleteDesignInput({ ...base, skill_source: { path } })).toEqual({
        ok: false,
        message:
          'skill_source は会話なら {seq}、プロジェクトなら {path: "AGENTS.md"} または {path: "CLAUDE.md"}、全体の設定なら {setting: "implementation_skill"} を指定してください。',
      });
  });

  it("全体の設定の実装スキルを指定元にできる", () => {
    expect(
      parseCompleteDesignInput({
        ...base,
        skill: "dev-impl",
        skill_source: { setting: "implementation_skill" },
      }),
    ).toEqual({
      ok: true,
      request: {
        mode: "implement",
        approvalSeq: 2,
        skill: "dev-impl",
        skillSource: { setting: "implementation_skill" },
        subject: "予約の取消期限",
        baseCommit: commit,
        documents: ["docs/design/booking.md"],
        issues: [],
        requirements: null,
        instructions: null,
      },
    });
    for (const skill_source of [{ setting: "other" }, { setting: "implementation_skill", seq: 1 }])
      expect(parseCompleteDesignInput({ ...base, skill_source })).toEqual({
        ok: false,
        message:
          'skill_source は会話なら {seq}、プロジェクトなら {path: "AGENTS.md"} または {path: "CLAUDE.md"}、全体の設定なら {setting: "implementation_skill"} を指定してください。',
      });
  });

  it.each([
    ["絶対パス", "/docs/design.md"],
    ["上位への移動", "docs/../design.md"],
    ["現在のディレクトリ", "docs/./design.md"],
    ["空の要素", "docs//design.md"],
    ["空のパス", ""],
    ["ドライブ指定", "C:\\docs\\design.md"],
  ])("設計書のパスが%sなら断る", (_name, path) => {
    expect(parseCompleteDesignInput({ ...base, documents: [path] })).toEqual({
      ok: false,
      message:
        "documents のパスはリポジトリからの相対パスで指定し、絶対パスや上位への移動を含めないでください。",
    });
  });

  it.each([
    [
      "設計書も issue も要件も無い",
      { documents: undefined, issues: undefined, requirements: undefined },
    ],
    ["空の設計書", { documents: [] }],
    ["重複した設計書", { documents: ["docs/a.md", "docs/a.md"] }],
    ["空の issue", { issues: [] }],
    ["重複した issue", { issues: [12, 12] }],
    ["0 の issue", { issues: [0] }],
    ["空白だけの要件", { requirements: " \n " }],
    ["空白だけの指示", { instructions: "　" }],
    ["空白だけの対象", { subject: "　" }],
    ["空白を含むスキル", { skill: "api build" }],
    ["空白だけの設計書", { documents: [" "] }],
  ])("%sは断る", (_name, patch) => {
    const result = parseCompleteDesignInput({ ...base, ...patch });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).not.toBe("");
  });

  it("未定義のキーを断る", () => {
    const result = parseCompleteDesignInput({ ...base, conversation_id: "c1" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toBe(
      "指定できない引数が含まれています (conversation_id)。complete_design の引数だけを指定してください。",
    );
  });

  it("対象は Unicode のコードポイントで 1〜40 文字にする", () => {
    expect(parseCompleteDesignInput({ ...base, subject: "😀".repeat(40) }).ok).toBe(true);
    expect(parseCompleteDesignInput({ ...base, subject: "😀".repeat(41) })).toEqual({
      ok: false,
      message: "subject には実装の対象を表す 1 行 (1〜40 文字) を指定してください。",
    });
    expect(parseCompleteDesignInput({ ...base, subject: "" })).toEqual({
      ok: false,
      message: "subject には実装の対象を表す 1 行 (1〜40 文字) を指定してください。",
    });
  });

  it.each([
    ["40 桁の SHA-1", "a".repeat(40), true],
    ["64 桁の SHA-256", "0".repeat(64), true],
    ["39 桁", "a".repeat(39), false],
    ["大文字", "A".repeat(40), false],
    ["16 進でない", "g".repeat(40), false],
  ])("起点のコミットが%sなら%s", (_name, value, accepted) => {
    const result = parseCompleteDesignInput({ ...base, base_commit: value });
    expect(result.ok).toBe(accepted);
    if (!accepted) expect(result).toEqual({ ok: false, message: expect.any(String) });
  });

  it("設計書、issue、要件のうち 1 つでもあれば受け付ける", () => {
    expect(
      parseCompleteDesignInput({
        mode: "implement",
        approval_seq: 2,
        skill: "api-build",
        skill_source: { path: "AGENTS.md" },
        subject: "在庫の引き当て",
        base_commit: commit,
        issues: [7],
      }).ok,
    ).toBe(true);
    expect(
      parseCompleteDesignInput({
        mode: "implement",
        approval_seq: 2,
        skill: "api-build",
        skill_source: { seq: 1 },
        subject: "在庫の引き当て",
        base_commit: commit,
        requirements: "引き当ては予約と同時に行う",
      }).ok,
    ).toBe(true);
  });
});

describe("スキル名の照合", () => {
  it.each([
    ["/api-build を使ってください", "api-build", true],
    ["api-build", "api-build", true],
    ["api-build2 を使う", "api-build", false],
    ["my-api-build を使う", "api-build", false],
    ["harness:api-build を使う", "api-build", false],
    ["harness:api-build を使う", "harness:api-build", true],
    ["api_build", "api-build", false],
  ])("%s に %s は%s", (text, skill, expected) => {
    expect(mentionsSkill(text, skill)).toBe(expected);
  });
});

describe("初回の指示", () => {
  it("先頭のスラッシュコマンドに続けて、対象、設計書、対象 issue、要件、実装スキル、追加の指示、作業場所の順に並べる", () => {
    const text = buildImplementationRequest({
      subject: "予約の取消期限",
      skill: "api-build",
      skillCommand: "/api-build",
      documents: ["docs/design/booking.md"],
      issues: [12, 13],
      requirements: "予約開始の 24 時間前まで取り消せる",
      instructions: "期限を過ぎた場合もテストする",
      worktreePath: "/repo/.claude/worktrees/chat-20261218-1200",
    });
    const lines = text.split("\n");
    expect(lines.slice(0, 7)).toEqual([
      "/api-build 予約の取消期限を実装してください。",
      "設計書　docs/design/booking.md",
      "対象 issue　#12、#13",
      "要件　予約開始の 24 時間前まで取り消せる",
      "実装スキル　api-build",
      "追加の指示　期限を過ぎた場合もテストする",
      "作業場所　/repo/.claude/worktrees/chat-20261218-1200",
    ]);
    expect(text).toContain("作成済みのこの worktree を使い");
    expect(text).toContain("対象「予約の取消期限」");
    expect(text).toContain("作業場所「/repo/.claude/worktrees/chat-20261218-1200」");
    expect(text).toContain(
      "再指定の返答があるまでプロジェクトのセットアップや変更を行わず、同じ会話で続けてください。",
    );
  });

  it("設計の完了を知らせる判断と、実装スキルの決め方を開発者が始めた会話の実行にだけ渡す", () => {
    const text = implementationInstructions({ kind: "chat" });
    for (const phrase of [
      "mcp__mantra__complete_design",
      "サブエージェントには委ねない",
      "相談、レビューのみ、設計の取りやめなら",
      "確定版の承認を待って",
      "設計だけの依頼",
      "ask_developer",
      "会話での指定を優先",
      "AGENTS.md",
      "CLAUDE.md",
      "スキルは会話での指定を優先し、指定がなければ実装の起点のコミットにあるリポジトリ直下の AGENTS.md か CLAUDE.md の指定に従い、それもなければ全体の設定の実装スキルに従います。",
      "指示ファイルに指定があるのは、実装の起点のコミットで追跡している AGENTS.md と CLAUDE.md だけです。",
      "両方の指示ファイルに異なる指定があるときは、全体の設定があっても会話で確認します。",
      "全体の設定の実装スキル",
      'skill_source に {setting: "implementation_skill"} を指定します',
      "この実行を開いた時点の全体の設定の実装スキルは「未設定」です",
      "追加の指示に書いた値は実行を開いた時点のもので、会話の途中で設定が変わっても変わりません。",
      "照合はランナーが complete_design の呼び出しの時点の最新の設定で行います。",
      "おまかせ",
      "候補の列挙や使用例",
      "README や設計書の記載",
      "history_read",
      "8,000 文字",
      "result が design_only",
      "result が started か existing",
    ])
      expect(text).toContain(phrase);
    expect(implementationInstructions({ kind: "chat" }, "dev-impl")).toContain(
      "全体の設定の実装スキルは「dev-impl」です",
    );
    expect(implementationInstructions({ kind: "thread" })).toBe("");
  });

  it("スラッシュコマンドのスキル名は、明示された接頭辞を変えず、ハーネスの版に同じ名前のスキルがあるときだけハーネスの名前を付ける", () => {
    const harness = { name: "fork", hasSkill: (name: string) => name === "dev-impl" };
    expect(skillCommandName("dev-impl", harness)).toBe("fork:dev-impl");
    expect(skillCommandName("api-build", harness)).toBe("api-build");
    expect(skillCommandName("harness:dev-impl", harness)).toBe("harness:dev-impl");
    expect(skillCommandName("my:api-build", harness)).toBe("my:api-build");
    expect(skillCommandName("dev-impl", null)).toBe("dev-impl");
  });

  it("題名は「実装 · <対象>」とする", () => {
    expect(implementationTitle("予約の取消期限")).toBe("実装 · 予約の取消期限");
  });

  it("依頼は 8,000 文字をコードポイントで数える", () => {
    expect(implementationRequestTooLong("😀".repeat(8_000))).toBe(false);
    expect(implementationRequestTooLong("😀".repeat(8_001))).toBe(true);
  });
});
