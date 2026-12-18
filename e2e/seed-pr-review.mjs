import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [home, originalAgentScript] = process.argv.slice(2);
const root = realpathSync(home);
mkdirSync(join(root, "pr-review-repo"), { recursive: true });

const response = (match, stdout, whenFileExists) => ({
  match,
  stdout,
  stderr: "",
  exit_code: 0,
  whenFileExists,
});
const agent = JSON.parse(readFileSync(originalAgentScript, "utf8"));
agent.cli_sessions = [
  {
    id: "resume-claude",
    agent: "claude",
    title: "予約 API の壁打ち",
    cwd: join(root, "resume-project"),
    lastActivityAt: Date.now() - 300_000,
    messages: [
      { role: "user", text: "予約 API の概要を見てください。" },
      { role: "assistant", text: "予約 API の案を整理しました。" },
    ],
  },
  {
    id: "resume-codex",
    agent: "codex",
    title: "決済の再試行テストを整理する",
    cwd: join(root, "resume-deleted-worktree"),
    lastActivityAt: Date.now() - 600_000,
    messages: [
      { role: "user", text: "再試行のテストを見てください。" },
      { role: "assistant", text: "決済テストの案を整理しました。" },
    ],
  },
  {
    id: "resume-other",
    agent: "codex",
    title: "別プロジェクトの決済の再試行テスト",
    cwd: join(root, "pr-review-repo"),
    lastActivityAt: Date.now() - 300_000,
    messages: [],
  },
];
const shellQuote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const screenshot = agent.rules.find(
  ({ match }) => match === "^画面のスクリーンショットを 3 枚撮って$",
).steps[0].images[0].data;
const markdownShot = join(root, "markdown-image", "shot.png");
mkdirSync(join(root, "markdown-image"));
writeFileSync(markdownShot, Buffer.from(screenshot, "base64"));
agent.rules.push({
  match: "^撮った画面を Markdown で報告して$",
  steps: [
    {
      text: `変更後の画面を撮りました。\n\n![変更後の画面](${markdownShot})\n\n確かめてください。`,
    },
    { end: "success" },
  ],
});
const stageUrl = "https://github.com/example/shop-api/pull/42";
const stageMergedMarker = join(root, "e2e-stage-merged");
const stagePr = (merged) =>
  JSON.stringify({
    url: stageUrl,
    number: 42,
    state: merged ? "MERGED" : "OPEN",
    isDraft: false,
    reviewDecision: "",
    reviewRequests: [],
    mergedAt: merged ? "2099-01-01T00:00:00Z" : null,
    headRefOid: "abcdef0123456789abcdef0123456789abcdef01",
    statusCheckRollup: [
      {
        __typename: "CheckRun",
        workflowName: "CI",
        name: "test",
        status: merged ? "COMPLETED" : "IN_PROGRESS",
        conclusion: merged ? "SUCCESS" : null,
        startedAt: "2026-12-01T09:00:00Z",
      },
    ],
  });
const stageView = `^pr view ${stageUrl} --json `;
writeFileSync(
  join(root, "gh.json"),
  JSON.stringify({
    responses: [
      response(stageView, stagePr(true), stageMergedMarker),
      response(stageView, stagePr(false)),
    ],
    fallback: { stdout: "", stderr: "No GitHub fixture matched", exit_code: 1 },
  }),
);
agent.rules.push(
  {
    match: "^実装して PR を作って$",
    steps: [
      { tool: "mcp__sukuna__report_conversation_stage", input: { stage: "implement" } },
      { tool: "mcp__sukuna__report_pull_request", input: { url: stageUrl } },
      { text: "実装して PR を作りました。" },
      { end: "success" },
    ],
  },
  {
    match: "^PR を merge した$",
    steps: [
      { shell: `touch ${shellQuote(stageMergedMarker)}` },
      { text: "merge しました。" },
      { end: "success" },
    ],
  },
);
writeFileSync(join(root, "agent.json"), JSON.stringify(agent));
