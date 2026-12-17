import { expect, it } from "vite-plus/test";
import {
  conflictInstruction,
  firstInstruction,
  missingReport,
  nudgeInstruction,
  restartInstruction,
  resumeDependency,
} from "./instructions";

const triagePrompt = `#42「在庫」を精査してください。

- 手順は dev-triage のスキルに従ってください。Skill ツールで読み込んでください。扱う issue はこの 1 件だけです。
- この issue はアプリ sukuna が管理しています。GitHub の issue・ラベル・Project は使わず、issue の読み書きは mcp__sukuna__ のツールで行ってください。スキルの手順は、下の表のとおりに読み替えてください。
- 結果は report_triage で報告してください。人の判断が要るときは report_needs_human で報告してください。報告したら、番を終えてください。
- issue_get で読んだ designed が真なら、設計済みの issue です。採点せず、score を付けずに報告してください。
- 選択式の質問のツール (AskUserQuestion) は使わず、質問は report_needs_human に書いてください。
- プロジェクト: 商品 (/repo)。既定ブランチ: main。GitHub を使うプロジェクトです。

| スキルの箇所 | この会話での読み替え |
| --- | --- |
| 前提を確かめる | ラベルと変数は確かめない。GitHub を使うプロジェクトだけ \`git fetch origin\` を行う。既定ブランチは指示の値を使う |
| 前提を確かめる | GitHub を使うプロジェクトは \`origin/<既定ブランチ>\`、使わないプロジェクトは手元の既定ブランチから読む |
| 1. 対象を集める | 行わない。扱うのは指示の 1 件だけで、作成者と時間の条件は見ない |
| 2. 読む | \`issue_get\` で、本文・コメント・親・子・依存先を読む |
| 2. 読む | 見ない |
| 2. 読む | 印は使わない。開発者の回答は、この会話の発言として届く |
| 3. 振り分ける | 使わない |
| 3. 振り分ける | \`report_needs_human\` で、閉じるか、どこで扱うかを尋ねる |
| 3. 振り分ける | \`report_triage\` の \`result\` を \`parent\` にする |
| 3. 振り分ける | \`report_needs_human\` で緊急かを尋ねる。開発者が緊急と答えたら、採点せずに \`report_triage\` を \`urgent: true\` で報告する |
| 3. 振り分ける | \`report_needs_human\` で報告する。コメントの型は \`references/templates.md\` を質問の文に使う |
| 3. 振り分ける | \`report_triage\` の \`result\` を \`design\` にする |
| 3. 振り分ける | \`report_triage\` の \`kind\` に \`bug\` / \`enhancement\` / \`refactoring\` / \`question\` を入れる |
| 3. 振り分ける | この issue が、merge 済みの issue の変更が持ち込んだ不具合を直すものなら、その issue の番号を \`report_triage\` の \`fixes\` に入れる。merge の前からある不具合と、後から足す要望には入れない |
| 4. 採点する | 同じに採点する。本文の末尾に \`## 優先度\` を足すのは \`issue_update\` で行う。スコアは \`report_triage\` の \`score\` にも入れる |
| 4. 採点する | 同じに行う。親は \`issue_get\` の \`parent\` で分かる |
| 4. 採点する | 同じに行う。\`report_triage\` の \`score\` にはその値を入れる |
| 5. 反映する | 本文は \`issue_update\`、コメントは \`issue_comment\` で書く。ラベルは付けない |
| 5. 反映する | 行わない |
| 5. 反映する | \`report_needs_human\` で、失敗したことと理由を報告する |
| 6. 最終報告 | \`report_triage\` の \`summary\` に 1 行で書く |
| 会話の入口 (\`CLAUDE_JOB_DIR\`) | 行わない。この会話は issue から開ける |`;
const designPrompt = `#42「在庫」を設計してください。

- 手順は dev-feat-spec のスキルの設計モードに従ってください。Skill ツールで読み込んでください。扱う issue はこの 1 件だけです。
- この issue はアプリ sukuna が管理しています。GitHub の issue・ラベル・Project は使わず、issue の読み書きは mcp__sukuna__ のツールで行ってください。スキルの手順は、下の表のとおりに読み替えてください。
- 作業ディレクトリ /repo/design は、この issue の設計のための worktree で、ブランチ sukuna/design-42 を開いています。ブランチを切り替えず、ここで設計書を書いてコミットしてください。push と PR の作成はしないでください。
- 終えたら、コミットしてから report_design で報告してください。人の判断が要るときは report_needs_human で報告してください。報告したら、番を終えてください。
- 選択式の質問のツール (AskUserQuestion) は使わず、質問は report_needs_human に書いてください。
- プロジェクト: 商品 (/repo)。既定ブランチ: main。GitHub を使うプロジェクトです。

| スキルの箇所 | この会話での読み替え |
| --- | --- |
| 前提を確かめる | 確かめない。既定ブランチは指示の値を使う |
| 前提を確かめる | 作業ディレクトリ (設計の worktree) で確かめる。差し戻しで再開したときは、前回のコミットの上に続ける |
| 1. 対象を集めて並べる | 行わない。扱うのは指示の 1 件だけである |
| 1. 対象を集めて並べる | 見ない。ブランチは指示のものを使う |
| 2. 1 件ずつ設計する | 行わない。ブランチを切り替えない |
| 3. 読んで振り分ける | \`issue_get\` で本文とコメントを読む |
| 3. 読んで振り分ける | \`report_needs_human\` で質問を報告する |
| 3. 読んで振り分ける | 設計書を変えてコミットする。PR は作らない |
| 3. 読んで振り分ける | 本文の書き直しを \`issue_update\` で反映する。設計書を変えずに報告する |
| 4. 設計書を書く | 飛ばさずに設計する。ほかの issue の設計のブランチ (\`sukuna/design-*\`) が同じ機能設計書を変えていれば、\`report_design\` の \`checks\` に「#<番号> の設計と同じ設計書を変えます」と書く |
| 4. 設計書を書く | 行わない。指示のブランチで書く |
| 4. 設計書を書く | スケッチは直す。画像は撮らない (設計レビューは差分で読む) |
| 5. issue の本文を書き直す | 同じに下書きを作り、\`issue-check.sh\` を通してから \`issue_update\` で反映する |
| 5. issue の本文を書き直す | 子は \`issue_create\` で作る。\`parent\` にこの issue の番号を、\`designed\` に \`true\` を、依存は \`depends_on\` に入れる。本文の \`Depends on #<番号>\` の行も残す |
| 6. 別のコンテキストで検査する | 同じに行う。観点 7・8 の「PR の本文」は \`report_design\` の \`policy\` と \`checks\` に読み替える。観点 9 (画面の画像) は行わない |
| 7. 出す | コミットまで行い、\`report_design\` で報告する。\`policy\` に修正方針の要約を、\`checks\` に人に確かめたい点を 1 件ずつ入れる。push・PR・ラベル・コメントは行わない |
| 7. 出す | \`report_needs_human\` で報告する。ブランチと worktree は消さない |
| 8. 最終報告 | \`report_design\` の \`policy\` の最初の 1 行に書く |
| 直しのモード | 使わない。差し戻しの指摘は、この会話の続きに届く。設計書と本文を直し、手順 6 の検査をやり直して、もう一度 \`report_design\` で報告する。報告の \`rejection_reasons\` に、指摘をどの種類の問題と見たかを入れる。前に分けた子は \`issue_update\` で直す。要らなくなった子は \`report_design\` の \`checks\` に書き、開発者に取り下げを求める |
| 会話の入口 (\`CLAUDE_JOB_DIR\`) | 行わない |`;
const reopenBefore = `この issue は再開されました。これまでの会話を踏まえて、もう一度精査してください。`;
const nudge = `この issue の結果を <報告のツール名> で報告してください。人の判断が要るときは report_needs_human で報告してください`;
const restart = `ランナーが再起動しました。中断したところから続けてください。直前のツールの実行は結果が分からないので、必要なら確かめ直してください。`;
const resume = `依存先の取り下げが解消しました。止まったところから続けてください`;
const missing = `結果の報告が無いまま AI が番を終えました`;
const issue = { number: 42, title: "在庫" };
const project = { name: "商品", path: "/repo", defaultBranch: "main", usesGithub: true };
const tree = { path: "/repo/design", branch: "sukuna/design-42" };

