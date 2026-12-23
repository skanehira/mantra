# harness

- 種別: プロジェクト運用ガイド

開発の流れ (設計・実装・レビュー・文書) に使うスキル・subagent・規約をまとめたハーネスである。原本 (`src/`) から、Claude Code・Codex・OpenCode・DeepSeek Harness (dsh) 向けのディレクトリを生成して配る。構成と配り方の決定は [docs/DESIGN.md](docs/DESIGN.md) にある。

## タスク規模別の入口 (まずここを見る)

開発タスクは規模で入口を使い分ける。**入口はタスクの規模に対して 1 つに決まる**。

| 規模                                             | 入口                                                                    | 中身                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L: 新規プロダクト・大きい機能**                | `/dev-spec` (`cli`/`webapp` 指定可) → 人間が issue を確認 → `/dev-impl` | 設計ループ (要件〜PoC 検証〜DESIGN.md + docs/design/features/〜issue 生成) → 実装ループ (issue を依存順に自律実装。前提を満たせば着手できる issue を最大 3 並列)。issue はユースケース単位の親 (トラッキング) + その sub-issue の子で、親の進捗バーで UC ごとの進捗を俯瞰できる。Cloudflare フルスタック (D1 + Hono) の新規立ち上げは先に `/fullstack-app-builder` で scaffold + 環境構築してから `/dev-spec` に入る |
| **M: 1 機能・リファクタの一括委任 (docs 不要)**  | `/dev-impl-quick`                                                       | 軽量実装ループ。タスク分解 → 直営 TDD → テストゲート → review-impl (focus: tests) → タスク単位コミット                                                                                                                                                                                                                                                                                                            |
| **M: 単発の機能追加・リファクタ (対話しながら)** | plan mode → そのまま実装                                                | スキル不要。メインループ直営 TDD。まとまったテスト差分を書いたら完了前に `review-impl` を自分で起動する                                                                                                                                                                                                                                                                                                           |
| **S: バグ修正・typo**                            | 直接依頼                                                                | スキル不要。規約は `src/guidelines/core/` にある                                                                                                                                                                                                                                                                                                                                |

**既存のプロダクトで issue から進める機能追加とバグ修正**は、規模ではなく issue の状態のラベルで入口が決まる。未整理は `/dev-triage`、`needs-design` は `/dev-feat-spec`、`ready` は `/dev-impl` で、設計 PR への指摘は `/dev-feat-spec <PR 番号>` で直させる。どれも人が手元で 1 つずつ起動する (issue 番号を渡すとその 1 件だけを扱う)。ラベルは各スキルが前提の確認で用意する。設計 PR か修正方針を承認したら、人が issue に `ready` を付けてから `/dev-impl` を起動する。`/dev-impl` は担当の印で取り合わないので同時に動かしてよいが、`/dev-triage` と `/dev-feat-spec` は同じリポジトリで同時に動かさない。状態の定義は `dev-triage/references/issue-states.md` にある。原因が未特定の不具合と、設計書・契約と実挙動のずれが疑われる不具合は、ラベルに関わらず `/dev-bugfix <症状の文 | issue 番号>` で再現の固定から根本原因まで調べる (設計の穴や要件の誤りと分かったときは止まり、開発者の判断を待つ)。

横断ユーティリティ: `/workflow-review` (手動レビュー) / `/workflow-commit` (コミット) / `/workflow-debate` (壁打ち) / `/workflow-create-pr` (PR 作成。`--draft` で Draft) / `/workflow-design-notes` (設計の壁打ち台帳 → dev-spec 互換 docs へ落とし込み)。


