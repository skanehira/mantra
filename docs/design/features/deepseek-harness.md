# DeepSeek Harness の実行

- 種別: 機能設計書
- 対象 UC: UC-014 (docs/design/USECASES.md)

## 何を作るか

DeepSeek Harness を 3 つめのエージェントとして動かす機能である。開発者が始めた会話でも、精査・設計・実装の自動フローでも使える。接続先の API プロバイダーは、DGX Spark・Ollama Cloud・DeepSeek Cloud から選ぶ。

**使う人**: 開発者

**流れ**:

1. 設定の画面の「全体」タブで、DeepSeek Harness の置き場所 (手元の clone のディレクトリ) を書く
2. プロジェクトの設定か「会話の設定」で、エージェントに DeepSeek Harness を選び、API プロバイダーを選ぶ。既定は DGX Spark で、使えないときは次に使える接続先になる
3. 指示を送ると、DeepSeek Harness が選んだ接続先のモデルで動く。質問、許可の確認、停止、アプリのツール、ハーネスのスキルは、Claude Code と同じ操作で使える

**主な決まり**:

- 接続先の定義と API キーは、DeepSeek Harness の設定に置く。アプリはキーの値を持たない
- キーか接続先の定義が無い接続先は選べない。設定の画面に、使えない理由を出す
- 同じ会話の中で API プロバイダーを替えても、会話の文脈は続く。エージェントを替えたときのような引き継ぎは要らない
- AI の発言は、書きかけの文字ではなく、発言がまとまってから出る
- 料金、利用枠は出ない。サブエージェントの表示は、サブエージェントの記録を送る版の DeepSeek Harness でだけ出る。送った発言の取り消しはできない
- 会話の作業場所を切り替えると、直近の発言を渡した新しい会話として続ける
- ストックから作るスレッドは、元の会話を分岐できないので、直近の発言を渡した新しい会話として始める

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| DeepSeek Harness の実行 (ACP のやりとり) | シーケンス, 契約 | 状態機械: 会話の状態の移り変わりは `features/runtime.md`「会話の状態の移り変わり」が持つ。この実行は ACP の知らせを同じ出力に写すだけで、自分では状態を決めない |
| 起動のたびに渡す設定の層 | 契約 | デシジョンテーブル: 中身は API プロバイダーの値とハーネスの版から一通りに決まり、条件の組み合わせが無い |
| ACP の出力の写し方 | デシジョンテーブル | 状態機械: 1 つの知らせの写し先は、知らせの種類だけで決まる |
| 許可の扱いの写し方 | デシジョンテーブル | 状態機械: 値の対応だけで、移り変わる状態を持たない |
| DeepSeek Harness の置き場所の設定 | 契約 | 状態機械: 保存と検査だけで、取得のような途中の状態を持たない |
| dsh のサブエージェントの記録の写し方 | デシジョンテーブル, 契約 | 状態機械: 知らせの写し先は知らせの種類だけで決まる。サブエージェントの回と状況は `features/subagent.md`「回と状況」が記録から求め、この実行は状態を持たない |

## 入出力と振る舞い

### この機能の前提

- AI の実行の Port (`AgentPort`) の契約は `features/runtime.md`「Agent SDK を包む Port」が正本である。本書は、DeepSeek Harness の実物の作りを持つ
- エージェントと API プロバイダーの値、選び方、会話の設定は `features/agent.md` が正本である
- DeepSeek Harness (以下 dsh) には、ACP (Agent Client Protocol。標準入出力の上の JSON-RPC 2.0) でつなぐ。起動のプロファイルは `acp` である
- 動かす dsh は、開発者の fork の手元の clone をビルドしたものである。アプリの依存には入れない
- dsh の実行は、端末の dsh と同じ設定 (`~/.dsh` の設定の層、キーの置き場所、スキル、`AGENTS.md`) を読み込む。アプリは `~/.dsh` を書き換えない
- 偽物の指定 (`SUKUNA_AGENT=fake`) は、dsh の実行も同じ偽物 (`ScriptedAgent`) に差し替える

決定: dsh には ACP でつなぐ
理由: ACP には、会話ごとの中断 (`session/cancel`)、別のプロセスでの再開 (`session/resume`)、許可の確認 (`session/request_permission`)、MCP サーバーの受け渡しがそろう (FEASIBILITY.md「PoC 結果 > dsh-acp」)
採らなかった案: dsh の SDK の口 (`--profile sdk`)。接続先とモデルが接続全体で 1 つに決まり、返答を中断する口が無い。止めるにはプロセスを終わらせるしかない。ヘッドレスの実行 (`--profile headless`) を番ごとに起動する案は、許可の確認を返せない

### dsh の置き場所の設定

設定の画面の「全体」タブに「DeepSeek Harness」の見出しを置き、次の 1 行を置く。並びは `features/operations.md`「設定の画面」の表に従う。

| 行 | 行の種類 | 値 |
| --- | --- | --- |
| 置き場所 | 文字入力欄。空にして保存すると設定を外す | 設定した絶対パスと、その下に状態の文。設定していなければ `未設定` |

状態の文は、保存した置き場所から次の表で決める。`<版>` は `<置き場所>/apps/cli/package.json` の `version` である。

| 置き場所の状態 | 状態の文 |
| --- | --- |
| 未設定 | `未設定 (DeepSeek Harness を選べません)` |
| `<置き場所>/apps/cli/lib/bin.js` がある | `使える (<版>)` |
| ディレクトリはあるが `apps/cli/lib/bin.js` が無い | `ビルドされていません。<置き場所> で pnpm run build を実行してください。` |
| ディレクトリが無い | `見つかりません: <置き場所>` |

- 値は `settings` の `dsh.path` に保存する。`~` で始まる値は保存の前にホームディレクトリへ展開する。絶対パスでない値は 400 で断り、「絶対パスか ~ で始まるパスを書いてください。」を出す
- 状態の文は、`GET /api/settings` を読むたびにランナーがファイルを調べて作る。開発者が clone でビルドし直したあとは、設定の画面を開き直すと新しい版が出る
- 使える状態でないとき、エージェントの選択肢の「DeepSeek Harness」は選べない。理由は `features/agent.md`「エージェントの値」に従って選択肢の下に出す
- スマホの画面には出さない (BR-080)

決定: dsh は手元の clone をビルドしたものを、置き場所の設定で指して使う
理由: 開発者の fork には独自のコミットがあり、開発者は clone で更新とビルドを行う。アプリの依存に版を固定すると、独自のコミットが入らない
採らなかった案: npm の `@deepseek-ai/dsh` を版を固定して依存に入れる (Codex と同じ入れ方だが、fork の変更が届かない)

### 起動と初期化

ランナーは、dsh の会話の実行 (`AgentSession`) ごとに、dsh のプロセスを 1 つ起動する。モデルの一覧と 1 回きりの呼び出しも、それぞれ短い間だけ動くプロセスを起動する。

- 起動のコマンドは `<ランナーの Node.js の絶対パス> <置き場所>/apps/cli/lib/bin.js --profile acp [--patch <ランタイムのディレクトリ>/presets.patch.yml] --patch <設定の層のファイル>` である。プリセットの層は、ハーネスの版があり、そのファイルがあるときだけ渡す (「ハーネスの渡し方」)。層は後に書いたものが上に重なる。pnpm などの中継のプロセスを挟まない。PID で止めるためである
- 環境変数 `DSH_PERMISSION_MODE` に、下の「許可の扱い」の値を入れる。会話の実行では、`SUKUNA_REMINDERS_SOCKET`・`SUKUNA_REMINDERS_TOKEN`・`SUKUNA_REMINDERS_ENTRY` に、催促の中継がつなぐランナーのソケットのパスと、実行ごとの一時トークンと、中継の入口のパスを入れる (「計画の催促を届ける設定の層」)。ほかの環境変数はランナーのものを引き継ぐ
- 起動した PID は、Claude Code と Codex の子プロセスと同じく `runner/children` に書く。ランナーの再起動のときの止め方は `features/runtime.md`「ランナーの再起動」に従う
- 起動したら `initialize` を送る。続けて、新しい会話なら `session/new`、再開なら `session/resume` を送る。どちらにも `cwd` と、下の「アプリのツール」の `mcpServers` を渡す
- 新しい会話は、設定の層に書いた接続先とモデルで始まる。再開した会話では、応答の `configOptions` の `model` の現在の値が会話の API プロバイダーとモデルと違えば、`session/set_config_option` (`configId` は `model`) で送る (下の「API プロバイダーとモデルの写し方」)
- 会話の開始・再開時と API プロバイダーの切り替え時に、ランナーはモデルを選んでから推論の強度を設定する。強度を省くと、接続先によっては推論が無効になるためである
- 選んだモデルの `configOptions` で `reasoning_effort` の候補に `max` があれば、指示を送る前に `session/set_config_option` で `max` を指定する。すでに `max` の場合や、候補に `max` がない場合は、現在の設定をそのまま使う
- 再開で `cwd` が dsh の会話を作ったときの作業ディレクトリと違うと、dsh は再開を断る。そのためランナーは、`init` を受けて `session_id` を保存するときに、そのときの `cwd` を `conversations.session_cwd` に保存する
- ランナーは dsh の会話の実行を開く前に、会話の直列処理の中で `session_cwd` と現在の `cwd` を比べる。比べるのは、`session_id` と `session_cwd` がどちらもあるときだけである。`session_cwd` が現在の `cwd` と違えば、`session_id` と `session_cwd` を空にする。同じトランザクションで区切りの記録 `session_restarted` (`features/runtime.md`「会話の記録の種類」) を書き、新しい会話を始める。作業ディレクトリを変える経路 (開発者の作業場所の切り替え、自動フローが用意した worktree、消した worktree の作り直し) を問わず、この 1 か所で扱う
- 新しい会話の最初の指示には、エージェントを切り替えたときと同じ規則で、`session_restarted` より前の直近の発言を引用として添える (`features/agent.md`「切り替え先へ渡す発言」)
- ここまでは前の要求の応答を待ってから次を送る。それより後の要求 (`session/prompt`、`session/cancel`) は、ほかの要求の応答を待たずに送る
- 1 行 1 件の JSON を読み、要求・応答・知らせに分ける。知らない知らせは読み飛ばす。読めない行は `warn` のログに残して読み飛ばす
- プロセスが番の途中で終わったら、待っている要求をすべて失敗で解き、保留している許可の確認を断る。番が動いていれば `turn_end` (`subtype` は `error_during_execution`) を出し、実行の出力を終える。標準エラーの最後の行は `warn` のログに残す。ランナーは会話を `failed` (`error`) にする

