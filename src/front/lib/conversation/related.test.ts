import { describe, expect, it } from "vite-plus/test";
import { relatedLinkText, relatedLinkUrl, relatedTargets } from "./related";
import type { Event } from "./types";
import type { RelatedConversation } from "../../../shared/conversation/api";

const link = (values: Partial<RelatedConversation> = {}): RelatedConversation => ({
  direction: "implementation",
  id: "impl 1",
  title: "実装 · 予約の取消期限",
  anchorSeq: 2,
  ...values,
});
const event = (seq: number, type: Event["type"]): Event =>
  ({ seq, createdAt: seq, type, payload: {} }) as Event;

describe("設計と実装の会話のリンク", () => {
  it("空の題名は「(題名なし)」と書く", () => {
    expect(relatedLinkText(link({ title: "" }))).toBe("実装の会話へ　(題名なし)");
    expect(relatedLinkText(link({ direction: "created", title: "" }))).toBe(
      "作った会話へ　(題名なし)",
    );
  });

  it("リンクの URL は会話 ID を符号化して組み立てる", () => {
    expect(relatedLinkUrl(link())).toBe("/conversations/impl%201");
  });

  it("実装の会話のリンクは初回の依頼の番号の直後に置き、設計の会話のリンクは完了を知らせた番の末尾に置く", () => {
    const events = [
      event(1, "user_message"),
      event(2, "assistant_text"),
      event(3, "tool_use"),
      event(4, "turn_end"),
    ];
    const implSide = relatedTargets(
      [link({ direction: "design", id: "design", title: "設計", anchorSeq: 1 })],
      events,
    );
    expect([...implSide.keys()]).toEqual([1]);
    expect(implSide.get(1)?.[0]?.text).toBe("設計の会話へ　設計");
    const designSide = relatedTargets(
      [link({ anchorSeq: 3 }), link({ anchorSeq: 1, id: "impl2", title: "実装 2" })],
      events,
    );
    expect([...designSide.keys()]).toEqual([4]);
    expect(designSide.get(4)?.map((line) => line.text)).toEqual([
      "実装の会話へ　実装 2",
      "実装の会話へ　実装 · 予約の取消期限",
    ]);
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
        link({ direction: "created", id: "b", title: "#12", anchorSeq: 2 }),
        link({ direction: "created", id: "a", title: "#13", anchorSeq: 3 }),
      ],
      events,
    );
    expect([...targets.keys()]).toEqual([4]);
    expect(targets.get(4)?.map((line) => line.text)).toEqual([
      "作った会話へ　#12",
      "作った会話へ　#13",
    ]);
  });

  it("相手の会話の記録がまだ無ければ、リンクを置く行を決めない", () => {
    expect(
      relatedTargets([link({ direction: "design", anchorSeq: 1 })], [event(2, "assistant_text")])
        .size,
    ).toBe(0);
  });
});
