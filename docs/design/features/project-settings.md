# プロジェクトの設定

- 種別: 機能設計書
- 対象 UC: UC-014 (docs/design/USECASES.md)
- 読み手: プロジェクトの登録と設定を実装・検証する人

## 何を作るか

リポジトリかディレクトリをプロジェクトとして登録・解除し、AI の設定と利用量を確かめる機能である。

**使う人**: 開発者

**流れ**:

1. 左のツリーか設定から登録を始める。ワークスペースを選び、パスの候補をたどって GitHub のリポジトリかディレクトリを登録する
2. 設定の「全体」でエージェントとモデルを選ぶ。Claude Code では API プロバイダーを「デフォルト」、Ollama Cloud、Fireworks から選べる
3. プロジェクト名のタブで、全体と別の値を使う項目を選ぶ。許可の扱い、名前、既定ブランチもここで変える
4. 利用量の画面で利用枠を確かめ、直近 5 時間と 7 日間のトークン数をプロバイダーとモデルの組ごとに見る

**主な決まり**:

- Git のリポジトリでないディレクトリも登録できる。そのプロジェクトでは、会話をプロジェクトのディレクトリで始めて使う。worktree で始める操作など Git を使う操作は、Git の失敗のメッセージが出て進まない
- Git のリポジトリは GitHub のものを前提にし、登録のときに GitHub のリポジトリかは確かめない
- 全体のモデルを引き継ぐのは、エージェントと接続先が全体と同じプロジェクトだけである
- 全体やプロジェクトの設定を変えても、動いている AI と、始まった会話のエージェントと接続先は変わらない
- 解除しても、リポジトリのファイルとアプリの記録は消さない。同じパスをもう一度登録すると、記録と設定が戻る (BR-066)
- 解除するときは、そのプロジェクトの会話の AI を止める。y / n の確認で、止める会話の件数を知らせる
- 会話、サブエージェント、アプリの AI 呼び出しが使ったトークンを数える。エージェントと用途の内訳や、プロジェクトごとの利用量も見られる

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 登録のパスの補完 (語から探すディレクトリと名前の先頭を決め、候補の行を作る) | デシジョンテーブル | 状態機械: 状態を持つのはディレクトリの中身を覚える部品で、`features/buffer-ui.md` が持つ |
| `GET /api/path-candidates` | 契約 | シーケンス: 1 回の要求と応答だけで、送り合う順が無い |
| 設定の項目と操作 | なし | 状態機械: 編集と選択は設定画面の共通の欄に従う。各項目は表示する値と保存先を決める |
| 全体とプロジェクトの AI の設定 | シーケンス, 契約 | 状態機械: 候補と保存する値は選んだ項目と最新の設定から決まる。欄の操作は共通の部品が扱う |
| 利用量の集計 (対象の記録、プロバイダーとモデル、エージェントと内訳、期間と表示範囲) | デシジョンテーブル | 状態機械: 集計は保存せず、開くたびに記録から求める |
| `GET /api/usage` | 契約 | シーケンス: 1 回の要求と応答だけで、送り合う順が無い |
| 利用量の画面 | なし | 状態機械: 開くたびに集計した結果を出すだけである |

## 入出力と振る舞い

### この機能の前提

- PC で選べるプロジェクトと表示の範囲は `features/workspaces.md`「表示する範囲」に従う
- 全体とプロジェクトの設定、利用量は PC だけで開く (BR-080)。PC とスマホの「会話の設定」は `features/agent.md`「会話の設定」に従う
- タブ、設定の検索と共通の欄は `features/operations.md`「設定の画面」、キーは `features/buffer-ui.md`「設定と左のツリーのキー」に従う
- 利用量は部品のウィンドウで開く。行番号と文字の上のカーソルは出さない (`features/buffer-ui.md`「ウィンドウの作り分け」)

### 設定の項目

「全体」とプロジェクト名の両タブに「AI の実行」を置く。エージェント、API プロバイダー、モデルの順に、各欄を直接操作する (BR-108)。プロジェクト名のタブでは許可の扱いが続き、その下に登録情報と管理の操作を置く。

| 操作 | 画面に起きること | UI_SKETCH.html の画面 ID |
| --- | --- | --- |
| プロジェクト名のタブを初めて開く | 「AI の実行」のエージェントにフォーカスが当たる | pc-settings--project |
| エージェントか許可の扱いを開く | 現在値にチェックを付けて候補を並べる。エージェントを変えると接続先とモデルの候補が替わる | pc-settings--agent、pc-settings--choice |
| Claude Code の「API プロバイダー」を Enter かクリックで開く | 「デフォルト」「Ollama Cloud」「Fireworks」から選べる。プロジェクトには先頭に「全体の設定と同じ」も出す | pc-settings--provider-picker |
| 「全体」で Ollama Cloud を選ぶ | モデルに `deepseek-v4.1-flash:1214` が入る。モデルの欄で別の候補を選べる | pc-settings--cloud |
| プロジェクトだけで Ollama Cloud を選ぶ | そのプロジェクトでも `deepseek-v4.1-flash:1214` が選ばれる。「全体」の値は変わらない | pc-settings--cloud-project |
| 「全体」で Fireworks を選ぶ | モデルに `deepseek-v4p1-flash-1214-ultrafast` が入る。モデルの候補はこの 1 件だけである | pc-settings--fireworks |
| `FIREWORKS_API_KEY` の無いランナーで「API プロバイダー」を開く | Fireworks は選べず、欄の下にキーを設定する案内が出る | pc-settings--fireworks-no-key、pc-settings--fireworks-no-key-picker |
| 名前か既定ブランチを Enter かクリックで編集する | 表示中の文字をその場で編集できる | pc-settings--editing |
| 「プロジェクト」でワークスペースの候補を開く | 現在の所属先にチェックを付けて候補を出す。移動後の表示は `features/workspaces.md`「PC の操作」に従う | pc-settings--workspace-move |

プロジェクトのタブで「全体の設定と同じ」を選んだ項目は `null` で保存する。全体の設定と組み合わせて実際に使う値を求める規則は `features/agent.md`「全体の設定からプロジェクトの値を求める」に従う。

| 見出し | 項目 | `projects` の列 | 書ける値 | 表示と操作 | 画面に出す値の例 | 既定 |
| --- | --- | --- | --- | --- | --- | --- |
| AI の実行 | エージェント | `agent` | `claude` / `codex` / null | 「全体の設定と同じ」、Claude Code、Codex の順 | 全体の設定と同じ (Claude Code) | 全体の設定と同じ |
| AI の実行 | API プロバイダー | `api_provider` | `default` / `ollama-cloud` / `fireworks` / null | Claude Code で選べる。Codex は OpenAI を読み取り専用で表示する | デフォルト、Ollama Cloud、Fireworks | 全体の設定と同じ |
| AI の実行 | モデル | `model` | 選んだエージェントと接続先のモデル ID / null | 「全体の設定と同じ」を先頭に、現在の接続先の候補だけを並べる | `opus`、`deepseek-v4.1-flash:1214`、`GPT-6.2 Sol` | 全体の設定と同じ |
| AI の実行 | 許可の扱い | `permission_mode` | `bypassPermissions` / `acceptEdits` / `default` | 単一選択。`確認しない (bypassPermissions)`、`編集だけ確認しない (acceptEdits)`、`毎回確認する (default)` の順 | `確認しない (bypassPermissions)` | `bypassPermissions` (BR-007) |
| プロジェクト | 名前 | `name` | 1〜40 字。空白と `/` を含まない。登録中のプロジェクトの中で重ならない | 文字入力。空にできない | `shop-api` | パスの最後のディレクトリ名 |
| プロジェクト | ワークスペース | `workspace_id` | 既存の所属先を 1 つ | 単一選択。名前を選ぶと所属先を移す | 個人開発 | 登録時の選択 |
| プロジェクト | パス | `path` | 登録した時点で決まる | 読み取り専用。フォーカスを移すときは飛ばす | `/Users/me/src/shop-api` | — |
| プロジェクト | 既定ブランチ | `default_branch` | 手元のブランチ名か、`origin` にあるブランチ名。Git のリポジトリでないプロジェクトは空 | 文字入力。設定で空にはできない。空のプロジェクトでは空のまま表示する | `main` | 登録のときに判定する。Git のリポジトリでないディレクトリは空で登録する |

「プロジェクトの管理」には次のボタンを上から順に並べる。

| ボタン | 画面に起きること |
| --- | --- |
| 利用量を見る | 「利用量」の画面を開く |
| プロジェクトを登録する | `features/workspaces.md`「登録先を先に選ぶ」の登録欄を開く |
| このプロジェクトの登録を解除する | ボタンは赤で表示する。「解除」の確認を出す |

- 「全体の設定と同じ」を選んだ欄には、実際に使う値を添える。モデルを個別に選ばず、エージェントと接続先の組が全体と違うときは、その組の既定を示す。例えば全体が Claude Code でプロジェクトが Codex なら「Codex の既定」となる
- 候補の並びと読み込みに失敗したときの表示は `features/agent.md`「モデルの一覧」に従う。長いモデル名の折り返し、選択中と無効の読み上げは `features/operations.md`「表示と操作」に従う
- 許可の扱いの値は、Agent SDK の `permissionMode` の値をそのまま持ち、会話の実行を開くときにそのまま渡す (`features/runtime.md`「Agent SDK を包む Port」)。Codex の会話では、同じ値を Codex の承認の方針とサンドボックスに写す (`features/agent.md`「Codex の実行」の「許可の扱い」)。`plan` は選べない。AI がファイルを変えられず、設計書もコードも書けないためである
- 許可の扱いの API は、日本語の名前 (`確認しない` / `編集だけ確認しない` / `毎回確認する`) も受け、括弧の中の値に直して持つ
- 許可の扱いごとに、どの操作で許可の確認が出るかは `features/conversation.md` に従う

