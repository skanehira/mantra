const excerptLength = 120;
const fence = /^\s*```/;
const tableDivider = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const leadingMarker = /^(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/;
const emphasis = /\*\*|__|~~/g;

function withoutMarkers(line: string): string {
  let rest = line.trim();
  for (
    let next = rest.replace(leadingMarker, "");
    next !== rest;
    next = rest.replace(leadingMarker, "")
  )
    rest = next.trimStart();
  return rest.replace(emphasis, "").trim();
}

export function answerExcerpt(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (fence.test(line) || tableDivider.test(line)) continue;
    const plain = withoutMarkers(line);
    if (plain) return Array.from(plain).slice(0, excerptLength).join("");
  }
  return null;
}
