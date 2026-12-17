# プロジェクトと自動フローの設定

- 種別: 機能設計書
- 対象 UC: UC-014 (docs/design/USECASES.md)
- 読み手: プロジェクトの登録と設定、自動フローを実装・検証する人

## 何を作るか

リポジトリをプロジェクトとして登録・解除し、AI の動かし方と自動フローをプロジェクトごとに設定し、GitHub の issue の取り込みと利用量の確認を行う機能である。

**使う人**: 開発者

**流れ**:

1. 左のツリーか設定から登録を始める。ワークスペースを選び、パスの候補をたどってリポジトリを登録する
2. 設定でプロジェクト名のタブを開く。モデルや許可の扱い、処理する段階、実装の同時実行、設計書の反映方法や merge の設定を項目ごとに変える
3. 必要なら、全体かプロジェクトごとに自動フローを一時停止し、後で再開する
4. GitHub の open の issue から選んで、下書きとして取り込む
5. 利用量の画面で、利用枠の状態と、エージェントごとの利用量と、プロジェクトと issue ごとの利用量を見る

**主な決まり**:

- Git のリポジトリではないパスは登録しない
- 設定を変えても、動いている AI はそのまま動く。新しい設定は、次に AI を始めるか再開するときから使う
- 一時停止のあいだも、動いている AI は止めない。issue の状態をきっかけに AI を始めることと、自動の再開をしない (BR-064)
- 取り込んだ GitHub の issue は下書きにし、確定するまで AI は動かない。GitHub の issue は変えない (BR-065)
- 解除しても、リポジトリのファイルとアプリの記録は消さない。同じパスをもう一度登録すると、記録と設定が戻る (BR-066)
- 解除するときは、そのプロジェクトの会話の AI を止める。y / n の確認で、止める会話の件数を知らせる
- 利用量は、AI の実行が知らせる利用枠の状態と、会話の番・サブエージェント・アプリが会話の外で呼んだ AI の使用トークン数から出す。Codex と DeepSeek Harness は料金を知らせないので、その料金の目安は出さない

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 登録のパスの補完 (語から探すディレクトリと名前の先頭を決め、候補の行を作る) | デシジョンテーブル | 状態機械: 状態を持つのはディレクトリの中身を覚える部品で、`features/buffer-ui.md` が持つ |
| `GET /api/path-candidates` | 契約 | シーケンス: 1 回の要求と応答だけで、送り合う順が無い |
| 設定の項目と操作 | なし | 状態機械: 編集と選択は設定画面の共通の欄に従う。各項目は表示する値と保存先を決める |
| エージェントとモデルの保存 | シーケンス | 状態機械: 選択時と保存時のエージェントを照合する。応答の新旧は設定の版で決まる |
| 利用量の集計 (数える記録の選び方、エージェントと内訳への振り分け、期間と表示範囲) | デシジョンテーブル | 状態機械: 集計は保存せず、開くたびに記録から求める。不変条件: 集計の結果を保存しないので、守り続ける約束を持たない |
| `GET /api/usage` | 契約 | シーケンス: 1 回の要求と応答だけで、送り合う順が無い |
| 利用量の画面 | なし | 状態機械: 開くたびに集計した結果を出すだけである。この設計は出す行を足し、読み込みと失敗の扱いは変えない |

## 入出力と振る舞い

### この機能の前提

- PC で選べるプロジェクトと表示の範囲は `features/workspaces.md`「表示する範囲」に従う
- 自動フローが状態ごとに AI を始める規則、拾う順、同時に実装する件数の数え方は `features/issue-flow.md` と `features/implementation-flow.md` に従う。本書は、その規則が読む設定の値と、設定が変わったときの知らせ方を書く
- AI の実行の始め方 (Agent SDK に渡すモデルと許可の扱い) は `features/runtime.md` と `features/conversation.md` に従う。本書は、渡す値をどこから読むかを決める
- 下書きの issue の作り方と、題名・本文の長さの上限は `features/issue.md` に従う
- タブ、設定の検索と共通の欄は `features/operations.md`「設定の画面」、キーは `features/buffer-ui.md`「設定と左のツリーのキー」に従う。本書ではプロジェクトの各項目と「全体」の自動フローを扱う
- 取り込みと利用量は部品のウィンドウで開く。行番号と文字の上のカーソルは出さない (`features/buffer-ui.md`「ウィンドウの作り分け」)

### 設定の項目

プロジェクト名のタブでは、AI の実行や自動フローの設定を上部に、登録情報と管理の操作を下部にまとめる。各項目のボタンや欄に直接フォーカスを移して操作する (BR-108)。表の画面 ID は UI_SKETCH.html を指す。

| 操作 | 画面に起きること | 画面 ID |
| --- | --- | --- |
| プロジェクト名のタブを初めて開く | 「AI の実行」のエージェントにフォーカスが当たる。API プロバイダー、モデル、許可の扱いが続く | pc-settings--project |
| エージェントか許可の扱いを開く | 現在値にチェックを付けて選択肢を並べる。エージェントを変更すると API プロバイダーとモデルの候補が切り替わる。エージェントの選択肢の先頭には「全体の設定と同じ」を置く | pc-settings--agent、pc-settings--choice |
| エージェントが DeepSeek Harness のときに API プロバイダーを開く | 現在値にチェックを付けて 3 つを並べる。使えない接続先 (キーか定義が無い) は選べず、理由を出す。替えるとモデルの候補がその接続先のものに切り替わる | pc-settings--api-provider |
| 「自動フロー」で精査、設計、実装のどれかを Enter かクリックで切り替える | その段階のチェックだけを切り替えてすぐ保存する。全部外すこともできる | pc-settings--project |
| 実装の同時実行で「−」「＋」を押す | 1 件ずつ減らすか増やして保存する。件数にフォーカスがあれば Ctrl+a で増やし、Ctrl+x で減らせる | pc-settings--number |
| 件数、名前、既定ブランチを Enter かクリックで編集する | 件数なら単位を欄の外に出す。名前と既定ブランチは表示中の文字をその場で編集できる | pc-settings--number、pc-settings--editing |
| 「設計と merge」で反映方法や merge の値を選ぶ | 決定した項目を保存する | pc-settings--project |
| 「プロジェクト」でワークスペースの候補を開く | 現在の所属先にチェックを付けて候補を出す。移動後の表示は `features/workspaces.md`「PC の操作」に従う | pc-settings--workspace-move |
| 「GitHub を使う」で Enter を押すかクリックする | 「使う」と「使わない」を切り替えてすぐ保存する | pc-settings--project |

各項目を次の順に並べ、`projects` の対応する列に保存する。`null` は「全体の設定と同じ」である。

| 見出し | 項目 | 列 | 書ける値 | 表示と操作 | 画面に出す値の例 | 既定 |
| --- | --- | --- | --- | --- | --- | --- |
| AI の実行 | エージェント | `agent` | `claude` / `codex` / `dsh` / null | 単一選択。`全体の設定と同じ` (null)、`Claude Code` (`claude`)、`Codex` (`codex`)、`DeepSeek Harness` (`dsh`) の順。`DeepSeek Harness` を選べない条件は `features/agent.md`「エージェントの値」に従う。`全体の設定と同じ` を選ぶと、右に求めた値を添える (例: `全体の設定と同じ (Claude Code)`) | `Claude Code` | `全体の設定と同じ` (null) |
| AI の実行 | API プロバイダー | `api_provider` | エージェントが `dsh` なら `spark` / `ollama-cloud` / `deepseek-cloud` / null。ほかのエージェントなら null だけ | エージェントが `dsh` なら単一選択。`全体の設定と同じ` (null)、`DGX Spark`、`Ollama Cloud`、`DeepSeek Cloud` の順。エージェントが `dsh` でなければ null のときは、求めた接続先 (`Anthropic`、`OpenAI`、または `dsh` の接続先の名前) を出し、個別の値は選べない (`features/agent.md`「API プロバイダー」) | `DGX Spark`、`Anthropic` | `全体の設定と同じ` (null) |
| AI の実行 | モデル | `model` | エージェントが `claude` なら `opus` / `sonnet` / `haiku`、`codex` なら Codex のモデルの `id`、`dsh` なら dsh のモデルの名前 (`codex` と `dsh` は 1〜100 字。英数字と `.`・`_`・`:`・`-`)。どれも空 (エージェントの既定) と null を書ける | 単一選択。`全体の設定と同じ` (null)、`<エージェント> の既定` (空)、モデルの一覧の順。`dsh` では API プロバイダーの候補だけを出す (`features/agent.md`「モデルの一覧」) | `opus`、`GPT-6.2 Sol`、`DeepSeek-V4.1-Flash-1017`。未指定なら `Claude Code の既定`・`Codex の既定`・`DeepSeek Harness の既定` | `全体の設定と同じ` (null) |
| AI の実行 | 許可の扱い | `permission_mode` | `bypassPermissions` / `acceptEdits` / `default` | 単一選択。`確認しない (bypassPermissions)`、`編集だけ確認しない (acceptEdits)`、`毎回確認する (default)` の順 | `確認しない (bypassPermissions)` | `bypassPermissions` (BR-007) |
| 自動フロー | このプロジェクト | `flow_paused` | 真 / 偽 | 状態と「一時停止する」か「再開する」のボタン (「一時停止」参照) | `動作中` / `停止中` | 動作中 |
| 自動フロー | 自動で処理する段階 | `auto_stages` | `triage`・`design`・`impl` から 0〜3 個 | チェックボックスを精査 (`triage`)、設計 (`design`)、実装 (`impl`) の順に並べる | 精査、設計にチェック | 3 つとも |
| 自動フロー | 実装の同時実行 | `impl_concurrency` | 1〜20 の整数 | 「−」、件数、「＋」の右に「件まで」と出す | `5 件まで` | 5 (BR-042) |
| 設計と merge | 設計書の反映のしかた | `design_merge_mode` | `direct` (既定ブランチへ直接入れる) / `pr` (PR で入れる。GitHub を使うときだけ) | 単一選択。`直接` (`direct`)、`PR` (`pr`) の順 | `直接` | `直接` |
| 設計と merge | merge | `confirm_before_merge_default` | 偽 / 真 | 単一選択。`自動` (偽)、`確認する` (真) の順 | `自動` | `自動` (BR-049) |
| プロジェクト | 名前 | `name` | 1〜40 字。空白と `/` を含まない。登録中のプロジェクトの中で重ならない | 文字入力。空にできない | `shop-api` | パスの最後のディレクトリ名 |
| プロジェクト | ワークスペース | `workspace_id` | 既存の所属先を 1 つ | 単一選択。名前を選ぶと所属先を移す | 個人開発 | 登録時の選択 |
| プロジェクト | パス | `path` | 登録した時点で決まる | 読み取り専用。フォーカスを移すときは飛ばす | `/Users/me/src/shop-api` | — |
| プロジェクト | GitHub を使う | `uses_github` | 真 / 偽 | スイッチ。真を `使う`、偽を `使わない` と出す | `使う` | 登録のときに判定する |
| プロジェクト | 既定ブランチ | `default_branch` | 手元のブランチ名。GitHub を使う場合は `origin` にあるブランチ名も指定できる | 文字入力。空にできない | `main` | 登録のときに判定する |