#### 設定の保存

「AI の実行」のエージェント、API プロバイダー、モデルは、選んだときに保存する。Enter、クリック、Ctrl+a / Ctrl+x のどれでも、保存を待つ間は同じタブの 3 項目を変更できない。別の接続先の候補を誤って保存しないよう、次の順で処理する。

1. Claude Code の API プロバイダーを選ぶときは、画面が `GET /api/agents/claude/models` で接続先の利用可否を確かめる。確認中と確認に失敗したときは Ollama Cloud と Fireworks を選べない。そのあいだは欄の下に「接続先の利用可否を確認しています…」か「接続先の利用可否を確認できませんでした。」を出す。会話の設定も同じ文を使う。ランナーの `OLLAMA_API_KEY` が未設定か空なら Ollama Cloud を、`FIREWORKS_API_KEY` が未設定か空なら Fireworks を無効にする。欄の下に `features/agent.md`「Claude Code から Ollama Cloud に接続する」「Claude Code から Fireworks に接続する」の案内を出す。キーの値は画面で入力も保存もせず、ランナーからも受け取らない
2. モデルの欄を開くたびに `GET /api/agents/:agent/models` で一覧を読む。Ollama Cloud のときは `?apiProvider=ollama-cloud`、Fireworks のときは `?apiProvider=fireworks` を付ける。候補はタブの対象と組ごとに分ける。同じ欄でも最後に開いたときの応答だけを使う。読み込み中は今の組で使う値を表示しておく
3. キーがあっても一覧を読めなければ、Ollama Cloud の既定のモデルと、同じ接続先で保存したモデルを候補に残す。正常な一覧から消えたモデルの扱いは `features/agent.md`「モデルの一覧」に従う。キーが無ければ保存済みの値を保ち、別の接続先へ自動で切り替えない。欄を開き直すと再び確認する
4. エージェントか API プロバイダーを変えるときは、モデルも同じ要求で保存する。Ollama Cloud か Fireworks を個別に選んだときは、その接続先の既定のモデル ID を送り、ほかはモデルの指定を外す。正常に取れた一覧に既定が無い場合だけ、次の「既定が配信されていない場合」に従う。プロジェクトでエージェントを「全体の設定と同じ」に戻すときの送り方は「PATCH `/api/projects/:id`」に従う
5. モデルを選んだときの組を控える。配信で設定を読み直している間は送信を待ち、組が変わったら候補と未送信の選択を取り消す。最新の組を確かめられなければ、欄の下に「エージェントを確認できませんでした。モデルを選び直してください。」と出す。次に選ぶときも読み直す
6. 画面は「全体」の変更を `PUT /api/settings/agent` に、プロジェクトの変更を `PATCH /api/projects/:id` に送る。プロジェクトでは選択時の保存値と実効値を「PATCH `/api/projects/:id`」の規則で渡す。成功したら応答の値を表示する。競合したら理由を表示し、最新の設定を読み直してから選び直せるようにする

**既定が配信されていない場合**

全体とプロジェクトでは、Ollama Cloud を選んでも接続先だけを先に保存しない (Fireworks は一覧を取らないので、この場合が起きない)。「既定のモデルを利用できません。別のモデルを選んでください。」と表示し、モデルの候補を開く。使えるモデルを一つ選んだ時点で、接続先とモデルをまとめて保存する。Esc、欄の外への移動、タブの切り替えでは保存前の値に戻す。使えるモデルが 0 件なら、選択を戻して開き直す案内を出す。会話ではモデルを選ぶまで「切り替える」を無効にする。例は `pc-settings--cloud-missing`。通信の失敗と、取得できた一覧に既定が無い場合を区別する。

プロジェクトのほかの設定は、項目ごとに `PATCH /api/projects/:id` へ送る。入力値の検査、保存までの待ち時間、保存中の操作と失敗時の表示は `features/buffer-ui.md`「値の欄」に従う。

- 名前と既定ブランチは API でも検査する。名前を保存したらタブの表示も更新する
- ワークスペースは移動先と、選んだときの所属先を一緒に送る。同じ所属先を選んだら送らない。保存と配信の順は `features/workspaces.md`「読み込みと配信の順」に従う
- 自動フローにあった項目 (`auto_stages`・`impl_concurrency`・`design_merge_mode`・`confirm_before_merge_default`・`flow_paused`・`uses_github`) と、その入力欄・検査は無い。`PATCH /api/projects/:id` でこれらを送ると `invalid_input` になる (DESIGN.md「横断規約 > 既存のスキルと GitHub」の「アプリは GitHub の issue の操作…を持たない」と「プロジェクトの設定に…の項目は無い」)。全体の一時停止 (`settings` の `flow_paused`) とキーの `:pause`・`:flow-resume` も無い

#### 値の使われ方

新しい会話のエージェントと API プロバイダーは、会話を作るときにプロジェクトの設定から決める。全体やプロジェクトの設定を変えても、既存の会話の接続先を変えない。個々の会話での変更は `features/agent.md`「会話の設定」に従う。

実行を開くときのモデルと、改善案の AI のセッション・1 回だけ AI を呼ぶときのモデルは `features/agent.md`「エージェントとモデルの選び方」に従う。ランナーは実行を開くたびに許可の扱いを読み直す。動いている実行には開始時の設定を使い続ける。

### 全体の AI の設定

「全体」には、プロジェクトが引き継ぐ値を直接指定する。全体の設定を保存してもプロジェクトごとの指定は書き換えない。改善処理でどの会話の内容や差分、リポジトリのファイルを送るかは、選ぶ前から欄に示す (`features/agent.md`「API プロバイダー」)。

| 行 | 形 | `settings` のキー | 既定 |
| --- | --- | --- | --- |
| エージェント | Claude Code、Codex から選ぶ | `default_agent` | キーが無ければ登録中のプロジェクトで個別に指定したエージェントのうち多い方。同数か指定が無ければ Claude Code |
| API プロバイダー | Claude Code は「デフォルト」、Ollama Cloud、Fireworks から選ぶ。Codex は OpenAI の表示のみ | `default_api_provider` | Claude Code は `default`、Codex は null |
| モデル | `features/agent.md`「モデルの一覧」の候補から選ぶ | `default_model` | 接続先の既定 |

3 行の下に「すべてのプロジェクトで全体の設定を使う」を置く。

| 操作 | 画面に起きること |
| --- | --- |
| ボタンを押す | ワークスペースを問わず、登録中のプロジェクトの件数を示す。3 項目を「全体の設定と同じ」に戻すかを確認する。0 件なら保存の要求は送らない |
| y で確定する | 対象ごとに最新の設定を読み、エージェントを「全体の設定と同じ」に戻す要求を順に送る。解除済みのプロジェクトや許可の扱いは変えない |
| n、Esc、またはフォーカスを移して閉じる | 何も変更しない |

確認中に件数が変わったら確認を出し直す。送信中は重ねて送らない。途中で失敗したら、保存できた分は残し、失敗を知らせて一覧を読み直す。

### 設定が変わったときの知らせ方

画面のサーバーは保存が済むと `inbox` の `changed` を送る (`features/runtime.md`「配信」)。登録、復元、個別の設定、解除では `project_ids` に対象のプロジェクトを入れる。全体の設定では登録中の全プロジェクトを入れ、`app` の `settings_changed` も送る。

設定画面は全体の変更を受けたら `GET /api/settings` と、開いているプロジェクトの設定を読み直す。取得と保存の応答はプロジェクトごとに `settingsRevision` を比べる。全体の変更だけなら版が変わらないため、同じ版では後から始めた読み直しを優先する。通知が重複しても保存を送り直さない。

### 登録

画面は `features/workspaces.md`「登録先を先に選ぶ」に従う。サーバーは指定先を確認し、次の順で処理する。

1. パスは、絶対パス、`~`、または `~/` で始まるものを受け付ける。`~` はホームディレクトリに置き換え、シンボリックリンクを解いた実際のパスにする
2. パスが無ければ、「パスがありません: <パス>」を返す。ディレクトリでなければ、「ディレクトリではありません: <パス>」を返す
3. `git -C <パス> rev-parse --show-toplevel` が失敗し、エラーの出力が `not a git repository` を含めば、Git のリポジトリでないディレクトリとして、1 で得たパスのまま 6 へ進む。既定ブランチは空にし、8 の判定は行わない。ほかの理由の失敗 (所有者が違うリポジトリを Git が拒んだときなど) は、Git の出力の 1 行目を `invalid_input` のエラーとして返し、登録しない
4. リポジトリの中のディレクトリを指したときは、リポジトリの最上位のパスで登録し、応答でそのことを知らせる
5. 別のリポジトリの worktree を指したとき (`--git-dir` と `--git-common-dir` が違う) は、「これは worktree です。リポジトリ本体のパス <パス> を指定してください」を返す
6. 同じパスのプロジェクトが登録中なら `conflict` を返す
7. 解除したプロジェクトなら、`removed_at` を消して戻す。選択した所属先に戻す。名前、ほかの設定、会話は保つ。元の名前を別の登録中のプロジェクトが使っていれば `conflict` を返す
8. Git のリポジトリを新しく登録するときは、`origin/HEAD` が指す実在のブランチを既定にする。その参照先が無ければ、リポジトリ本体で開いているブランチを使う。初回コミット前も `HEAD` の名前で登録できる。既定を決められなければ、リポジトリ本体でブランチを開くよう案内する
9. 画面では登録後の所属を確認してから、登録先のツリーにプロジェクトを加え、設定でそのプロジェクト名のタブを開く