it.each([
  ["triage", triagePrompt],
  ["design", designPrompt],
] as const)("%s の最初の指示と読み替え全行が決まった文に一致する", (stage, prompt) => {
  expect(firstInstruction(stage, issue, project, tree)).toBe(prompt);
});

it("精査をやり直す最初の指示の前置きが決まった文に一致する", () => {
  expect(firstInstruction("triage", issue, project, undefined, true)).toBe(
    `${reopenBefore}\n\n${firstInstruction("triage", issue, project)}`,
  );
});

it("続きの指示と催促が決まった文に一致する", () => {
  expect(nudgeInstruction("triage", null)).toBe(nudge.replace("<報告のツール名>", "report_triage"));
  expect(nudgeInstruction("design", null)).toBe(nudge.replace("<報告のツール名>", "report_design"));
  expect(restartInstruction).toBe(restart);
  expect(resumeDependency).toBe(resume);
  expect(missingReport).toBe(missing);
});

it.each([
  {
    usesGithub: true,
    merge: `承認された設計を既定ブランチへ反映しようとしたところ、既定ブランチの変更とぶつかりました (docs/a.md、docs/b.md、docs/c.md ほか 1 件)。次の手順で衝突を解いてください。

1. git fetch origin main を実行し、origin/main を このブランチに git merge で取り込んでください。rebase はしないでください。
2. 衝突した箇所は、既定ブランチ側で決まった内容を残し、この設計の変更をその上に載せる形で解いてください。衝突した箇所のほかは変えないでください。
3. どちらの変更を残すか決められないとき (2 つの設計の方針がぶつかるとき) は、選択肢を付けて report_needs_human で開発者に尋ねてください。
4. 解いたらコミットし、report_design で報告してください。policy と checks は前回の報告と同じにし、policy の末尾に、衝突をどう解いたかを 1〜3 行で足してください。`,
  },
  {
    usesGithub: false,
    merge: `承認された設計を既定ブランチへ反映しようとしたところ、既定ブランチの変更とぶつかりました (docs/a.md、docs/b.md、docs/c.md ほか 1 件)。次の手順で衝突を解いてください。

1. 手元の main を このブランチに git merge で取り込んでください。rebase はしないでください。
2. 衝突した箇所は、既定ブランチ側で決まった内容を残し、この設計の変更をその上に載せる形で解いてください。衝突した箇所のほかは変えないでください。
3. どちらの変更を残すか決められないとき (2 つの設計の方針がぶつかるとき) は、選択肢を付けて report_needs_human で開発者に尋ねてください。
4. 解いたらコミットし、report_design で報告してください。policy と checks は前回の報告と同じにし、policy の末尾に、衝突をどう解いたかを 1〜3 行で足してください。`,
  },
])("衝突を解く指示が決まった文に一致する (GitHub を使う: $usesGithub)", ({ usesGithub, merge }) => {
  expect(
    conflictInstruction({ defaultBranch: "main", usesGithub }, [
      "docs/a.md",
      "docs/b.md",
      "docs/c.md",
      "docs/d.md",
    ]),
  ).toBe(merge);
});
