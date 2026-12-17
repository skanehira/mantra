import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [home, originalAgentScript] = process.argv.slice(2);
const root = realpathSync(home);
const cwd = join(root, "pr-review-repo");
const tree = join(cwd, ".claude", "worktrees", "issue-7001");
const repo = "example/pr-review";
const url = `https://github.com/${repo}/pull/7001`;
const branch = "sukuna/issue-7001";

const git = (path, ...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: path, encoding: "utf8" },
  ).trimEnd();

mkdirSync(cwd);
git(cwd, "init", "-q", "-b", "main");
git(cwd, "remote", "add", "origin", `https://github.com/${repo}.git`);
const source = "calendar.ts";
const save = (path, statement) => {
  writeFileSync(join(path, source), `export const holidayColor = "${statement}";\n`);
  git(path, "add", source);
  git(path, "commit", "-qm", statement);
  return git(path, "rev-parse", "HEAD");
};
const base = save(cwd, "calendarDefault");
git(cwd, "worktree", "add", "-qb", branch, tree);
const head = save(tree, "holidayAccent");
const next = save(tree, "holidayHighlight");
const diff = (hash) => git(tree, "diff", "--no-ext-diff", "--no-color", base, hash);
git(tree, "reset", "--hard", head);

const revisedMarker = join(cwd, ".git", "e2e-review-revised");
const mergedMarker = join(cwd, ".git", "e2e-review-merged");
const pr = (hash, state) => ({
  number: 7001,
  title: "予約カレンダーに祝日を表示する",
  url,
  state,
  isDraft: false,
  headRefName: branch,
  headRefOid: hash,
  baseRefName: "main",
  baseRefOid: base,
  mergeable: "MERGEABLE",
  mergedAt: state === "MERGED" ? "2025-11-25T06:02:00Z" : null,
  mergeCommit: state === "MERGED" ? { oid: next } : null,
  isCrossRepository: false,
  headRepository: { nameWithOwner: repo },
  body: [
    "## 動作確認",
    "祝日が予約カレンダーに表示されます。",
    "![祝日を表示したカレンダー](https://evidence.example.test/calendar.svg)",
    "",
    "### API",
    "",
    "<details>",
    "<summary>GET /api/holidays?year=<year> — 祝日の一覧</summary>",
    "",
    "```sh",
    'curl -sS "http://localhost:5200/api/holidays"',
    "```",
    "",
    "</details>",
  ].join("\n"),
  statusCheckRollup: [
    {
      __typename: "CheckRun",
      name: "test",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2025-11-25T06:00:00Z",
      completedAt: "2025-11-25T06:01:22Z",
    },
    {
      __typename: "CheckRun",
      name: "format",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2025-11-25T06:00:00Z",
      completedAt: "2025-11-25T06:00:18Z",
    },
  ],
  files: [{ path: source, additions: 1, deletions: 1 }],
});
const response = (match, stdout, whenFileExists) => ({
  match,
  stdout,
  stderr: "",
  exit_code: 0,
  whenFileExists,
});
const view = "^pr view https://github[.]com/example/pr-review/pull/7001 --json ";
const diffCommand = "^pr diff https://github[.]com/example/pr-review/pull/7001$";
writeFileSync(
  join(root, "gh.json"),
  JSON.stringify({
    responses: [
      response(view, JSON.stringify(pr(next, "MERGED")), mergedMarker),
      response(view, JSON.stringify(pr(next, "OPEN")), revisedMarker),
      response(view, JSON.stringify(pr(head, "OPEN"))),
      response(diffCommand, diff(next), revisedMarker),
      response(diffCommand, diff(head)),
    ],
    fallback: { stdout: "", stderr: "No GitHub fixture matched", exit_code: 1 },
  }),
);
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
agent.rules.push(
  {
    match: "祝日の色を見直す",
    steps: [
      { shell: `git reset --hard ${next} && touch ${shellQuote(revisedMarker)}` },
      { text: "予約カレンダーの祝日の色を直しました。" },
      {
        tool: "mcp__sukuna__report_ready_for_merge",
        input: { number: 7001, pr_url: url, head_sha: next, summary: "祝日の色を調整" },
      },
      { end: "success" },
    ],
  },
  {
    match: "^merge を許可されました。",
    steps: [
      { shell: `touch ${shellQuote(mergedMarker)}` },
      {
        tool: "mcp__sukuna__report_implementation_done",
        input: {
          number: 7001,
          pr_url: url,
          merge_commit: next,
          summary: "カレンダーの変更を merge",
        },
      },
      { end: "success" },
    ],
  },
);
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
const stageMergedMarker = join(cwd, ".git", "e2e-stage-merged");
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
const gh = JSON.parse(readFileSync(join(root, "gh.json"), "utf8"));
gh.responses.push(
  response(stageView, stagePr(true), stageMergedMarker),
  response(stageView, stagePr(false)),
);
writeFileSync(join(root, "gh.json"), JSON.stringify(gh));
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
writeFileSync(join(root, "pr-review.json"), JSON.stringify({ cwd, tree, branch, base, head, url }));