決定: Git のリポジトリでないディレクトリも、既定ブランチを空にして登録する
理由: 会話をプロジェクトのディレクトリで始める流れは Git を使わない。Git が要る操作をすると、Git の失敗としてエラーのメッセージが出る。このため、Git でないプロジェクトのための分岐を足さずに済む
採らなかった案: 登録のときに `git init` する (開発者のディレクトリに `.git` を作ってしまう)。Git でないプロジェクトでは worktree の操作と既定ブランチの行を出さない (画面とデータの持ち方の変更が要る)

- Git のリポジトリでないプロジェクトでは、Git を使う操作はどれも、いまある Git の失敗の扱いのまま進まない。Git でないプロジェクトのための表示は足さない。例は次のとおりである
  - PC で worktree を作って会話を始めると、会話は始まらず、Git の英語の出力がエラーのメッセージに出る (例: `fatal: not a git repository (or any of the parent directories): .git`)
  - スマホの作成画面は、開くと既存の worktree を読めないというエラーが出る。既定の新しい worktree のまま始めると、PC と同じエラーが出る。会話はプロジェクトのディレクトリを選んで始める
  - AI が新しい会話を作るツールは worktree を作るので、失敗を AI に返す (`features/conversation-creation.md`)
  - 設定で既定ブランチを入れて保存すると、ブランチが無いとして断られる
  - 設計から実装への引き渡し、PR の確認、プロジェクトを直す先にした改善案は、ほかの Git と `gh` の失敗と同じに扱う

決定: 登録で Git のリポジトリの `origin` や GitHub を確かめない
理由: Git のリポジトリは GitHub のものを前提にする。開発者の手元のリポジトリは GitHub を指しているので、確かめても同じ結果になる。確かめると、登録のたびに `git` と `gh` を呼ぶ処理と、その失敗の扱いが増える
採らなかった案: `origin` が GitHub のリポジトリを指し、`gh repo view` が成功するリポジトリだけを登録する (Git のリポジトリは GitHub のものを前提にするなら、登録を断る場面は無い)

- GitHub でないリポジトリを登録しても、会話は使える。PR の確認では `gh pr view` が失敗し、その PR は「PR を読めません」になる。`gh` が使えないだけなので、ほかの失敗と同じに扱う (`features/conversation-stage.md`「PR の確認」)

### 登録のパスの補完

登録先の確定後に、Mac Studio のディレクトリを 1 階層ずつパス欄で選べる。パス欄の操作と送信は `features/workspaces.md`「登録先を先に選ぶ」に従う。候補は `features/buffer-ui.md`「補完のウィンドウ」の「本文の全体の語」を使って絞る。以下の操作例は補完キーが既定のときのものである。

| 入力欄に渡すもの | 値 |
| --- | --- |
| 語を認める位置 | 本文の全体 (書き出しの文字は持たない) |
| 語の種類の名前 | 「パス」 |
| 候補の行の主の文 | 候補の入れる文と同じパス (例: `~/src/shop-api/`) |
| 候補の行の説明 | Git のリポジトリなら「Git リポジトリ」。ほかは無し |
| 語を続けるか | Git のリポジトリでないディレクトリは続ける。Git のリポジトリは語を終える |

Git のリポジトリは、直下に `.git` のディレクトリがあるものとする。`.git` がファイルの worktree は Git のリポジトリとして扱わない。「登録」の 5 で断るためである。

**探すディレクトリ**: 語 (本文の先頭からカーソルまで) は、空と `~` を `~/` と読み替えてから、最後の `/` までを探すディレクトリ、その後ろを名前の先頭として読む。

| 語 | 探すディレクトリ | 名前の先頭 | 候補の入れる文の例 |
| --- | --- | --- | --- |
| 空、または `~` | `~/` (ホームディレクトリ) | 空 | `~/src/` |
| `~/src/sh` | `~/src/` | `sh` | `~/src/shop-api/` |
| `/Users/me/` | `/Users/me/` | 空 | `/Users/me/src/` |
| `src/sh`、`~me/src` (空・`~`・`/` で始まるもの・`~/` で始まるもののどれでもない) | 探さない | — | 候補は 0 件で、ウィンドウは出ない |

- 候補の入れる文は、空と `~` を `~/` に読み替えた後の探すディレクトリを `~` を展開せずに使い、名前と `/` を足したものとする
- 探すディレクトリ自身が Git のリポジトリ (直下に `.git` のディレクトリがある) なら、候補は 0 件にしてウィンドウを出さない。例: `~/src/shop-api/` を貼るか打つと、ウィンドウは出ず、Enter で shop-api を登録できる。リポジトリの最上位は「登録」の 4 で登録するパスそのものなので、中を並べても選ぶ理由が無い
- リポジトリかどうかは、そのディレクトリの一覧の応答の最上位の `repository` で決める。初めて読むディレクトリでは、応答が届くまで「ディレクトリを読み込んでいます…」が出る
- リポジトリの中のディレクトリ (例: `~/src/shop-api/docs/`) は、自身に `.git` が無いので中を並べる。見るのは探すディレクトリ自身だけで、親をたどってリポジトリの中かを確かめない。開発者がリポジトリの中まで打ち進めることは少なく、親をたどると 1 文字ごとの読み込みが増えるためである
- 候補は、探すディレクトリの直下のディレクトリと、ディレクトリを指すシンボリックリンクだけにする。ファイルは出さない
- 名前の先頭で始まる名前を、大文字と小文字を区別せずに候補にする。`.` で始まる名前は、名前の先頭が `.` で始まるときだけ出す (例: `~/.c` なら `~/.config/` が出る)
- 並びは名前の順 (大文字と小文字を区別しない。同じなら文字コードの順) とする
- 探すディレクトリの中身は `GET /api/path-candidates` で読み、名前の先頭での絞り込みは画面が行う。中身は、入力欄を開いているあいだ、探すディレクトリの打ったままの文字列ごとに覚える。無かったときと読めなかったときの応答も覚える。入力欄を閉じたら捨て、次に開いたときに読み直す
- 例: `~/src/sh` で Git のリポジトリ `~/src/shop-api/` を選んで Enter を押すと、本文は `~/src/shop-api/` になってウィンドウが閉じる。もう一度 Enter を押すと登録する
- 例: `~/src/sh` で Git のリポジトリでない `~/src/shop-notes/` を選んで Enter を押すと、本文は `~/src/shop-notes/` になり、その中のディレクトリが続けて並ぶ。そのディレクトリを登録するときは、Esc で補完だけを閉じてから Enter を押すか、「登録する」を押す (`features/workspaces.md`「登録先を先に選ぶ」)
- 末尾が `/` のままの本文で登録しても、「登録」の 1 で実際のパスに直すので、`/` の無い本文と同じプロジェクトになる

ウィンドウに出す案内は次のとおりにする。`<探すディレクトリ>` には、打ったままの形 (例: `~/work/`) を入れる。

| 場面 | ウィンドウ |
| --- | --- |
| 探すディレクトリの中身を読んでいる | 「ディレクトリを読み込んでいます…」。空のまま Enter を押したときは「内容が空です。書いてから送ってください」と出す |
| 探すディレクトリが無いか、ディレクトリでない | 候補は 0 件で、ウィンドウは出ない |
| 一致する名前が無い | 候補は 0 件で、ウィンドウは出ない |
| 読む権限が無いか、3 秒で読み切れない | 「ディレクトリを読めません: <探すディレクトリ>」。macOS のプライバシー保護で、`~/Documents` などは読めないことがある |
| API が失敗した (エラーを返したか、つながらない) | 「ディレクトリの一覧を読み込めませんでした: <message>」。そのディレクトリは覚えず、次に語が変わったときに読み直す |
| 中身が 5,000 件で切れていた | 候補の下の段に「項目が多いため、名前の順の先頭 5,000 件から探しています」 |

決定: Git のリポジトリの候補は語を終え、入れたらウィンドウを閉じる
理由: 「登録」の 4 で、リポジトリの中のパスはリポジトリの最上位に直して登録するので、リポジトリより下へ進む理由が無い。続けて中のディレクトリを並べると、その後の Enter が登録でなく候補を入れる動きになる
採らなかった案: どのディレクトリも語を続ける (リポジトリを選んだあと、ウィンドウを閉じないと Enter で登録できない)

決定: 登録先を確定した直後の空のパス欄から、ホームディレクトリの中を並べる
理由: 何も打たずに Ctrl+n と Enter で 1 階層ずつ下りられる
採らなかった案: `/` か `~` を打つまで出さない (ホームから選ぶときも `~/` を打つ手間が残る)

決定: 名前の先頭は大文字と小文字を区別せずに絞る
理由: 会話の入力欄の `@` のパスの候補と同じ絞り方にし、同じ部品で候補を出す (`features/conversation.md`「パスのディレクトリの中」)。macOS の既定のファイルシステムは大文字と小文字を区別しないので、`~/documents` と打っても `~/Documents/` を選べる
採らなかった案: 大文字と小文字を区別する (会話の `@` と打ち方が変わる)

`GET /api/path-candidates` は、登録したプロジェクトの外のディレクトリも読む。返すのはディレクトリの名前と、Git のリポジトリかどうかだけで、ファイルの名前と中身は返さない。接続できる相手は、ターミナルと同じく DESIGN.md「横断規約 > 接続範囲」で絞られる。

### 解除

停止の対象を決めてから解除を書き込むまで、新しい会話と番の開始を断る。解除が完了したあとに、停止の対象から漏れた AI が動き続けるのを防ぐ。解除に失敗したとき、同じ利用枠待ちの会話は自動再開の対象に残る。

解除の確認は対象のプロジェクトと解除ボタンに結び付ける。件数を取得する間に別の操作を始めたら、遅れて応答が届いても確認を出さない。対象や画面が変わったら確認を閉じる。

