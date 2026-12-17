import { describe, expect, it } from "vite-plus/test";
import { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import { normalizePullRequestUrl, registerPullRequestTool } from "./pull-request-tool";

describe("report_pull_request の URL の読み取り", () => {
  it.each([
    {
      name: "PR の URL はそのまま読む",
      input: "https://github.com/o/r/pull/12",
      expected: { url: "https://github.com/o/r/pull/12", number: 12 },
    },
    {
      name: "末尾の / と # と ? からあとを除く",
      input: "https://github.com/o/r/pull/12/#discussion?x=1",
      expected: { url: "https://github.com/o/r/pull/12", number: 12 },
    },
    {
      name: "前後の空白を除く",
      input: " https://github.com/o/r/pull/12 ",
      expected: { url: "https://github.com/o/r/pull/12", number: 12 },
    },
    {
      name: "別のホストや形の URL は読まない",
      input: "https://gitlab.com/o/r/pull/12",
      expected: null,
    },
    {
      name: "番号が無い URL は読まない",
      input: "https://github.com/o/r/pull/",
      expected: null,
    },
  ])("$name", ({ input, expected }) => {
    expect(normalizePullRequestUrl(input)).toEqual(expected);
  });
});

describe("report_pull_request のツール", () => {
  const fixture = () => {
    const calls: { conversationId: string; url: string; number: number }[] = [];
    const registry = new AppToolRegistry();
    registerPullRequestTool(registry, {
      watch: { reportPullRequest: (input) => calls.push(input) },
    });
    const tool = registry.all("chat").find((t) => t.name === "report_pull_request")!;
    const invoke = (input: unknown) =>
      tool.handler(input, { conversationId: "c", projectId: "p", issueId: null });
    return { calls, registry, invoke };
  };

  it("正しい URL を知らせると結びつけを頼んで記録しましたと返す", async () => {
    const f = fixture();
    expect(await f.invoke({ url: "https://github.com/o/r/pull/12" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(f.calls).toEqual([
      { conversationId: "c", url: "https://github.com/o/r/pull/12", number: 12 },
    ]);
  });

  it("形が違う URL は失敗を返し、何も書かない", async () => {
    const f = fixture();
    expect(await f.invoke({ url: "not a url" })).toEqual({
      text: "GitHub の PR の URL を指定してください (例: https://github.com/owner/repo/pull/12)",
      isError: true,
    });
    expect(f.calls).toEqual([]);
  });

  it("開発者が始めた会話にだけ、許可の確認なしで使えるツールとして渡す", () => {
    const f = fixture();
    expect(f.registry.all("chat").map((t) => [t.name, t.autoAllow])).toEqual([
      ["report_pull_request", true],
    ]);
    expect(f.registry.all("thread")).toEqual([]);
  });
});