決定: dsh の会話の実行ごとに、dsh のプロセスを 1 つ起動する
理由: 渡すハーネスの版と許可の扱いは、プロセスの起動の引数と環境変数で渡す。会話ごとに違う値を使うには、プロセスを分ける必要がある。Codex の実行と同じ後始末の作りで済む
採らなかった案: 1 つの dsh のプロセスに、すべての会話を載せる (ACP は 1 つの接続で複数の会話を扱えるが、ハーネスの版と許可の扱いを会話ごとに分けられない)

### 設定の層

ランナーは、プロセスを起動するたびに、dsh の設定の層を YAML のファイルに書き、`--patch` で渡す。置き場所はランナーの状態のディレクトリの下 (`<XDG_STATE_HOME>/sukuna/dsh/patch-<実行の ID>.yml`) で、実行を閉じるときに消す。会話の実行に渡す設定は次のとおりである。

| 書くもの | 中身 |
| --- | --- |
| 新しい会話の接続先とモデル | ACP の設定の行 (`id: acp`) の `config.provider` と `config.model` に、会話の API プロバイダーの dsh の接続先とモデルを書く。dsh は 2 つの両方を求める。モデルの決め方は「API プロバイダーとモデルの写し方」に従う。モデルの一覧を取る起動では書かない (`features/agent.md`「モデルの一覧」) |
| 主の AI の権限 | ACP の設定を読むときに「許可の扱い」の処理を登録する。モデルの一覧を取る起動では指示を送らないので登録しない |
| クラウドの接続先のキーの名前 | dsh の設定に接続先 `ollama-cloud` の定義が無いときだけ、`apiKeyEnv` に `OLLAMA_CLOUD_API_KEY` を指定する。`deepseek-official` は dsh の既定 (`DEEPSEEK_API_KEY`) のままにし、書かない |
| スキルの置き場所 | スキルの設定の行 (`id: skill-filesystem`) の `config.customSkillDirs` を `[<ランタイムのディレクトリ>/skills, ...Claude Code のプラグインのスキルの置き場所]` にする (下の「ハーネスの渡し方」「Claude Code のプラグインのスキル」)。ハーネスの版が無いときは、Claude Code のプラグインの置き場所だけで、置き場所が 1 つも無ければこの行を書かない。この行を上書きすると、`~/.dsh` に書いた同じ行の設定は置き換わる |
| 追加の指示 | システムプロンプトの設定の行 (`id: system-prompt`) の `config.personaSuffix` に、`OpenParams.appendSystemPrompt` を書く。この値はテンプレートで、`{{` は変数として読まれるので、`{{` は `{ {` に置き換えて書く。この行を上書きすると、同じ行の設定がまるごと置き換わる。そのため、ACP のプロファイルの既定の `personaPrefix` (`You are a coding agent powered by the {{model}} model.`) も同じ行に書き直す |
| 組み込みの計画ツール | 計画ツールの設定の行 (`id: tool-todo`) を `disabled: true` にして無効にする (`features/agent.md`「エージェントごとのタイムラインの扱い」)。これで dsh のモデルには `todo_write` が渡らず、計画の記録先は sukuna の `timeline_tasks` だけになる。スキルの一覧に `tool-todo` の行が無い古い dsh でも、行を書いても dsh は当たらない行として無視する |
| 計画の催促 | 催促の処理の行 (`id: dsh-reminders`) を設定の層に新しく足す (`features/agent.md`「DeepSeek Harness で計画の催促を届ける」)。モデルの一覧を取る起動と、1 回きりの呼び出しでは書かない。ランナーは、実行を開くときだけ環境変数 `SUKUNA_REMINDERS_SOCKET`・`SUKUNA_REMINDERS_TOKEN`・`SUKUNA_REMINDERS_ENTRY` を dsh のプロセスに渡す |

- dsh は `llm-pi-ai` の `config` 全体を置き換える。そのため、モデルの一覧、会話、ヘッドレスのどの起動でも、dsh の YAML 式 (`!!js`) で元の設定を読み込む。式に指示やキーの値を埋め込まない
- dsh は起動するプロファイルの設定にホームの設定を重ねる。プロファイルは `acp` か `headless` である。設定ファイルは `~/.dsh/profiles/<プロファイル>/cordis.patch.yml` と `~/.dsh/cordis.patch.yml` である。式では `--patch` の層を除いて、自分自身の読み込みを防ぐ。`spark` など既存の接続先の定義はそのまま使う
- キーの値は層に書かない。dsh は、起動時の環境変数、`~/.dsh/.credentials.yaml`、作業ディレクトリの `.env`、`~/.dsh/.env` の順にキーを探す

決定: 追加の指示は、システムプロンプトの末尾に足す設定 (`personaSuffix`) で渡す
理由: ACP の `session/new` は作業ディレクトリと MCP サーバーしか受けず、指示を渡す欄が無い。この設定なら、ハーネスの文、判断の求め方、計画と履歴のツールの指示、自動フローの指示を、再開のたびにシステムプロンプトとして渡せる
採らなかった案: 最初の指示の前に追加の指示を置く (会話の記録に残り、再開したあとに古い指示が読まれる)

決定: 接続先の定義は開発者の dsh の設定に任せ、アプリの層には既定の接続先とキーの名前だけを書く
理由: DGX Spark は同時に 1 つの系統しか配信せず、系統を替えるとモデルの名前が変わる。開発者は端末の dsh で使う定義を `~/.dsh` で直している。アプリが同じ定義を別に持つと、系統を替えたときに 2 か所を直すことになる
採らなかった案: アプリの層で 3 つの接続先をすべて定義する (定義がずれる。キーの無い接続先を定義すると、dsh は選択肢から外すので、定義しても選べない)

### API プロバイダーとモデルの写し方

アプリの API プロバイダーの値 (`features/agent.md`「API プロバイダー」) を、dsh の接続先の名前に写す。

| API プロバイダー | dsh の接続先 | キーの環境変数 |
| --- | --- | --- |
| `spark` | `spark` | なし |
| `ollama-cloud` | `ollama-cloud` | `OLLAMA_CLOUD_API_KEY` |
| `deepseek-cloud` | `deepseek-official` | `DEEPSEEK_API_KEY` |

- ACP の `model` の値は、dsh が `configOptions` で返す文字列 (接続先とモデルの名前の組を JSON にしたもの) である。アプリはこの文字列を作らず、`configOptions` の候補から、接続先とモデルの名前が合うものを選ぶ
- アプリが保存するモデルの値は、dsh のモデルの名前 (組の 2 つめ。例: `DeepSeek-V4.1-Flash-1017`) である。画面には候補の `name` を出す
- 会話のモデルが null なら、モデルの一覧 (`features/agent.md`「モデルの一覧」) の、その接続先の候補のうち先頭のモデルを使う。覚えた一覧が無ければ、先に一覧を取る
- 一覧で、その接続先が使えない (`available` が偽) なら、実行を開かずに会話を `failed` (`error`) にする。止まった理由は「DeepSeek Harness で <API プロバイダーの名前> を使えません。キーが未設定か、DeepSeek Harness の設定にありません。」とする
- `session/new`・`session/resume`・`session/set_config_option` が失敗したときも、会話を `failed` (`error`) にし、止まった理由に dsh のエラーの文を出す

開発者が `ollama-cloud` を定義していなければ、dsh 組み込みの Responses 形式 (`openai-responses`) を使う。`beam` はファイルの読み書きの結果を使って返答できた (FEASIBILITY.md「PoC 結果 > dsh-ollama-cloud-tools」)。

### 許可の扱い