「プロジェクトの管理」には次のボタンを上から順に並べる。

| ボタン | 画面に起きること |
| --- | --- |
| GitHub の issue を下書きとして取り込む | 「GitHub の issue の取り込み」の画面を開く |
| 利用量を見る | 「利用量」の画面を開く |
| プロジェクトを登録する | `features/workspaces.md`「登録先を先に選ぶ」の登録欄を開く |
| このプロジェクトの登録を解除する | ボタンは赤で表示する。「解除」の確認を出す |

全体の自動フローの一時停止は、`settings` の `flow_paused` に `true` / `false` で持つ。既定は `false` である。

- 「書ける値」は API と列が受ける値である。項目ごとの保存方法は「設定の保存」に従う
- エージェント・API プロバイダー・モデルを「全体の設定と同じ」にすると、プロジェクトの列を null にし、そのプロジェクトは「全体の AI の設定」の値を使う。エージェントを「全体の設定と同じ」にすると、API プロバイダーとモデルも「全体の設定と同じ」になる (BR-129)。求めた値と、どの項目を全体に従わせたかは `features/agent.md`「全体の設定からプロジェクトの値を求める」に従う
- プロジェクトのエージェントは、そのプロジェクトで始める会話の初期値である。会話が始まると値はその会話に写り、あとでエージェントを変えてもその会話は変わらない。個々の会話での変更は `features/agent.md`「会話の設定」に従う
- 許可の扱いの値は、Agent SDK の `permissionMode` の値をそのまま持ち、会話の実行を開くときにそのまま渡す (`features/runtime.md`「Agent SDK を包む Port」)。Codex の会話では、同じ値を Codex の承認の方針とサンドボックスに写す (`features/agent.md`「Codex の実行」の「許可の扱い」)。DeepSeek Harness の会話では、同じ値を dsh の権限のプリセットに写す (`features/deepseek-harness.md`「許可の扱い」)。`plan` は選べない。AI がファイルを変えられず、自動フローが進まないためである
- 許可の扱いの API は、日本語の名前 (`確認しない` / `編集だけ確認しない` / `毎回確認する`) も受け、括弧の中の値に直して持つ
- 許可の扱いごとに、どの操作で許可の確認が出るかは `features/conversation.md` に従う
- merge は、このプロジェクトで新しく作る issue の「merge 前の確認」の初めの値を決める。`自動` ならしない、`確認する` ならする。開発者が作る issue、AI が作る issue、取り込んだ issue のどれにも当てる
- 作った issue の merge 前の確認は、issue ごとに直せる (`features/issue.md`)。プロジェクトの merge を変えても、作った issue の値は変わらない (BR-049)

#### 設定の保存

プロジェクトの設定は、変更した項目ごとに `PATCH /api/projects/:id` に送る。選択肢では表示名に対応する値を送る。入力値の検査、保存までの待ち時間、保存中の操作と失敗時の表示は `features/buffer-ui.md`「値の欄」に従う。

- 実装の同時実行は数だけを入力する。全角の数字は半角に直してから読む (BR-108)
- 自動で処理する段階は、チェックの付いた段階を精査、設計、実装の順に配列で送る。全部を外したら空の配列を送る
- 設計書の反映のしかたは、GitHub を使わないプロジェクトでも `PR` を選択肢に出す。選ぶと API が断る。「設計書を PR で反映するには、GitHub を使う設定にしてください。」と出して `直接` に戻す
- 名前と既定ブランチは API でも検査する。名前を保存したらタブの表示も更新する
- ワークスペースは移動先と、選んだときの所属先を一緒に送る。同じ所属先を選んだら送らない。保存と配信の順は `features/workspaces.md`「読み込みと配信の順」に従う

エージェント・API プロバイダー・モデルは、どれかを保存している間は 3 つとも変更を止める。この 3 つの選択は保留せず、選んだ時点で送る。成功と失敗の表示は `features/buffer-ui.md`「値の欄」に従う。別のエージェントや接続先のモデルを誤って保存しないよう、次の順に処理する。以下の「エージェント」は、エージェントと API プロバイダーの組を指す。

1. エージェントを変えるときは、その値と `model: null` を 1 回の要求で送る。`dsh` に変えるときは `apiProvider` を送らず、サーバーが決める (`features/agent.md`「API プロバイダー」)。`dsh` 以外に変えるときは `apiProvider: null` を同じ要求で送る。API プロバイダーだけを変えるときも、その値と `model: null` を 1 回の要求で送る。エージェントを「全体の設定と同じ」にすると、`agent: null` だけを送り、`apiProvider` と `model` も「全体の設定と同じ」になる。保存できたらモデルを既定に戻し、選択肢を切り替える
2. モデルの欄を開くたびに `GET /api/agents/:agent/models` で一覧を読む。読めないときの選択肢と文は `features/agent.md`「モデルの一覧」に従う
3. エージェント・API プロバイダー・モデルのどの要求でも、`expectedAgent` に保存中の `agent` を、`expectedApiProvider` に保存中の `apiProvider` を入れる。`agent: null` を送るときも同じにする
4. モデルを選んだ時点のエージェントを控える。Enter、クリック、Ctrl+a / Ctrl+x のどの操作でも同じとする。設定の変更の知らせが届いたら設定を読み直す。確認中はモデルの保存を保留し、エージェントが変わったら選択と未送信の保存を取り消す
5. 最新の設定を読めず、エージェントを確認できなければ選択を取り消す。モデルの欄の下に「エージェントを確認できませんでした。モデルを選び直してください。」と出す。次に選んだときも設定を読み直す。解除済みならプロジェクトが見つからないことを伝える
6. 選択時と同じエージェントなら、その値を `expectedAgent` (と `expectedApiProvider`) としてモデルと一緒に送る (3 の照合と同じ値になる)。`Claude Code の既定`・`Codex の既定`・`DeepSeek Harness の既定` を選んだときは `model` を `null` にし、ほかはモデルの `id` にする
7. 保存が成功したら応答の値を表示する。モデルの保存が競合で断られたらエラーを出す。いずれも再び変更できるようにし、裏で設定を読み直す。競合後は次のモデルを送る前にエージェントを確かめ直す

取得と保存の応答はプロジェクトごとに `settingsRevision` を比べ、最新の値だけを表示する。同じ版が重ねて届いても、変更を送り直さない。

決定: モデルは選択肢の欄にし、未指定を選択肢 `Claude Code の既定`・`Codex の既定`・`DeepSeek Harness の既定` で選ぶ。
理由: 選べるモデルはエージェントの一覧で決まるので、選ぶだけにすれば書き誤りが起きない。
採らなかった案: 文字の欄にし、空を未指定と読む (書き誤りが API に断られるまで分からない)。

#### 値の使われ方

- ランナーは会話の種類を問わず、AI の実行を開くたびに、プロジェクトのモデル (「全体の設定と同じ」なら全体の値) と許可の扱いを読む。会話のエージェントと API プロバイダーの組が求めた値と違えば、モデルはエージェントの既定にする (`features/agent.md`「エージェントとモデルの選び方」)。停止・失敗・利用枠切れから会話を再開するときも、その時点の設定を使う。設定が変わっていれば前の実行を閉じて、同じ会話を開き直す。動いている実行には開始時の設定を使い続ける
- 自動で処理する段階から外した段階の issue には、自動フローは AI を始めない。issue はその状態のまま待つ。開発者は会話で `/dev-triage`、`/dev-feat-spec`、`/dev-impl` を自分で呼び出せる。開発者が始めた会話で手で呼び出しても、issue の状態は変わらない。issue の状態を移すのは、自動フローの会話の報告だけである (`features/issue.md`「AI に渡すツール」)。手で実装を終えた issue は、開発者が取り下げて閉じる
- 設計書の反映のしかたは、承認したときに読む (`features/design-review.md`)
- 同時に実装する件数を減らしても、動いている実装は止めない。件数が上限を下回るまで、新しい実装を始めない。増やしたときは、すぐに待っている issue を拾う

### 一時停止

| 一時停止したとき止めること | 止めないこと |
| --- | --- |
| issue の状態の変化をきっかけに、精査・設計・実装の AI を始めること | 動いている AI (BR-064) |
| 自動フローの会話の自動の再開 (利用枠が戻ったとき、ランナーの再起動のあと) | 開発者が会話に送った指示で AI が動くこと (差し戻しと、PR への指示を含む) |
| 承認のあと、設計書の PR を merge させる AI を始めること | 承認のあとの、アプリによる設計書の反映 (直接入れるとき) |
| 承認のあと、既定ブランチとの衝突を解かせる AI を始めること (`features/design-review.md`「既定ブランチとの衝突を解く」) | 衝突を解いた版に承認を引き継いだあとの、アプリによる設計書の反映 |

- 全体の一時停止とプロジェクトの一時停止は、どちらかが一時停止なら止まる
- 再開すると、ランナーの `flow` が、待っていた issue と、再開を待っていた自動フローの会話を、ふだんの規則で拾い直す。拾う順と件数の上限は `features/issue-flow.md` に従う
- 一時停止のあいだも、issue の状態は移る (例: 承認すると実装待ちになる)。AI が始まらないだけである
- 一覧は、一時停止で AI の開始を待つ issue を作業中に置き、状況を「自動フローを一時停止しています」にする (`features/inbox.md`)
- バックアップから復元すると、全体の自動フローが一時停止になる (`features/operations.md`「復元」)

