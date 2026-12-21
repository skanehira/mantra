import { createHash } from "node:crypto";
import { z } from "zod";
import { validSkillName } from "../../../../shared/settings/implementation-skill";
import type { Conversation } from "./conversation-store";

export const completeDesignModes = ["design_only", "implement"] as const;
export type CompleteDesignMode = (typeof completeDesignModes)[number];

export const implementationSubjectMax = 40;
export const implementationRequestMax = 8_000;

const skillSourceSchema = z.union([
  z.strictObject({ seq: z.number().int().positive() }),
  z.strictObject({ path: z.string() }),
  z.strictObject({ setting: z.literal("implementation_skill") }),
]);

export const completeDesignInputSchema = z.strictObject({
  mode: z.enum(completeDesignModes),
  approval_seq: z.number().int().positive(),
  skill: z.string().optional(),
  skill_source: skillSourceSchema.optional(),
  subject: z.string().optional(),
  base_commit: z.string().optional(),
  documents: z.array(z.string()).optional(),
  issues: z.array(z.number().int().positive()).optional(),
  requirements: z.string().optional(),
  instructions: z.string().optional(),
});

export const completeDesignInputShape = completeDesignInputSchema.shape;

export type CompleteDesignInput = z.infer<typeof completeDesignInputSchema>;
export type SkillSource = z.infer<typeof skillSourceSchema>;

export type DesignOnlyRequest = {
  mode: "design_only";
  approvalSeq: number;
};

export type ImplementRequest = {
  mode: "implement";
  approvalSeq: number;
  skill: string;
  skillSource: SkillSource;
  subject: string;
  baseCommit: string;
  documents: string[];
  issues: number[];
  requirements: string | null;
  instructions: string | null;
};

export type CompleteDesignRequest = DesignOnlyRequest | ImplementRequest;
export type CompleteDesignValidation =
  | { ok: true; request: CompleteDesignRequest }
  | { ok: false; message: string };

const invalidBase =
  "入力の形を確認してください。mode と正の整数の approval_seq を指定してください。";
const invalidImplement =
  "実装を始めるには skill・skill_source・subject・base_commit を指定してください。";
const invalidSkillSource =
  'skill_source は会話なら {seq}、プロジェクトなら {path: "AGENTS.md"} または {path: "CLAUDE.md"}、全体の設定なら {setting: "implementation_skill"} を指定してください。';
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