| プロジェクトの許可の扱い | `DSH_PERMISSION_MODE` | 許可の確認が出る操作 |
| --- | --- | --- |
| `bypassPermissions` | `danger-full-access` | 出ない |
| `acceptEdits` | `workspace-write` | サンドボックスが断った操作 (作業ディレクトリの外への書き込みなど) を、AI が改めて許可を求めたとき。作業ディレクトリの中のコマンドは確認なしで動く |
| `default` | `read-only` | サンドボックスが断った操作 (ファイルの書き込みなど) を、AI が改めて許可を求めたとき |

- ランナーは、実行を開くたびにプロジェクトの現在の許可の扱いを渡す。dsh は新しい会話の開始時に既定の権限を設定し、再開時には保存した権限を復元する。どちらの場合も、その直後に設定の層で登録した処理を実行する
- 主の AI を作るときの通知 (`agent/created`) を受けたら、`permissionPresets.set` で表のプリセットを適用する。サブエージェントの権限は変えない
- サブエージェントは、起動した時点の主の AI の権限を引き継ぐ。dsh は、サブエージェントの承認の方針を `never` に固定し、サンドボックスの外で実行するよう求めた操作を、確認を出さずに拒否する。サブエージェントの許可の確認は、アプリに届かない
- プリセット名とサンドボックスのモードが表の値に一致することを確かめる。承認の方針は `danger-full-access` なら `never`、ほかは `ask` と照合する。適用できないか、いずれかが一致しなければ、指示を処理する前に実行を失敗にする
- dsh のサンドボックスは、断った操作をそのままでは実行しない。許可の確認が出るのは、AI がサンドボックスの外で実行するよう求めたときだけである。AI が求めずに別のやり方に替えたときは、確認は出ない
- `read-only` で書き込みの許可を拒否すると、ファイルは作られない。`workspace-write` では作業ディレクトリ内でコマンドの実行と編集ができる (FEASIBILITY.md「PoC 結果 > dsh-permission-modes」)

決定: 許可の扱いの 3 つの値を、dsh の権限のプリセットに写す
理由: 開発者は、エージェントを替えても同じ値を選べる。dsh のプリセットは Codex のサンドボックスと同じ 3 段で、Codex の写し方と揃う
採らなかった案: エージェントごとに別の許可の扱いの値を持つ (エージェントを替えるたびに選び直しが要る)。`acceptEdits` を `read-only` に写して、コマンドにも確認を出す (作業ディレクトリの中の書き込みにも確認が要り、「編集だけ確認しない」にならない)

Claude Code と Codex の `acceptEdits` は、作業ディレクトリの中のコマンドにも確認を出す。dsh の `acceptEdits` は出さない。この違いは設定の画面には出さない。

### 操作の作り

| 操作 | ACP での作り |
| --- | --- |
| 会話の開始 | `session/new`。応答の `sessionId` を会話の識別子にし、`init` を出す。`OpenParams.sessionId` は使わない。ランナーは `init` を受けてから `session_id` を保存する |
| 再開 | `session/resume` に保存した `session_id`、`cwd`、`mcpServers` を渡す。dsh は過去の更新を送り直さない |
| 指示の送信 | `session/prompt` に入力を送る。番が動いているあいだは送らない。開発者が作業中に送った指示は、これまでどおり番の終わりまで預かる (`features/conversation.md`「指示を届ける規則」)。画像は ACP の画像の入力 (`type: image`、base64 の `data` と `mimeType`) にする。会話のモデルが画像の入力を受けないと、dsh は指示を断る。そのときは下の「ACP の出力の写し方」のエラーの扱いで番を失敗にし、dsh のエラーの文を出す |
| スキルの呼び出し | 送る文の先頭が `/<スキルの名前>` なら、そのまま送る。dsh がスキルの本文を読み込む |
| 発言の始まりの知らせ | 出さない。dsh の発言は取り消せない (下の「使えないもの」) |
| 停止 | 動いている番に `session/cancel`。`session/prompt` は `stopReason` が `cancelled` で返る |
| バックグラウンドのタスクだけを止める | 何もしない。ACP には、番を止めずにバックグラウンドの作業だけを止める口が無い |
| 発言の手前からの作り直し | 作らない。`initialized()` が「DeepSeek Harness の会話では発言を取り消せません。」で失敗を返す |
| 分岐 | 作らない。`fork` は「DeepSeek Harness の会話は分岐できません。」で失敗を返す。ストックのスレッドの作り方は `features/stock-thread.md` に従う |
| 質問 | アプリのツールの質問 (`features/recap.md`「質問の受け取り」) だけを使う。ACP には選択式の質問の口が無い |
| 許可の確認 | 下の「許可の確認」 |
| アプリのツール | 下の「アプリのツール」 |
| 利用量の問い合わせ | 問い合わせない。`usageWindows()` は `available` を偽で返す |
| モデルの表示名と思考 | `configOptions` の `model` の現在の値の表示名を表示名にする。思考は null、fast mode は偽にする |
| effort | `configOptions` の `reasoning_effort` の現在の値を `effort` の出力にする |
| 一覧だけを取る呼び出し | プロセスを起動しない。ランナーが、dsh がスキルを探す置き場所の `SKILL.md` を読み、`name` と `description` を `{ name, description }` にする。置き場所は、プロジェクトの根 (`cwd` から上にたどって最初に `.git` があるディレクトリ) の `.dsh/skills` と `.agents/skills`、渡すハーネスの `<ランタイムのディレクトリ>/skills`、Claude Code のプラグインの `skills` (下の「Claude Code のプラグインのスキル」)、`~/.dsh/skills`、`~/.agents/skills` である。同じ名前は、この順で先のものを使う |
| 開いている実行の一覧 | 同じく、置き場所の `SKILL.md` を読む |
| 1 回きりの呼び出し | 下の「1 回きりの呼び出し」 |
| 閉じる | 標準入力を閉じ、プロセスに SIGTERM を送る。5 秒たっても残れば SIGKILL を送る。設定の層のファイルを消す |

**会話の途中で API プロバイダーを替える**: 開いている実行に `session/set_config_option` (`configId` は `model`) を送る。値は「API プロバイダーとモデルの写し方」の規則で選ぶ。dsh は会話の記録に接続先を残し、再開したあとも同じ接続先を使う。実行が開いていなければ送らず、次に開くときの初期化で送る。

### 許可の確認

| ACP の要求 | ランナーが呼ぶもの | 返すもの |
| --- | --- | --- |
| `session/request_permission` で、対象のツールの呼び出しがアプリのツール (`mcp__sukuna__<名前>`) のもの | 呼ばない | `allow-once` |
| ほかの `session/request_permission` | `onPermission`。`toolName` と `input` は、同じ `toolCallId` の直前の `tool_call` の写し (下の「ACP の出力の写し方」) から作る。`reason` は `rawInput` の `justification` | 許可なら `allow-once`、拒否なら `reject-once` |

- 開発者が答えるまで要求への応答を保留する。dsh は応答が届くまで待つ
- `fromSubagent` はいつも偽にする。ACP に回るのは会話の主の AI の確認だけである (サブエージェントの操作は「許可の扱い」の規則で処理する)
- 停止 (`session/cancel`) を送るときは、保留している確認を `cancelled` で解く

### ACP の出力の写し方

ACP の知らせ (`session/update`) を、`features/runtime.md`「Agent SDK を包む Port」の `AgentOutput` に写す。ツールの名前と入力は Claude Code の同じ働きのツールに合わせ、会話の画面の表示の決まりをそのまま使う。

| `sessionUpdate` | 出す `AgentOutput` |
| --- | --- |
| (`session/prompt` を送った) | `message_start` |
| `agent_message_chunk` | `assistant_text` (`uuid` は `<messageId>:text:<同じ messageId の中の順>`)。dsh は発言を 1 度にまとめて送るので、`text_delta` は出さない |
| `agent_thought_chunk` | 写さない |
| `tool_call` | `tool_use`。`toolUseId` は `toolCallId`。dsh は種類 (`kind`) をいつも `other` で送るので、ツールの名前 (`title`) と `rawInput` から、下の表で名前と入力を決める |
| `tool_call_update` で `status` が `completed` か `failed` | `tool_result`。`content` は更新の `content` のテキストをつなげたもの、`isError` は `status` が `failed` のとき真。`diff` は下の表に従う。更新の `content` の画像のブロック (`type` が `image` で、`data` が base64 の `data` と `mimeType` の画像) は、`features/runtime.md`「Agent SDK を包む Port」の `tool_result` の画像の写し方と同じ規則で `images` と `omittedImages` に写す。画像のブロックの `content` は `content` のテキストに混ぜない |
| `usage_update` | `context_usage` (`tokens` は `used`)。`size` はコンテキストの上限として覚える |
| ほかの `sessionUpdate` | 写さない |
| (`session/prompt` の応答) | `turn_end` |

