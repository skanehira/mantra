export type Excerpt = { text: string; index: number };

const FENCE = /^\s*```/;
const TABLE_SEPARATOR = /^[|\-: \t　]*$/;
const MARKER = /^(?:#{1,6}[ \t　]+|>[ \t　]?|[-*+][ \t　]+|\d+[.)][ \t　]+)/;

function isTableSeparator(line: string): boolean {
  return line.includes("|") && TABLE_SEPARATOR.test(line) && line.includes("-");
}

function stripMarkers(line: string): string {
  let rest = line.trimStart();
  for (;;) {
    const next = rest.replace(MARKER, "");
    if (next === rest) return rest.trim();
    rest = next.trimStart();
  }
}

export function excerptLines(text: string): Excerpt | null {
  const lines = text === "" ? [] : text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (FENCE.test(line) || isTableSeparator(line)) continue;
    const stripped = stripMarkers(line);
    if (stripped) return { text: stripped, index };
  }
  return null;
}

export function excerpt(text: string): string {
  return excerptLines(text)?.text ?? "";
}

export function remainingLines(quote: string, body: string): number {
  const quoteCount = quote === "" ? 0 : quote.split(/\r?\n/).length;
  const lines = body === "" ? [] : body.split(/\r?\n/);
  const found = excerptLines(body);
  const rest = found ? lines.length - 1 - found.index : lines.length;
  return Math.max(0, quoteCount - 1) + Math.max(0, rest);
}