```
┌────────────────────────────────────────────────────────────────┐
│  /dev-spec — 設計ループ (賢いモデルのセッションで起動)         │
│                                                                │
│  1 user-story → 2 usecase → 3 ui-sketch (webapp のみ)          │
│      → 4 feasibility → 5 ★PoC 検証 (tech-investigation 並列)   │
│      → 6 DESIGN.md (横断 1 枚) → 7 features/ + OVERVIEW.md     │
│      → 8 ★設計チェック (fresh context の突合)                  │
│      → 9 issue ドラフト + ★ドラフト一括チェック                │
│      → 10 GitHub issue 生成 (親 1 + 子 N、sub-issue 紐付け)    │
│                                                                │
│  設計の正本は docs 側。issue は参照のみ (転記・同期なし)       │
│  決めが要る点はフェーズ 6・7 の中でその場で質問する            │
│  クイックモード: 6〜10 のみ (不確実性があれば 4〜5 を通す)     │
└──────────────────────────┬─────────────────────────────────────┘
                           │ 人間が issue をざっと読んで GO (= /dev-impl を起動)
┌──────────────────────────▼─────────────────────────────────────┐
│  /dev-impl — 実装ループ (model: opus、直接起動で切り替わる)    │
│                                                                │
│  POC_NEEDED 残存ガード → ready issue を依存とスコアの順に:      │
│    in-progress → implementer subagent (issue と docs を直読、  │
│    TDD。UI は Playwright E2E も書く) →                         │
│    review-impl (テスト品質/設計準拠/コード品質/E2E。           │
│    r1 は受け持ちに分けて並列) →                                │
│    high と medium を fix → high が無くなるまで修正の差分を     │
│    確認レビュー (収束しなければ駐車、r5 まで) →                │
│    commit → テスト+lint+fmt+DoD 1 巡 → 証跡付き PR →           │
│    CI pass (CI があれば) → merge → close                       │
│  詰まったら needs-human + コメントで駐車して次の issue へ      │
│  進捗は issue コメントのみ。差分の外の前からの不具合と直ら     │
│  なかった指摘は、merge の後に PR ごとに 1 件の issue にまと    │
│  めて dev-triage に渡す                                        │
│                                                                │
│  停止は「残り全 issue がブロック」or「契約レベルの乖離」のみ   │
└────────────────────────────────────────────────────────────────┘
```

## 入れ方

このリポジトリを clone し、clone の中で `deno run -A tools/install.ts` を実行する。clone を更新したあとも、同じコマンドを実行し直す。

| ランタイム | `tools/install.ts` がすること |
| --- | --- |
| Claude Code | marketplace `skanehira/harness` を足し (あれば更新し)、プラグイン `harness@harness` を入れる (入っていれば、marketplace の新しい `version` に更新する) |
| Codex | clone を marketplace として足し、プラグイン `harness@harness` を入れる。subagent は `~/.codex/config.toml` の `agents.<名前>.config_file` で clone の `codex/agents/<名前>.toml` を指す。`~/.codex/agents/` に古い生成物 (`scripts/sync-subagents.ts` が作った TOML) があれば消す |
| OpenCode | `~/.config/opencode/plugins/harness.ts` に、clone の `opencode/plugin.ts` を読み込む 1 行を書く |
| dsh | `~/.dsh/profiles/` の `acp` 以外の各プロファイルの `cordis.patch.yml` に、スキルの置き場所 (clone の `dsh/skills`) と subagent のプリセットを書く。層が空の配列 `[]` だけなら、その行を消してから書く |

書き足す範囲は目印の行で囲む。目印の外で変えるのは、上の表に書いた 2 つ (dsh の層の `[]` だけの行と、`~/.codex/agents/` の古い生成物) だけである。コマンドが見つからないランタイムは飛ばして知らせる。版は `.claude-plugin/plugin.json` の `version` で確かめる。

## ディレクトリ構成

```text
src/                   # 原本。手で直すのはここだけ
├── skills/            # スキル (1 スキル 1 ディレクトリ。rulesync の形式)
├── subagents/         # subagent (dev-impl-implementer・review-impl・review-bugfix・tech-investigation。rulesync の形式)
├── guidelines/        # 規約 (core・backend・frontend)
├── scripts/           # スキルと subagent が実行する deno のスクリプト
└── opencode/plugin.ts # OpenCode にスキルと subagent を登録するプラグイン
claude/  codex/  opencode/  dsh/   # 生成物。ランタイムごとのディレクトリ。手で直さない
tools/                 # build.ts (生成)・install.ts (端末への導入)
.claude-plugin/        # plugin.json (版の正本) と Claude Code の marketplace.json
.agents/plugins/       # Codex の marketplace.json
docs/DESIGN.md         # 構成と配り方の設計
```

原本を直したら `deno run -A tools/build.ts` で生成物を作り直し、同じコミットに含める。CI は、作り直して差分が出ないことを確かめる。

