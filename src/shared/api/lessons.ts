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

const quotes = new Map([
  ['"', '"'],
  ["'", "'"],
  ["`", "`"],
  ["‘", "’"],
  ["“", "”"],
  ["＂", "＂"],
  ["＇", "＇"],
  ["「", "」"],
  ["『", "』"],
  ["【", "】"],
]);
const markup = /^(?:`+|\*\*|__)/;
const openQuote = new RegExp(`(?:\\*\\*|__|[${[...quotes.keys()].join("")}])`, "g");
const key =
  /(?:password|パスワード|api[_\s-]?(?:key|キー)|token|トークン|authorization|秘密鍵|private[_\s-]?key|secret(?:[_\s-]?(?:access[_\s-]?)?key)?|pass[_\s-]?phrase|パスフレーズ)/
    .source;
const bearer = /\bBearer(?!\s+(?:token|トークン)(?![a-z0-9._~+/-]))\s+/i;
const credential = new RegExp(
  String.raw`(?<bearer>${bearer.source})|(?:(?<marks>${openQuote.source}+)|(?<![a-z0-9_-])[-_]*)(?:[a-z0-9][a-z0-9_-]*)?${key}`,
  "gi",
);
const field = /^\s*(?:の\s*)?(?:入力|設定)?[値欄]/;
const particle = /^(?:\s*(?:として|[はがにをへで])(?:[はも])?|\s+is\b)/i;
const comma = /^\s*[,，、]/;
const clauseEnd = /[。！？!?、，,;；」』\n]/;
const assignment = /^\s*[:：=＝]/;

function labelEnd(raw: string, marks: string | undefined) {
  const inside = raw.match(assignment)?.[0] ?? "";
  let end = inside.length;
  for (const open of marks?.match(openQuote)?.reverse() ?? []) {
    const close = quotes.get(open) ?? open;
    const offset = end + (raw[end] === "\\" ? 1 : 0);
    if (!raw.startsWith(close, offset)) break;
    end = offset + close.length;
  }
  if (end === inside.length) return { inside: "", raw };
  return { inside, raw: raw.slice(end) };
}

function* credentialReferences(text: string) {
  for (const match of text.matchAll(credential)) {
    const index = match.index;
    const after = text.slice(index + match[0].length);
    if (match.groups?.bearer) {
      yield { index, raw: after, kind: "value" };
      continue;
    }
    const label = labelEnd(after, match.groups?.marks);
    const linked = label.inside ? label.raw : label.raw.replace(field, "").replace(particle, "");
    const tail = linked.replace(comma, "");
    const separator = label.inside || tail.match(assignment)?.[0];
    if (separator) {
      const raw = (label.inside ? tail : tail.slice(separator.length)).trimStart();
      const scheme = bearer.exec(raw);
      if (scheme?.index === 0) yield { index, raw: raw.slice(scheme[0].length), kind: "value" };
      else yield { index, raw, kind: /[:：]/.test(separator) ? "colon" : "value" };
      continue;
    }
    const raw = tail.trimStart();
    const kind =
      raw.search(openQuote) === 0 ? "quote" : tail !== label.raw ? "description" : "mention";
    yield { index, raw, kind, comma: linked !== tail, spaced: raw !== tail };
  }
}

function nextExplicitIndex(text: string) {
  for (const { index, kind } of credentialReferences(text))
    if (kind === "value" || kind === "colon" || kind === "quote") return index;
}

function firstClause(raw: string) {
  const clause = raw.split(clauseEnd, 1)[0];
  return clause.slice(0, nextExplicitIndex(raw));
}

function hasUnresolvedValue(raw: string) {
  const clause = firstClause(raw);
  if (clause.search(openQuote) >= 0 || /[:：=＝]|\s+[a-z0-9]/i.test(clause)) return true;
  const tail = raw.slice(clause.length);
  if (!comma.test(tail)) return false;
  const following = tail.replace(comma, "").trimStart();
  return (
    (following.search(openQuote) === 0 || /^[a-z0-9]/i.test(following)) &&
    nextExplicitIndex(following) !== 0
  );
}

function nextCredential(text: string, afterDelimiter = false) {
  for (const ref of credentialReferences(text)) {
    if (afterDelimiter) {
      if (ref.kind !== "mention" && /[,，、;；&\s]/.test(text[ref.index - 1] ?? "")) return ref;
      continue;
    }
    if (ref.comma && nextExplicitIndex(ref.raw) === 0) continue;
    if (ref.kind !== "mention" || ref.spaced) return ref;
    if (hasUnresolvedValue(ref.raw)) return { ...ref, kind: "ambiguous" };
  }
}

function beforeNextCredential(raw: string) {
  const sentence = raw.split("。", 1)[0];
  const next = nextCredential(sentence, true);
  return next ? sentence.slice(0, next.index).replace(/[,，、;；&]?\s*$/, "") : sentence;
}

const limit =
  /^[0-9０-９]+\s*(?:文字|回|桁|日|時間|分|秒)\s*(?:以上|以下|未満|以内|だけ|限り|まで)/;
const japanese = /^[\p{Script=Han}ぁ-んァ-ヶー\s]*$/u;
const handlingPatterns = [
  /^(?:required|optional|not required)(?:[.,;\s]|$)/i,
  /^[.a-z0-9_-]+\s*[にへで]\s*[\p{Script=Han}ぁ-んァ-ヶー]*(?:書く|保存する|記録する)(?:[。、「」！!?\s]|$)/iu,
  /^[\p{Script=Han}ぁ-んァ-ヶー]*(?:する|使う|書く|守る|ける|める|こと)(?:[。、「」！!?\s]|$)/u,
  /^(?:\[非公開\]|\[REDACTED\]|<masked>|[*＊]+)(?:[。、「」！!?\s]|$)/,
];

function classifyClause(raw: string, colon = false) {
  const clause = firstClause(raw).trimEnd();
  const quantity = clause.match(limit)?.[0];
  if (quantity) return japanese.test(clause.slice(quantity.length)) ? "description" : "ambiguous";
  const action = clause.replace(/^[.a-z0-9_-]+\s*[にへで]\s*/i, "");
  if (japanese.test(action) && (action.indexOf("ない") > 0 || action.includes("禁止")))
    return "description";
  if (colon) return "value";
  if (clause.search(openQuote) >= 0) return "ambiguous";
  return !raw || handlingPatterns.some((pattern) => pattern.test(raw))
    ? "description"
    : "ambiguous";
}

function endOfValue(raw: string) {
  const value = beforeNextCredential(raw);
  const suffix = value.search(/\s+[をにで]/);
  return suffix >= 0 && classifyClause(value.slice(suffix).trimStart()) === "description"
    ? suffix
    : value.length;
}

function endOfQuote(raw: string, open: string, close: string) {
  let depth = 1;
  for (let i = open.length; i < raw.length; i++) {
    if (raw[i] === "\\") i++;
    else if (open !== close && raw[i] === open) depth++;
    else if (raw.startsWith(close, i)) {
      if (open === close && raw.startsWith(close, i + close.length)) i += 2 * close.length - 1;
      else if (--depth === 0) return i;
    }
  }
  return raw.length;
}

function maskCredential(secret: string) {
  if (!secret || secret === "[REDACTED]" || secret === "<masked>" || /^[*＊]+$/.test(secret))
    return secret;
  const mask = "[非公開]";
  return Array.from(secret).length < mask.length ? "＊" : mask;
}

function redactCredentials(text: string) {
  let result = "";
  let rest = text;
  for (let match = nextCredential(rest); match; match = nextCredential(rest)) {
    if (match.kind === "ambiguous") return null;
    const { raw } = match;
    result += rest.slice(0, rest.length - raw.length);
    const mark = raw.match(markup)?.[0];
    const open = mark ?? raw[0];
    const close = mark ?? quotes.get(open);
    if (close) {
      const end = endOfQuote(raw, open, close);
      if (firstClause(raw.slice(end + close.length)).search(openQuote) >= 0) return null;
      result += open + maskCredential(raw.slice(open.length, end));
      rest = raw.slice(end);
      continue;
    }
    const kind = match.kind === "value" ? "value" : classifyClause(raw, match.kind === "colon");
    if (kind === "ambiguous") return null;
    if (kind === "description") {
      rest = raw;
      continue;
    }
    const end = endOfValue(raw);
    result += maskCredential(raw.slice(0, end));
    rest = raw.slice(end);
  }
  return result + rest;
}

export function redactLessonText(value: string) {
  const text = value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[非公開]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{20,}|\bAKIA[A-Z0-9]{16}\b/g, "[非公開]")
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      "[非公開]",
    );
  return redactCredentials(text);
}

export const lessonRephraseRequest =
  "秘密の値を含めず、行動と適用条件が分かるように言い直してください。";
const redacted = z.string().transform((value, ctx) => {
  const text = redactLessonText(value);
  if (text !== null) return text;
  ctx.issues.push({ code: "custom", message: lessonRephraseRequest, input: null });
  return z.NEVER;
});

const sentence = z
  .string()
  .trim()
  .min(1)
  .refine((text) => Array.from(text).length <= 200)
  .pipe(redacted);
const fields = z.object({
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
const validDirection = (row: LessonFields) =>
  row.kind === "praised"
    ? row.direction === "none" && row.ruleStatus === "none"
    : row.direction !== "none" && row.ruleStatus !== "none";
export const candidateSchema = fields
  .extend({
    statement: z.string().trim(),
    appliesWhen: z.string().trim().min(1),
    seqFrom: z.number().int(),
    seqTo: z.number().int(),
    flagged: z.boolean(),
    urgency: z.enum(["high", "normal"]),
    note: z.string().refine((text) => text.trim().length > 0),
  })
  .refine(validDirection);
export type LessonCandidate = z.infer<typeof candidateSchema>;

export const consolidationSchema = z.array(
  z.discriminatedUnion("op", [
    z.object({ op: z.literal("attach"), candidate: z.string(), lesson: z.string() }),
    fields
      .extend({ op: z.literal("create"), candidates: z.array(z.string()).min(1) })
      .refine(validDirection),
    z
      .object({
        op: z.literal("revise"),
        lesson: z.string(),
        statement: sentence.optional(),
        appliesWhen: sentence.optional(),
      })
      .refine((row) => !!(row.statement || row.appliesWhen)),
    z.object({
      op: z.literal("discard"),
      candidate: z.string(),
      reason: z.string().trim().min(1).pipe(redacted),
    }),
  ]),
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