設定では対象ごとに「動作中」と「一時停止する」、または「停止中」と「再開する」を並べる。ボタンでその対象の設定だけを切り替える。

| 操作 | 画面に起きること |
| --- | --- |
| `:pause` / `:flow-resume` | 全体の自動フローを一時停止する / 再開する (`PUT /api/settings/flow-paused`) |
| 「全体」の「全プロジェクト」で一時停止するか再開する | `GET /api/settings` の `flowPaused` が示す全体の状態を、コマンドと同じ方法で切り替える |
| プロジェクト名のタブの「このプロジェクト」で一時停止するか再開する | そのプロジェクトの状態を切り替える (`PATCH /api/projects/:id` の `flowPaused`) |

### 全体の AI の設定

設定の「全体」タブに「AI の実行」の見出しを置き、全体の自動フローの下、ハーネスの上に並べる。見出しの名はプロジェクトのタブの「AI の実行」と同じにし、上に並ぶタブ (全体 / プロジェクト名) で区別する。このタブの値は全体の値そのもので、「全体の設定と同じ」という項目は置かない。新しいプロジェクトは、エージェント・API プロバイダー・モデルの 3 つとも「全体の設定と同じ」で始まり、この値を読む。求めた値の決まりは `features/agent.md`「全体の設定からプロジェクトの値を求める」に従う。

| 行 | 形 | `settings` のキー | 既定 |
| --- | --- | --- | --- |
| エージェント | 単一選択。`Claude Code`、`Codex`、`DeepSeek Harness` の順。`DeepSeek Harness` を選べない条件は `features/agent.md`「エージェントの値」に従う | `default_agent` | キーが無ければ、`features/agent.md`「エージェントの値」の決め方で求める |
| API プロバイダー | エージェントが `dsh` なら単一選択。`DGX Spark`、`Ollama Cloud`、`DeepSeek Cloud` の順。ほかは読み取り専用で `Anthropic` か `OpenAI` を出し、フォーカスを移すときは飛ばす | `default_api_provider` | キーが無ければ、エージェントが `dsh` のとき `features/agent.md`「API プロバイダー」の決め方で選び、ほかは null |
| モデル | 単一選択。`Claude Code の既定`・`Codex の既定`・`DeepSeek Harness の既定` と、エージェントのモデルの一覧 (`features/agent.md`「モデルの一覧」) | `default_model` | キーが無ければ空 (エージェントの既定) |

| 操作 | 画面に起きること |
| --- | --- |
| 「全体」の「AI の実行」でエージェントを開いて選ぶ | 選んだ値と、エージェントに合う API プロバイダーとモデルを 1 回の要求で保存する。API プロバイダーは、選んだエージェントが `dsh` なら使える接続先のうち「API プロバイダー」の表の順で先頭、ほかは null にする。モデルは空にする。保存すると、行の下の 1 行が新しい値に変わる |
| 「AI の実行」で API プロバイダーかモデルを選ぶ | その項目だけを保存する |
| 「すべてのプロジェクトで全体の設定を使う」を押す | 確認「<件数> 件のプロジェクトのエージェント・API プロバイダー・モデルを、全体の設定と同じにしますか?」を出す。y で答えると、解除していないすべてのプロジェクトを「全体の設定と同じ」にする |

- 「AI の実行」の見出しの説明に、行の下へ続けて「次に始める会話と自動フローだけが、新しい値で動きます。始まった会話は変わりません。」を出す
- 保存したら `GET /api/settings` を読み直し、`app` の `settings_changed` を送る。`inbox` の `changed` も送り、設定の画面はプロジェクトのタブを読み直す
- 全体の値を変えても、始まった会話の `conversations.agent` と `api_provider` は変えず、動いている実行も止めない。モデルは、会話の組が求めた値と同じなら求めた値から決めるので、次の実行から新しい値で開く。会話の組が求めた値と違えば、会話の `agent` の既定のモデルで開く (「値の使われ方」)
- 「すべてのプロジェクトで全体の設定を使う」は、解除していないプロジェクトが 0 件なら押せない。確定すると、`PATCH /api/projects/:id` と同じ処理で、解除していないプロジェクトの `agent`・`api_provider`・`model` を null にし、`settingsRevision` を 1 増やす。`PATCH /api/projects/all` は作らない
- この操作の知らせは、`projects` を書いたときと同じにする。解除していないプロジェクトごとに `/flow/notify` を `project_id` 付きで送り、`inbox` の `changed` の `project_ids` にすべての ID を入れる。全体の値を保存したときだけ、`/flow/notify` に `project_id` を付けない
- この操作の確認は、押したボタンと対象の件数に結び付ける。`n`、Esc、フォーカスが外れて閉じたときは、何も送らない。件数を数え直して変わったら、確認を出し直す。送信中はボタンを押せず、二重には送らない
- 全体のエージェントを `dsh` に変えたとき、使える API プロバイダーが 1 つも無ければ、`features/agent.md`「API プロバイダー」の文で保存を断る

決定: 「全体の設定と同じ」はプロジェクトのタブの項目にだけ置き、全体のタブには置かず、全体の値そのものを選ばせる
理由: 全体が自分自身を「全体の設定と同じ」にするのは意味が無い。全体のタブは、プロジェクトが読む先の値を具体的に選ぶ場所にする
採らなかった案: 全体のタブにも「全体の設定と同じ」を置く (何を指すのか決められず、選べる値が 1 つ増えるだけになる)

決定: 全体の値をプロジェクトに写さず、プロジェクトは null で「全体の設定と同じ」を表し、読むたびに求める
理由: 全体を変えたときに、全体に従わせたプロジェクトだけが変わる。写すと、全体に従うのか個別に選んだのかが区別できなくなる
採らなかった案: 全体の値を保存のときに各プロジェクトへ写す (全体を変えたあと、どのプロジェクトが全体に従うのかを追えなくなる)。プロジェクトの列を消して全体の値だけにする (プロジェクトごとに変えられなくなる)

### 設定が変わったときの知らせ方

設定は画面のサーバーが `projects` と `settings` に書く。書いたら、次の 2 つを送る。

- ランナーのソケットの `POST /flow/notify` (`features/runtime.md`「画面のサーバーからランナーへの操作」)。`projects` に書いたとき (登録、戻す、設定の変更、一時停止、解除) は `project_id` を付け、全体の一時停止と全体の AI の設定では何も付けない
- 配信の `inbox` の `changed` (`features/runtime.md`「配信」)。`projects` に書いたときは `project_ids` にそのプロジェクトを入れる。全体の AI の設定では、解除していないすべてのプロジェクトの ID を入れる。ツリー、一覧、プロジェクトの画面、設定の画面は、これを受けて読み直す

ランナーの `flow` は、知らせを受けたら、待っている issue を拾い直す (`features/issue-flow.md`「段階の AI を始める」)。登録で戻したプロジェクトも、この拾い直しで、まだ AI を始めていない issue を始める。知らせが届かなくても、`flow` は issue を拾う前に毎回 `projects` と `settings` を読む。そのため、知らせが落ちても次の拾い直しで追いつく。

### 登録

画面は `features/workspaces.md`「登録先を先に選ぶ」に従う。サーバーは指定先を確認し、次の順で処理する。

1. パスは、絶対パス、`~`、または `~/` で始まるものを受け付ける。`~` はホームディレクトリに置き換え、シンボリックリンクを解いた実際のパスにする
2. パスが無ければ、「パスがありません: <パス>」を返す
3. `git -C <パス> rev-parse --show-toplevel` が失敗すれば、「Git のリポジトリではありません: <パス>。リポジトリのパスを指定してください」を返して登録しない
4. リポジトリの中のディレクトリを指したときは、リポジトリの最上位のパスで登録し、応答でそのことを知らせる
5. 別のリポジトリの worktree を指したとき (`--git-dir` と `--git-common-dir` が違う) は、「これは worktree です。リポジトリ本体のパス <パス> を指定してください」を返す
6. 同じパスのプロジェクトが登録中なら `conflict` を返す。解除したプロジェクトなら、`removed_at` を消して戻す。選択した所属先に戻す。名前、ほかの設定、issue、会話は保つ。元の名前を別の登録中のプロジェクトが使っていれば `conflict` を返す
7. `origin` が GitHub を指し、`gh repo view` が成功したら、GitHub を「使う」で登録する。GitHub の確認に失敗したら、「使わない」で登録し、応答の `notes` に理由を入れる
8. GitHub を使う場合は、`origin/HEAD` が指す実在のブランチを既定にする。その参照先が無い場合と GitHub を使わない場合は、リポジトリ本体で開いているブランチを使う。初回コミット前も `HEAD` の名前で登録できる。既定を決められなければ、リポジトリ本体でブランチを開くよう案内する
9. 画面では登録後の所属を確認してから、登録先のツリーにプロジェクトを加え、設定でそのプロジェクト名のタブを開く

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
- 例: `~/src/sh` で Git のリポジトリでない `~/src/shop-notes/` を選んで Enter を押すと、本文は `~/src/shop-notes/` になり、その中のディレクトリが続けて並ぶ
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

設計の承認と解除が重なったときは、先に予約を取った操作を進める。対象の期間は `features/design-review.md`「承認と反映」に従う。

解除の確認は対象のプロジェクトと解除ボタンに結び付ける。件数を取得する間に別の操作を始めたら、遅れて応答が届いても確認を出さない。対象や画面が変わったら確認を閉じる。

