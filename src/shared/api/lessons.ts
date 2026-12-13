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
const openQuote = "[" + [...quotes.keys()].join("") + "]";
const closeQuote = "[" + [...quotes.values()].join("") + "]";
const key = /(?:password|パスワード|api[_\s-]?(?:key|キー)|token|トークン|authorization)/.source;
const label = String.raw`${openQuote}${key}[:：=＝]${closeQuote}`;
const separator = String.raw`(?:\s*[:：=＝]|\s*は\s*(?=${openQuote}|[a-z0-9])|\s+is\s+(?=${openQuote}))`;
const bearer = /\bBearer\s+/.source;
const assignment = String.raw`(?:${label}|${key}(?:\\?${closeQuote})*${separator})`;
const credential = new RegExp(
  String.raw`${assignment}\s*(?:${bearer})?|${bearer}(?=${openQuote}|[a-z0-9._~+/-])`,
  "i",
);
const nextCredential = new RegExp(String.raw`(?:[,，、;；&]\s*|\s)${openQuote}?${assignment}`, "i");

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
  for (let match = credential.exec(rest); match; match = credential.exec(rest)) {
    const start = match.index + match[0].length;
    result += rest.slice(0, start);
    const raw = rest.slice(start);
    const backticks = raw.match(/^`+/)?.[0];
    const open = backticks ?? raw[0];
    const close = backticks ?? quotes.get(open);
    if (!close) {
      const next = raw.search(nextCredential);
      if (next < 0) return result + maskCredential(raw);
      result += maskCredential(raw.slice(0, next));
      rest = raw.slice(next);
      continue;
    }
    const end = endOfQuote(raw, open, close);
    result += open + maskCredential(raw.slice(open.length, end));
    rest = raw.slice(end);
  }
  return result + rest;
}

export function redactLessonText(value: string) {
  const text = value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[非公開]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{20,}|\bAKIA[A-Z0-9]{16}\b/g, "[非公開]")
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, "[非公開]");
  return redactCredentials(text);
}

const sentence = z
  .string()
  .trim()
  .min(1)
  .refine((text) => Array.from(text).length <= 200)
  .transform(redactLessonText);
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
      reason: z.string().trim().min(1).transform(redactLessonText),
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