スキル・subagent・規約の中のパスは `<HARNESS_ROOT>/<このリポジトリの中のパス>` の形で書く。`<HARNESS_ROOT>` の決め方は docs/DESIGN.md「ファイルの参照」にある。

> **命名規則**: Claude Code がディレクトリ名をスキル識別子として使うので、その制約に合わせてフラット構造にする。
>
> - `dev-*` — 開発フローの 2 大ループ (設計 / 実装) + 軽量実装ループ + 整理と機能追加の設計 + バグ修正
> - `workflow-*` — 横断ユーティリティ (レビュー / コミット / PR / 壁打ち / 文書)
> - `utility-*` — 単発のユーティリティ


## モデル方針 (ループエンジニアリング)

モデル割当の正は **`src/guidelines/core/orchestration.md`** (トリアージ手順・割当マトリクス・alias フォールバック規定)。ここではスキル側への適用だけを記す。原則: **実行器のモデル ≤ 検証器のモデル**。設計思想の全体像 (7 要素・三大失敗モード) は `src/guidelines/core/references/loop-engineering.md` を参照。

| 対象                                                           | モデル                                                           | 理由                                                                                                                                                                                                   |
| -------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| dev-spec (設計ループ)                                          | セッション継承 (最上位 tier 推奨)                                | 検証器が人間しかいないため、生成側を賢くする                                                                                                                                                           |
| dev-spec のフェーズ 8・9 のチェック subagent (general-purpose) | `model: opus` (呼び出し時明示)                                   | 検証器は実行器より下げない                                                                                                                                                                             |
| dev-impl / dev-impl-quick / dev-bugfix                        | `model: opus` (frontmatter)                                      | 実装の質がそのまま成果物の質になるため実行器を下げない                                                                                                                                                 |
| dev-impl-implementer subagent                                  | `model: opus` (frontmatter + 呼び出し時明示)                     | 実行器                                                                                                                                                                                                 |
| review-impl subagent (統合レビュワー)                          | `model: opus` (frontmatter + 呼び出し時明示)                     | 検証器は実行器より下げない。**呼び出し時の明示を忘れないこと**。model 未指定は frontmatter ではなく親のセッションモデルを継承するため、frontmatter は防御にならない (機械ゲートは無いので自律遵守する) |
| review-bugfix subagent (バグ修正の検査役)                      | `model: opus` (frontmatter + 呼び出し時明示)                     | 検証器は実行器より下げない。呼び出し時の明示を忘れないこと (review-impl と同じ)                                                                                                                       |
| tech-investigation subagent (dev-spec のフェーズ 5)            | `model: opus` (frontmatter + 呼び出し時明示)                     | 「何をどこまで検証すれば行けると言えるか」を自分で設計する探索的な調査                                                                                                                                 |
| コミット実行・巨大出力のテスト実行                             | `model: haiku` (subagent)                                        | 機械実行。`src/guidelines/core/orchestration.md`「委譲の判断」                                                                                                                                        |
| workflow-create-pr                                             | `model: haiku` (frontmatter。ユーザーが直接起動したときだけ効く) | dev-impl からは Skill ツール経由で起動されるので、dev-impl の opus とコンテキストで動く。非対話モードが差分の全文を読まず本文を生成し直さないのは、dev-impl のコンテキストを差分で埋めないため         |

モデル指定はすべて alias (`opus` / `sonnet` / `haiku`) で書く (固定 ID 禁止。世代交代への自動追従のため)。

制約: skill frontmatter の `model` は**ユーザーが直接起動したターンだけ**有効 (Skill ツール経由では無視される、実測済み)。このため dev-spec → dev-impl の遷移は必ず人間が `/dev-impl` をタイプする。これは「人間が issue を確認してから実装に入る」ゲートを構造的に強制する仕掛けでもある。

## skill と agent の責務分担

「**skill = ユーザー向けエントリ + 表示整形 / agent = 実体ロジック (subagent 化前提)**」のパターンを推奨する。新規実装はこの形に揃える。

