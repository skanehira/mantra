# AI のエージェント

- 種別: 機能設計書
- 対象 UC: UC-014 (docs/design/USECASES.md)

## 何を作るか

Claude Code と Codex を選び、Claude Code では接続先とモデルも選べる。

**使う人**: 開発者

**流れ**:

1. PC の設定で「全体」を開き、新しい会話に使うエージェントを選ぶ
2. Claude Code なら、デフォルト、Ollama Cloud、Fireworks から接続先を選んでモデルを決める
3. プロジェクトごとに違う値を使うときは、そのプロジェクトのタブで変更する
4. 進行中の会話だけ設定を変えたいときは、作業が終わってから PC かスマホで「会話の設定」を開く

**主な決まり**:

- プロジェクトごとに全体の設定を継げる。開始済みの会話の接続先は、その会話で変更するまで変わらない (BR-129)
- Claude Code の接続先やモデルを変えても同じ会話の文脈で続けられる (BR-148)
- エージェントを替えると、次の AI に直近の発言を渡す。古い発言は同じ会話の中で検索できる (BR-131)
- ストックの質問は分岐したときのエージェントと接続先で続く (BR-129)

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| エージェントとモデルの選び方 | デシジョンテーブル | 状態機械: どのエージェントとモデルで開くかは、呼び出しの種類と会話・プロジェクトの値だけで決まり、移り変わる状態を持たない |
| API プロバイダーの値と選び方 | デシジョンテーブル | 状態機械: どの接続先で開くかは、エージェントと会話・プロジェクトの値だけで決まる |
| 全体の設定からプロジェクトの値を求める | デシジョンテーブル | 状態機械: 求めるたびに全体とプロジェクトの値から決まり、途中の状態を持たない |
| 会話のエージェントの変更 | デシジョンテーブル, シーケンス, 契約 | 状態機械はランナーの会話の状態を使う。メニューでは状態と種類に応じて操作の可否を決める |
| 会話の設定のキー操作 | デシジョンテーブル | 状態機械: 候補の一覧の開閉とフォーカスは画面の要素が持つ。ここではキーをどの操作へ渡すかを決める |
| Codex の実行 (app-server とのやりとり) | シーケンス, 契約 | 状態機械: 会話の状態の移り変わりは `features/runtime.md`「会話の状態の移り変わり」が持つ。Codex の実行は、app-server の知らせを同じ出力に写すだけで、自分では状態を決めない |
| Codex の出力の写し方 | デシジョンテーブル | 状態機械: 1 つの知らせの写し先は、知らせと item の種類だけで決まる |
| モデルの一覧 | 契約 | 状態機械: 一覧は問い合わせの結果を返すだけで、状態を持たない |
| エージェントごとの計画、履歴、設計の完了、新しい会話の作成のツール、計画の催促 | 契約 | 状態機械: 会話の実行状態と催促の条件はランナーが管理する。ここでは各エージェントの実行へ渡せるものを決める |
| 自動引き継ぎと履歴ツールで読む発言 | 不変条件 | 状態機械: 発言を選ぶときは会話の記録を読むだけで、状態を変えない |
| Claude Code の接続とモデル一覧 | シーケンス, 契約 | 状態機械: 既存の実行と設定の保存手順を使い、接続先ごとに独立した状態は増やさない |

## 入出力と振る舞い

### この機能の前提

- AI の実行の Port (`AgentPort`) の契約は `features/runtime.md`「Agent SDK を包む Port」が正本である。本書は、エージェントと API プロバイダーを選ぶ規則と、Codex の実物の作りを持つ。
- プロジェクトの設定の項目と画面の行は `features/project-settings.md`「設定の項目」が正本である。本書は、エージェントごとのモデルの選択肢を持つ
- Codex には、Codex CLI の `codex app-server` (標準入出力の上の JSON-RPC) でつなぐ。Codex CLI は、依存に版を固定して入れる `@openai/codex` のものを使う (DESIGN.md「技術選定」)
- Codex の実行は、端末の Codex と同じ設定 (`~/.codex` の設定・ログイン・スキル・プラグイン・`AGENTS.md`・hooks) を読み込む。例外は、ハーネスのスキルを足すことと、ハーネスの定義で上書きするサブエージェントの定義だけである (「ハーネスの渡し方」)
- 偽物の指定 (`MANTRA_AGENT=fake`) は、どのエージェントの実行も同じ偽物 (`ScriptedAgent`) に差し替える (`features/runtime.md`「偽物 (`ScriptedAgent`)」)

### エージェントの値

| 値 | 画面の名前 | 実行 |
| --- | --- | --- |
| `claude` | Claude Code | Claude Agent SDK。会話用と単発用の両方で接続先を選ぶ |
| `codex` | Codex | `codex app-server`。OpenAI 固定。既存の認証、モデル選択、CLI 履歴の取り込みを保つ |

設定の保存先、移行時の値と履歴の互換性は DESIGN.md「Claude の接続先とモデルの移行」に従う。

### API プロバイダー

| エージェント | 表示 | 実効値 | モデルの既定 |
| --- | --- | --- | --- |
| Claude Code | デフォルト | `default` | Claude Code の既定。端末の接続設定をそのまま使う |
| Claude Code | Ollama Cloud | `ollama-cloud` | `deepseek-v4.1-flash:1214`。バージョンなしの名前に置き換えない |
| Claude Code | Fireworks | `fireworks` | `deepseek-v4p1-flash-1214-ultrafast`。ほかのモデルは選べない |
| Codex | OpenAI | null | Codex の既定 |

- 全体・プロジェクトの設定は PC 専用である。既存の「AI の実行」の「エージェント」「API プロバイダー」「モデル」を使う。
- Claude Code では「デフォルト」「Ollama Cloud」「Fireworks」の順に出す。プロジェクトでは先頭に「全体の設定と同じ」を足す。Codex では OpenAI を表示するだけである。
- クリックか Enter で候補を開き、上下キーか j / k で移動し、Enter かクリックで保存する。Esc は未確定の選択を捨てる。Ctrl+a / Ctrl+x でも選べない候補は飛ばす。
- 全体の設定には、改善処理で別の接続先の会話の内容や差分、リポジトリのファイルも全体の接続先に送ることを選択前から明示する。ハーネスや端末側の設定は書き換えない。
- 保存が始まったら関連する3欄を止める。完了時の照合と失敗からの復帰は `features/project-settings.md` に従う。操作例は `pc-settings--provider-picker`、`pc-settings--cloud`、`pc-settings--cloud-project`、`pc-settings--fireworks`、`pc-settings--fireworks-no-key`、`pc-settings--fireworks-no-key-picker`。

### 全体の設定からプロジェクトの値を求める

「組」はエージェントと実効接続先の組み合わせを指す。全体とプロジェクトから次の順で決める。null はプロジェクトでの個別指定なしを表す。

| 項目 | 条件 (項目ごとに上から先に合う行) | 使う値 |
| --- | --- | --- |
| エージェント | 個別指定あり | そのエージェント |
| エージェント | 個別指定なし | 全体のエージェント |
| 接続先 | Codex | null。継承元の Claude 用の接続先は使わない |
| 接続先 | Claude Code で個別指定あり | その接続先 |
| 接続先 | Claude Code で個別指定なし | 全体が Claude Code ならその接続先、ほかはデフォルト |
| モデル | 個別指定があり、指定時の接続先と今の実効接続先が同じ | そのモデル |
| モデル | 上記以外で全体と同じ組 | 全体のモデル。未指定ならその接続先の既定 |
| モデル | 上記以外で全体と違う組 | その接続先の既定 |

- 実効値は `src/shared/agent.ts` で読み出しのたびに求める。全体の変更ではプロジェクトの行を書き換えない。個別モデルには選んだ時の接続先も記録し、全体を替えて組が合わなくなれば使わない。組が戻れば再び適用する。
- 接続先を個別に変更すると、直前のモデルを外す。Ollama Cloud と Fireworks なら、その接続先で利用可能な既定の ID を保存し、デフォルトなら個別モデルを未指定にする。プロジェクトで「全体の設定と同じ」を選んだ欄は null に戻す。
- 「すべてのプロジェクトで全体の設定を使う」は解除済みを除く全プロジェクトの個別指定とモデルの接続先を確認後にまとめて消す。既存会話を変更しない。

### エージェントとモデルの選び方

| 呼び出し | エージェントと接続先 | モデル |
| --- | --- | --- |
| 新しい会話 | プロジェクトの実効値を写す | 個別指定なし |
| CLI 履歴から分岐 | 元のエージェント。Claude はデフォルトで始める | 個別指定なし |
| ストックの質問 | 親の現在の組を写す | 親の個別指定も写す。以後は親を変更しても追従しない |
| 実行を開く・再開する | 会話に保存した組 | 会話の個別指定を優先。なければプロジェクトと同じ組ならその実効モデル、違えば接続先の既定 |
| 題名、概要・定期レポート、タスク分類 | 対象会話の組 | Ollama Cloud と Fireworks は会話の実効モデル。Codex は小さいモデル。Claude Code は指定せず、`~/.claude/settings.json` に従う |
| 教訓の抽出、集約、改善案の AI のセッション (組分け・差分の作成・コメントへの返信・失敗を AI と直す会話・当て直し・基準の見直し)、反映前の差分検査 | 呼び出すごとに全体の組を読む | Ollama Cloud と Fireworks は全体の実効モデル。Codex は抽出に中くらい、残りに大きいモデル。Claude Code は指定せず、`~/.claude/settings.json` に従う |
| モデル・スキルの一覧 | 選んだ組。候補の取得で推論を始めない | スキル取得時はその組のモデルを使う |

全体やプロジェクトの値を変更しても実行中の会話は止めない。モデルを継承する会話は次に実行を開くときに読み直す。会話の個別指定は設定変更やプロセスの再起動で失わない。

タスク分類は接続先が違う会話を同じ要求に入れない。Ollama Cloud ではモデルごとにも分ける。送信直前に対象会話の組と指定を確認し、古い処理は破棄する。すでに送信済みの呼び出しの利用量には開始時の組を使う。

**小さいモデル**:

| エージェント | モデル | effort |
| --- | --- | --- |
| Claude Code のデフォルト | 指定しない (`~/.claude/settings.json` の `model` に従う) | 指定しない (`~/.claude/settings.json` の `effortLevel` に従う) |
| `codex` | モデルの一覧で既定 (`isDefault`) のモデル。既定のモデルが無ければ、モデルを渡さずに Codex の既定で呼ぶ | そのモデルの `supportedReasoningEfforts` の先頭の値 (低い順に並ぶ)。既定のモデルが無ければ effort も渡さない |

決定: Codex の小さいモデルは、モデルの一覧の既定のモデルを、最も低い effort で使う
理由: Codex のモデルの名前は版とアカウントで変わり、決まった名前で指すと動かなくなる。既定のモデルは必ず一覧にある
採らなかった案: モデルの名前をアプリに書く (モデルが一覧から消えると、題名の要約が止まる)。設定の画面に小さいモデルの行を足す (行が増え、開発者が選ぶ手間が増える)

**中くらいのモデルと大きいモデル**:

| エージェント | 中くらいのモデル | 大きいモデル |
| --- | --- | --- |
| Claude Code のデフォルト | 指定しない (`~/.claude/settings.json` の `model` と `effortLevel` に従う) | 同じ |
| `codex` | モデルの一覧で既定のモデルと、その `supportedReasoningEfforts` の中央の値 (数が偶数なら低い方)。既定のモデルが無ければ、モデルも effort も渡さない | 既定のモデルと、`supportedReasoningEfforts` の最後の値 (最も高い)。既定のモデルが無ければ、モデルも effort も渡さない |

決定: Claude Code の既定の接続では、単発の呼び出しにモデルと effort を渡さず、`~/.claude/settings.json` の `model` と `effortLevel` に従う
理由: Claude Code のモデルと考える深さは端末の設定で決めるものであり、アプリが固定のモデル名を渡すと端末の設定と食い違う。Ollama Cloud と Fireworks は接続先のモデルを選ぶ必要があるので、選んだモデルと effort を渡す
採らなかった案: アプリで小さい・中くらい・大きいのモデル名を固定する (端末の設定を変えても単発の呼び出しだけ古いモデルのままになる)。設定の画面に単発の呼び出しのモデルを足す (行が増え、端末の設定と同じものを 2 か所で決めることになる)

Ollama Cloud と Fireworks の effort は、実行の種類ごとに「Claude Code から Ollama Cloud に接続する」で決める。

### 改善案の AI のセッション

改善案の AI の呼び出しは、読み取りと検索のツールだけを渡すセッションで行う (`features/improvements.md`「改善案の AI のセッション」)。エージェントごとの開き方は次のとおりである。

| 項目 | Claude Code | Codex |
| --- | --- | --- |
| ツール | `tools` に `Read`・`Grep`・`Glob` だけを渡す | 読み取り専用のサンドボックスで、読み取りのコマンドを実行できる |
| 許可 | `permissionMode: "bypassPermissions"` と `allowDangerouslySkipPermissions: true`。許可の確認は出さず、`canUseTool` は通常は呼ばれない (設定の ask ルールでは呼ばれることがあり、そのときは `onPermission` が断る) | `approvalPolicy: "never"`、`sandbox: "read-only"`。確認は出さず、書き込みはサンドボックスが断る |
| 設定 | 「デフォルト」では `settingSources: ["user"]` (モデルと effort はユーザーの設定に従う)、Ollama Cloud と Fireworks では `settingSources: []`。`resolveSettings` で見つけた有効なプラグインを `settings.enabledPlugins` ですべて偽にして止め、`settings.disableAllHooks` を真にして設定ファイルとプラグインのフックを止める (`options.hooks` で渡す下のフックは動く)。`strictMcpConfig` を真にして、ユーザーの設定の MCP サーバーを読み込まない (`features/runtime.md`「Claude Code の実行でタイムラインを渡す」) | プロジェクトの文書、スキル、プラグイン、メモリー、フック、アプリのツール、サブエージェント、画像の生成、ゴール、コンピュータの操作、ブラウザの操作を読ませない・無効にする。ウェブ検索を無効にし、`features.default_mode_request_user_input` を偽にして質問を受け取らない |
| モデルと effort | 「デフォルト」ではモデルも `OpenParams.effort` も渡さず、`~/.claude/settings.json` に従う。Ollama Cloud と Fireworks では全体の設定で選んだモデルを渡し、`OpenParams.effort` (`max`) を `options.effort` に写す | 呼び出し元は `OpenParams.effort` を渡さない。アダプターが既定のモデルを `thread/start` と `thread/resume` に渡し、`model/list` の `supportedReasoningEfforts` の最後の値を `turn/start` の `effort` に渡す |
| 読み取りの範囲 | `options.hooks.PreToolUse` のフックで、`Read` の `file_path` と `Grep`・`Glob` の `path` (省略時は `cwd`) をシンボリックリンクを解決した実際のパスにし、`roots` の外なら `permissionDecision: "deny"` と `permissionDecisionReason` を返す。`Grep`・`Glob` の `pattern` が絶対パスか `..` を含むときも断る (`bypassPermissions` では `canUseTool` が通常は呼ばれないため)。確かめ方は `features/runtime.md`「改善案の AI のセッションで読めるパスを確かめる」 | 作業場所の外を読むコマンドを禁じる指定が無いため断れない。作業場所を `cwd` にし、指示でも渡した作業場所 (作業ディレクトリと追加のディレクトリ) の中だけを読むよう伝える |
| セッション ID | 新しいときにランナーが作った UUID を `sessionId` に渡す | `thread/start` の応答で届くスレッドの ID を使う |
| 再開 | `resume: true` と保存した `sessionId` で開く | `thread/resume` に保存した `sessionId` で開く |
| その他 | `cleanupPeriodDays: 36500` を渡す。ハーネスのプラグイン、アプリのツール、タイムラインは渡さない。起動後に `mcpServerStatus()` で MCP サーバーが無いことを確かめ、あれば指示を送る前に閉じて失敗にする | ハーネスのスキル、アプリのツール、動的なツールは渡さない。`config` で `projects.<cwd>.trust_level` を `trusted` にする |

