import { createHash } from "node:crypto";
import { z } from "zod";
import type { Conversation } from "../../../../shared/conversation/store";

export const completeDesignModes = ["design_only", "implement"] as const;
export type CompleteDesignMode = (typeof completeDesignModes)[number];

export const implementationSkills = ["dev-feat-impl", "dev-impl"] as const;
export type ImplementationSkill = (typeof implementationSkills)[number];

export const implementationSubjectMax = 40;
export const implementationRequestMax = 8_000;

export const completeDesignInputSchema = z.strictObject({
  mode: z.enum(completeDesignModes),
  approval_seq: z.number().int().positive(),
  skill: z.string().optional(),
  subject: z.string().optional(),
  base_commit: z.string().optional(),
  documents: z.array(z.string()).optional(),
  issues: z.array(z.number().int().positive()).optional(),
  requirements: z.string().optional(),
  instructions: z.string().optional(),
});

export const completeDesignInputShape = completeDesignInputSchema.shape;

export type CompleteDesignInput = z.infer<typeof completeDesignInputSchema>;
export type DesignOnlyRequest = {
  mode: "design_only";
  approvalSeq: number;
};

export type ImplementRequest = {
  mode: "implement";
  approvalSeq: number;
  skill: ImplementationSkill;
  subject: string;
  baseCommit: string;
  documents: string[];
  issues: number[];
  requirements: string | null;
  instructions: string | null;
};

export const designSkills = ["dev-feat-spec", "dev-spec"] as const;
export type DesignSkill = (typeof designSkills)[number];

const implementationSkillByDesign: Record<DesignSkill, ImplementationSkill> = {
  "dev-feat-spec": "dev-feat-impl",
  "dev-spec": "dev-impl",
};

export function designSkillFromMessage(text: string): DesignSkill | null {
  const match = /^\s*[/$](?:harness:)?(dev-feat-spec|dev-spec)(?=\s|$)/.exec(text);
  return match ? (match[1] as DesignSkill) : null;
}

export function designSkillFromSkillTool(skill: unknown): DesignSkill | null {
  if (typeof skill !== "string") return null;
  const name = skill.startsWith("harness:") ? skill.slice("harness:".length) : skill;
  return (designSkills as readonly string[]).includes(name) ? (name as DesignSkill) : null;
}

export function implementationSkillFor(designSkill: DesignSkill): ImplementationSkill {
  return implementationSkillByDesign[designSkill];
}

export function isImplementationSkill(value: unknown): value is ImplementationSkill {
  return typeof value === "string" && (implementationSkills as readonly string[]).includes(value);
}

export function resolveImplementationSkill(
  designSkill: DesignSkill | null,
  requested: ImplementationSkill,
): { ok: true; skill: ImplementationSkill } | { ok: false; message: string } {
  if (designSkill === null) return { ok: true, skill: requested };
  const expected = implementationSkillFor(designSkill);
  if (expected === requested) return { ok: true, skill: requested };
  return {
    ok: false,
    message: `設計に使ったスキル ${designSkill} で決まる実装スキルは ${expected} です。skill には ${expected} を指定してください。`,
  };
}

export function implementationRunsAtRoot(skill: string): boolean {
  return skill === "dev-impl";
}

export type CompleteDesignRequest = DesignOnlyRequest | ImplementRequest;
export type CompleteDesignValidation =
  | { ok: true; request: CompleteDesignRequest }
  | { ok: false; message: string };

const invalidBase =
  "入力の形を確認してください。mode と正の整数の approval_seq を指定してください。";
const invalidImplement = "実装を始めるには subject・base_commit を指定してください。";
const invalidDocuments =
  "documents のパスはリポジトリからの相対パスで指定し、絶対パスや上位への移動を含めないでください。";