|              | skill (`src/skills/<name>/SKILL.md`)     | agent (`src/subagents/<name>.md`)        |
| ------------ | ----------------------------------------------- | -------------------------------------------------- |
| 用途         | ユーザー向けエントリポイント (`/<name>` で起動) | 内部 subagent (Agent ツールから起動)               |
| 役割         | 薄い orchestrator + 表示整形 + 確認ダイアログ   | 実体ロジック、構造化 JSON 返却                     |
| コンテキスト | メインセッションと共有                          | 別セッション (分離、トークン効率)                  |
| 並列化       | 単発                                            | 同一メッセージ内の複数 Agent tool_use で並列起動可 |
| hook 適用    | parent の Stop/PostToolUse/UserPromptSubmit     | parent の hooks は継承されない                     |

subagent への委譲は「並列化」と「親コンテキストの保護 (巨大出力の隔離)」と「fresh context の独立性 (実装者と別コンテキストのレビュー)」のために行う。逐次依存する修正・コミットは**メインループ直営** (`src/guidelines/core/orchestration.md`「委譲の判断」)。

**dev-impl の実装だけがこの原則の明示的な例外**で、並列にしない (1 件ずつ実装する) 場合でも、issue の実装は `dev-impl-implementer` subagent に出す。issue が自己完結しているため親による文脈編纂が不要で、issue ごとに fresh context で始まることで長い run でもメインループのコンテキストが単調増加しない。前提は **implementer が葉である** (子 subagent を起動しない) ことである。葉性は `src/subagents/dev-impl-implementer.md` の `claudecode:` の節の `tools` から `Agent` を除き、Claude Code では構造的に強制する (subagent には親の hooks が届かず、指示文では違反を検出できないため)。

git index を共有する操作 (コミット) は並列化できないので親に残す。なお subagent の Bash は**呼び出しごとに cwd が親セッションのものへ戻る**ため、作業ディレクトリは引数で絶対パスを渡し `git -C <path>` を使わせる (`cd` の状態は次の呼び出しに残らない)。

### skill = agent の wrapper の例

| skill (wrapper)    | agent (本体)                                                                           |
| ------------------ | -------------------------------------------------------------------------------------- |
| `/workflow-review` | `review-impl` (統合レビュワー 1 本。セキュリティは security-guidance プラグインに委譲) |

### agent only (skill 無し、上位 orchestrator 専用)

| agent                  | 呼び出し元                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `tech-investigation`   | `dev-spec` のフェーズ 5 (PoC 検証、並列 fan-out)                                                                                            |
| `dev-impl-implementer` | `dev-impl` Step 2.2 (`mode: implement`) / Step 2.3 (`mode: fix`)、いずれもモデル: opus を明示。`tools` に `Agent` を持たない葉              |
| `review-impl`          | `dev-impl` Step 2.3 (focus: all) / `dev-impl-quick` ステップ 4 (focus: tests) / `dev-bugfix` 手順 8 (focus: all) / `workflow-review` (focus: all)。いずれもモデル: opus を明示 |
| `review-bugfix`        | `dev-bugfix` 手順 8 (`review-impl` と並列に起動)。モデル: opus を明示 |

## スキル一覧

開発フローに関わるスキルのみ列挙する (単発スキルの網羅一覧ではない)。

### 開発フロー

