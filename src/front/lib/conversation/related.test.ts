import { describe, expect, it } from "vite-plus/test";
import { relatedLinkText, relatedLinkUrl, relatedTargets } from "./related";
import type { Event } from "./types";
import type { RelatedConversation } from "../../../shared/conversation/api";

const link = (values: Partial<RelatedConversation> = {}): RelatedConversation => ({
  id: "created 1",
  title: "#12 予約の重複を直す",
  anchorSeq: 2,
  ...values,
});
const event = (seq: number, type: Event["type"]): Event =>
  ({ seq, createdAt: seq, type, payload: {} }) as Event;

describe("AI が作った会話へのリンク", () => {
  it("空の題名は「(題名なし)」と書く", () => {
    expect(relatedLinkText(link({ title: "" }))).toBe("作った会話へ　(題名なし)");
  });

  it("リンクの URL は会話 ID を符号化して組み立てる", () => {
    expect(relatedLinkUrl(link())).toBe("/conversations/created%201");
  });

  it("AI が作った会話へのリンクは AI が作った番の末尾に作った順で並べる", () => {
    const events = [
      event(1, "user_message"),
      event(2, "tool_use"),
      event(3, "tool_use"),
      event(4, "turn_end"),
    ];
    const targets = relatedTargets(
      [
        link({ id: "b", title: "#12", anchorSeq: 2 }),
        link({ id: "a", title: "#13", anchorSeq: 3 }),
      ],
      events,
    );
    expect([...targets.keys()]).toEqual([4]);
    expect(targets.get(4)?.map((line) => line.text)).toEqual([
      "作った会話へ　#12",
      "作った会話へ　#13",
    ]);
    expect(targets.get(4)?.map((line) => line.id)).toEqual(["related:b", "related:a"]);
  });

  it("相手の会話の記録がまだ無ければ、リンクを置く行を決めない", () => {
    expect(relatedTargets([link({ anchorSeq: 5 })], [event(1, "assistant_text")]).size).toBe(0);
  });
});