- Codex の設定は、「Codex の実行」の 1 回きりの呼び出しの設定から、シェルとコマンド実行のツール (`shell_tool`・`unified_exec`) を有効にしたままにしたものを使う。無効にする機能と設定は上の表の「設定」に従う

### Claude Code から Ollama Cloud に接続する

ランナーが [Ollama Cloud の直結手順](https://docs.ollama.com/integrations/claude-code#connect-directly-to-ollamas-cloud) に従い、Claude Agent SDK の実行ごとに接続先を指定する。Ollama のローカルサーバーや中継プロキシを必要としない。

1. ランナーの環境変数 `OLLAMA_API_KEY` が未設定か空なら処理を始めない。設定画面では Ollama Cloud を選べないようにし、「Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY を設定して再起動してください。」と表示する。保存済みの値は残し、デフォルトへの変更は妨げない。
2. Claude Code の実行用に環境を複製し、別の認証、接続先、クラウドの選択、モデルや effort を指定する環境変数を引き継がない。親の環境、設定ファイル、Codex と他の会話には書き込まない。選択モデルは `options.model` に渡す。
3. 次の表の値をその実行の `options.env` に渡す。子プロセスの起動処理で失わない。設定ファイルの読み込み自体は止めず、指示、許可、スキル、MCP とハーネスを保つ。単発生成は従来どおりツールを渡さない。
4. 失敗は対象の会話か単発処理だけに返す。認証、モデル名、ツール非対応や時間切れを区別し、キーや上流の応答本文を表示しない。Claude Code が API エラーの本文を assistant メッセージとして流しても、会話には表示せず、接続先ごとの失敗の文に置き換える。デフォルトや別モデルへの自動切り替えは行わない。

| 実行専用の変数 | 値 |
| --- | --- |
| `ANTHROPIC_BASE_URL` | `https://ollama.com` |
| `ANTHROPIC_AUTH_TOKEN` | `OLLAMA_API_KEY` の値。Bearer 認証だけに使う |
| `ANTHROPIC_API_KEY` | 空文字。Anthropic のキーを送らない |
| `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` | `1`。[Claude Code の接続設定](https://code.claude.com/docs/en/env-vars)による上書きを防ぐ |
| `CLAUDE_CODE_NO_MODEL_FALLBACK` | `1`。Claude Code のモデルの自動切り替えを止める |
| `ANTHROPIC_DEFAULT_OPUS_MODEL`、`ANTHROPIC_DEFAULT_SONNET_MODEL`、`ANTHROPIC_DEFAULT_HAIKU_MODEL`、`CLAUDE_CODE_SUBAGENT_MODEL` | 選んだモデル。子や補助呼び出しが Claude 用の別名を送らないようにする |
| `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` | `1`。[子のモデルの固定](https://code.claude.com/docs/en/sub-agents)を有効にし、子の定義や起動時のモデル指定よりも選択モデルを優先する |

`OLLAMA_API_KEY` 自体は子の環境に複製しない。キーをコマンド引数、API 応答、DB、ログ、エラー、テスト証跡に書かない。個人の dsh 設定からキーを読み出さない。アプリの設定に秘密の入力欄は作らない。

会話、再開、分岐後の実行、補完、単発生成、改善案の AI のセッションのすべてで同じ接続規則を使う。Ollama Cloud の単発生成では役割別の Claude モデル名を指定しない。利用量は実行時のプロバイダーとモデルごとに記録する。Ollama Cloud の実行では Anthropic の利用枠を表示・更新しない。

Ollama Cloud での実行の effort は、実行の種類ごとに次の値を使う。

| 実行 | effort |
| --- | --- |
| 会話 (新規・再開・分岐後の実行、取り消し後の作り直し) | `max` |
| 改善案の AI のセッション | `max` |
| 題名の単発生成 (`purpose` が `title`) | `medium` |
| 題名以外の単発生成 (教訓の抽出と集約、反映前の差分検査、概要と定期レポート、タスク分類) | `max` |

- Ollama Cloud では、effort を Agent SDK の `options.effort` に渡す。Claude Code の設定の `effortLevel` やモデルの既定より優先する。親の環境にある `CLAUDE_CODE_EFFORT_LEVEL` は子に渡さない
- サブエージェントは、定義や呼び出し元が effort を指定しない限り、同じモデルなら会話の effort を継ぐ ([Claude Code のサブエージェント](https://code.claude.com/docs/en/sub-agents))。Ollama Cloud では子のモデルも選んだモデルに固定する (上の表の「実行専用の変数」)
- ステータス行の effort には、番の終わりのフック (Stop) の入力の `effort.level` が出る (`features/status-line.md`「値の集め方」)。Ollama Cloud のモデルが max を受けないときは、[Ollama の互換仕様](https://docs.ollama.com/api/anthropic-compatibility)に従い、そのモデルの既定の値に解決される。ステータス行はフックの入力をそのまま出す

決定: Ollama Cloud では、会話と改善案の AI のセッションと題名以外の単発生成に effort `max`、題名に `medium` を渡す。
理由: 会話と、改善案や教訓のように判断が要る処理には深く考えさせる。題名は短い応答を速く返す。
採らなかった案: すべての実行を `max` にする (題名の生成が遅くなる)。effort を渡さず Claude Code の設定に任せる (会話は端末の `effortLevel` に従う)。Ollama Cloud の 1 回きりの呼び出しは `settingSources: []` で設定を読まないので `high` で動く

[Anthropic の案内](https://code.claude.com/docs/en/llm-gateway)では非 Claude モデルへの転送はサポート外である。[Ollama の互換仕様](https://docs.ollama.com/api/anthropic-compatibility)に従い、ホスト側の Web 検索や高度なツール制御は前提にしない。

### Claude Code から Fireworks に接続する

ランナーは [Fireworks の Claude Code の手動設定](https://docs.fireworks.ai/nexus/harnesses/claude-code.md#manual-setup-advanced)に従い、Claude Agent SDK の実行ごとに Fireworks の Anthropic 互換の API を指定する。Nexus CLI や中継プロキシは使わない。

実行の準備、キーの扱い、effort は「Claude Code から Ollama Cloud に接続する」と同じで、会話にも単発生成にも改善案の AI のセッションにも同じ規則を使う。違うのは次の 5 点である。

- キーはランナーの環境変数 `FIREWORKS_API_KEY` から読む。未設定か空なら、設定画面に「Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。」と表示する。保存済みの Fireworks で実行しようとした会話や単発処理にも、同じ文を返して処理を始めない
- 実行専用の変数は、次の表の 2 つの値を替え、1 つを足す。ほかの変数は Ollama Cloud と同じ値を渡す。選んだモデルは `deepseek-v4p1-flash-1214-ultrafast` に限る
- モデルの一覧は外部に問い合わせず、固定の 1 件にする (「モデルの一覧」)
- 失敗の文は下の 2 つ目の表を使う。Fireworks には選び直せるモデルが無いので、モデル名とツール非対応の失敗では接続先を替えるよう案内する
- コンテキストの上限と利用枠は `features/status-line.md`「コンテキストの計算」「利用枠の取り方」に従う。Fireworks の利用枠は Nexus のプランの利用量 API から取る

| 実行専用の変数 | 値 |
| --- | --- |
| `ANTHROPIC_BASE_URL` (替える) | `https://api.fireworks.ai/inference` |
| `ANTHROPIC_AUTH_TOKEN` (替える) | `FIREWORKS_API_KEY` の値。Bearer 認証だけに使う |
| `ENABLE_TOOL_SEARCH` (足す) | `true`。Fireworks の手順書は、`ANTHROPIC_BASE_URL` が Anthropic 以外だと Claude Code が MCP のツール検索を止めるとして、この値を指定している。版によっては渡さなくてもツール検索が動く (FEASIBILITY.md「Claude Code の Fireworks 用の接続設定」) が、版が変わっても動くよう手順書どおりに渡す |

アプリのツールの入力の形に、タプル形式の JSON Schema (`items` が配列) を使わない。Fireworks の Anthropic 互換 API は、その形のツールを含む要求を 400 で断るためである。固定長の配列は、`items` を 1 つのスキーマにし、`minItems` と `maxItems` で長さを決める (FEASIBILITY.md「Claude Code の Fireworks 用の接続設定」)。

| 失敗 | 会話や単発処理に返す文 |
| --- | --- |
| キーが無い | Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。 |
| 認証 | Fireworks の認証に失敗しました。ランナーの FIREWORKS_API_KEY を確認してください。 |
| モデル名 | Fireworks のモデル deepseek-v4p1-flash-1214-ultrafast を使えません。別の API プロバイダーを選んでください。 |
| 時間切れ | Fireworks の応答が時間切れになりました。もう一度試してください。 |
| ツール非対応 | Fireworks のモデルはこのツールに対応していません。別の API プロバイダーを選んでください。 |
| そのほか | Fireworks の実行に失敗しました。もう一度試してください。 |

`FIREWORKS_API_KEY` 自体は子の環境に複製しない。端末の画面のシェルにも渡さない (`OLLAMA_API_KEY` と同じ扱い)。

決定: 接続先は `https://api.fireworks.ai/inference` とし、モデルは `deepseek-v4p1-flash-1214-ultrafast` の 1 つに固定する
理由: `nexus.fireworks.ai` はアカウントを管理する Web の画面で、推論の API は `api.fireworks.ai` にある。Fireworks は応答の速さのために使うので、生成の速い ultrafast の版だけを選べるようにする
採らなかった案: Fireworks のモデルのカタログから一覧を作る (短い名前では呼べないモデルがあり、`/` を含む ID を受けるように ID の検査を広げることになる)。Nexus Auto (`auto`) を既定にする (番ごとにモデルが替わり、Anthropic や OpenAI のモデルに振られたときの動きが決まらない)

### 会話の設定

題名は AI の設定と別に保存する。会話の「モデル」は Claude Code を選んだときにだけ表示する。スレッドと変更できない状態では現在値を表示する。PC の会話とスレッドの見出しには、設定を開くボタンも送り先の名前も出さない。見出しの下に送り先の行も置かない。送り先はステータス行のプロバイダーとモデルで分かる。スマホの会話とスレッドの「…」のシートには「会話の設定」を置かず、「状況」のシートに置く。

| 操作 | 画面に起きること |
| --- | --- |
| PC の会話かスレッドで Normal の Space , を押す | 「会話の設定」のダイアログを開く。閉じたら開く前の位置へ戻る |
| スマホで「…」から「状況」を開き、「会話の設定」を押す | 「会話の設定」のシートを開く。閉じると会話に戻る |
| 開く | 題名、エージェント、API プロバイダー、Claude Code のモデルを表示する。PC はキーかマウス、スマホはタップで選ぶ |
| 選択欄を押すか、PC で選択欄にフォーカスがあるときに Enter を押す | 候補の一覧を開く。今の値の候補に「✓」を付け、選べない候補も選べない見た目で並べる |
| 候補を選ぶ | その値に替わり、候補の一覧を閉じる。フォーカスを選択欄に戻す |
| Claude Code を選ぶ | 同じエージェントを選び直す場合は保存した組とモデルに戻す。Codex から替える場合はプロジェクトが Claude Code ならその組、ほかはデフォルトで始める |
| 接続先を選ぶ | モデル候補を入れ替え、Ollama Cloud なら `deepseek-v4.1-flash:1214`、Fireworks なら `deepseek-v4p1-flash-1214-ultrafast` を選ぶ。配信終了時は「モデルの一覧」に従う。デフォルトに替えたときは個別指定なしとする |
| モデルを選ぶ | この会話にだけ適用する。「プロジェクトに従う」には実効値を添える。組が違うなら「接続先の既定」とその値を示す。いずれも選ぶと個別指定を解除する |
| Claude Code の接続先だけ、または接続先とモデルを変更 | 「次の指示と一緒に、これまでの発言やツールの結果も Ollama Cloud に送ります。」のように送信先を明示する。モデルだけなら送信先の変更案内は出さない |
| Codex を選ぶ | 接続先は OpenAI と表示し、モデルの個別指定を外す |
| 別のエージェントを選ぶ | 「次の指示から、選んだエージェントを使います。会話の履歴と作業場所は残ります。あなたと AI の直近の発言を、テキストで合計 24,000 文字まで自動で引き継ぎます。新しい AI は必要に応じて、この会話の古い発言も検索できます。」を出す。引き継ぐ発言がある場合の案内は「切り替え先へ渡す発言」に従う |
| 「切り替える」を押す | 変更があるときだけ押せる。3項目をまとめて保存し、完了まで再操作を止める。成功後に区切りと現在値を出す。確定前に閉じると変更を捨てる |
| 保存に失敗する | ダイアログが開いているときはメニューに理由を出し、現在の値と変更できるかどうかを読み直す。もう一度操作できる状態に戻す |
| ほかの端末から切り替わる | 最新のエージェントと選べる状態を表示し、変更前の画面で選んでいた値は取り消す。書きかけは保つ |

#### PC のキー操作

PC のダイアログでは、Vim と同じ j / k と Enter・Esc でマウスを使わずに操作できる。キーは固定で、キーの割り当ての設定では変えない。キーは PC のダイアログだけで受け、スマホのシートでは受けない (BR-079)。

操作先は、フォームの操作できる部品 (ボタンと選択欄) である。j / k (↓ / ↑) の移動先は、変える、エージェント、API プロバイダー、モデル、切り替える を表示順に並べたものである。Tab / Shift+Tab は、これに題名の欄と見出しの「閉じる」を加えた表示順 (閉じる、題名の欄、変える、エージェント、API プロバイダー、モデル、切り替える) に移る。変更できない状態では選択欄が表示だけになるので j / k と Tab の移動先から外し、無効な操作先は飛ばす。キーを押したときに何が起きるかは、フォーカスのある場所と候補の一覧が開いているかで決まる。

| 状態 | キー | 画面に起きること |
| --- | --- | --- |
| IME の変換中 | すべて | IME に渡す。確定の Enter や取消の Esc で、題名を保存したり、候補の一覧やダイアログを閉じたりしない |
| 題名の欄 | j / k / h / l、Enter、Space | 欄の文字として入る。Enter は題名を保存する |
| 題名の欄 | Esc、Ctrl+[ | ダイアログを閉じ、開く前の位置へ戻る |
| 題名の欄 | Tab / Shift+Tab | 次の / 前の移動先へ移る |
| 見出しの「閉じる」 | Enter | ダイアログを閉じ、開く前の位置へ戻る |
| 見出しの「閉じる」 | Esc、Ctrl+[ | ダイアログを閉じ、開く前の位置へ戻る |
| 見出しの「閉じる」 | j / k、↓ / ↑ | j で j / k の移動先の先頭、k で末尾の移動先へ移る |
| 見出しの「閉じる」 | Tab / Shift+Tab | 次の / 前の移動先へ移る |
| 見出しの「閉じる」 | Space・h / l・上のほかのキー | 何もしない |
| 候補の一覧が開いている | j / k、↓ / ↑ | 次の / 前の選べる候補へフォーカスを移す。端で止まり、選べない候補は飛ばす |
| 候補の一覧が開いている | Enter | フォーカスのある候補の値に替えて一覧を閉じ、選択欄にフォーカスを戻す |
| 候補の一覧が開いている | Esc、Ctrl+[ | 値を変えずに一覧を閉じ、選択欄にフォーカスを戻す |
| 候補の一覧が開いている | Tab / Shift+Tab | 値を変えずに一覧を閉じ、次の / 前の移動先へ移る |
| 候補の一覧が開いている | 選択欄をもう一度押す | 値を変えずに一覧を閉じる |
| 候補の一覧が開いている | 一覧と選択欄の外を押す | 値を変えずに一覧を閉じ、押した先の操作をする |
| 候補の一覧が開いている | 上のほかのキー | 何もしない |
| 操作先 (ボタン・選択欄) | j / k、↓ / ↑ | j / k の移動先のうち、表示順で次の / 前の操作できる操作先へフォーカスを移す。端で止まり、無効な操作先は飛ばす |
| 操作先 | Enter | 選択欄なら候補の一覧を開く。ボタンならその操作を実行する |
| 操作先 | Esc、Ctrl+[ | ダイアログを閉じ、開く前の位置へ戻る |
| 操作先 | Tab / Shift+Tab | Tab の移動先のうち、次の / 前の移動先へ移る。端からは反対の端へ回る |
| 操作先 | Space・h / l・上のほかのキー | 何もしない |
| どの移動先にもフォーカスが無いとき (開いた直後、保存中にフォーカスが外れたあとなど) | j / k、↓ / ↑ | j で j / k の移動先の先頭、k で末尾の移動先へ移る |
| どの移動先にもフォーカスが無いとき | Tab / Shift+Tab | Tab で Tab の移動先の先頭 (閉じる)、Shift+Tab で末尾の移動先へ移る |

- 題名の欄にフォーカスがあるあいだは、上の表のとおり j / k を文字として受け、移動のキーにしない。変換中はさらにすべてのキーを IME に渡す
- 選択欄の値を Ctrl+a / Ctrl+x や h / l で直接切り替える操作は作らない。値は Enter で候補の一覧を開いて選ぶ
- キーで移った操作先には、設定画面と同じ強調色の輪郭 (2px、2px 離す。枠の太さは変えず、並びを動かさない) を出す。候補の一覧では、フォーカスのある候補に薄い強調色の地を出し、今の値の候補は「✓」と強調色の太字で示す
- 候補の一覧を開いたときは、今の値の候補にフォーカスを置く。今の値が選べない候補なら、先頭の選べる候補に置く。選べる候補が 1 件も無いときは一覧を開かない
- 候補の一覧を開いているあいだに候補や今の値が変わったときは、一覧を開いたまま候補を差し替える。フォーカスのあった候補が選べるならそのまま、無ければ今の値の選べる候補、それも無ければ先頭の選べる候補に移す。選べる候補が無くなったときは選択欄にフォーカスを戻して一覧を閉じる。変更できない状態になったときは選択欄も消えるので、フォーカスを外して一覧を閉じる
- 候補の一覧は、選択欄の下に同じ幅で重ねて出す。候補の行の高さは 44px 以上にし、選べない候補は薄く表示する。一覧の高さは 38vh と 190px の低い方までに抑え、収まらない分は一覧の中でスクロールする。フォーカスを移した候補と選択欄が見える位置まで、ダイアログをスクロールする。候補の一覧の枠・影・「✓」と強調色は、設定画面の単一選択の欄に揃える
- 候補の一覧は、候補を選ぶか、Esc・Tab・選択欄をもう一度押す・一覧と選択欄の外を押すか、ダイアログを閉じると閉じる
- 選択欄のボタンは、候補の一覧が開いているかを読み上げに伝える。候補の一覧はメニューとして読み上げ、今の値の候補を選んでいることを伝える (設定画面の単一選択と同じ)
- モデルの候補に「モデルを選んでください」の無効な項目は出さない。既定のモデルが無いときは、欄の下の案内と「切り替える」を押せないことで示す
- 保存中は選択欄と「切り替える」が無効になる。j / k は無効な操作先を飛ばし、フォーカスが無いときは先頭か末尾へ移る。保存中も Esc と「閉じる」でダイアログを閉じられる。閉じたあとに保存が失敗しても、理由は出さない
- 見出しに、キーの案内「j / k 移動」「Enter 決める」「Esc 閉じる」を 12px の muted で出し、キーは等幅で書く。キーの案内は PC だけに出し、ダイアログの幅が 26rem より狭いときは隠す
- スマホでは Vim のキーを使わない (BR-079)。選択欄をタップすると候補の一覧が開き、候補をタップすると選んで閉じる。候補の一覧は高さの上限で一覧の中でスクロールし、選択欄と一覧が見えるようにシートをスクロールする

変更できる条件は上から順に当てる。メニューは、変更できない理由を設定の項目の下に表示する。

| 会話 | 状態 | 結果 |
| --- | --- | --- |
| スレッド | どれでも | 「この会話ではエージェントを切り替えられません。」 |
| 開発者が始めた会話 | 閉じている、締めくくり中、プロジェクトの登録が解除されている | 「開いている会話で切り替えられます。」。登録が解除された場合は「プロジェクトの登録が解除されています。」 |
| 開発者が始めた会話 | 作業中、質問や許可の回答待ち、裏の作業が残っている | 「AI の作業や回答待ちが終わると切り替えられます。」 |
| 開発者が始めた会話 | 上に当てはまらず、届く前の指示が残っている | 「届く前の指示を送るか取り消すと切り替えられます。」 |
| 開発者が始めた会話 | 上に当てはまらず、入力待ち、停止中、失敗、または利用枠切れ | 変更できる |

PC は `pc-conv--provider-select`、`pc-conv--settings-choice`、スマホは `phone-chat--provider-select`、`phone-chat--settings-choice`。設定の中身は、題名の欄と、区切り線の下に「AI の設定」の見出しを置いたまとまりを、幅によらず 1 列に並べる。中身は最大 32rem の列に収め、幅の広いシートでも中央に置く。項目名は欄の上に置き、エージェント、API プロバイダー、モデルの選択欄は幅いっぱいにする。題名の「変える」は枠だけのボタン、AI の設定の「切り替える」は幅いっぱいの強調色で塗ったボタンにして、保存するまとまりの主従を分ける。長いモデル名は選択欄の下に全体を折り返して示す。枠・欄・ボタンの角丸と余白は UI_SKETCH.html の「デザイン方針」に従う。候補の一覧の枠・影・「✓」と強調色、フォーカスの輪郭は、設定画面の単一選択の欄に揃える。会話の一覧取得中と失敗時の扱いは「モデルの一覧」に従う。回転後もスクロールして確定とキャンセルに届くようにする。

#### 保存と次の実行

1. ランナーは同じ会話の送信・再開・分岐・終了と同じ直列処理の中で会話を読み直す。保存値がすべて同じなら実行には触れず、現在の値を返す。変更時は変更条件と画面が見ていた変更の番号を照合する。
2. 前の実行が残っていれば、切り替えられるか実行に確かめる。問い合わせの終了後は、その実行の番やタスクが動いていないことと、変更条件を同期で検査してから閉じる。出力処理の終了を待ったあとに、変更条件と要求の有効性を再検査する。
3. 1 回のトランザクションで設定を書き、次の表のうち最初に該当する区切りを 1 件だけ保存する。最新の3種類の区切りの最大 `seq` を `agentRevision` とする。区切りがなければ 0 とする。
4. 前の利用枠の自動再開を取り消し、待機中だった再開も直列処理の中で取りやめる。入力待ちに戻し、停止理由と復帰時刻を消す。会話のステータス行の値は設定と同時に更新する。残す値と消す値は `features/status-line.md`「値の集め方」に従う。表示、スキル候補、タイムラインを読み直す。
5. 次の指示を受けて初めて新しい設定で実行を開く。変更だけでは推論を始めない。

| 変わった値 | 区切り | 次の実行 |
| --- | --- | --- |
| エージェント | `agent_changed`。変更前後と新しい接続先・モデル指定 | 実行 ID と実行場所の記録を消し、新しいセッションに「切り替え先へ渡す発言」を添える。元に戻しても同様 |
| 同じ Claude Code の接続先 | `api_provider_changed`。接続先の前後とモデル指定の前後 | 同じセッションを再開する |
| 同じ Claude Code のモデル指定のみ | `model_changed`。モデル指定の前後 | 同じセッションを再開する |
| 変更なし | 作らない | 実行に触れない |

会話 ID、題名、作業場所、発言、画像、指示の書きかけ、ストック、既存スレッドは保つ。未回答の確認や取り消しは次の規則に従う。

- 開いている Codex の実行は、同じプロセスで `thread/backgroundTerminals/list` を最後のページまで読む。裏の端末が残っていれば「Codex の裏で動いているコマンドが終わってから切り替えてください。」と返す。期限内に確認できなければ「Codex の裏の作業を確認できませんでした。」と返す。どちらも 409 とし、実行を閉じない。
- 変更前に出た未回答の選択式の質問と許可の確認は履歴に残し、回答の操作を閉じる。未送信の回答は変更と同時に破棄する。対象があるときは「未回答の質問は履歴に残ります。書きかけの回答は破棄します。」と確定前に案内する。
- 画面サーバーは変更の確定を受け取ると、区切りより前の質問の秘密の下書きをメモリから消す。ランナーへの再接続時は、保存済みの区切りと照合して消す。
- 古い画面から変更前の質問や許可の確認に対する保存・送信が届いたら、区切りと対象の記録の番号を照合して 409 を返す。別の AI への指示には変換しない。
- 変更に先立つ最後の発言の取り消しは、切り替えの時点で締め切る。切り替えたあとに送った最初の発言を取り消すと、切り替えた状態で次の入力を待つ。会話の題名や過去の履歴を消さない。

#### API プロバイダーだけを替える

Claude Code の接続先やモデルだけを替える場合は、実行を閉じても `session_id` と `session_cwd` を保つ。開始前で ID がなければ新規に開く。再開できない場合は失敗を表示し、指示を新しいセッションに自動で送り直さない。

この変更では履歴の引用や、スラッシュコマンドと分岐の制限を追加しない。直前にエージェントも替えてまだ正常終了していない場合は、その変更による引き継ぎと制限が残る。「切り替え先へ渡す発言」の区切りと、以下の分岐待ちは `agent_changed` に限る。

- 異なるエージェントに替えた後の新しいスレッドは、切り替え先で最初の番が正常に終わってから作れる。それまでは、ストックの質問を残し「切り替え先で一度やり取りしてから、質問を送ってください。」を返す。動いている既存のスレッドは、それぞれのセッションで続く。
#### 切り替え先へ渡す発言

ランナーは、引き継ぎと履歴ツール (`features/conversation.md`「AI に渡すツール」) に使う発言を、同じ規則で会話の記録から選ぶ。

- 開発者の指示と会話本文に出る AI の発言のうち、本文があるものを対象にする。指示は `origin` が `developer`、`queued`、`interrupt`、`stock`、`answer_text` の配達済みの発言とする。ストックから送った指示と、ストックと入力欄をまとめて送った発言も含める。
- AI の質問に直接答えた場合は、質問と回答を開発者の 1 発言として扱う。発言番号には回答の記録 (`as_message` が偽の `answer`) の番号を使う。同じ会話で回答より前に出た質問のうち、`request_id` が一致する最後の質問と組み合わせる。対応する質問がなければ、その回答は使わない。
- 質問と回答は `features/runtime.md`「ランナーの再起動」の「Q: … / A: …」の形で並べる。選んだ項目と自由記入の両方があれば「A、B: 補足」のようにまとめる。秘密の回答は「質問と許可の確認」に従って伏せる。
- 停止後などに回答を指示として送る場合 (`as_message` が真) は、配達済みの発言の本文だけを使う。別の指示とまとめたときも、編集や再送をしたときも、実際に届けた文を 1 回だけ含める。預けたままの回答や、届ける前に取り消した回答は含めない。
- 取り消した発言とその番の出力や回答、画像、ツールの入出力、許可への返答、サブエージェントの発言は対象から外す。

決定: ストックから送った指示と、ストックと入力欄をまとめて送った発言も、開発者の指示として履歴と引き継ぎに含める。
理由: 開発者が引用を添えて返した承認や指示も開発者の発言であり、設計の完了の承認の根拠やエージェントの切り替えの引き継ぎから落とさないためである。
採らなかった案: 引用を含むため発言全体を対象から外す (開発者の承認や指示が履歴ツールと設計の完了の承認から落ちる)。

履歴ツールでは、切り替えの有無にかかわらず、会話の最初から最新の発言までを対象にする。切り替えの区切りと次の文字数の上限は、自動で添える引き継ぎにだけ適用する。履歴を取得するたびに対象の発言を選び直すため、取り消し後はその発言番号を指定しても読めない。

決定: 直近の発言は自動で渡し、それより前の発言は AI が必要に応じて取得する。
理由: 長い会話の途中で AI を替えても、開発者が過去の決定を説明し直さずに済むようにする。
採らなかった案: 最初の指示にすべての発言を添える。長い会話では、次の作業に使う文脈の余裕が減り、入力に収まらないこともある。

引き継ぎは、切り替え先で最初の番が正常に終わるまで、届ける指示に添える。ランナーは、最後の区切りより後の通常の番の終了記録を見て、引き継ぎが済んだかを判定する。ここで区切りと呼ぶのは `agent_changed` だけである。API プロバイダーだけの変更 (`api_provider_changed`) は、同じセッションが続くので区切りにしない。スレッドを作れるまでの待ちと、先頭が `/` の指示を断る判定も、同じ区切りで行う。この記録の `input_seq` は `features/runtime.md`「会話の記録の種類」に従う。

- 最新の区切りより前の本文を、新しいものから合計 24,000 Unicode コードポイントまで選ぶ。上限で欠ける発言は末尾を使い、省略を示す。渡すときは発言順に戻し、各発言に話者を添える。AI がそこから前後を読めるように、引用の冒頭に先頭の発言番号 (`conversation_events.seq`) を示す。対象が無ければ通常の最初の指示として届ける。
- AI に渡す入力では、履歴を引用として囲み、今回届ける指示と区別する。アプリの記録や画面には開発者の今回の指示だけを残す。初回の実行や番の開始が失敗した場合も、次の指示や再開に渡す。最初の発言を取り消した場合は、書きかけを送るときに同じ規則で組み立てる。
- 引き継ぐ発言がある状態では、空白を除いた先頭が `/` の指示を 409 `conflict` で断り、書きかけを保つ。切り替え先で最初の番が正常に終わったら、切り替え先のコマンドを通常どおり使える。変更を確定する前と対象となる入力を断るときに「切り替え後の最初のやり取りは、スラッシュコマンド以外の文で送ってください。」と案内する。

### モデルの一覧

会話の設定でも、全体とプロジェクトの設定と同じ取得先・検査規則を使う。会話の設定を開いたときと候補を開き直したときに利用可否を調べる。利用可否の取得中や取得に失敗した場合は、Ollama Cloud と Fireworks への変更を止める。そのあいだに出す文は `features/project-settings.md`「設定の保存」の 1. と同じである。キーがあり候補の読み込みだけに失敗した場合は下記の候補を使える。接続先を替えて元に戻すと保存していたモデルの選択に戻す。

- デフォルトでは Claude Code の既定、`opus`、`sonnet`、`haiku` を選べる。Ollama Cloud と Fireworks のキーや一覧の有無は影響しない。
- Fireworks では、ランナーは一覧を問い合わせない。キーがあるときは `deepseek-v4p1-flash-1214-ultrafast` の 1 件だけを「deepseek-v4p1-flash-1214-ultrafast (既定)」として返す。保存できるのもこの ID だけである。下の 1 分間の保持、8 秒の期限、取得の失敗の扱いは Ollama Cloud だけに当てる
- Ollama Cloud では、ランナーが [公開カタログ](https://ollama.com/api/tags) を認証情報なしで取得する。`models` のうち `capabilities` に `tools` を含む行の `model` を ID とし、同じ ID は先頭だけを残す。空や不正な形式は除く。
- [1214 版の ID](https://ollama.com/library/deepseek-v4.1-flash:1214-cloud) を「deepseek-v4.1-flash:1214 (既定)」として先頭に置き、残りは取得順とする。入力値は1〜100文字の英数字、`.`、`_`、`:`、`-` に限る。
- クラウドは同時の問い合わせをまとめ、成功結果を1分間だけ保つ。8秒の期限、通信失敗、壊れた応答の場合はエラーを表示する。開き直すと再取得する。候補に残すのは既定の1214版と、その接続先の保存済みモデルだけとし、失敗を理由に他の任意の ID は受け付けない。
- 正常な一覧から消えた保存値は表示を残し、新しい選択には使えない旨を添える。既定の1214版が無いときは別モデルを自動選択せず、`features/project-settings.md`「既定が配信されていない場合」に従う。正常な空配列もこれに含める。既存の指定で実行できない場合はエラーと再選択の案内を出す。
- Codex は `Codex の既定` と `model/list` の一覧を使う。次の規則は Codex に限る。

- ランナーが一覧を取り、10 分のあいだメモリに覚える。取るたびに、指示を送らない app-server を起動し、`initialize` と `model/list` (`nextCursor` が null になるまで続けて読む) のあと閉じる。8 秒で読み終わらなければ失敗にする。画面のサーバーとランナーのあいだの応答待ち (10 秒) より前に、失敗を返すためである
- 画面のサーバーは、ランナーの `GET /agents/:agent/models` で一覧を読む (DESIGN.md「API 一覧」の `GET /api/agents/:agent/models`)
- 一覧を取れないときは、選択肢を `Codex の既定` と、いま保存している値だけにし、選択肢の下に「Codex のモデルの一覧を読めませんでした: <理由>」を出す

### Codex の実行

ランナーは、Codex の会話の実行 (`AgentSession`) ごとに、`codex app-server` のプロセスを 1 つ起動する。1 回きりの呼び出し、一覧だけを取る呼び出し、モデルの一覧、分岐も、それぞれ短い間だけ動くプロセスを起動する。

決定: Codex の会話の実行ごとに、app-server のプロセスを 1 つ起動する
理由: 子プロセスを PID で止める後始末を、Claude Code の会話と同じ作りにできる。1 つのプロセスが落ちても、ほかの会話は止まらない
採らなかった案: 1 つの app-server に、すべての会話のスレッドを載せる (1 つのプロセスで複数のスレッドを同時に動かせるが、プロセスが落ちると、すべての会話が止まる)

**起動と初期化**:

- 依存の `@openai/codex` が入れるプラットフォームのバイナリを、`app-server` の引数で直接起動する。起動を中継する node のプロセスを挟まない。PID で止めるためである
- 起動した PID は、Claude Code の子プロセスと同じく `runner/children` に書く。ランナーの再起動のときの止め方は `features/runtime.md`「ランナーの再起動」に従う
- 起動したら `initialize` (`clientInfo` の `name` は `mantra`、`title` は `Mantra`、`capabilities.experimentalApi` は真) を送り、応答のあと `initialized` を知らせる。アプリのツールと、バックグラウンドの端末の一覧と停止に、実験扱いの口を使うためである
- 1 行 1 件の JSON を読み、要求 (`id` と `method` を持つ)、応答 (`id` だけ)、知らせ (`method` だけ) に分ける。知らない知らせは読み飛ばす。読めない行は `warn` のログに残して読み飛ばす
- 起動の順は、`initialize` → `initialized` → (ハーネスがあれば) `skills/extraRoots/set` → `thread/start` か `thread/resume` である。ここまでは前の要求の応答を待ってから次を送る。それより後の要求 (`turn/start`、`turn/interrupt`、利用量の問い合わせなど) は、ほかの要求の応答を待たずに送る。停止を、時間のかかる問い合わせの後ろで待たせないためである
- 同じ `id` の応答が 2 回届いたら、2 回目を読み飛ばす。知らない `id` の応答も読み飛ばす
- プロセスが番の途中で終わったとき (標準出力が閉じる、終了コードを受ける) は、待っている要求をすべて失敗で解き、保留している質問と許可の確認を断る。番が動いていれば `turn_end` (`subtype` は `error_during_execution`) を出し、実行の出力を終える。`assistant_error` は出さない (出すと止まった理由が `api_error` になる)。app-server の標準エラーの最後の行は、`warn` のログに残す。ランナーは会話を `failed` (`error`) にする

**スレッドの設定**: 会話の実行を開くときと再開するときに、毎回同じものを渡す。

| 項目 | 値 |
| --- | --- |
| `cwd` | 会話の `cwd` |
| `model` | 「エージェントとモデルの選び方」の表のモデル。null なら渡さない |
| `approvalPolicy`、`sandbox` | 下の「許可の扱い」の表 |
| `developerInstructions` | 追加の指示 (`OpenParams.appendSystemPrompt`) のツール名を Codex 用に置き換えたもの (下の「アプリのツール」)。組み込みの指示は置き換えない |
| `dynamicTools` | 計画、履歴、設計の完了、新しい会話の作成のツールを除くアプリのツール (下の「アプリのツール」)。新しいスレッドを作るときだけ渡す。分岐したスレッドと再開したスレッドは、作ったときのツールを引き継ぐ |
| `config.projects.<cwd>.trust_level` | `trusted` |
| `config.features.default_mode_request_user_input` | 真 (下の「質問と許可の確認」) |

- `config.projects` を渡すのは、Codex が書き込みのできる実行を始めたディレクトリを、ユーザーの `~/.codex/config.toml` に書き足すのを止めるためである。worktree を作るたびに設定ファイルが育つのを防ぐ
- 再開 (`thread/resume`) には `dynamicTools` を渡さない。動的なツールはスレッドに残り、計画、履歴、設計の完了、新しい会話の作成のツールは実行を開くたびに渡す (DESIGN.md「既知の制約」)

**許可の扱い**:

| プロジェクトの許可の扱い | `approvalPolicy` | `sandbox` | 許可の確認が出る操作 |
| --- | --- | --- | --- |
| `bypassPermissions` | `never` | `danger-full-access` | 出ない |
| `acceptEdits` | `untrusted` | `workspace-write` | 信頼済みでないコマンド (例: `touch`、`npm install`)。ファイルの変更は、作業ディレクトリの外でも確認を出さない (下の箇条) |
| `default` | `untrusted` | `read-only` | ファイルの書き込みと、信頼済みでないコマンド |

- `acceptEdits` の会話では、ランナーは `item/fileChange/requestApproval` を開発者に回さず、すぐに `accept` を返す。Claude Code の「編集だけ確認しない」と同じく、ファイルの編集はどこでも確認せず、それ以外の操作で確認を出すためである
- Codex が信頼済みとして扱う読むだけのコマンド (`ls`・`cat` など) は、`acceptEdits` と `default` でも確認を出さない。Claude Code でも、読むだけの操作には確認が出ない

決定: 許可の扱いの 3 つの値を、Codex の承認の方針とサンドボックスの組に写す
理由: 開発者は、エージェントを替えても同じ値を選べ、同じ程度の確認を受ける。Codex には Claude Code と同じ名前の値が無いので、確認が出る操作が最も近い組を選ぶ
採らなかった案: エージェントごとに別の許可の扱いの値を持つ (エージェントを替えるたびに選び直しが要る)

**操作の作り**:

| 操作 | app-server での作り |
| --- | --- |
| 会話の開始 | `thread/start` (上の「スレッドの設定」)。応答の `thread.id` を会話の識別子にし、`init` を出す。`OpenParams.sessionId` は使わない (Codex は識別子を自分で決める)。ランナーは `init` を受けてから `session_id` を保存する (`features/runtime.md`「Agent SDK を包む Port」の会話の開始と同じ) |
| 再開 | `thread/resume` に保存した `session_id` と「スレッドの設定」を渡す |
| 指示の送信 | 番が動いていなければ `turn/start` で、動いていれば `turn/steer` (`expectedTurnId` に動いている番の ID) で、入力を送る。番が動いているあいだに届けるのは、AI が自分で始めた番の途中に届ける指示だけである (`features/runtime.md`「番の始まりの番号」)。開発者が作業中に送った指示は、これまでどおり番の終わりまで預かる (`features/conversation.md`「指示を届ける規則」)。`turn/steer` が「番が動いていない」で断られたら `turn/start` で送り直す。画像は `{ type: "image", url: "data:<mediaType>;base64,<データ>" }` にする。文にあるアプリのツール名は「アプリのツール」に従って置き換える。記録に保存する文は保つ |
| スキルの呼び出し | 送る文の先頭が `/<スキルの名前>` で、その名前がスキルの一覧にあれば、`/` を `$` に替えて送る。Codex は `$<スキルの名前>` でスキルの本文を読み込む |
| 発言の始まりの知らせ | `uuid` を付けて送った発言のうち、`turn/start` で送ったものは、応答で番の ID を受けたら `prompt_started` (`uuid` と番の ID) を出す。`turn/steer` で送った発言は取り消せない発言にするので、出さない |
| 停止 | 動いている番に `turn/interrupt`。動いているサブエージェントのスレッドの番にも `turn/interrupt` を呼ぶ (下の「サブエージェント」)。続けて、残ったバックグラウンドの端末 (`thread/backgroundTerminals/list`) ごとに `thread/backgroundTerminals/terminate` を呼ぶ |
| バックグラウンドのタスクだけを止める | 動いているサブエージェントのスレッドの番に `turn/interrupt` を呼び、バックグラウンドの端末ごとに `thread/backgroundTerminals/terminate` を呼ぶ。会話のスレッドの番には `turn/interrupt` を呼ばない |
| 発言の手前からの作り直し | `thread/resume` のあと、`thread/turns/list` に `resumeAt.turnId` の番が残っていれば、`thread/revert` (`beforeTurnId` に `resumeAt.turnId`) を呼ぶ。残っていなければ何もしない (作り直し済みである)。`thread/revert` が失敗したら、`initialized()` がその文で失敗を返す。ランナーは、Codex の作り直しの失敗をすべて断られたものとして扱う (`features/runtime.md`「送った発言の取り消し」の 5) |
| 分岐 | `thread/fork` (`threadId` に元の `session_id`、`config.projects.<cwd>.trust_level` に `trusted`) を呼び、分岐先の ID を返す。元のスレッドが無ければ、その文で失敗を返す。使うプロセスは表の下の決まりに従う |
| 質問と許可の確認 | 下の「質問と許可の確認」 |
| アプリのツール | 下の「アプリのツール」 |
| 利用量の問い合わせ | 開いているプロセスに `account/rateLimits/read`。10 秒で返らなければ失敗にする。`available` は応答の `rateLimits` が null でなければ真にする。写し方は「利用枠」 |
| モデルの表示名と思考 | `init` を出す前に `model/list` を読み、スレッドのモデルの `displayName` を表示名にする。読めなければ null にする。思考は null、fast mode は偽にする |
| effort | `thread/start` と `thread/resume` の応答の effort を `effort` の出力にする |
| 一覧だけを取る呼び出し | 短いプロセスで `skills/list` (`cwds` に会話の `cwd`。ハーネスを渡すときは先に「ハーネスの渡し方」の設定をする) を呼び、有効なスキルを `{ name, description }` にする。30 秒で返らなければ失敗にする。指示を送らないので、利用枠を使わない |
| 開いている実行の一覧 | 開いているプロセスで、同じく `skills/list` を呼ぶ |
| 1 回きりの呼び出し | 短いプロセスで、`ephemeral` を真、`sandbox` を `read-only`、`approvalPolicy` を `never`、`baseInstructions` を `CompleteParams.system` に「この呼び出しではツールを使えない。ファイルの読み書きやコマンドの実行を試さず、渡された資料だけから答える」を足したもの、`cwd` をランナーの状態のディレクトリにしたスレッドを作る。`config` で、作業ディレクトリの文書、スキル、フック、プラグイン、メモリー、ツール、ウェブの検索を読ませない。`turn/start` に `prompt` と、`CompleteParams.model` (`small` / `medium` / `large`) に応じたモデルと effort を渡す (本書「エージェントとモデルの選び方」の「小さいモデル」「中くらいのモデルと大きいモデル」)。既定のモデルが無ければ、モデルも effort も渡さない。最後の `agentMessage` の文を返す。トークンは、最後に届いた `thread/tokenUsage/updated` の `total` から返す。入力は `inputTokens` から `cachedInputTokens` を引いた値、キャッシュの読み取りは `cachedInputTokens`、キャッシュの作成は `cacheWriteInputTokens` (無ければ 0)、出力は `outputTokens` である。`model` は応答で確認した実際のモデル ID を返す。分からなければ null にする。終了理由 (`Completion.finishReason`) は、Codex の応答からは長さで切れたかを判別できないので null を返す |
| 1 回きりの呼び出しで同じスレッド・同じ番の `error` を受けたとき | `willRetry` が真なら、それまでの回答と途中の発言の ID を破棄する。再試行後の最後の発言が完了し、番が正常に終わったときだけその本文を返す。新しい回答を読めなければ失敗とする。`willRetry` が偽なら、その後に番の正常終了の知らせが届いても失敗として扱う |
| 1 回きりの呼び出しの中断 | `CompleteParams.signal` が中断されたら、そのプロセスを止めて失敗を返す |
| 閉じる | バックグラウンドの端末ごとに `thread/backgroundTerminals/terminate` を呼ぶ (5 秒で打ち切る)。続けて標準入力を閉じ、プロセスに SIGTERM を送る。5 秒たっても残れば SIGKILL を送る |

- CLI 履歴を引き継いだ会話から質問のスレッドを作るときは、分岐専用の App Server を起動し、プロセスが終わってから分岐先の ID を返す。分岐を作ったプロセスが書き込み権を持っている間は、別のプロセスで分岐先を再開できないためである。
- ほかの会話を分岐するときは、元の会話の実行が開いていればそのプロセスを使う。開いていなければ分岐専用のプロセスを使う。
- 教訓の抽出と集約、ハーネスの差分の検査では、資料に含まれるアプリのツール名を変換せず、原文のまま渡す
- 1 回きりの呼び出しの `cwd` を Git の外にするのは、Codex がそのディレクトリを信頼済みとして設定ファイルに書き足さないようにするためである。読み取りだけのサンドボックスでも、この書き足しは起きない
- 1 回きりの呼び出しで読ませない項目の名前は、FEASIBILITY.md「PoC 結果 > codex-app-server」の 1 回きりの呼び出しの設定に従う

**質問と許可の確認**:

| app-server の要求 | ランナーが呼ぶもの | 返すもの |
| --- | --- | --- |
| `item/tool/requestUserInput` | `onQuestion`。質問ごとに `question`・`header`・`options` (`label`・`description`) を写し、`multi_select` は偽にする。`options` が null の質問は、選択肢を空の配列にし、文章の回答だけを受ける。`isSecret` が真の質問の回答は、記録に `(秘密の回答)` と書き、本文を残さない | 質問の位置ごとの回答を、対応する質問の `id` ごとの `{ answers: [<回答>] }` に直して返す。`onQuestion` が断ったら JSON-RPC のエラーで返す |
| `item/commandExecution/requestApproval` | `onPermission` (`toolName` は `Bash`、`input` は `{ command, cwd }`、`reason` は要求の `reason`) | 許可なら `accept`、拒否なら `decline` |
| `item/fileChange/requestApproval` | 許可の扱いが `acceptEdits` なら呼ばずに `accept` を返す。ほかは `onPermission` (`toolName` は `Edit`、`input` は要求の項目の変更の一覧、`reason` は要求の `reason`、`blockedPath` は `grantRoot`) | 同上 |
| `item/permissions/requestApproval` | `onPermission` (`toolName` は `Permissions`、`input` は要求のまま) | 許可なら、要求の `permissions` をそのまま `scope` を `turn` にして返す。拒否なら、空の `permissions` を `scope` を `turn` にして返す |
| `mcpServer/elicitation/request` で、承認を求めるもの (`_meta.codex_approval_kind` が `mcp_tool_call`) | Mantra のアプリのツールは「アプリのツール」と「Codex で計画のツールを渡す」に従う。他は `onPermission` (`toolName` と `input` を渡す) | 許可なら受け入れ、拒否なら断る |
| ほかの `mcpServer/elicitation/request` | 呼ばない | 断る |

- 要求の `threadId` が会話のスレッドと違えば (サブエージェントのスレッド)、`fromSubagent` を真にする
- 開発者が答えるまで要求への応答を保留する。Codex は応答が届くまで待つ
- 秘密の回答の下書きは、画面のサーバーのメモリだけに置く。会話の記録と、待ちが消えた質問への指示には、秘密の回答を `(秘密の回答)` と書く。ランナーは下書きの版を使って、受付前の保存を検出する (`features/runtime.md`「画面のサーバーからランナーへの操作」)
- Codex には複数を選ぶ質問が無いので、`multi_select` はいつも偽である

**アプリのツール**:

- 計画、履歴、設計の完了、新しい会話の作成のツールは「Codex で計画のツールを渡す」に従う。ほかのアプリのツール (`AppTool`) は、Mantra でスレッドを作るときに `dynamicTools` (`type` は `function`) で渡す。名前は `mantra__<name>`、入力の形は Zod のスキーマを JSON Schema に直したものにする
- app-server の要求 `item/tool/call` を受けたら、名前の `mantra__` を外して `AppTool` を引き、`handler` を `OpenParams.context` で呼ぶ。結果は `{ contentItems: [{ type: "inputText", text }], success: !isError }` で返す
- その会話の種類に渡すツール (`features/conversation.md`「AI に渡すツール」) に無い名前には、`handler` を呼ばずに `success` を偽にして「このツールはこの会話では使えません: <name>」を返す。分岐したスレッドは元の会話のツールを引き継ぎ、スレッドに渡さない報告のツールも AI から見えるためである
- アプリのツールには許可の確認を出さない。動的なツールは、Codex の承認の方針に関係なく呼ばれる
- 会話の記録では、アプリのツールの呼び出しを `mcp__mantra__<name>` の名前で写す (「Codex の出力の写し方」)。会話の画面のツールの行の決まり (`features/conversation.md`) をそのまま使うためである
- アプリのツール名を Codex 用に置き換えるのは、追加の指示と今回届ける指示の中だけにする。計画、履歴、設計の完了、新しい会話の作成のツールは `mcp__mantra_timeline__<名前>` にする。ほかの `mcp__mantra__<名前>` は、登録先に応じて `mantra__<名前>` か `mcp__mantra_import__<名前>` にする
- 自動で添える引用は、今回の指示と分けて扱う。本文を選んだ後でツール名を置き換えると、元の発言と異なる文になり、24,000 文字を超えることもある。引用内のツール名は変換しない。本文に「今回の指示:」と書かれていても、その文字列で境目を判定しない

CLI 履歴から分岐した Codex のセッションを再開するときは、計画、履歴、設計の完了、新しい会話の作成のツールを除くアプリのツールを MCP サーバー `mantra_import` に登録する。そのセッションから分岐したスレッドでも同じ中継を使う。動的なツールを追加できるのは新規のスレッドだけである。

- 登録先は会話の `codex_import_tools` で決める。Codex の引き継ぎを確定するときに真にし、その会話からスレッドを分岐するときも値を写す。エージェントを切り替えて別のセッションを始めるときは偽にする。
- MCP の中継・トークン・会話の照合は「Codex で計画のツールを渡す」と同じ方式を使う。その会話の種類に渡すアプリのツールだけを公開し、呼び出し時にも同じ条件を確かめる。
- AI からは `mcp__mantra_import__<名前>` で見える。対応を確かめた呼び出しの記録と結果は、通常のアプリのツールと同じ `mcp__mantra__<名前>` の名前を使う。許可の確認を省く条件は、ランナーが登録したこのサーバーの、会話で使えるツールに限る。

決定: Mantra で始めた Codex のスレッドには、計画、履歴、設計の完了、新しい会話の作成を除くアプリのツールを `mantra__<name>` の名前で渡す。CLI 履歴から分岐したスレッドでは中継を使う。AI に送る文の中の名前は、使う登録先に合わせる
理由: Codex は `mcp__` で始まるツールの名前を予約している。`mcp__mantra__<name>` の名前では、動的なツールを登録できない (FEASIBILITY.md「PoC 結果 > codex-app-server」)。置き換えは機械的に決まるので、指示の文をエージェントごとに 2 通り持たずに済む
採らなかった案: アプリのツールをすべて MCP サーバーとして渡す (計画、履歴、設計の完了、新しい会話の作成以外のツールも呼び出し先と許可の扱いを変える必要がある)。名前空間 (`namespace` を `mantra`) で渡す (AI から見える名前が確かめられておらず、指示の文の置き換え先が決まらない)

**ハーネスの渡し方**: 渡すものの表は `features/harness.md`「実行に渡すもの」が正本である。Codex の実物は次のとおりに渡す。

`<ハーネスのディレクトリ>` は `<アプリのリポジトリ>/harness` である。

1. プロセスを起動するときに、ハーネスのサブエージェントの定義を設定の上書きで渡す。`<ハーネスのディレクトリ>/codex-agents/<名前>.toml` ごとに、`agents.<名前>.config_file` にそのパスを渡す (`features/harness.md`「Codex 用のサブエージェントの定義」)。端末の `~/.codex/config.toml` が同じ名前で端末用の定義を指していても、上書きが勝つ
2. `initialize` のあと、`skills/extraRoots/set` に `<ハーネスのディレクトリ>` を渡す

- 端末の CLI にはハーネスのプラグインを入れないので、端末用のハーネスのスキルを止める設定は渡さない
- `init` の `plugins` と `pluginErrors` は空にする

Codex CLI 0.178.0 で、Claude Code の形式の `SKILL.md` を置いたディレクトリを `skills/extraRoots/set` に渡すと、`skills/list` にスキルが並んだ。
FEASIBILITY.md「PoC 結果 > codex-harness-runtime-dir」の PoC とは形式が違うが、同じく読めた。

### Codex の出力の写し方

app-server の知らせを、`features/runtime.md`「Agent SDK を包む Port」の `AgentOutput` に写す。ツールの名前と入力は Claude Code の同じ働きのツールに合わせ、会話の画面の表示の決まりをそのまま使う。

写すのは、`threadId` が会話のスレッドの知らせだけである。ほかのスレッド (サブエージェント) の知らせは写さない。ただし、サブエージェントのスレッドの `turn/started` の番の ID だけは覚え、止めるときの `turn/interrupt` に使う。サブエージェントのスレッドの `thread/tokenUsage/updated` だけは、会話の実行が写しの部品の別の口に渡す。渡すのは、起動を写したスレッド (`subagent_started` の `taskId` に当たるスレッド) の知らせである。この口は、スレッドごとに `total` の最後の値だけを覚え、会話のスレッドの `total`・起点・番のトークン数には触れない。そのサブエージェントの `subagent_ended` を出すときに、覚えた値から `tokens` を作って出力に入れる (`features/runtime.md`「サブエージェントの記録」)。`tokens` の 4 つの値は、番の終わりの `usage` と同じ換算で `total` から作り、起点との差は取らない。写しの部品は実行ごとに作るので、覚えた値は実行を閉じると消える。番の ID を知らないサブエージェントは、実行を閉じるときにプロセスと一緒に止まる。サブエージェントの起動と終わりは、会話のスレッドの `collabAgentToolCall` の item から写す。サブエージェントのスレッドの番の終わりを、会話の番の終わりと取り違えないためである。

| 知らせ | 条件 | 出す `AgentOutput` |
| --- | --- | --- |
| `thread/start`・`thread/resume` の応答 | | `init` (`sessionId` はスレッドの ID、`model` はスレッドのモデル) と `effort` |
| `turn/started` | | `message_start` |
| `item/agentMessage/delta` | | `text_delta` |
| `item/completed` | `agentMessage` | `assistant_text` (`uuid` は `<item の id>:text`) |
| `item/started` | `commandExecution` | `tool_use` (`name` は `Bash`、`input` は `{ command }`、`toolUseId` は item の `id`) |
| `item/completed` | `commandExecution` | `tool_result` (`content` は `aggregatedOutput`、`isError` は終了コードが 0 でないか、`status` が `failed`・`declined`) |
| `item/started` | `fileChange` | 変更 1 つごとに `tool_use`。種類が `add` なら `Write` (`{ file_path, content }`。`content` は `diff` の本文)、`update` なら `Edit` (`{ file_path }`。移動 (`move_path`) があれば `new_path` も)、`delete` なら `Delete` (`{ file_path }`)。`toolUseId` は `<item の id>:<変更の順>` |
| `item/completed` | `fileChange` | 変更 1 つごとに `tool_result`。`diff` は、`update` なら変更の unified diff を hunk に分けたもの (`change` は `update`)、`add` なら `change` を `create` にして `content` に `diff` の本文を入れたもの、`delete` なら null にする |
| `item/started`・`item/completed` | `mcpToolCall` | `tool_use` と `tool_result`。`mantra_timeline` と `mantra_import` に登録したアプリのツールは `mcp__mantra__<名前>` とする (「アプリのツール」)。その他は `mcp__<サーバー>__<ツール>` とする |
| `item/started`・`item/completed` | `dynamicToolCall` | `tool_use` と `tool_result` (`name` は `mcp__mantra__<name>`。`mantra__` を外した名前に付ける) |
| `item/started`・`item/completed` | `webSearch` | `tool_use` と `tool_result` (`name` は `WebSearch`、`input` は `{ query }`) |
| `item/started` | `collabAgentToolCall` で、サブエージェントを起動するもの | `tool_use` (`name` は `Agent`、`input` は `{ prompt }`、`toolUseId` は item の `id`) |
| `item/completed` | `collabAgentToolCall` で、サブエージェントを起動するもの | `tool_result` (`content` は起動したスレッドの ID の一覧)。続けて、相手のスレッド (`receiverThreadIds`) ごとに `subagent_started` (`taskId` は相手のスレッドの ID、`toolUseId` は item の `id`、`prompt` は起動の引数、`description` は `prompt` の 1 行目の先頭 40 字、`background` は真)。最後に、動いているサブエージェントの集合の `background_tasks` |
| `item/completed` | `collabAgentToolCall` で、サブエージェントを閉じるか終わりを待つもの | 終わったサブエージェントごとに `subagent_ended` (`status` は `completed`。覚えた `total` があれば `tokens`)。最後に `background_tasks`。同じサブエージェントに 2 回は出さない |
| `item/started`・`item/completed` | `subAgentActivity` で、`kind` が終わりを表すもの | 上と同じ `subagent_ended`。`status` は、`completed` なら `completed`、`interrupted` なら `stopped`、失敗なら `failed`。最後に `background_tasks` |
| `thread/tokenUsage/updated` | | `context_usage` (`tokens` は `last` の `inputTokens`)。`total` は番の利用量のために覚える |
| `error` | `willRetry` が偽 | `assistant_error` |
| `turn/completed` | | 利用枠切れなら先に `rate_limit` (下の「利用枠」)。続けて `turn_end` |
| `account/rateLimits/updated` | | 利用枠の値を替える (下の「利用枠」) |

- `background_tasks` の集合は、起動して終わりを写していないサブエージェントの全部である。各要素は `taskId` が相手のスレッドの ID、`taskType` が `local_agent`、`subagentType` と `parentTaskId` が null、`description` が `subagent_started` と同じ、`ambient` が偽である。数え方は `features/runtime.md`「バックグラウンドのタスクの数」に従う
- `uuid` は、`tool_use` を `<toolUseId>:tool`、`tool_result` を `<toolUseId>:result` にする。1 つの item から複数の記録を出しても、記録の `sdk_uuid` が重ならないようにするためである
- `reasoning` の item と、ほかの知らない item は写さない
- `turn_end` は、`subtype` を番の `status` から決める (`completed` は `success`、`interrupted` は `error_during_execution`、`failed` は `error_during_execution`)。`usage` は、番の終わりまでに受けた最後の `total` から、起点の `total` を引いた差にする。起点は、番の `turn/started` より前に最後に受けた `total` で、どの番の知らせかは問わない (再開した直後は、それまでの累計が前の番の ID で届くため)。起点が無ければ、その番で最初に受けた知らせの `total` から `last` を引いた値を起点にする。入力は `inputTokens` から `cachedInputTokens` を引いた値、キャッシュの読み取りは `cachedInputTokens`、キャッシュの作成は `cacheWriteInputTokens` (無ければ 0)、出力は `outputTokens` である。実際に使ったモデル ID が分からなければ `agent.model` は null にする。`durationMs` は番の `durationMs`、`apiDurationMs` は会話の前の番の終わりの記録の値に番の `durationMs` を足した累計 (前の記録が無ければ番の値) にする。`contextWindows` は `{ <モデル>: modelContextWindow }` にする
- `turn_end` の `terminalReason` は、番の `error.codexErrorInfo` が利用枠切れでない失敗なら `api_error`、それ以外は null にする

**利用枠**:

- 使う値は、`account/rateLimits/read` の応答と `account/rateLimits/updated` の `rateLimits` (Codex の利用枠) だけにする。区分ごとの値 (`rateLimitsByLimitId`) は使わない
- 窓は `windowDurationMins` で見分ける。300 分を 5 時間、10080 分を 7 日の窓として使う。使用率は `usedPercent`、戻る時刻は `resetsAt` (Unix 秒を 1000 倍) から得る。通知に窓、戻る時刻、利用枠切れの区分の欄が無ければ、最後に得た値を使う。完全な照会応答に窓が無ければ、その窓を消す
- `account/rateLimits/updated` を受けて、`status` か戻る時刻が前と変わったら、`rate_limit` を出す (`raw` は受けた `rateLimits`)。`status` は、`rateLimitReachedType` が null でなければ `rejected`、どれかの窓の使用率が 75 以上なら `allowed_warning`、ほかは `allowed` にする。`resetsAt` は使用率がいちばん高い窓の戻る時刻 (Unix 秒)、`rateLimitType`・`utilization`・`overageStatus`・`errorCode` は null にする。`rateLimitType` を null にするのは、Claude Code の窓の値を上書きしないためである。`rateLimitReachedType` がクレジット切れ (`workspace_owner_credits_depleted`・`workspace_member_credits_depleted`) なら、`errorCode` を `credits_required` にする。時刻を待っても戻らないので、自動では再開しない
- 番が `usageLimitExceeded` で失敗したら、`turn_end` の前に `rate_limit` (`status` は `rejected`、`resetsAt` は使用率が 100 の窓の戻る時刻のうち最も早いもの (Unix 秒)、ほかは上と同じ) を出す。`apiKeySpendLimitExceeded`・`projectSpendLimitExceeded`・`organizationSpendLimitExceeded` なら、`errorCode` を `credits_required` にした `rate_limit` を出す。利用枠切れの判定は DESIGN.md「既知の制約」の規則に従い、Claude Code の利用枠のイベントと同じに扱う
- `rateLimitExceeded` は、Codex が自分で再試行する一時の失敗なので、利用枠切れにしない
- 利用枠の値の持ち方と画面への出し方は `features/status-line.md`「利用枠の取り方」に従う。Codex の会話の `rate_limit` は、利用量の画面の利用枠の状態 (`settings` の `usage.rate_limit`) には保存しない。利用量の画面は Codex の利用枠の状態を出さず、Codex のトークン数だけを出す (`features/project-settings.md`「利用量」)

### エージェントごとのタイムラインの扱い

どのエージェントでも、アプリのツールを実行に渡し、呼び出しと結果を共通の会話の記録に写す。ツールなしの 1 回きりの呼び出しで定期レポートを作れる。木の組み立て、催促の判定、報告の時計と保存は共通で持つ (`features/work-monitor.md`「タイムラインの読み方」「計画の催促」「概要と定期レポートの生成」)。

| エージェント | 組み込みの計画ツール | 番の途中の催促 | サブエージェントの計画 |
| --- | --- | --- | --- |
| Claude Code | `disallowedTools` に `TodoWrite`、`TaskCreate`、`TaskUpdate`、`TaskList`、`TaskGet` を渡す | 主の AI の要求の開始とツール終了を検出し、次の要求に補足を渡す | 会話に保存した呼び出しと結果を使う |
| Codex | `update_plan` は残る。追加の指示は mantra のツールを計画と進捗の記録先に指定する | 実行を開くときの指示を使う。現行の出力が知らせるのは番の開始なので、モデルへの要求の回数には使わない | 別スレッドのツールは会話の記録に入らない。会話の AI が mantra のツールを呼んで更新する |
| 今後足すエージェント | 外せる場合は実行の設定で外す。外せない場合は mantra のツールを使う指示を渡す | 主の AI の要求を数え、動いている同じ番へ補足を安全に渡せる場合に対応する。それ以外は実行を開くときの指示を使う | 会話に記録した呼び出しと結果を使う。記録に無ければ会話の AI が更新する |

- 実行中の催促は任意の機能である。対応しない実装は催促の口を公開しない。Codex の `turn/steer` は「Codex の実行」の指示の送信に使い、催促には使わない
- Codex の計画ツールは、既存のスレッドを再開するときも渡せるように「Codex で計画のツールを渡す」の方法で渡す

#### Codex で計画のツールを渡す

決定: Codex では、計画、履歴、設計の完了、新しい会話の作成のツールを各実行で登録する MCP サーバー `mantra_timeline` から使う。
理由: `thread/resume` には動的ツールを追加する欄が無い。この方法なら、既存のスレッドを同じ ID で再開できる。
採らなかった案: 計画、履歴、設計の完了、新しい会話の作成のツールも `thread/start` の `dynamicTools` で渡す。更新前に作ったスレッドではツールを使えない。

1. Codex アダプターは、実行ごとにランナーのメモリに接続用の一時トークンを発行し、呼び出し元の会話に結び付ける
2. 新規・再開の両方で、`config.mcp_servers.mantra_timeline` に stdio の中継を指定する。Node.js で中継専用の入口を実行し、稼働中のランナーの Unix ソケットへ接続する
3. 中継は `initialize`、`tools/list`、`tools/call` を扱う。ツールの定義と実行は Unix ソケット経由でランナーに求める。設定の `required` を真にする。接続に失敗したら、既存の起動失敗の経路で知らせる。再開では `threadId` に会話の既存の ID を使う
4. Unix ソケットの MCP 中継専用の IPC は、トークンに結び付けた会話だけを扱う。台帳には期限を設けず、実行を閉じるときに取り消す。トークンは中継の環境に渡し、会話の記録やログには書かない
5. `mantra_timeline` では `timeline_tasks`、`timeline_read`、`history_search`、`history_read` を公開する。通常の会話にだけ `complete_design`、`create_conversation`、`list_created_conversations` も公開する。これらは許可の確認を省く。主のスレッドの呼び出しは共通名 `mcp__mantra__<名前>` で記録する

- 中継はツールの成否を MCP の応答に入れ、`structuredContent.mantraAccepted` にも真偽を入れる。アダプターは、エラーが無く、`completed` と真の値が揃ったときだけ `tool_result` に成功を記録する。接続や検査に失敗した呼び出しを計画の木に反映させない
- この中継で渡すツールは `dynamicTools` にも `mantra_import` にも登録しない。ほかのアプリのツールの登録と許可は「アプリのツール」に従う
- 候補の取得、分岐だけを行う呼び出し、定期レポートなどの 1 回きりの呼び出しには、このサーバーを渡さない。分岐後の実行を開くときに渡す
- 中継の起動にはランナーと同じ Node.js の絶対パスを使う。開発と本番では、ランナーの入口と同じディレクトリにある `timeline-mcp-relay.mjs` を使う
- 中継は Unix ソケットだけを使う。Codex のユーザー設定を書き換えず、実行の設定だけに中継を入れる
- 外部の契約は、[Codex App Server](https://developers.openai.com/codex/app-server) のスレッド再開と、[Codex の MCP 設定](https://developers.openai.com/codex/mcp) の stdio の項に従う

### 作業の見張りで使えないもの

- サブエージェントのツールの記録: タイムラインへの反映は「エージェントごとのタイムラインの扱い」に従う
- 経過時間: Codex は API の応答を待った時間を知らせないので、Codex の会話の経過時間は、番の始まりから終わりまでの時間 (質問や許可の確認を待った時間を含む) の累計になる
- バックグラウンドの端末: Codex の会話の裏の作業として数えるのは、動いているサブエージェントだけである。番が終わっても残るコマンドの端末は数えず、停止と実行を閉じるときに止める
- 使えないアプリのツール: Codex の会話の AI には、その会話の種類に渡さないアプリのツールも見える。呼ぶと、ランナーが断る (「アプリのツール」)

## API

プロジェクトのタブが読む値 (`GET /api/projects/:id`) のうち、エージェント・API プロバイダー・モデルの形は、`features/project-settings.md`「GET `/api/projects/:id`」に従う。この 3 つは、項目ごとに「全体の設定と同じ」を `null` で返し、あわせて求めた値を返す。

### `PUT /api/conversations/:id/agent`

- 要求は `{ agent, apiProvider, modelOverride, expectedRevision }`。`modelOverride` は選んだモデル ID、個別指定なしなら null。Claude Code は `default`、`ollama-cloud`、`fireworks` のどれかを必ず指定し、Codex では接続先と個別モデルの両方を null にする。画面とランナーの間では `api_provider`、`model_override`、`expected_revision` とする。
- 成功は 200 と `{ agent, apiProvider, modelOverride, agentRevision }`。保存値がすべて同じなら現在の番号を返し、記録は増やさない。
- `GET /api/conversations/:id` には現在の `modelOverride` と実行を開き直したときの `resolvedModel`、個別指定を外したときの `inheritedModel` を含める。どれもモデル ID か null。`inheritsProjectModel` でプロジェクトと組が一致するかを伝える。
- 不正な組、指定不能なモデル、新たに選ぶ接続先のキー不足は 400 `invalid_input`。会話なしは 404、変更不可や変更番号の不一致は 409 `conflict`。ランナーの停止や版の不一致は 503 とし、入力を維持する。
- `GET /api/conversations/:id` の `conversation` に `agentRevision` と `agentSwitchBlocked` を含める。後者に保存済みの状態から分かる変更不可の理由を入れ、理由が無ければ null とする。ランナーは、締めくくりの予約など実行中に分かる条件も保存の直前に照合する。
- 保存済みの状態で変更できる場合は、`GET /api/conversations/:id` の応答に `agentSwitchPreview` を含める。`handoff` は引き継ぐ発言があるときに真、`discardsAnswers` は未回答の選択式の質問か許可の確認が残っているときに真である。
- 成功後、会話のイベントと `changed` を既存の購読へ流す。取得した番号が現在の表示より古い場合は応答を反映しない。同じ番号の取得が重なった場合は、先に始めた取得の応答で後の応答を上書きしない。
- ランナーが変更の要求を受け付けない旧版なら、画面の API は 503 を返し、ランナーの更新を案内する。旧版の画面は新しい区切りを処理できないため、接続し直したときのアプリの更新通知から再読み込みする (`features/operations.md`「更新」)。

#### 指示を送る画面が確認したエージェント

| 対象の操作 | 送る値 |
| --- | --- |
| 指示を送る・割り込む・届く前の指示を届ける・取り消した指示を戻す | `POST /api/conversations/:id/messages` の `expectedAgentRevision` |
| ストックの指示や質問を送る | `POST /api/conversations/:id/stock/send` の `expectedAgentRevision` |

- 画面は、操作した時点で表示していた `agentRevision` を送る。ランナーは、会話の直列処理で受付を確定する前に照合する。番号が省略された要求は 0 として扱う。
- 先に受け付けた送信を通信の失敗で送り直した場合は、照合する前に既存の受付結果を返す。未受付の要求で番号が異なる場合は、`409 conflict` と「AI の設定が変更されました。送り先を確認して、もう一度送ってください。」を返す。
- この 409 では、番を始めず、書きかけ・添付・ストックを保つ。画面は会話を読み直す。送り先は、PC ではステータス行のプロバイダーとモデル、スマホでは上のバーの送り先の名前、ストックの一覧では送る見出しで分かる。自動では送り直さない。

### `GET /api/agents/:agent/models`

エージェントのモデルの一覧を返す。設定の画面のモデルの行の選択肢に使う。

- `:agent` は `claude` と `codex` に限る。他は 404。Claude のみ `?apiProvider=ollama-cloud` と `?apiProvider=fireworks` を受け付ける。省略時と `default` は固定の Claude 用候補を返し、Ollama に問い合わせない。`fireworks` は外部に問い合わせず、「モデルの一覧」の 1 件を返す。未知の値や Codex への指定は 400。
- 応答 200 は `{ models: { id, displayName, isDefault, apiProvider }[], apiProviders: { id, available }[] }`。Claude は候補ごとに実効接続先を示す。デフォルトは常に利用可能、Ollama Cloud と Fireworks はそれぞれのキーがあれば利用可能とする。キーが未設定の接続先の候補は空。Codex は `apiProvider` が null、`apiProviders` は空。
- Ollama Cloud と Fireworks の候補は「モデルの一覧」の規則を使う。既定 ID の `isDefault` だけを真にする。Claude の固定3候補はすべて偽。取得に失敗したら 502 `models_failed` と秘匿値を含まない説明を返す。
- ランナーの `GET /agents/:agent/models` でも同じクエリと応答を使う。キャッシュはエージェントと接続先の組ごとに分ける。キーそのものは返さない。

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| エージェントの値の Zod のスキーマと画面の名前 | 共有 | `src/shared/agent.ts` | 作る |
| `projects.agent` は null を許し、列の既定も null にする。`conversations.agent` は `claude` を既定にして、null を許さない (SQL は `src/shared/db/migrations/` に Drizzle Kit が作る) → projects, conversations | 共有 | `src/shared/db/schema.ts` | 足す |
| `AgentPort` の呼び出しに `agent` を足す。`models()` を足す。`OpenParams.model` を文字列にする。`turn_end` に実行時のモデル別の内訳を渡せるようにする。`prompt_started` と `resumeAt` に番の ID を足す。`OpenParams` に `readOnlyTools` (`roots`) と `effort` を足す | ドメイン | `src/runner/modules/conversation/domain/agent-port.ts` | 足す |
| Claude Code の改善案の AI のセッション (`tools` に `Read`・`Grep`・`Glob`、`allowDangerouslySkipPermissions: true`、`roots` の外を断る `PreToolUse` のフック、`settingSources` と `settings.enabledPlugins`、`options.effort`) と、1 回きりの呼び出しのシステムプロンプトと `maxTurns: 2` | アダプター | `src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| Codex の改善案の AI のセッション (`approvalPolicy: "never"`、`sandbox: "read-only"`、機能の無効化、`turn/start` の `effort`) と、1 回きりの呼び出しのシステムプロンプト | アダプター | `src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| 読み取り専用のセッションの開き方と `roots` の外のパスの拒否、1 回きりの呼び出しのシステムプロンプトと `maxTurns` のテスト | テスト | `src/runner/modules/conversation/adapter/claude-agent-sdk.test.ts`、`src/runner/modules/conversation/adapter/codex-app-server.test.ts` | 足す |
| 呼び出しの `agent` で実物を選ぶ `AgentPort` | アダプター | `src/runner/modules/conversation/adapter/agent-router.ts` | 作る |
| 会話の行を作るときの `agent` の決め方と、実行を開くときのモデルの決め方 (「エージェントとモデルの選び方」) | ユースケース | `src/runner/modules/conversation/usecase/start.ts`、`src/runner/modules/conversation/usecase/run-options.ts`、`src/runner/modules/conversation/usecase/fork.ts` | 足す |
| 会話の `agent` の読み書き → conversations | アダプター | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/runner/modules/conversation/domain/conversation-store.ts` | 足す |
| 会話の設定の API、入力の検査、画面とランナー間の中継 | 共有・API ハンドラ | `src/shared/conversation/api.ts`、`src/shared/ipc.ts`、`src/server/modules/conversation/adapter/http.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts` | 足す |
| エージェント変更の直列処理と履歴から作る引き継ぎ | ユースケース | `src/runner/modules/conversation/usecase/switch-agent.ts` | 作る |
| 引き継ぎと履歴ツールに使う発言の抽出、質問と回答の整形、引き継ぐ本文の文字数の制限 | 共有 | `src/shared/conversation/sqlite-agent-switch.ts`、`src/shared/conversation/answers.ts`、`src/shared/conversation/agent-handoff.ts` | 足す |
| 引き継ぐ引用と今回の指示を区別し、Codex に渡す指示だけのツール名を変換する | ユースケース・アダプター | `src/runner/modules/conversation/usecase/switch-agent.ts`、`src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| 変更の番号の読み出し、会話と区切りの保存、公開する変更条件 | インフラ | `src/runner/modules/conversation/domain/conversation-store.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/shared/conversation/sqlite-public-conversation.ts`、`src/shared/events.ts` | 足す |
| 変更前の未回答の質問と許可の確認を閉じる。古い要求は断る | 共有・API ハンドラ・ユースケース | `src/shared/conversation/sqlite-question.ts`、`src/server/modules/conversation/adapter/message-routes.ts`、`src/runner/modules/conversation/usecase/answers.ts` | 足す |
| 変更番号つきの指示とストックの送信、競合時の再取得 | 共有・API ハンドラ・ユースケース | `src/shared/conversation/api.ts`、`src/shared/ipc.ts`、`src/server/modules/conversation/adapter/message-routes.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts`、`src/runner/modules/stock/usecase/send-stock.ts` | 足す |
| 開いている Codex の実行に裏の端末が残っていないか調べる | Port とアダプター | `src/runner/modules/conversation/domain/agent-port.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| エージェント変更後の利用量と状況の表示 | ユースケース・API ハンドラ | `src/runner/modules/conversation/usecase/status-line.ts`、`src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| 最初の入力の組み立てと、区切りを越える再開点・取り消し・分岐の制限 | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/usecase/retract.ts`、`src/runner/modules/conversation/usecase/fork.ts`、`src/runner/modules/stock/usecase/start-stock-thread.ts` | 足す |
| PC とスマホが共用する設定フォーム。引き継ぎの案内には本文を切り詰める処理と同じ上限を使う | UI | `src/front/components/conversation/ConversationSettings.tsx` | 足す |
| PC のキーとスマホの「状況」のシートからフォームを開く操作、見出しの送り先の名前を外すこと、キーの案内、更新の取得と区切りの表示 | UI | `src/front/pages/conversation/ConversationPage.tsx`、`src/front/components/stock/ThreadWindow.tsx`、`src/front/lib/conversation/keymap.ts`、`src/front/buffer/keymap/defaults.ts`、`src/front/lib/conversation/workspace.tsx`、`src/front/lib/conversation/api.ts`、`src/front/lib/conversation/conversation-store.ts`、`src/front/lib/conversation/lines.ts`、`src/front/phone/screens/ConversationScreen.tsx` | 足す |
| 単発の呼び出しに対象の組とモデルを渡す | ユースケース | `src/runner/modules/conversation/usecase/summarize-title.ts` | 足す |
| スキルの一覧の覚え方を、プロジェクト、エージェント、接続先、モデルの組で分ける | アダプター | `src/runner/modules/conversation/adapter/command-cache.ts` | 足す |
| app-server のプロセスの起動、JSON-RPC の読み書き、要求への応答 | アダプター | `src/runner/modules/conversation/adapter/codex-rpc.ts` | 作る |
| Codex の実物 (`AgentPort` の各操作、スレッドの設定、許可の扱いの写し方、質問と許可の確認、アプリのツール、ハーネスの渡し方、利用枠) | アダプター | `src/runner/modules/conversation/adapter/codex-app-server.ts` | 作る |
| app-server の知らせを `AgentOutput` に写す (「Codex の出力の写し方」) | アダプター | `src/runner/modules/conversation/adapter/codex-mapping.ts` | 作る |
| app-server の知らせと要求の Zod のスキーマ (使う項目だけ。知らない項目を許す) | アダプター | `src/runner/modules/conversation/adapter/codex-protocol.ts` | 作る |
| app-server の子プロセスの PID の記録と、再起動のときの止め方 | アダプター | `src/runner/modules/conversation/adapter/child-processes.ts` | 足す |
| 組み立てで、2 つの実物とエージェントの振り分けをつなぐ。`GET /agents/:agent/models` を受ける | インフラ | `src/runner/app.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts`、`src/shared/ipc.ts` | 足す |
| `GET /api/agents/:agent/models` のハンドラ | API ハンドラ | `src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| エージェントの検査と保存、選択時のエージェントの照合、エージェントを替えたときのモデルのリセット。`projectSettingsFields` の `agent`・`apiProvider`・`model` に `.nullable()` を付ける | 共有、ユースケース、API ハンドラ | `src/shared/api/project.ts`、`src/server/modules/workspace/usecase/update-project.ts`、`src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| 全体の値とプロジェクトの値から、プロジェクトが使うエージェント・API プロバイダー・モデルを求める。求めた値を `projectOptions()` と設定の応答 (`settings()`) に通す。3 つの項目がどれも「全体の設定と同じ」かを判定する | ドメイン、インフラ | `src/shared/agent.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/server/modules/workspace/adapter/project-repository.ts` | 足す |
| `projects.agent`・`api_provider`・`model` の null を許す形にし、新しく登録したプロジェクトを 3 つとも「全体の設定と同じ」にする → projects | 共有、ユースケース | `src/shared/db/schema.ts`、`src/server/modules/workspace/domain/project-settings.ts`、`src/server/modules/workspace/usecase/register-project.ts` | 足す |
| 全体の接続先とモデルを改善処理に渡す → settings | 共有、インフラ | `src/shared/settings/improvement.ts`、`src/runner/modules/flow/adapter/lesson-repository.ts` | 足す |
| 全体の値の読み出しと、保存値と実効値の照合 | ユースケース | `src/server/modules/workspace/usecase/update-project.ts`、`src/server/modules/workspace/domain/project-settings.ts` | 足す |
| 設定の画面のエージェント・API プロバイダー・モデルの行と、エージェントごとのモデルの選択肢。選択肢の先頭の「全体の設定と同じ」と、求めた値の表示。選択肢の値は `"inherit"` とし、API へは null を送る | UI | `src/front/components/settings/project-setting-values.ts`、`src/front/components/settings/project-section.tsx` | 足す |
| 設定の読み直しと保存応答の反映、読み直し中のモデルの送信保留。モデルだけを変えるときは `agent` と `apiProvider` を送らない (`project-setting-values.prop.test.ts` の性質を同じ形に直す) | UI | `src/front/components/settings/project-details.ts`、`src/front/components/settings/project-setting-values.prop.test.ts` | 足す |
| `turn_end` の `usage_by_model` と、`user_message` の `retract.turn_id` のスキーマ | 共有 | `src/shared/events.ts` | 足す |
| 利用枠をエージェントごとに持つ形 (`GET /api/usage/windows` と配信の `usage_windows` の形) | 共有 | `src/shared/status-line.ts`、`src/shared/ws.ts` | 足す |
| 利用枠の問い合わせと保存を、エージェントごとのキー (`usage.windows.codex`) に分ける。Codex の会話の `rate_limit` は `usage.rate_limit` に保存しない → settings | ユースケース | `src/runner/modules/conversation/usecase/usage-windows.ts`、`src/runner/modules/conversation/usecase/record-rate-limit.ts` | 足す |
| 実行を開くときに `OpenParams.agent` とモデルを渡し、候補の一覧をプロジェクト、エージェント、接続先、モデルの組で覚える | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| ストックのスレッドを作るときに、元の会話のエージェントを写して分岐する | ユースケース | `src/runner/modules/stock/usecase/start-stock-thread.ts` | 足す |
| `GET /api/usage/windows` のエージェントごとの形と、`GET /api/usage` のプロバイダーとモデル別の集計 | API ハンドラ | `src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| ステータス行の利用枠の要素を、エージェントの名前を付けて並べる。モデル名にプロバイダー名を添える | UI | `src/front/lib/status-line/format.ts`、`src/front/lib/status-line/use-status-line.ts`、`src/front/lib/status-line/api.ts` | 足す |
| 偽物が `OpenParams` の `agent` を覚え、`models()` に台本の一覧を返す。切り替えのテストでエージェントごとに違う返答を返せるようにする | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| `@openai/codex` を版を固定して依存に足す | 共有 | `./package.json` | 足す |
| 起動設定と許可、MCP ツールの出力を会話の記録に写す | アダプター | `src/runner/modules/conversation/adapter/codex-app-server.ts`, `src/runner/modules/conversation/adapter/codex-mapping.ts` | 足す |
| サブエージェントのスレッドの `thread/tokenUsage/updated` を、会話のスレッドでない知らせを捨てる前に、別の口で写しに渡す。写しはスレッドごとの `total` を覚え、`subagent_ended` の `tokens` に入れる。1 回きりの呼び出しが `Completion` を返す | アダプター | `src/runner/modules/conversation/adapter/codex-mapping.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| stdio の中継の入口と、ランナーでの会話ごとの接続の管理 | アダプター | `src/runner/timeline-mcp-relay.mjs`, `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 作る |
| 中継のビルドと Unix ソケット IPC の配線 | 配線・アダプター | `./vite.config.ts`, `src/runner/main.ts`, `src/runner/app.ts`, `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 足す |
| 保存用の旧値と選択可能な値の区別、接続先ごとの既定モデルと継承 | 共有 | `src/shared/agent.ts`、`src/shared/settings/default-agent.ts` | 足す |
| 旧記録の読み出し、`src/shared/db/migrations/` に追加する移行 → settings, projects, conversations, completion_usage, subagent_usage | データ | `src/shared/db/schema.ts` | 足す |
| Ollama Cloud の公開モデルの取得、検証、認証のある実行の準備 | アダプター | `src/runner/modules/conversation/adapter/ollama-cloud.ts` | 作る |
| 実行ごとの環境、子へのキーの受け渡し、実行の種類ごとの effort、接続先別の結果の扱い | アダプター | `src/shared/env.ts`、`src/runner/modules/conversation/adapter/agent-router.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| Fireworks のキーの有無、固定のモデルの一覧、実行用の環境の準備 | アダプター | `src/runner/modules/conversation/adapter/fireworks.ts` | 作る |
| 接続先の値に `fireworks` を足し、既定のモデル、表示名、単発生成に渡すモデル (`selectedModelFor`)、キーを子と端末に渡さない扱い、実行用の環境、失敗の文を接続先ごとに分ける | 共有・アダプター | `src/shared/agent.ts`、`src/shared/env.ts`、`src/runner/app.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.ts`、`src/server/modules/workspace/adapter/pty-session.ts` | 足す |
| 全体・プロジェクト・会話の設定で Fireworks を選ぶときの検査と、既定のモデルの保存 | ユースケース | `src/server/modules/settings/usecase/set-default-agent.ts`、`src/server/modules/workspace/usecase/update-project.ts`、`src/runner/modules/conversation/usecase/switch-agent.ts` | 足す |
| 設定と会話の設定の接続先の候補に Fireworks を足し、キーが無いときの案内を出す。利用可否の確認中と失敗の文は `features/project-settings.md`「設定の保存」に従う | UI | `src/front/pages/settings.tsx`、`src/front/components/settings/project-section.tsx`、`src/front/components/settings/project-setting-values.ts`、`src/front/components/conversation/ConversationSettings.tsx` | 足す |
| 偽物の台本のキー `fireworks_available` (省略時は真) で Fireworks の利用可否を指定できるようにする。Ollama Cloud の `ollama_available` と同じ扱いにする | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| Fireworks の番と単発生成のトークンを、利用量の画面の「Fireworks」の行に数える (API の `provider` に `fireworks` を足す) | ドメイン・共有・UI | `src/server/modules/conversation/domain/usage.ts`、`src/shared/api/usage.ts`、`src/front/pages/usage.tsx` | 足す |
| モデル指定の保存・取得、変更の番号 → conversations, conversation_events | 共有、ユースケース | `src/shared/events.ts`、`src/shared/ipc.ts`、`src/shared/conversation/api.ts`、`src/shared/conversation/sqlite-agent-switch.ts`、`src/runner/modules/conversation/usecase/switch-agent.ts` | 足す |
| 実行の開き直しと候補 → conversations | ユースケース | `src/runner/modules/conversation/usecase/run-options.ts`、`src/runner/modules/conversation/usecase/runtime.ts`、`src/shared/conversation/agent-switch.ts` | 足す |
| 会話ごとの接続先・モデル選択、古い表示からの誤送信防止 | UI | `src/front/components/conversation/ConversationSettings.tsx`、`src/front/lib/conversation/conversation-store.ts`、`src/front/lib/conversation/api.ts`、`src/front/lib/conversation/lines.ts` | 足す |
| 会話の設定の選択欄をボタンと候補の一覧にし、PC のダイアログのキー操作 (j / k・Enter・Esc・Tab) を扱う。候補の一覧の開閉とフォーカスの移動 | UI | `src/front/components/conversation/ConversationSettings.tsx` | 足す |

dsh 専用の経路を廃止する。ランナーの `dsh-acp.ts`、`dsh-mapping.ts`、`dsh-protocol.ts`、`dsh-rpc.ts`、`dsh-status.ts` と `src/runner/dsh-reminder-relay.mjs` を外す。`timeline-mcp.ts` は Codex の中継を残し、dsh の催促だけを外す。`src/runner/main.ts`、`src/runner/app.ts`、`vite.config.ts` の配線も外す。`src/server/modules/settings/usecase/save-dsh.ts`、該当するルート、画面の導入欄を外す。履歴表示で使う値や子プロセスの回収は残す。

## エッジケースの決定

1. 空・最小データ: 新規プロジェクトは全体を継承。全体の値がないときは DESIGN.md の移行規則に従う。
2. 上限・境界値: 「モデルの一覧」と「切り替え先へ渡す発言」に従う。長い候補は折り返し、候補の一覧の中をスクロールできるようにする。候補の一覧は高さを 38vh と 190px の低い方までに抑え、フォーカスを移した候補と選択欄が見える位置までダイアログをスクロールする。狭い幅では見出しのキーの案内を隠す。
3. エラー: キー不足と一覧の失敗を区別する。取得失敗時は選択欄の下に理由と開き直す案内を出す。通信復旧時も確認なく指示を再送しない。
4. 並行操作: 確定前に同じ会話の変更番号と状態を再確認する。切り替えや再選択の後で届いた古い一覧や保存応答は捨てる。候補の一覧を開いているあいだに候補や今の値が変わったときの扱いは「PC のキー操作」に従う。
5. 再表示: 開くたびに保存値と利用可否を読む。接続先を変更したらスキル候補のキャッシュを破棄する。
6. 表示の寿命: 区切りは履歴に残す。送信先の案内は接続先を元に戻すか閉じると消す。候補の一覧は、候補を選ぶか、Esc・Tab・選択欄をもう一度押す・外を押すか、ダイアログを閉じると閉じる。
7. 送る前のデータ: 選択は確定まで端末内だけに保持する。競合時の下書きと画像は「指示を送る画面が確認したエージェント」に従う。候補の一覧を開いただけでは値を変えない。
8. 状態の移り変わり: 実行状態は `features/runtime.md`、切り替え時の結果は「保存と次の実行」に従う。候補の一覧の開閉とフォーカスは「PC のキー操作」の表に従う。
9. 自動処理: 前の利用枠の再開予約と待機済みの再開を取り消す。切り替え自体は生成を始めない。
10. 端末間: 保存した組と個別指定を共有し、他端末での変更を受けたら設定を再取得する。選択中の候補は同期しない。
11. 順序: 接続先とモデルの順は「API プロバイダー」「モデルの一覧」に従う。Codex の経過時間は番の `durationMs` の累計である。
12. 既存への波及: 設定と会話の補完、ストック、許可、利用量、改善、再起動、偽物を更新する。`e2e/agent-settings.spec.ts`、`e2e/conversation-agent.spec.ts`、`e2e/phone.spec.ts` で旧期待値を点検する。`src/shared/agent-script.ts` と `scripted-agent.ts` に接続先とモデル、候補の失敗を指定できるようにする。Ollama Cloud の effort の既定を変えるため、`src/runner/modules/conversation/adapter/claude-agent-sdk.test.ts` の Ollama Cloud の実行の検査に effort の期待値を足す。`docs/design/UI_SKETCH.html` の Ollama Cloud のステータス行の見本と `features/status-line.md` の effort の記述も合わせる。effort は保存しないので移行は要らない。 Fireworks を足すときは、`ollama-cloud` と比べる分岐を `rg` で洗い出す。利用可否の確認中と失敗の文を変えるので、`settings.test.tsx`、`project-section.test.tsx`、`ConversationSettings.test.tsx` の期待値も直す。そのうえで、Fireworks も同じ扱いにする箇所と、利用枠のように接続先ごとに違う箇所を分ける。接続先の値は text の列に入るので、DB の移行は要らない。会話の設定の選択欄をボタンと候補の一覧に替えるので、`src/front/components/conversation/ConversationSettings.test.tsx` と `src/front/pages/conversation/ConversationPage.test.tsx` の `combobox`・`option`・`selectOption` に頼る期待値を候補の一覧の操作に直す。`e2e/conversation-agent.spec.ts`、`e2e/agent-settings.spec.ts`、`e2e/phone.spec.ts` の `selectOption` も同じく直す。`e2e/conversation-title.spec.ts` の Tab で題名の欄へ移る流れは、画面に並ぶ順が変わらないのでそのまま通ることを確かめる。`docs/design/UI_SKETCH.html` の会話の設定の画面を直し、`pc-conv--settings-focus`・`pc-conv--settings-choice`・`phone-chat--settings-choice` を足す。会話の見出しの「会話の設定」のボタンと送り先の名前を消すので、`src/front/components/conversation/ConversationSettings.tsx` の `ConversationSettingsButton` を消す。`src/front/pages/conversation/ConversationPage.tsx` の見出しの下の「送り先: ...」の行も消し、`ConversationPage.tsx` と `src/front/components/stock/ThreadWindow.tsx` の見出しは題名だけにする。`src/front/pages/conversation/ConversationPage.test.tsx` のボタンを押すテストは、`conversation.settings` の動作か `Space ,` で開く形に直し、見出しの下に送り先の行が出ないことも確かめる。`src/front/lib/conversation/workspace-stock.test.tsx` と `src/front/lib/conversation/workspace-thread-read.test.tsx` の 409 のあと送り先を確かめるテストは、ボタンの説明の代わりに、ストックの一覧の送る見出しや会話の状態 (読み直した接続先) を確かめる形に直す。`e2e/phone.spec.ts` で PC のボタンを押す箇所は、Escape を 2 回押して入力欄を閉じてから (指示を送った後の会話ではそのまま) `Space ,` を押す形に直す。`docs/design/UI_SKETCH.html` の PC の見出しの「会話の設定」のボタンを消す。

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-088）設定の画面でプロジェクトのエージェントを Codex に替えると、モデルの行が `Codex の既定` に戻り、選択肢が Codex のモデルの一覧に替わる | E2E |
| （US-088）エージェントを Codex にしたプロジェクトで会話を始めると、その会話の AI は Codex で動き、プロジェクトの設定を替える前に Claude Code で始めた会話は Claude Code のまま続く | 結合 |
| （US-088）Claude Code のデフォルト接続と Codex のプロジェクトがどちらもあるとき、一覧の画面のステータス行に、2 つのエージェントの利用枠が `claude` と `codex` の名前を付けて並ぶ | 単体 |
| （US-088）Codex の会話で AI がコマンドを実行してファイルを書き換えると、会話にツールの行と差分が Claude Code の会話と同じ形で並ぶ | 単体 |
| （US-088）許可の扱いを毎回確認するにした Codex のプロジェクトで AI がファイルを書き換えようとすると、許可の確認が出て、拒否するとファイルは書き換わらない | 単体 |
| （US-088）Codex の会話で AI が選択式の質問をすると、質問が会話に出て、答えると AI が続きを行う | 単体 |
| （US-088）Codex の会話で AI がアプリのツールで工程を知らせると、Claude Code の会話と同じに工程が記録される | 単体 |
| （US-088）Codex の会話から分岐したスレッドは、元の会話の文脈を持って Codex で動く | 単体 |
| （US-088）Codex の会話で送った発言を取り消すと、AI の文脈からもその発言が消える | 単体 |
| （US-088）Codex の会話を始めると、アプリのリポジトリの harness がスキルの置き場所として、harness/codex-agents の TOML がサブエージェントの定義として渡る | 単体 |
| （US-088）Codex の会話の題名は、Claude Code を呼ばずに Codex の小さいモデルで作られる | 単体 |
| （US-088）Codex の会話が利用枠切れで止まると、会話は利用枠切れになり、戻る時刻のあとに自動で再開する | 単体 |
| （US-088）会話の設定で Claude Code から Codex に切り替えると、同じ会話で過去の発言と作業場所を確認でき、次に送った指示から Codex で動く | E2E |
| （US-088）スマホの「状況」から「会話の設定」を開いてエージェントを変更でき、PC にも変更が届く | E2E |
| （US-088）利用枠切れの会話を切り替えると、前の利用枠が戻っても自動再開せず、次の指示を新しいエージェントへ届ける | 結合 |
| （US-088）AI が作業中、回答待ち、または届く前の指示があるときは、会話の設定からエージェントを変更できない | 結合 |
| （US-088）切り替え先に直近の発言を引き継ぎ、取り消した発言、画像、ツールの入出力は渡さない | 結合 |
| （US-088）「会話の設定」で切り替え先を選ぶと、直近の発言を合計 24,000 文字まで自動で渡すことと、同じ会話の古い発言も検索できることが分かる | 単体 |
| （US-088）切り替え前の対象発言が合計 24,000 文字を超えると、自動で渡す本文は最新の 24,000 文字だけになり、先頭の発言が途中からなら省略を示す | 結合 |
| （US-088）Codex に切り替えたとき、今回の指示にあるツール名は Codex 用に変換し、引用した発言の中の同じ名前は原文のまま渡す | 結合 |
| （US-088）エージェントを切り替えると、自動で渡す引用の先頭に発言番号が付き、新しい AI はその番号から引用より前の発言も読める | 結合 |
| （US-088）Claude Code と Codex のどちらでも、会話の開始・再開時に履歴ツールと、過去の決定が分からなければ推測や再確認の前に履歴を調べる指示が届く | 結合 |
| （US-088）AI が履歴を検索すると、切り替えの有無にかかわらず、同じ会話で引き継ぎの対象になる発言だけが見つかる | 結合 |
| （US-088）同じ会話で AI の質問に答えると、質問と回答を一緒に検索し、前後の発言とともに読める。切り替え先にも同じ内容を引き継ぐ | 結合 |
| （US-088）停止後に指示として送った回答も、実際に届けた本文が一度だけ対象になる。預けたままの回答や取り消した発言、秘密の回答の原文、許可への返答は検索にも自動引き継ぎにも含めない | 結合 |
| （US-088）検索結果が 10 件を超えると、AI は新しい順に重複なく続きを取得できる | 結合 |
| （US-088）AI は指定した発言と前後各 2 件までを発言順に読める。発言番号を省くと直近の 5 件までを読める | 結合 |
| （US-088）長い発言の検索結果から続きをたどると、絵文字を含む本文も抜粋の開始位置から末尾まで欠けずに読める | 単体 |
| （US-088）AI が別の会話の指定や範囲外の発言番号で履歴を求めると、本文を返さずに条件の直し方を伝える | 結合 |
| （US-088）切り替え前の表示から指示を送ると、新しい AI には届かず、書きかけを残してエージェントの変更が表示される | 結合 |
| （US-097）新しい会話で選べるのは Claude Code と Codex だけになる。全体やプロジェクトで dsh を指定していた場合は Claude Code のデフォルトで始まる | 結合 |
| （US-097）設定の「全体」で Claude Code の「API プロバイダー」に「Ollama Cloud」を選ぶと、モデルは deepseek-v4.1-flash:1214 になり、別のツール対応モデルも選べる | E2E |
| （US-097）プロジェクトで Ollama Cloud のモデルを個別に選ぶと、新しい会話でそのモデルを使い、全体設定と他のプロジェクトは変わらない | E2E |
| （US-097）PC の「会話の設定」で Claude Code の接続先とモデルを選び「切り替える」を押すと、同じ会話の次の指示からその組を使う | E2E |
| （US-097）スマホの「状況」から Claude Code のモデルだけを変更すると、PC にも反映され、次の指示に前の文脈が残る | E2E |
| （US-097）会話の設定で、題名の欄の下に区切り線と「AI の設定」の見出しを置き、エージェント、API プロバイダー、モデルの選択欄は幅によらずラベルの下に幅いっぱいに並ぶ | なし (見た目の配置の指定で、データや操作の分岐を変えない。崩れても画面を開けば分かり、ほかのテストと重ならない。実装時に幅の広い画面と狭い画面の両方で、区切りと見出し・項目名と選択欄の並びを目で確かめる) |
| （US-097）会話の設定で、題名の「変える」は枠だけのボタン、AI の設定の「切り替える」は幅いっぱいの塗りのボタンになる。中身は幅の広い画面でも 32rem の列で中央に置かれる | なし (見た目の配置と装飾の指定で、データや操作の分岐を変えない。崩れても画面を開けば分かり、ほかのテストと重ならない。実装時に幅の広い画面と狭い画面の両方で、ボタンの見た目と中央の列を目で確かめる) |
| （US-097）会話の設定の枠・欄・ボタンの角丸と余白はデザイン方針に揃い、長いモデル名はモデルの選択欄の下に折り返して示される | なし (見た目の装飾の指定で、データや操作の分岐を変えない。角丸と余白は崩れても画面を開けば分かり、実装時に幅の広い画面と狭い画面の両方で目で確かめる。長いモデル名は既存の単体テストが確かめる) |
| （US-097）会話の設定の選択欄を押すと候補の一覧が開き、選んだ候補で値が替わる。選べない候補は一覧に出て選べない | 単体 |
| （US-024）PC の会話の設定で、見出しにキーの案内「j / k 移動」「Enter 決める」「Esc 閉じる」を出し、ダイアログの幅が 26rem より狭いときは隠す | なし (見た目の指定で、データや操作の分岐を変えない。実装時に幅の広い画面と狭い画面で目で確かめる) |
| （US-024）PC の会話の設定で、フォーカスのある操作先に強調色の輪郭を出し、候補の一覧ではフォーカスのある候補に薄い強調色の地、今の値の候補に「✓」と強調色の太字を出す | なし (見た目の指定で、データや操作の分岐を変えない。実装時に目で確かめる) |
| （US-024）PC の会話の設定で j / k (と ↓ / ↑) で次の操作先へ移れる。選択欄で Enter を押すと候補の一覧が開き、j / k (と ↓ / ↑) で候補へ移り、Enter で決められる。Esc で一覧を閉じ、一覧が閉じているときに Esc を押すとダイアログを閉じる | 単体 |
| （US-024）PC の会話の設定の候補の一覧が開いているとき、Tab と Shift+Tab は選ばずに一覧を閉じて次の / 前の移動先へ移り、一覧と選択欄の外を押すと選ばずに閉じる | 単体 |
| （US-024）PC の会話の設定の題名の欄にフォーカスがあるとき、j / k は欄の文字として入り、日本語変換の確定の Enter は変換に使われ、操作先の移動や題名の保存にならない | 単体 |
| （US-024）PC の会話とスレッドの見出しには「会話の設定」のボタンも送り先の名前も出ず、見出しの下に送り先の行は出ず、Normal の `Space ,` を押すと会話の設定のダイアログが開く | 単体 |
| （US-097）デフォルトに戻すと Claude Code のモデルを選べる。Codex では接続先は OpenAI と表示され、会話にモデル欄は出ない | 結合 |
| （US-097）プロジェクトが全体の設定を継ぐとき、異なるエージェントや接続先のモデルを組み合わせない | 単体 |
| （US-097）会話でモデルの個別指定を解除すると、接続先がプロジェクトと同じならそのモデルを使い、違えば接続先の既定を使う | 結合 |
| （US-097）作業中や回答待ちの切り替えと、変更前の画面からの送信を断り、書きかけと添付を残す | 結合 |
| （US-097）キーのない環境では Ollama Cloud を新たに選べない。保存済みの接続先で実行できなくても他の接続先に送らない | 結合 |
| （US-097）モデルの取得に失敗しても既定と保存済みの候補を残し、開き直せば再取得できる | 結合 |
| （US-097）Ollama Cloud とデフォルトを同時に使っても接続先と認証情報が混ざらず、Ollama Cloud の子の作業にも選んだモデルが渡る | 結合 |
| （US-097）Claude Code の接続先やモデルだけを変更しても同じセッションで再開し、分岐したスレッドには分岐時の接続先とモデル指定が残る | 結合 |
| （US-097）Ollama Cloud の会話の題名、概要、定期レポート、タスク分類には対象の会話のモデルを使う | 結合 |
| （US-097）全体設定が Ollama Cloud のとき、教訓の抽出と集約、改善案の AI のセッション、反映前の差分検査に全体で選んだモデルを使う | 結合 |
| （US-097）Ollama Cloud の会話では、Claude Code の設定の effort に関係なく effort を max で渡す | 単体 |
| （US-097）Ollama Cloud の題名は effort を medium で、教訓の抽出と集約、改善案の AI のセッション、反映前の差分検査、概要と定期レポート、タスク分類は effort を max で渡す | 単体 |
| （US-097）Ollama Cloud で使ったトークンは Ollama Cloud の行に加わり、Anthropic の利用枠と確認時刻は変わらない | 結合 |
| （US-097）設定の「全体」で Claude Code の「API プロバイダー」に「Fireworks」を選ぶと、モデルは deepseek-v4p1-flash-1214-ultrafast になり、ほかのモデルは候補に出ない | 結合 |
| （US-097）FIREWORKS_API_KEY の無い環境では Fireworks を新たに選べず、設定画面にキーを設定する案内が出る。保存済みの Fireworks で実行できなくても他の接続先に送らない | 結合 |
| （US-097）Fireworks の会話では、Fireworks の接続先とキー、ツール検索の有効化、deepseek-v4p1-flash-1214-ultrafast が子の作業まで渡り、デフォルトや Ollama Cloud の会話と接続先も認証情報も混ざらない | 結合 |
| （US-097）Fireworks の実行の失敗は、認証・モデル名・時間切れ・ツール非対応・そのほかを区別した Fireworks の文で返り、キーや上流の応答本文を含まない | 単体 |
| （US-097）Fireworks の会話の effort と単発生成のモデルは、Ollama Cloud と同じ規則で決まる | 単体 |
| （US-097）Fireworks で使ったトークンは Fireworks の行に加わり、Anthropic の利用枠と確認時刻は変わらない | 結合 |
| （US-097）正常な一覧に既定の1214版が無いとき、別の対応モデルを選んでから接続先と一緒に保存でき、キャンセルすると元の設定が残る | 結合 |
| （US-097）プロジェクトが全体を継承中に全体の接続先が変わると、古い候補からのモデル保存を断る | 結合 |
| （US-097）同じセッションで接続先を往復しても、各番のトークンはその番のプロバイダーとモデルの行に 1 回だけ加わる | 結合 |

E2E 対象動線: （US-088）設定の画面でプロジェクトのエージェントを Codex に替えると、モデルの行が `Codex の既定` に戻り、選択肢が Codex のモデルの一覧に替わる

E2E 対象動線: （US-088）会話の設定で Claude Code から Codex に切り替えると、同じ会話で過去の発言と作業場所を確認でき、次に送った指示から Codex で動く

E2E 対象動線: （US-088）スマホの「状況」から「会話の設定」を開いてエージェントを変更でき、PC にも変更が届く

E2E 対象動線: （US-097）設定の「全体」で Claude Code の「API プロバイダー」に「Ollama Cloud」を選ぶと、モデルは deepseek-v4.1-flash:1214 になり、別のツール対応モデルも選べる

E2E 対象動線: （US-097）プロジェクトで Ollama Cloud のモデルを個別に選ぶと、新しい会話でそのモデルを使い、全体設定と他のプロジェクトは変わらない

E2E 対象動線: （US-097）PC の「会話の設定」で Claude Code の接続先とモデルを選び「切り替える」を押すと、同じ会話の次の指示からその組を使う

E2E 対象動線: （US-097）スマホの「状況」から Claude Code のモデルだけを変更すると、PC にも反映され、次の指示に前の文脈が残る

- 結合と E2E は、本物の SQLite と AI の偽物 (`ScriptedAgent`) で確かめる。偽物は `OpenParams` の `agent` と `apiProvider` を覚え、同じ ID で開き直すときのモデルも覚え、`models()` に台本のモデルの一覧を返す
- 履歴の結合テストでは、引き継ぎの上限を超える本文と、同じ検索語を含む対象外の発言や別の会話を用意する。切り替え先で引用の先頭の発言番号からさかのぼり、対象の発言だけを検索・取得できることを確かめる。
- Codex に送る直前の入力で、引用の本文がちょうど 24,000 文字のときも原文が保たれることを確かめる。引用と今回の指示には、変換すると長くなる同じツール名を含める。
- エージェントごとの結合テストでは、Claude Code の SDK と Codex の通信相手をそれぞれ偽物にする。会話の開始・再開時に、指示に書いた名前で履歴ツールを呼べることを確かめる。Codex では既存のスレッドと CLI 由来のスレッドも再開し、計画と同じ MCP サーバーにだけ登録されることを確かめる。
- PC の切り替えの E2E は、切り替えの前後で同じ会話 ID と worktree を確認する。偽物は、開いたときのエージェントに応じて違う返答を返す。切り替え先の返答が、元の会話の履歴の続きに出ることを確かめる。
- 結合テストは、古い画面からの同時送信、質問への回答、切り替え直後の失敗と取り消しを確かめる。切り替え後の分岐、再開前後のトークン数、Codex の裏の端末が残るときの拒否も確かめる。
- 全体の設定の結合テストでは、全体の値を `settings` の行に直接入れて、プロジェクトの行は書き換えない。求めた値だけが変わることと、会話の行 (`conversations.agent` と `api_provider`) が変わらないことを確かめる
- Codex の実物の単体は、app-server のプロセスを偽物の JSON-RPC の相手に差し替えて確かめる。偽物は、台本どおりに知らせを流し、要求を送り、受けた要求と応答を覚える。本物の Codex CLI は、テストから呼ばない (DESIGN.md「開発・検証コマンド」)

- 継承と切り替えの規則は property テストで、保存後の再読込、組が違うモデルを渡さないこと、同じ要求の再送が履歴を増やさないことを確かめる。
- 単発と会話を模擬サーバーで同時に開き、個人設定に別の接続先を与えても送信先と認証が混ざらないことを検査する。実際の秘密は使わない。
- 実機確認では隔離した会話に公開してよいテストデータだけを入れる。1214 版でツール結果を使う応答、モデル変更後の継続、停止と再開を確認する。実キーが必要な確認は CI に入れない。検証用のキーが無ければ実施範囲を報告し、模擬試験と区別する。
