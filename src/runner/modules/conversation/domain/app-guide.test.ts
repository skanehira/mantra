import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { scheduleToolNames } from "../../../../shared/schedule/task";
import { improvementToolNames } from "../../../../shared/improvements/tools";
import { appGuide } from "./app-guide";

const designText = readFileSync(
  new URL("../../../../../docs/design/features/app-guide.md", import.meta.url),
  "utf8",
)
  .split("## 実装の配置")[0]!
  .split("```text\n")[1]!
  .split("\n```")[0]!;

it("（US-104）開発者が始めた会話の AI には、定期タスク・改善案・会話の機能の説明と、それぞれのツールの使い方が書かれた追加の指示が、システムプロンプトで渡る", () => {
  expect(appGuide({ kind: "chat" })).toBe(designText);
});

it("（US-104）会話の AI に渡す機能の案内の文は、2,000 文字以内で、定期タスク・改善案・会話の機能の説明とそれぞれのツールの使い方を含む", () => {
  const text = appGuide({ kind: "chat" });
  expect(Array.from(text).length).toBeLessThanOrEqual(2000);
  expect(text).toContain(
    "定期タスク: 決まった時刻や繰り返しの規則で、決めた指示を会話に届ける機能です。",
  );
  expect(text).toContain(
    "改善案: 完了した会話や終えたスレッドから拾った教訓をもとに、AI が改善案を作ってレビューと反映をする機能です。",
  );
  expect(text).toContain("会話: 開発者が AI に調査・設計・実装・PR の作成とマージを頼む場所です。");
  for (const name of [
    ...scheduleToolNames,
    ...improvementToolNames,
    "ask_developer",
    "timeline_tasks",
    "timeline_read",
    "history_search",
    "history_read",
    "report_conversation_stage",
    "report_pull_request",
    "report_review_findings",
    "complete_design",
    "create_conversation",
    "list_created_conversations",
  ]) {
    expect(text).toContain(`mcp__mantra__${name}`);
  }
});

it("（US-104）スレッドの AI には、アプリの機能の案内の追加の指示を渡さない", () => {
  expect(appGuide({ kind: "thread" })).toBe("");
});