| dsh のツールの名前 | `tool_use` の名前と入力 | `tool_result` の `diff` |
| --- | --- | --- |
| `bash` | `Bash`、`{ command }` | null |
| `read` | `Read`、`{ file_path }` | null |
| `write` | `Write`、`{ file_path, content }` | `change` を `create` にし、`content` に書いた本文を入れる |
| `edit` | `Edit`、`{ file_path, old_string, new_string }` | `old_string` と `new_string` から作った hunk。`change` は `update` |
| `grep` | `Grep`、`{ pattern, path }` | null |
| `glob` | `Glob`、`{ pattern }` | null |
| `read_image` | `read_image`、`{ file_path }` | null |
| `mcp__<サーバー>__<ツール>` | その名前と `rawInput` | null |
| `subagent` | `Agent`、`rawInput` をそのまま入れる | 起動の結果の文だけを入れる (下の「dsh のサブエージェント」) |
| ほか (`apply_patch` を含む) | dsh のツールの名前と `rawInput` | null |

- dsh のツールの引数の名前 (`file_path`、`old_string`、`new_string`、`content`、`command`、`pattern`) は Claude Code のツールと同じなので、`rawInput` の値をそのまま写す
- `edit` の hunk は、書き換えの前のファイルを読まずに作る。行番号は 1 から数え、`old_string` と `new_string` の行を削除と追加の行として並べる

- `turn_end` は、`subtype` を `stopReason` から決める。`end_turn` は `success`、`cancelled` と `refusal` と `max_tokens` は `error_during_execution` にする。`usage` はすべて 0、`costUsd` は null、`durationMs` は `session/prompt` を送ってから応答までの時間、`apiDurationMs` は会話の前の番の終わりの記録の値に `durationMs` を足した累計、`contextWindows` は `{ <モデル>: <覚えた size> }` にする
- `session/prompt` が JSON-RPC のエラーで返ったら、`assistant_error` (`error` はエラーの `message`) と `turn_end` (`subtype` は `error_during_execution`、`terminalReason` は `api_error`) を出す
- `uuid` は、`tool_use` を `<toolUseId>:tool`、`tool_result` を `<toolUseId>:result` にする

### dsh のサブエージェント

dsh のサブエージェントの記録は、fork の dsh が ACP の知らせに付ける `_meta.acpSubagent` から写す。`_meta` の形は下の「ACP の `_meta.acpSubagent`」で、dsh の fork の実物が作る。アプリは、サブエージェントの記録を `parent_tool_use_id` と `subagent_started` / `subagent_ended` で束ね、あとは `features/subagent.md`「サブエージェントの束ね方」の規則で並べる。

- `_meta.acpSubagent` が付いた知らせを、その `id` と `runId` のサブエージェントの回の記録として写す。知らせの種類で次の表のとおりに分ける
- `_meta.acpSubagent` が付いていない知らせは、これまでどおり主の AI の知らせとして写す。主の AI の知らせに `_meta.acpSubagent` は付かない (主か子かは `_meta` の有無だけで決まる)
- `_meta.acpSubagent` を送らない dsh (転送に対応していない版) では、`_meta` の付いた知らせが届かない。主の会話はこれまでどおり動く

| 知らせ (`_meta.acpSubagent` 付き) | 出す `AgentOutput` |
| --- | --- |
| `started` が付いた `tool_call` (回の始まり) | `background_task` (`running` は真、`toolUseId` は `parentToolUseId`) と `subagent_started` (`uuid` は `<id>:subagent_started:<runId>`、`taskId` は `id`、`runId` は `runId`、`toolUseId` は `callId`、`background` は `parentToolUseId` が主の会話の `subagent` の `tool_use_id` なら真、そうでなければ偽、`description` は `description`、`subagentType` は `subagentType`、`prompt` は `prompt`) |
| `started` も `ended` も付かない `agent_message_chunk`・`tool_call`・`tool_call_update` (回の途中) | 主の AI の知らせと同じ規則 (上の「ACP の出力の写し方」の表) で写し、`parentToolUseId` を `parentToolUseId` にする。`uuid` の前には `subagent:<id>:` を付ける |
| `ended` が付いた `tool_call_update` (回の終わり) | `background_task` (`running` は偽) と `subagent_ended` (`uuid` は `<id>:subagent_ended:<runId>`、`taskId` は `id`、`runId` は `runId`、`status` は `ended.status`、`summary` は `ended.summary`、`usage` は `ended.usage` を `{ totalTokens: 0, toolUses, durationMs }` に写したもの、`tokens` は無し) |
| ほかの知らせ | 何も出さない |

- アプリは、dsh の `subagent` ツールを `Agent` の名前で記録する。起動の結果の文 (`started subagent <名前>`) は `tool_result` の `content` にする。これで、サブエージェントの起動の行が `features/subagent.md`「サブエージェントの束ね方」の起動の行になり、一覧に出る
- 子のツールの入力と差分、結果の画像は、主の AI のツールと同じ表と規則で写す。子の `tool_result` の `diff` は、その子のツールの実行から作る
- 子の `tool_use` の `toolUseId` には、知らせの `toolCallId` (`subagent:<id>:<dsh の callId>`) をそのまま入れる。主のツールの実行と重ならず、子の `tool_result` と `diff` の `tool_use_id` と揃う
- 子の記録の順は、ACP で届いた順である。dsh は始まりの知らせをその回の最初の知らせより前に、終わりの知らせを最後の知らせより後に送る
- 子の記録の `parent_tool_use_id` は、その回を始めたツールの起動の `callId` である。1 回目は主の会話の `subagent` ツールの起動、続きの回はその回を始めたツールの起動 (`features/subagent.md`「サブエージェントの束ね方」のとおり、`subagent_started` の `agent_tool_use_id` は起動の行を、記録は回ごとの `parent_tool_use_id` を指す)。孫の `parent_tool_use_id` は、親の子を起動した `subagent` ツールの起動 (`parent_tool_use_id` を持つ `tool_use`) になる
- 子のツールの `tool_call_update` の `status` は `completed` か `failed` である。子の `tool_use` と主のツールの実行は `subagent:` の接頭辞で区別する
- 子の `usage_update` と `agent_thought_chunk` は、dsh が送らない (主の使用量の表示を子の値で上書きしないため)。届いても写さない
- 子の `subagent_ended` の `summary` は、dsh が回の最後の発言 (無ければ止まった理由) から作る。`usage` は `ended.usage` から作る。`totalTokens` は、dsh が子のトークン数を送らないので 0 にする (`features/runtime.md`「サブエージェントの記録」のとおり、`total_tokens` は回の合計としても使わない)。`toolUses` と `durationMs` は `ended.usage` の値をそのまま写す。`usage` が届かないときは null にする
- dsh は子の `tool/call` の数 (`toolUses`) と回の時間 (`durationMs`) を回ごとに数えて終わりの知らせに載せる。サブエージェントの詳細の区切りの行の「(所要時間 · ツール n 回)」は、この `usage` で出る。サブエージェントの一覧と詳細の先頭の「ツール n 回」は、`tool_use` の記録の数から出すので、子の `tool_call` を写した `tool_use` の数になる
- 作業の統計のサブエージェントの種類の内訳は、`usage` にはよらず、回の記録 (`parent_tool_use_id` 付きの `tool_use` と `tool_result`) と `subagent_started`・`subagent_ended` の時刻から求める (`features/stats.md`「サブエージェントの中の内訳」)。時間の長い呼び出しと時間の長い回も並ぶ。終わりの知らせが来ない回は、前景の回なら起動したツールの結果の時刻を終わりにして数え、終わりの時刻が決まらない回は数えない (`features/stats.md`「サブエージェントの中の内訳」)
- 利用量の画面のサブエージェントの行は、`tokens` (`subagent_ended` の使用トークン数) を持つ記録だけを数える (`features/project-settings.md`「利用量」)。dsh は `subagent_ended` に `tokens` を入れないので、dsh の会話のサブエージェントは利用量の画面に数えない
- 転送に対応していない dsh では、子の回の始まりの知らせが届かないので、`subagent_started` を書かない。`subagent` ツールを `Agent` に写した起動の行は、`features/subagent.md`「サブエージェントの束ね方」の規則でどのサブエージェントにも属する記録が無い起動の行になるので、一覧には並ばない。会話の本文の起動の行はこれまでどおり出る。起動の行で Enter を押すと「このツールの実行では、サブエージェントが始まっていません」を出す
- 子の回の終わりの知らせが来ないまま会話が止まったときは、ランナーは `subagent_ended` を書かない。状況は、`features/subagent.md`「回と状況」の表のとおりになる
  - 始まりの知らせを写した回 (`subagent_started` がある) は、その回の始まりより後にタスクも止まる点 (`features/subagent.md`「回と状況」) が来れば「止まった」になる。来ない回は「動作中」のまま残る
  - 前景の回 (`background` が偽の回) は、起動の結果の `tool_result` が届くと完了か失敗に決まる。`is_error` が真で、その後に会話の AI の発言もツールの実行も挟まずにタスクも止まる点があれば「止まった」になる (`features/subagent.md`「回と状況」)
  - 始まりの知らせが来ていない回 (`subagent_started` が無い、転送に対応していない dsh の起動の行) は、状況を決めない。`stopped` の `reason` が `user` でも「不明」のまま残る。転送に対応していない dsh の起動の行は一覧に並ばないので、一覧に状況が出るのは、記録は届くが始まりの知らせが来なかった回だけである