1. 確認「このプロジェクトの登録を解除しますか? (y / n)」を出す。止める会話があれば「AI を止める会話 <件数> 件があります」を添える。件数は 2 の対象の会話の数で、`GET /api/projects/:id` の `stopTargetCount` から読む。リポジトリのファイルは消さないことも添える
2. y で答えると、ランナーがそのプロジェクトの会話を止める (下の「ランナーへの操作」)。対象は、作業中、質問か許可の確認を待っている、利用枠の戻りを待っている、ランナーの再起動で止まった (`stopped` (`restarted`)) 会話である。バックグラウンドのタスクの数 (`background_tasks`) が 1 以上の `idle` の会話も止める。反応しないタスクだけが残る会話は数が 0 なので対象にしない (`features/runtime.md`「バックグラウンドのタスクの数」)。止め方は会話の停止と同じで、作業は保存する。止めた理由は `user` とし、利用枠の戻りを待つタイマーも外す
3. `projects.removed_at` に時刻を入れる。ツリー、一覧、プロジェクトの画面から外し、そのプロジェクトの会話と issue の通知を取り下げる。取り下げは `features/inbox.md`「ほかの端末の通知を消す」の口を呼ぶ
4. issue の状態、会話、worktree、ストックは変えない。開いているターミナルも終わらせない
5. 同じパスをもう一度登録しても、止めた会話は自動では続かない。自動フローの会話も、開発者が issue の会話に指示を送ると続く (`features/issue-flow.md`「ランナーの再起動のあと」)。まだ AI を始めていない issue は、登録し直したあとの評価で始まる

### GitHub の issue の取り込み

1. 設定のボタン「GitHub の issue を下書きとして取り込む」で、主のウィンドウに取り込みの画面を開く
2. `gh issue list --state open --limit 200 --json number,title,labels,createdAt,url` に、`--repo` で `origin` のリポジトリを指定する。結果を番号の大きい順に並べる。列は「番号と題名 / ラベル / 作った日 / 取り込み」とする。取り込み済みの行は「取り込み済み」と出し、薄くする。200 件あれば「新しい 200 件だけを並べています」を出す
3. カーソルの行か、V で選んだ範囲の行を、メニュー「選んだ issue を下書きとして取り込む」で取り込む。V で行を選んだまま、メニューの行の番号 + Enter を押すと、選んだ範囲の行を取り込む。この動作は、行単位の選択の範囲を受け取る動作である (`features/buffer-ui.md`「部品のウィンドウの操作」)
4. 選んだ番号ごとに `gh issue view <番号> --json number,title,body,state,url` に同じ `--repo` を付けて最新の内容を取り、open のものだけを下書きの issue として作る。本文の末尾に「GitHub から取り込んだ issue: <URL>」を足し、`issues.github_number` に番号を記録する
5. 結果をメッセージ「3 件を下書きとして取り込みました (取り込み済みの 1 件は飛ばしました)」に出し、一覧を取り直す

- 取り込み済みとは、そのプロジェクトに同じ `github_number` の issue があることを指す
- 題名か本文 (末尾に足す 1 行を含む) が `features/issue.md` の上限を超える issue は、取り込まずに飛ばす。理由は `too_long` とする
- 結果のメッセージでは、飛ばした件を理由ごとの件数で添える (例: 「上限を超えた 1 件は飛ばしました」)
- 取り込んだ issue を取り下げると、`flow` が `github_number` を空にする。同じ GitHub の issue を取り込み直せるようにするためである (一意の制約 `issues (project_id, github_number)`)
- 取り込むのは題名と本文だけで、コメント、ラベル、担当者は取り込まない
- GitHub の issue は閉じず、コメントも付けない (DESIGN.md「横断規約 > 自動フローと既存のスキル」)

### 利用量

利用量の画面は、設定のボタン「利用量を見る」か、コマンド `:usage` で主のウィンドウに開く。

| 部分 | 中身 |
| --- | --- |
| 利用枠 | 「余裕があります」「残りが少なくなっています」「上限に達しました。15:00 に戻ります」「超過分の利用で続けています」のどれかと、確かめた時刻。まだ記録が無ければ「まだ分かりません。AI が動くと分かります」 |
| エージェントごとの利用量 | 列はプロジェクトの表と同じである。エージェントの行 (「Claude Code」「Codex」「DeepSeek Harness」) の下に、「会話」「サブエージェント」「アプリの AI 呼び出し」の内訳の行を字下げして並べる。「アプリの AI 呼び出し」の下には、用途の行をさらに字下げして並べる |
| プロジェクトと issue ごとの利用量 | 列は「名前 / 直近 5 時間のトークン / 直近 7 日のトークン / 直近 7 日の料金の目安」。プロジェクトの行の下に、issue の行と「issue の無い会話」の行を字下げして並べる |
| 注記 | 次の 5 つの文を 1 行ずつ出す。「料金の目安は API の料金に換算した値で、サブスクリプションの請求額ではありません」「Codex と DeepSeek Harness は料金を知らせないので、料金の目安を「—」で示します」「サブエージェントの料金は、会話の料金に含まれます」「プロジェクトと issue ごとの利用量は、アプリの AI 呼び出しを含みません」「タスクの分類・改善案など、会話に結びつかない呼び出しは「すべて」の表示でだけ数えます」 |

アプリの AI 呼び出しとは、アプリが会話の外で 1 回きりで呼ぶ AI である (`features/runtime.md`「Agent SDK を包む Port」の `complete`)。会話の題名の要約、タスクの分類、タイムラインの定期レポート、教訓、改善案、ハーネスの差分の検査がこれに当たる。

**利用枠の状態**:

- ランナーは、AI の実行が知らせる利用枠の状態のイベント (`rate_limit_event`) を受けるたびに、その `rate_limit_info` を `settings` の `usage.rate_limit` に保存する。形は `{ "status": "allowed" | "allowed_warning" | "rejected", "resetsAt": <Unix ミリ秒 | null>, "overageStatus": <文字列 | null>, "observedAt": <Unix ミリ秒> }` とする。`resetsAt` は、イベントの Unix 秒を 1000 倍して入れる
- 画面の文は `status` から決める。`rejected` でも、`overageStatus` が `allowed` か `allowed_warning` なら「超過分の利用で続けています」とする (DESIGN.md「既知の制約」の利用枠切れの判定と同じ規則)
- `resetsAt` を過ぎていれば「戻る時刻を過ぎました。次に AI が動くと更新されます」を添える
- 利用量の画面では、利用枠の割合などを示す実験的な情報 (`usage_EXPERIMENTAL` で始まるもの) と、型の定義に無い項目を使わない。実験的な問い合わせを使うのは、ステータス行の利用枠の使用率だけである (`features/status-line.md`「利用枠の取り方」)

**数える記録**:

利用量は 3 種類の記録から求める。どの記録をどの行に数えるかは、次の表で決める。

| 記録 | 内訳の行 | エージェント | プロジェクトと issue の表 | ワークスペースを選んでいるとき | 料金 |
| --- | --- | --- | --- | --- | --- |
| 番の終わり (`conversation_events` の `turn_end`) | 会話 | 記録の `agent.agent`。無ければ会話の今のエージェント | 数える | いちばん上の会話のプロジェクトが範囲に入るときだけ数える | Claude Code は、同じ会話の前の番との差。Codex と DeepSeek Harness は null |
| サブエージェントの終わり (`conversation_events` の `subagent_ended` の `tokens`) | サブエージェント | `tokens.agent` | 数える | 番の終わりと同じ | null (Claude Code では、会話の番の料金に含まれる) |
| アプリの AI 呼び出しで、`conversation_id` がある行 (`completion_usage`) | アプリの AI 呼び出しと、その用途の行 | 行の `agent` | 数えない | 番の終わりと同じ | 行の `cost_usd` (Codex と DeepSeek Harness は null) |
| アプリの AI 呼び出しで、`conversation_id` が null の行 (`completion_usage`) | アプリの AI 呼び出しと、その用途の行 | 行の `agent` | 数えない | 数えない。「すべて」のときだけ数える | 行の `cost_usd` (Codex と DeepSeek Harness は null) |

- `tokens` が無いか null の `subagent_ended` は数えない。記録の形と、サブエージェントの使用トークン数の足し上げ方は `features/runtime.md`「サブエージェントの記録」に従う
- `completion_usage` の行の書き方は `features/runtime.md`「アプリの AI 呼び出しの利用量の記録」に従う
- トークン数は、記録ごとに入力、出力、キャッシュの作成、キャッシュの読み取りの合計とする
- 料金が null の番 (Codex と DeepSeek Harness の会話。`features/agent.md`) は、料金の合計に入れず、前の番との差の基準にも使わない。DeepSeek Harness の番はトークン数が 0 なので、トークン数の合計にも数えない (`features/deepseek-harness.md`「使えないもの」)。DeepSeek Harness は、サブエージェントの記録を送る版でもサブエージェントの回の使用トークン数 (`tokens`) を送らない。そのため DeepSeek Harness の会話ではサブエージェントの行が出ない。料金の差に使う前の番は、同じエージェントの区切りの内側から探す。利用量の画面は、Codex の利用枠の状態を出さない
- 料金は、同じ会話で前の番が返した累計との差を数える。最初の番か、累計が減ってリセットされた番では、その番の値を使う
- 利用量の期間には、記録の時刻 (`created_at`) が「今の時刻 − 5 時間」か「今の時刻 − 7 日」ちょうどを含む。直前の番が期間外でも、料金の差を出す基準には使う
- スレッドの利用量は、元の会話を辿り、いちばん上の会話の issue とプロジェクトに数える。料金の差は各スレッドで求める。サブエージェントの終わりも、記録した会話から同じに辿る

**表示範囲**:

- 表示範囲の絞り方は、上の表の「ワークスペースを選んでいるとき」の列と `features/workspaces.md`「表示範囲を指定する読み取り」に従う。「すべて」は `workspaceId` を付けない読み取りである
- 解除したプロジェクトの会話に結びつく記録は、「すべて」のときも数えない

決定: 会話に結びつかないアプリの AI 呼び出しは、「すべて」の表示でだけ数える
理由: タスクの分類・教訓をまとめる呼び出し・改善案・ハーネスの差分の検査は、複数のプロジェクトの会話かアプリ全体を扱うので、1 つのワークスペースに振り分けられない。表示範囲で絞ってから数える決まり (USECASES.md の US-002) を守るには、範囲を選んでいるときに外すしかない
採らなかった案: ワークスペースを選んでいても常に数える (選んだ範囲の外の利用量が混ざり、US-002 の決まりに反する)

**エージェントごとの利用量の並びと用途**:

