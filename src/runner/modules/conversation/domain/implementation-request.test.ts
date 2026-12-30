import { describe, expect, it } from "vite-plus/test";
import {
  buildImplementationRequest,
  designSkillFromMessage,
  designSkillFromSkillTool,
  implementationInstructions,
  implementationRequestTooLong,
  implementationRunsAtRoot,
  implementationSkillFor,
  legacyRequestHash,
  parseCompleteDesignInput,
  requestHash,
  requestMatches,
  resolveImplementationSkill,
  skillCommandName,
} from "./implementation-request";

const commit = "a".repeat(40);
const base = {
  mode: "implement" as const,
  approval_seq: 2,
  skill: "dev-feat-impl" as const,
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

  it("実装に進む入力は対象、設計書、issue、要件、指示を正規化する", () => {
    expect(
      parseCompleteDesignInput({
        ...base,
        mode: "implement",
        subject: " 予約の取消期限 ",
        requirements: " 24 時間前まで ",
        instructions: " 期限切れもテスト ",
        issues: [12, 13],
      }),
    ).toEqual({
      ok: true,
      request: {
        mode: "implement",
        approvalSeq: 2,
        skill: "dev-feat-impl",
        subject: "予約の取消期限",
        baseCommit: commit,
        documents: ["docs/design/booking.md"],
        issues: [12, 13],
        requirements: "24 時間前まで",
        instructions: "期限切れもテスト",
      },
    });
  });

  it("skill は dev-feat-impl か dev-impl だけを受け付け、実装では必須にする", () => {
    expect(parseCompleteDesignInput({ ...base, skill: "dev-impl" }).ok).toBe(true);
    expect(parseCompleteDesignInput({ ...base, skill: "dev-feat-impl" }).ok).toBe(true);
    expect(parseCompleteDesignInput({ ...base, skill: "api-build" })).toEqual({
      ok: false,
      message: "skill には dev-feat-impl か dev-impl を指定してください。",
    });
    expect(parseCompleteDesignInput({ ...base, skill: " " })).toEqual({
      ok: false,
      message: "skill には dev-feat-impl か dev-impl を指定してください。",
    });
    const missing = parseCompleteDesignInput({ ...base, skill: undefined });
    expect(missing).toEqual({
      ok: false,
      message: "実装を始めるには skill に dev-feat-impl か dev-impl を指定してください。",
    });
    const designOnly = parseCompleteDesignInput({
      mode: "design_only",
      approval_seq: 4,
      skill: "dev-feat-impl",
    });
    expect(designOnly.ok).toBe(false);
    if (!designOnly.ok)
      expect(designOnly.message).toContain("design_only は mode と approval_seq だけ");
    expect(parseCompleteDesignInput({ ...base, skill_source: { seq: 1 } }).ok).toBe(false);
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
        skill: "dev-feat-impl",
        subject: "在庫の引き当て",
        base_commit: commit,
        issues: [7],
      }).ok,
    ).toBe(true);
    expect(
      parseCompleteDesignInput({
        mode: "implement",
        approval_seq: 2,
        skill: "dev-feat-impl",
        subject: "在庫の引き当て",
        base_commit: commit,
        requirements: "引き当ては予約と同時に行う",
      }).ok,
    ).toBe(true);
  });
});

describe("設計スキルと実装スキルの対応", () => {
  it.each([
    ["/dev-feat-spec この機能を設計して", "dev-feat-spec"],
    ["/harness:dev-feat-spec この機能を設計して", "dev-feat-spec"],
    ["$dev-feat-spec この機能を設計して", "dev-feat-spec"],
    ["  /dev-spec webapp の設計", "dev-spec"],
    ["/dev-feat-spec", "dev-feat-spec"],
    ["/harness:dev-spec webapp の設計", "dev-spec"],
    ["$harness:dev-spec webapp の設計", "dev-spec"],
    ["dev-feat-spec を説明して", null],
    ["/dev-feat-spec2 を実行", null],
    ["/harness:dev-impl を実行", null],
    ["/other:dev-spec を実行", null],
    ["前の文 /dev-spec", null],
  ])("%s から設計スキルを %s と読む", (text, expected) => {
    expect(designSkillFromMessage(text)).toBe(expected);
  });

  it.each([
    ["dev-feat-spec", "dev-feat-spec"],
    ["dev-spec", "dev-spec"],
    ["harness:dev-feat-spec", "dev-feat-spec"],
    ["harness:dev-spec", "dev-spec"],
    ["harness:dev-impl", null],
    ["other:dev-spec", null],
    ["dev-feat-spec extra", null],
    ["", null],
    [null, null],
    [1, null],
  ])("Skill ツールの %s を設計スキル %s と読む", (skill, expected) => {
    expect(designSkillFromSkillTool(skill)).toBe(expected);
  });

  it("dev-feat-spec は dev-feat-impl、dev-spec は dev-impl で実装する", () => {
    expect(implementationSkillFor("dev-feat-spec")).toBe("dev-feat-impl");
    expect(implementationSkillFor("dev-spec")).toBe("dev-impl");
  });

  it("設計スキルの起動記録が無ければ skill をそのまま使い、あれば記録に合うことを確かめる", () => {
    expect(resolveImplementationSkill(null, "dev-impl")).toEqual({
      ok: true,
      skill: "dev-impl",
    });
    expect(resolveImplementationSkill("dev-feat-spec", "dev-feat-impl")).toEqual({
      ok: true,
      skill: "dev-feat-impl",
    });
    expect(resolveImplementationSkill("dev-feat-spec", "dev-impl")).toEqual({
      ok: false,
      message:
        "設計に使ったスキル dev-feat-spec で決まる実装スキルは dev-feat-impl です。skill には dev-feat-impl を指定してください。",
    });
  });

  it("dev-impl はプロジェクトのルートで動かし、dev-feat-impl は worktree で動かす", () => {
    expect(implementationRunsAtRoot("dev-impl")).toBe(true);
    expect(implementationRunsAtRoot("dev-feat-impl")).toBe(false);
    expect(implementationRunsAtRoot("api-build")).toBe(false);
  });
});