- dsh の実行が止まるときに `tasks_stopped: true` を足すかは、`features/runtime.md`「バックグラウンドのタスクの数」の規則に従う。dsh のプロセスが落ちたとき (`reason` は `error`) は実行を閉じて書くので、`tasks_stopped: true` を足さない。割り込みが失敗して次の指示を受理できなかったときだけ足す

決定: アプリは、dsh の `subagent` ツールを `Agent` に写し、子の記録は `_meta.acpSubagent` があるときだけ写す
理由: サブエージェントの表示は、Claude Code の `Agent` (旧 `Task`) の起動の行と `parent_tool_use_id` 付きの記録を使う。dsh の記録を同じ形に写せば、一覧と表示の組み立てを変えずに済む。`_meta` が無い知らせは、これまでどおり主の AI の知らせとして写る。転送に対応していない dsh では、`subagent` の起動の行に属する記録が無いので一覧には並ばず、子の記録も出ない
採らなかった案: dsh 専用の一覧をアプリで別に作る (Claude Code と Codex の一覧と二重になり、画面と束ね方の規則が増える)。転送が無い dsh では `subagent` を `Agent` に写さない (dsh のツールの名前を決める規則が、知らせの有無で変わる)

### アプリのツール

アプリのツール (`AppTool`) は、計画と履歴のツールも含めて、MCP サーバー `sukuna` として渡す。dsh からは `mcp__sukuna__<名前>` で見え、Claude Code の会話と同じ名前になる。

1. ランナーは、実行ごとに接続用の一時トークンを発行し、呼び出し元の会話に結び付ける
2. `session/new` と `session/resume` の `mcpServers` に、stdio の中継 (`command` はランナーの Node.js の絶対パス、`args` は中継の入口、`env` にソケットのパスとトークン) を渡す。中継の入口と IPC は `features/agent.md`「Codex で計画のツールを渡す」と同じものを使う
3. 中継が公開するのは、その会話の種類に渡すアプリのツール (`features/issue.md`「AI に渡すツール」) のすべてである。呼び出し時にも同じ条件を確かめる
4. 会話の記録には、呼び出しを `mcp__sukuna__<名前>` で写す。指示の文のツール名は置き換えない

決定: dsh には、アプリのツールをすべて 1 つの MCP サーバー `sukuna` で渡す
理由: dsh は MCP のツールを `mcp__<サーバー>__<ツール>` の名前で見せるので、Claude Code と同じ名前になり、指示の文を置き換えずに済む。ACP は再開のたびに MCP サーバーを渡し直せるので、再開した会話でもツールが揃う
採らなかった案: Codex と同じく、計画と履歴のツールとほかのツールを別のサーバーに分ける (Codex で分けた理由は、動的なツールが再開で渡せないためで、dsh には当たらない)

### 計画の催促を届ける設定の層

`features/agent.md`「DeepSeek Harness で計画の催促を届ける」の催促の処理を、dsh の設定の層に 1 つの行として足す (ACP の行や他の行の `config` に足さない。新しい行の `config` に dsh の YAML 式 (`!!js`) を置く。`id` は `dsh-reminders` とする)。この行は、dsh のプラグインの一覧 (`ctx.on`) に次の処理を登録し、登録の解除を dsh に任せる。dsh のプラグインの `!!js` は設定値に使われているが、`agent/created` の処理を `ctx.on` で登録する式は `withPermissions` (`id: acp` の `config.provider`) で実物の dsh に動いている。同じ書き方で `session/event` と `tools/post-execute` も登録する。

1. 主の AI のセッションを見分ける。`agent/created` の知らせの `agent.session.header.origin` が `subagent` でなければ主の AI、`subagent` ならサブエージェントである。主の AI のセッションだけに当て、サブエージェントのセッションには当てない
2. 主の AI がステップを始めるとき (`session/event` の `step/start` が主の AI のセッションで届くたび)、モデルへの要求の開始として、ランナーに知らせる
3. 主の AI のツールの終わりに (`tools/post-execute` の後ろに並べる)、先に `next()` を呼んで後ろの処理の判定 (`accept` か `block`) を受け取り、その呼び出しの ID とツールの名前と、成功したか (`tools/post-execute` に渡された `result` の `isError` が偽で、かつ `next()` の結果の `kind` が `block` でないなら成功) をランナーに送る。返ってきた文があれば、`next()` の結果をそのまま返したうえで、そのステップのツールの結果の後に付ける補足 (`additionalContexts`) として足す
4. ランナーへは、中継の入口 (`dsh-reminder-relay.mjs`) を短い呼び出しで実行して、実行ごとの一時トークンを付けた HTTP の要求で、ランナーのソケットに送る。dsh のプロセスの環境変数 `SUKUNA_REMINDERS_SOCKET` (ランナーのソケットのパス)、`SUKUNA_REMINDERS_TOKEN` (実行ごとの一時トークン)、`SUKUNA_REMINDERS_ENTRY` (中継の入口のパス) を式が読み、`node <SUKUNA_REMINDERS_ENTRY> request` (ステップの始まり) と `node <SUKUNA_REMINDERS_ENTRY> tool <名前> <callId> <成功したか>` (ツールの終わり。成功したかは `result.isError` が偽なら `ok`、そうでなければ `error`) を呼ぶ。中継は応答の文を標準出力に書く。トークンは会話の記録やログに書かない。中継の入口のパスは、既存の `timeline-mcp-relay.mjs` と同じく、ランナーの入口と同じディレクトリ (開発では `src/runner/`、本番では `dist/runner/`) の `dsh-reminder-relay.mjs` とする (`src/runner/main.ts` が `new URL("./dsh-reminder-relay.mjs", import.meta.url)` で求めて `src/runner/app.ts` へ渡す)

- 処理は、ツールの結果を差し替えたり、ツールの実行を止めたりしない。`tools/post-execute` の後ろに並べ、次の処理 (`next()`) の結果をそのまま返したうえで、返ってきた文を補足に足す。ツールが失敗したときの結果でも、催促の文は足す
- 補足の文には、dsh の `repeat-tool-reminder` と同じく、出所 (`source` の `kind` と `form: 'notice'`、1 行の要約) を付ける。会話の発言や預かった指示 (`source.kind` が `user`) としては記録しない
- ランナーへ送れない、または答えが返らないときは、催促を付けずにツールの結果をそのまま返す。催促はあると助かるもので、ツールの実行を失敗にしない
- 要求の本文には、`sessionId` (dsh のセッションの ID) を入れ、ランナーは開いた実行の `sessionId` と一致する要求だけを数える。主の AI とサブエージェントの見分けは dsh の式の内側でも行うが、ランナーは一致しない要求を催促なしの 200 で返す (dsh の 1 つのプロセスがサブエージェントのセッションも持つため)
- この行は、モデルの一覧を取る起動と、1 回きりの呼び出し (`--profile headless`) の層には書かない。`SUKUNA_REMINDERS_SOCKET`・`SUKUNA_REMINDERS_TOKEN`・`SUKUNA_REMINDERS_ENTRY` も、会話の実行の起動のときだけ環境変数に入れる。中継の入口は、既存の `timeline-mcp-relay.mjs` と同じく、`vite.config.ts` の runner の入力に `dsh-reminder-relay` を足し、`entryFileNames` の条件に `dsh-reminder-relay` を足して `.mjs` の名前で出力する (DESIGN.md「既知の制約」の「中継の出力名を `.mjs` に固定する」)
- ランナーは、この入口 (`POST /dsh/reminders`) を受けたら、トークンから実行の会話を引き、`TimelineReminders` に尋ねて文を返す。要求と応答の形は同じ章の「`POST /dsh/reminders`」に定める
- 中継の要求は 5 秒で打ち切る (既存の `timeline-mcp-relay.mjs` と同じ期限)。打ち切ったら催促を付けずに、ツールの結果をそのまま返す

決定: 催促の処理は、dsh の設定の層の YAML 式 (`!!js`) の行に書く
理由: dsh のプラグインを作って配るには、開発者が置き場所の clone にファイルを足す必要がある。設定の層なら、ランナーが起動のたびに書く 1 つのファイルで足り、追加の依存も要らない。`withPermissions` と同じ書き方で済む
採らなかった案: dsh のプラグインを作り、置き場所の dsh の `~/.dsh/cordis.patch.yml` に読ませる (アプリが `~/.dsh` を書き換えないという決まりに反する。開発者の dsh の設定を触る)

### ハーネスの渡し方

渡すものの表は `features/harness.md`「実行に渡すもの」が正本である。以下の `<ランタイムのディレクトリ>` は `<版のディレクトリ>/dsh` で、無い古い版では版のディレクトリである。dsh の実物は、`<ランタイムのディレクトリ>/skills` を「設定の層」のスキルの置き場所に足し、プリセットの層を `--patch` で渡す。

