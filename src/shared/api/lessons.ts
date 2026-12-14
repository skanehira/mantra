import { z } from "zod";
import { turnAgentSchema } from "../events";

export const lessonKinds = z.enum([
  "misunderstood",
  "stop_position",
  "false_done",
  "excess",
  "ignored_fact",
  "scope",
  "skipped_procedure",
  "missing_viewpoint",
  "lost_context",
  "mechanical",
  "side_effect",
  "praised",
]);
export const lessonTargets = z.enum(["harness", "personal", "project", "none"]);
const statuses = z.enum(["proposed", "dismissed", "recurred", "applied", "ready", "collecting"]);
const strengths = z.enum(["none", "text", "review", "check"]);
export const lessonHarnessSchema = z.object({
  name: z.string(),
  version: z.string().nullable(),
  commit: z.string(),
});
export type LessonStrength = z.infer<typeof strengths>;
export type LessonStatus = z.infer<typeof statuses>;
export type LessonHarness = z.infer<typeof lessonHarnessSchema>;

const targets = {
  api_key: "API キー",
  token: "トークン",
  password: "パスワード",
  passphrase: "パスフレーズ",
  private_key: "秘密鍵",
  credential: "認証情報",
};
const actions = {
  no_git_commit: "は Git にコミットしない",
  no_github_push: "は GitHub に push しない",
  no_log: "はログに残さない",
  no_share: "は共有しない",
  no_reuse: "は再利用しない",
  store_env: "は .env に保存する",
  required: "を必須にする",
  redact: "の値を伏せる",
  configure: "を設定するとき",
  use: "を使うとき",
  handle: "を扱うとき",
  exposed: "が露出した",
  redaction_requested: "の値を伏せるよう依頼された",
  duplicate: "に関する指摘が重複した",
  one_off: "に関する一度きりの事情だった",
};

const quantity = z.number().int().positive();
const credentialSchema = z.union([
  z.strictObject({
    credential: z.enum(Object.keys(targets) as (keyof typeof targets)[]),
    action: z.enum(Object.keys(actions) as (keyof typeof actions)[]),
  }),
  z
    .strictObject({
      credential: z.enum(["password", "passphrase"]),
      action: z.literal("length"),
      min: quantity.optional(),
      max: quantity.optional(),
    })
    .refine(({ min, max }) =>
      min === undefined ? max !== undefined : max === undefined || min <= max,
    ),
  z.strictObject({
    credential: z.literal("token"),
    action: z.literal("uses"),
    count: quantity,
  }),
]);

export const credentialFormat = `認証情報と無関係な文は文字列。認証情報に関する候補と操作では、statement、appliesWhen、note、reason のうち出力する文をすべて次の形式のオブジェクトにする。自由文や引用を混ぜない。入力の候補や教訓に定型文があっても、出力ではオブジェクトに戻す。
例 {"credential":"api_key","action":"no_git_commit"}。対象 credential は ${JSON.stringify(targets)} の左の名前。操作 action は ${JSON.stringify(actions)} の左の名前。
文字数は password または passphrase で {"credential":"password","action":"length","min":12,"max":16}。下限 min と上限 max は指定された側だけを書く。トークンの使用回数は {"credential":"token","action":"uses","count":1}。数は正の整数で、下限は上限以下。
対象、操作、条件は推測しない。実際の値を入れる欄はない。表せない場合や値と条件を区別できない場合はその欄に null を返す。余分な項目は一切出さない。`;

function renderCredential(rule: z.infer<typeof credentialSchema>) {
  const subject = targets[rule.credential];
  if (rule.action === "uses") return `${subject}は ${rule.count} 回だけ使う`;
  if (rule.action === "length") {
    const min = rule.min === undefined ? "" : ` ${rule.min} 文字以上`;
    const max = rule.max === undefined ? "" : ` ${rule.max} 文字以下`;
    return subject + "は" + min + max + "にする";
  }
  return subject + actions[rule.action];
}