const blank = (name: string) => `${name} には空白だけでない文を指定してください。`;
const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function nonBlank(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function validImplementationDocumentPath(path: string): boolean {
  if (path.trim() === "" || path.startsWith("/") || path.includes("\0")) return false;
  if (/^[A-Za-z]:[\\/]/.test(path)) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function unique<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length;
}

export function parseCompleteDesignInput(value: unknown): CompleteDesignValidation {
  const parsed = completeDesignInputSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    const modeIssue = issues.find((issue) => issue.path[0] === "mode");
    if (modeIssue)
      return { ok: false, message: "mode は design_only か implement を指定してください。" };
    const approvalIssue = issues.find((issue) => issue.path[0] === "approval_seq");
    if (approvalIssue)
      return { ok: false, message: "approval_seq は承認した発言の正の番号を指定してください。" };
    const skillIssue = issues.find((issue) => issue.path[0] === "skill");
    if (skillIssue)
      return { ok: false, message: "skill には dev-feat-impl か dev-impl を指定してください。" };
    const unknown = issues.find((issue) => issue.code === "unrecognized_keys");
    if (unknown && "keys" in unknown)
      return {
        ok: false,
        message: `指定できない引数が含まれています (${(unknown as { keys: string[] }).keys.join("、")})。complete_design の引数だけを指定してください。`,
      };
    const documentIssue = issues.find((issue) => issue.path[0] === "documents");
    if (documentIssue) return { ok: false, message: invalidDocuments };
    const issueIssue = issues.find((issue) => issue.path[0] === "issues");
    if (issueIssue)
      return {
        ok: false,
        message: "issues には実装する issue の正の番号だけを配列で指定してください。",
      };
    if (issues.some((issue) => issue.path[0] === "mode" || issue.path[0] === "approval_seq"))
      return { ok: false, message: invalidBase };
    return {
      ok: false,
      message:
        "complete_design の引数の形を確認してください。mode=implement のときは subject・base_commit も指定します。",
    };
  }
  const data = parsed.data;
  if (data.mode === "design_only") {
    const extra = Object.entries(data).filter(
      ([key, entry]) => key !== "mode" && key !== "approval_seq" && entry !== undefined,
    );
    if (extra.length > 0)
      return {
        ok: false,
        message:
          "design_only は mode と approval_seq だけを指定してください。実装へ進むときは mode を implement にしてください。",
      };
    return { ok: true, request: { mode: "design_only", approvalSeq: data.approval_seq } };
  }
  if (data.skill === undefined)
    return {
      ok: false,
      message: "実装を始めるには skill に dev-feat-impl か dev-impl を指定してください。",
    };
  if (!isImplementationSkill(data.skill))
    return { ok: false, message: "skill には dev-feat-impl か dev-impl を指定してください。" };
  if (data.subject === undefined) return { ok: false, message: invalidImplement };
  const subject = data.subject.trim();
  if (subject === "" || Array.from(subject).length > implementationSubjectMax)
    return {
      ok: false,
      message: `subject には実装の対象を表す 1 行 (1〜${implementationSubjectMax} 文字) を指定してください。`,
    };
  if (data.base_commit === undefined) return { ok: false, message: invalidImplement };
  if (!commitPattern.test(data.base_commit))
    return {
      ok: false,
      message:
        "base_commit には実装の起点のコミット ID (40 桁または 64 桁の小文字の 16 進数) を指定してください。",
    };
  if (data.documents !== undefined) {
    if (data.documents.length === 0)
      return { ok: false, message: "documents には設計書のパスを 1 つ以上指定してください。" };
    if (!data.documents.every(validImplementationDocumentPath))
      return { ok: false, message: invalidDocuments };
    if (!unique(data.documents))
      return { ok: false, message: "documents に同じパスを重複して指定しないでください。" };
  }
  if (data.issues !== undefined) {
    if (data.issues.length === 0)
      return {
        ok: false,
        message: "issues には実装する issue の番号を 1 つ以上指定してください。",
      };
    if (!unique(data.issues))
      return { ok: false, message: "issues に同じ番号を重複して指定しないでください。" };
  }
  if (data.requirements !== undefined && nonBlank(data.requirements) === null)
    return { ok: false, message: blank("requirements") };
  if (data.instructions !== undefined && nonBlank(data.instructions) === null)
    return { ok: false, message: blank("instructions") };
  if (
    (data.documents === undefined &&
      data.issues === undefined &&
      data.requirements === undefined) ||
    (data.documents === undefined && data.issues === undefined && data.requirements?.trim() === "")
  )
    return {
      ok: false,
      message:
        "documents・issues・requirements のうち 1 つ以上を指定してください。設計書も issue もないときは、確定した要件と受け入れ条件を requirements に指定します。",
    };
  return {
    ok: true,
    request: {
      mode: "implement",
      approvalSeq: data.approval_seq,
      skill: data.skill,
      subject,
      baseCommit: data.base_commit,
      documents: data.documents ?? [],
      issues: data.issues ?? [],
      requirements: data.requirements?.trim() ?? null,
      instructions: data.instructions?.trim() ?? null,
    },
  };
}