1. 確認「このプロジェクトの登録を解除しますか? (y / n)」を出す。止める会話があれば「AI を止める会話 <件数> 件があります」を添える。件数は 2 の対象の会話の数で、`GET /api/projects/:id` の `stopTargetCount` から読む。リポジトリのファイルは消さないことも添える
2. y で答えると、ランナーがそのプロジェクトの会話を止める (下の「ランナーへの操作」)。対象は、作業中、質問か許可の確認を待っている、利用枠の戻りを待っている、ランナーの再起動で止まった (`stopped` (`restarted`)) 会話である。バックグラウンドのタスクの数 (`background_tasks`) が 1 以上の `idle` の会話も止める。反応しないタスクだけが残る会話は数が 0 なので対象にしない (`features/runtime.md`「バックグラウンドのタスクの数」)。止め方は会話の停止と同じで、作業は保存する。止めた理由は `user` とし、利用枠の戻りを待つタイマーも外す
3. `projects.removed_at` に時刻を入れる。ツリー、一覧、プロジェクトの画面から外し、そのプロジェクトの会話の通知を取り下げる。取り下げは `features/inbox.md`「ほかの端末の通知を消す」の口を呼ぶ
4. 会話、worktree、ストックは変えない。開いているターミナルも終わらせない
5. 同じパスをもう一度登録しても、止めた会話は自動では続かない。開発者が指示を送ると続く

### 利用量

PC の設定で「利用量を見る」を押すか、`:usage` を実行すると、主のウィンドウに利用枠とトークン数が出る。選んだワークスペースで使った量を、直近 5 時間と直近 7 日の 2 つの期間で比べられる。

| 操作と条件 | 画面に起きること | UI_SKETCH.html の画面 ID |
| --- | --- | --- |
| 利用量を開く | 利用枠の下に「プロバイダー・モデル別の利用量」を表示する。エージェント、プロジェクトの表が続く | pc-usage |
| 直近 7 日に利用がない範囲で開く | 利用枠の表示は残し、「直近 7 日のトークンの記録はありません」と表示する | pc-usage--empty |
| 表の行へ移る | プロバイダー、モデル ID、各期間のトークン数を行単位で検索、選択、コピーできる | pc-usage |

| 見出し | 表示する内容 |
| --- | --- |
| Claude Code（デフォルト）の利用枠 | 「余裕があります」「残りが少なくなっています」「上限に達しました。15:00 に戻ります」「超過分の利用で続けています」のいずれかと確認時刻。記録が無ければ「まだ分かりません。Claude Code のデフォルト接続で利用枠の通知を受けると表示します」 |
| プロバイダー・モデル別の利用量 | 「プロバイダー」「モデル」「直近 5 時間のトークン」「直近 7 日のトークン」の 4 列。実行時のプロバイダーとモデル ID の組ごとに 1 行を出す |
| エージェントごとの利用量 | 「名前」「直近 5 時間のトークン」「直近 7 日のトークン」の 3 列。エージェントの下に「会話」「サブエージェント」「アプリの AI 呼び出し」を字下げする。アプリの呼び出しには用途も付ける |
| プロジェクトと会話ごとの利用量 | 列はエージェントの表と同じ。プロジェクトの下に会話の題名を字下げして並べる。同じ題名でも会話ごとに 1 行を出す |

トークン数は右にそろえ、`features/work-monitor.md`「作業中の会話の表示」の表の「トークンの数」と同じ規則で k・M・B を付ける (例: 999、12.3k、50.0k、2.4M、1.1B)。例えば、7 日間に 12,300 トークン使い、直近 5 時間に使っていなければ、左から「0」「12.3k」と表示する。画面に正確な数は併記せず、行をコピーすると画面と同じ k・M・B 付きの文字が写る。正確な数は API の `tokens5h`・`tokens7d` が返す。列の見出しと単位は読み上げでも区別できるようにする。幅が狭いときは長いモデル ID を欄内で折り返し、行の移動やコピーでは 1 行として扱う (`features/buffer-ui.md`「部品のウィンドウの操作」)。

表の下には、アプリの AI 呼び出しをプロジェクト別の集計に含めないことを示す。会話に結びつかない呼び出しは「すべて」でだけ数えることも添える。

**利用枠の状態**:

- ランナーが `settings` の `usage.rate_limit` に保存するのは、Claude Code の「デフォルト」で受けた `rate_limit_event` の `rate_limit_info` だけである。Ollama Cloud、Fireworks、Codex を使っても、この利用枠の状態と確認時刻を更新しない
- 保存する値は `{ "status": "allowed" | "allowed_warning" | "rejected", "resetsAt": <Unix ミリ秒 | null>, "overageStatus": <文字列 | null>, "observedAt": <Unix ミリ秒> }` とする。`resetsAt` にはイベントの Unix 秒を 1000 倍して入れる
- 画面の文は `status` から決める。`rejected` でも、`overageStatus` が `allowed` か `allowed_warning` なら「超過分の利用で続けています」とする (DESIGN.md「既知の制約」の利用枠切れの判定と同じ規則)
- `resetsAt` を過ぎていれば「戻る時刻を過ぎました。Claude Code のデフォルト接続で次の通知を受けると更新します」を添える
- 利用量の画面では、利用枠の割合などを示す実験的な情報 (`usage_EXPERIMENTAL` で始まるもの) と、型の定義に無い項目を使わない。実験的な問い合わせを使うのは、ステータス行の利用枠の使用率だけである (`features/status-line.md`「利用枠の取り方」)

**数える記録**

トークン数は、入力、出力、キャッシュの作成と読み取りの合計である。各記録のトークン数を、プロバイダーとモデルの表、エージェントの表でそれぞれ 1 回ずつ数える。2 つの表は同じ利用量を別の観点で示すため、両方の合計を足さない。

| 記録 | エージェントの内訳 | 数える値 | プロジェクトの集計 | ワークスペースを選んでいるとき |
| --- | --- | --- | --- | --- |
| 会話の番の終わり (`turn_end`) | 会話 | その番の `usage`。Claude Code では主の会話の `result.usage` を使う。モデル別に分ける規則は次の節に従う | 数える | いちばん上の会話のプロジェクトが範囲に入るときだけ数える |
| 子の実行に対応する `subagent_usage` の行がある | サブエージェント | 確定した `usage_by_model` の各モデルの分。未確定なら数えない | 確定した分を数える | 番の終わりと同じ |
| 子の終了記録 (`subagent_ended`) に対応する `subagent_usage` の行がない | サブエージェント | `subagent_ended.tokens` があればその回の分。無ければ数えない | 記録のある分を数える | 番の終わりと同じ |
| 会話に結びつく `completion_usage` | アプリの AI 呼び出しと用途の行 | 1 回きりの呼び出しの分 | 数えない | 番の終わりと同じ |
| 会話に結びつかない `completion_usage` | アプリの AI 呼び出しと用途の行 | 1 回きりの呼び出しと改善案の AI のセッションの応答 1 回の分 | 数えない | 数えない。「すべて」のときだけ数える |

- Claude Code の子は、確定した発言を一度ずつ数え、モデルごとにまとめた内訳を使う。会話 ID と開始記録の番号で子の 1 回を区別する。内訳が未確定でも、回全体の値や終了通知の合計を代わりに使わない。記録方法は `features/runtime.md`「サブエージェントの記録」に従う
- アプリが AI を呼ぶとき (1 回きりの呼び出しと改善案の AI のセッション) の記録は `features/runtime.md`「アプリの AI 呼び出しの利用量の記録」に従う。会話に結びついても番の分には含めない
- スレッドの分は元の会話をたどり、いちばん上の会話とそのプロジェクトに数える。スレッドの行は作らない
- 各期間には、集計時刻から 5 時間前または 7 日前ちょうどの記録も含める。時刻は番とアプリの AI 呼び出しでは各記録の `created_at` を使う。子は終了時刻で数える。`subagent_usage` がある回では `end_seq` が指す記録の時刻を使う。前景で動いた子の終了通知がないときは、起動ツールの結果がこれに当たる
- 過去の利用量は DESIGN.md「Claude の接続先とモデルの移行」に従う。移行先のエージェントに付け替えない

**プロバイダーとモデルの決め方**

プロバイダーは実行時に選んだ接続先、モデルは実際の応答の ID である。Claude Code の「デフォルト」は端末の接続設定に従う。接続先の URL や事業者を推測せず「デフォルト」にまとめる。プロバイダーが同じでもモデル ID が違えば行を分ける。モデル ID が同じでもプロバイダーが違えば別の行にする。Ollama Cloud か Fireworks を使った Claude Code の番は、モデルの表ではその接続先、エージェントの表では Claude Code に数える。

| 実行時の記録 | API の `provider` | 表示 |
| --- | --- | --- |
| Claude Code の「デフォルト」。接続先を選べなかった時期の Claude Code も含む | `default` | デフォルト |
| Ollama Cloud | `ollama-cloud` | Ollama Cloud |
| Fireworks | `fireworks` | Fireworks |
| Codex | `openai` | OpenAI |
| プロバイダーを特定できない | `null` | 不明 |

番の接続先は `turn_end.agent` から読む。モデル別の表では `usage_by_model` があればその内訳だけを使い、無ければ `agent.model` の行に `usage` を足す。エージェント別とプロジェクト別の表には `usage` だけを足す。子は「数える記録」の表で選んだ記録、アプリの AI 呼び出しは `completion_usage` の接続先とモデルを使う。

過去の番に `agent` 自体がないときは、エージェントの内訳を「不明」(`agents[].agent` が null) として最後に置く。このときプロバイダーとモデルも「不明」とする。過去の記録にモデル ID がなければ、API は `model` に `null` を返し、画面はモデルの列に「不明」と表示する。分かる方の値は残す。今の設定やモデル名の一部から過去のプロバイダーを推測しない。親のモデルで子の不明なモデルを補わない。

7 日間のトークン数が多い順に並べる。同じなら `provider`、次にモデル ID の文字コード順とし、各項目の `null` は値のあるものの後に置く。

**表示範囲**:

