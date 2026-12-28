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
const markdownVideo = join(root, "markdown-image", "switcher-spin.webm");
writeFileSync(
  markdownVideo,
  Buffer.from(
    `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`,
    "base64",
  ),
);
agent.rules.push({
  match: "^撮った動画を Markdown で報告して$",
  steps: [
    {
      text: `切り替えの窓の動画を撮りました。\n\n![切り替えの窓の回る印](${markdownVideo})\n\n確かめてください。`,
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
agent.rules.push({
  match: "^長い出力を流して$",
  steps: [
    { stream: { prefix: "流れる出力 ", count: 6, interval_ms: 150 } },
    {
      text: ["途中の報告です。", "", `![変更後の画面](${markdownShot})`, "", "続きます。"].join(
        "\n",
      ),
    },
    { stream: { prefix: "後半の出力 ", count: 80, interval_ms: 150 } },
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
    match:
      "^(?=[\\s\\S]*設計の確認も手順に足して)(?=[\\s\\S]*変更背景)(?=[\\s\\S]*検索を足す設計では索引を確かめる)(?=[\\s\\S]*設計でも確かめますか\\?)[\\s\\S]*$",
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
    match: "この 2 行を直して",
    steps: [
      {
        text: JSON.stringify({
          reply: "直します",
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
    match: "この行を残して",
    steps: [
      {
        text: JSON.stringify({
          reply: "残します",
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