export function skillCommandName(
  skill: string,
  harness: { name: string; hasSkill(skill: string): boolean } | null,
): string {
  if (skill.includes(":") || harness === null) return skill;
  return harness.hasSkill(skill) ? `${harness.name}:${skill}` : skill;
}

function hashRequest(request: CompleteDesignRequest, includeSkill: boolean): string {
  const ordered =
    request.mode === "design_only"
      ? { mode: request.mode, approval_seq: request.approvalSeq }
      : {
          mode: request.mode,
          approval_seq: request.approvalSeq,
          ...(includeSkill ? { skill: request.skill } : {}),
          subject: request.subject,
          base_commit: request.baseCommit,
          documents: request.documents,
          issues: request.issues,
          requirements: request.requirements,
          instructions: request.instructions,
        };
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

export function requestHash(request: CompleteDesignRequest): string {
  return hashRequest(request, true);
}

export function legacyRequestHash(request: CompleteDesignRequest): string {
  return hashRequest(request, false);
}

export function requestMatches(
  existingHash: string,
  request: CompleteDesignRequest,
  hash: string,
): boolean {
  if (existingHash === hash) return true;
  return request.mode === "implement" && existingHash === legacyRequestHash(request);
}

export function buildImplementationRequest(input: {
  subject: string;
  skill: string;
  skillCommand: string;
  documents: readonly string[];
  issues: readonly number[];
  requirements: string | null;
  instructions: string | null;
  worktreePath: string;
  orchestrator?: boolean;
}): string {
  const lines = [`${input.skillCommand} ${input.subject}を実装してください。`];
  for (const document of input.documents) lines.push(`設計書　${document}`);
  if (input.issues.length > 0)
    lines.push(`対象 issue　${input.issues.map((number) => `#${number}`).join("、")}`);
  if (input.requirements !== null) lines.push(`要件　${input.requirements}`);
  lines.push(`実装スキル　${input.skill}`);
  if (input.instructions !== null) lines.push(`追加の指示　${input.instructions}`);
  lines.push(`作業場所　${input.worktreePath}`);
  if (input.orchestrator) {
    lines.push(
      "この会話の作業場所のまま、issue ごとに create_conversation で実装の会話を作って管理してください。実装は子の会話が worktree を作って行います。",
    );
    lines.push(
      "設計書が既定ブランチに無ければ、子の会話を作らず、設計書を既定ブランチへ反映するよう開発者に頼んで止まってください。",
    );
    lines.push(
      `指定された実装スキル「${input.skill}」が使えることを確かめ、対象「${input.subject}」と作業場所「${input.worktreePath}」を伝えてください。使えないときは作業を始めず、この会話で再指定を求めてください。再指定の返答があるまでプロジェクトのセットアップや変更を行わず、同じ会話で続けてください。`,
    );
    lines.push("対象外の issue の処理が必要になったら、作業を広げず理由を伝えてください。");
  } else {
    lines.push("この会話の作業場所で実装してください。別の worktree を作らないでください。");
    lines.push(
      `指定された実装スキル「${input.skill}」が使えることを確かめ、対象「${input.subject}」と作業場所「${input.worktreePath}」を伝えてください。使えないときは作業を始めず、この会話で再指定を求めてください。再指定の返答があるまでプロジェクトのセットアップや変更を行わず、同じ会話で続けてください。`,
    );
    lines.push(
      "別の worktree の作成や対象外の issue の処理が必須で両立できなければ、作業を広げず理由を伝えてください。",
    );
  }
  return lines.join("\n");
}

export function implementationRequestTooLong(request: string): boolean {
  return Array.from(request).length > implementationRequestMax;
}

export function implementationInstructionsText(): string {
  return `設計が承認され、必要な手順が完了したら、設計の完了を mcp__mantra__complete_design で知らせてください。主の AI が呼び、サブエージェントには委ねないでください。会話 ID、プロジェクト、作業ディレクトリ、エージェント、実行コマンドは引数で指定しません。
次の順に確かめ、最初に当てはまる行に従ってください。
1. 相談、レビューのみ、設計の取りやめなら、complete_design を呼ばないでください。
2. 設計の依頼なら、最新の設計が未承認か、差し戻し中か、承認後に設計が変わっていれば、実装の予定も伝えて確定版の承認を待ってください。
3. 設計が承認済みでも、必要な手順が未完了か失敗しているか判断待ちなら、残りを進めるか、先へ進めない理由を報告してください。
4. 設計だけの依頼、または実装を取りやめた指定なら、承認と手順の完了を確かめて mode=design_only で complete_design を呼んでください。会話は設計完了になり、実装の指示は預けられません。
5. 実装に進む設計なら、実装スキルを確かめてください。設計は dev-spec か dev-feat-spec、実装は dev-impl か dev-feat-impl を使います。設計スキルを起動した記録がある会話では、記録の設計スキルで実装スキルが決まります。dev-feat-spec なら dev-feat-impl、dev-spec なら dev-impl です。記録が無い会話 (別のスキルから SKILL.md を読んで設計した場合など) では、skill に渡した実装スキルを使います。
6. 実装に進む設計で、承認と手順の完了が揃ったら、mode=implement で complete_design を呼んでください。このとき必ず skill に実装スキル (dev-feat-impl か dev-impl) を渡し、設計スキルを起動した記録がある会話では記録に合うもの、無い会話では設計の AI が決めたものを渡します。skill_source は指定しません。実装の指示は同じ会話に預けられ、会話の工程が実装になります。実装は、完了を知らせた番が終わってから預けた指示で始まります。この番では実装を始めず、結果を報告して番を終えてください。
設計だけの指定がなければ、承認後に同じ会話と作業場所で実装を始めると伝えてください。開発者の発言と回答を読み、承認された版と必要な手順を確かめてください。手順は依頼とプロジェクトの規則、設計に使ったスキルに従い、検査の成功、反映先のコミット、作成した issue の番号と内容などは実際の結果で確かめてください。反映に PR の merge が必要なら、PR を作っただけでは足りません。会話だけで設計が確定したときは、承認された要件と受け入れ条件を渡してください。設計書や issue は必須にしません。承認の範囲が複数の issue に分かれても、まとめて 1 つの指示に渡してください。
history_read で承認した発言の番号を確かめ、最後の報告の前に complete_design を呼び、結果を読んでから報告してください。自分の評価、質問の消去、無回答を承認とみなさないでください。「設計だけ」の指定は、設計を承認しても変わりません。実装の番では完了を知らせないでください。実装中の計画作成や設計書の手直しは新しい設計依頼に数えません。同じ会話で別の設計を頼まれ、開発者が承認したときは、あらためて完了を知らせてください。
実装スキルは開発者が指定するものではなく、設計スキルの起動記録と skill からランナーが決めます。設計スキルを起動した記録がある会話では記録に合う実装スキルを、無い会話では設計の AI が決めた実装スキルを skill に渡してください。skill は dev-feat-impl か dev-impl だけを受け付けます。skill_source は指定しません。
complete_design の引数は次のとおりです。
- mode: design_only は設計の完了のみ、implement は同じ会話への実装の指示の預け入れと会話の工程を実装にすることです。design_only のときは mode と approval_seq だけを指定します。
- approval_seq: history_read で確認した、開発者が設計を承認した発言の番号です。
- skill: mode=implement のとき必須の実装スキルです。dev-feat-impl か dev-impl だけを指定します。mode=design_only のときは指定しません。
- subject: 実装の対象を表す 1 行 (1〜40 文字、例: 予約の取消期限) です。題名の接頭辞やスキル名は入れません。
- base_commit: 実装の起点にする、このプロジェクトの履歴にある完全なコミット ID (40 桁または 64 桁の小文字の 16 進数) です。設計書はこのコミットで読めるものに限ります。
- documents: 設計書のリポジトリ相対パスの配列です (例: ["docs/design/booking.md"])。本文を重ねて渡さず、参照先を指定します。
- issues: このリポジトリで今回実装する issue 番号の正の整数の配列です。issue の中身は実装側で読みます。
- requirements: 設計書の対象の節、または参照先がないときの確定した要件と受け入れ条件です。
- instructions: 開発者が明示した実装時の指示です。
documents・issues・requirements のうち 1 つ以上を指定してください。空白だけの文、空の配列、重複した項目、未定義のキーは受け付けません。文字列はシェルやコマンドとして実行しません。依頼が 8,000 文字を超えるときは、要件や指示を設計書や issue にまとめ、参照先を指定してください。
成功すると、isError が偽で結果の JSON を返します。設計だけなら result が design_only、実装に進むなら result が started か existing で、conversation_id (呼び出した会話の ID) と run_state を含みます。成功は依頼の受け付けを示し、実装や検証の完了を意味しません。失敗すると isError が真になり、失敗した箇所と直し方が返ります。`;
}

export function implementationInstructions(conversation: Pick<Conversation, "kind">): string {
  return conversation.kind === "chat" ? implementationInstructionsText() : "";
}