- 表示範囲の絞り方は、上の表の「ワークスペースを選んでいるとき」の列と `features/workspaces.md`「表示範囲を指定する読み取り」に従う。「すべて」は `workspaceId` を付けない読み取りである
- 解除したプロジェクトの会話に結びつく記録は、「すべて」のときも数えない

決定: 会話に結びつかないアプリの AI 呼び出しは、「すべて」の表示でだけ数える
理由: タスクの分類・教訓をまとめる呼び出し・改善案・ハーネスの差分の検査は、複数のプロジェクトの会話かアプリ全体を扱うので、1 つのワークスペースに振り分けられない。表示範囲で絞ってから数える決まり (USECASES.md の US-002) を守るには、範囲を選んでいるときに外すしかない
採らなかった案: ワークスペースを選んでいても常に数える (選んだ範囲の外の利用量が混ざり、US-002 の決まりに反する)

**エージェントごとの利用量の並びと用途**:

- エージェントの行は「Claude Code」「Codex」「DeepSeek Harness」(過去の利用分)、「不明」の順に並べる。直近 7 日のトークンが 0 のエージェントは出さない
- 内訳の行は「会話」「サブエージェント」「アプリの AI 呼び出し」の順に並べ、直近 7 日のトークンが 0 の行は出さない。用途の行は、直近 7 日のトークンの多い順に並べ、同じなら下の表の順とする
- 用途の行の名前は、`completion_usage` の `purpose` から次の表で決める

| `purpose` | 用途の行の名前 |
| --- | --- |
| `title` | 会話の題名 |
| `task_category` | タスクの分類 |
| `timeline_report` | タイムラインの定期レポート |
| `lesson_extract` | 教訓を拾う |
| `lesson_consolidate` | 教訓をまとめる |
| `improvement_group`、`improvement_edits`、`improvement_reapply_edits`、`improvement_comment_reply`、`improvement_failure_reply`、`criteria_update`、旧い `improvement_files`・`improvement_comment_files`・`improvement_failure_files`・`improvement_reapply_files` | 改善案の AI のセッション (改善案を作る・コメントへの返信・失敗を AI と直す会話・当て直し・基準の見直し。旧い 4 つは前の版の呼び出し) |
| `harness_diff` | ハーネスの差分の検査 |
| 上のどれでもない値 | その他 |

## API

共通のエラー応答と接続範囲は DESIGN.md「横断規約 > エラー応答」「横断規約 > 接続範囲」参照。この機能だけのエラーのコードは無い。

### POST `/api/projects`

- リクエスト: `{ "workspaceId": "01J...", "path": "~/src/shop-api", "name": "shop-api" }`。`name` は省略できる
- `workspaceId` は必須とする。新規も、解除したものを戻す復元も、指定した所属先に入れる。省略と不正な形式は 400、存在しない所属先は 404 とする (`features/workspaces.md`「名前と所属」)
- 応答: 201 (新しく登録) か 200 (解除したものを戻した)

```json
{
  "project": { "id": "01J...", "name": "shop-api", "path": "/Users/me/src/shop-api", "defaultBranch": "main" },
  "restored": false,
  "notes": ["リポジトリの最上位のパスで登録しました"]
}
```

- 400 `invalid_input` — 「登録」のパス規則に合わない、パスが無い、ディレクトリでない、Git がリポジトリかを確かめられない (例: 所有者の違うリポジトリを Git が拒んだ)、worktree を指した、名前が規則に合わない、既定ブランチを決められない
- 409 `conflict`: 同じパスが登録中 / 名前が登録中のほかのプロジェクトと重なる

### GET `/api/path-candidates`

登録の入力欄の補完のために、ディレクトリの直下のディレクトリの一覧を返す (「登録のパスの補完」)。

- リクエスト: クエリの `directory` に探すディレクトリを打ったままの形で渡す (例: `/api/path-candidates?directory=~/src/`)
- `directory` は `/` か `~/` で始まり、`/` で終わる。`~/` はサーバーを動かすユーザーのホームディレクトリから解く
- 200:

```json
{ "entries": [{ "name": "shop-api", "repository": true }, { "name": "shop-notes", "repository": false }], "truncated": false, "status": "listed", "repository": false }
```

- `entries` は直下のディレクトリと、ディレクトリを指すシンボリックリンクのすべてで、`.` で始まる名前も含む。ファイル、ファイルを指すリンク、先の無いリンクは入れない。名前の先頭での絞り込みは画面が行う
- `entries` の `repository` は、その項目の直下に `.git` のディレクトリがあるとき真である。`.git` がファイルのときと、`.git` を確かめられないとき (権限が無いなど) は偽にする
- 最上位の `repository` は、探すディレクトリ自身の直下に `.git` のディレクトリがあるとき真である。決め方は `entries` の `repository` と同じで、`missing` と `unreadable` のときは偽にする
- 並びは名前の順 (大文字と小文字を区別しない。同じなら文字コードの順) で、5,000 件で切る。画面の候補の並びと同じ順で切るためである。切ったときは `truncated` を真にする
- `status` は次のどれかである。`missing` と `unreadable` のとき、`entries` は空である
  - `listed`: 読めた
  - `missing`: 探すディレクトリが無いか、ディレクトリでない
  - `unreadable`: 読む権限が無いか、一覧を読んで各項目がディレクトリか・`.git` があるかを確かめるまでを 3 秒で終えられなかった。応答しないボリュームを読んで、候補が出ないまま待ち続けるのを防ぐためである
- 400 `invalid_input`: `directory` が上の形でない (`message` は「パスは / または ~/ で始まり、/ で終わる形で指定してください。」)。`directory` が NUL か改行を含む (`message` は「パスに改行と NUL は書けません。」)

決定: 書きかけの本文ではなく、探すディレクトリを受け取り、直下の一覧をすべて返す
理由: 打つたびに候補を絞り直すので、画面がディレクトリごとに一覧を覚えて手元で絞れば、名前を 1 文字打つたびにディレクトリを読み直さずに済む。会話の `@` のパスの候補と同じ形にし、画面の同じ部品で覚える (`features/conversation.md`「GET /api/conversations/:id/directory」)
採らなかった案: 書きかけの本文を受け取り、絞った候補を返す形のまま、打つたびに呼ぶ (1 文字ごとにディレクトリを読み、応答の順が入れ替わると古い候補が出る)。会話の `GET /api/conversations/:id/directory` を使う (登録の欄には会話が無く、Git のリポジトリかどうかも返さない)

### GET `/api/projects/:id`

設定画面に保存値と実際に使う値を返す。例は、エージェントを全体から引き継ぎ、プロジェクトで Ollama Cloud を選んだ場合である。

```json
{
  "id": "01J...", "name": "shop-api", "path": "/Users/me/src/shop-api",
  "defaultBranch": "main", "permissionMode": "bypassPermissions",
  "agent": null, "apiProvider": "ollama-cloud",
  "model": "deepseek-v4.1-flash:1214", "modelApiProvider": "ollama-cloud",
  "resolvedAgent": "claude", "resolvedApiProvider": "ollama-cloud",
  "resolvedModel": "deepseek-v4.1-flash:1214",
  "stopTargetCount": 2, "settingsRevision": 3
}
```

- `agent`・`apiProvider`・`model` は保存値で、`null` は「全体の設定と同じ」を表す。`modelApiProvider` は個別にモデルを保存したときの接続先である
- `resolvedAgent`・`resolvedApiProvider`・`resolvedModel` は `features/agent.md`「全体の設定からプロジェクトの値を求める」で求める。`resolvedApiProvider` は Claude Code なら `default`、`ollama-cloud`、`fireworks` のどれか、Codex なら `null` である
- 全体の設定が変わり、保存したモデルの接続先と今の接続先が違う間は、保存したモデルを候補や現在値として表示しない。実際に使うモデルを表示し、元の組に戻るまで個別の指定を残す。開発者がモデルを選び直せば、その指定を置き換える
- `stopTargetCount` は「解除」で止める会話の数である。登録先は `GET /api/workspaces` の `projectIds` で照合する
- `settingsRevision` はプロジェクトごとに 0 から始まる。設定の変更、解除、再登録と同じトランザクションで 1 増やす
- 解除したプロジェクトは 404 `not_found` を返す。解除した時点の `settingsRevision` は応答ヘッダー `x-mantra-project-settings-revision` に入れる

### PATCH `/api/projects/:id`

所属を移すときは `{ workspaceId, expectedWorkspaceId }` だけを送る。両方の ID が必要で、ほかの設定との混在や形式違反は 400、移動先がなければ 404 とする。保存時の所属が想定と違えば 409 とする。

ほかの設定では `name`、`defaultBranch` と「AI の実行」の 4 項目 (`agent`、`apiProvider`、`model`、`permissionMode`) の変更を受ける。項目の省略と `null` を区別する。要求の内容をまとめて検査し、すべて通ったときだけ 1 回のトランザクションで保存する。

| 「AI の実行」で変えるもの | 要求の例 | 保存の決まり |
| --- | --- | --- |
| エージェントを全体に合わせる | `{"agent":null}` | エージェント、API プロバイダー、モデルをすべて null にする。`apiProvider` や `model` を一緒に指定すると 400 |
| エージェントを個別に指定する | `{"agent":"codex"}` | エージェントを替えるとき、省いた接続先とモデルは null に戻す |
| API プロバイダーを個別に指定する | `{"apiProvider":"ollama-cloud","model":"deepseek-v4.1-flash:1214"}` | Claude Code で選べる。接続先を変えてモデルを省いたときは Ollama Cloud と Fireworks ならその接続先の既定の ID、「デフォルト」なら null を保存する |
| API プロバイダーを全体に合わせる | `{"apiProvider":null}` | 接続先とモデルを null に戻す |
| モデルだけを変える | `{"model":"sonnet"}` | 今の組で使えるモデルの ID を保存する。`null` なら個別の指定を解除する |

