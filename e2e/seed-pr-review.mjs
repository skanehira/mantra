import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
agent.rules.push({
  match: "^長い報告を Markdown で書いて$",
  steps: [
    {
      text: [
        "調査の結果をまとめました。",
        "",
        `![変更後の画面](${markdownShot})`,
        "",
        ...Array.from(
          { length: 40 },
          (_, index) => `- 確認した項目 ${index + 1}: 画面の表示と操作を確かめました。`,
        ),
        "",
        "以上です。",
      ].join("\n"),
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
    mergeable: "MERGEABLE",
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
const prMergeUrl = "https://github.com/example/shop-api/pull/43";
const prMergeView = JSON.stringify({
  url: prMergeUrl,
  number: 43,
  state: "OPEN",
  isDraft: false,
  reviewDecision: "",
  reviewRequests: [],
  mergedAt: null,
  headRefOid: "abcdef0123456789abcdef0123456789abcdef02",
  mergeable: "MERGEABLE",
  statusCheckRollup: [
    {
      __typename: "CheckRun",
      workflowName: "CI",
      name: "test",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2026-12-01T09:00:00Z",
    },
  ],
});
writeFileSync(
  join(root, "gh.json"),
  JSON.stringify({
    responses: [
      response(stageView, stagePr(true), stageMergedMarker),
      response(stageView, stagePr(false)),
      { match: `^pr view ${prMergeUrl} --json `, stdout: prMergeView, stderr: "", exit_code: 0 },
      { match: `^pr merge ${prMergeUrl} --squash$`, stdout: "", stderr: "", exit_code: 0 },
      { match: "^pr list --head ", stdout: "[]", stderr: "", exit_code: 0 },
      { match: "^issue close ", stdout: "", stderr: "", exit_code: 0 },
    ],
    fallback: { stdout: "", stderr: "No GitHub fixture matched", exit_code: 1 },
  }),
);
agent.rules.push({
  match: "「PRマージ」が選ばれました",
  steps: [
    { tool: "mcp__mantra__report_pull_request", input: { url: prMergeUrl } },
    { text: "PR を作りました。" },
    { end: "success" },
  ],
});
agent.rules.push(
  {
    match: "^実装して PR を作って$",
    steps: [
      { tool: "mcp__mantra__report_conversation_stage", input: { stage: "implement" } },
      { tool: "mcp__mantra__report_pull_request", input: { url: stageUrl } },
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
  {
    match: "^完了を知らせて$",
    steps: [
      { tool: "mcp__mantra__report_conversation_stage", input: { stage: "done" } },
      { text: "完了を知らせました。" },
      { end: "success" },
    ],
  },
);
const handoffRepo = join(root, "handoff-repo");
rmSync(handoffRepo, { recursive: true, force: true });
mkdirSync(join(handoffRepo, "docs", "design"), { recursive: true });
writeFileSync(
  join(handoffRepo, "docs", "design", "booking.md"),
  "# 予約の取消期限\n\n予約開始の 24 時間前まで取り消せる。\n",
);
execFileSync("git", ["init", "-q", "-b", "main", handoffRepo]);
execFileSync("git", ["-C", handoffRepo, "add", "docs/design/booking.md"]);
execFileSync("git", [
  "-C",
  handoffRepo,
  "-c",
  "user.name=E2E",
  "-c",
  "user.email=e2e@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=/dev/null",
  "commit",
  "-qm",
  "設計",
]);
const handoffBase = execFileSync("git", ["-C", handoffRepo, "rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const handoffPrompt = "/dev-feat-spec 予約の取消期限を設計して。承認します。";
agent.rules.push(
  {
    match: "^/dev-feat-spec 予約の取消期限を設計して",
    steps: [
      {
        tool: "mcp__mantra__complete_design",
        input: {
          mode: "implement",
          approval_seq: 1,
          skill: "dev-feat-impl",
          subject: "予約の取消期限",
          base_commit: handoffBase,
          documents: ["docs/design/booking.md"],
          requirements: "予約開始の 24 時間前まで取り消せる",
          instructions: "期限を過ぎた場合もテストする",
        },
      },
      { text: "設計書を反映し、実装を新しい会話に依頼しました。" },
      { end: "success" },
    ],
  },
  {
    match: "^/dev-feat-impl 予約の取消期限を実装してください",
    steps: [{ text: "設計書を確認しました。" }, { end: "success" }],
  },
);
export const handoffDesignPrompt = handoffPrompt;

const creationRepo = join(root, "creation-repo");
rmSync(creationRepo, { recursive: true, force: true });
mkdirSync(creationRepo, { recursive: true });
writeFileSync(join(creationRepo, "README.md"), "# shop\n");
execFileSync("git", ["init", "-q", "-b", "main", creationRepo]);
execFileSync("git", ["-C", creationRepo, "add", "README.md"]);
execFileSync("git", [
  "-C",
  creationRepo,
  "-c",
  "user.name=E2E",
  "-c",
  "user.email=e2e@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=/dev/null",
  "commit",
  "-qm",
  "初期",
]);
agent.rules.push(
  {
    match: "^issue #12 と #13 を、それぞれ別の会話で進めて$",
    steps: [
      {
        tool: "mcp__mantra__create_conversation",
        input: {
          title: "#12 予約の重複を直す",
          instruction: "issue #12 を実装してください。\n予約の重複を防ぐテストも足してください。",
        },
      },
      {
        tool: "mcp__mantra__create_conversation",
        input: {
          title: "#13 取消の期限を直す",
          instruction: "issue #13 を実装してください。\n期限を過ぎた取消のテストも足してください。",
        },
      },
      { text: "issue ごとに会話を分けました。それぞれ新しい worktree で作業を始めます。" },
      { end: "success" },
    ],
  },
  {
    match: "^issue #12 を実装してください",
    steps: [{ text: "issue #12 を確認しました。予約の重複から直します。" }, { hold: true }],
  },
  {
    match: "^issue #13 を実装してください",
    steps: [{ text: "issue #13 を確認しました。取消の期限の判定から直します。" }, { hold: true }],
  },
);

agent.completions = agent.completions ?? [];
agent.rules.push(
  {
    match: "設計の確認も手順に足して",
    steps: [
      {
        tool: "Read",
        input: { file_path: "rule.md" },
        result: "# 規約\n- 既存\n- 索引を確かめる\n",
      },
      {
        text: JSON.stringify({
          reply: "設計でも確かめる手順を足しました",
          edits: [
            {
              path: "rule.md",
              op: "replace",
              old: "# 規約\n- 既存\n- 索引を確かめる\n",
              new: "# 規約\n- 既存\n- 索引を確かめる\n- 設計でも確認する\n",
            },
          ],
          title: "設計の確認も足した規約",
          body: "設計でも索引を確かめるようにしました。",
          loosensVerification: false,
          justification: null,
        }),
      },
      { end: "success" },
    ],
  },
  {
    match: "ほかにもありますか",
    steps: [
      {
        tool: "Grep",
        input: { pattern: "索引", path: "." },
        result: "rule.md:3:- 索引を確かめる",
      },
      {
        text: JSON.stringify({
          reply: "ほかにはありません",
          edits: null,
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      },
      { end: "success" },
    ],
  },
  {
    match: "^(?=[\\s\\S]*最新の既定ブランチの内容に変更を当て直す)(?=[\\s\\S]*- 既存)[\\s\\S]*$",
    steps: [
      {
        tool: "Read",
        input: { file_path: "rule.md" },
        result: "# 規約\n- 既存\n",
      },
      {
        text: JSON.stringify({
          comment: "最新の内容に当て直しました",
          loosensVerification: false,
          justification: null,
          edits: [
            {
              path: "rule.md",
              op: "replace",
              old: "# 規約\n- 既存\n",
              new: "# 規約\n- 既存\n- 索引を確かめる\n",
            },
          ],
        }),
      },
      { end: "success" },
    ],
  },
  {
    match:
      "^(?=[\\s\\S]*反映に失敗した理由を調べ)(?=[\\s\\S]*push を拒まれました)(?=[\\s\\S]*採用した変更)(?=[\\s\\S]*変更背景)(?=[\\s\\S]*git の出力)(?=[\\s\\S]*スレッドの履歴)[\\s\\S]*$",
    steps: [
      {
        tool: "Grep",
        input: { pattern: "索引", path: "." },
        result: "rule.md:3:- 索引を確かめる",
      },
      {
        text: JSON.stringify({
          reply: "差分を直して提案しなおしました",
          edits: [
            {
              path: "rule.md",
              op: "replace",
              old: "# 規約\n- 既存\n- 索引を確かめる\n",
              new: "# 規約\n- 既存\n- 索引を確かめる\n- 失敗を直した\n",
            },
          ],
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      },
      { end: "success" },
    ],
  },
);

writeFileSync(join(root, "agent.json"), JSON.stringify(agent));