- エージェントの行は「Claude Code」「Codex」「DeepSeek Harness」の順に並べる。直近 7 日のトークンも料金も 0 のエージェントは出さない
- 内訳の行は「会話」「サブエージェント」「アプリの AI 呼び出し」の順に並べ、直近 7 日のトークンが 0 の行は出さない。用途の行は、直近 7 日のトークンの多い順に並べ、同じなら下の表の順とする
- どの行の料金も、数えた記録のうち料金が null でないものの和とする。料金が null でない記録が 1 件も無ければ null とし、「—」を出す。サブエージェントの記録の料金は常に null なので、サブエージェントの行は「—」になる。Codex の会話だけのプロジェクトと issue の行も「—」になる。DeepSeek Harness の会話だけのプロジェクトは、番のトークン数が 0 なので表に出ない
- 用途の行の名前は、`completion_usage` の `purpose` から次の表で決める

| `purpose` | 用途の行の名前 |
| --- | --- |
| `title` | 会話の題名 |
| `task_category` | タスクの分類 |
| `timeline_report` | タイムラインの定期レポート |
| `lesson_extract` | 教訓を拾う |
| `lesson_consolidate` | 教訓をまとめる |
| `improvement_files`、`improvement_edits`、`improvement_issue`、`improvement_criteria`、`improvement_check` | 改善案を作る |
| `harness_diff` | ハーネスの差分の検査 |
| 上のどれでもない値 | その他 |

決定: Codex と DeepSeek Harness の料金の目安は出さず、「—」で示す
理由: Codex と DeepSeek Harness は料金を知らせない。出すにはアプリがモデルごとの料金表を持つ必要があり、モデルや値段が変わるたびに直すことになる
採らなかった案: アプリに料金表を持ち、Codex と DeepSeek Harness のトークン数から料金を計算する (料金表の保守が要る)