個別のモデルと一緒に、そのモデルを選んだときの接続先を `projects.model_api_provider` に保存する。保存する値はサーバーが組から決める。Claude Code で個別のモデルを選んだ場合は `default`、`ollama-cloud`、`fireworks` のどれかとする。Codex の場合も、モデルの個別指定を外した場合も `null` にする。

上の表は変更する値だけを示す。AI の設定を変更するときは次の照合用の 4 項目を必須とする。ほかの設定の変更には不要である。

- `expectedAgent` と `expectedApiProvider` は、選択時のプロジェクトの保存値である。継承中は null を渡す。
- `expectedResolvedAgent` と `expectedResolvedApiProvider` は、選択時に全体の設定を反映した変更前の実効値である。
- サーバーは保存のトランザクションで最新の全体設定を読み、変更前の保存値と実効値をそれぞれ照合する。不一致は 409 とし、何も保存しない。一致したときだけ、要求を反映した後の組とモデルを検査する。

- 成功時は所属の移動も含めて 200 で GET `/api/projects/:id` と同じ形を返す
- 値が「設定の項目」の範囲外、または指定した既定ブランチが無ければ 400 `invalid_input` を返す
- 名前が重なるか、選択時の保存値か実効値と一致しなければ 409 `conflict` を返す。要求の一部も保存しない
- Codex への変更時にランナーの対応を確認できなければ 503 `runner_unavailable` を返す。旧ランナーには更新を案内する (`features/runtime.md`「画面のサーバーからランナーへの操作」)
- Ollama Cloud か Fireworks を選ぶときの検査は「PUT `/api/settings/agent`」と共通である

### PUT `/api/settings/agent`

`agent`、`apiProvider`、`model` の 3 項目を必須とし、まとめて `settings` に保存する。成功時は保存した 3 項目を 200 で返す。`GET /api/settings` の `defaultAgent` も同じ形である。

| `agent` | `apiProvider` | `model` |
| --- | --- | --- |
| `claude` | `default` | `null` (Claude Code の既定)、`opus`、`sonnet`、`haiku` |
| `claude` | `ollama-cloud` | Ollama Cloud で使えるモデルの ID。選択時の既定は `deepseek-v4.1-flash:1214` |
| `claude` | `fireworks` | `deepseek-v4p1-flash-1214-ultrafast` だけ |
| `codex` | `null` | `null` (Codex の既定) または Codex のモデル ID。英数字と `.`・`_`・`:`・`-` で 1〜100 字 |

組が合わない値は 400 `invalid_input` で断る。Ollama Cloud か Fireworks を選ぶときは、ランナーでその接続先のキーの有無を確かめる。モデルは既定も含めて `features/agent.md`「モデルの一覧」の候補と照合する。キーが無い場合と、使えないモデルを指定した場合は 400 `invalid_input` を返す。ランナーに接続できない場合は 503 `runner_unavailable` とする。一覧が読めないときの例外は「設定の保存」に従う。どの場合も失敗時は保存値を変えない。

### DELETE `/api/projects/:id`

- 応答: 200 `{ "stoppedConversationIds": ["01J..."] }`
- 404 `not_found`: 無いか、もう解除してある
- 409 `conflict`: 同じプロジェクトの解除か番の開始と重なった。状態を確かめてから、もう一度操作できる
- 503 `runner_unavailable`: ランナーにつながらず、AI を止められない。解除しない

### ランナーへの操作

`src/shared/ipc.ts` に次を足す (`features/runtime.md`「画面のサーバーからランナーへの操作」)。

| メソッド | パス | 用途 | 主な入力 | 主な出力 |
| --- | --- | --- | --- | --- |
| POST | `/flow/projects/:id/stop` | 解除の前に、そのプロジェクトの会話を止める (「解除」の 2) | なし | `stopped_conversation_ids` |

- 画面のサーバーは、この操作が成功してから `projects.removed_at` を書く。失敗したら解除しない
- 止める会話が 0 件でも成功にする

### GET `/api/usage`

集計の範囲は `features/workspaces.md`「表示範囲を指定する読み取り」と、本書「利用量」の「表示範囲」に従う。

応答は利用枠と、プロバイダー・モデル別、エージェント別、プロジェクト別のトークン数を返す。各行の `tokens5h` は直近 5 時間、`tokens7d` は直近 7 日の合計である。該当する記録がなければ `models`、`agents`、`projects` は空の配列になる。

```json
{
  "rateLimit": null,
  "now": 1764111000000,
  "models": [
    { "provider": "ollama-cloud", "model": "deepseek-v4.1-flash:1214", "tokens5h": 2400000, "tokens7d": 1180000000 },
    { "provider": "default", "model": "claude-haiku-4-5-20251001", "tokens5h": 50000, "tokens7d": 400000 },
    { "provider": "openai", "model": null, "tokens5h": 0, "tokens7d": 12300 }
  ],
  "agents": [
    {
      "agent": "claude",
      "total": { "tokens5h": 2450000, "tokens7d": 1180400000 },
      "conversations": { "tokens5h": 900000, "tokens7d": 1176000000 },
      "subagents": { "tokens5h": 1500000, "tokens7d": 4000000 },
      "appCalls": {
        "tokens5h": 50000, "tokens7d": 400000,
        "purposes": [
          { "purpose": "title", "tokens5h": 50000, "tokens7d": 400000 }
        ]
      }
    },
    {
      "agent": "codex",
      "total": { "tokens5h": 0, "tokens7d": 12300 },
      "conversations": { "tokens5h": 0, "tokens7d": 12300 },
      "subagents": { "tokens5h": 0, "tokens7d": 0 },
      "appCalls": { "tokens5h": 0, "tokens7d": 0, "purposes": [] }
    }
  ],
  "projects": [
    {
      "projectId": "01J...", "name": "shop-api",
      "total": { "tokens5h": 2400000, "tokens7d": 1180012300 },
      "conversations": [
        { "conversationId": "01K...", "title": "注文 CSV の文字化けを直す", "tokens5h": 2400000, "tokens7d": 1180000000 },
        { "conversationId": "01L...", "title": "エラー処理の調査", "tokens5h": 0, "tokens7d": 12300 }
      ]
    }
  ]
}
```

