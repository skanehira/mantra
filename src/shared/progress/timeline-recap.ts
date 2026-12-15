import { z } from "zod";

const textLimit = 500;
const itemLimit = 5;

const replySchema = z.object({
  recap: z.object({
    purpose: z.string(),
    status: z.string(),
    decisions: z.array(z.string()),
    pending: z.array(z.string()),
    next: z.array(z.string()),
  }),
  report: z.string(),
});

export const timelineRecapSchema = z.strictObject({
  purpose: z.string(),
  status: z.string(),
  decisions: z.array(z.string()),
  pending: z.array(z.string()),
  next: z.array(z.string()),
});
export type TimelineRecap = z.infer<typeof timelineRecapSchema>;
export type RecapReply = { recap: TimelineRecap; report: string };

function shorten(value: string): string {
  const trimmed = value.trim();
  const characters = Array.from(trimmed);
  return characters.length > textLimit ? `${characters.slice(0, textLimit).join("")}…` : trimmed;
}

function items(values: readonly string[]): string[] {
  return values
    .map(shorten)
    .filter((value) => value !== "")
    .slice(-itemLimit);
}

function json(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export function readRecapReply(text: string): RecapReply | null {
  const parsed = replySchema.safeParse(json(text));
  if (!parsed.success) return null;
  const { recap, report } = parsed.data;
  const value: RecapReply = {
    recap: {
      purpose: shorten(recap.purpose),
      status: shorten(recap.status),
      decisions: items(recap.decisions),
      pending: items(recap.pending),
      next: items(recap.next),
    },
    report: shorten(report),
  };
  return value.recap.purpose && value.recap.status && value.report ? value : null;
}
