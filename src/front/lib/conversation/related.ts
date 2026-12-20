import type { RelatedConversation } from "../../../shared/conversation/api";
import type { LineInfo } from "../../buffer/line";
import type { Event } from "./types";

export const relatedLinkPrefix = "related:";

export function relatedLinkText(link: RelatedConversation): string {
  const prefix =
    link.direction === "implementation"
      ? "実装の会話へ"
      : link.direction === "created"
        ? "作った会話へ"
        : "設計の会話へ";
  return `${prefix}　${link.title || "(題名なし)"}`;
}

export function relatedLinkUrl(link: RelatedConversation): string {
  return `/conversations/${encodeURIComponent(link.id)}`;
}

export function relatedLinkLine(link: RelatedConversation): LineInfo {
  return {
    kind: "note",
    text: relatedLinkText(link),
    id: `${relatedLinkPrefix}${link.direction}:${link.id}`,
    target: { url: relatedLinkUrl(link) },
    link: true,
    noQuote: true,
  };
}

export function relatedTargets(
  related: readonly RelatedConversation[],
  events: readonly Event[],
): Map<number, LineInfo[]> {
  const targets = new Map<number, LineInfo[]>();
  if (related.length === 0) return targets;
  const sorted = [...related].sort((a, b) => a.anchorSeq - b.anchorSeq);
  for (const link of sorted) {
    let target: number;
    if (link.direction === "design") {
      target = link.anchorSeq;
    } else {
      const turnEnd = events.find(
        (event) => event.type === "turn_end" && event.seq >= link.anchorSeq,
      );
      target =
        turnEnd?.seq ??
        events
          .filter((event) => event.seq >= link.anchorSeq)
          .reduce((max, event) => Math.max(max, event.seq), link.anchorSeq);
    }
    if (!events.some((event) => event.seq === target)) continue;
    targets.set(target, [...(targets.get(target) ?? []), relatedLinkLine(link)]);
  }
  return targets;
}