describe("依頼の照合値", () => {
  const parse = (patch: Record<string, unknown> = {}) => {
    const result = parseCompleteDesignInput({ ...base, ...patch });
    if (!result.ok) throw new Error(result.message);
    return result.request;
  };

  it("skill を照合値に含め、skill が違えば別の依頼とみなす", () => {
    const feat = parse();
    const impl = parse({ skill: "dev-impl" });
    expect(requestHash(feat)).not.toBe(requestHash(impl));
    expect(requestMatches(requestHash(feat), feat, requestHash(feat))).toBe(true);
    expect(requestMatches(requestHash(feat), impl, requestHash(impl))).toBe(false);
  });

  it("旧い形式の照合値は skill を除いた内容で同じ依頼とみなす", () => {
    const request = parse();
    const legacy = legacyRequestHash(request);
    expect(legacy).not.toBe(requestHash(request));
    expect(requestMatches(legacy, request, requestHash(request))).toBe(true);
    const impl = parse({ skill: "dev-impl" });
    expect(requestMatches(legacy, impl, requestHash(impl))).toBe(true);
    const other = parse({ subject: "別の設計" });
    expect(requestMatches(legacy, other, requestHash(other))).toBe(false);
  });
});

describe("実装の指示", () => {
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
    expect(text).toContain(
      "この会話の作業場所で実装してください。別の worktree を作らないでください。",
    );
    expect(text).toContain("対象「予約の取消期限」");
    expect(text).toContain("作業場所「/repo/.claude/worktrees/chat-20261218-1200」");
    expect(text).toContain(
      "再指定の返答があるまでプロジェクトのセットアップや変更を行わず、同じ会話で続けてください。",
    );
  });

  it("dev-impl の指示は、会話の作業場所のまま issue ごとに子の会話を作らせ、設計書が既定ブランチに無ければ開発者に反映を頼んで止まらせる", () => {
    const text = buildImplementationRequest({
      subject: "予約の取消期限",
      skill: "dev-impl",
      skillCommand: "/dev-impl",
      documents: ["docs/design/booking.md"],
      issues: [12],
      requirements: null,
      instructions: null,
      worktreePath: "/repo/shop-api",
      orchestrator: true,
    });
    expect(text).toContain("作業場所　/repo/shop-api");
    expect(text).toContain(
      "この会話の作業場所のまま、issue ごとに create_conversation で実装の会話を作って管理してください。実装は子の会話が worktree を作って行います。",
    );
    expect(text).toContain(
      "設計書が既定ブランチに無ければ、子の会話を作らず、設計書を既定ブランチへ反映するよう開発者に頼んで止まってください。",
    );
    expect(text).not.toContain("別の worktree を作らないでください");
  });

  it("設計の完了を知らせる判断と、実装スキルの決め方を開発者が始めた会話の実行にだけ渡す", () => {
    const text = implementationInstructions({ kind: "chat" });
    for (const phrase of [
      "mcp__mantra__complete_design",
      "サブエージェントには委ねない",
      "相談、レビューのみ、設計の取りやめなら",
      "確定版の承認を待って",
      "設計だけの依頼",
      "設計は dev-spec か dev-feat-spec、実装は dev-impl か dev-feat-impl を使います",
      "dev-feat-spec なら dev-feat-impl、dev-spec なら dev-impl",
      "記録の設計スキルで実装スキルが決まります",
      "記録が無い会話",
      "skill に渡した実装スキルを使います",
      "同じ会話に預けられ",
      "同じ会話と作業場所で実装を始める",
      "この番では実装を始めず、結果を報告して番を終えてください",
      "実装の番では完了を知らせないでください",
      "skill: mode=implement のとき必須の実装スキルです。dev-feat-impl か dev-impl だけを指定します",
      "skill は dev-feat-impl か dev-impl だけを受け付けます",
      "skill_source は指定しません",
      "history_read",
      "8,000 文字",
      "result が design_only",
      "result が started か existing",
    ])
      expect(text).toContain(phrase);
    expect(text).not.toContain("別の会話と worktree で実装を始める");
    expect(text).not.toContain("新しい会話は作られません");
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

  it("依頼は 8,000 文字をコードポイントで数える", () => {
    expect(implementationRequestTooLong("😀".repeat(8_000))).toBe(false);
    expect(implementationRequestTooLong("😀".repeat(8_001))).toBe(true);
  });
});