export function mentionsSkill(text: string, skill: string): boolean {
  const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_.:-])${escaped}(?=$|[^A-Za-z0-9_.:-])`).test(text);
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
    const unknown = issues.find((issue) => issue.code === "unrecognized_keys");
    if (unknown && "keys" in unknown)
      return {
        ok: false,
        message: `指定できない引数が含まれています (${(unknown as { keys: string[] }).keys.join("、")})。complete_design の引数だけを指定してください。`,
      };
    const skillSourceIssue = issues.find((issue) => issue.path[0] === "skill_source");
    if (skillSourceIssue) return { ok: false, message: invalidSkillSource };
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
        "complete_design の引数の形を確認してください。mode=implement のときは skill・skill_source・subject・base_commit も指定します。",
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
  if (data.skill_source === undefined) return { ok: false, message: invalidImplement };
  if ("seq" in data.skill_source) {
    if (data.skill_source.seq <= 0) return { ok: false, message: invalidSkillSource };
  } else if (
    "path" in data.skill_source &&
    data.skill_source.path !== "AGENTS.md" &&
    data.skill_source.path !== "CLAUDE.md"
  ) {
    return { ok: false, message: invalidSkillSource };
  }
  if (data.skill === undefined) return { ok: false, message: invalidImplement };
  const skill = data.skill.trim();
  if (skill === "" || !validSkillName(skill))
    return {
      ok: false,
      message: "skill には実装スキルの名前 (空白を含まない 1〜200 文字) を指定してください。",
    };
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
      skill,
      skillSource:
        "seq" in data.skill_source
          ? { seq: data.skill_source.seq }
          : "path" in data.skill_source
            ? { path: data.skill_source.path as "AGENTS.md" | "CLAUDE.md" }
            : { setting: "implementation_skill" },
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

export function implementationTitle(subject: string): string {
  return `実装 · ${subject}`;
}

export function requestHash(request: CompleteDesignRequest): string {
  const ordered =
    request.mode === "design_only"
      ? { mode: request.mode, approval_seq: request.approvalSeq }
      : {
          mode: request.mode,
          approval_seq: request.approvalSeq,
          skill: request.skill,
          skill_source: request.skillSource,
          subject: request.subject,
          base_commit: request.baseCommit,
          documents: request.documents,
          issues: request.issues,
          requirements: request.requirements,
          instructions: request.instructions,
        };
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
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
}): string {
  const lines = [`${input.skillCommand} ${input.subject}を実装してください。`];
  for (const document of input.documents) lines.push(`設計書　${document}`);
  if (input.issues.length > 0)
    lines.push(`対象 issue　${input.issues.map((number) => `#${number}`).join("、")}`);
  if (input.requirements !== null) lines.push(`要件　${input.requirements}`);
  lines.push(`実装スキル　${input.skill}`);
  if (input.instructions !== null) lines.push(`追加の指示　${input.instructions}`);
  lines.push(`作業場所　${input.worktreePath}`);
  lines.push(
    "作成済みのこの worktree を使い、ここでプロジェクトのセットアップを行ってください。別の worktree を作らず、この worktree で実装してください。",
  );
  lines.push(
    `指定された実装スキル「${input.skill}」が使えることを確かめ、対象「${input.subject}」と作業場所「${input.worktreePath}」を伝えてください。使えないときは作業を始めず、この会話で再指定を求めてください。再指定の返答があるまでプロジェクトのセットアップや変更を行わず、同じ会話で続けてください。`,
  );
  lines.push(
    "別の worktree の作成や対象外の issue の処理が必須で両立できなければ、作業を広げず理由を伝えてください。",
  );
  return lines.join("\n");
}

export function implementationRequestTooLong(request: string): boolean {
  return Array.from(request).length > implementationRequestMax;
}

export function implementationInstructionsText(implementationSkill: string | null): string {
  const setting = implementationSkill ?? "未設定";
  return `設計が承認され、必要な手順が完了したら、設計の完了を mcp__mantra__complete_design で知らせてください。主の AI が呼び、サブエージェントには委ねないでください。会話 ID、プロジェクト、作業ディレクトリ、エージェント、実行コマンドは引数で指定しません。