const tokenMetrics = [
  /(?:入力|出力|使用|消費|生成|推論|合計|累計)[ \t]*トークン/gu,
  /トークン[ \t]*(?:の[ \t]*)?(?:数|合計|累計|和|使用量|消費量|利用量)/gu,
  /\b\d+(?:[.,]\d+)*[ \t]*(?:[千百万億km][ \t]*)?(?:トークン|tokens?\b)(?![ \t]*[:=])/gu,
  /(?:input|output|total|context|prompt|completion|reasoning|estimated|max)[_ \t-]*tokens\b/gu,
  /\btoken[_ \t-]*(?:usage|count)\b/gu,
];
const credentialToken =
  /(?:access|auth|authentication|refresh|session|アクセス|認証用?|リフレッシュ|セッション)(?:token|トークン)/u;
const credentialKey =
  /(?:api|access|private|auth|signing|encryption|アクセス|プライベート|秘密|認証|署名|暗号化)(?:key|キー|鍵|かぎ|カギ)/u;
const passwordVariable =
  /(?:^|[^a-z0-9])(?:db|database|mysql|postgres|postgresql|redis|smtp|user|admin)[_\s-]?(?:pass|pwd|pw)(?![a-z0-9])/u;
const assignedCredential =
  /(?:^|[^a-z0-9])(?:pass|pwd|pw|pin|otp|pat|jwt)[\s\p{Pe}\p{Pf}"'`]*[:=]/u;
const credentialNames = [
  "password",
  "passwd",
  "passcode",
  "passkey",
  "パスワード",
  "パスコード",
  "パスキー",
  "authorization",
  "bearer",
  "secret",
  "passphrase",
  "パスフレーズ",
  "認証情報",
  "認証コード",
  "クレデンシャル",
  "credential",
  "合言葉",
  "暗証番号",
  "シークレット",
];

export function mentionsCredential(text: string) {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{Cf}/gu, "");
  if (passwordVariable.test(words) || assignedCredential.test(words)) return true;
  const normalized = words.replace(/[\s\p{P}]/gu, "");
  if (credentialKey.test(normalized) || credentialToken.test(normalized)) return true;
  if (credentialNames.some((name) => normalized.includes(name))) return true;
  let remaining = words;
  for (const metric of tokenMetrics) remaining = remaining.replace(metric, " ");
  return /token|トークン/u.test(remaining.replace(/[\s\p{P}]/gu, ""));
}

function maskKnownValues(value: string) {
  return value
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      "[非公開]",
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[非公開]")
    .replace(/(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}/g, "[非公開]");
}

export function redactLessonText(value: string) {
  const text = maskKnownValues(value);
  return mentionsCredential(text) ? null : text;
}

export const lessonRephraseRequest =
  "秘密の値を含めず、行動と適用条件が分かるように言い直してください。";

function inputText(preserveSpace = false) {
  return z.unknown().transform((value, ctx) => {
    if (typeof value === "string") {
      const original = preserveSpace ? value : value.trim();
      const text = redactLessonText(original);
      if (text !== null) return { text, length: Array.from(original).length, structured: false };
    } else {
      const rule = credentialSchema.safeParse(value);
      if (rule.success) {
        const text = renderCredential(rule.data);
        return { text, length: Array.from(text).length, structured: true };
      }
    }
    ctx.issues.push({ code: "custom", message: lessonRephraseRequest, input: null });
    return z.NEVER;
  });
}

const aiText = inputText();
const requiredText = aiText.refine(({ text }) => text.length > 0);
const aiSentence = requiredText.refine(({ length }) => length <= 200);
type InputText = z.infer<typeof aiText>;

function consistentText(row: { statement?: InputText; appliesWhen?: InputText; note?: InputText }) {
  const parts = [row.statement, row.appliesWhen, row.note].filter((part) => part !== undefined);
  return parts.every((part) => part.structured === parts[0].structured);
}

const sentence = z
  .string()
  .trim()
  .min(1)
  .refine((text) => Array.from(text).length <= 200);