- dsh は `customSkillDirs` のスキルを接頭辞の無い名前で読む (FEASIBILITY.md「PoC 結果 > dsh-skill-dirs」)。ハーネスの追加の指示は `features/harness.md`「ハーネスの追加の指示」の dsh 向けの文を使う
- 端末用のハーネスのスキル (`~/.dsh/skills`、`~/.agents/skills` に置いたもの) は止めない。dsh は、同じ名前なら渡したハーネスのスキルを先に使う。プロジェクトの根の `.dsh/skills`・`.agents/skills` に同じ名前があれば、そちらが先になる
- `init` の `plugins` には、ランタイムのディレクトリの `skills/` に `SKILL.md` が 1 つ以上あれば `{ name: OpenParams.harness.name, path: <ランタイムのディレクトリ>, version: OpenParams.harness.version }` を入れる。dsh が実際に読み込んだかは確かめない。使った版の記録は `features/harness.md`「使った版の記録」に従う
- 自動フローの指示は、スキルを「Skill ツールで読み込んでください」と書く。dsh ではスキルのツールの名前が `skill` なので、dsh 向けのハーネスの追加の指示で読み替えを伝える (`features/harness.md`「ハーネスの追加の指示」)
- サブエージェントは、ハーネスが生成したプリセットの層 `<ランタイムのディレクトリ>/presets.patch.yml` を `--patch` で渡して動かす。この層は、プリセットの登録簿、サブエージェントごとのプリセット、`subagent` ツールで選べるプリセットの一覧を持つ。AI は `subagent` ツールの `agent_preset` に名前 (例: `review-impl`) を指定して起動する (FEASIBILITY.md「PoC 結果 > dsh-presets」)
- プリセットの層は sukuna の層より前に渡す。sukuna の層は、プリセットの層と同じ行を書かない
- 端末の dsh は、ハーネスの行を `acp` 以外のプロファイルの層に書く (skanehira/harness の `docs/DESIGN.md`「ランタイムへの配り方」)。`acp` のプロファイルには端末用のハーネスが入らないので、sukuna が渡すプリセットと重ならない
- ランタイムのディレクトリが無い古い版では、`customSkillDirs` に `<版のディレクトリ>/skills` を渡し、プリセットの層は渡さない。サブエージェントは使えない

### Claude Code のプラグインのスキル

frontend-design のような、Claude Code だけに入れたプラグインのスキルも、dsh の会話で使えるようにする。

- 置き場所は `~/.claude` (`CLAUDE_CONFIG_DIR` があればそこ) の `plugins/cache/<マーケット>/<プラグイン>/<版>` である。dsh は置き場所の直下と `<名前>/SKILL.md` の 2 階層だけを読むので、この版のディレクトリの下の `skills` を `customSkillDirs` に渡す
- 渡す版は、古い版の印 (`.orphaned_at`) が無い版だけにする。Claude Code は版を入れ替えても前の版を消さず、`plugins/cache` の版のディレクトリに `.orphaned_at` を置いて古い版にする。印の無い版がそのプラグインの最新版で、`installed_plugins.json` に書かれた版とも一致する。古い版まで渡すと、一覧と実行で古い版・新しい版の同じ名前が重なる
- 一覧の呼び出しは、同じ `skills` を読む。置き場所は名前順に並べ、一覧と実行で同じ名前が勝つようにする
- `~/.claude` の置き場所はハーネスのスキルより後、`~/.dsh` と `~/.agents` より前にする。ハーネスに同じ名前があればハーネスのスキルを先に使い、端末用のスキルより先に使う
- スキルの置き場所をアプリの設定の画面で選ぶこと、プラグインの有効・無効をアプリで変えることは、この機能に含めない。Claude Code で入れたプラグインがそのまま見えるだけである

決定: Claude Code のプラグインのキャッシュを読まず、その `skills` だけを置き場所として渡す
理由: キャッシュは `<マーケット>/<プラグイン>/<版>/skills/<スキル>/SKILL.md` の 4 階層で、dsh が読む 2 階層に当たらない。版のディレクトリの `skills` を渡せば、SKILL.md を写さずに読める
採らなかった案: ハーネスのリポジトリの `dsh/skills` に frontend-design を写す (ハーネスを更新しないと直せず、Claude Code のプラグインの更新に追いつかない)。`~/.agents/skills` に写す (同じく写しの管理が要る)

### 1 回きりの呼び出し

題名の要約、定期レポート、タスクの分類の振り分けは、dsh のヘッドレスの実行で 1 回だけ呼ぶ。

- 起動は `<Node.js> <置き場所>/apps/cli/lib/bin.js --profile headless --patch <層のファイル> --json <prompt>` である。`cwd` はランナーの状態のディレクトリ (`<XDG_STATE_HOME>/sukuna/dsh/once`) にする。`DSH_PERMISSION_MODE` は `read-only` にする
- ヘッドレスの実行の行 (`headless-runner`) で、起動時の指示と JSON 出力の指定を受け取る。「許可の扱い」と同じ処理を登録し、`read-only` を適用する
- 層には「設定の層」のクラウドの接続先のキーの名前も書く。既定のモデルの行 (`agent-default-model`) には接続先、モデル、effort を書く。スキルの置き場所と追加の指示は書かない。既定のモデルの値は `features/agent.md`「エージェントとモデルの選び方」の小さいモデルに従う。`CompleteParams.system` は、`prompt` の先頭に置く
- ヘッドレスの実行は `~/.dsh/.credentials.yaml` を読まない。クラウドの API プロバイダーの会話の題名と定期レポートは、キーを環境変数か `~/.dsh/.env` に置いたときだけ作れる。読めなければ失敗を返し、題名と定期レポートは 1 回きりの呼び出しの失敗の扱いに従う
- ヘッドレスの実行もツールを持ち、`~/.dsh` に会話の記録を残す。ツールは外さない。`read-only` で書き込みを止める
- 標準出力の JSON Lines を読み、`final` の `text` を返す。`Completion.usage` の入力と出力は、最後の `step_end` の `usage` から返す。読めなければ 0 を返す。キャッシュの作成と読み取りは 0、`costUsd` は null、`model` は層に書いたモデルの名前を返す (`features/runtime.md`「Agent SDK を包む Port」)
- `CompleteParams.signal` が中断されたら、プロセスを止めて失敗を返す。60 秒で終わらなければ失敗にする

### 使えないもの

| 機能 | dsh の会話での扱い |
| --- | --- |
| 書きかけの文の表示 | 出ない。発言がまとまってから出る |
| 料金の目安 | `turn_end` の料金は null。ステータス行の料金の要素は出ない |
| サブエージェントの権限の確認 | 出ない。サブエージェントの操作は、起動した時点の主の AI の権限で決まり、確認を出さずに拒否される (「許可の扱い」) |
| サブエージェントの使用トークン数 | 出ない。利用量の画面のサブエージェントの行に数えない |
| サブエージェントの表示 | `_meta.acpSubagent` を送らない版の dsh では出ない (送る版では出る。「dsh のサブエージェント」) |
| サブエージェントの所要時間とツールの回数 | 回の終わりの知らせ (`ended.usage`) が届いた回だけ出る。dsh のプロセスが落ちた回と `_meta.acpSubagent` を送らない版では出ない (「dsh のサブエージェント」) |
| 番ごとのトークン数 | 0 で記録する。利用量の画面の集計に dsh の会話の番は数えない。アプリの AI 呼び出しは数える (`features/project-settings.md`「利用量」) |
| 利用枠 | 出ない |
| 送った発言の取り消し | 出ない。取り消しの操作に「DeepSeek Harness の会話では発言を取り消せません。」を出す |
| 会話の分岐 | 使えない。ストックのスレッドは新しい会話で始める |
| 作業場所の切り替え | 作業ディレクトリが変わると、直近の発言を渡した新しい dsh の会話で続く (「起動と初期化」)。それより前の発言は AI の文脈から外れる (履歴のツールでは読める) |
| CLI の履歴の引き継ぎ | 対象外。`:resume` の一覧に dsh の端末の会話は出ない |
| バックグラウンドのタスクの数 | 数えない。停止しても、dsh がバックグラウンドで動かすコマンドは止まらない |

## API

### ACP の `_meta.acpSubagent`

dsh の fork は、サブエージェントの知らせを主のセッション ID の `session/update` で送り、`update._meta.acpSubagent` を付ける。`_meta` は ACP の拡張点で、値の形を決めるのは送り手と受け手の間の約束である。標準のクライアントは値を読まない。

```ts
sessionUpdate: {
  _meta: {
    acpSubagent: {
      id: string;                // サブエージェントのセッションの ID
      runId: string;             // 1 回の始まりから終わりまでの ID
      parentToolUseId: string;   // この回を始めた起動の toolCallId。1 回目は主の会話の subagent の起動、続きの回はその回を始めた起動
      parentSessionId?: string;  // この子の直接の親のセッションの ID
      callId?: string;           // 始まりの知らせでは、その回を始めた subagent ツールの tool/call の callId (dsh の exec.callId)。ほかの知らせでは、その回の始まりの callId と同じ値
      subagentType?: string;     // dsh のプリセットの名前 (agent_preset)
      description?: string;      // 起動の説明
      prompt?: string;           // 依頼の文
      started?: { prompt: string | null; prompt_truncated: boolean }; // 始まりの知らせだけ
      ended?: {                  // 終わりの知らせだけ
        status: "completed" | "failed" | "stopped";
        summary: string;         // 最後の発言のテキスト、無ければ止まった理由
        usage: { durationMs: number; toolUses: number }; // 回の始まりから終わりまでの時間と、その回の子のツールの実行の数
      };
    };
  };
}
```