- `rateLimit` は利用枠の記録が無ければ `null`。記録があれば `status`、`resetsAt`、`observedAt` と `usingOverage` を返す。`usingOverage` は `overageStatus` が `allowed` か `allowed_warning` のときに真とする
- `models` の各行には `provider`、`model`、`tokens5h`、`tokens7d` を入れる。値と順序は「プロバイダーとモデルの決め方」に従う。`model` はモデル ID の文字列か `null` である
- `agents` の `total` は `conversations`・`subagents`・`appCalls` の和である。どちらの期間でも、各エージェントの `total` の合計と `models` の合計は一致する
- `purposes` では「利用量」の表で「改善案を作る」に当たる用途を `improvement`、「その他」を `other` とし、ほかは記録した用途の値を使う。直近 7 日のトークンが 0 の用途は返さない
- `projects` の `total` はそのプロジェクトの `conversations` の和である。各会話にはスレッドの分も含める
- 直近 7 日のトークン数が 0 の組、エージェント、プロジェクト、会話の行は返さない

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 設定の項目の検査と既定値、パスの受け付けの規則。登録のエラーの種類から Git のリポジトリでないことを外す | ドメイン | `src/server/modules/workspace/domain/project-settings.ts` | 足す |
| プロジェクトの設定を読み、保存値と実際に使う値を返す → projects, settings | インフラ、共有 | `src/server/modules/workspace/adapter/project-repository.ts`、`src/shared/api/project.ts` | 足す |
| 接続先とモデルの組の検査、全体の設定から使う値を求める規則 | 共有 | `src/shared/agent.ts`、`src/shared/settings/default-agent.ts` | 足す |
| 登録のパスの補完の規則 (探すディレクトリの形の検査、直下のディレクトリの名前の順の並びと 5,000 件の上限、`missing` と `unreadable` の応答) | ドメイン | `src/server/modules/workspace/domain/path-candidates.ts` | 足す |
| 登録・戻す → projects | ユースケース | `src/server/modules/workspace/usecase/register-project.ts` | 足す |
| 登録のパスを実際のパスにし、ディレクトリでなければ断る (`resolvePath`) | インフラ (`ProjectDependencies` の口) | `src/server/modules/workspace/adapter/project-dependencies.ts` | 足す |
| 登録の API のエラーの種類と HTTP の状態の対応から、Git のリポジトリでないことを外す | API ハンドラ | `src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| 登録欄のパスの横の添え書き「Git リポジトリかディレクトリ」 (`features/workspaces.md`「登録先を先に選ぶ」) | UI | `src/front/components/WorkspacePicker.tsx` | 足す |
| 登録のパスの候補を返す (探すディレクトリの直下を読み、ディレクトリと `.git` の有無を確かめ、規則に当てる) | ユースケース | `src/server/modules/workspace/usecase/list-path-candidates.ts` | 足す |
| 設定を読む、変える → projects | ユースケース | `src/server/modules/workspace/usecase/get-project.ts`、`src/server/modules/workspace/usecase/update-project.ts` | 足す |
| 解除 → projects (通知の取り下げは `features/inbox.md` の口を呼ぶ) | ユースケース | `src/server/modules/workspace/usecase/unregister-project.ts` | 足す |
| 全体の AI の設定の検査と保存 → settings | ユースケース | `src/server/modules/settings/usecase/set-default-agent.ts` | 足す |
| 全体の AI の設定の入出力、モデルの問い合わせと設定の配信 | 共有、API ハンドラ | `src/shared/settings/settings-schema.ts`、`src/server/modules/settings/adapter/routes.ts`、`src/server/modules/settings/adapter/dependencies.ts`、`src/server/modules/settings/domain/ports.ts` | 足す |
| 「全体」の「AI の実行」の選択肢と保存 | UI | `src/front/pages/settings.tsx`、`src/front/lib/settings-store.ts` | 足す |
| 一括適用の確認、配信でのプロジェクト設定の読み直し、モデルの問い合わせ | UI | `src/front/components/settings/project-section.tsx`、`src/front/lib/project-settings-api.ts` | 足す |
| git の実行 (最上位のパス、既定ブランチ、ブランチの有無)。最上位のパスを得られず、Git の出力が `not a git repository` を含むときは、Git のリポジトリでないことを結果として返す。偽の git (`src/test/fake-git.ts`) も同じ形にする | インフラ (git の Port) | `src/server/modules/workspace/adapter/git-cli.ts` | 足す |
| ディレクトリの直下の名前と種類、`.git` の有無 (直下の項目と、探すディレクトリ自身) を読む。名前で絞る引数を外し、直下のディレクトリをすべて確かめる。`.git` を確かめられない項目は偽にする。一覧と確かめを合わせて 3 秒で打ち切る (ホームディレクトリの置き換えは登録のパスと共有する)。直下を読む処理と 3 秒の打ち切りは、会話の入力欄の `@` の候補と共有する `directory-reader.ts` を使い、ディレクトリだけを残す (`features/conversation.md`「実装の配置」) | インフラ (`ProjectDependencies` の口) | `src/server/modules/workspace/domain/project-settings.ts`、`src/server/modules/workspace/adapter/project-dependencies.ts` | 足す |
| 利用量の集計 (期間、プロバイダーとモデル別の合計、エージェントとプロジェクトの内訳) → conversation_events, subagent_usage, completion_usage, conversations, projects, settings | ドメイン / ユースケース | `src/server/modules/conversation/domain/usage.ts`、`src/server/modules/conversation/usecase/get-usage.ts` | 足す |
| プロジェクトと登録のパスの候補 | API ハンドラ | `src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| ワークスペースと期間で絞った記録、子の終了記録とモデル別の内訳の照合 → conversation_events, subagent_usage, completion_usage, conversations, projects, settings | API ハンドラ、インフラ | `src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| 解除の前に会話を止める (`/flow/projects/:id/stop`) → conversations, conversation_events | ユースケース | `src/runner/modules/flow/usecase/stop-project.ts` | 足す |
| 解除で止める会話の条件 (`stopTargetCount` と `/flow/projects/:id/stop` が使う) → conversations | 共有 | `src/shared/project/stop-targets.ts` | 足す |
| 利用枠の状態を保存する → settings (`features/runtime.md` のランナーの会話の実行が作る。本機能は保存した値を読む) | ユースケース | `src/runner/modules/conversation/usecase/record-rate-limit.ts` | 足す |
| 入出力の Zod のスキーマ (登録のパスの候補の `directory` と、`entries`・`truncated`・`status`・最上位の `repository` の応答を含む) | 共有 | `src/shared/api/project.ts`、`src/shared/api/usage.ts` | 足す |
| 登録のパスの候補を問い合わせる (探すディレクトリを渡して直下の一覧を受け取る) | UI | `src/front/lib/project-settings-api.ts` | 足す |
| 登録のパスの語の読み方と絞り込みの property テスト | テスト | `src/front/components/settings/path-completion.prop.test.ts` | 足す |
| パスの語の解釈、候補と案内の組み立て。登録欄に渡す候補はディレクトリごとに覚えて絞り込む。欄と補完の接続は `features/workspaces.md`「実装の配置」に従う | UI | `src/front/components/settings/path-completion.ts` | 足す |
| プロジェクトの各項目。設定画面に欄とボタンを渡し、変更を項目ごとに保存する。解除の確認は操作したボタンとプロジェクトで照合する | UI | `src/front/components/settings/project-section.tsx` | 足す |
| 設定の項目、選択肢、範囲と単位の定義。表示値と API の値の変換 | UI | `src/front/components/settings/project-setting-values.ts` | 足す |
| 選んだ組と設定の版の確認、保存中の項目の引き継ぎ | UI | `src/front/components/settings/project-details.ts`、`src/front/components/settings/field-saves.ts` | 足す |
| 全体とプロジェクトの設定の変更 | E2E | `e2e/agent-settings.spec.ts` | 足す |
| 利用量の画面。プロバイダーとモデル、エージェントと用途、プロジェクトの内訳。トークン数は共有の表記で k・M・B を付けて書く | UI | `src/front/pages/usage.tsx` | 足す |
| 作業中の表示と利用量の画面で共有するトークン数の表記。規則は `features/work-monitor.md`「作業中の会話の表示」の表の「トークンの数」による | 共有 | `src/shared/activity/stage.ts` | 足す |
| 設定から利用量を開き、接続先の変更前後のトークン数を確かめる | E2E | `e2e/conversation-agent.spec.ts` | 足す |
| 利用量の集計、API と画面の確認 | テスト | `src/server/modules/conversation/domain/usage.prop.test.ts`、`src/server/modules/conversation/adapter/usage.test.ts`、`src/front/pages/usage.test.tsx` | 足す |

設定の列と移行は DESIGN.md「データスキーマ」「Claude の接続先とモデルの移行」に従う。

## エッジケースの決定

1. **空・最小データ**: プロジェクトが 0 件のときの表示と登録は `features/operations.md`「開く先」に従う。直近 7 日の合計が 0 なら「利用量」の記録がないときの案内を出す。登録先を確定してパス欄が空なら、ホームディレクトリの直下を補完のウィンドウに出す
2. **上限・境界値**: 名前は 1〜40 字とする。Git のリポジトリでないディレクトリは、ホームディレクトリのような大きなディレクトリでも、その中の Git のリポジトリと重なっていても登録できる。開発者が自分で選んで登録するもので、通常の利用では起きない組み合わせなので、専用の検査は設けない。登録のパスの候補は 1 つのディレクトリで 5,000 件まで返し、補完のウィンドウに並べるのは 100 件までとする (`features/buffer-ui.md`「補完のウィンドウ」)。期間の境目は「今の時刻 − 5 時間」「今の時刻 − 7 日」ちょうどを含む。プロバイダーとモデルの組の数に上限は設けない。利用量の画面のトークン数の境目は `features/work-monitor.md`「エッジケースの決定」に従う
3. **エラー時に利用者へ見えるもの**: 登録、設定、利用量の取得に失敗したら `message` をエラーのメッセージに出す。利用量を読めなければ空の表で代用せず、開き直すと再び取得する。登録に失敗しても登録先とパスを残す。設定の欄の戻し方は「設定の保存」と `features/buffer-ui.md`「値の欄」に従う。登録のパスの補完で、探すディレクトリが読めないときと API が失敗したときは、エラーのメッセージではなく、補完のウィンドウに案内を出す。探すディレクトリが無いときと、探さない形の本文では、ウィンドウを出さない (「登録のパスの補完」)。接続範囲は DESIGN.md「横断規約 > 接続範囲」参照
4. **並行操作・二重実行**: 登録中のパスには `conflict` を返す。所属や選択時の保存値の競合は 409 とする。AI の設定の保存中は「設定の保存」に従い、ほかの設定は項目ごとに後から書いた値が残る。書いている欄の値は、配信で読み直しても書き換えない (`features/buffer-ui.md`「値の欄」)。登録のパスの補完は読むだけなので、ほかの操作と重なっても互いに影響しない。読み込みを待つあいだも打てて、前のディレクトリの応答が後から届いても、そのディレクトリの覚えた中身になるだけで、いま打っている語の候補は変えない
5. **再表示時の整合**: 設定の画面は、開くたびと、配信の `inbox` の `changed` の `project_ids` に開いているプロジェクトがあるたびに、GET `/api/projects/:id` を読み直す。利用量の画面は開くたびに集計する。表示中の再集計は所属の変更時だけ行う。登録のパスの候補のディレクトリの中身は、入力欄を開いているあいだだけ覚え、次に開いたときに読み直す
6. **表示の寿命**: 利用枠は「利用量」で対象にした次のイベントを受けるまで同じ表示を残す。登録のパスの補完のウィンドウの寿命は `features/buffer-ui.md`「補完のウィンドウ」に従う
7. **送る前のデータ**: 設定の書きかけはブラウザだけに置く。文字と数値の編集をやめる条件は `features/operations.md`「設定の画面」、登録先とパスを保つ条件は `features/workspaces.md`「登録先を先に選ぶ」に従う
8. **状態の移り変わり**: プロジェクトは 登録中 → (解除) → 解除済み → (同じパスで登録) → 登録中 と移る。Git のリポジトリでないプロジェクトを解除して戻すと、既定ブランチは空のまま戻る。登録した後でそのディレクトリを Git のリポジトリにしたときは、設定で既定ブランチを入れる。ブランチがあれば保存できる
9. **自動で進むこと**: 設定の変更は AI を始めない。利用枠の状態の保存は、AI の実行のイベントだけをきっかけにする。登録のパスの補完は、まだ覚えていないディレクトリの語になったときだけディレクトリを読み、1 文字打つたびには読まない
10. **端末と画面をまたぐこと**: 設定はサーバーに置き、どの端末でも同じにする。開いている設定の対象とフォーカスはブラウザのタブごとに持つ (方針 P3)
11. **並びと数え方**: 利用量の組とエージェントの並びは「利用量」に従う。プロジェクトとその中の会話は直近 7 日のトークンが多い順に並べる。同数なら名前順、同じ題名の会話は作成順にする。登録のパスの候補は名前の順 (大文字と小文字を区別しない。同じなら文字コードの順) に並べる
12. **既存への波及**:
    - 全体やプロジェクトで DeepSeek Harness を明示した設定は、Claude Code の「デフォルト」でモデルを指定しない設定に移す。移行した設定で、過去の会話やスレッドの記録を書き換えない。過去のトークン数は「利用量」に従って数える
    - 旧ランナーから接続先の利用可否を取得できないときは、Ollama Cloud と Fireworks を選択できない。Codex への変更は「PATCH `/api/projects/:id`」の確認に従う
    - 「AI の実行」の 3 項目は両タブで検索できる。最初のフォーカスは `features/operations.md`「開く先」に従う。候補と保存値に合わせ、`project-setting-values.test.ts`、`project-setting-values.prop.test.ts`、`project-section.test.tsx`、`settings.test.tsx` と `e2e/agent-settings.spec.ts` の前提をそろえる
    - 全体とプロジェクトの保存、モデルの問い合わせを扱う `settings.integration.test.ts` と `project-routes.test.ts` の入力と応答を合わせる。利用量のテストでは `usage.prop.test.ts`、`usage.test.ts`、`usage.test.tsx` の前提を新しい集計と列に合わせる
    - 利用量の画面のトークン数の表記に合わせて、`src/front/pages/usage.test.tsx` と `e2e/agent-settings.spec.ts` の数字の期待値を単位付きの表示にする。`src/shared/activity/stage.test.ts` のトークン数のテストに 1,000,000,000 以上の境目を足す。`src/shared/activity/stage.prop.test.ts` のトークン数の property テストの生成範囲を 1,000,000,000 以上まで広げ、読み戻しの接尾辞と単位の対応に `B` を足す。`docs/design/UI_SKETCH.html` の pc-usage の見本の値を単位付きの表示にする。本書「GET `/api/usage`」の応答例の見本の値も同じ数値にする (応答の値は数値のまま)

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-001）登録先を 1 つ確定してからパスを補完して登録すると、そのワークスペースに切り替わり、ツリーと設定にプロジェクトが出る | E2E |
| （US-001）左のツリーと設定のどちらから登録を始めても、パスの候補を Esc で閉じ、もう一度 Esc を押すと登録せずに元のボタンへ戻る | E2E |
| （US-001）登録先の確定後にホーム直下の候補を絞れる。Ctrl+n / Ctrl+p か ↓ / ↑ で選んで Enter を押すとパスが入る。リポジトリ以外は子の候補が続く | 単体 |
| （US-001）登録の入力欄で Git のリポジトリの候補を選んで Enter を押すと、ウィンドウが閉じ、もう一度 Enter を押すとそのリポジトリが登録される | 単体 |
| （US-001）Git のリポジトリでないディレクトリを指定すると、そのパスのまま既定ブランチが空のプロジェクトとして登録され、プロジェクトのディレクトリで会話を始められる | 結合 |
| （US-001）Git のリポジトリでないプロジェクトで worktree を作って会話を始めると、会話は始まらずエラーのメッセージが出る | 結合 |
| （US-001）ファイルのパスを指定すると、ディレクトリではないことが表示され、登録されない | 結合 |
| （US-001）プロジェクトを解除すると、プロジェクトの一覧から外れ、リポジトリのファイルは消えない | 結合 |
| （US-043）プロジェクトのモデルと許可の扱いを設定すると、次に始まる AI からその設定で動く | 結合 |
| （US-043）設定の許可の扱いで Enter を押すと選択肢が開き、選ぶとその値で保存される | 単体 |
| （US-061）利用量を開くと、会話とプロジェクトごとの利用量が表示される | 結合 |
| （US-095）PC の設定で「利用量を見る」を押すと、プロバイダーとモデルの組ごとに直近 5 時間と直近 7 日のトークン数が表示される | E2E |
| （US-095）金額を含む過去の記録があっても、利用量と会話の状況には料金が出ず、トークン数は引き続き集計される | 結合 |
| （US-095）同じモデルでもプロバイダーが違えば別の行に分かれ、過去の記録で分からない項目だけが「不明」と表示される | 結合 |
| （US-095）サブエージェントが複数回 AI を呼ぶと、確定した各呼び出しのトークンがモデル別に 1 回ずつ加わる | 結合 |
| （US-095）直近 7 日にトークンの記録がないときも、利用枠の表示を残し、トークンの記録がないことを示す | 単体 |
| （US-095）利用量の画面のトークン数は、1,000 未満はそのまま、1,000 以上は 12.3k・1.0M・1.1B のように k・M・B を付けて小数 1 桁に切り捨てて出る | 単体 |
| （US-095）利用量を開くと、エージェントごとに、会話・サブエージェント・アプリの AI 呼び出しの利用量が、アプリの AI 呼び出しの用途の内訳とともに表示される | 結合 |
| （US-095）ワークスペースを選んで利用量を開くと、会話に結びつかないアプリの AI 呼び出しは数えず、「すべて」を選ぶと数える | 結合 |
| （US-097）設定の「全体」でエージェントを Codex にすると、あとで登録したプロジェクトのタブのエージェントが Codex で始まり、行の選択肢が「全体の設定と同じ」のまま表示される | 結合 |
| （US-097）始まった会話のあるプロジェクトで、設定の「全体」のエージェントを Codex から Claude Code に変えると、そのプロジェクトの新しい会話は Claude Code で動き、始まった会話は Codex のまま続く | 結合 |
| （US-097）設定の「全体」でエージェントを Codex にしたあと、プロジェクトのタブでエージェントを Claude Code にしたプロジェクトで会話を始めると、その会話は Claude Code で動く | 結合 |
| （US-097）設定の「全体」でエージェントを変えると、エージェントを「全体の設定と同じ」にしたプロジェクトのタブのエージェントの行も、新しい名前で表示される | 結合 |
| （US-097）設定の「全体」で「すべてのプロジェクトで全体の設定を使う」を押すと確認が出て、確定すると登録中の全プロジェクトのエージェント・API プロバイダー・モデルが「全体の設定と同じ」になる | E2E |
| （US-097）設定の「全体」で「すべてのプロジェクトで全体の設定を使う」を押し、解除済みのプロジェクトが混じっていても、解除済みのプロジェクトの行は変えずに、解除していないプロジェクトだけを「全体の設定と同じ」にする | 結合 |

- パスの補完の単体テストは `GET /api/path-candidates` の応答を偽物に差し替える。API の結合テストでは一時ディレクトリを読む
- パスの property テストには語と探すディレクトリの一覧を渡す。空と `~` は `~/` と読む。`/` か `~/` で始まり、探す先が Git リポジトリでないときは、候補がすべてそのディレクトリで始まり、絞り込みに合う名前と `/` で終わる。隠しディレクトリの規則にも合う名前はすべて候補に含む。比較では大文字と小文字を区別しない
- 結合: 画面のサーバーとランナーを、本物の SQLite と、git の Port の偽物 (`features/runtime.md`「git の偽物」) で動かす。Agent SDK は台本どおりにイベントを流す偽物に差し替える
- AI の設定の前提には、全体の値を引き継ぐプロジェクトと、個別の接続先やモデルを選んだプロジェクトを使う。Ollama Cloud のモデルの一覧は外部への通信を偽物に差し替える
- 利用量の E2E は同じ会話で接続先とモデルを変更し、変更前後の行に各番のトークンが分かれていることを設定から確かめる。画面を開き直しても数は変わらない
- 利用量のテストでは、端末の接続先を変更していても Claude Code の既定経路は「デフォルト」に数えることを確かめる。同じモデルを異なるプロバイダーで使った記録、複数のモデルを使った子の記録、内訳のない過去の記録を使う。時計は固定し、5 時間と 7 日の境目の内と外に記録を置く
- Git のリポジトリでないディレクトリの登録の結合テストは、一時ディレクトリを `git init` せずに登録し、偽物のエージェントでプロジェクトのディレクトリの会話を始める。worktree で始めて断られる行は、既存の `src/server/modules/conversation/adapter/workspace.test.ts` の Git でないパスで worktree を作れない場合の検査を使い、登録した Git でないプロジェクトから始めたときに会話が作られないことを足す
- 解除の行は、解除の後にプロジェクトの一覧に出ないことと、リポジトリのファイルが残っていることを確かめる。作業中の会話が `stopped` (`user`) になり、同じパスを登録し直しても動かないことも確かめる
- 許可の扱いの単体テストでは、選択した値を受け取る API を偽物に差し替える
- E2E では設定から登録先を確定する。一時リポジトリのパスを途中まで入力し、Enter で候補を入れる。もう一度 Enter で登録し、ツリーと設定に反映されるまでをキーボードで行う
- 登録を取り消す動線では、左のツリーと設定のそれぞれから登録欄を開き、同じ一時リポジトリを候補に出す。Esc で補完だけを閉じてパス欄にフォーカスが残ること、次の Esc で元のボタンに戻ることを確かめる
- 設定の「全体」の E2E は、プロジェクトを 2 件にした一時のデータベースを使い、検索で「AI の実行」を出して、「すべてのプロジェクトで全体の設定を使う」に移り、Enter と y で確定する。そのあとプロジェクトのタブを開き、エージェントの行が `全体の設定と同じ` になっていることを確かめる

E2E 対象動線: （US-001）登録先を 1 つ確定してからパスを補完して登録すると、そのワークスペースに切り替わり、ツリーと設定にプロジェクトが出る

E2E 対象動線: （US-001）左のツリーと設定のどちらから登録を始めても、パスの候補を Esc で閉じ、もう一度 Esc を押すと登録せずに元のボタンへ戻る

E2E 対象動線: （US-095）PC の設定で「利用量を見る」を押すと、プロバイダーとモデルの組ごとに直近 5 時間と直近 7 日のトークン数が表示される

E2E 対象動線: （US-097）設定の「全体」で「すべてのプロジェクトで全体の設定を使う」を押すと確認が出て、確定すると登録中の全プロジェクトのエージェント・API プロバイダー・モデルが「全体の設定と同じ」になる