| スキル                              | 説明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 入力                                                                                       | 出力                                                                                                                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [dev-spec](./src/skills/dev-spec/)             | 設計ループ。ユーザーストーリー〜PoC 検証〜横断設計 (DESIGN.md 1 枚)〜機能設計 (docs/design/features/)〜設計チェック〜issue ドラフトチェック〜GitHub issue 生成。クイックモード・部分実行・途中再開可。プロダクトモード (`cli`/`webapp`) 指定で CLI ツール開発時は UI スケッチ等を軽量化                                                                                                                                                                                                                                                                              | `cli`/`webapp` + タスク説明 (省略時は推論して確認)                                         | USER_STORIES.md 〜 DESIGN.md (product-mode スタンプ付き) + docs/design/features/*.md + GitHub issue 群 (ユースケース単位の親 `tracking` + 子 N 件 `ready`、sub-issue 紐付け) |
| [dev-impl](./src/skills/dev-impl/)             | 実装ループ。GitHub issue を `Depends on #N` の依存順に自律実装 (着手できる issue をスコアの高い順に最大 3 並列、merge は直列。implementer subagent が issue と docs を直読して TDD → review-impl (初回は受け持ちに分けて並列) → high と medium を修正し、high が無くなるまで修正の差分を確認レビュー (収束しなければ駐車) → 検証 green (テスト・lint・フォーマット検査・DoD) → PR → CI pass (CI があれば) → merge → close)。詰まった issue は needs-human で駐車して次へ。進捗は issue コメントのみで、差分が触っていないファイルにある前からの不具合 (preexisting) と直らなかった medium は、merge の後に PR ごとに 1 件の issue にまとめて dev-triage に渡す | GitHub issue (必須)。docs/design/DESIGN.md + docs/design/features/ は issue から参照される | issue ごとの PR + merge コミット                                                                                                                                             |
| [dev-impl-quick](./src/skills/dev-impl-quick/) | 軽量実装ループ。依頼文をタスク分解 → 1 件ずつ直営 TDD → テストゲート → review-impl (focus: tests、モデル: opus を明示) → タスク単位 commit                                                                                                                                                                                                                                                                                                                                                                                                                            | 依頼文または簡易タスクリスト (docs 不要)                                                   | タスク単位のコミット                                                                                                                                                         |
| [dev-triage](./src/skills/dev-triage/) | issue の整理ループ。状態のラベルが無い open の issue を質問せずに整理する。種別のラベルを確かめ、11 観点で採点して本文に `## 優先度` を書き、`tracking` / `needs-human` / `needs-design` のどれかを付ける。状態・着手可能の基準・優先度の定義の正本を references に持ち、リポジトリに `docs/ISSUE_TRIAGE.md` があればそちらを優先する |
| [dev-feat-spec](./src/skills/dev-feat-spec/) | 機能追加の設計ループ。`needs-design` の issue を質問せずに設計し、設計書の変更が要るものは設計 PR (`Design-for: #N`、仮定と確認点) を、要らないものは issue に修正方針を出して `design-review` にする。人の判断が要るものは `needs-human` で止める。人が承認して `ready` を付けると、`/dev-impl` に渡る。`/dev-feat-spec <PR 番号>` で人の指摘を受けて直す |
| [dev-bugfix](./src/skills/dev-bugfix/) | バグ修正ループ。症状の文または issue 番号を入力に、症状の固定と再現 → 根本原因の調査 → 設計との突き合わせ → 影響と修正範囲 → 修正へ進むかの判断 → TDD での修正 → 再発防止 → review-bugfix と review-impl (focus: all) の並列検査 → 検証 → `workflow-create-pr` で PR 作成 (merge はしない)。原因が未特定の不具合や、設計書・契約と実挙動のずれが疑われる不具合に使う。設計の穴・要件の誤り・契約の変更・複数機能にまたがる修正・データ修復が要るときは、期待挙動の案を添えて止まる | 症状の文または issue 番号 | 診断サマリ入りの PR (issue 番号から始めたときは issue に診断サマリをコメント) |

dev-spec の各フェーズ手順書は [dev-spec/references/](./src/skills/dev-spec/references/) にある (user-story / ui-sketch / usecase-description / feasibility-check / **poc-verification** / design-doc / feature-doc / issue-template)。

### 横断ユーティリティ

| スキル                                            | 説明                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [workflow-review](./src/skills/workflow-review/)             | git 差分を review-impl (テスト品質・設計準拠・コード品質・E2E) でレビュー。修正はメインループ直営 TDD                                                                                                                                                                                           |
| [workflow-commit](./src/skills/workflow-commit/)             | Conventional Commit 形式でコミット (push はユーザが手動)                                                                                                                                                                                                                                        |
| [workflow-create-pr](./src/skills/workflow-create-pr/)       | ローカルのコミット履歴と差分から PR を作成 (`.github/` のテンプレート自動検出)。`--draft` で Draft PR、`--evidence` で画面のスクリーンショットと API の実行結果を本文に載せて添付する。dev-impl の 2.4 が非対話モード (`--yes`) で証跡付きの PR を作るのに使う。旧名は workflow-create-draft-pr |
| [workflow-debate](./src/skills/workflow-debate/)             | 複数サブエージェントで議論を反復し、相違が収束するまで議題を検証                                                                                                                                                                                                                                |
| [workflow-design-notes](./src/skills/workflow-design-notes/) | 議論しながら設計を固める進行様式。決定台帳 → 節目に DESIGN.md + docs/design/features/ へゼロから落とし込み                                                                                                                                                                                      |
| [workflow-doc-write](./src/skills/workflow-doc-write/) | 文書ファイルを書く・直す手順。結論と理由の形で下書きし、改訂は節を書き直し、yomiyasu で推敲し、`doc_check.py` で、決まるまでの流れや確かめた範囲の書き込み・長い文・重複を検査する |

### アプリの雛形づくりと設計

| スキル | 説明 |
| --- | --- |
| [fullstack-app-builder](./src/skills/fullstack-app-builder/) | `skanehira/fullstack-worker-template` からフルスタックの Web アプリを scaffold し、ローカル環境を作って `docs/PRODUCT_SPEC.md` を書き、`/dev-spec` へ引き渡す |
| [demo-site-builder](./src/skills/demo-site-builder/) | localStorage で完結するモバイル向けの静的 SPA のデモを TDD で作り、Cloudflare Workers へデプロイする |
| [llm-feature-design](./src/skills/llm-feature-design/) | アプリに組み込む LLM 機能のプロンプトと周辺の構造 (回答範囲の制限・非信頼テキストの扱い・グラウンディング・ガードレール・評価) を設計する |

### ユーティリティ

| スキル                                                          | 説明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [utility-doc-audit](./src/skills/utility-doc-audit/)                       | ドキュメントの整合性・フォーマット適合を fresh context の fan-out で監査。**ユーザー起動専用** — 普段の作業では起動せず、`/workflow-design-notes` の落とし込みフェーズからのみ自動起動する                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [utility-harness-measure](./src/skills/utility-harness-measure/)           | ハーネスの改訂が振る舞いを変えたかを `claude -p` で計測。モデルを正式 ID で固定して実モデルを照合し、対照つきの匿名採点で改訂前後を比べる                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [utility-session-profile](./src/skills/utility-session-profile/)           | Claude Code のセッションログから所要時間の内訳を集計し HTML レポートを作る                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [utility-harness-smoke](./src/skills/utility-harness-smoke/) | ハーネスの動作確認用の最小のスキル。subagent `harness-smoke-agent` と組で、各ランタイムでスキルとサブエージェントが動くかを合言葉で確かめる (手順は AGENTS.md「ランタイムでの動作確認」) |
| [utility-library-research](./src/skills/utility-library-research/) | 目的に合うライブラリを探す。言語や実行環境に応じて、必要な機能、ビルド時間や配布サイズなどの非機能要件、保守状況を比べ、推奨する版と理由を出典つきで示す |
| [utility-create-skill](./src/skills/utility-create-skill/) | 新しいスキルを作成し、公式ベストプラクティスに沿ったレビューと自動修正まで行う。作成は Claude Code の skill-creator プラグイン、レビューは utility-reviewing-skills に任せる |
| [utility-reviewing-skills](./src/skills/utility-reviewing-skills/) | スキルを公式ベストプラクティスのチェックリストに照らしてレビューし、重大度つきの指摘を返す |
| [yomiyasu](./src/skills/yomiyasu/)                                         | AI が生成した不自然な日本語を、動作主・比喩動詞・装飾記号を直して自然な文章へリライトする (ドメイン tech / business / essay、同梱の `scripts/yomiyasu_lint.py` で機械検査)。[nanaism/yomiyasu](https://github.com/nanaism/yomiyasu) からの vendor で、出典・版・除外ファイル・再取得手順は `LICENSE-yomiyasu` に記録。                                                                                                                                                                                                                                                                                                                                                     |

## 補足

- **必ずしも全フェーズを使う必要はない** — dev-spec はクイックモード・部分実行・途中再開に対応
- **PoC 検証は不確実性がある場合のみ発火** — 技術的不確実性が無ければ自動スキップ
- **設計の正本は docs 側** — issue は docs を参照するだけで、転記・同期の機構は無い。機能の設計を知りたければ `docs/design/features/<機能名>.md` を読む (ローカルで AI に聞くときもここを指す)。人が仕様の概要を知りたいときは `docs/design/OVERVIEW.md` と、各機能設計書の「何を作るか」を読む

## ライセンス

MIT ([LICENSE](LICENSE))。`src/skills/yomiyasu/` は [nanaism/yomiyasu](https://github.com/nanaism/yomiyasu) からの vendor で、上流のライセンスに従う。出典とライセンスの全文は [LICENSE-yomiyasu](LICENSE-yomiyasu) にある。