- dsh が送る知らせは、次の 3 種類である。どれも既存の標準の `sessionUpdate` の形を保つ。知らせの `sessionId` は主のまま
  - 始まり: `tool_call` (`toolCallId` は `subagent:<id>`、`title` は `subagent`、`kind` は `other`、`status` は `in_progress`) に `_meta.acpSubagent` (`runId`、`started` を付ける) を付ける。アプリはこれを `subagent_started` にする
  - 途中: 子のセッションの `assistant/message`・`tool/call`・`tool/result` を、`_meta.acpSubagent` (`id`、`parentSessionId`、`parentToolUseId`、`runId`) を付けた `agent_message_chunk`・`tool_call`・`tool_call_update` で送る。子の `tool_call` と `tool_call_update` の `toolCallId` は、子のセッションの中で一意な dsh の `callId` に接頭辞 `subagent:` を付けたもの (`subagent:<id>:<dsh の callId>`) にして、主のツールの実行と重ならないようにする。子の `tool_call_update` の `content` には主の `tool_call_update` と同じ形のテキストと画像のブロックを入れ、`status` は `completed` か `failed` に限る。子の `usage_update` と `agent_thought_chunk` は送らない (主の使用量の表示を子の値で上書きしないため)
  - 終わり: `tool_call_update` (`toolCallId` は `subagent:<id>`、`status` は `completed`、`failed`、`stopped` のどれか) に `_meta.acpSubagent` (`runId`、`ended` を付ける) を付ける。アプリはこれを `subagent_ended` にする。`ended.usage` の `durationMs` は、dsh の `subagent/start` の時刻から `subagent/end` の時刻までのミリ秒である。`toolUses` は、その `runId` のあいだにその子のセッションで起きた `tool/call` の数である。孫のセッションの `tool/call` は数えない
- 次の 2 つは、fork の dsh が守る約束である (アプリの実装は、この形を偽のプロセスの台本で確かめる)
  - `_meta.acpSubagent` は、サブエージェントの知らせにだけ付く。主の AI の知らせには付かない (アプリは `_meta` の有無で子と主を分ける)
  - 始まり・終わりの知らせの `_meta.acpSubagent` には `runId` と `callId` を必ず入れ、途中の知らせには `id`、`runId`、`parentToolUseId` を必ず入れる
  - 終わりの知らせの `ended.status` と `tool_call_update` の `status` は、dsh の回の `stopReason` (dsh の `subagent/end` の値) から次の表で決める

| dsh の `stopReason` | `ended.status` | `tool_call_update` の `status` |
| --- | --- | --- |
| `completed` | `completed` | `completed` |
| `aborted` | `stopped` | `failed` |
| `error`・`max-tokens`・`refusal` | `failed` | `failed` |
| そのほか | `failed` | `failed` |

- fork の dsh と合わせるときは、fork の ACP ブリッジのテスト (`packages/acp/acp/tests`) で、この節の形の知らせが送られることを確かめる
- 子の知らせの `session/request_permission` は送らない (dsh は子の承認をサブエージェントの権限の規則で処理する)
- 標準の ACP クライアントは、`_meta` の値を前提にしないので、同じ知らせを受けても主のセッションの更新として読むことができる

### `GET /api/settings` の `dsh`

```ts
dsh: {
  path: string | null;
  status: "none" | "ready" | "not_built" | "missing";
  version: string | null;
}
```

- `status` は「dsh の置き場所の設定」の表の 4 行に対応する。`version` は `ready` のときだけ値を持つ

### `PUT /api/settings/dsh`

- 要求は `{ path: string | null }`。`null` は設定を外す
- 成功は 200 と `GET /api/settings` の `dsh` と同じ形。保存したら `app` の `settings_changed` を配信する
- 400 `invalid_input` は、絶対パスでも `~` で始まるパスでもない値。`message` は「絶対パスか ~ で始まるパスを書いてください。」

ランナーの口は `GET /dsh/status` で、`GET /api/settings` の `dsh` と同じ形を返す。

### `POST /dsh/reminders`

dsh の設定の層に登録した催促の処理 (「計画の催促を届ける設定の層」) が、中継 (`dsh-reminder-relay.mjs`) を通して、ランナーに催促の要否を尋ねる口で、ランナーのソケットに置く。

- 要求のヘッダー `x-sukuna-timeline-token` に、環境変数 `SUKUNA_REMINDERS_TOKEN` の値を付ける。トークンは実行を開くたびに発行し、その実行の会話に結び付けて、実行を閉じるときに消す
- 要求の本文は `{ sessionId: string, event: "request" }` (主の AI のステップの始まり) か `{ sessionId: string, event: "tool", name: string, callId: string, succeeded: boolean }` (主の AI のツールの終わり)。`succeeded` は `tools/post-execute` に渡された結果の `isError` が偽のとき真にする (ツールの失敗と、ランナーが断った呼び出しは偽)。応答は `{ text: string | null }` で、催促の文が無ければ `text` は `null` にする
- トークンが無い、または実行が無ければ 401 を返す。それ以外は、`sessionId` が実行のセッションの ID と一致しない要求も、催促の文が無い要求も、`text` を `null` にした 200 で返す。催促の処理は、応答が非 200 か届かないときは催促を付けない

### 計画の催促の判断

ランナーは、`POST /dsh/reminders` を受けたら、トークンに結び付けた会話の実行の `TimelineReminders` に、Claude Code の `PostToolUse` と同じ引き方で尋ね、催促の文を応答で返す。実行が閉じている、または会話の状態が番の動いていない (`working` でない) ときは、催促の文を返さない。要求の数は `event` が `request` のときに `requestStarted` で数え、`event` が `tool` のときに `toolFinished` に渡す。