トークンと料金の値の意味は [FEASIBILITY.md「PoC 結果 > usage-per-turn」](../FEASIBILITY.md#usage-per-turn--verified-confidence-095) に従う。記録する値の形は `features/runtime.md`「Agent SDK のメッセージからの写し方」を参照する。

## API

共通のエラー応答と接続範囲は DESIGN.md「横断規約 > エラー応答」「横断規約 > 接続範囲」参照。この機能だけのコードとして、`not_a_repository` (400。Git のリポジトリではない) と `github_unavailable` (502。`gh` が失敗した) を使う。

### POST `/api/projects`

- リクエスト: `{ "workspaceId": "01J...", "path": "~/src/shop-api", "name": "shop-api" }`。`name` は省略できる
- `workspaceId` は必須とする。新規も、解除したものを戻す復元も、指定した所属先に入れる。省略と不正な形式は 400、存在しない所属先は 404 とする (`features/workspaces.md`「名前と所属」)
- 応答: 201 (新しく登録) か 200 (解除したものを戻した)

```json
{
  "project": { "id": "01J...", "name": "shop-api", "path": "/Users/me/src/shop-api", "usesGithub": true, "defaultBranch": "main" },
  "restored": false,
  "notes": ["リポジトリの最上位のパスで登録しました"]
}
```

- 400 `invalid_input` — 「登録」のパス規則に合わない、パスが無い、worktree を指した、名前が規則に合わない、既定ブランチを決められない
- 400 `not_a_repository`: Git のリポジトリではない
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

設定の画面が読む。

```json
{
  "id": "01J...", "name": "shop-api", "path": "/Users/me/src/shop-api",
  "usesGithub": true, "defaultBranch": "main", "agent": "claude", "apiProvider": null,
  "model": null, "resolvedAgent": "claude", "resolvedApiProvider": null, "resolvedModel": null,
  "permissionMode": "bypassPermissions",
  "autoStages": ["triage", "design", "impl"], "designMergeMode": "direct", "implConcurrency": 5,
  "confirmBeforeMergeDefault": false, "flowPaused": false, "globalFlowPaused": false, "stopTargetCount": 2,
  "settingsRevision": 3
}
```

- `agent`・`apiProvider`・`model` は保存した列の値で、`null` は「全体の設定と同じ」である。`resolvedAgent`・`resolvedApiProvider`・`resolvedModel` は、`features/agent.md`「全体の設定からプロジェクトの値を求める」で求めた値である。`resolvedAgent` と `resolvedApiProvider` は null を返さず、`resolvedModel` だけは空文字 (エージェントの既定) を返してよい
- `stopTargetCount` は、解除で止める会話の数である。対象は「解除」の 2 と同じで、`run_state` が `working` / `waiting_answer` / `waiting_permission` / `usage_limited` の会話と、`stopped` (`restarted`) の会話と、`idle` で `background_tasks` が 1 以上の会話である
- `settingsRevision` はプロジェクトごとに 0 から始まる。サーバーは設定の変更、解除、再登録と同じトランザクションで 1 増やす
- 解除したプロジェクトは 404 `not_found` を返す。解除した時点の `settingsRevision` は応答ヘッダー `x-sukuna-project-settings-revision` に入れる

登録先は `GET /api/workspaces` の `projectIds` で照合する。

### PATCH `/api/projects/:id`

所属を移すときは `{ workspaceId, expectedWorkspaceId }` だけを送る。両方の ID を必須とし、ほかの設定との混在や形式違反は 400、移動先がなければ 404 とする。保存時の所属が想定と違えば 409 とする。移動時にも `settingsRevision` を 1 増やし、GET `/api/projects/:id` と同じ形で返す。

ほかの設定の変更では、モデルを選んだときのエージェントを保存の前提として指定できる。

- リクエスト: 変える項目と、必要に応じて `expectedAgent` を送る。
  `{ "name"?, "usesGithub"?, "defaultBranch"?, "agent"?, "apiProvider"?, "model"?, "permissionMode"?, "autoStages"?, "designMergeMode"?, "implConcurrency"?, "confirmBeforeMergeDefault"?, "flowPaused"?, "expectedAgent"?, "expectedApiProvider"? }`
- 応答: 200 で GET `/api/projects/:id` と同じ形
- 400 `invalid_input` — 値が「設定の項目」の範囲外か、その規則で指定できる既定ブランチが無い場合。GitHub を使わずに PR で反映するときや、GitHub を使うための `gh repo view` が失敗したときも返す。`message` に理由を書く
- 409 `conflict`: 名前が重なるか、`expectedAgent` と `expectedApiProvider` が保存済みの `agent` と `api_provider` と一致しない。画面の扱いは「設定の保存」を参照
- 503 `runner_unavailable` は、Codex への切り替え時にランナーの対応を確認できない場合に返す。旧ランナーには更新を案内する。確認方法は `features/runtime.md`「画面のサーバーからランナーへの操作」に従う
- `expectedAgent` は `claude`・`codex`・`dsh`。`expectedApiProvider` は「設定の項目」の API プロバイダーの値か null。サーバーは設定を保存するトランザクションの中で、保存している列の値と照合し、一致しなければ要求全体を断る。省略した要求では照合を省く
- `agent` の null は「全体の設定と同じ」である。`apiProvider` と `model` の null も同じで、`null` と、値の無い (省いた) 項目は区別する
- `agent` に null を送るときは、`apiProvider` も `model` も同じ要求に含められない。含めると 400 とする。含めなければ、2 つとも null にする (API プロバイダーとモデルも全体の設定と同じになる)
- `apiProvider` は、同じ要求の `agent` か、無ければ保存している `agent` で求めたエージェントとの組で検査する。求めたエージェントが `dsh` 以外で null 以外の値を送ると 400 とする。`agent` を `dsh` に変えて `apiProvider` を送らなければ、`features/agent.md`「API プロバイダー」の決め方で選ぶ。`agent` を `dsh` 以外に変えて `apiProvider` を送らなければ null にする。`agent` を null に変えるときも同じで、API プロバイダーは全体の値になる
- `model` は、同じ要求の `agent` と `apiProvider` で求めた組か、無ければ保存している組として検査する。`agent` か `apiProvider` を変えて `model` を送らなければ、`model` を null (エージェントの既定) にする。`agent` を null に変えたときは、`model` も null にする
- 1 回の要求の項目をまとめて検査し、すべて通れば保存する。GitHub を使わない設定に変えるとき、既定ブランチが `origin` にしか無ければ、同じ要求で手元のブランチを指定する

### PUT `/api/settings/agent`

全体の AI の設定を保存する。`settings` の `default_agent`・`default_api_provider`・`default_model` に書き、`/flow/notify` で知らせ、配信の `app` の `settings_changed` と `inbox` の `changed` を送る (「全体の AI の設定」)。

- リクエスト: `{ "agent": "claude" | "codex" | "dsh", "apiProvider": "spark" | "ollama-cloud" | "deepseek-cloud" | null, "model": string | null }`。3 つとも必須とする。`model` の空文字は「エージェントの既定」である
- 応答: 200 `{ "agent": "codex", "apiProvider": null, "model": null }`。値は保存した値
- 400 `invalid_input`: `agent` と `apiProvider` の組が合わない (求めたエージェントが `dsh` 以外で `apiProvider` が null でない、`dsh` で null)。モデルの形が「設定の項目」の範囲外。DeepSeek Harness の置き場所が使える状態でないときの `dsh`。モデルの一覧で使えないと分かった API プロバイダー (`features/agent.md`「API プロバイダー」)

### DELETE `/api/projects/:id`

- 応答: 200 `{ "stoppedConversationIds": ["01J..."] }`
- 404 `not_found`: 無いか、もう解除してある
- 409 `conflict`: 同じプロジェクトの解除、番の開始、設計の承認・反映と重なった。状態を確かめてから、もう一度操作できる
- 503 `runner_unavailable`: ランナーにつながらず、AI を止められない。解除しない

### ランナーへの操作

`src/shared/ipc.ts` に次を足す (`features/runtime.md`「画面のサーバーからランナーへの操作」)。

| メソッド | パス | 用途 | 主な入力 | 主な出力 |
| --- | --- | --- | --- | --- |
| POST | `/flow/projects/:id/stop` | 解除の前に、そのプロジェクトの会話を止める (「解除」の 2) | なし | `stopped_conversation_ids` |

- 画面のサーバーは、この操作が成功してから `projects.removed_at` を書く。失敗したら解除しない
- 止める会話が 0 件でも成功にする

### PUT `/api/settings/flow-paused`

全体の自動フローを一時停止するか、再開する。`settings` の `flow_paused` に書き、`/flow/notify` で知らせ、配信の `app` の `settings_changed` と `inbox` の `changed` を送る。

- リクエスト: `{ "paused": true }`。自動フローを再開するときは `false` を送る
- 応答: 200 `{ "paused": true }`。値は保存した真偽値
- 400 `invalid_input`: `paused` が無いか、真偽値でない

### GET `/api/projects/:id/github-issues`

取り込みの候補を返す。

```json
{
  "issues": [ { "number": 12, "title": "ログの保存期間", "labels": ["enhancement"], "createdAt": 1764000000000, "url": "https://github.com/o/r/issues/12", "imported": false } ],
  "truncated": false
}
```

- 409 `conflict`: GitHub を使わないプロジェクト
- 502 `github_unavailable`: `gh` が失敗した。`message` に `gh` の出力の最初のエラーの 1 行と、ログインの手順を書く

### POST `/api/projects/:id/github-import`

- リクエスト: `{ "numbers": [12, 13] }`。1〜100 件
- 応答: 200

```json
{
  "imported": [ { "githubNumber": 12, "issueId": "01J...", "issueNumber": 47 } ],
  "skipped": [ { "githubNumber": 13, "reason": "already_imported" } ]
}
```

- `skipped[].reason` は `already_imported` / `not_open` / `not_found` / `too_long` とする
- 400 `invalid_input`: 件数が範囲の外
- 409 `conflict`: GitHub を使わないプロジェクト
- 502 `github_unavailable`: 1 件も取得できなかった。取り込めた分があれば 200 で返し、取れなかった番号を `not_found` にする

### GET `/api/usage`

集計の範囲は `features/workspaces.md`「表示範囲を指定する読み取り」と、本書「利用量」の「表示範囲」に従う。

```json
{
  "rateLimit": { "status": "allowed_warning", "resetsAt": 1764118800000, "usingOverage": false, "observedAt": 1764110000000 },
  "now": 1764111000000,
  "agents": [
    {
      "agent": "claude",
      "total": { "tokens5h": 2450000, "tokens7d": 18400000, "costUsd7d": 32.1 },
      "conversations": { "tokens5h": 900000, "tokens7d": 6000000, "costUsd7d": 31.2 },
      "subagents": { "tokens5h": 1500000, "tokens7d": 12000000, "costUsd7d": null },
      "appCalls": {
        "tokens5h": 50000, "tokens7d": 400000, "costUsd7d": 0.9,
        "purposes": [
          { "purpose": "improvement", "tokens5h": 30000, "tokens7d": 260000, "costUsd7d": 0.62 },
          { "purpose": "timeline_report", "tokens5h": 15000, "tokens7d": 80000, "costUsd7d": 0.10 },
          { "purpose": "title", "tokens5h": 5000, "tokens7d": 40000, "costUsd7d": 0.08 },
          { "purpose": "lesson_extract", "tokens5h": 0, "tokens7d": 20000, "costUsd7d": 0.10 }
        ]
      }
    },
    {
      "agent": "codex",
      "total": { "tokens5h": 0, "tokens7d": 2050000, "costUsd7d": null },
      "conversations": { "tokens5h": 0, "tokens7d": 2000000, "costUsd7d": null },
      "subagents": { "tokens5h": 0, "tokens7d": 0, "costUsd7d": null },
      "appCalls": {
        "tokens5h": 0, "tokens7d": 50000, "costUsd7d": null,
        "purposes": [ { "purpose": "title", "tokens5h": 0, "tokens7d": 50000, "costUsd7d": null } ]
      }
    },
    {
      "agent": "dsh",
      "total": { "tokens5h": 4000, "tokens7d": 30000, "costUsd7d": null },
      "conversations": { "tokens5h": 0, "tokens7d": 0, "costUsd7d": null },
      "subagents": { "tokens5h": 0, "tokens7d": 0, "costUsd7d": null },
      "appCalls": {
        "tokens5h": 4000, "tokens7d": 30000, "costUsd7d": null,
        "purposes": [
          { "purpose": "timeline_report", "tokens5h": 4000, "tokens7d": 20000, "costUsd7d": null },
          { "purpose": "title", "tokens5h": 0, "tokens7d": 10000, "costUsd7d": null }
        ]
      }
    }
  ],
  "projects": [
    {
      "projectId": "01J...", "name": "shop-api",
      "total": { "tokens5h": 2400000, "tokens7d": 20000000, "costUsd7d": 31.2 },
      "issues": [ { "issueId": "01J...", "number": 43, "title": "注文 CSV の文字化けを直す", "tokens5h": 1800000, "tokens7d": 14000000, "costUsd7d": 22.0 } ],
      "withoutIssue": { "tokens5h": 600000, "tokens7d": 6000000, "costUsd7d": 9.2 }
    }
  ]
}
```

- `rateLimit` は、記録が無ければ `null` とする
- `usingOverage` は、保存した `overageStatus` が `allowed` か `allowed_warning` のとき `true` とする
- `agents` は、直近 7 日のトークンか料金が 0 より大きいエージェントだけを、`claude`、`codex`、`dsh` の順に返す
- `costUsd7d` は、`agents` と `projects` のどちらでも、本書「利用量」の料金の決まりで求め、null になりうる。`subagents` の `costUsd7d` は常に null である。`total` のトークン数は `conversations`・`subagents`・`appCalls` の和で、料金は 3 つが数えた記録に同じ決まりを当てて求める
- `purposes` の `purpose` は、`title` / `task_category` / `timeline_report` / `lesson_extract` / `lesson_consolidate` / `improvement` / `harness_diff` / `other` のどれかである。`completion_usage` の `purpose` からの振り分けは本書「利用量」の用途の表に従い、`improvement_` で始まる 5 つを `improvement` にまとめる。直近 7 日のトークンが 0 の用途は返さない
- `projects` のトークンは、番の終わりとサブエージェントの終わりの和である。料金は番の終わりの料金だけを数える。`projects` の `costUsd7d` が null になりうる点だけが、いまの形からの変更である
- 直近 7 日に使った量が 0 のプロジェクトと issue は返さない。解除したプロジェクトも返さない

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 設定の項目の検査と既定値、パスの受け付けの規則 | ドメイン | `src/server/modules/workspace/domain/project-settings.ts` | 足す |
| `GET /api/projects/:id` の `resolvedAgent`・`resolvedApiProvider`・`resolvedModel` の組み立て (保存した列の値と、`features/agent.md`「全体の設定からプロジェクトの値を求める」の関数から作る)。`projectSettingsSchema` に 3 つを足す | API ハンドラ、共有 | `src/server/modules/workspace/adapter/project-repository.ts`、`src/shared/api/project.ts` | 足す |
| 登録のパスの補完の規則 (探すディレクトリの形の検査、直下のディレクトリの名前の順の並びと 5,000 件の上限、`missing` と `unreadable` の応答) | ドメイン | `src/server/modules/workspace/domain/path-candidates.ts` | 足す |
| 登録・戻す → projects | ユースケース | `src/server/modules/workspace/usecase/register-project.ts` | 足す |
| 登録のパスの候補を返す (探すディレクトリの直下を読み、ディレクトリと `.git` の有無を確かめ、規則に当てる) | ユースケース | `src/server/modules/workspace/usecase/list-path-candidates.ts` | 足す |
| 設定を読む、変える → projects | ユースケース | `src/server/modules/workspace/usecase/get-project.ts`、`src/server/modules/workspace/usecase/update-project.ts` | 足す |
| 解除 → projects (通知の取り下げは `features/inbox.md` の口を呼ぶ) | ユースケース | `src/server/modules/workspace/usecase/unregister-project.ts` | 足す |
| 全体の一時停止 → settings | ユースケース | `src/server/modules/settings/usecase/set-flow-paused.ts` | 足す |
| 全体の AI の設定を保存し、解除していないすべてのプロジェクトを「全体の設定と同じ」にする → settings, projects | ユースケース | `src/server/modules/settings/usecase/set-default-agent.ts` | 作る |
| 全体の AI の設定の入力の検査と、`GET /api/settings` の `defaultAgent` の読み出し | 共有、API ハンドラ | `src/shared/settings/settings-schema.ts`、`src/server/modules/settings/adapter/routes.ts`、`src/server/modules/settings/adapter/dependencies.ts` | 足す |
| 設定の「全体」の「AI の実行」の 3 行と「すべてのプロジェクトで全体の設定を使う」の確認 | UI | `src/front/pages/settings.tsx`、`src/front/lib/settings-store.ts`、`src/front/components/settings/project-section.tsx` | 足す |
| 設定の「全体」で選んだエージェントを、プロジェクトのタブへ配信で伝える (`settings_changed` で `GET /api/projects/:id` を読み直す) | UI | `src/front/pages/settings.tsx` | 足す |
| 「全体の AI の設定」の E2E (`e2e/agent-settings.spec.ts` の「設定の画面」と同じ spec に置く) | E2E | `e2e/agent-settings.spec.ts` | 足す |
| 取り込みの候補と取り込み → issues | ユースケース | `src/server/modules/issue/usecase/github-import.ts` | 足す |
| git の実行 (最上位のパス、既定ブランチ、ブランチの有無) | インフラ (git の Port) | `src/server/modules/workspace/adapter/git-cli.ts` | 足す |
| ディレクトリの直下の名前と種類、`.git` の有無 (直下の項目と、探すディレクトリ自身) を読む。名前で絞る引数を外し、直下のディレクトリをすべて確かめる。`.git` を確かめられない項目は偽にする。一覧と確かめを合わせて 3 秒で打ち切る (ホームディレクトリの置き換えは登録のパスと共有する)。直下を読む処理と 3 秒の打ち切りは、会話の入力欄の `@` の候補と共有する `directory-reader.ts` を使い、ディレクトリだけを残す (`features/conversation.md`「実装の配置」) | インフラ (`ProjectDependencies` の口) | `src/server/modules/workspace/domain/project-settings.ts`、`src/server/modules/workspace/adapter/project-dependencies.ts` | 足す |
| `gh` の実行 (リポジトリの確かめ、issue の一覧と取得) | インフラ (GitHub の Port) | `src/server/modules/issue/adapter/gh-cli.ts` | 足す |
| 利用量の集計 (期間、スレッドの付け替え、エージェントと内訳と用途への振り分け、表示範囲) → conversation_events, conversations, issues, projects, settings, completion_usage | ドメイン / ユースケース | `src/server/modules/conversation/domain/usage.ts`、`src/server/modules/conversation/usecase/get-usage.ts` | 足す |
| API ハンドラ (プロジェクト、登録のパスの候補、取り込み、利用量。利用量は、番の終わり・サブエージェントの終わりの記録と completion_usage の行を期間と表示範囲で読む) | API ハンドラ | `src/server/modules/workspace/adapter/project-routes.ts`、`src/server/modules/issue/adapter/github-import-routes.ts`、`src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| `PUT /api/settings/flow-paused` のハンドラ (`features/operations.md` の設定の API ハンドラに足す) | API ハンドラ | `src/server/modules/settings/adapter/routes.ts` | 足す |
| 設定の変化を受けて issue を拾い直す。一時停止と段階の検査 | ユースケース | `src/runner/modules/flow/usecase/flow-gate.ts` | 足す |
| 解除の前に会話を止める (`/flow/projects/:id/stop`) → conversations, conversation_events | ユースケース | `src/runner/modules/flow/usecase/stop-project.ts` | 足す |
| 解除で止める会話の条件 (`stopTargetCount` と `/flow/projects/:id/stop` が使う) → conversations | 共有 | `src/shared/project/stop-targets.ts` | 足す |
| 利用枠の状態を保存する → settings (`features/runtime.md` のランナーの会話の実行が作る。本機能は保存した値を読む) | ユースケース | `src/runner/modules/conversation/usecase/record-rate-limit.ts` | 足す |
| 入出力の Zod のスキーマ (登録のパスの候補の `directory` と、`entries`・`truncated`・`status`・最上位の `repository` の応答を含む) | 共有 | `src/shared/api/project.ts`、`src/shared/api/usage.ts` | 足す |
| 登録のパスの候補を問い合わせる (探すディレクトリを渡して直下の一覧を受け取る) | UI | `src/front/lib/project-settings-api.ts` | 足す |
| 登録のパスの語の読み方と絞り込みの property テスト | テスト | `src/front/components/settings/path-completion.prop.test.ts` | 足す |
| パスの語の解釈、候補と案内の組み立て。登録欄に渡す候補はディレクトリごとに覚えて絞り込む。欄と補完の接続は `features/workspaces.md`「実装の配置」に従う | UI | `src/front/components/settings/path-completion.ts` | 足す |
| 「全体」の自動フローとプロジェクトの各項目。設定画面に欄とボタンを渡し、変更を項目ごとに保存する。解除の確認は操作したボタンとプロジェクトで照合する | UI | `src/front/components/settings/project-section.tsx` | 足す |
| 設定の項目、選択肢、範囲と単位の定義。表示値と API の値の変換 | UI | `src/front/components/settings/project-setting-values.ts` | 足す |
| エージェントの再確認と設定の版の比較、保存中の項目の引き継ぎ | UI | `src/front/components/settings/project-details.ts`、`src/front/components/settings/field-saves.ts` | 足す |
| プロジェクト名のタブでの数値の編集とエージェントの変更 | E2E | `e2e/project-settings-fields.spec.ts`、`e2e/agent-settings.spec.ts` | 足す |
| 取り込みの画面、利用量の画面 (部品のウィンドウ `ItemWindow` で描く。エージェントごとの利用量の行と、料金が null の「—」を含む) | UI | `src/front/pages/github-import.tsx`、`src/front/pages/usage.tsx` | 足す |

- 使う列 (`projects` の `model`・`auto_stages`・`confirm_before_merge_default`、`issues` の `github_number`) と一意の制約の定義は DESIGN.md「データスキーマ」参照

## エッジケースの決定

1. **空・最小データ**: プロジェクトが 0 件のときの表示と登録は `features/operations.md`「開く先」に従う。GitHub の open の issue が 0 件なら「open の issue はありません」を出す。利用量が 0 なら、エージェントごとの表とプロジェクトの表のどちらにも「直近 7 日に AI は動いていません」を出す。エージェントのアプリの AI 呼び出しだけがあり、プロジェクトの表が空のときは、プロジェクトの表にだけこの文を出す。全体のエージェントのキーが無いときは、解除していないプロジェクトの保存した `projects.agent` のうちいちばん多い値を初めの値にし、同数か 0 件なら `claude` にする。求めた値では数えない。登録先を確定してパス欄が空なら、ホームディレクトリの直下を補完のウィンドウに出す。自動で処理する段階を 0 個にしてもよく、そのときは自動フローの AI がそのプロジェクトで始まらない
2. **上限・境界値**: 名前は 1〜40 字、同時に実装する件数は 1〜20、取り込みの候補は 200 件まで、1 回の取り込みは 100 件までとする。登録のパスの候補は 1 つのディレクトリで 5,000 件まで返し、補完のウィンドウに並べるのは 100 件までとする (`features/buffer-ui.md`「補完のウィンドウ」)。期間の境目は「今の時刻 − 5 時間」「今の時刻 − 7 日」ちょうどを含む。実装の同時実行の欄は、「−」「＋」でも Ctrl+a / Ctrl+x でも 1〜20 件の範囲で増減する。入力値が範囲外なら保存しない (`features/buffer-ui.md`「値の欄」)
3. **エラー時に利用者へ見えるもの**: 登録・設定・取り込みの失敗は、`message` をエラーのメッセージに出す。登録に失敗しても登録先とパスを残す。設定の欄の戻し方は「設定の保存」と `features/buffer-ui.md`「値の欄」に従う。`gh` にログインしていないときは「gh にログインしていません。ターミナルで gh auth login を実行してください」を出す。登録のパスの補完で、探すディレクトリが読めないときと API が失敗したときは、エラーのメッセージではなく、補完のウィンドウに案内を出す。探すディレクトリが無いときと、探さない形の本文では、ウィンドウを出さない (「登録のパスの補完」)。接続範囲は DESIGN.md「横断規約 > 接続範囲」参照
4. **並行操作・二重実行**: 登録中のパスには `conflict` を返す。取り込み済みの GitHub の issue は `already_imported` として飛ばす。所属の競合は 409 とし、ほかの設定は項目ごとに後から書いた値が残る。書いている欄の値は、配信で読み直しても書き換えない (`features/buffer-ui.md`「値の欄」)。登録のパスの補完は読むだけなので、ほかの操作と重なっても互いに影響しない。読み込みを待つあいだも打てて、前のディレクトリの応答が後から届いても、そのディレクトリの覚えた中身になるだけで、いま打っている語の候補は変えない
5. **再表示時の整合**: 設定の画面は、開くたびと、配信の `inbox` の `changed` の `project_ids` に開いているプロジェクトがあるたびに、GET `/api/projects/:id` を読み直す。全体の一時停止は `app` の `settings_changed` で読み直す。全体の AI の設定も `settings_changed` で `GET /api/settings` と開いているプロジェクトのタブの両方を読み直す。自分が送った保存の応答は、それより後に届いた配信の値で上書きしない (`features/workspaces.md`「読み込みと配信の順」)。選択肢を開いたまま配信が届いても、開いている候補は閉じない。利用量の画面は開くたびに集計する。サブエージェントの分は、サブエージェントが終わった後に開いたときから入る。表示中の再集計は所属の変更時だけ行う。取り込みの画面は、取り込みの後に候補を取り直す。登録のパスの候補のディレクトリの中身は、入力欄を開いているあいだだけ覚え、次に開いたときに読み直す
6. **表示の寿命**: 一時停止のあいだは、ツリーのプロジェクト名に「(自動フロー停止中)」を出し続ける (`features/inbox.md`「左のツリー」)。全体の一時停止は、設定の画面の自動フローの行と、ツリーのすべてのプロジェクト名に出す (`features/inbox.md`「左のツリー」)。利用枠の状態は、次のイベントを受けるまで同じ表示を残す。登録のパスの補完のウィンドウの寿命は `features/buffer-ui.md`「補完のウィンドウ」に従う
7. **送る前のデータ**: 設定の書きかけはブラウザだけに置く。文字と数値の編集をやめる条件は `features/operations.md`「設定の画面」、登録先とパスを保つ条件は `features/workspaces.md`「登録先を先に選ぶ」に従う
8. **状態の移り変わり**: プロジェクトは 登録中 → (解除) → 解除済み → (同じパスで登録) → 登録中 と移る。自動フローは 動作中 ⇄ 一時停止 を、全体とプロジェクトのそれぞれで持つ
9. **自動で進むこと**: 再開と、段階を戻したときと、同時に実装する件数を増やしたときは、待っていた issue の AI を開発者の操作なしに始める (方針 P2)。取り込みも、利用枠の状態の保存も、開発者の操作か AI の実行のイベントだけをきっかけにし、GitHub を定期的には読まない。登録のパスの補完は、まだ覚えていないディレクトリの語になったときだけディレクトリを読み、1 文字打つたびには読まない
10. **端末と画面をまたぐこと**: 設定と一時停止はサーバーに置き、どの端末でも同じにする。開いている設定の対象とフォーカスはブラウザのタブごとに持つ (方針 P3)
11. **並びと数え方**: 利用量は、プロジェクトも issue も直近 7 日のトークンの多い順に並べ、同じなら名前と番号の順とする。issue の無い会話の行は、プロジェクトの中の最後に置く。エージェントごとの利用量の並びは「利用量」の「エージェントごとの利用量の並びと用途」に従う。サブエージェントの分は、サブエージェントが終わった時刻で期間に数える。取り込みの候補は GitHub の番号の大きい順に並べる。登録のパスの候補は名前の順 (大文字と小文字を区別しない。同じなら文字コードの順) に並べる
12. **既存への波及**: 変える挙動に頼る箇所と扱いを次に挙げる
    - プロジェクトと issue の表のトークン数に、サブエージェントの分が入る。記録を始める前の `subagent_ended` には `tokens` が無いので、過去の分は増えず、記録を始めた後の分から増える
    - 注記の「会話の題名の要約などに使った分は含みません」は、「利用量」の注記の 5 つの文に置き換える。この文で要素を探す画面の単体テスト (`src/front/pages/usage.test.tsx`) も合わせて直す
    - 応答に `agents` を足す。`projects` の `costUsd7d` は null を許す形に変え、画面は null を「—」で出す。Codex の会話だけの行は「—」になる。新しい画面のサーバーと旧いランナーが混ざって動くあいだは、`tokens` の無い記録と `completion_usage` の行の無い状態になる。そのあいだ、サブエージェントとアプリの AI 呼び出しの行は出ない
    - `subagent_ended` に `tokens` を足しても、サブエージェントの表示 (`features/subagent.md`) と作業の統計 (`features/stats.md`) は読まない項目なので変わらない
    - 1 回きりの呼び出しの戻り値の形を変える。いまの呼び出し元はトークン数を読んでいないので、文字の受け取り方だけを合わせる (`features/runtime.md`「Agent SDK を包む Port」)
    - エージェント・API プロバイダー・モデルを null で「全体の設定と同じ」にした。`GET /api/projects/:id` の `agent` と `apiProvider` を読む画面とテストは、`resolvedAgent` と `resolvedApiProvider` を読むように変える
    - 設定の「全体」タブの検索は、新しい見出し「AI の実行」と行を対象にする。初めて開くときのフォーカスは `features/operations.md`「開く先」に従い、変えない

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-001）登録先を 1 つ確定してからパスを補完して登録すると、そのワークスペースに切り替わり、ツリーと設定にプロジェクトが出る | E2E |
| （US-001）左のツリーと設定のどちらから登録を始めても、パスの候補を Esc で閉じ、もう一度 Esc を押すと登録せずに元のボタンへ戻る | E2E |
| （US-001）登録先の確定後にホーム直下の候補を絞れる。Ctrl+n / Ctrl+p か ↓ / ↑ で選んで Enter を押すとパスが入る。リポジトリ以外は子の候補が続く | 単体 |
| （US-001）登録の入力欄で Git のリポジトリの候補を選んで Enter を押すと、ウィンドウが閉じ、もう一度 Enter を押すとそのリポジトリが登録される | 単体 |
| （US-001）Git のリポジトリではないパスを指定すると、リポジトリではないことが表示され、登録されない | 結合 |
| （US-001）プロジェクトを解除すると、プロジェクトの一覧から外れ、リポジトリのファイルは消えない | 結合 |
| （US-043）プロジェクトのモデル、許可の扱い、自動で処理する段階を設定すると、次に始まる AI からその設定で動く | 結合 |
| （US-043）設定の実装の同時実行で Ctrl+a を押すと値が 1 増えて保存され、Enter で全角の数字を入力して確定すると、その数で保存される | E2E |
| （US-043）設定の許可の扱いで Enter を押すと選択肢が開き、選ぶとその値で保存される | 単体 |
| （US-043）自動で処理する段階から実装を外すと、実装待ちの issue に AI は始まらず、自分で `/dev-impl` を呼び出せる | 結合 |
| （US-042）自動フローを一時停止すると、動いている AI は続き、新しい AI は始まらない | 結合 |
| （US-042）一時停止を再開すると、待っていた issue の AI が始まる | 結合 |
| （US-042）`:flow-resume` を実行すると、全体の自動フローの一時停止が解除される | 単体 |
| （US-035）取り込みで GitHub の issue を選ぶと、選んだ issue が下書きとして登録される | 結合 |
| （US-061）利用量を開くと、issue とプロジェクトごとの利用量が表示される | 結合 |
| （US-095）利用量を開くと、エージェントごとに、会話・サブエージェント・アプリの AI 呼び出しの利用量が、アプリの AI 呼び出しの用途の内訳とともに表示される | 結合 |
| （US-095）サブエージェントを使った会話のあとに利用量を開くと、その会話の issue のトークンにサブエージェントの分が入る | 結合 |
| （US-095）ワークスペースを選んで利用量を開くと、会話に結びつかないアプリの AI 呼び出しは数えず、「すべて」を選ぶと数える | 結合 |
| （US-095）利用量の画面で、Codex と DeepSeek Harness の行とサブエージェントの行の料金の目安は「—」で表示される | 単体 |
| （US-096）設定の「全体」でエージェントを Codex にすると、あとで登録したプロジェクトのタブのエージェントが Codex で始まり、行の選択肢が「全体の設定と同じ」のまま表示される | 結合 |
| （US-096）始まった会話のあるプロジェクトで、設定の「全体」のエージェントを Codex から Claude Code に変えると、そのプロジェクトの新しい会話は Claude Code で動き、始まった会話は Codex のまま続く | 結合 |
| （US-096）設定の「全体」でエージェントを Codex にしたあと、プロジェクトのタブでエージェントを Claude Code にしたプロジェクトで会話を始めると、その会話は Claude Code で動く | 結合 |
| （US-096）設定の「全体」でエージェントを変えると、エージェントを「全体の設定と同じ」にしたプロジェクトのタブのエージェントの行も、新しい名前で表示される | 結合 |
| （US-096）設定の「全体」でエージェントを DeepSeek Harness に変えると、API プロバイダーとモデルの行の選択肢が DeepSeek Harness のものに替わる | 単体 |
| （US-096）設定の「全体」で「すべてのプロジェクトで全体の設定を使う」を押すと確認が出て、確定すると登録中の全プロジェクトのエージェント・API プロバイダー・モデルが「全体の設定と同じ」になる | E2E |
| （US-096）設定の「全体」で「すべてのプロジェクトで全体の設定を使う」を押し、解除済みのプロジェクトが混じっていても、解除済みのプロジェクトの行は変えずに、解除していないプロジェクトだけを「全体の設定と同じ」にする | 結合 |

- パスの補完の単体テストは `GET /api/path-candidates` の応答を偽物に差し替える。API の結合テストでは一時ディレクトリを読む
- パスの property テストには語と探すディレクトリの一覧を渡す。空と `~` は `~/` と読む。`/` か `~/` で始まり、探す先が Git リポジトリでないときは、候補がすべてそのディレクトリで始まり、絞り込みに合う名前と `/` で終わる。隠しディレクトリの規則にも合う名前はすべて候補に含む。比較では大文字と小文字を区別しない
- 結合: 画面のサーバーとランナーを、本物の SQLite と、git の Port の偽物 (`features/runtime.md`「git の偽物」) で動かす。Agent SDK は台本どおりにイベントを流す偽物、GitHub の Port は決めた issue の一覧を返す偽物に差し替える
- 設定の行は、偽物の Agent SDK が受け取った実行の設定 (モデルと許可の扱い) の全体を比べる。設定を変える前に始めた会話には、前の値が渡り続けることも確かめる
- 実装を外す行は、実装待ちの issue に AI が始まらないことを、同じ時点で精査待ちの issue には AI が始まることと対にして確かめる。開発者の会話で `/dev-impl` を送ると、その指示が AI に届き、issue の状態は変わらないことも確かめる
- 一時停止の行は、動いている会話の実行が止められていないことと、精査待ちに移した issue に AI が始まらないことを確かめる。再開の行は、再開したあとにその issue の AI が始まることを確かめる
- 利用量の画面の単体テストは、Codex の会話だけのプロジェクトと issue の行も料金が「—」になることを含める
- 利用量の行は、`turn_end`・`tokens` 付きの `subagent_ended`・`completion_usage` の行を前提データで入れる。スレッドの分が元の issue に数えられること、5 時間と 7 日の境目の内と外を確かめる。画面の数の書式 (桁の区切り、料金の小数 2 桁) は単体で確かめる
- 解除の行は、解除の後にプロジェクトの一覧に出ないことと、リポジトリのファイルが残っていることを確かめる。作業中の自動フローの会話が `stopped` (`user`) になり、同じパスを登録し直しても動かないことも確かめる
- 許可の扱いの単体テストでは、選択した値を受け取る API を偽物に差し替える
- E2E では設定から登録先を確定する。一時リポジトリのパスを途中まで入力し、Enter で候補を入れる。もう一度 Enter で登録し、ツリーと設定に反映されるまでをキーボードで行う
- 登録を取り消す動線では、左のツリーと設定のそれぞれから登録欄を開き、同じ一時リポジトリを候補に出す。Esc で補完だけを閉じてパス欄にフォーカスが残ること、次の Esc で元のボタンに戻ることを確かめる
- 全体の AI の設定の行は、`GET /api/settings` と `PUT /api/settings/agent` を偽物に差し替えて単体で確かめる。初めの値は、`default_agent` の行が無い `settings` と、エージェントの保存した値が違う `projects` を前提データにして確かめる。「すべてのプロジェクトで全体の設定を使う」の結合テストは、本物の SQLite の `projects` と `settings` を読み、解除していないプロジェクトの `agent`・`api_provider`・`model` が null になったことを確かめる
- 設定の「全体」の E2E は、プロジェクトを 2 件にした一時のデータベースを使い、検索で「AI の実行」を出して、「すべてのプロジェクトで全体の設定を使う」に移り、Enter と y で確定する。そのあとプロジェクトのタブを開き、エージェントの行が `全体の設定と同じ` になっていることを確かめる
- 実装の同時実行は設定の検索で「同時」を探し、件数にフォーカスを移して Ctrl+a を押す。保存後に再読み込みし、値が 1 増えたことを確かめる。続けて件数を Enter で開き、全角の「７」に書き換えて Enter で確定する。保存後に再読み込みして `7 件まで` と出ることを確かめる (BR-108)

E2E 対象動線: （US-001）登録先を 1 つ確定してからパスを補完して登録すると、そのワークスペースに切り替わり、ツリーと設定にプロジェクトが出る

E2E 対象動線: （US-001）左のツリーと設定のどちらから登録を始めても、パスの候補を Esc で閉じ、もう一度 Esc を押すと登録せずに元のボタンへ戻る

E2E 対象動線: （US-043）設定の実装の同時実行で Ctrl+a を押すと値が 1 増えて保存され、Enter で全角の数字を入力して確定すると、その数で保存される

E2E 対象動線: （US-096）設定の「全体」で「すべてのプロジェクトで全体の設定を使う」を押すと確認が出て、確定すると登録中の全プロジェクトのエージェント・API プロバイダー・モデルが「全体の設定と同じ」になる