次の順に確かめ、最初に当てはまる行に従ってください。
1. 相談、レビューのみ、設計の取りやめなら、complete_design を呼ばないでください。
2. 設計の依頼なら、最新の設計が未承認か、差し戻し中か、承認後に設計が変わっていれば、実装の予定も伝えて確定版の承認を待ってください。
3. 設計が承認済みでも、必要な手順が未完了か失敗しているか判断待ちなら、残りを進めるか、先へ進めない理由を報告してください。
4. 設計だけの依頼、または実装を取りやめた指定なら、承認と手順の完了を確かめて mode=design_only で complete_design を呼んでください。新しい会話は作られません。
5. 実装に進む設計なら、実装に使うスキルを確かめてください。スキルは会話での指定を優先し、指定がなければ実装の起点のコミットにあるリポジトリ直下の AGENTS.md か CLAUDE.md の指定に従い、それもなければ全体の設定の実装スキルに従います。指示ファイルに指定があるのは、実装の起点のコミットで追跡している AGENTS.md と CLAUDE.md だけです。両方の指示ファイルに異なる指定があるときは、全体の設定があっても会話で確認します。どれにも指定がないとき、一意に決まらないとき、特定できないときは、ask_developer で開発者に尋ねて番を終えてください。回答が届くまで worktree も実装の会話も作られません。空の回答や「おまかせ」を指定とみなさず、候補の列挙や使用例、README や設計書の記載を指定に含めないでください。スキルを尋ねるだけなら、回答後も承認を取り直す必要はありません。設計を変える回答なら新しい承認を待ってください。
6. 実装に進む設計で、承認と手順の完了とスキルの指定が揃ったら、mode=implement で complete_design を呼んでください。
設計だけの指定がなければ、承認後に別の会話と worktree で実装を始めると伝えてください。開発者の発言と回答を読み、承認された版、必要な手順、実装スキルの指定を確かめてください。手順は依頼とプロジェクトの規則、設計に使ったスキルに従い、検査の成功、反映先のコミット、作成した issue の番号と内容などは実際の結果で確かめてください。反映に PR の merge が必要なら、PR を作っただけでは足りません。会話だけで設計が確定したときは、承認された要件と受け入れ条件を渡してください。設計書や issue は必須にしません。
history_read で承認した発言の番号を確かめ、最後の報告の前に complete_design を呼び、結果を読んでから報告してください。自分の評価、質問の消去、無回答を承認とみなさないでください。「設計だけ」の指定は、設計を承認しても変わりません。実装中の計画作成や設計書の手直しは新しい設計依頼に数えず、設計側の AI が同じ会話で続けて実装することもありません。
実装スキルは、会話での指定、プロジェクトの指示、全体の設定の順に確かめ、先の指定を優先します。全体の設定を使うときは、skill_source に {setting: "implementation_skill"} を指定します。この実行を開いた時点の全体の設定の実装スキルは「${setting}」です。追加の指示に書いた値は実行を開いた時点のもので、会話の途中で設定が変わっても変わりません。照合はランナーが complete_design の呼び出しの時点の最新の設定で行います。
complete_design の引数は次のとおりです。
- mode: design_only は設計の完了のみ、implement は実装への引き渡しも行います。design_only のときは mode と approval_seq だけを指定します。
- approval_seq: history_read で確認した、開発者が設計を承認した発言の番号です。
- skill: 開発者が指定した実装スキルの正式な名前です。接頭辞が指定された場合も含め、そのまま書いてください。
- skill_source: 会話で指定されたなら {seq: その発言の番号}、プロジェクトの指示で指定されたなら {path: "AGENTS.md"} または {path: "CLAUDE.md"}、全体の設定で指定されたなら {setting: "implementation_skill"} です。
- subject: 実装の対象を表す 1 行 (1〜40 文字、例: 予約の取消期限) です。題名の接頭辞やスキル名は入れません。
- base_commit: 実装の起点にする、このプロジェクトの履歴にある完全なコミット ID (40 桁または 64 桁の小文字の 16 進数) です。設計書はこのコミットで読めるものに限ります。
- documents: 設計書のリポジトリ相対パスの配列です (例: ["docs/design/booking.md"])。本文を重ねて渡さず、参照先を指定します。
- issues: このリポジトリで今回実装する issue 番号の正の整数の配列です。issue の中身は実装側で読みます。
- requirements: 設計書の対象の節、または参照先がないときの確定した要件と受け入れ条件です。
- instructions: 開発者が明示した実装時の指示です。スキルの名前は skill だけで渡します。
documents・issues・requirements のうち 1 つ以上を指定してください。空白だけの文、空の配列、重複した項目、未定義のキーは受け付けません。文字列はシェルやコマンドとして実行しません。依頼が 8,000 文字を超えるときは、要件や指示を設計書や issue にまとめ、参照先を指定してください。
成功すると、isError が偽で結果の JSON を返します。設計だけなら result が design_only、実装に進むなら result が started か existing で、conversation_id、title、worktree、run_state を含みます。成功は依頼の受け付けを示し、実装や検証の完了を意味しません。失敗すると isError が真になり、失敗した箇所と直し方が返ります。`;
}

export function implementationInstructions(
  conversation: Pick<Conversation, "kind">,
  implementationSkill: string | null = null,
): string {
  return conversation.kind === "chat" ? implementationInstructionsText(implementationSkill) : "";
}