- `toolFinished` に渡すツールの名前は、dsh が送る名前 (dsh のツールの名前は `bash` など、アプリのツールは `mcp__sukuna__timeline_tasks` など) を、「ACP の出力の写し方」の表で `tool_use` に写す名前と同じに写したもの (Claude Code の写し方と同じ名前: `bash` は `Bash`) にする。成功は要求の `succeeded` を使う
- `tool/result` の記録は `tools/post-execute` の後に保存される。催促の判断は記録を待たず、`tools/post-execute` に渡された結果の `isError` で成功を決める。別の処理が `block` を返した呼び出しは、式が `next()` の結果の `kind` で知り、`succeeded` を偽にして送る
- 要求は中継が待つ 5 秒の期限内に答える。ランナーは応答を待たない処理 (記録の保存など) を挟まない
- 計画の木があるかどうかは、Claude Code の催促と同じく、ランナーが記録の操作の表から再生して確かめる (この記録はツールの結果ではなく、既に保存されている過去の計画の操作を読む)
- ツールを並行して終えたときは、`POST /dsh/reminders` が同時に複数届く。催促は `TimelineReminders` の数え方 (`features/work-monitor.md`「計画の催促」の「ツールを並行して終えた場合も 1 回にする」) に従い、番の 1 回に 1 つにする

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| dsh のプロセスの起動、ACP の JSON-RPC の読み書き、要求への応答 | アダプター | `src/runner/modules/conversation/adapter/dsh-rpc.ts` | 作る |
| dsh の実物 (`AgentPort` の各操作、設定の層、許可の扱いの写し方、許可の確認、アプリのツール、ハーネスの渡し方、1 回きりの呼び出し) | アダプター | `src/runner/modules/conversation/adapter/dsh-acp.ts` | 作る |
| ACP の知らせを `AgentOutput` に写す (「ACP の出力の写し方」「dsh のサブエージェント」: `subagent` ツールを `Agent` に写す、`_meta.acpSubagent` 付きの知らせを `parentToolUseId` と `subagent_started` / `subagent_ended` に写す) | アダプター | `src/runner/modules/conversation/adapter/dsh-mapping.ts` | 作る |
| ACP の知らせと要求の Zod のスキーマ (使う項目だけ。知らない項目を許す。`_meta` の `acpSubagent` を読む) | アダプター | `src/runner/modules/conversation/adapter/dsh-protocol.ts` | 作る |
| dsh の子プロセスの PID の記録と、再起動のときの止め方 | アダプター | `src/runner/modules/conversation/adapter/child-processes.ts` | 足す |
| dsh の実行が終了したときの許可待ちの解除 | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| アプリのツールをすべて公開する中継の口 | アダプター | `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 足す |
| 計画の催促の処理の行 (dsh の設定の層の YAML 式)、催促の入口の環境変数 | アダプター | `src/runner/modules/conversation/adapter/dsh-acp.ts` | 足す |
| 要求の開始とツールの終了をランナーに送る催促の中継の入口 (実行ごとの一時トークンを付けてランナーのソケットへ HTTP の要求で送る) | アダプター | `src/runner/dsh-reminder-relay.mjs` | 作る |
| 催促の中継のビルドの入口 (`entryFileNames` で `.mjs` を固定する条件に `dsh-reminder-relay` を足す) と、中継の入口のパスの受け渡し | 配線 | `./vite.config.ts`, `src/runner/main.ts`, `src/runner/app.ts` | 足す |
| 催促の入口 (`POST /dsh/reminders`)、実行ごとの一時トークンから実行の会話を引く台帳、`TimelineReminders` に尋ねる処理 | アダプター・ユースケース | `src/runner/modules/conversation/adapter/timeline-mcp.ts`, `src/runner/modules/conversation/usecase/runtime.ts`, `src/runner/modules/conversation/domain/agent-port.ts` | 足す |
| 置き場所の検査と状態の文 → settings | ユースケース | `src/runner/modules/conversation/usecase/dsh-status.ts` | 作る |
| ランナーの `GET /dsh/status` | アダプター | `src/runner/modules/conversation/adapter/ipc-routes.ts`、`src/shared/ipc.ts` | 足す |
| `PUT /api/settings/dsh` の値の展開と保存 → settings | ユースケース | `src/server/modules/settings/usecase/save-dsh.ts` | 作る |
| `GET /api/settings` の `dsh` と `PUT /api/settings/dsh` の入力の検査とハンドラ | 共有・API ハンドラ | `src/shared/settings/settings-schema.ts`、`src/server/modules/settings/adapter/routes.ts` | 足す |
| 設定の画面の「全体」タブの「DeepSeek Harness」の行 | UI | `src/front/pages/settings.tsx` | 足す |
| 組み立てで、dsh の実物をエージェントの振り分けにつなぐ | インフラ | `src/runner/app.ts` | 足す |
| ランタイムのディレクトリの決め方に `dsh/` を足す (`features/harness.md`「実行に渡すもの」) | ユースケース | `src/runner/modules/conversation/usecase/run-options.ts` | 足す |
| dsh の会話に、dsh 向けのハーネスの追加の指示の文を選び、`run-options.ts` で決めたランタイムのディレクトリを文に渡す (`features/harness.md`「ハーネスの追加の指示」) | ドメイン | `src/runner/modules/settings/domain/harness-instructions.ts` | 足す |

## エッジケースの決定

1. 空・最小データ: 置き場所が未設定なら、DeepSeek Harness を選べない。すでに dsh を選んだプロジェクトと会話は、実行を開くときに「DeepSeek Harness の置き場所が設定されていません。」で `failed` (`error`) にする。転送に対応していない dsh では、`subagent` ツールを `Agent` に写した起動の行に属する記録が無いので、`features/subagent.md`「サブエージェントの束ね方」の規則で一覧に並ばない。会話の本文の起動の行はこれまでどおり出る
2. 上限・境界値: モデルの一覧の読み込みは 8 秒、1 回きりの呼び出しは 60 秒で失敗にする。閉じるときは SIGTERM から 5 秒で SIGKILL にする。DGX Spark の同時リクエストの上限は、アプリでは数えない (DESIGN.md「既知の制約」)。サブエージェントの依頼の文は `subagent_started` の `prompt` と同じく 16 KiB、最後の発言の `summary` は 64 KiB で切る (`features/runtime.md`「サブエージェントの記録」)
3. エラー時に利用者へ見えるもの: dsh が起動できない、キーが無い、接続先が定義に無いときは、会話を `failed` (`error`) にし、止まった理由を出す (「API プロバイダーとモデルの写し方」)。記録した接続先の定義を `~/.dsh` から消すと、その会話は再開できず同じく失敗にする。開発者は会話の設定で API プロバイダーを選び直せる。画像を受けないモデルに画像を送ったときは、その番を失敗にする
4. 並行操作・二重実行: 会話ごとに操作を 1 列に並べるランナーの決まりは、dsh の実行にも当たる。番が動いているあいだは `session/prompt` を送らない。API プロバイダーの変更は番が動いていないときだけ受ける (`features/agent.md`「会話の設定」)。ツールを並行して終えたときは `POST /dsh/reminders` が同時に複数届く。催促は `TimelineReminders` の数え方に従い、番の 1 回に 1 つにする。`sessionId` が実行のセッションと一致しない要求 (サブエージェントのセッションからのもの) は数えない
5. 再表示時の整合: 設定の画面は、開くたびに置き場所の状態を読み直す
6. 表示の寿命: 置き場所の状態の文は、設定を読み直すまで出す
7. 送る前のデータ: 置き場所の欄は、Enter で保存するまで送らない。Esc で欄を閉じると書きかけを捨てる
8. 状態の移り変わり: 会話の状態の移り変わりは `features/runtime.md`「会話の状態の移り変わり」に従い、dsh の出力も同じ `AgentOutput` で移る
9. 自動で進むこと: 利用枠切れが無いので、利用枠の自動の再開は起きない。dsh が自分で行う再試行は、ランナーからは見えない
10. 端末と画面をまたぐこと: 端末の dsh の設定とキーを、アプリの dsh の実行も使う。アプリは `~/.dsh` を書き換えない
11. 並びと数え方: 1 つの API プロバイダーのモデルの選択肢は、`configOptions` の順に並べる。サブエージェントの一覧の並びと数え方は、`features/subagent.md`「一覧の見出しと行」に従う
12. 既存への波及: dsh の `subagent` ツールを `Agent` に写すと、起動の行の Enter がサブエージェントの表示を開く対象になる (`features/conversation.md`「会話に並べる行」)。`isLaunchTool` は `Agent` と `Task` の名前で起動の行を決めるので、dsh の `subagent` ツールはこの名前のまま写す。転送に対応していない dsh では子の記録が無いので、Enter で「このツールの実行では、サブエージェントが始まっていません」を出す。dsh の会話の `subagent` ツールの結果の Markdown 表示 (`features/conversation.md`「ツールの結果を開く・隠す」) は `Agent` の結果と同じになる。サブエージェントの一覧の空表示の案内 (`features/subagent.md`「一覧の見出しと行」) の「Agent ツール」は変えない (dsh のツールも `Agent` の名前で記録するため)。`features/agent.md`「何を作るか」「エージェントごとのタイムラインの扱い」と `features/project-settings.md`「利用量」が、dsh はサブエージェントの中の発言を表示できないと書いている箇所は、記録を送る版の dsh では出すと直している

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-094）設定の画面の「全体」タブで DeepSeek Harness の置き場所を書くと、ビルド済みなら版が出て、ビルドしていなければビルドの案内が出る | 単体 |
| （US-094）DeepSeek Harness の会話で AI がコマンドを実行してファイルを書き換えると、会話にツールの行と差分が Claude Code の会話と同じ形で並ぶ | 単体 |
| （US-094）許可の扱いを毎回確認するにした DeepSeek Harness のプロジェクトで AI がファイルを書き換えようとすると、許可の確認が出て、拒否するとファイルは書き換わらない | 単体 |
| （US-094）DeepSeek Harness の会話で AI がアプリのツールで質問や issue の作成をすると、Claude Code の会話と同じに質問が出て issue が作られる | 単体 |
| （US-094）ハーネスを設定すると、DeepSeek Harness の会話にもその版のスキルが渡る | 単体 |
| （US-094）DeepSeek Harness の会話を止めてから続きを送ると、同じ会話の文脈で AI が続ける | 単体 |
| （US-094）DeepSeek Harness の会話の題名は、Claude Code を呼ばずに DeepSeek Harness で作られる | 単体 |
| （US-094）DeepSeek Harness の会話で、AI に渡すツールに組み込みの計画ツール (`todo_write`) は含まれず、計画は sukuna の `timeline_tasks` に書く | 単体 |
| （US-094）計画を書かずにツールを実行し続ける DeepSeek Harness の会話では、ランナーが計画の催促を次の手順へ渡し、AI は計画を `timeline_tasks` に書く | 単体 |
| （US-094）サブエージェントの記録を送る DeepSeek Harness では、AI がサブエージェントを起動して作業を任せると、サブエージェントの一覧にその作業が並び、選ぶと頼まれたこと・発言とツールの実行・報告が見える | 単体 |
| （US-094）サブエージェントの記録を送る DeepSeek Harness でサブエージェントに作業を任せると、サブエージェントの一覧と詳細に、回の所要時間とツールの回数が出る | 単体 |
| （US-094）サブエージェントの記録を送らない DeepSeek Harness では、起動したサブエージェントは一覧に並ばず、会話の本文の起動の行はこれまでどおり出る | 単体 |

E2E 対象動線: なし

- 単体は、dsh の起動を偽のプロセスに差し替える。テスト内の Node.js のストリームを通して、台本どおりに ACP の通知と要求を送る。本物の dsh と DGX Spark は呼ばない (DESIGN.md「開発・検証コマンド」)。催促の処理がランナーへ送る要求は、偽の dsh プロセスの代わりにテストから `POST /dsh/reminders` へ直接送る。設定の層の式が催促の処理を登録し、環境変数 `SUKUNA_REMINDERS_SOCKET`・`SUKUNA_REMINDERS_TOKEN`・`SUKUNA_REMINDERS_ENTRY` を読むことは、偽の dsh プロセスが受け取った設定の層と環境変数で確かめる

- 単体の偽のプロセスの台本には、`_meta.acpSubagent` 付きの知らせと付かない知らせの両方を流す。付く方の終わりの知らせには `ended.usage` (`durationMs` と `toolUses`) を入れる