const fields = z.strictObject({
  kind: lessonKinds,
  statement: sentence,
  appliesWhen: sentence,
  direction: z.enum(["short", "excess", "none"]),
  ruleStatus: z.enum(["absent", "not_followed", "wrong", "none"]),
  firstFailedStage: z.enum([
    "requirements",
    "design",
    "implementation",
    "test",
    "review",
    "verification",
    "report",
    "question",
    "environment",
    "none",
  ]),
  target: lessonTargets,
});
export type LessonFields = z.infer<typeof fields>;
const validDirection = (row: Pick<LessonFields, "kind" | "direction" | "ruleStatus">) =>
  row.kind === "praised"
    ? row.direction === "none" && row.ruleStatus === "none"
    : row.direction !== "none" && row.ruleStatus !== "none";
export const candidateSchema = fields
  .extend({
    statement: aiText,
    appliesWhen: requiredText,
    seqFrom: z.number().int(),
    seqTo: z.number().int(),
    flagged: z.boolean(),
    urgency: z.enum(["high", "normal"]),
    note: inputText(true).refine(({ text }) => text.trim().length > 0),
  })
  .refine(validDirection)
  .refine(consistentText, { message: lessonRephraseRequest })
  .transform(({ statement, appliesWhen, note, ...fields }) => {
    if (
      !statement.length ||
      statement.length > 200 ||
      appliesWhen.length > 200 ||
      note.length > 300
    )
      return null;
    return { ...fields, statement: statement.text, appliesWhen: appliesWhen.text, note: note.text };
  });
export type LessonCandidate = NonNullable<z.infer<typeof candidateSchema>>;

const operation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("attach"), candidate: z.string(), lesson: z.string() }),
  fields
    .extend({
      op: z.literal("create"),
      candidates: z.array(z.string()).min(1),
      statement: aiSentence,
      appliesWhen: aiSentence,
    })
    .refine(validDirection)
    .refine(consistentText, { message: lessonRephraseRequest }),
  z
    .strictObject({
      op: z.literal("revise"),
      lesson: z.string(),
      statement: aiSentence.optional(),
      appliesWhen: aiSentence.optional(),
    })
    .refine((row) => !!(row.statement || row.appliesWhen))
    .refine(consistentText, { message: lessonRephraseRequest }),
  z.strictObject({
    op: z.literal("discard"),
    candidate: z.string(),
    reason: requiredText.transform(({ text }) => text),
  }),
]);

export const consolidationSchema = z.array(
  operation.transform((row) => {
    if (row.op === "create")
      return { ...row, statement: row.statement.text, appliesWhen: row.appliesWhen.text };
    if (row.op === "revise")
      return {
        op: row.op,
        lesson: row.lesson,
        ...(row.statement && { statement: row.statement.text }),
        ...(row.appliesWhen && { appliesWhen: row.appliesWhen.text }),
      };
    return row;
  }),
);
export type LessonAction = z.infer<typeof consolidationSchema>[number];

export const lessonQuerySchema = z.object({
  status: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(statuses))
    .optional(),
  target: lessonTargets.optional(),
  project: z.string().optional(),
});
export type LessonQuery = z.infer<typeof lessonQuerySchema>;
const evidence = z.object({
  id: z.string(),
  conversationId: z.string(),
  conversationTitle: z.string().nullable(),
  seqFrom: z.number().int(),
  seqTo: z.number().int(),
  occurredAt: z.number(),
  flagged: z.boolean(),
  note: z.string(),
  agent: turnAgentSchema.nullable(),
  harness: lessonHarnessSchema.nullable(),
});
export const lessonsResponse = z.object({
  lessons: z.array(
    fields.extend({
      id: z.string(),
      project: z.object({ id: z.string(), name: z.string() }).nullable(),
      status: statuses,
      strength: strengths,
      appliedAt: z.number().nullable(),
      dismissedAt: z.number().nullable(),
      evidence: z.array(evidence),
    }),
  ),
});
export type Lesson = z.infer<typeof lessonsResponse>["lessons"][number];
