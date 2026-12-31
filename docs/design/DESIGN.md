<!-- product-mode: webapp -->
# mantra 設計書

- 種別: 設計書

## 目的とスコープ

Claude Code と Codex のエージェントを、プロジェクトと会話の単位で動かして見張るための Web アプリを作る。プロジェクトの既定は設定で選び、開発者が始めた会話では途中でも切り替えられる (`features/agent.md`)。Mac Studio で動かし、Tailscale か同じローカルネットワーク (Wi-Fi) につないだ PC のブラウザから、Vim と同じ操作感で使う。スマホやタブレットなど、タッチで操作する端末のブラウザからは、スマホ専用の画面で使う。使うのは開発者 1 人である。Git のリポジトリは GitHub のものを前提とし、登録のときに確かめない。Git のリポジトリでないディレクトリも登録でき、会話をそのディレクトリで始めて使う (`features/project-settings.md`「登録」)。

設計と検証は、開発者 1 人が普段使う場面に絞る。自分で複数のタブを使うことや、操作中に AI が作業を進めることも含む。通常の利用では起きない組み合わせに専用の処理やテストは設けない。

作るもの:

- コマンド行でシェルコマンドを補完して実行し、`:r!` で出力を入力欄に入れる。挿入後の本文は 10 万文字までで、欄ごとの制限も守る (UC-002、`features/command-line-shell.md`)
- 会話で承認された設計を、同じ会話と作業場所のまま実装する。実装の結果を確かめ、承認で手元の既定ブランチに merge する。マージはプロジェクトの列に並べて順に行い、コンフリクトは AI に解かせて、人間の確認が要らないときは自動でマージし直す (UC-002、`features/design-implementation.md`、`features/merge-approval.md`)
- 会話で AI に作業を頼み、発言・ツールの実行・差分を読み、質問に答える (UC-002〜UC-006)
- 決まった時刻や繰り返しの規則で、同じ指示を会話に届ける。会話で AI に頼むか管理画面で作り、配達の記録と、会話の見出しの時計と一覧のカード・左のツリー・切り替えの窓・検索の印から確かめられる。新しい会話に届けるときは、エージェントと API プロバイダーとモデルをタスクごとに選べる (UC-019、`features/scheduled-tasks.md`)
- PC ではワークスペースを選び、そこに所属するプロジェクトの会話をボードで見る (UC-001、UC-014)
- PC で会話とターミナルを上下・左右に分割して並べ、`:new` / `:vnew` / `:new terminal` で開く。既存の会話は切り替えの窓、左のツリー、会話の検索から `Ctrl+v` / `Ctrl+x` で開き、`Ctrl+w` で移り、`Ctrl+r` のリサイズモードで大きさを変え、`Ctrl+w H / J / K / L` で端へ移せる (UC-002、UC-011、UC-013、`features/window-manager.md`)
- PC の一覧のカラムと左のツリーのプロジェクトの並びを、マウスでドラッグして並び替え、全タブ・全端末で共有する (UC-001、`features/ordering.md`)
- 会話の AI が知らせた工程と、会話が作った GitHub の PR の状態、開発者がコマンドで設定したステータスから、会話の工程を決めてボードのカラムに出す。ペンディングのカラムには中断した会話を置ける (UC-011、`features/conversation-stage.md`)
- worktree、ターミナル、プロジェクトの設定、アプリの導入と保守 (UC-013〜UC-015)
- 完了した会話から開発者の指摘と AI のつまずきを教訓として拾い、ハーネス・個人の指示・プロジェクトを直す改善案を作って、開発者が OK したものを反映する。改善案の AI は読み取りと検索のツールでリポジトリのファイルを調べる (UC-017、`features/lessons.md`、`features/improvements.md`)
- 過去の会話の計画を集計し、どの手順に何で時間がかかり、どれだけトークンを使ったかを PC の統計の画面で見せる (UC-018、`features/stats.md`)
- スマホの画面で、自分待ちの会話を見つけ、返事・停止・会話の開始をする (UC-016、`features/phone.md`)。全体とプロジェクトの設定・利用量・作業の統計・ターミナル・サブエージェントの表示は PC だけで行う (BR-080)

初期版でやらないこと:

- issue の管理と、issue を監視して AI を起動する処理。issue・PR の差分・CI の結果は GitHub で見る。開発の進め方は「横断規約 > 既存のスキルと GitHub」に従う

- ブラウザの通知 (Web Push と Service Worker)。アプリは `http://macstudio:<port>` か `http://macstudio.local:<port>` で開き、対応が要る変化は、画面の右上の通知の領域とタブの題名の件数で知らせる (`features/notices.md`)。通知を出す判定と記録は作るので、HTTPS で開く構成にしたときは、通知の送信と購読だけを足す
- iPhone への通知
- タブレット専用の画面。iPad などのタブレットには、スマホの画面を画面の幅いっぱいに出す (`features/phone.md`「端末の判定」)。スマホより大きい画面に合わせた画面は、別に設計する
- ダークテーマ (アプリ全体の明暗の切り替え)。ターミナルの画面だけは暗い配色に固定する (`features/worktree-terminal.md`「ターミナルの画面」)
- 複数人での利用

## アーキテクチャと技術選定

### 全体構成

プロセスは 2 つに分ける。画面のサーバーを入れ替えても AI を止めないためである (BR-069)。

```mermaid
flowchart LR
  B[ブラウザ<br>React の SPA] -- HTTP / WebSocket --> S[画面のサーバー<br>Hono]
  S -- Unix ドメインソケット --> R[ランナー<br>Claude Agent SDK と Codex app-server]
  S --- D[(SQLite)]
  R --- D
  R -- 子プロセス --> C[Claude Code]
  C -- Ollama Cloud の選択時のみ --> O[ollama.com]
  C -- Fireworks の選択時のみ --> F[api.fireworks.ai]
  R -- 子プロセス --> X[Codex CLI]
  R -- gh / git --> G[GitHub とリポジトリ]
  S -->|MagicDNS 名の取得| T[Tailscale CLI]
```

| プロセス | 役割 |
| --- | --- |
| 画面のサーバー | SPA の配信、API、WebSocket での配信、接続範囲の制御、ファイルの読み取りと検索、ファイルツリーで選んだファイルかフォルダを open コマンドで開くこと、ターミナル、Web Push の送信。開発者の操作で行う `git` と `gh` の実行 (worktree の一覧・作成・削除) |
| ランナー | 会話ごとの AI の実行 (Claude Code は Agent SDK、Codex は `codex app-server`)、会話のイベントの保存、会話の PR の確認 (`features/conversation-stage.md`「PR の確認」)、AI がツールで渡した質問の受け取り (`features/recap.md`「質問の受け取り」)、利用枠の戻りを待つタイマー |

- 2 つのプロセスは同じリポジトリの別の入口から起動する。データは同じ SQLite のファイルを共有する
- 画面のサーバーからランナーへの操作 (指示の送信、停止、分岐など) は、Unix ドメインソケットの上の HTTP で送る
- ランナーから画面のサーバーへは、同じソケットの上の配信 (改行区切りの JSON) で「どの会話が変わったか」を知らせる。中身は SQLite から読む。画面のサーバーが再起動しても、保存済みの通し番号から読み直せる
- ランナーが再起動したときの扱いは「横断規約 > ランナーの再起動」に書く

### 層と依存の向き

`fullstack-worker-template` の構成に、ランナーを足す。

| ディレクトリ | 中身 |
| --- | --- |
| `src/front` | SPA。`pages`、`components`、`buffer` (画面の土台のうち Vim のバッファ、キー、ウィンドウの並び)、`items` (画面の土台のうち部品のウィンドウと値の欄)、`phone` (スマホの画面。`buffer` のキーとウィンドウ、`items` を使わない)、`lib` (API・配信・状態と、会話の行の組み立て。PC とスマホが共有する) |
| `src/server` | 画面のサーバー。`main.ts` (入口)、`app.ts` (組み立て)、`modules/<コンテキスト>/{domain,usecase,adapter}`。プロセスに 1 つだけ置く部品として `runtime.ts` (データベースの接続と WebSocket の受け口)、`ws-hub.ts` (配信)、`runner-link.ts` (ランナーとの接続) |
| `src/runner` | ランナー。`main.ts` (入口)、`app.ts` (組み立て)、`modules/<コンテキスト>/{domain,usecase,adapter}` |
| `src/shared` | 画面・サーバー・ランナーが共有する型と Zod のスキーマ (API の入出力、イベント、プロセスの間のやりとり、データベースのスキーマ)。入出力を持たないドメインの関数 (例: 会話の工程の決め方) と、複数のプロセスやコンテキストが共有する Port と型、複数のプロセスが共有する IO の補助 (`git` とコマンドの実行、ファイルの読み取り、DB の接続) も置く |
| `harness/` | ハーネスの原本と、Codex 用のサブエージェントの生成物と生成の道具。Claude Code のプラグインの形で置く。アプリのコードではなく、アプリから import しない (`features/harness.md`「置き場所」) |

- `domain` はフレームワークにも外側の層にも依存しない。`usecase` は `domain` だけに依存する。`src/front` は `src/server` と `src/runner` を import しない。境界は lint で強制する (PoC `vite-plus-node-stack`)
- 画面のコードは、Node の組み込みモジュールか Node 専用のライブラリ (`better-sqlite3`、`sharp`、`node-pty`、`drizzle-orm`) を import する `src/shared` のモジュールを import できない
- 共有のモジュールを通してそのようなモジュールに届く `src/shared` のモジュールも import できない。境界は lint で強制する
- 外界 (Agent SDK、Codex の app-server、`git`、`gh`、時計、乱数、Tailscale、Web Push) は `domain` の Port で受け、組み立ての場所で実物を渡す。テストでは偽物に差し替える
- コンテキストは次の 10 つとする: `conversation`、`recap`、`stock`、`pull-request` (会話の PR の確認)、`workspace` (ワークスペース・プロジェクト・worktree・ファイル・ターミナル)、`inbox` (一覧・未読・通知)、`settings`、`flow` (教訓・改善案)、`ime` (日本語入力の辞書と学習)、`schedule` (定期タスク)
- コンテキストは、同じプロセスの他のコンテキストを import できない。境界は lint で強制する。テストの補助 (`test-support`) とテストのファイルは除く
- 複数のコンテキストが使う型・Port・規則は `src/shared` に置き、コンテキストの実装どうしの結び付けは `src/server/app.ts` と `src/runner/app.ts` (画面のサーバーの worktree とマージの片付けは `src/server/runtime.ts` など) で行う

- AI に渡すアプリのツールの登録の口は、`src/shared/agent-tools.ts` に置き、ツールの登録はそれぞれのコンテキストの `adapter/` に置く (新しい会話を作るツールは `src/runner/modules/conversation/adapter/`)。どの会話にどのツールを渡すかは `features/conversation.md`「会話の種類ごとに渡すツール」に従う
- 3 つの層は、コンテキストが使う分だけ置く
- `src/server/modules/identity` はコンテキストではない。テストで接続元を組み立てる補助 (`test-support.ts`) だけを置く

### 技術選定

| 層 | 技術 | 選定理由 |
| --- | --- | --- |
| ツール | Vite+ (`vp`)、pnpm、lefthook | テンプレートと同じ。開発・テスト・lint・ビルドを `vp` に揃える。1 つのプロジェクトで SPA とサーバーを開発・テスト・ビルドできた (PoC `vite-plus-node-stack`) |
| 画面 | React 19、SWR、Tailwind CSS v4 | テンプレートと同じ。ルーティングのライブラリは使わず、URL の解析と今の画面の保持を `src/front/lib/routes.ts` と `src/front/shell/navigation.ts` で持つ |
| 画面のバッファ | CodeMirror 6、`@replit/codemirror-vim` | 会話・スレッド・ファイルなど、文字の位置で選んで引用するウィンドウと入力欄に使う。1 万行に追記しながら操作しても、描画まで最大 21 ミリ秒だった (PoC `codemirror-vim-buffer`) |
| 部品のウィンドウ | React 19 の部品、`@lezer/markdown` | ツリー・設定・操作のウィンドウと、一覧とプロジェクトの画面のボードと、AI が変えた箇所の一覧に使う。共通のキー操作と、ボタンや欄でのキー操作を組み合わせる。Markdown は構文木から React の要素を作って描く (`features/buffer-ui.md`「部品のウィンドウの操作」) |
| 入力欄の日本語入力 | anthy-unicode を emscripten で WASM にしたもの | OS の IME を使わずに、入力欄の中でかな漢字変換する。ブラウザの中で動くので、どの PC のブラウザから開いても同じに使える。変換 1 回は 2ms ほどで、メインスレッドから同期に呼べる (PoC `anthy-wasm`、`features/prompt-ime.md`) |
| 図 | Mermaid (`mermaid`) | Markdown として描く文 (会話、タイムラインの定期レポートなど。どの行かは `features/buffer-ui.md`「行の種類と装飾の持ち方」) と Markdown のファイルの `mermaid` のコードブロックを図にする。図を描くときだけ読み込むので、最初に読む画面のファイルは大きくならない (`features/files.md`「Mermaid の図」) |
| サーバー | Node.js、Hono (`@hono/node-server`) | テンプレートの Hono を Node.js で動かす。Mac Studio で動かすため Cloudflare には依存しない |
| AI の実行 | Claude Agent SDK (TypeScript) と、Codex CLI の `codex app-server` (`@openai/codex` 0.177.1 に固定して入れる) | Agent SDK では、会話、skills、選択式の質問、再開、停止、分岐がすべて成立した (PoC `agent-sdk-conversation`、`agent-sdk-resume`、`agent-sdk-interrupt`、`agent-sdk-thread`)。app-server では、同じ機能に加えて、アプリのツールと発言の手前からの作り直しが成立した (PoC `codex-app-server`) |
| データ | SQLite (`better-sqlite3`)、Drizzle ORM | 1 台で動かすので別のデータベースのサーバーが要らない。Drizzle ORM の安定版には Node.js 組み込みの SQLite のドライバが無い (PoC `vite-plus-node-stack`) |
| 画像の変換 | `sharp` | PNG を可逆 WebP に変換してデータベースに保存する。変換できない PNG は元のまま保存する |
| 画面との通信 | REST の API と WebSocket (`ws`) | 操作は API、AI の出力と状態の変化の配信は WebSocket に分ける |
| 検証と型 | Zod、neverthrow、ulid | テンプレートと同じ |
| テスト | Vitest (`vp test`)、Testing Library、Playwright、fast-check (`@fast-check/vitest`) | 画面 (jsdom) とサーバー (本物の SQLite) を 1 つの設定で流せた (PoC `vite-plus-node-stack`)。fast-check は、Vitest と Vite+ の設定を変えずに、project を分けても動く |
| 接続範囲 | ループバック、Tailscale IPv4、ローカルネットワークのプライベート IPv4 | TCP の接続元で判定する |
| 通知 | Web Push (`web-push`、VAPID)、Service Worker | 購読・送信・ページを閉じた状態での受信・取り下げが通った (PoC `web-push-tailscale`) |
| ターミナル | `node-pty`、xterm.js | 擬似端末がビルドの成果物から動いた (PoC `vite-plus-node-stack`)。Normal モードも xterm.js の表示の上で、選択とスクロールの API を使って作る (`features/buffer-ui.md`「ターミナルの Normal モード」) |

却下した案:

| 却下した案 | 採用した案 | 理由 |
| --- | --- | --- |
| Tailscale の HTTPS (`tailscale serve`) で配信して Web Push を使う | サーバーが 0.0.0.0 で待ち受け、`http://macstudio:<port>` か `http://macstudio.local:<port>` で開く。通知は、ページが安全なオリジンとして開かれているときだけ有効にする | `tailscale serve` を使わないと決めたため。`http://macstudio:<port>` では Chrome が Service Worker と通知を使わせない。Chrome の例外指定をするか HTTPS で開くと使える (PoC `web-push-tailscale`)。有効にする手段は「未解決の論点」に書く |
| 追記のたびにエディターの状態を作り直す (UI スケッチの作り) | 追記を transaction の dispatch で行う | 作り直すと、入力途中の回数の指定・ビジュアルモード・検索の入力欄が消え、スクロールの位置も飛ぶ (PoC `codemirror-vim-buffer`) |
| issue をアプリで管理し、AI にアプリのツールで読み書きさせる | issue は GitHub の issue を使い、AI が会話の中で `gh` で読み書きする | 既存のスキルは `gh` で GitHub の issue を読み書きする。アプリで管理すると、スキルの手順をアプリのツールに読み替えさせる指示が要る |
| issue をきっかけに、アプリが精査・設計・実装の会話を始めて merge まで進める | 開発者が会話で設計を頼み、承認後に設計の AI が同じ会話に実装の指示を預ける | プロジェクト独自のスキルを使うプロジェクトや、既定ブランチへの直接 push を禁止したプロジェクトでは、アプリが固定した流れとスキルが使いにくい |
| 登録のときに `gh repo view` で GitHub のリポジトリかを確かめる | 確かめない | Git のリポジトリは GitHub のものを前提にするので、登録を断る場面は無い (`features/project-settings.md`「登録」) |
| サーバーを Bun で動かす | Node.js | Agent SDK と擬似端末の部品を Bun で確かめる手間が増える |
| Codex を `@openai/codex-sdk` で動かす | `codex app-server` | SDK は非対話の `codex exec` を番ごとに起動するだけで、許可の確認・選択式の質問・番の途中への入力・分岐・利用枠を扱えない。`codex exec` は承認の要求をすぐに断る (PoC `codex-app-server`) |

### AI の実行の作り

- 会話で使うエージェントとモデルは `features/agent.md`「エージェントとモデルの選び方」に従う。実行は共通の Port (`AgentPort`) の後ろで選ぶ
- 1 つの会話は、ランナーの中の 1 本の実行として動かす。開発者の指示は、開いたままの入力の流れに足して送る。Codex では、番が動いていなければ新しい番として、動いていればその番に足して送る
- ユーザーのスキル、プラグイン、指示ファイル、フックは、端末の Claude Code と Codex と同じ設定から読む
- Claude Code の会話では、端末用のタイムラインプラグインを止める (`features/runtime.md`「Claude Code の実行でタイムラインを渡す」)
- ハーネス (開発の流れのスキル・サブエージェント・規約の一式) は、mantra のリポジトリの `harness/` に原本だけで置く。アプリは会話の実行を開くたびに、その `harness/` をプラグインとして渡す。Codex には、同じスキルと、`harness/codex-agents/` の TOML を渡す。端末の CLI には入れない。どの版で動いたかは記録しない (`features/harness.md`)
- 質問と許可の確認は、ランナーが受け取って保存し、開発者の回答が届くまで待たせる。AI の質問は、アプリのツール (`ask_developer`) と、Claude Code と Codex の質問ツールのどちらから来ても、同じ記録・回答の仕組みと画面にする
- スレッドは、元の会話の分岐として作る。分岐は会話の履歴だけを分け、ファイルは元の会話と共有する
- 開発者が会話で頼んだ設計の続きは、承認と設計手順の完了後、同じ会話と作業場所で実装スキルで始める。実装スキルは設計スキルの起動記録で決め、記録が無い会話では完了の知らせに渡された実装スキルを使う。新しい会話も worktree も作らず、実装の指示を同じ会話に預けて、今の番が終わったら届ける (「横断規約 > 既存のスキルと GitHub」)
- 開発者が始めた会話の実行には、工程と PR を知らせるツールと、その使い方の追加の指示を渡す (`features/conversation-stage.md`「AI への追加の指示」)
- 開発者が始めた会話の実行には、定期タスク・改善案・会話の機能の説明と、その機能を操作するツールの使い方を追加の指示で渡す (`features/app-guide.md`「AI への追加の指示」)
- 会話とスレッドの AI は、判断を求めるときにアプリのツール (`ask_developer`) で、質問と選択肢を 1 件ずつ渡し、回答が届くまで待つ。ランナーは渡された質問を `question` の記録にして、質問の一覧に足し、回答が届いたら 1 通にまとめた文をツールの戻りとして返す。発言の文章から質問を拾う処理は持たない (`features/recap.md`「質問の受け取り」)
- どの会話の実行にも、判断の求め方の指示をシステムプロンプトの追記で渡す。指示は、質問の渡し方を示し、選択肢を構造で渡す書き方を伝える (`features/recap.md`「判断の求め方の指示」)
- スレッドの実行には、結論が出てもその場でファイルを直したりアプリの操作をしたりせず、確定した事項と何をどう直すかを元の会話の AI への指示の文として発言に書くよう追加の指示で伝える。確認のためでもファイルは書き換えず読み取りと検索だけで調べる。ファイルの変更やアプリの操作は、開発者がスレッドで指示しない限り元の会話の AI が行う。スレッドの AI のツールは制限しない (BR-020)。Claude Code では、分岐元の会話の記録済みシステムプロンプトを使わないよう `systemPrompt.snapshot` を `false` にして開き、要求ごとに作り直したスレッドの追加の指示を届ける (`features/stock-thread.md`「スレッドの AI への指示」)
- ランナーはどの会話でも、開始時と再開時に履歴ツールと共通の指示を AI に渡す。過去の決定やその理由、作業の流れが分からないときは、推測したり開発者に聞き直したりする前に履歴を調べるよう指示する。AI は `history_search` で同じ会話の発言を探し、`history_read` でその発言と前後のやり取りを読める (BR-131、`features/conversation.md`「AI に渡すツール」)
- 題名は最初の指示から、概要と定期レポートは作業の記録から作る。対象会話の接続先を使い、モデルは `features/agent.md`「エージェントとモデルの選び方」に従う。

## 開発・検証コマンド

| 用途 | コマンド |
| --- | --- |
| 依存の導入 | `vp install` |
| 開発 (画面のサーバーとランナー) | `vp dev --port <port> --strictPort` |
| 開発 (ランナーだけ) | `vp run dev:runner` |
| テスト (画面とサーバーとランナー) | `CI=1 vp test --run` |
| 型・lint・フォーマットの検査 | `vp check` |
| ビルド | `vp build` |
| ビルド済みサーバーの結合テスト (`scripts/test-built-server.ts`) | `vp build && vp run test:built-server` |
| Codex 用のサブエージェントの生成 (確認は `--check` を付ける) | `deno run -A harness/tools/build-codex-agents.ts` (`features/harness.md`「Codex 用のサブエージェントの定義」) |
| マイグレーションの生成 (最新のスナップショットが無いあいだは、SQL と `meta/_journal.json` に手で足し、スナップショットは作らない) | `vp exec drizzle-kit generate --dialect sqlite --schema ./src/shared/db/schema.ts --out ./src/shared/db/migrations --breakpoints` |
| E2E | `vp run e2e` |
| コマンド行のシェルコマンドの E2E (zsh の補完と実行結果の確認) | `MANTRA_E2E_SHELL=zsh vp run e2e e2e/command-shell.spec.ts` |
| 本番の起動 | `PORT=<port> vp run prod` (`MANTRA_BUILD_OUT_DIR=.mantra-prod/dist` を付けた `vp build` のあとに `scripts/prod.mjs` が 2 つのプロセスを起動する。`features/operations.md`「起動」) |
| 自動の更新の TLA+ モデルの検査 | `docs/design/verification/auto-update/README.md` の手順 (`full.cfg` と壊した 4 つの cfg) |
| worktree の準備の TLA+ モデルの検査 | `docs/design/verification/worktree-preparation/README.md` の手順 (`full.cfg` と壊した 4 つの cfg) |
| マージが済んだときの片付けの TLA+ モデルの検査 | `docs/design/verification/merge-cleanup/README.md` の手順 (`full.cfg` と壊した 4 つの cfg) |

- コマンドは `vp` に揃え、`pnpm`・`vite`・`vitest` を直接実行しない。例外は `harness/` の下で、Deno と Python とシェルで動かすことと、TLA+ モデルの検査で `java` と `tla2tools.jar` を直接動かすことである。TLA+ モデルの検査は、自動の更新と worktree の準備とマージが済んだときの片付けである。`harness/` は `vp check` と TypeScript の検査の対象から外す
- `vp dev` は画面サーバーとランナーを起動する。ランナーのソケットに接続できれば、そのランナーを使う。`vp dev` の終了や全体の再起動では、自分が起動したランナーを止める
- `vp dev` は、Vite の依存の事前変換 (dependency pre-bundling) の結果を `node_modules/.vite-dev` に置く。`vite.config.ts` のルートの `cacheDir` で決める
  - 理由: 一部のテストは、設定ファイルを使わない Vite のサーバーを作る (`configFile: false`)。そのサーバーは、既定の置き場所 `node_modules/.vite` を自分の設定で作り直す。開発サーバーが同じ場所を使うと、動いている間に事前変換したファイルが消える。消えたファイルを初めて読むと、開発サーバーは 504 (Outdated Optimize Dep) を返し、Mermaid の図などが描けなくなる
  - 採らなかった案: Vite のサーバーを作るテストごとに、別の `cacheDir` を渡す。テストを足すときに渡し忘れると、同じことが起きる
- 入出力を持たない関数で入力の組み合わせが多いものは、fast-check の property テストで性質を確かめる。ファイルは対象の隣に `<対象>.prop.test.ts` の名前で置く。性質には、対象を何もしない処理に置き換えると落ちる正の性質を 1 つ以上入れる。不変条件だけでは、何もしない処理でも通るためである
- property テストの seed は、実行のたびに変わり、落ちたテストの名前に出る
- テストの DB は、マイグレーション済みのテンプレートを 1 回作って、新しいテストの一時ディレクトリへコピーして使う (`src/shared/db/test-helpers.ts` の `openMigratedDatabase`)。既に DB のファイルがあるときはコピーせず、そのまま開いて未適用のマイグレーションを当てる。理由: テストごとにすべてのマイグレーションを当てると 1 回に約 20 ms かかり、テンプレートのコピーは約 1.5 ms だったためである
- 画面のテストは、DOM を使うものだけを jsdom の project `front` で流し、DOM を使わない `.test.ts` は node 環境の project `front-node` で流す。jsdom で流す `.test.ts` の一覧は `vite.config.ts` の `frontJsdomTsTests` に置く。理由: jsdom の環境と `src/test/setup.ts` の用意はテストファイルごとにかかり、DOM を使わないテストには要らないためである
- worktree のセットアップ: チェックアウトの直後に `vp install` を実行する。`.env` 系のファイルは使わず、設定は環境変数で渡す
- E2E とビルド済み画面の計測には Chromium を使う。初回だけ `vp exec playwright install chromium` を実行する
- `vp run e2e` は `e2e/start-server.sh` で `vp dev` を起動し、既に動いているサーバーには相乗りしない (`reuseExistingServer: false`)。`XDG_DATA_HOME`・`XDG_STATE_HOME`・`XDG_RUNTIME_DIR` には実行ごとの一時ディレクトリの下を渡し、終了時に消す。並列で流すときは `PORT=5190 vp run e2e` のようにポートをずらす
- E2E は Playwright の project を 2 つ持つ。PC の画面は `Desktop Chrome`、スマホの画面は `iPhone 13` の端末設定 (タッチ、画面 390 × 844px) のブラウザを Chromium に差し替えて流す。スマホの spec は `e2e/phone.spec.ts` に置き、スマホの project だけが流す (`features/phone.md`「テスト方針」)
- ポートは `--port` (開発) と環境変数 `PORT` (本番と E2E) で外から指定する。指定したポートで起動できなければ失敗させる (`--strictPort`)。並列の検証で使う基準のポートは 5180 とし、worktree ごとに 10 ずつずらして使う (5180、5190、5200)
- データの置き場所は XDG Base Directory の決まりに従い、環境変数 `XDG_DATA_HOME`・`XDG_STATE_HOME`・`XDG_RUNTIME_DIR` で決まる (`features/operations.md`「データの置き場所」)。テストと E2E は、実行ごとに作った一時ディレクトリの下を 3 つに指定する。ソケットのパスが 103 バイトを超えないよう、テストと E2E は `MANTRA_RUNNER_SOCKET` も短いパスで指定する
- テストと E2E は、本物の Claude、Ollama Cloud、Fireworks、Codex、GitHub は呼ばない。AI の実行と `gh` は Port の偽物に差し替える。AI の実行の偽物は、どちらのエージェントの会話にも使い、台本どおりにイベントを流し、アプリのツールの呼び出しでは登録した処理を実際に呼ぶ。E2E は、偽物を使う設定で画面のサーバーとランナーを起動する
- ユニットテスト (`CI=1 vp test --run`) は、ほかの外界 (`git`、rg、擬似端末、`ps`、シェル、実時間の待ち) も偽物に差し替える。外界の実物を使ってよい場合は 3 つに限る。E2E が通らない呼び出しの形を、アダプタのテストで 1 件ずつ確かめる場合。プロセスをまたぐ振る舞いを確かめる場合。偽物では確かめられない外界の振る舞いにアプリが頼る場合 (例: rg が .gitignore を読む) である。一時ディレクトリのファイルと本物の SQLite はそのまま使う。E2E は外界の実物を使う。外界ごとの扱いと実物で残すテストの一覧は `features/runtime.md`「外界を使うテスト」が正本である
- 1 回のテスト (`vp test`) が使うワーカーの数の上限は、`vite.config.ts` のルートの `test.maxWorkers` で決める。値は「CPU のコア数 × 0.5 ÷ 3」の小数を切り捨てた数で、1 を下回らない (28 コアのマシンで 4)。CPU のコア数は `availableParallelism()` が返す、プロセスが使える論理 CPU の数とする。0.5 はテストに使ってよいマシンの CPU の割合、3 は同時に流れる全体テストの本数の見込みである
  - 理由: 開発者は複数の会話で同時に AI に実装を頼み、それぞれの AI が全体テストを流す。1 つの会話の中でも、`/dev-impl` のように複数の worktree で並べて実装するスキルがある。vitest の既定の上限はコア数 − 1 で、複数のテストが重なるとマシンの CPU を使い切り、テストが時間切れで落ちる。28 コアのマシンで上限 4 の全体テストを 4 本同時に流すと、テストのプロセスが使う CPU は平均 16.8 コア (28 コアの 60%) だった。5 本同時なら平均 20.2 コア (72%) だった。1 本だけのときは、上限 2 で 182〜193 秒、上限 4 で 102 秒、上限 14 で 39〜40 秒、上限 20 で 35 秒だった
  - コアが 12 より少ないマシンでは、上限は 1 になる。8 コアなら、1 本の上限は既定の 7 から 1 に下がる。上限 1 の 3 本同時は約 3 コアを使う見込みなので (推定)、6 コアより少ないマシンでは CPU の半分に収まらない
  - GitHub の CI は、テストを `--shard=<index>/2` で 2 本のジョブに分けて流す。各ジョブは 1 本だけで流れるので、テストのコマンドに `--maxWorkers=100%` を渡し、上限をコアの数と同じにする (4 コアで 4)。コマンドの引数は設定より優先される
  - 理由: 1 本のジョブで流すと 1 本あたりのテストの時間が長く、2 本に分けると半分に近づく。テストファイルの割り当ては Vitest がファイルのパスから決めるが、実測では時間の偏りは小さかった
  - 採らなかった案: 割合で決める (例: `50%`)。1 本ならコアの半分だが、3 本が重なるとコアの 1.5 倍のワーカーが動く
- 環境変数は次のとおりとする。値の形、既定の値、読むプロセスは `features/operations.md`「環境変数」が正本である

| 環境変数 | 用途 |
| --- | --- |
| `XDG_DATA_HOME`、`XDG_STATE_HOME`、`XDG_RUNTIME_DIR` | データ・状態・実行時のディレクトリの親 |
| `PORT` | 画面のサーバーが待ち受けるポート |
| `CLAUDE_CONFIG_DIR` | Claude Code の設定の置き場所 |
| `CODEX_HOME` | Codex の設定の置き場所 |
| `MANTRA_RUNNER_SOCKET` | ランナーのソケットのパス |
| `OLLAMA_API_KEY` | ランナーの Ollama Cloud 用の秘密。起動時に読み、該当する Claude Code の子だけに認証用の値を渡す。`features/agent.md`「Claude Code から Ollama Cloud に接続する」に従う |
| `FIREWORKS_API_KEY` | ランナーの Fireworks 用の秘密。起動時に読み、該当する Claude Code の子だけに認証用の値を渡す。ランナー自身も Nexus のプランの利用量の問い合わせに使う。`features/agent.md`「Claude Code から Fireworks に接続する」に従う |
| `MANTRA_AGENT`、`MANTRA_AGENT_SCRIPT` | AI の実行 (Claude Code と Codex の両方) を偽物に差し替える指定と、その台本 |
| `MANTRA_GH` | `gh` を偽物に差し替える指定 |
| `MANTRA_INBOX_CLOSED_SHOWN` | 一覧の完了のカラムに出す件数の上限。E2E が小さい値に変えるために使う |
| `MANTRA_APP_REPOSITORY` | アプリのリポジトリの代わりに、基準のファイルとハーネスを読むリポジトリのパス (テストと E2E 用) |
| `MANTRA_FAKE_CLOCK` | `1` のときランナーと画面のサーバーの時計を偽物にし、テスト用の口を開く。E2E が使う。本番の起動では指定できない |
| `MANTRA_ANTHY_DIC` | 入力欄の日本語入力の辞書のファイルのパス。無ければ決まった場所を探す |
| `MANTRA_LOG_LEVEL` | ログの細かさ |
| `MANTRA_RESTORE_DELAY_MS`、`MANTRA_RESTORE_KILL_MS` | `vp run prod` の復元と自動の更新で、2 つのプロセスに終わるよう伝えるまでの待ち (復元のみ) と、強制で止めるまでの上限。テストが短くするために使う |
| `MANTRA_BUILD_OUT_DIR` | `vp build` の出力先の親ディレクトリ。`vp run prod` が `.mantra-prod/dist` を渡す |
| `MANTRA_UPDATE_FROM`、`MANTRA_UPDATE_TARGET` | 自動の更新の切り替えの処理が読む、元のコミットと対象のコミットの ID。`vp run prod` が渡す |
| `NODE_ENV` | `production` のときを本番の起動とする。本番の起動では、偽物の指定があると起動を失敗させる |

- `.gitignore` に `.claude/worktrees/` を入れる

## データスキーマ

SQLite のファイルを 1 つ使う。識別子は ULID の文字列、時刻は Unix ミリ秒の整数とする。JSON の列は Zod のスキーマで読み書きする。

| テーブル | 主な列 | 役割 |
| --- | --- | --- |
| `workspaces` | `id`、`name`、`created_at` | プロジェクトの表示をまとめる単位。名前は一意で、作成時刻を持つ |
| `cli_session_imports` | `id`、`project_id`、`agent`、`source_session_id`、`fork_session_id`、`conversation_id`、`state`、`fork_workspace` | CLI 履歴の引き継ぎの試行と結果。分岐を要求する前に、使う作業場所と元の履歴の所属を `fork_workspace` に保存する。再試行の扱いは `features/conversation-resume.md` に従う |
| `cli_session_workspaces` | `project_id`、`agent`、`source_session_id`、`worktree_id`、`branch`、`existing_registration`、`creation` | CLI 履歴から作る worktree の予約。Git を操作する前に `creation` へディレクトリの実体、開始コミット、予約固有のロック理由を保存する。引き継ぎが確定すると予約を削除する |
| `projects` | `id`、`workspace_id`、`name`、`path`、`default_branch`、`agent`、`api_provider`、`permission_mode`、`model`、`model_api_provider`、`settings_revision`、`removed_at`、`sort_order` | 登録したプロジェクトと、AI の動かし方の設定。`agent` は AI のエージェント (`claude` / `codex`)。`model` はそのエージェントのモデル。`settings_revision` は設定の取得と保存の順を比べる値 (`features/project-settings.md`「GET `/api/projects/:id`」)。`sort_order` は左のツリーなどで並べる順で、空を許し、値が無い行は登録順 (`rowid`) として読む。登録・復元・ワークスペースの移動で変えず、並び替えで書き換える (`features/ordering.md`) |
| `conversations` | `id`、`project_id`、`kind`、`parent_conversation_id`、`title`、`title_edited_at`、`agent`、`api_provider`、`model_override`、`session_id`、`session_cwd`、`codex_import_tools`、`previous_import_cwd`、`cwd`、`worktree_id`、`removed_worktree_id`、`run_state`、`stop_reason`、`resets_at`、`last_seq`、`last_read_seq`、`last_position`、`last_activity_at`、`background_tasks`、`background_wait`、`status_line`、`stage`、`stage_changed_at`、`stage_manual`、`closed_at`、`timeline_seed` | 会話。`timeline_seed` は計画の操作を `timeline_entries` に写す前に、分岐先が引き継いだ操作である。`kind` は `chat` (開発者が始めた会話) / `thread` (スレッド)。`title_edited_at` は開発者が題名を変えた時刻で、空なら開発者はまだ変えていない (`features/conversation.md`「会話の題名」)。`agent` は現在のエージェント。設定から変更できる条件は `features/agent.md` に従う。`session_id` はそのエージェントの会話の識別子 (Codex ではスレッドの ID) である。`stage` と `stage_changed_at` は、開発者が始めた会話の工程と、その工程になった時刻である。工程は AI の知らせか、設計完了、マージの操作、開発者の `:status` と完了・取り下げの操作で決まる。`stage_manual` は開発者が `:status` か取り下げの操作で設定した印である。完了か設計完了か取り下げかペンディングの会話に開発者が入力すると、ランナーが応答に戻し、マージ承認の会話に開発者が入力すると、ランナーが実装に戻す。ただし、PR の自動マージの記録があり開いている PR があるときは、工程を戻さない (`features/conversation-stage.md`「AI が知らせる工程」「開発者がステータスを変える」「完了か設計完了か取り下げかペンディングかマージ承認の会話への開発者の入力」)。`closed_at` はスレッドを終えた時刻で、チャットでは使わない。チャットの `closed_at` は会話の終了の移行で空にし、工程を `done` か `design_completed` に読み替える (`features/conversation-lifecycle.md`)。`removed_worktree_id` は、作業ディレクトリにしていた開発者の worktree を消したときの、その worktree の id である。次に指示を届けるときに同じパスへ作り直すために使い、作り直すと空に戻る (`features/worktree-terminal.md`「消した worktree を作り直す」)。`previous_import_cwd` は CLI 履歴から移ったときの元の作業ディレクトリ。変更を添えた指示の番が成功すると空に戻る |
| `design_completions` | `source_id`、`approval_seq`、`request_hash`、`mode`、`completed_at` | 設計の承認と実装の指示の預け入れの記録。1 回の承認につき 1 行で、二重の依頼を防ぐ。`mode` は `design_only` (設計だけの完了) か `implement` (同じ会話に実装の指示を預けて工程を実装にした)。確定は「設計から実装への引き継ぎ」に従う |
| `conversation_creations` | `source_id`、`title`、`request_hash`、`base_commit`、`worktree_id`、`creation`、`target_id`、`source_seq`、`completed_at` | AI が作った新しい会話と元の会話の対応。依頼した題名ごとに 1 行を持ち、作った会話を削除しても記録を残す (`features/conversation-creation.md`「同じ題名の依頼の結果」) |
| `scheduled_tasks` | `id`、`title`、`prompt`、`timing`、`target_kind`、`target_conversation_id`、`target_project_id`、`agent`、`api_provider`、`model`、`status`、`next_run_at`、`revision`、`last_delivered_at`、`last_occurrence_at`、`last_delivery_conversation_id`、`last_error`、`history_pruned`、`edit_conversation_id`、`created_at`、`updated_at` | 定期タスク。`timing` は繰り返しの規則の JSON で、`kind` は `once` / `every` / `daily` / `weekly` / `monthly` / `cron`。`target_kind` は `new_once` / `new`。`target_conversation_id` は `new_once` で作った会話の ID で、その会話が削除されたら空になる。`target_project_id` は新しい会話を作るプロジェクト。`status` は `active` / `paused` / `ended`。`next_run_at` は有効なタスクが次に配達する時刻で、一時停止と終了では空。`revision` は変更と配達と会話の削除による紐付けの解除のたびに 1 増やす。`last_delivery_conversation_id` は最後に配達した会話。`edit_conversation_id` はそのタスクの編集の会話の ID で、会話が削除されたら空になる (`features/scheduled-task-chat.md`)。`last_error` は配達できなかった理由。`history_pruned` は古い記録を消したことがあれば真。`agent` と `api_provider` と `model` はタスクが作る会話で使うエージェントと接続先とモデルで、空なら配達時点のプロジェクトの設定に従う (Codex は `api_provider` が空) (`features/scheduled-tasks.md`) |
| `scheduled_task_deliveries` | `seq`、`task_id`、`occurrence_at`、`delivered_at`、`conversation_id`、`prompt` | 配達の記録。`seq` は保存の順を表す連番の主キーで、新しい順に読む。`occurrence_at` は規則の回の時刻 (今すぐ実行では実行した時刻)、`delivered_at` は指示を受け付けた時刻、`prompt` は配達した時点の指示の写し。タスクを消すと外部キーで消える (`features/scheduled-tasks.md`) |
| `scheduled_task_involvements` | `task_id`、`conversation_id` | タスクの AI が作ったか変えた会話。会話の時計と印で、その会話に結び付いたタスクを求めるのに使う。タスクか会話を消すと外部キーで消える |
| `scheduled_task_worktree_reservations` | `task_id`、`project_id`、`worktree_id`、`creation`、`notice`、`created_at` | 定期タスクの新しい会話を作るときの worktree の予約。タスクごとに 1 行で、Git を操作する前に `creation` へディレクトリの実体、起点のコミット、予約固有のロックの理由を入れる。`notice` は取得に失敗したときの注意の文で、会話を作るときに `worktree_preparations` の注意の行に写す。配達が確定する取引で消え、失敗して片付けられたときに取り下げ、片付けられないときは次の配達で照合するために残す。タスクを消すと外部キーで消える (`features/scheduled-tasks.md`「新しい会話の作成と最初の指示の配達」) |
| `conversation_pull_requests` | `conversation_id`、`url`、`source`、`number`、`state`、`is_draft`、`review_decision`、`review_requested`、`mergeable`、`checks`、`merged_at`、`head_commit`、`fetched_at`、`fetch_error`、`created_at` | 会話に結びついた GitHub の PR と、最後に読めた状態。`source` は `reported` (AI が知らせた) / `branch` (会話のブランチから見つけた)。`state` は空か `open` / `merged` / `closed` / `not_found` (`not_found` は GitHub に PR が無いと返されたことを示し、数えない)、`mergeable` は空か `mergeable` / `conflicting` / `unknown`、`checks` は空か `none` / `running` / `failed` / `passed` で、空はまだ一度も読めていないことを示す。`head_commit` は PR の先頭のコミットで、会話の worktree を消すときの未 push の判定にも使う (`features/worktree-terminal.md`) (`features/conversation-stage.md`「PR の確認」) |
| `conversation_pr_merges` | `conversation_id`、`url`、`number`、`state`、`waiting_kind`、`reason`、`auto_fixes`、`fix_head_commit`、`ci_since`、`created_at` | PR を出して CI がパスしたらマージする操作の記録。会話ごとに 1 行。`state` は `creating` / `waiting_ci` / `fixing` / `merging` / `waiting_human`、`waiting_kind` と `reason` は人間の判断待ちの理由、`auto_fixes` は自動で直した回数、`fix_head_commit` は最後に修正を頼んだときの PR の先頭のコミット、`ci_since` は検査が無いままマージしてよいかを数える起点の時刻である。完了・取り下げ・`:status`・開いている PR が無いときの開発者の入力で消す (`features/merge-approval.md`「PR を出して CI がパスしたらマージする」) |
| `conversation_merge_approvals` | `conversation_id`、`worktree_id`、`branch`、`commit`、`issues`、`created_at`、`merged_at`、`merge_commit`、`merging_started_at`、`merge_phase`、`merge_issue`、`merge_error`、`merge_failed_issues`、`cleanup_requested_at` | マージ承認の記録。会話ごとに 1 行。`commit` は AI がマージ承認を知らせた時点の worktree の HEAD、`issues` は閉じる issue 番号の配列 (JSON)、`merged_at` と `merge_commit` は手元の既定ブランチへ squash merge した時刻とコミットである。`merging_started_at`・`merge_phase`・`merge_issue` はマージの操作の進み具合 (始めた時刻・段階・閉じている issue)、`merge_error` は直前の失敗の文、`merge_failed_issues` はマージが済んだときに閉じられなかった issue 番号の配列 (JSON) である。`cleanup_requested_at` はマージが済んだときの worktree とブランチの片付けを依頼した時刻で、処理が終わると空になる (`features/worktree-terminal.md`「マージが済んだときの片付け」)。工程がマージ承認から離れたら行を消し、マージが済んだ行は残す (`features/merge-approval.md`) |
| `conversation_merge_queue` | `conversation_id`、`queued_at`、`resolving_since`、`auto_merges` | プロジェクトごとのマージ待ちの列。会話ごとに 1 行。`queued_at` は列に並んだ時刻 (列で待っているあいだだけ入る)、`resolving_since` は衝突して AI が解いているあいだの開始時刻、`auto_merges` は開発者が最後にマージを押してから自動でマージし直した回数である。列の行は、待っているあいだ、マージ中のあいだ、衝突を解いているあいだだけ持つ (`features/merge-approval.md`) |
| `conversation_stage_events` | `conversation_id`、`seq`、`stage`、`trigger`、`at` | 会話の工程の移り変わり。`stage` は `reply` / `design` / `design_review` / `implement` / `impl_review` / `merge_approval` / `done` / `pending` / `design_completed` / `withdrawn` / `pr` / `merged`、`trigger` は `report` / `manual` / `pull_request` / `reopen` / `input` / `merge` (`reopen` はもう出さず、保存済みの行だけが残る) (`features/conversation-stage.md`「工程の移り変わりの記録」) |
| `conversation_events` | `conversation_id`、`seq`、`type`、`payload`、`sdk_uuid`、`created_at`、`content_z` | 会話のイベントの記録。画面はこの記録を表示する。`content_z` は `tool_result` の本文を zstd (水準 3) で圧縮した BLOB である (`features/runtime.md`「会話の記録の種類」) |
| `conversation_work` | `conversation_id`、`work_time_ms`、`growing_since` | 会話の作業時間の確定分と、いま増えている区間の始まりの時刻。ランナーが会話の記録を保存するたびに更新し、画面のサーバーが読む (`features/work-monitor.md`「作業の状況の求め方」) |
| `conversation_done_work` | `conversation_id`、`completed_at`、`work_duration_ms` | 終了した会話の完了のカードの作業にかかった時間。会話の識別子を主キーとし、求めたときの完了の時刻 (`conversations.stage_changed_at`) を持つ。工程を終了に変える処理 (画面のサーバーとランナー) が終了したときに求める。既存の終了した会話の値は、表を足したあとに手で 1 回だけ実行する移行のコマンドで保存する (コマンドはアプリに残さない)。画面のサーバーの一覧の取得が読む (`features/inbox.md`「完了のカードの作業にかかった時間」) |
| `timeline_reports` | `conversation_id`、`through_seq`、`created_at`、`text`、`recap` | 定期レポート。末尾の記録番号、保存時刻 (Unix 時刻のミリ秒)、Markdown の本文と、同じ呼び出しで作った会話の概要を持つ。`recap` は JSON の文字列で、概要の無い行は null (`features/work-monitor.md`「概要と定期レポートの生成」) |
| `timeline_imports` | `conversation_id`、`journal`、`reports`、`comments` | 旧版から移行した計画の操作・報告・相談。3 列には JSON の配列を保存する |
| `timeline_entries` | `conversation_id`、`phase`、`seq`、`at`、`tool_use_id`、`agent_id`、`ops` | 会話の計画に当てる操作の記録。1 行が、計画ツールの成功した呼び出し 1 件か、引き継いだ操作 1 件である。タイムラインの木はこの表だけから作る (`features/work-monitor.md`「計画の持ち方」) |
| `task_categories` | `conversation_id`、`task_id`、`title`、`category`、`failures`、`classified_at` | アプリが会話の接続先で振り分けたタスクの分類。`category` は分類のキーで、振り分けに失敗している間は空。`failures` は続けて失敗した回数 (`features/stats.md`「分類の振り分け」) |
| `stats_tasks` | `conversation_id`、`task_id`、`category`、`title`、`seq`、`started_at`、`ended_at`、`duration_ms`、`tokens`、`think`、`tool`、`agent`、`background`、`calls` | ランナーが会話の記録から集計したタスク 1 件ごとの行。分類ごとの統計の元になる。`duration_ms` は 4 つの内訳の合計 (タスクの作業時間) で、`started_at` と `ended_at` はタスクの区間である。`calls` はそのタスクの区間の時間の長い呼び出し 10 件までの JSON である。始まりが分からないタスクは `started_at` と `duration_ms` が空で、4 つの内訳は 0 (`features/stats.md`「統計の集計」) |
| `stats_subagent_rounds` | `conversation_id`、`start_seq`、`subagent_type`、`description`、`started_at`、`ended_at`、`duration_ms`、`tokens`、`think`、`tool`、`calls`、`no_record` | ランナーが集計したサブエージェントの回 1 回ごとの行。種類ごとの統計の元になる。`no_record` は中の記録が無い回で、その回は回数だけを数える (`features/stats.md`「統計の集計」) |
| `stats_conversations` | `conversation_id`、`last_seq`、`agent`、`timeline_entries`、`classified_at`、`usage_rows`、`usage_finalized` | 会話ごとの最後の集計の入力の指紋。指紋が変わった会話だけを集計し直す (`features/stats.md`「統計の集計」) |
| `subagent_usage` | `conversation_id`、`start_seq`、`end_seq`、`api_provider`、`usage_by_model`、`session_id`、`cwd`、`message_ids` | Claude Code の子が 1 回の実行で使ったトークン数。終了後に SDK の履歴から確定する (`features/runtime.md`「サブエージェントの記録」) |
| `completion_usage` | `id`、`agent`、`api_provider`、`model`、`purpose`、`conversation_id`、`input_tokens`、`output_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens`、`cost_usd`、`created_at` | アプリが会話の外で呼んだ AI の利用量。1 回きりの呼び出しと改善案の AI のセッションの応答で 1 行を書く。`purpose` は呼び出しの用途、`conversation_id` は 1 つの会話についての呼び出しだけが持つ。`cost_usd` は過去の記録にのみ値がある (`features/runtime.md`「アプリの AI 呼び出しの利用量の記録」) |
| `timeline_summaries` | `conversation_id`、`completed`、`task`、`started_at`、`blocked_trees` | 会話の計画の要約。一覧の実装のカラムのカードに出す、木の進み具合 (木ごとの割合を末端の数で重み付けした値)・進行中か停止のタスクの題名・既定の木を足した時刻・停止のタスクを含む木の数を持つ。木の無い会話には行を作らない (`features/work-monitor.md`「計画の持ち方」) |
| `drafts` | `conversation_id`、`text`、`images`、`updated_at`、`updated_by`、`timeline_anchors` | 書きかけの入力。会話ごとに 1 つ |
| `queued_instructions` | `id`、`conversation_id`、`text`、`images`、`position`、`stock_item_id`、`client_id`、`origin`、`created_at`、`timeline_comments`、`timeline_anchors`、`delivery_context` | 届く前の指示。`origin` は空か `child_merged` か `command_stopped` か `schedule` か `implementation` で、空なら配達のときの origin は `queued` になる (`features/merge-approval.md`「元の会話への知らせ」、`features/background-commands.md`「コマンドを止めたあとの AI への知らせ」、`features/scheduled-tasks.md`「配達と管理の操作の順」、`features/design-implementation.md`「実装の指示を預ける」)。`client_id` は二重の送信を見分ける値。ストックから送った指示は、元のストックを指す。相談の配列の扱いは `features/work-monitor.md`「相談コメントの保存と抽出」に従う |
| `pending_answers` | `conversation_id`、`question_seq`、`answers`、`updated_at`、`revision` | 送る前の回答。同じ質問の回答が変わったときに版を進める。`answers` の各回答は選択肢・文・画像の識別子 (`images?`) を持つ (`features/question-answer.md`)。SQLite に保つ回答は `features/agent.md`「質問と許可の確認」に従う |
| `stock_items` | `id`、`conversation_id`、`kind`、`text`、`images`、`quote`、`state`、`sent_at`、`sent_seq`、`thread_conversation_id` | 質問と指示のストック。`kind` は `question` / `instruction`、`state` は `stocked` / `sent` / `cancelled`。`images` は件に添えた画像の識別子 (1 件 20 枚まで、BR-147) (`features/stock-thread.md`「画像の持ち方」) |
| `image_blobs` | `hash`、`media_type`、`bytes`、`data` | 画像の実体。`hash` は保存するバイト列の SHA-256 の 16 進数で、同じバイト列の画像は 1 行にまとめる。`bytes` は `data` のバイト数 |
| `conversation_images` | `conversation_id`、`image_id`、`blob_hash`、`created_at` | 会話ごとの画像の識別子と実体の対応。`(conversation_id, image_id)` を主キーにし、会話への外部キーに `ON DELETE CASCADE` を付ける。`blob_hash` は `image_blobs.hash` を参照し、索引を付ける |
| `ime_learning` | `name`、`content` | 入力欄の日本語入力の学習。`name` は学習の名前、`content` はその中身 (BLOB) で、中身が空の学習も行を持つ |
| `questions` | `id`、`conversation_id`、`seq`、`kind`、`text`、`answered` | AI が判断を求めている質問の一覧。`kind` は `choice` (選択式) / `text` (文章)。`ask_developer` の質問と、Claude Code と Codex の質問ツールの質問は `choice` にする。`text` は保存済みの記録 (前の版の `ask_developer` の文章の質問) だけが持つ |
| `worktrees` | `id`、`project_id`、`path`、`branch`、`branch_created`、`origin`、`removed_at`、`keep_after_conversation` | worktree。`origin` は `user` (AI が新しい会話を作るときと定期タスクの配達で作るものも含む) である。worktree の名前は、`path` の最後のディレクトリの名前とする。`keep_after_conversation` は会話を完了・取り下げ・削除したときに worktree を残す値。既定は偽 |
| `worktree_preparations` | `conversation_id`、`worktree_id`、`state`、`phase`、`started_at`、`finished_at`、`error`、`notice` | 会話を始めるときに裏で作る worktree の準備。会話ごとに 1 行で、`worktree_id` は一意とする。`state` は `preparing` / `ready` / `failed`、`phase` は `starting` / `fetching` / `creating` / `verifying` / null、`error` は失敗の理由、`notice` は既定ブランチを取得できなかったときの注意の文である。定期タスクの配達で取得に失敗したときは、状態 `ready` で注意の文だけを持つ行を会話と同じ取引で置く。会話を完了・取り下げにすると同じ取引で消え、削除すると外部キーで消える (`features/worktree-preparation.md`、`features/scheduled-tasks.md`「配達先」) |
| `notifications` | `id`、`target_kind`、`target_id`、`reason`、`title`、`body`、`created_at`、`dismissed_at` | 出した通知。判断待ち・指示待ちの通知と、`reason` が `merge_approval` のマージ承認待ちの通知と、`reason` が `alert_error` か `alert_info` の AI 側の知らせの通知を持つ (`features/notices.md`) |
| `push_subscriptions` | `id`、`endpoint`、`keys`、`user_agent`、`created_at` | Web Push の購読 |
| `settings` | `key`、`value` | アプリ全体の設定。キーの割り当てと共通のプレフィックス、改善の設定と回の状態 (`features/improvements.md`「改善の設定」)、最後に受け取った利用枠の状態と使用率、Web Push の VAPID の鍵 (`vapid_key`。`{ "publicKey", "privateKey" }` の JSON)、統計を最後に集計した時刻 (`stats_aggregated_at`)、一覧のカラムの並び (`board_column_order`。8 つのカラム名の JSON の配列、`features/ordering.md`)、バックアップを残す日数 (`backup_retention_days`。既定 3、`features/operations.md`「バックアップ」)、会話の記録を縮めた印 (`conversation_events_storage_compacted`)、自動の更新の確認の間隔 (`auto_update_interval_minutes`、1〜1440 の整数、既定 30 分、`features/operations.md`「自動の更新」) など |
| `lesson_scans` | `conversation_id`、`through_seq`、`scanned_at` | 教訓を拾うために読んだ会話の位置。会話ごとに 1 行 (`features/lessons.md`「拾う会話の選び方」) |
| `lesson_failures` | `conversation_id`、`failures`、`gave_up_at`、`last_kind`、`last_detail`、`last_stop_reason`、`last_output_tokens`、`last_text_length`、`last_attempts`、`last_duration_ms`、`last_seq`、`last_failed_at` | 教訓を拾う処理に失敗した会話。会話ごとに 1 行。`failures` は続けて失敗した回数、`gave_up_at` は自動で拾うのをやめた時刻、`last_seq` は列から取り出したときに決めた読む範囲の最後の記録番号、`last_*` は最後の失敗の診断である。AI が返した本文と値は入れない (`features/lessons.md`「失敗の記録と再試行」) |
| `lesson_candidates` | `id`、`conversation_id`、`project_id`、`conversation_started_at`、`conversation_title`、`seq_from`、`seq_to`、`occurred_at`、`kind`、`statement`、`applies_when`、`rule_status`、`direction`、`first_failed_stage`、`target`、`flagged`、`urgency`、`note`、`agent`、`lesson_id`、`discard_reason`、`created_at` | 拾う AI が出した教訓の候補。`lesson_id` はまとめた先の教訓で、まだまとめていなければ空。`agent` は根拠の範囲の番の終わりから写した JSON。`project_id`・`conversation_started_at`・`conversation_title` は、会話が削除されても根拠を読めるように、保存のときに会話から写す。`project_id` で教訓のプロジェクトを決める (`features/lessons.md`「拾う AI」) |
| `lessons` | `id`、`project_id`、`kind`、`statement`、`applies_when`、`rule_status`、`direction`、`first_failed_stage`、`target`、`strength`、`applied_at`、`dismissed_at`、`merged_into`、`created_at`、`updated_at` | 教訓。`merged_into` は、改善案を作る AI が重複と除外して根拠を移した先の教訓。`updated_at` は候補を寄せたときと文を直したときに更新する。状態は保存せず、根拠と改善案の記録から求める (`features/lessons.md`「教訓の状態と、改善案の対象」) |
| `improvements` | `id`、`source`、`target`、`project_id`、`repository_path`、`default_branch`、`branch`、`base_commit`、`head_commit`、`title`、`body`、`commit_type`、`change_type`、`loosens_verification`、`justification`、`judgments`、`state`、`reject_reason`、`applied_commit`、`applied_at`、`created_at`、`updated_at` | 改善案 (変更セット)。`source` は `lessons` (教訓から作った案) / `criteria` (改善案を作る基準を直す案)、`commit_type` はコミットの type (`feat` / `fix` / `docs` / `style` / `refactor` / `test` / `chore` / `perf`)、`change_type` は変更タイプ (`behavioral` は動作を変える、`structural` は変えない)、`judgments` は基準を直す案がもとにした判断の記録の JSON、`state` は改善案ごとに持つ `open` / `adopted` / `applying` / `applied` / `rejected`、`reject_reason` は開発者が却下した理由の文。`branch`・`base_commit`・`head_commit` は使わない (移行で空にし、新しい改善案でも空のままにする) (`features/improvements.md`「改善案の持ち方と状態」) |
| `improvement_items` | `id`、`improvement_id`、`path`、`before`、`after`、`replying_since`、`conflict_resolved`、`error`、`session`、`created_at`、`updated_at` | 変更の単位 (画面のコメント 1 つ)。改善案の差分のファイル 1 つ分。`before` は変更前の内容、`after` は変更後の内容とする。ファイルが無かったときは `before` を空 (NULL)、削除したときは `after` を空 (NULL) にし、0 行のファイルは空の文字列として区別する。`conflict_resolved` はコンフリクトを自動で直して提案しなおした印。`session` はコメントのスレッドの AI のセッションの JSON (`id`・`agent`・`apiProvider`・`model`・`criteriaTip`・`diffHash`。`model` は `init` で届いた実際のモデル) (`features/improvements.md`「改善案の持ち方と状態」) |
| `improvement_lessons` | `improvement_id`、`lesson_id` | 改善案と教訓の対応。1 件の教訓が複数の改善案に結びつくことがある (`features/improvements.md`「改善案の持ち方と状態」) |
| `improvement_comments` | `id`、`item_id`、`author`、`body`、`quote`、`changed_diff`、`failed`、`created_at` | 変更の単位ごとのコメントのスレッド。`author` は `developer` / `ai`、`quote` はコメントの引用 (JSON: `source` (`diff` / `file` / `background`)、`path`、`start`、`end`、`lines`。`path`・`start`・`end` は `diff` と `file` のときだけ持ち、`background` では `lines` だけを持つ。無ければ空)、`changed_diff` は AI が差分を変えたか、`failed` は AI の返信の失敗か (`features/improvements.md`「コメントと AI の返信」) |
| `improvement_apply_runs` | `id`、`thread_id`、`state`、`item_ids`、`failures`、`applied_count`、`session`、`replying_since`、`created_at`、`finished_at`、`closed_at` | 反映の操作 1 回ごとの回。`state` は `applying` / `done` / `failed`、`item_ids` は採用した改善案の変更の単位、`applied_count` は反映した改善案の数、`failures` は失敗の一覧 (理由・リポジトリ・ファイルと行範囲) の JSON、`thread_id` は失敗を AI と直す会話のスレッド、`session` はそのスレッドの AI のセッションの JSON (`id`・`agent`・`apiProvider`・`model`・`criteriaTip`・`diffHashes` (改善案の id と差分のハッシュの組)。`id` が `thread_id` と同じ行に `session` と `replying_since` を書く)、`replying_since` はそのスレッドの AI が返信している間の開始時刻で、返信の途中でなければ空。`closed_at` は開発者が「前回の反映」の「閉じる」を押して回を閉じた時刻で、閉じていなければ空 (`features/improvements.md`「画面 (PC)」「POST `/api/improvements/apply/:runId/close`」) |
| `improvement_failure_messages` | `id`、`thread_id`、`author`、`body`、`changed_diff`、`failed`、`created_at` | 反映に失敗したときの AI との会話。`thread_id` は最初の失敗の反映の回の識別子。やり直しても同じスレッドに積む (`features/improvements.md`「反映に失敗したときの AI との会話」) |
| `improvement_round_events` | `id`、`round_started_at`、`at`、`step`、`kind`、`ref_id`、`subject`、`detail`、`count`、`total` | 回の進捗の画面に出す回のできごと。動いている回と、失敗して終わった回 (次の回が始まるまで) の分だけ残し、成功して終わったら消す (`features/improvements.md`「改善案の進捗の記録」) |
| `improvement_retry_items` | `kind`、`ref_id` | やり直しの回で処理する、まとめ残しの候補と作れなかった改善案の対象の教訓。`kind` は `candidate` (候補) / `lesson` (教訓)、`ref_id` はその ID。`(kind, ref_id)` を主キーにし、回を終えるたびにランナーが入れ替え、残りが無ければ行を消す。候補と教訓は消さないので外部キーは張らない (`features/lessons.md`「回」) |
| `improvement_events` | `id`、`improvement_id`、`at`、`kind`、`path`、`detail`、`count`、`failures` | 改善案の進捗の画面に出す改善案のできごと (状態の移り変わりと差分の変更)。改善案を消す操作は無いので残す (`features/improvements.md`「改善案の進捗の記録」) |

- `cli_session_imports` の `id` は試行の ULID。元の会話と分岐先の識別子はエージェントが発行する。状態は `preparing` / `forked` / `unknown` / `imported` / `failed` / `detached`。末尾の 2 状態を除き、同じプロジェクト・エージェント・元の会話の組に 1 行だけ持つ。会話を削除したら、対応行を `detached` にし、`conversation_id` を空にする。
- `scheduled_tasks` は `(status, next_run_at)`、`(target_conversation_id)`、`(last_delivery_conversation_id)`、`(edit_conversation_id)` に索引を付ける。`scheduled_task_deliveries` は `(task_id, seq)` に、`scheduled_task_involvements` は `(conversation_id, task_id)` に索引を付ける。`scheduled_task_deliveries.task_id` と `scheduled_task_involvements.task_id` は `scheduled_tasks.id` を参照し、`scheduled_task_involvements.conversation_id` は `conversations.id` を参照し、どれも `ON DELETE CASCADE` とする。`scheduled_task_worktree_reservations` は主キーの `task_id` で `scheduled_tasks.id` を参照し (`ON DELETE CASCADE`)、`worktree_id` に一意の索引を付ける。`scheduled_task_deliveries.conversation_id` には外部キーを張らず、会話を削除しても記録を残す
- `conversations.codex_import_tools` は Codex の会話で引き継ぎ用の MCP を使う値。既定は偽 (`features/agent.md`「アプリのツール」)。
- `worktree_preparations` の行は、ランナーが会話の作成と同じ取引で `preparing` で足し、画面のサーバーが状態と段階と失敗の理由と注意の文を更新する。定期タスクの配達で取得に失敗したときは、ランナーが会話と同じ取引で状態 `ready`、注意の文の行を足す。会話を完了・取り下げにしたときは同じ取引で行を消し、削除したときは外部キーで消える (`features/worktree-preparation.md`、`features/scheduled-tasks.md`「配達先」)。
- `cli_session_imports` の `id` は試行の ULID。元の会話と分岐先の識別子はエージェントが発行する。状態は `preparing` / `forked` / `unknown` / `imported` / `failed` / `detached`。末尾の 2 状態を除き、同じプロジェクト・エージェント・元の会話の組に 1 行だけ持つ。会話を削除したら、対応行を `detached` にし、`conversation_id` を空にする。
- 会話の記録は、Agent SDK と Codex が持つ記録とは別に、`conversation_events` に保存する。画面の表示、未読の位置、引用の位置は `seq` で指す。Agent SDK と Codex の記録は、AI の文脈を続けるためだけに使う
- 会話のイベントの `tool_result` の本文は `content_z` に圧縮して保存し、`payload` には行数 (`lines`) を保存する。`ask_developer` の成功した回答の結果 (本文が「開発者の回答:」で始まるもの) には `payload` に `question_answer: true` を入れる。画面はこれで新形式の `ask_developer` の呼び出しを本文に出さない。`tool_use` の `input` は表示と機能が読む項目だけを保存する。形と読み書きは `features/runtime.md`「会話の記録の種類」が正本である。HTTP の `GET /api/conversations/:id/events` と `/ws` は `payload` の形をそのまま返し、本文は `GET /api/conversations/:id/events/:seq/content` が `content_z` を展開して返す
- `conversations.stop_reason` は `user` / `restarted` / `api_error` / `error` / `credits_required` / `usage_limit` とする。`run_state` との対応は `features/conversation.md` が正本である
- `conversations.last_position` は、前回読んでいた行のイベントの `seq` とする
- 会話の画像 (貼り付けた画像、回答の画像、ツールの結果の画像) は、`image_blobs` の実体と `conversation_images` の対応で持つ。実体の `hash` は保存するバイト列の SHA-256 の 16 進数で、同じバイト列の画像は 1 行にまとめる
- 画像は、画面のサーバーが受け取った貼り付けた画像と回答の画像、ランナーが保存するツールの結果の画像を、同じ口 (`src/shared/images/store.ts`) で保存する。PNG は可逆 WebP に変換してから保存し、変換できない PNG は元のまま保存する。`media_type` は保存したバイト列の形式で、読み出しは保存した `media_type` と `data` を返す
- `conversation_images` は `(conversation_id, image_id)` を主キーにするので、同じ会話の同じ画像の識別子には上書きできない。会話を消すと会話の対応を消し、参照が残らない実体を `image_blobs` から消す。スレッドの会話から引くときは、自分の会話に無ければ元の会話の画像を探す
- `drafts.images`、`queued_instructions.images` と `delivery_context` の `original.images`、`stock_items.images`、`pending_answers.answers` の `images`、`answer` の記録の `images`、`user_message` と `tool_result` の記録の `images` は、画像の識別子で会話ごとの画像を指す。ストックの件の画像は、件を持つ会話の画像として持つ (`features/stock-thread.md`「画像の持ち方」)
- 質問と選択肢の画像は、`question` の記録の `questions` に場所の文字列の配列で持つ。会話ごとの画像の識別子を使わず、画像の実体を保存しない (`features/question-answer.md`「質問と選択肢の画像」)
- 日本語入力の学習は `ime_learning` にファイルごとの行で持つ。学習の 3 ファイルのうち、あるファイルだけが行を持つ
- どの列をどちらのプロセスが書くかは `features/runtime.md`「書くプロセスの分担」が正本である。同じ列を 2 つのプロセスが書くのは、分担の表に挙げた列だけとし、その更新は元の値を条件にして、前の変化を上書きしないようにする
- `conversations.run_state` は `idle` / `working` / `waiting_answer` / `waiting_permission` / `stopped` / `failed` / `usage_limited` とする。一覧の行のセクション (判断待ち・指示待ち・作業中) は、この値と `questions`、裏のタスクの数 (`background_tasks`) と待っている内訳 (`background_wait`)、会話の工程と PR の段階から求める (決まりは `features/inbox.md`)
- `conversations.stage` は、空か `reply` / `design` / `design_review` / `implement` / `impl_review` / `merge_approval` / `done` / `pending` / `design_completed` / `withdrawn` とする。設計完了は設計だけの完了のときだけランナーが書く。実装に進むときはランナーが `implement` を書く。`pending` は画面のサーバーが開発者の `:status` で書く。`withdrawn` は画面のサーバーが取り下げの操作で書き、`stage_manual` を真にする (AI は知らせられず、`:status` の値に含めない)。`merge_approval` はランナーが AI の知らせかマージの操作で書き、マージの操作で `done` にする。会話の工程は、この値と `conversations.stage_manual` と `conversation_pull_requests` から求める (決まりは `features/conversation-stage.md`「会話の工程の決め方」)
- `conversations.stage_manual` は、開発者が `:status` か完了・取り下げの操作で設定したステータスに付ける印 (真偽、既定は偽)。移行では既存の行を偽で足し、閉じたチャットを完了に読み替える行は真にする。AI の知らせ、設計の完了、マージの操作、完了か設計完了か取り下げかペンディングかマージ承認の会話への開発者の入力で工程を書くときは偽にする
- `conversation_pull_requests` は `(conversation_id, url)` を主キーにし、`conversation_stage_events` は `(conversation_id, seq)` を主キーにする。`conversation_merge_approvals`、`conversation_merge_queue`、`conversation_pr_merges` は `conversation_id` を主キーにする。どれも会話への外部キーに `ON DELETE CASCADE` を付ける。ランナーが書き、画面のサーバーは読むだけである。ただし、画面のサーバーは、開発者が `:status` でステータスを変えたときと、会話を完了にするか取り下げたときに `conversation_stage_events` の行を足す。また、開発者が `:status` でマージ承認から離れたときと衝突を解いている最中のとき、会話を完了にするか取り下げたときは、`conversation_merge_approvals` の行 (`merged_at` がある行は残す) と `conversation_merge_queue` の行を消す。画面のサーバーは、`conversation_merge_approvals.cleanup_requested_at` を空にするときにも書く。会話を完了にするか取り下げたとき・`:status` で手動のステータスに変えたときは、`conversation_pr_merges` の行も消す
- `conversation_pull_requests (state)` にインデックスを付ける。60 秒ごとの確認で、open かまだ読めていない (`state` が空の) PR だけを引くためである
- `conversations.background_tasks` は、生きているか、終わってその後の番の終わりをまだ迎えていないバックグラウンドのタスクの数 (0 以上の整数、既定は 0) とする。反応しないタスクは数えない。数え方は `features/runtime.md`「バックグラウンドのタスクの数」が正本である
- `conversations.background_wait` は、待っているバックグラウンドのタスクの内訳 (JSON の文字列。持っているタスクが無ければ null) とする。形は `features/runtime.md`「待っている内訳」が正本である
- タイムラインの計画は `timeline_entries` の行を当てる順に再生して求める。会話の記録 (`conversation_events`) は読まない
- `timeline_entries` は `(conversation_id, phase, seq)` を主キーにし、当てる順はこの主キーの昇順とする。`phase` が 0 の行は引き継いだ操作で、`seq` は当てる順の通し番号 (0 から) である。`phase` が 1 の行は、この会話で成功した計画ツールの呼び出しで、`seq` は成功結果の記録番号である。`at` は呼び出しの記録の `created_at`、`tool_use_id` は呼び出しの識別子、`agent_id` は対応したサブエージェントの ID (無ければ空)、`ops` は呼び出しの入力の操作の JSON の配列である
- `timeline_summaries` は `conversation_id` を主キーにする。`completed` は木ごとの割合を末端のタスクの数で重み付けした平均である
- `task` は進行中か停止のタスクの題名、`started_at` は既定の木を足した時刻、`blocked_trees` は停止のタスクを含む木の数で、どれも無ければ空にする。列の意味と値の求め方は `features/work-monitor.md`「計画の持ち方」に従う
- `timeline_entries` と `timeline_summaries` は、会話への外部キーに `ON DELETE CASCADE` を付ける
- `task_categories` は `(conversation_id, task_id)` を主キーにし、会話への外部キーに `ON DELETE CASCADE` を付ける。ランナーだけが書き、画面のサーバーは読むだけである
- `conversation_work` は `conversation_id` を主キーにし、会話への外部キーに `ON DELETE CASCADE` を付ける。`work_time_ms` は作業時間の確定分、`growing_since` はいま増えている区間の始まりの時刻 (増えていないときは空) である。ランナーだけが書き、画面のサーバーは読むだけである。会話を作るときに行を作り、会話を消すと行も消える。既存の会話の行は、ランナーの起動時に会話の記録から作る (`features/work-monitor.md`「作業の状況の求め方」)
- 会話の作成と記録の保存は、会話ストアの作成と追加の処理を通り、そこで `conversation_work` の行を作り更新する。CLI 履歴の引き継ぎも同じ処理で発言を保存する
- `conversation_done_work` は `conversation_id` を主キーにし、会話への外部キーに `ON DELETE CASCADE` を付ける。`completed_at` は求めたときの完了の時刻 (`conversations.stage_changed_at`)、`work_duration_ms` は子の無いタスクの作業時間の合計 (ミリ秒) で、時間の分かるタスクが無いときは空である。工程を終了に変える処理 (画面のサーバーの完了と取り下げ、ランナーの完了の知らせと工程の知らせと設計の完了とマージと PR の確認) が、`kind` が `chat` で終了した会話について終了したときに書く。会話の識別子を主キーにして上書きし、同じ完了の時刻の行があれば書かない。既存の終了した会話の行は、表を足したあとに手で 1 回だけ実行する移行のコマンドで保存する (下の「完了のカードの作業にかかった時間を保存する移行」)。画面のサーバーの一覧の取得は、完了のカードの会話の識別子でこの表を読み、完了の時刻が一致する行だけを使う。会話の記録は読まない
- `stats_tasks` は `(conversation_id, task_id)` を、`stats_subagent_rounds` は `(conversation_id, start_seq)` を主キーにし、どちらも会話への外部キーに `ON DELETE CASCADE` を付け、`ended_at` に索引を付ける。`stats_conversations` は `conversation_id` を主キーにし、会話への外部キーに `ON DELETE CASCADE` を付ける。3 つの表はランナーだけが書き、画面のサーバーは読むだけである
- 統計の集計の行は、会話 1 つを 1 つのトランザクションで、その会話の前の行を消してから入れ直し、`stats_conversations` の指紋を書き換える。会話を消すと行と指紋も消える (`features/stats.md`「統計の集計」)
- `lesson_failures` は `conversation_id` を主キーにし、会話への外部キーに `ON DELETE CASCADE` を付ける。ランナーだけが書き、画面のサーバーは読まない
- `subagent_usage` は `(conversation_id, start_seq)` を主キーにする。`conversation_id` は `conversations.id` を参照し、削除時は `ON DELETE CASCADE` で消す。`start_seq` と `end_seq` は会話の中の開始と終了の番号 (整数)、それ以外は text。`api_provider` は実行時の接続先である。`usage_by_model` はモデルとトークン数の配列 (JSON)、未確定なら null。履歴の再読にだけ使う `session_id`、`cwd`、`message_ids` (ID の JSON 配列) は確定時か再読を打ち切るときに null に戻す
- `completion_usage` は `id` を主キーにし、`created_at` にインデックスを付ける。会話への外部キーには `ON DELETE SET NULL` を付ける。会話を消しても、呼び出しの利用量は会話に結びつかない行として残す。ランナーだけが書き、画面のサーバーは読むだけである
- `conversations.timeline_seed` と `timeline_imports.journal` は、`timeline_entries` へ一度だけ写すときにだけ読む (`features/work-monitor.md`「計画の持ち方」)。写したあとは、どの処理も読み書きしない。`timeline_imports` の `reports` と `comments` は、タイムラインの報告と相談として読み続ける
- `timeline_entries` と `timeline_summaries` を足す移行は、画面のサーバーとランナーの両方を起動し直す更新で入れる (`features/operations.md`「更新」)。新しい画面のサーバーは計画をこの 2 つの表だけから読むので、古いランナーが表を書かずに動き続けると、一覧とタイムラインから計画が消えるためである
- `timeline_imports` は `conversation_id` を主キーとし、会話への外部キーに `ON DELETE CASCADE` を付ける。移行したデータが無い会話には行を作らない
- 移行先の `journal` の要素は `{ at, toolUseId, agentId?, ops }`。操作の形は `features/work-monitor.md`「タイムラインの読み方」に従う
- 移行先の `reports` は `{ at, text }`、`comments` は `{ at, taskId, text }` の配列である。各 `at` は元の Unix 時刻のミリ秒で、本文は元の文字列を保存する。元のファイルに相談が無ければ空の配列を保存する
- `timeline_reports` は `(conversation_id, through_seq)` を主キーにする。同じ末尾の番号を二重に保存しない。会話 ID の外部キーに `ON DELETE CASCADE` を付ける。表示は `created_at`、同時刻なら `through_seq` の降順とする (`features/work-monitor.md`「概要と定期レポートの生成」)
- `timeline_reports` は `(conversation_id, through_seq)` を主キーにする。同じ末尾の番号を二重に保存しない。会話 ID の外部キーに `ON DELETE CASCADE` を付ける。表示は `created_at`、同時刻なら `through_seq` の降順とする (`features/work-monitor.md`「定期レポートの生成」)
- 会話イベントの主キーは `conversation_events (conversation_id, seq)` とする。一覧と会話を開くときは、次のインデックスで絞り込む。
  - `conversation_events (conversation_id, type, seq)`
  - `conversations (project_id, closed_at)`、`conversations (parent_conversation_id)`
  - `stock_items (conversation_id, state)`
- ツールの呼び出しと結果を照合するときは、`conversation_events` の会話 ID、種類、ペイロード内の `tool_use_id`、通し番号を使う。`tool_use` と `tool_result` のうち、SQLite が JSON を解析できる行にインデックスを付ける。
- 指示は `queued_instructions (conversation_id, position)` で取得し、質問は `questions (conversation_id, seq)` で探す。
- `worktrees (project_id, path)` で、削除済みの worktree も検索する。
- 判断待ち・指示待ちの通知の重複を確認するときは `notifications (target_kind, target_id, created_at)` で絞り込む。マージ承認待ちの通知の 1 回だけの判定は、`settings` の `inbox_notification_markers:<プロジェクト ID>` の `merge_approval:<会話の ID>` の記録で行い、`notifications` の時刻照合を使わない (`features/inbox.md`「通知を出す条件」)。未解除の通知は `notifications (created_at, id)` を逆順に読み、表示する件数まで取る。
- 一覧の状態や最後の発言を求めるために、会話のイベントのうち、種類ごとの最新の 1 件、`stopped` の全件、サブエージェントでない AI の発言 (`parent_tool_use_id` が無い `assistant_text`) の最新の 1 件だけを読む。種類ごとの最新の 1 件は、サブエージェントの記録 (`parent_tool_use_id` がある記録と、`subagent_started`・`subagent_ended`) を除いて選ぶ。会話の本文に出ない記録で、未読と最後にしたことが変わらないようにするためである (`features/subagent.md`「会話の本文での扱い」)。索引で新しい順に読み、サブエージェントの記録を飛ばした最初の 1 件を選ぶ。飛ばす行は、最後の会話の AI の記録より後のサブエージェントの記録だけである。一覧の決まり (`features/inbox.md`) が使うのはこれらだけだからである。全件を読むと、イベントの行数に比例して一覧の取得が遅くなる。`conversation_events (conversation_id, type, seq)` は、種類ごとの最新の 1 件と `stopped` を、会話ごとに索引で引くために使う
- 一覧の読み込みで会話のイベントを読む会話と読まない会話は `features/inbox.md`「一覧のイベントを読む会話」に従う。スレッドでないチャットのうち終了したもののイベントは、終了してマージ中の例外の会話を除き、一覧のカードと通知の判定に使わないので読まない。完了のカードの作業にかかった時間は、終了したときに求めて `conversation_done_work` に保存し、一覧の読み込みでは保存した値を読む。会話の記録は、終了したときに求める会話 1 件について生の接続の SQL で `conversation_id`・`seq`・`type`・`payload`・`created_at` を読む (`features/inbox.md`「完了のカードの作業にかかった時間」)。既存の索引だけを使い、新しい索引は足さない。マイグレーションは `conversation_done_work` を足すだけにする
- 一覧に計画の進捗を出すときは、対象の会話の `timeline_summaries` の行だけを読む。計画の操作の記録と会話の記録は読まない。一覧の取得の時間が、会話の記録や計画の操作の数で増えないようにするためである (`features/work-monitor.md`「計画の持ち方」)
- 会話を開くときは、`conversation_events` を末尾から `before` で読む (`features/conversation.md`「表示の追従と読み込み」)。開いたときに読むのは末尾の 1 ページと `last_read_seq` の位置までの分だけにする。URL が記録の `seq` を指定しているときは、その記録を含むページまで末尾から続けて読む。`last_position` は遡って読まない。残りの古い記録は、先頭へスクロールしたとき・古い位置への移動・検索・印の移動のときに読む。既存の主キーの索引 (`conversation_events (conversation_id, seq)`) だけを使い、新しい索引やマイグレーションは足さない
- タイムラインの状況 (`GET /api/conversations/:id/progress`) は、会話の記録から `seq`・`type`・`payload`・`created_at` の 4 列だけを読む。`content_z`・`sdk_uuid`・`conversation_id` は読まない (`features/work-monitor.md`「GET /api/conversations/:id/progress」)。既存の主キーの索引だけを使い、新しい索引やマイグレーションは足さない
- `projects.workspace_id` は既定値を持たない列で、登録中の行は必ず値を持つ。所属先を消したときの解除済みの行だけが空になる。決まった既定のワークスペースは持たない (`features/workspaces.md`「ワークスペースの削除」)
- `projects.sort_order` を足す移行では、既存の行を登録順 (`rowid`) の値で埋める。新しく登録する行は解除済みを含む全行の最大値の次にし、解除した行の値は残す。同じ値の行は登録順 (`rowid`) で並べる。色の位置は並びではなく、応答に含めるプロジェクトを登録順 (`rowid`) に並べた位置とする (`features/ordering.md`「並び順の保存と読み出し」)
- 所属を作った移行は、固定 ID `00000000000000000000000000` の「デフォルト」を作り、既存の全行をそこに入れた。既定のワークスペースをなくす移行は、次を 1 つの移行で行う
  - `projects` を作り直し、`workspace_id` の既定値を外して空を許す。あわせて、検査の制約 `removed_at IS NOT NULL OR workspace_id IS NOT NULL` で、登録中の行が所属を持つことを守る
  - 作り直しでは、既存の ID、パス、履歴、`projects (path)` の一意の制約、行の並び (`rowid`。ワークスペースの `projectIds` の登録順に使う) を保つ。`projects` を参照する外部キーは無いので、子の行は消えない
  - 固定 ID のワークスペースに登録中のプロジェクトが無ければ、そこに属する解除済みの行の所属を空にし、そのワークスペースを消す
  - 登録中のプロジェクトがあれば、そのワークスペースは名前「デフォルト」のまま、ふつうのワークスペースとして残す。ほかと同じく、空にすれば削除できる
- 所属先の削除には「トランザクション境界」を適用する
- 一意の制約: `workspaces (name)`、`projects (path)`、`worktrees (project_id, path)` (`removed_at` が空のときだけ)、`conversation_events (conversation_id, sdk_uuid)` (値があるときだけ。Agent SDK の同じメッセージを二重に保存しない)
- 外部キー: 親を消すと子も消す関係にだけ張り、`ON DELETE CASCADE` とする。対象は会話とそのイベント、報告、タイムラインの記録、書きかけ、届く前の指示、送る前の回答、ストック、質問、結びついた PR、完了のカードの作業にかかった時間の記録である。マージ承認の記録、マージ待ちの列の記録、PR の自動マージの記録、工程の移り変わりの記録、worktree の準備の記録、配達の記録と関わった会話の記録も対象である。定期タスクの worktree の予約の記録も対象である。残す参照 (`stock_items.thread_conversation_id`、`conversations.worktree_id`、`scheduled_task_deliveries.conversation_id`) には張らない。指す先が無いときの表示は、各機能設計書が決める
- マイグレーション: Drizzle Kit で SQL を生成してリポジトリに置き、両方のプロセスが起動時に未適用の分を当てる。当てるあいだだけ排他のロックを取り、動いているあいだはロックを持たない。画面のサーバーの入れ替えを、動いているランナーが待たせないためである (BR-069)

### 設計から実装への引き継ぎ

ランナーだけが `design_completions` に書く。

- 主キーは設計の会話 ID (`source_id`) と承認した発言番号 (`approval_seq`) の組である。`source_id` は `conversations.id` を参照し、元の会話を削除すると記録だけを消す
- `mode` は `design_only` または `implement`、`completed_at` は確定時刻 (Unix 時刻のミリ秒) である。`design_only` は設計だけの完了、`implement` は同じ会話に実装の指示を預けて会話の工程を実装にした記録である
- `request_hash` は入力を固定のキー順で JSON に直した値の SHA-256 で、同じ承認に異なる引数が届いたことを見分ける
- `implement` のときは、同じトランザクションで `queued_instructions` に実装の指示を `origin = implementation` で 1 行預け、会話の工程と時刻、工程の履歴も確定する
- 失敗と再送の扱いは `features/design-implementation.md`「二重の受け付けと失敗を防ぐ」に従う

### 新しい会話の作成の記録

`conversation_creations` は、AI の依頼で新しい会話を作るときの予約と、作った会話と元の会話の対応を記録する。表はマイグレーションで空のまま足し、ほかの表から写さない。

- 主キーは元の会話 ID (`source_id`) と依頼した題名 (`title`) の組である。`source_id` は `conversations.id` を参照し、元の会話を削除すると対応だけを消す。`target_id` には外部キーを張らず、作った会話を削除しても記録を残す
- `request_hash` は、前後の空白を除いた後の題名と最初の指示を固定のキー順で JSON にした値の SHA-256 で、同じ題名の違う内容の依頼を見分ける
- `base_commit` は起点のコミット ID、`worktree_id` は一意の worktree の id である。`creation` は予約したディレクトリの識別情報・起点のコミット・ロックの理由・確認したチェックアウトを持つ JSON で、パスとブランチは `worktrees` の行から取る
- `target_id` は確定までは空、確定後は一意の作った会話の ID とする。`source_seq` は確定時の元の会話の最後の記録番号で、リンクを置く番の特定に使う。`completed_at` は確定時刻 (Unix 時刻のミリ秒) で、作成中は空にする
- 失敗、再送、削除時の扱いは `features/conversation-creation.md`「同じ題名の依頼の結果」に従う

### Claude の接続先とモデルの移行

全体・プロジェクトの実行先と、履歴を読むための値を分ける。画面サーバーとランナーを一緒に更新し、旧実行を停止する。自動再開や定期処理の開始前に、次の処理を新規のマイグレーションで一度だけ行う。失敗時は更新を取り消して起動を止める。

| 対象 | 保存する値と移行 |
| --- | --- |
| `settings` | `default_agent`、`default_api_provider`、`default_model` を一組で扱う。全体のエージェントが未設定なら、移行前の登録中プロジェクトの明示値の最多を使う。同数なら Claude、Codex、dsh の順、0件なら Claude を選ぶ。dsh は Claude のデフォルト、モデル未指定にする。`dsh.path` を取り除く |
| `projects` | 解除済みも含め明示的な dsh は `claude`、`default`、モデル未指定に移す。エージェントを継承していた行では dsh 用の接続先やモデルを消し、継承を維持する。Codex と Claude の有効なモデルは保つ。変更した行の `settings_revision` を進める |
| `projects.model_api_provider` | 新しい nullable text。個別の Claude モデルを選んだときの実効接続先を保存する。移行時は Claude の個別モデルなら `default`。Codex か個別指定なしなら null。個別モデルの解除時も null に戻す |
| `conversations` | 新しい `model_override` は nullable text。既存行は null。Claude の無指定の接続先は `default` として扱う。Codex は接続先と個別モデルが null。開始済みの会話とスレッドのエージェントを置き換えない |
| `subagent_usage` | 空の表を追加する。過去の子の利用量は終了の記録から読む |
| `completion_usage` | 新しい `api_provider` は nullable text。過去の行はそのまま null。過去の Claude はデフォルトとして読み、過去の dsh の単発呼び出しは元のエージェントに数える。dsh の会話の番は集計から除外する |
| `conversation_events` | 旧形式のエージェント、接続先、子の記録、切り替えの区切りは書き換えない。`model_changed` と接続先を含む新しい区切りは `features/agent.md`「保存と次の実行」に従う |

利用量として新たに記録するのは、実行時のプロバイダー、モデル ID とトークン数である。料金換算は全プロバイダーで廃止する。SDK の金額や単価を記録せず、既存の `completion_usage.cost_usd` は値を書かずに null のままにする。過去の金額は書き換えず、集計・配信・表示にも使わない。利用枠の情報は引き続き扱う。トークンの集計は `features/project-settings.md`「利用量」に従う。

Claude の全体設定と会話では `default`、`ollama-cloud`、`fireworks` のどれか、Codex は null を使う。プロジェクトの null は継承を表す。すでにエージェントを明示した Claude プロジェクトの接続先は、全体に個別の指定がない間はデフォルトである。旧値の `spark`、`deepseek-cloud`、dsh 用の `ollama-cloud` は新しい選択には転用しない。

既存の dsh 会話とスレッドは利用者が再開しない前提とする。会話の内容と状態は書き換えず、専用の画面や移行処理は設けない。端末上の dsh 本体や個人設定はそのまま残す。

### 会話の工程と PR の表を足す移行

この移行は、会話の工程と PR の確認 (`features/conversation-stage.md`) の表と値をそろえる。下の「issue と自動フローの表と列を消す移行」より先に当て、`vp run prod` を起動し直す更新で入る (`features/operations.md`「更新」)。

1. 表 `conversation_pull_requests` と `conversation_stage_events` を足す。主キー・外部キー・インデックスは上の箇条に従う
2. `conversations.stage` の `review` を `impl_review` に、`pr`・`ci`・`merge` を `implement` に書き換える (`features/conversation-stage.md`「エッジケースの決定」12)

### issue と自動フローの表と列を消す移行

この移行は、作業の単位を会話だけにした版のデータに合わせる。前の版にある issue と自動フローの表 (`issues`・`issue_dependencies`・`issue_events`・`pr_snapshots`) と、自動フローに関わる列 (`projects` の `uses_github`・`design_merge_mode`・`auto_stages`・`impl_concurrency`・`confirm_before_merge_default`・`flow_paused`、`conversations` の `issue_id`・`no_question_turn_at`、`worktrees` の `issue_id`・`port_slot`、`stock_items` の `github_comment_url`、`improvements` の `reverts_id`・`watch_result`) を消す。手順は 1 つのマイグレーションにまとめ、`vp run prod` を起動し直す更新で当てる (`features/operations.md`「更新」)。

決定: 精査・設計・実装の会話は消さず、閉じた開発者の会話として残す
理由: 作業の統計 (`features/stats.md`) と教訓の根拠 (`features/lessons.md`) は、会話の計画と記録を読む。会話を消すと、過去の作業の時間と教訓の根拠を読めなくなる
採らなかった案: 精査・設計・実装の会話を消す (統計と教訓の根拠が欠ける)

前の版では `conversations.kind` は `chat` / `thread` のほかに `triage` / `design` / `impl` の 3 つがあった。手順は次の順に当てる。

1. `conversations` の `kind` が `triage` / `design` / `impl` の行は、`kind` を `chat` にし、`stage` と `stage_changed_at` を空にする。`closed_at` が空なら、移行の時刻を入れる
2. 1 で移した会話と、そのスレッド (`parent_conversation_id` が 1 で移した会話の行) のそれぞれについて、`lesson_scans` に行を書く。`through_seq` はその会話の `last_seq`、`scanned_at` は移行の時刻とし、行があれば書き換える
3. `worktrees` の `origin` が `flow` の行は、`origin` を `user` にする
4. `improvements` の `kind` が `revert` の行と、`kind` が `criteria` か `target` が `sukuna` の行は、状態によらず消す。これらは sukuna のプロジェクトに issue の下書きを作る改善案で、issue を作る機能が無くなるためである
5. `stock_items` のうち、引用 (`quote`) の種類が `design_diff` か `pr_diff` の行は、状態によらず消す。送った指示の本文は会話の記録に残る。消す行を指す `queued_instructions.stock_item_id` は空にする
6. `notifications` の `target_kind` が `issue` の行を消す。1 で移した会話とそのスレッドを対象にする通知のうち、`dismissed_at` が空の行には、移行の時刻を入れる
7. `settings` から全体の一時停止のキー (`flow_paused`) と、改善案の下書きを作る先のプロジェクトのキー (`sukuna_project`) の行を消す
8. 表 `issues`・`issue_dependencies`・`issue_events`・`pr_snapshots` を消す
9. インデックス `conversations (issue_id)` を消してから、列を消す。消す列は、`projects` の `uses_github`・`design_merge_mode`・`auto_stages`・`impl_concurrency`・`confirm_before_merge_default`・`flow_paused`、`conversations` の `issue_id`・`no_question_turn_at`、`worktrees` の `issue_id`・`port_slot`、`stock_items` の `github_comment_url`、`improvements` の `reverts_id`・`watch_result`・`issue_id`・`issue_kind`・`issue_body`・`criteria_id` である。`projects` を作り直すときは、上の「既定のワークスペースをなくす移行」と同じく、ID と行の並び (`rowid`) を保つ

決定: 移した会話とそのスレッドは、教訓を拾う会話から外す
理由: 移した会話とそのスレッドは数が多く、完了の会話として拾う対象に入ると、最初の回でまとめて読み、利用枠を使い切る
採らなかった案: 移した会話も拾う (最初の回が利用枠を使い切り、ほかの会話の作業が止まる)

- 更新の前に動いていた精査・設計・実装の AI は、更新でランナーが止まるときに一緒に止まる。移した会話は終了しているので、移行のあとも再開しない。開発者が続きを送ると、開発者の会話として動く

### 改善案を変更セットとコメントに合わせる移行

この移行は、改善案を教訓をまとめた変更セットとコメントのやりとりに合わせる。`vp run prod` を起動し直す更新で当てる (`features/operations.md`「更新」)。

1. 表 `improvement_lessons` (`improvement_id`・`lesson_id` の組を主キー、`lesson_id` の索引)、`improvement_items` (`id` を主キー、`improvement_id` の索引)、`improvement_comments` (`id` を主キー、`item_id` の索引)、`improvement_apply_runs` (`session` (JSON、既定 null) と `replying_since` (整数、既定 null) の列を持つ)、`improvement_failure_messages` (`id` を主キー、`thread_id` の索引) を足す
2. `improvements` に `source` (既定 `lessons`) と `judgments` (JSON、既定 null) の列を足す
3. `improvements` で、`rejected_by` が `ai` の行と、`state` が `superseded` の行を消す
4. 残った `improvements` の行のうち、`lesson_id` の値が空でない行の組を `improvement_lessons` に写す
5. `improvements` から `lesson_id`・`kind`・`stage`・`checked`・`revision_note`・`replaced_by`・`regenerating_since`・`reject_category`・`rejected_by`・`strength`・`reject_reason`・`error`・`replying_since` の列を消す
6. `improvement_lessons`・`improvement_items`・`improvement_comments` に、対応する改善案か変更の単位を消すときに一緒に消す外部キーを付ける
7. 保存済みの改善案の変更の単位は、起動時の後始末で既定ブランチとの差分のファイルから作る

- 保存済みの改善案の状態はそのまま使う。旧い失敗の理由の文は直さない
- 改善の状態 (`improvement_state`) に `criteriaCheckedAt` を足す。保存済みの値に無ければ `null` として読む
- 改善の状態 (`improvement_state`) に `retry` と `lastKind` の `retry` を足す。保存済みの値に `retry` が無ければ `null` として読む。やり直しの対象の ID は `improvement_retry_items` に置き、マイグレーションで空のまま足す

### 改善案の採用・却下を改善案の単位にする移行

この移行は、採用と却下を変更の単位から改善案の単位に変える。`vp run prod` を起動し直す更新で当てる (`features/operations.md`「更新」)。

1. `improvements` に `reject_reason` (既定 null) の列を足す
2. 保存済みの改善案の状態を、変更の単位の状態から移す。変更の単位が 1 件以上ある改善案について、すべて `applied` なら `applied`、すべて `rejected` なら `rejected`、どれかが `applying` なら `applying`、どれかが `adopted` なら `adopted`、ほかは `open` とする。変更の単位が 0 件の改善案は `open` のままにする
3. 状態が `rejected` の改善案に、却下した変更の単位のうち `updated_at` が最も新しいものの `reject_reason` を写す
4. `improvement_items` から `state` と `reject_reason` の列を消す
5. 状態が `done` の反映の回の `applied_count` を、`item_ids` の変更の単位が属する改善案の数に変える

- 旧い失敗の理由の文は直さない
- この移行で `applied` と `rejected` の変更の単位が混在した改善案は `open` に、`applied` と `adopted` の変更の単位が混在した改善案は `adopted` になる。変更が既定ブランチに入っていれば、ランナーの起動時の後始末で `applied` になる (`features/improvements.md`「改善案の持ち方と状態」)

### 会話の閉じる概念を無くす移行

この移行は、会話の `closed_at` を無くし、閉じたチャットを完了 (`done`・`design_completed`) に読み替え、途中で止めた会話の取り下げ (`withdrawn`) を足す (`features/conversation-lifecycle.md`、`features/conversation-stage.md`)。`vp run prod` を起動し直す更新で当てる (`features/operations.md`「更新」)。

1. チャット (`kind` が `chat`) で `closed_at` がある行の `stage` を `done` にする (`stage` が `design_completed` ならそのまま)。`stage_changed_at` を `closed_at` にし、`stage_manual` を真にし、`closed_at` を空にする
2. 最後に記録した工程 (`conversation_stage_events` の最後の行の `stage`。無ければ応答) と新しい工程が違えば、`conversation_stage_events` に工程の移り変わりの行を足す (工程は新しい工程、きっかけ `manual`、時刻は `closed_at`。`seq` はその会話の行の最大値 + 1)
3. `conversation_merge_approvals` の `merged_at` が空の行、`conversation_merge_queue` の行、`conversation_pr_merges` の行を消す
4. `settings` の `conversation-close-withdraw:<会話の id>` の行を消す
5. スレッド (`kind` が `thread`) の `closed_at` はそのまま残す

- 移行のあと、閉じたチャットは完了のカラムに「完了 作業 <時間>」で出る。教訓の抽出が済んでいない会話は完了として拾う列と回の対象になる
- この移行は「会話の工程と PR の表を足す移行」のあとに当てる

### 反映の回に閉じた時刻を足す移行

この移行は、「前回の反映」の「閉じる」を押した状態をサーバーに持つため、反映の回に閉じた時刻の列を足す。`vp run prod` を起動し直す更新で当てる (`features/operations.md`「更新」)。

1. `improvement_apply_runs` に `closed_at` (整数、既定 null) の列を足す

- 保存済みの反映の回は閉じていないものとして読む (`closed_at` が null)

### 改善案のコミットの type と変更タイプを足す移行

この移行は、改善案のコミットのメッセージをハーネスのコミットルールに合わせるため、改善案にコミットの type と変更タイプの列を足す。`vp run prod` を起動し直す更新で当てる (`features/operations.md`「更新」)。

1. `improvements` に `commit_type` (text、既定 `docs`) と `change_type` (text、既定 `behavioral`) の列を足す

- 保存済みの改善案は `commit_type` が `docs`、`change_type` が `behavioral` として読む。作り直しや当て直しでコミットを作り直すときは、この値からメッセージを作る。反映のときに作るコミットのメッセージも、この値から作る (「反映の手順」)

### 改善案を差分で持つ移行

この移行は、改善案を案ごとのブランチとコミットで持つ形から、変えるファイルの変更前と変更後の内容 (差分) を `improvement_items` に持つ形に変える。`vp run prod` を起動し直す更新のあと、ランナーの起動時の後始末で行う (`features/operations.md`「更新」)。

1. `improvement_items` に `before` (text、既定 null) と `after` (text、既定 null) の列を足す (マイグレーションで行う)
2. 起動時の後始末で、未反映の案 (状態が `open`・`adopted`・`applying` の案) のうち `branch` と `base_commit` が空でないものをリポジトリごとに集める
3. 案ごとに、記録している `branch` の `base_commit` から `head_commit` までの差分を読み取る。変えるファイルごとに、`base_commit` の内容を `before`、`head_commit` の内容を `after` に保存する (ファイルが無かったときは `before` を空 (NULL)、削除したときは `after` を空 (NULL) にする)。変更の単位の行が無いファイルは作る
4. 1 つのリポジトリの案をすべて読み終えたら、1 つのトランザクションで `improvement_items` の `before`・`after` を書き、`improvements` の `base_commit`・`head_commit` を空にする (`branch` は旧いブランチの名前のまま残す)。反映済み・却下済みの案の `base_commit`・`head_commit` も空にする
5. `branch` が空でない案は、記録している `branch` の名前のブランチを消し、消せたら `branch` を空にする。消せなかったときはランナーのログに残し、次の起動か 5 分おきの確認で消し直す (移行の成否とは切り離す)
6. 途中で失敗したら、何も書き換えずに次の機会にやり直す。移行が終わるまで、そのリポジトリの未反映の案の採用・コメント・反映は 409 で断る (`features/improvements.md`「改善案の持ち方と状態」)。移行できない案を片付けられるよう、却下はできる

- 差分の移行が必要かは、未反映の案の `branch` と `base_commit` が空でないことで判定する。起動時の後始末と 5 分おきの確認で、移行が必要なリポジトリを移行する。`base_commit` が空で `branch` だけが残っている案は、旧いブランチの削除待ちとしてブランチを消す
- 旧いブランチの差分にバイナリのファイルがある案は、内容を文字として保存できないので移行を失敗にしてランナーのログに残す。その案は却下できる

### 完了のカードの作業にかかった時間を保存する移行

この移行は、完了のカードの作業にかかった時間を終了したときに保存する表を足し、既存の終了した会話の値を作る。マイグレーションは `vp run prod` を起動し直す更新で当てる (`features/operations.md`「更新」)。

1. マイグレーションで表 `conversation_done_work` を足す。列は `conversation_id` (主キー)、`completed_at`、`work_duration_ms` である
2. 表を足したあとに、既存の終了したチャット (解除したプロジェクトの会話も含む) の値を求めて保存する移行のコマンドを手で 1 回だけ実行する。完了の時刻が空の会話は飛ばす

- 移行のコマンドは 1 回だけの作業なので、アプリには残さない
- 値が保存されていない会話では、一覧の取得が、タイムラインが無いときと同じに、会話を作った時刻から完了の時刻までの時間を出す

### 設計から実装への引き渡しを同じ会話に移す移行

この移行は、`design_completions` を承認ごとの記録だけの表に縮め、旧い実装先の対応を消す。マイグレーションは起動時に当てる (`features/operations.md`「更新」)。

1. `completed_at` が空の行 (旧い実装の予約) を消す
2. `base_commit`、`worktree_id`、`creation`、`target_id`、`source_seq` の列と、`worktree_id`・`target_id` の一意の索引を消す。`source_id`、`approval_seq`、`request_hash`、`mode`、`completed_at` を残す

- 確定済みの旧い行は残す。同じ承認の再送を見分ける記録として使う
- 旧い予約が参照していた `worktrees` の行と実体は消さない。worktree の一覧に残るので、開発者が消す
- 旧い設計と実装の会話のリンクは API の問い合わせと画面から消し、元になる列もこの移行で消す

### トランザクション境界

| 操作 | 1 つのトランザクションに入れる書き込み |
| --- | --- |
| プロジェクトの登録・復元・移動 | 所属先の存在を確認して登録する。復元と移動では所属と設定の版を同時に更新する。復元では解除時刻も空にする |
| ワークスペースの削除 | 対象の存在と、登録中のプロジェクトが無いことを確かめる。解除済みの行の所属を空にし、設定の版を 1 増やしてから対象のワークスペースを消す。解除時刻は変えない |
| 会話のイベントの保存 | `conversation_events` への追加、`conversations` の `last_seq`・`run_state`・`last_activity_at` の更新、`conversation_work` の更新 (`features/work-monitor.md`「作業の状況の求め方」)、`chat` の会話の最初の指示の仮の題名 (`title`) の書き込み (`features/conversation.md`「会話の題名」。タスクの集合の記録では `last_activity_at` を変えない。`features/runtime.md`「タスクの集合の記録」)。計画ツールの呼び出しと成功結果が揃った記録か、サブエージェントの起動の記録を保存したときは、`timeline_entries` の追加か `agent_id` の更新と、`timeline_summaries` の書き直し (`features/work-monitor.md`「計画の持ち方」) |
| Claude Code の子の終了 | 会話のイベントの保存と同じ書き込みに加えて、対応する `subagent_usage` の行を 1 件作る。前景の子で終了通知がなければ起動ツールの結果を保存するときに作る |
| 子の利用量の確定 | SDK の履歴をトランザクションの外で読み、`subagent_usage` の内訳の保存と再読用の情報の消去を同時に行う。会話のイベントは追加しない |
| 回答を送る | `pending_answers` の削除、`questions` の `answered` の更新、送った回答の `conversation_events` への追加 |
| 設計を完了する | `design_completions` の確定と、会話の工程・時刻の記録を同時に行う。設計だけのときは `stage` を `design_completed` にする。実装に進むときは `queued_instructions` に実装の指示 (`origin = implementation`) を預け、`conversations` の `stage` を `implement` にして工程の履歴を足す。未配達の指示、停止、解除、番の変化も再確認する |
| 新しい会話を作る | Git 操作の前に `worktrees` と `conversation_creations` に予約し、確定時に会話、最初の指示、`conversation_creations` の `target_id`・`source_seq`・`completed_at` をまとめて保存する。元の会話の未配達の指示、停止、解除、終了していること、番の変化も再確認する |
| ストックの質問を送る (質問 1 件ごと) | スレッドの `conversations` の追加、元の会話の計画の操作の `timeline_entries` への写しと `timeline_summaries` の追加、最初の指示の `conversation_events` への追加 (件の画像を発言の `images` に含める)、その `stock_items` の `state` の更新。1 件の失敗でほかの件を止めない |
| 届く前の指示を届ける | `queued_instructions` の削除、`user_message` の `conversation_events` への追加 (origin は `queued`。`queued_instructions.origin` があるときはその値)、ストックから来た指示の `stock_items.sent_seq` の更新。`origin` が `child_merged` か `command_stopped` か `schedule` か `implementation` の行は開発者の指示とまとめず、別の `user_message` として届ける (`features/merge-approval.md`「元の会話への知らせ」、`features/scheduled-tasks.md`「配達と管理の操作の順」、`features/design-implementation.md`「配達」)。外した画像の枚数は、届ける前に読んで知らせる (`features/conversation.md`「見つからないとき」) |
| 工程の知らせを記録する | `conversations` の `stage`・`stage_changed_at`・`stage_manual` の更新と、求め直した工程が変わったときの `conversation_stage_events` への追加。`merge_approval` のときは `conversation_merge_approvals` の行の追加・上書きと、`conversation_merge_queue` の行の更新 (`auto_merge: true` のときは列に並べ直し、回数の上限に達したときとそれ以外は消す)。ほかの工程に移るときは同じ行の削除 (merged_at がある行は残す) (`features/conversation-stage.md`「AI が知らせる工程」、`features/merge-approval.md`) |
| 会話のステータスを手動で変える | `conversations` の `stage`・`stage_changed_at`・`stage_manual` の更新と、求め直した工程が変わったときの `conversation_stage_events` への追加。マージ承認から離れるときは `conversation_merge_approvals` の行と `conversation_merge_queue` の行の削除 (merged_at がある行は残す)。衝突を解いている最中のときも `conversation_merge_queue` の行を削除する。`conversation_pr_merges` の行も削除する (`features/conversation-stage.md`「開発者がステータスを変える」) |
| PR の値を保存する | `conversation_pull_requests` の行の追加か更新 (`mergeable` を含む) と、求め直した工程が変わったときの `conversation_stage_events` への追加 (`features/conversation-stage.md`「工程の移り変わりの記録」) |
| マージを承認して列に並べる | `conversation_merge_queue` の行を入れるか書き換える (`queued_at`・`resolving_since`・`auto_merges` を書き換える)。`conversation_merge_approvals.merge_error` を空にする (`features/merge-approval.md`) |
| PR を出して CI がパスしたらマージする操作を始める・再開する | `conversation_pr_merges` の行を入れるか書き換える (`state` を `creating` にし、`url`・`number`・`waiting_kind`・`reason`・`fix_head_commit` を空にし、`auto_fixes` を 0 にし、`ci_since` を今にする)。再開で開いている PR があるときは `state` を `waiting_ci` にし、`ci_since` を今にし、`auto_fixes` を 0 にし、`waiting_kind` と `reason` を空にする (`features/merge-approval.md`「PR を出して CI がパスしたらマージする」) |
| PR の自動マージの状態を更新し、完了する | PR の確認で `conversation_pr_merges` の `state`・`waiting_kind`・`reason`・`auto_fixes`・`fix_head_commit`・`ci_since` を更新する。PR が merge 済みならトランザクションで PR の行を merged にし、`conversation_merge_approvals.merged_at` と `cleanup_requested_at` を書き、`conversations` の `stage` を `done` にし (`stage_changed_at` を書き、`stage_manual` を外す)、`conversation_stage_events` を足す (きっかけは `merge`)。記録のあと知らせ `merge_completed` を出す。続けて issue を閉じ、閉じられなかった番号を `merge_failed_issues` に書き (無ければ空配列)、`conversation_pr_merges` の行を消す (`features/merge-approval.md`「PR を出して CI がパスしたらマージする」) |
| マージの操作で既定ブランチへ squash merge し、origin があれば push し、承認の記録と工程を書く | ランナーが承認の行と worktree の状態を確かめ、`git merge-tree` と `git commit-tree` でコミットを作り、コミットの SHA を `conversation_merge_approvals.merge_commit` に書く。既定ブランチの worktree を進め、origin があれば依存をそろえてから push し、失敗したら origin の既定ブランチを取り込んでやり直す。push の失敗の文にはフックの出力の要点を添える。トランザクションで時刻を `merged_at` と `cleanup_requested_at` に書き、`conversations` の `stage` を `done` にし、`conversation_stage_events` を足す。記録のあと知らせ `merge_completed` を出す。issue を閉じ終わったら閉じられなかった番号を `merge_failed_issues` に書き、`conversation_merge_queue` の行を消す。コンフリクトしたときは工程を `implement` に戻し、承認の行を消し、列の行に `resolving_since` を入れる (`features/merge-approval.md`) |
| 会話を完了にする・取り下げる | `conversations` の `stage`・`stage_changed_at`・`stage_manual` の更新、求め直した工程が変わったときの `conversation_stage_events` への追加、`conversation_merge_approvals` の `merged_at` が空の行と `conversation_merge_queue` と `conversation_pr_merges` と `worktree_preparations` の行の削除、取り下げる通知の ID の `settings` への保存、`conversation_done_work` の行の保存 (求めた作業にかかった時間。同じ完了の時刻の行があれば書かない) (`features/conversation-lifecycle.md`「完了にする」「取り下げる」、`features/inbox.md`「完了のカードの作業にかかった時間」) |
| 完了か設計完了か取り下げかペンディングかマージ承認の会話への開発者の入力で工程を戻す | 会話の記録に書いた入力と同じトランザクションで、`conversations` の `stage` を `reply` (保存した工程が `merge_approval` なら `implement`) にし、`stage_changed_at` を書き、`stage_manual` を外す。`done`・`design_completed`・`withdrawn` から戻すときは `conversation_merge_approvals` の `merged_at` が空の行と `conversation_pr_merges` を消し、`cleanup_requested_at` を空にする。`merge_approval` から戻すときは `conversation_merge_approvals` の行を消す。どちらのときも `conversation_merge_queue` の行を消し、工程の移り変わりの記録を足す。PR の自動マージの記録があり開いている PR があるときは、工程と承認の行と列の行の更新・削除を行わず、`conversation_pr_merges` の `auto_fixes` を 0 に戻し、待ちを消して `state` が `merging` でなければ `waiting_ci` にする。開いている PR が無いときは、PR の自動マージの記録を削除する (`features/conversation-stage.md`「完了か設計完了か取り下げかペンディングかマージ承認の会話への開発者の入力」、`features/merge-approval.md`「PR を出して CI がパスしたらマージする」) |
| 拾った候補を保存する | `lesson_candidates` の追加、`lesson_scans` の読んだ位置の更新、`lesson_failures` の行の削除 (`features/lessons.md`「拾う AI」) |
| 会話から教訓を拾えなかったとき | `lesson_failures` の行の追加か更新。`failures` を 1 増やし、`gave_up_at` が空のとき、初めて上限に達したか要求が拒否されたら `gave_up_at` を書き、`last_*` と `last_seq` を書き換える (`features/lessons.md`「失敗の記録と再試行」) |
| 候補を教訓にまとめる | `lessons` の追加と `statement`・`applies_when`・`updated_at` の更新、`lesson_candidates` の `lesson_id`・`discard_reason` の更新 (`features/lessons.md`「まとめる AI」) |
| 回のできごとを保存する | `improvement_round_events` の追加と、`improvement_retry_items` の入れ替え、`settings` の `improvement_state` の更新 (`progress` と `retry` を含む)。回を始めるときと成功して終わるとき、起動時に動いていた回を止めるときは `improvement_round_events` の行をすべて消す (`features/improvements.md`「改善案の進捗の記録」、`features/lessons.md`「回」) |
| 改善案を作る・教訓を足して作り直す | `improvements` の追加か更新 (教訓を足して作り直したときは `applied_commit` を空にする)、`improvement_lessons` の追加、変更の単位 (`improvement_items`) の追加か更新 (`path`・`before`・`after`)、`improvement_events` の追加 (`created`・`lessons_added`)。教訓を除外したときは `lessons` の `dismissed_at`・`target`・`project_id`・`applied_at`・`strength`・`merged_into` の更新と、`lesson_candidates` の `lesson_id` の付け替え (`features/improvements.md`「改善案を作る」) |
| 基準を直す案を作る | `improvements` への追加 (`source` が `criteria`、`target` が `app`) と、変更の単位 (`improvement_items`) の追加 (`path`・`before`・`after`)、`settings` の `improvement_state.criteriaCheckedAt` の更新、`improvement_events` の追加 (`created`) (`features/improvements.md`「改善案を作る基準と、基準を直す案」) |
| コメントと返信を保存する | `improvement_comments` の追加と、変更の単位の `before`・`after`・`replying_since`・`conflict_resolved`・`session` の更新、`improvements` の題・本文・`loosens_verification`・`justification` の更新、差分を直したときの `applied_commit` を空にする更新と `improvement_events` の追加 (`diff_fixed`) (`features/improvements.md`「コメントと AI の返信」) |
| 改善案を採用・却下する | `improvements` の `state`・`reject_reason` と `improvement_items` の `conflict_resolved` の更新、却下したときの `improvement_lessons` で結びついた `lessons` の `dismissed_at` の更新、`improvement_events` の追加 (`adopted`・`unadopted`・`rejected`) (`features/improvements.md`「改善案の持ち方と状態」) |
| 失敗を AI と直す会話を保存する | `improvement_failure_messages` の追加と、変更の単位の `before`・`after` の更新、`improvement_apply_runs` の失敗・直した差分の反映と `session`・`replying_since` の更新、差分を直したときの `applied_commit` を空にする更新と `improvement_events` の追加 (`diff_fixed`。採用を取り消したときは `unadopted` も) (`features/improvements.md`「反映に失敗したときの AI との会話」) |
| 反映を始める | `improvement_apply_runs` の追加、`improvements` の `state` の更新、`improvement_items` の `conflict_resolved` の更新、`improvement_events` の追加 (`apply_started`) (`features/improvements.md`「反映の手順」) |
| 反映の回を閉じる | `improvement_apply_runs` の `closed_at` の更新 (閉じた時刻が空のときだけ) (`features/improvements.md`「画面 (PC)」「POST `/api/improvements/apply/:runId/close`」) |
| 作業場所を作るときに作業場所に当てる案の差分を当て直す | 当て直した案の `improvement_items` の `before`・`after` の更新 (変更後の内容が提案の内容と変わったときは `improvements` の `state`・`updated_at` の更新と `applied_commit` を空にする更新、`conflict_resolved`・`error` の更新、`improvement_comments` の追加、`improvement_events` の追加。変更後の内容が提案の内容と同じで差分が空になったときは `improvements` の `state`・`applied_at`・`applied_commit` の更新と `lessons` の `applied_at`・`strength` の更新、`improvement_events` の追加)。Git の操作と AI の呼び出しはトランザクションの外で行う (`features/improvements.md`「改善案の差分と作業場所」) |
| 改善案を載せ替える | `improvements` の `state`・`updated_at` の更新と `applied_commit` を空にする更新 (変更後の内容が提案の内容と変わったとき)、`improvement_items` の `before`・`after`・`conflict_resolved`・`error` の更新、`improvement_comments` の追加、`improvement_events` の追加 (`conflict_resolved`、状態が `open` でなかったときは `unadopted`)。変更後の内容が提案の内容と同じで差分が空になったときは `improvements` の `state`・`applied_at`・`applied_commit` の更新と `lessons` の `applied_at`・`strength` の更新、`improvement_events` の追加 (`apply_succeeded`) (`features/improvements.md`「改善案の載せ替え」) |
| 改善案を反映し終える・変更がすでに入っている改善案を反映済みにする | `improvement_apply_runs` の `state`・`failures`・`applied_count`・`finished_at` の更新、`improvement_items` の `error` の更新、`improvements` の `state`・`applied_at` の更新 (`applied_commit` は、案のコミットを作った時点で書き、push や merge の後に確定したコミットで上書きする。既定ブランチに変更がすでに入っていたときは確認した時点で書く)、`improvement_lessons` で結びついた `lessons` の `applied_at`・`strength` の更新、`improvement_events` の追加 (`apply_succeeded`・`apply_failed`・`conflict_resolved`)。Git の操作はトランザクションの外で行う (`features/improvements.md`「反映の手順」「改善案の持ち方と状態」) |
| 会話を始めるときに worktree を予約して会話を作る | 予約の `worktrees` の行を置いたあと、会話の行と `worktree_preparations` の行を同じ取引で保存する (`features/worktree-preparation.md`) |
| worktree の準備の状態を変える | `worktree_preparations` の状態・段階・失敗の理由・注意の文・時刻を更新する (状態を条件に付ける)。会話を完了・取り下げにしたときは行を消す |
| CLI 履歴から作る worktree を予約する | 作る worktree の行を確保し、`cli_session_workspaces` に登録する |
| CLI 履歴を引き継ぐ | 会話と発言の追加、既存 worktree の保護、引き継ぎ試行の確定、作成した worktree の予約の解除 |
| worktree を消す | `worktrees.removed_at` の更新、その worktree を作業ディレクトリにしていた `conversations` の `cwd`・`worktree_id`・`removed_worktree_id` の更新 |
| 消した worktree を作り直した会話を戻す | 作り直した `worktrees` の行の `removed_at` が空であることの確認、`removed_worktree_id` が同じ会話の `cwd`・`worktree_id`・`removed_worktree_id` の更新 |
| 定期タスクを作る・変える・一時停止する・再開する・削除する・終了したタスクを消す | `scheduled_tasks` の行の追加・更新・削除 (`revision` を進める、エージェントと API プロバイダーとモデルを含む)、関わった会話を `scheduled_task_involvements` に足すか `scheduled_tasks` の `target_conversation_id` を更新する。作るときに `edit_conversation_id` があるときと、AI のツールの `schedule_create` で作ったときは、`edit_conversation_id` をその会話にする。削除では外部キーで配達の記録と関わった会話と未完了の worktree の予約も消え、未完了の予約があれば先に worktree を照合して片付ける。配達先のプロジェクトを変える編集でも同じく未完了の予約を片付ける (`features/scheduled-tasks.md`、`features/scheduled-task-chat.md`) |
| 定期タスクの編集の会話を作る | 会話の行の追加 (通常の新しい会話と同じ) と `scheduled_tasks.edit_conversation_id` の更新 (`features/scheduled-task-chat.md`「会話の作成と紐付け」) |
| 定期タスクを `new_once` で作った会話に配達する | 指示の受け付け (`user_message` の追加か `queued_instructions` への追加)、`scheduled_task_deliveries` の追加と保持の上限での削除、`scheduled_tasks` の `last_delivery_conversation_id`・`last_delivered_at`・`last_occurrence_at`・`next_run_at`・`status`・`revision`・`last_error` を空にする更新・`history_pruned` の更新 (`features/scheduled-tasks.md`) |
| 会話の削除による紐付けの解除 | `scheduled_tasks` の `target_conversation_id` と、会話が原因のときの `last_error` を空にする更新と `revision`・`updated_at` の更新。その会話を `edit_conversation_id` に持つタスクの `edit_conversation_id` も空にする (`revision` は進めない) (`features/scheduled-tasks.md`「会話の削除による紐付けの解除」、`features/scheduled-task-chat.md`) |
| 定期タスクを新しい会話に配達する | 会話の行 (`kind` は `chat`、`cwd` と `worktree_id` は作った worktree、`agent` と `api_provider` と `model_override` はタスクの組か配達時点のプロジェクトの実効値)、取得に失敗したときの `worktree_preparations` の行 (状態 `ready`、注意の文)、最初の指示の `user_message`、`scheduled_task_deliveries` の追加と保持の上限での削除、予約の削除、`scheduled_tasks` の `new_once` のときの `target_conversation_id`・`last_delivery_conversation_id`・`last_delivered_at`・`last_occurrence_at`・`next_run_at`・`status`・`revision`・`last_error` を空にする更新・`history_pruned` の更新 (`features/scheduled-tasks.md`「新しい会話の作成と最初の指示の配達」) |
| 定期タスクの配達で作る worktree の予約を置く・取り下げる | `worktrees` の行の追加 (`origin` は `user`、`branch_created` は真、`keep_after_conversation` は偽) と `scheduled_task_worktree_reservations` の行の追加を 1 つの取引で行う。片付けられたときは予約の行を消し、`worktrees.removed_at` を更新する。片付けられなかったときは作成ロックを外し、`worktrees.removed_at` を更新せず、配達の失敗では予約を残し、タスクの削除・終了したタスクの削除・プロジェクトを変える編集では予約の行だけを消す (`features/scheduled-tasks.md`「新しい会話の作成と最初の指示の配達」) |

- ランナーが工程を終了に書く操作 (AI の完了の知らせと工程の知らせ、設計の完了、PR の自動マージ、マージの操作、PR の確認で完了になること) では、トランザクションのあとに会話の行を読み直し、求め直した工程が終了していれば `conversation_done_work` の行を書く (同じ完了の時刻の行があれば書かない) (`features/inbox.md`「完了のカードの作業にかかった時間」)

## API 一覧

パスは `/api` で始める。入出力は JSON とする。個別の詳細は各機能設計書の「API」節が正本である。

| メソッド | パス | 概要 | 機能設計書 |
| --- | --- | --- | --- |
| GET | `/api/me` | ビルドと復元世代、Mac のタイムゾーン | `features/operations.md` |
| GET | `/api/workspaces` | ワークスペースと所属プロジェクトの ID の一覧 | `features/workspaces.md` |
| POST | `/api/workspaces` | 名前を付けてワークスペースを作る | `features/workspaces.md` |
| GET | `/api/workspaces/:id/projects` | 移動元を選んだときにプロジェクトの候補を返す | `features/workspaces.md` |
| DELETE | `/api/workspaces/:id` | 登録中のプロジェクトが無いワークスペースを削除する | `features/workspaces.md` |
| GET | `/api/workspaces/:id/contains` | 表示先に対象が属するかを確認する。`:id` が `all` なら登録中かを確認する | `features/workspaces.md` |
| GET | `/api/workspaces/locate` | 対象のプロジェクト・会話・ターミナルが属するワークスペースを返す | `features/workspaces.md` |
| GET | `/api/inbox` | 一覧とプロジェクトの画面のボード (カラムとカード、未読、作業中の状況、進捗)。`project` で 1 つのプロジェクトに絞る | `features/inbox.md` |
| PUT | `/api/settings/board-columns` | 一覧のカラムの並びを保存する | `features/ordering.md` |
| GET | `/api/projects` | ツリーの要対応の項目 (最終更新時刻つき) と、プロジェクトとその会話 (記号と件数つき)・動いている通常のターミナル | `features/inbox.md` |
| PUT | `/api/projects/order` | 左のツリーなどで並べるプロジェクトの並びを保存する | `features/ordering.md` |
| GET | `/api/switcher` | 切り替えの窓と解除の窓の候補。全ワークスペースのワークスペース・プロジェクト・一覧の行のセクションに入る終了していない会話・マージ承認待ちの会話 | `features/switcher.md` |
| POST | `/api/push/subscriptions` | 通知の購読の登録 | `features/inbox.md` |
| DELETE | `/api/push/subscriptions/:id` | 通知の購読の解除 | `features/inbox.md` |
| GET | `/api/notifications` | 消していない通知の一覧 | `features/notices.md` |
| POST | `/api/notifications/dismiss` | 通知を消す (識別子を指定する) | `features/notices.md` |
| POST | `/api/conversations` | 会話を始める | `features/conversation.md` |
| GET | `/api/conversations/:id` | 会話の状態 | `features/conversation.md` |
| GET | `/api/conversations/:id/commands` | スキルとコマンドの候補の一覧 | `features/conversation.md` |
| GET | `/api/conversations/:id/directory` | 入力欄の `@` の候補のための、ディレクトリの直下の名前の一覧 (作業ディレクトリの外も読む) | `features/conversation.md` |
| GET | `/api/conversations/:id/events` | 会話のイベント (範囲の指定)。`tool_result` は本文を除き、行数 `lines` を返す。`ask_developer` の成功した回答の結果には `question_answer: true` を付ける | `features/conversation.md` |
| GET | `/api/conversations/:id/events/:seq/content` | `tool_result` の結果の本文 | `features/conversation.md` |
| POST | `/api/conversations/:id/messages` | 指示を送る (預ける、割り込む) | `features/conversation.md` |
| POST | `/api/conversations/:id/messages/:clientMessageId/retract` | 送った直後の発言を取り消し、書きかけに戻す | `features/conversation.md` |
| POST | `/api/conversations/:id/stop` | AI を止める | `features/conversation.md` |
| POST | `/api/conversations/:id/background-tasks/:taskId/stop` | 裏で動くコマンドを 1 件止める | `features/background-commands.md` |
| GET | `/api/conversations/:id/background-tasks/:taskId/output` | 裏で動くコマンドの出力の末尾 | `features/background-commands.md` |
| POST | `/api/conversations/:id/resume` | 止まった作業を再開する | `features/conversation.md` |
| PUT | `/api/conversations/:id/draft` | 書きかけの入力を保存する | `features/conversation.md` |
| POST | `/api/conversations/:id/images` | 貼り付けた画像を保存する (会話の入力欄とストックの件と回答の入力欄) | `features/conversation.md`、`features/question-answer.md` |
| GET | `/api/conversations/:id/images/:imageId` | 会話の画像 (貼り付けた画像、回答の画像、ツールの結果の画像) を返す | `features/conversation.md` |
| PATCH | `/api/conversations/:id/queue/:itemId` | 届く前の指示を直す | `features/conversation.md` |
| DELETE | `/api/conversations/:id/queue/:itemId` | 届く前の指示を取り消す | `features/conversation.md` |
| PUT | `/api/conversations/:id/answers` | 送る前の回答を保存する | `features/conversation.md`、`features/question-answer.md` |
| POST | `/api/conversations/:id/answers/send` | 回答を送る (1 問だけで複数選べないときは確定で送る) | `features/conversation.md`、`features/question-answer.md` |
| POST | `/api/conversations/:id/questions/cancel` | 待っている質問をキャンセルし、AI を止める | `features/conversation.md` |
| POST | `/api/conversations/:id/permissions/:requestId` | 許可の確認に答える | `features/conversation.md` |
| POST | `/api/conversations/:id/read` | 既読の位置と読んでいた位置を保存する | `features/recap.md` |
| GET | `/api/conversations/:id/stock` | ストックの一覧 | `features/stock-thread.md` |
| POST | `/api/conversations/:id/stock` | ストックに入れる | `features/stock-thread.md` |
| PATCH | `/api/stock/:id` | ストックを直す | `features/stock-thread.md` |
| DELETE | `/api/stock/:id` | ストックを取り消す | `features/stock-thread.md` |
| POST | `/api/conversations/:id/stock/send` | ストックを送る (全部、質問だけ、指示だけ) | `features/stock-thread.md` |
| GET | `/api/conversations/:id/threads` | スレッドの一覧 | `features/stock-thread.md` |
| POST | `/api/threads/:id/finish` | スレッドを終える (確定事項を指示としてストックに入れる) | `features/stock-thread.md` |
| GET | `/api/conversations/:id/files` | ファイルツリー | `features/files.md` |
| GET | `/api/conversations/:id/files/content` | ファイルの中身。回答のパスから開く、作業ディレクトリの外のファイルも読む | `features/files.md` |
| POST | `/api/conversations/:id/files/open` | ファイルツリーの行のファイルかフォルダを、画面のサーバーが動く Mac の open コマンドで開く | `features/files.md` |
| GET | `/api/conversations/:id/files/image` | 作業ディレクトリの中の画像と動画のファイル (Markdown の相対パスの画像と、質問と選択肢の画像の相対パス) | `features/files.md` |
| GET | `/api/local-images` | ローカルの画像と動画のファイル (Markdown の絶対パスの画像と、質問と選択肢の画像の絶対パス。置き場所を問わず、画像と動画のファイルだけを返す) | `features/files.md` |
| GET | `/api/conversations/:id/search` | ファイルの中身と名前の検索 | `features/files.md` |
| GET | `/api/conversations/:id/changes` | AI が変えた箇所 | `features/files.md` |
| GET | `/api/projects/:id/files` | プロジェクトのディレクトリのファイルツリー | `features/files.md` |
| GET | `/api/projects/:id/files/content` | プロジェクトのディレクトリのファイルの中身 | `features/files.md` |
| GET | `/api/projects/:id/files/image` | プロジェクトのディレクトリの中の画像と動画のファイル (Markdown の相対パスの画像) | `features/files.md` |
| GET | `/api/projects/:id/search` | プロジェクトのディレクトリのファイルの中身と名前の検索 | `features/files.md` |
| POST | `/api/projects/:id/files/open` | プロジェクトのディレクトリのファイルかフォルダを、画面のサーバーが動く Mac の open コマンドで開く | `features/files.md` |
| GET | `/api/conversations/:id/remaining` | 完了・取り下げの前に確かめる残り | `features/conversation-lifecycle.md` |
| POST | `/api/conversations/:id/complete` | 会話を完了にする | `features/conversation-lifecycle.md` |
| POST | `/api/conversations/:id/withdraw` | 会話を取り下げる | `features/conversation-lifecycle.md` |
| DELETE | `/api/conversations/:id` | 会話を削除する | `features/conversation-lifecycle.md` |
| GET | `/api/projects/:id/conversations` | `:resume` の会話の候補 (終了したものを含む) | `features/conversation-lifecycle.md` |
| GET | `/api/projects/:id/cli-sessions/:source` | プロジェクトの CLI の会話を一覧にする | `features/conversation-resume.md` |
| GET | `/api/projects/:id/cli-sessions/:source/:sessionId` | CLI の会話を読む | `features/conversation-resume.md` |
| POST | `/api/projects/:id/cli-sessions/:source/:sessionId/open` | CLI の会話を引き継ぐ。消えた作業場所は復元するか、新しい worktree を用意する | `features/conversation-resume.md` |
| GET | `/api/search` | 会話の検索 | `features/conversation-lifecycle.md` |
| GET | `/api/conversations/:id/progress` | 会話の工程、進捗、タスクの木、タイムライン | `features/work-monitor.md` |
| GET | `/api/projects/:id/worktrees` | worktree の一覧 | `features/worktree-terminal.md` |
| PUT | `/api/conversations/:id/title` | 会話の題名を変える | `features/conversation.md` |
| PUT | `/api/conversations/:id/status` | 会話のステータスを手動で変える (`done` のときは完了にする) | `features/conversation-stage.md` |
| POST | `/api/conversations/:id/worktree/retry` | 失敗した worktree の作成をやり直す | `features/worktree-preparation.md` |
| POST | `/api/conversations/:id/merge` | マージ承認の会話をプロジェクトのマージ待ちの列に並べる | `features/merge-approval.md` |
| POST | `/api/conversations/:id/pr-merge` | マージ承認の会話で、PR を出して CI がパスしたらマージする操作を始めるか、人間の判断待ちのあいだ止まっている操作を続ける | `features/merge-approval.md` |
| PUT | `/api/conversations/:id/agent` | 会話のエージェント、接続先、モデル指定をまとめて変更する | `features/agent.md` |
| GET | `/api/schedule/tasks` | 定期タスクの一覧 | `features/scheduled-tasks.md` |
| GET | `/api/schedule/tasks/:id` | 定期タスクの詳細 | `features/scheduled-tasks.md` |
| GET | `/api/schedule/tasks/:id/deliveries` | 定期タスクの配達の記録 | `features/scheduled-tasks.md` |
| POST | `/api/schedule/tasks` | 定期タスクを作る | `features/scheduled-tasks.md` |
| PATCH | `/api/schedule/tasks/:id` | 定期タスクを変える (一時停止と再開を含む) | `features/scheduled-tasks.md` |
| POST | `/api/schedule/tasks/:id/run` | 定期タスクの指示を今すぐ 1 回配達する | `features/scheduled-tasks.md` |
| DELETE | `/api/schedule/tasks/:id` | 定期タスクと配達の記録を消す | `features/scheduled-tasks.md` |
| POST | `/api/schedule/tasks/clear-ended` | 終了した定期タスクを消す | `features/scheduled-tasks.md` |
| GET | `/api/schedule/projects` | 定期タスクの作成・詳細画面のための、登録中のプロジェクトと実効のエージェント・接続先・モデル | `features/scheduled-tasks.md` |
| POST | `/api/schedule/tasks/:id/edit-conversation` | 定期タスクの編集の会話を用意する (無ければ作り、残っていれば返す) | `features/scheduled-task-chat.md` |
| GET | `/api/schedule/conversations/:conversationId/task` | その会話を編集の会話に持つタスク | `features/scheduled-task-chat.md` |
| POST | `/api/terminals` | ターミナルを開く | `features/worktree-terminal.md` |
| GET | `/api/terminals/:id` | ターミナルの画面を開くのに要る情報を返す | `features/worktree-terminal.md` |
| DELETE | `/api/terminals/:id` | ターミナルを終える | `features/worktree-terminal.md` |
| POST | `/api/projects` | プロジェクトを登録する | `features/project-settings.md` |
| GET | `/api/path-candidates` | 登録するパスの補完のための、ディレクトリの直下のディレクトリの一覧 (Mac Studio の上のディレクトリ) | `features/project-settings.md` |
| GET | `/api/projects/:id` | プロジェクトの設定と、解除すると止まる会話の数 | `features/project-settings.md` |
| GET | `/api/agents/:agent/models` | エージェントのモデルの一覧 (設定の画面のモデルの選択肢) | `features/agent.md` |
| PATCH | `/api/projects/:id` | プロジェクトの設定を変える | `features/project-settings.md` |
| DELETE | `/api/projects/:id` | プロジェクトを解除する | `features/project-settings.md` |
| GET | `/api/usage` | 利用量 | `features/project-settings.md` |
| GET | `/api/usage/windows` | ステータス行に出す利用枠の最後の値 | `features/status-line.md` |
| GET | `/api/shell/commands` | コマンド行の `:!` と `:r!` の補完のための、PATH にある実行ファイルの名前の一覧 | `features/command-line-shell.md` |
| GET | `/api/shell/directory` | コマンド行の `:!` と `:r!` の補完のための、実行先のディレクトリからの名前の一覧 | `features/command-line-shell.md` |
| POST | `/api/shell/complete` | コマンド行の `:!` と `:r!` の 2 つ目以降の語の補完のための、普段のシェル (zsh) の補完の候補 | `features/command-line-shell.md` |
| GET | `/api/ime/dictionary` | 入力欄の日本語入力の辞書 (Mac の anthy-unicode の辞書のファイル) | `features/prompt-ime.md` |
| GET | `/api/ime/learning` | 入力欄の日本語入力の学習 | `features/prompt-ime.md` |
| PUT | `/api/ime/learning` | 入力欄の日本語入力の学習を保存する | `features/prompt-ime.md` |
| GET | `/api/settings` | アプリの設定 (キーの割り当てを含む) | `features/operations.md` |
| PUT | `/api/settings/keymap` | キーの割り当てと共通のプレフィックスを変える | `features/operations.md` |
| PUT | `/api/settings/backup` | 日ごとのバックアップを残す日数を保存する | `features/operations.md` |
| PUT | `/api/settings/agent` | 全体のエージェント、接続先、モデルをまとめて保存する | `features/project-settings.md` |
| GET | `/api/stats` | 保存した集計の行から、期間に完了したタスクかサブエージェントの回を、分類か種類ごとに時間とトークン、時間の内訳でまとめて返す | `features/stats.md` |
| POST | `/api/stats/aggregate` | ランナーにその場で統計の集計を行わせ、終わってから返す | `features/stats.md` |
| GET | `/api/lessons` | 教訓の台帳 (教訓と根拠) を返す | `features/lessons.md` |
| GET | `/api/improvements` | 反映していない改善案と変更の単位、前回の反映 | `features/improvements.md` |
| GET | `/api/improvements/:id` | 改善案の教訓・根拠・変更の単位・差分・コメント | `features/improvements.md` |
| GET | `/api/improvement-items/:id/file` | 変更の単位のファイル全体 (行の印とファイルの行番号付き) | `features/improvements.md` |
| GET | `/api/improvements/progress` | 回の進捗と改善案の動き (進捗の画面) | `features/improvements.md` |
| GET | `/api/improvements/unconsumed-conversations` | まだ消費していない会話の数 | `features/improvements.md` |
| POST | `/api/improvements/:id/adopt` | 改善案を採用するか、採用を取り消す | `features/improvements.md` |
| POST | `/api/improvements/:id/reject` | 理由の文を書いて改善案を却下する | `features/improvements.md` |
| POST | `/api/improvement-items/:id/comments` | 変更の単位にコメントし、AI に返信を頼む | `features/improvements.md` |
| POST | `/api/improvements/apply` | 採用した改善案の変更をまとめて最新の既定ブランチに当て直して commit・push する | `features/improvements.md` |
| POST | `/api/improvements/apply/:runId/messages` | 反映に失敗したときの AI との会話に書く | `features/improvements.md` |
| POST | `/api/improvements/apply/:runId/close` | 反映の回を閉じる | `features/improvements.md` |
| POST | `/api/improvements/round` | 毎日の回を待たずに、手動の回 (拾い残しを拾う・まとめる・改善案を作る) を始める | `features/improvements.md` |
| POST | `/api/improvements/round/retry` | 失敗した回が残した候補と教訓を、拾う会話を拾わずにやり直す | `features/improvements.md` |
| PUT | `/api/settings/improvement` | 改善の設定 (止める、個人の指示のリポジトリと対象のパス) を保存する | `features/improvements.md` |
| POST | `/api/backup/restore` | バックアップから復元する | `features/operations.md` |
| GET | `/api/backup/restore/:requestId` | 依頼した復元の結果を確認する | `features/operations.md` |

WebSocket の接続先は次の 3 つとする。

| パス | 概要 | 機能設計書 |
| --- | --- | --- |
| `/ws` | サーバーから画面への配信 (会話のイベント、一覧の変化、通知)。形は「横断規約 > 配信」 | 横断規約 |
| `/ws/terminals/:id` | ターミナルの入出力 | `features/worktree-terminal.md` |
| `/ws/command-shell` | コマンド行の `:!` と `:r!` で実行するコマンドの出力 | `features/command-line-shell.md` |

AI に渡すアプリのツールは、API とは別に `features/conversation.md`「AI に渡すツール」に書く。工程と PR を知らせるツールは `features/conversation-stage.md` が正本である。

## 横断規約

### 挙動の方針

USECASES.md「挙動の方針」の写しである。機能設計書は、エッジケースの決定をここから導く。

| ID | 方針 |
|----|------|
| P1 | 送る前のもの（書きかけの入力、ストック、送る前の回答、届く前の指示）はサーバーに置き、端末の間で共有する。送るか自分で消すまで残す |
| P2 | 開発者が始めた作業の続きは自動で進める。開発者が書いた内容を送るのは、開発者の操作だけにする |
| P3 | 読んだ・決めたという事実は端末の間で共有する。画面の見え方（カーソル、開いている表示）はブラウザのタブごとに持つ |
| P4 | 対応が要る変化を記録し、PC では選択中のワークスペースの一覧に出す。通知は、どのワークスペースの分も出す。いま見ているものには通知を出さない |
| P6 | 取り返しのつかない操作は、PC では確認を挟む。スマホでは確認を挟まずにすぐ実行する |

P1 の例外が 2 つある。引用に質問か指示を書いている途中の文は、ストックに入れるまで、ブラウザのタブの中だけに持つ。短い文で、引用の位置と組で意味を持つためである。改善案のコメント・却下の理由・失敗を AI と直す会話の書きかけは、送るか閉じるか画面を離れるまでブラウザのタブの中だけに持つ。差分とやりとりを読んで決める一時の画面で、改善案ごとの下書きを残す必要が無いためである。

P2 の例外が 1 つある。定期タスクが届ける指示は、開発者が作ったタスクの時刻に、開発者の操作なしで会話に届ける (`features/scheduled-tasks.md`)。

P6 の例外が 1 つある。マージの承認は PC でも確認を挟まずに実行する (`features/merge-approval.md`「画面 (PC とスマホ)」)。

### アプリの名前と識別子

アプリの名前は `mantra` とし、画面・ツール・設定・データの置き場所に使う名前はすべて `mantra` にそろえる。新しい版は旧い名前 (`sukuna`) を受け付けない。

| 対象 | 値 |
| --- | --- |
| 画面の題名 (タブ・通知・HTML の題名)、`package.json` の `name` | `mantra` |
| 会話の候補の出どころの表示と「Mantra で開く」 | `Mantra` |
| アプリが送った指示 (設計からの実装の指示など) に付ける札 | `mantra` |
| Claude Code の MCP サーバー、アプリのツールの名前 | `mantra`、`mcp__mantra__<名前>` |
| Codex の MCP サーバー、動的なツールの名前 | `mantra_timeline`、`mantra_import`、`mantra__<名前>` |
| Codex の app-server に送るクライアントの名前 (`clientInfo`) | `name` は `mantra`、`title` は `Mantra` |
| 利用者が設定する環境変数 | `MANTRA_*` (一覧は `features/operations.md`「環境変数」) |
| API と IPC のヘッダー | `X-Mantra-*`、`If-Mantra-*`、`x-mantra-*` |
| ブラウザに保存するキーと履歴の状態の欄 | `mantra:*`、`mantra.*`、`mantraDepth`、`mantraEntry` |
| データ・状態・実行時のディレクトリ | `$XDG_DATA_HOME/mantra`、`$XDG_STATE_HOME/mantra`、`$XDG_RUNTIME_DIR/mantra` |
| データベースとバックアップのファイル | `mantra.db`、`backups/mantra-<YYYY-MM-DD>.db.idx` と `backups/chunks/<SHA-256>.zst` (旧い `.db.zst` と `.db` も一覧と復元で受け付ける。復元の直前の写しは `.db.zst`) |
| ロックのファイル | 状態のディレクトリの `db.lock`、`restore-worker.lock`、`backups.lock` と、それぞれの `.guard` |
| 新しく作る改善案の PR 用のブランチ、worktree の名前として使えない名前 | `mantra/improve-<改善案の id>`、`mantra` と `sukuna` (アプリが改善案の反映のときに作る PR 用のブランチと、既存のブランチに重なるため) |
| 入力欄の日本語入力の WASM の中のホーム | `/home/mantra` |
| 教訓を拾うときに、アプリが送った発言を表す印 | `mantra_message` |

- 過去の記録 (`docs/DESIGN_NOTES.md` の決定と `docs/design/FEASIBILITY.md` の検証の記録) は当時の名前のまま残す

### エラー応答

- 失敗した API は、HTTP の状態コードと `{ "error": { "code": "<コード>", "message": "<開発者に見せる文>" } }` を返す。`error` には、機能が決めた `details` を足してよい。中身は各機能設計書の「API」節で決める
- 共通のコード: `unauthorized` (401。ブラウザーのオリジンが一致しない)、`not_found` (404)、`invalid_input` (400。Zod の検査に落ちた)、`conflict` (409。状態が合わない操作)、`runner_unavailable` (503。ランナーにつながらない)、`internal` (500)
- 機能に固有のコードは、各機能設計書の「API」節で足してよい (例: `unanswered_questions`)。HTTP の状態コードは、上の共通のコードと同じ分け方に合わせる
- `message` は、何が起きたかと、次にできることを日本語で書く。画面は `message` をそのままエラーのメッセージに出す (`features/notices.md`「メッセージ行」)
- サーバーとランナーの内側では、失敗を neverthrow の `Result` で返し、例外は境界 (API のハンドラ、ランナーの実行の入口) でだけ捕まえる

### 接続範囲

- 開発サーバーと本番サーバーは、接続元がループバック (`127.0.0.1`、`::1`)、Tailscale IPv4 (`100.64.0.0/10`)、またはローカルネットワークのプライベート IPv4 のときに接続を受け付ける。プライベート IPv4 の範囲は `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16` とする。範囲外の接続は HTTP の処理に渡す前に閉じる
- 同じ接続範囲を静的ファイル、API、WebSocket に適用する。Tailnet 内とローカルネットワーク内の端末やユーザーのアクセス制御は、Tailscale とローカルネットワーク (Wi-Fi のパスワードなど) に任せる (BR-067、BR-068)。
- IPv6 のローカルネットワークのアドレスは範囲に含めない。開発サーバーの既定は `::1` だけ、本番と `--host 0.0.0.0` の開発サーバーは IPv4 で待ち受けるので、IPv6 のローカルネットワークのアドレスからは届かない
- 本番サーバーは IPv4 で待ち受ける。同じ Mac からは `127.0.0.1` で開く
- 開発サーバー (`vp dev`) は、`--host` を付けないと `localhost` で待ち受け、macOS では `::1` だけになる。同じ Mac からは `localhost` で開き、`127.0.0.1` では繋がらない
- 開発・本番ともに、ループバック名、IP アドレス、端末のホスト名と MagicDNS 名を自動で受け付ける。端末のホスト名からは、短い名前と `<短い名前>.local` (mDNS の名前) も許可名にする。開発サーバーは起動時に名前を取得し、本番は稼働中も定期的に取り直す
- 同じローカルネットワークの端末から本番を開くときは、`vp run prod` を起動し (ポートは `PORT` で指定した番号、指定しなければ 5173)、`http://macstudio.local:<port>` で開く。`macstudio.local` はこの Mac のホスト名から作る `<短い名前>.local` の許可名で通る
- 別端末から開発サーバーを開くときは、`vp dev --host 0.0.0.0 --port 5173 --strictPort` で起動し、Tailscale の IP または MagicDNS 名か `http://macstudio.local:5173` で開く

接続の受け付けは、次の条件で決める。

| 接続元の TCP アドレス | Host ヘッダー | Origin | 結果 |
| --- | --- | --- | --- |
| 範囲内 | 許可名に一致する | 無い、または接続先と一致する | 画面・API・WebSocket を受け付ける |
| 範囲内 | 許可名に一致する | 接続先と違う | 変更要求の API と WebSocket の upgrade は 401。画面と読み取りの API は通す |
| 範囲内 | 許可名に一致しない | どれでも | 画面と API は 403。WebSocket の upgrade は接続を閉じる |
| 範囲外 | どれでも | どれでも | HTTP の処理に渡す前に TCP 接続を閉じる |

### 配信

- `/ws` にも HTTP と同じ接続範囲とホスト名の検証を適用する。ブラウザーからの変更要求と WebSocket は、Origin があるときに接続先と一致することを確かめる。画面は、見ている対象 (一覧、会話) を購読として送り、サーバーはその対象の変化だけを配信する。死活確認の `app` の `ping` は購読によらず全接続へ送る (`features/runtime.md`「配信」)
- 配信の 1 件は `{ "topic": "<対象>", "seq": <通し番号>, "type": "<種類>", "payload": { ... } }` とする。画面は、受け取った `seq` を覚え、つなぎ直したときに続きから受け取る
- 配信が途切れたあいだの分は、つなぎ直したときに API で読み直す。配信だけを頼りに画面の状態を作らない
- 指示の送信や停止には HTTP API を使う。通常のターミナルでは、キー入力と出力を専用の WebSocket でやりとりする。コマンド行の `:!` と `:r!` で実行するコマンドも、専用の WebSocket で出力を受け取る

### 既存のスキルと GitHub

- 開発者が依頼する範囲とプロジェクトの指示から、AI が実装、PR、merge の手順を決める。設計から実装へ引き継ぐときの実装スキルは、設計スキルの起動記録で固定する (dev-feat-spec なら dev-feat-impl、dev-spec なら dev-impl)。記録が無い会話では、完了の知らせに渡された実装スキル (dev-feat-impl か dev-impl) を使う
- 設計の AI は承認と手順の完了を確認して `complete_design` を呼ぶ。設計のみなら完了を記録する。実装を伴う場合は設計スキルの起動記録と完了の知らせの `skill` から実装スキルを決める。ランナーは同じ会話に実装の指示を預け、会話の工程を実装にして、今の番が終わったら同じ会話に届ける (`features/design-implementation.md`)
- 会話の AI は、同じプロジェクトに新しい会話と worktree を作り、最初の指示を送って作業を始めさせられる (`features/conversation-creation.md`)。作成のきっかけは AI の呼び出しだけとし、工程や PR の知らせからは作らない
- 本書と機能設計書の「開発者が始めた会話」(`chat`) には、AI が作る新しい会話も含む。手動の作成操作と最初の指示はそれぞれの作り方に従う
- ハーネスのスキルを `harness:` の付いた名前で使わせる文は、実行ごとの追加の指示で渡す (`features/harness.md`「ハーネスの追加の指示」)
- GitHub の issue・PR・CI・merge は、AI が会話の中で `gh` で扱う。アプリは GitHub の issue を読み書きしない。ただし、マージ承認でマージが済んだときに、対象の issue を `gh issue close` で閉じる (`features/merge-approval.md`)
- アプリが `gh` で読むのは、会話に結びついた PR の状態 (`features/conversation-stage.md`「PR の確認」) である。書き換えるのは、マージ承認で issue を閉じるときと、PR を出して CI がパスしたらマージする操作で PR をマージするときだけである。PR の作成は会話の AI が `workflow-create-pr` スキルで行う
- ハーネスのスキルは mantra に依存しない。設計の完了を知らせる手順、計画の組み立て、工程と PR の報告はアプリが追加の指示で渡す (`features/conversation.md`「AI の実行の設定」)
- worktree を消す前の merge 済みの PR の確かめでは、`gh` を呼ばない。保存済みの `conversation_pull_requests` の `state` と `head_commit` を使う (`features/worktree-terminal.md`「消す」)
- 開発者が始めた会話の AI は、工程を `report_conversation_stage` で、作った PR を `report_pull_request` で知らせる。アプリはこの知らせを表示と記録だけに使い、この知らせをきっかけに AI を始めることも止めることもしない
- アプリは issue の読み書き (マージ承認で issue を閉じるのを除く)、依存関係の管理、ラベルによる自動起動、設計書の自動反映を行わない。設計から実装へ渡すときも、設計の AI が完了を確かめる。マージ承認で開発者が承認した会話は、プロジェクトのマージ待ちの列に並べて順に merge する。コンフリクトは会話の AI に解かせ、振る舞いやテストを変えておらず証跡も取り直さないときは自動でマージし直す。PR を出して CI がパスしたらマージする操作を選んだときは、会話の AI が PR を作り、アプリが CI を待って PR を merge する。CI の失敗やコンフリクトは会話の AI に直させる (`features/merge-approval.md`)。
- 一覧のカードとプロジェクトのボードのカラムは、会話の工程と手動で設定したステータスで決める (マージ中・マージ待ちの上書きを除く)。要対応・応答・設計・実装・マージ承認・PR・ペンディング・完了の 8 つで、issue のカードと自動フローの行は無い (`features/inbox.md`「ボードのカラム」)
- プロジェクトの設定に、自動フロー・同時実行・設計書の反映・merge 前の確認・一時停止・GitHub を使うかの項目は無い (`features/project-settings.md`)

### ランナーの再起動

- ランナーは、起動時に、前回の起動で残った Claude Code の子プロセスを止めてから始める。止めないと、同じ会話の記録に 2 か所から書き込まれる
- 作業中だった会話は、再起動のあと「作業が止まった」と表示し、指示が送られるまで動かさない
- AI がバックグラウンドのタスク (サブエージェント、Monitor、バックグラウンドのコマンド) の終わりを待って番を終えた会話も、作業中だった会話と同じに止まった扱いにする。タスクは子プロセスと一緒に止まり、結果が届かないためである。再開の文で、タスクが止まったことを AI に伝える。どの会話を止まった扱いにするかは、バックグラウンドのタスクの数 (`conversations.background_tasks`) で決め、反応しないタスクだけが残る会話は含めない (`features/runtime.md`「ランナーの再起動」)
- 利用枠切れで止まっていた会話は、保存してある戻る時刻から、待つタイマーを張り直す
- 起動したら、open の PR と、まだ一度も読めていない PR をすべて読み直す (`features/conversation-stage.md`「PR の確認」)
- 起動したら、マージ待ちの列に並んだままの会話の処理を続ける (`features/merge-approval.md`「列を処理する」)

### ログ

- 画面のサーバーとランナーは、1 行 1 件の JSON を標準出力に出す。項目は `time`、`level`、`component`、`message` と、関係する `conversation_id` とする
- 会話の本文と、ファイルの中身はログに出さない
- 利用枠切れを知らせるイベントは、形の確認のため、受け取ったままの形で 1 件ずつログに残す (「既知の制約」)

### 画面の共通の作り

- 文字の位置で選んで引用するウィンドウ (会話、スレッド、ファイル) は、読み取り専用の Vim のバッファとして作る。行は本物の文字列で、列・印・枠は装飾で付ける
- 左のツリーと設定は React のボタンや欄に直接フォーカスを移す。プロジェクト登録のパスは通常の入力欄に書く。キーの優先順位は `features/buffer-ui.md`「設定と左のツリーのキー」に従う
- 一覧とプロジェクトのボード、右の一覧などは React の部品で作り、Vim と同じキーでカードや行を選ぶ
- 一覧のカラムと左のツリーのプロジェクトの並びは、マウスでドラッグして並び替えられる。並びはサーバーに保存し、全タブ・全端末で共有する (`features/ordering.md`)
- 新しい画面は、開発者が求めない限り、通常の部品のページで作る (開発者の判断。バッファの画面は、初めて見る人に分かりにくい)。Vim のバッファにするのは、開発者が求めたときだけである
- 通常の部品のページは、アプリのキーの割り当て (Space のプレフィックスで始まる操作、Ctrl+w のウィンドウの移動、`:` のコマンド行、`-` の戻るなど) を既定で使えるようにする。新しい画面も、通常の部品のページにするときは共通の仕組みを使い、同じように使えるようにする。画面ごとのフォーカスとページ独自のキーの決まりは、各機能の設計書が持つ。ページ独自のキーと入力欄の操作を先にし、Space がプレフィックスのあいだはボタンを Enter で押す。プレフィックスを Space 以外にして Space で始まる固定の割り当ても無ければ、Space はボタンの通常の操作に戻る (`features/buffer-ui.md`「通常の部品のページのキー」)
- キーの割り当ての画面は、通常の部品のページとして作る。カードとボタンを並べ、Tab でフォーカスを動かし、Enter で押す。Space でも押す。この画面では Space をプレフィックスに使わない (`features/operations.md`「キーの割り当ての設定」)
- 改善案の画面は、PC でもスマホと同じ通常の部品のカードのページにする (開発者の判断)。改善案ごとのカードに見出し・操作・変更の背景・ファイルごとに開閉する変更の単位を並べ、変更の単位の下でコメントと AI の返信を並べてやりとりする。反映の確認は操作の欄に「はい (y)」「いいえ (n)」のボタンを出し、`y` / `n` / Esc のキーでも答える。Space をプレフィックスとするキーの割り当ても使える (`features/improvements.md`「画面 (PC)」、UI_SKETCH.html の `pc-improvements`、実装は `ImprovementsPage`)
- PC・スマホで整えて出す Markdown 本文の折りたたみは、`features/markdown-fold.md`「入出力と振る舞い」に従う
- ターミナルの Normal モードは、xterm.js の端末の表示の上で、Vim と同じキーで文字か行を選ぶ
- 主の領域は 1 つ以上の分割ウィンドウに分けられ、各分割ウィンドウが 1 つの画面を持つ。分割の仕方、フォーカスの移動、大きさと並びの変更、右のウィンドウの表示と閉じる操作、URL と記憶は `features/window-manager.md` が正本である
- 設計書のキー表記は、個別に指定がない限り既定の割り当てを示す。Space から始まる操作の先頭のキーをプレフィックスと呼ぶ。開発者は設定画面でプレフィックスと個々の割り当てを変えられる。キーの解釈は `features/buffer-ui.md`「キーの割り当て」、設定の保存は `features/operations.md`「キーの割り当ての設定」に従う
- どの作りも、キーの割り当てとステータス行を共有する。行を扱うウィンドウは、行の種類と位置の記憶も共有する。作り分けとそれぞれの作りは `features/buffer-ui.md` が正本である
- 取り返しのつかない操作は、PC では実行の前に y / n の確認を挟む。当たる操作は、削除、ターミナルの終了、プロジェクトの解除、復元、改善案の反映である。通常の部品のページのほかは、メッセージ行に確認を出す (`features/buffer-ui.md`「y / n の確認」)。通常の部品のページでは、操作の欄の中に確認の文と「はい (y)」「いいえ (n)」のボタンを出し、`y` / `n` と、画面が決めた Esc などのキーでも答えられるようにする。フォーカスは「いいえ (n)」に置く。確認を出しているあいだは、キーの割り当ての動作を呼ばない。マージの承認は、PC でも確認を挟まずに操作したらすぐに始める (`features/merge-approval.md`「画面 (PC とスマホ)」)。スマホでは確認を挟まず、押したらすぐに実行する (P6)。AI の停止と送った返事は、5 秒のあいだ取り消せる (`features/phone.md`「状態機械: 取り消しの帯」)
- スマホの画面は Vim のキーとバッファを使わず、タッチで操作する。端末の判定、画面と URL、画面の作りは `features/phone.md` が正本である
- 会話を完了にしたときと取り下げたときとマージが済んだときの worktree の削除は、確認を挟まない。設計だけの完了の会話でも同じ条件を当てる。取り下げではブランチを消さない。CLI の会話から引き継いで保護を付けた worktree は残す。削除の対象は未コミットの変更と未 push のコミットが無い worktree で、追跡しているファイルの変更は既定ブランチかリモートのブランチに入っている。既定ブランチに入っていない変更が残るブランチは残す。完了と削除では、アプリが作ったブランチも、変更が既定ブランチに入っていればローカルとリモート (origin) から消す。.gitignore で無視するファイルは消える (`features/conversation-lifecycle.md`「終了した会話の worktree を消す」、`features/worktree-terminal.md`「マージが済んだときの片付け」)
- 明るさはライトだけとする。例外はターミナルの画面で、いつも暗い配色で描く (`features/buffer-ui.md`「見た目の決まり」)
- 差分の行のうち、削除した行と追加した行が続くかたまりでは、行の中で変わった語や記号だけを濃い地の色で示す。線引きは置かず、共通する語や記号が無ければ行の本文全体が濃い地の色になる (`features/diff-display.md`)

### アプリシェル

PC のプロジェクト情報は、タブで選んだワークスペースの範囲で表示する。「すべてのワークスペース」を選んだタブでは、登録中の全プロジェクトを範囲にする。例外として、プロジェクトを移す画面では、開発者が選んだ移動元の候補名と件数も表示する。先に所属を確かめ、キャッシュとエラーの表示にも適用する。通知は範囲に絞らず、どのワークスペースの分も出す (`features/notices.md`「ほかのワークスペースの通知」)。切り替えの窓の候補も範囲に絞らず、どのワークスペースの分も出す (`features/switcher.md`)。範囲と復元は `features/workspaces.md`「表示する範囲」「画面の切り替えと復元」に従う。

| 項目 | 決定 |
| --- | --- |
| グローバルレイアウト | PC の画面のものである。スマホの画面は、上の帯、本文、下のタブか入力欄、状況の行で組む (`features/phone.md`)。PC はヘッダーを置かない。左にツリー、中央に主の領域 (1 つ以上の分割ウィンドウ)、右のウィンドウは明示的に開いたときだけ出て、明示的に閉じるまで出す。主の領域は分割ウィンドウに分けられ、右のウィンドウは操作中の分割ウィンドウの会話に合わせて内容を切り替える (`features/window-manager.md`)。ツリーは `Space m` で閉じて開く (`features/buffer-ui.md`「左のツリーの開閉」)。下にステータス行を置く。ステータス行にはモードの札、ワークスペース名、接続状態、操作中の分割ウィンドウの AI の値を出す (`features/status-line.md`)。一覧とプロジェクトのボードでカードをマークしているあいだは、モードの札の右にマークの件数と移動先のカラムも出す。AI の作業中の表示は、会話の本文の末尾にある最後の行のすぐ下に出す (`features/work-monitor.md`)。会話の入力欄は、指示をまだ送っていない会話の画面では開いた状態で出て、指示を送ったあとの会話では `i` で開く (`features/conversation.md`「会話を開いたときの入力欄」)。入力欄は、右のウィンドウから開いたときは右のウィンドウの下、それ以外は操作中の分割ウィンドウの下に出て、置いた先のウィンドウだけが縮む (`features/buffer-ui.md`「ウィンドウの構成と移動」)。確認・コマンド行・検索の欄・メッセージは、それぞれのウィンドウの下の行に出し、そのウィンドウの幅に合わせる (`features/window-manager.md`「ウィンドウの下の行」)。分割ウィンドウの本文は、そのウィンドウの幅いっぱいまで使う |
| 初回接続 | `/api/me` でサーバーの状態とデータベースの復元世代を確認してから開く |
| 404 / 権限なし / ネットワークエラー | その画面を出している分割ウィンドウの中に出し、「一覧へ戻る」と「再読み込み」を置く。ほかの分割ウィンドウとツリーは使えるまま残す。サーバーにつながらないあいだは、最後に取得した内容と、つながらないことを表示する |
| 通知 | 裏で起きた、開発者の対応が要る出来事 (判断待ち・指示待ち、マージ承認を待つ状態、AI 側の失敗、アプリの更新) は、画面の右上の通知の領域に出す。判断待ち・指示待ち・マージ承認を待つ状態は対応するか対象を見ると消え、AI 側の失敗は開くか消すまで残る。どちらも記録を共有し、PC ではどのワークスペースの分も並べる。`Space u` で通知の領域へ移り、キーボードだけで選び、開き、消せる。中身は `features/notices.md` が正本である |
| メッセージ | 押したキーへの応答 (操作の失敗、使えない場面、検索で見つからない、取り消しの戻し方) は、操作したウィンドウの下のメッセージ行に 1 行で出し、次のキーを押すと消す。メッセージ行は確認とコマンド行と同じ行で、出すものがあるときだけ場所を取る。結果が画面に見える操作には、通知もメッセージも出さない。中身は `features/notices.md` が正本である |
| ErrorBoundary | アプリ全体と、ウィンドウごとの 2 段に置く。1 つのウィンドウが壊れても、ほかのウィンドウは使える |
| loading 表示 | 一覧と会話は Skeleton、操作の実行中は Spinner を、ウィンドウごとに出す |

#### テスト方針

| 確かめること (アプリシェルの決定から起こした) | レベル |
| --- | --- |
| 範囲内から HTTP と WebSocket を開ける。範囲外の接続は閉じる | 結合 |
| 存在しない会話を開くと、その画面を出している分割ウィンドウに見つからないことが出て、「一覧へ戻る」を選ぶと一覧が開く | E2E |
| サーバーにつながらないあいだは、最後に取得した内容とつながらないことが出て、つながると自動で消える | 単体 |
| 届く前の指示を空にして保存すると、メッセージ行にエラーのメッセージが出て、入力欄で続けて書くと消える | E2E |
| 1 つのウィンドウの描画が失敗しても、ほかのウィンドウは操作でき、失敗したウィンドウに再読み込みが出る | 単体 |
| 一覧を開くと、読み込みのあいだ Skeleton が出る | なし (分岐の無い表示で、機能の E2E が一覧を開くたびに通る) |

E2E 対象動線: 存在しない会話を開くと、その画面を出している分割ウィンドウに見つからないことが出て、「一覧へ戻る」を選ぶと一覧が開く

E2E 対象動線: 届く前の指示を空にして保存すると、メッセージ行にエラーのメッセージが出て、入力欄で続けて書くと消える

## ドメインモデル

| 集約 | 持つもの | 不変条件 |
| --- | --- | --- |
| 会話 | イベントの記録、書きかけの入力、届く前の指示、送る前の回答、既読の位置、AI が知らせた工程、結びついた PR、工程の移り変わりの記録 | 同じ会話を動かす実行は、同時に 1 つだけ。`seq` は会話の中で 1 ずつ増える。工程の移り変わりは、求めた工程が変わったときだけ記録する |
| ストック | 質問と指示、引用 | 引用 1 つにつき 1 件。送ったあとは編集できない |
| ワークスペース | 名前 | プロジェクトは必ず 1 つに所属する |
| プロジェクト | 設定、worktree | プロジェクトのパスは重ならない |

会話の工程と PR の段階の決め方は `features/conversation-stage.md` が正本である。プロセスの間のやりとりと配信の作りは `features/runtime.md` に書く。

## インフラ

- 動かす場所: Mac Studio。`vp run prod` が、画面のサーバーとランナーを子プロセスとして起動する。OS のサービスには登録しないので、Mac の再起動のあとは開発者が起動し直す (UC-015 C)
- 画面のサーバーは 0.0.0.0 の指定したポートで待ち受け、Tailscale の MagicDNS の名前 (`http://macstudio:<port>`) か、同じローカルネットワークの mDNS の名前 (`http://macstudio.local:<port>`) で開く
- ファイルは XDG Base Directory の決まりに従って置く。データのディレクトリ (既定は `~/.local/share/mantra`) に SQLite のファイルとバックアップを置く。会話の画像、VAPID の鍵、日本語入力の学習は SQLite の中に置く。状態のディレクトリ (既定は `~/.local/state/mantra`) にロック、子プロセスの記録を置き、ランナーのソケットは実行時のディレクトリに置く。ディレクトリの決め方とファイルの名前は `features/operations.md`「データの置き場所」が正本である
- 配置先には `node_modules` が要る。SQLite のドライバと擬似端末の部品は、ビルドの成果物に同梱しない
- 本番の成果物: `vp run prod` は `MANTRA_BUILD_OUT_DIR=.mantra-prod/dist` でビルドし、画面のサーバーとランナーと復元と更新の処理を `.mantra-prod/dist` から動かす。main のチェックアウトの `dist/` は `vp build` の出力先で、動いている版の配信には使わない (`features/operations.md`「起動」)
- 更新: `vp run prod` を止め、リポジトリを更新して `vp install` を行い、`vp run prod` で起動し直す。画面のサーバーとランナーの両方が入れ替わる。AI とアプリの作業がすべて止まっているときは、ランナーが起動から 30 分後 (設定した間隔、既定 30 分) と、そのあと 30 分ごとに最新の main との差を確かめ、一時の作業場所で作った新しい版を自動でも入れ替える (`features/operations.md`「更新」「自動の更新」)
- バックアップ: SQLite のデータベースを、SQLite のバックアップの機能で写して 256 KiB のチャンクに分ける。同じ内容のチャンクは 1 回だけ zstd (水準 9) で圧縮して `backups/chunks/` に保存する。1 日分はチャンクの並びを書いた `backups/mantra-<YYYY-MM-DD>.db.idx` にし、既定で 3 日分を残す。日数は設定で変えられる。画像、日本語入力の学習、VAPID の鍵もデータベースにあるのでバックアップに含まれる。復元は、`vp run prod` が 2 つのプロセスを止めてから行う。手順は `features/operations.md` に書く
- 古い会話の削除: ランナーは毎日 03:30 に、改善案の流れで消費済みになった完了の会話を削除し、空き領域を片付ける。取り下げの会話と完了していない会話は時間では消さない。条件と手順は `features/operations.md`「データの削除」に書く
- CI の `ci` ジョブは 2 本に分け、`CI=1 vp test --run --maxWorkers=100% --shard=<index>/2` を実行する。shard 1 ではテストの前に `vp check`、後に `vp build` を実行する
- `ci` の shard 1 では `vp run test:built-server` の前に `vp exec playwright install --with-deps chromium` を実行する。結合テストでは同じポートで画面、API、WebSocket に接続できることを確かめる。ビルド済みの画面で曜日欄のキー応答も測る (`features/scheduled-tasks.md`「曜日欄の検証」)
- E2E は実行時間を短くするため、別の 2 本のジョブで `vp run e2e --shard=<index>/2` を実行する。各ジョブで `vp exec playwright install --with-deps chromium` を実行し、Chromium と OS のライブラリを入れる。`scripts/build-anthy-dic.sh` で anthy-unicode の辞書をビルドして `MANTRA_ANTHY_DIC` で渡す。shard 1 では `MANTRA_E2E_SHELL=zsh vp run e2e e2e/command-shell.spec.ts` も実行する
- ドキュメントだけを変更するとき（Markdown のファイルと `docs/` の下のファイルだけを変えたとき）は CI を流さない。同じ PR か main へ続けて push したときは、前の実行をキャンセルする
- シークレット: アプリは API キーを持たない。AI の実行は、この Mac の Claude Code のログインを使う (「未解決の論点」)

## 既知の制約

- Claude Agent SDK での Ollama Cloud の利用は [Ollama の互換 API](https://docs.ollama.com/integrations/claude-code) に依存する。利用できるツール、接続先と認証情報の分離は `features/agent.md`「Claude Code から Ollama Cloud に接続する」に従う。
- Claude Agent SDK での Fireworks の利用は [Fireworks の Anthropic 互換 API](https://docs.fireworks.ai/tools-sdks/anthropic-compatibility.md) に依存する。使えるモデルは `deepseek-v4p1-flash-1214-ultrafast` だけで、Fireworks がこの版の配信を止めると Fireworks では実行できない。接続の仕方は `features/agent.md`「Claude Code から Fireworks に接続する」に従う。

- Git のコミット ID は SHA-1 で 40 桁、SHA-256 で 64 桁の 16 進数になる ([Git の規定](https://git-scm.com/docs/hash-function-transition))
- `git remote get-url` は `url.<base>.insteadOf` の書き換えを当てた URL を返す。取得元が設定と同じかを比べるときは、書き換えを当てない `git config --get remote.origin.url` で読む ([Git の規定](https://git-scm.com/docs/git-remote#Documentation/git-remote.txt-get-url))
- `git update-ref -d <参照> <旧い値>` は、参照が旧い値から変わっていたときも、ロックやほかの理由で失敗したときも、終了コード 1 で終わる。先端が変わったことは、エラーの文の `is at <コミット> but expected <コミット>` で見分ける
- `git config --remove-section <節>` は、節が無いと `no such section` を出して終了コード 128 で終わる。ブランチの設定の節を消すときは、失敗を無視する
- GitHub でブランチを消しても、手元の追跡ブランチ (`refs/remotes/origin/<名前>`) は残る。既定ブランチだけを取得する `git fetch --prune origin <既定ブランチ>` でも消えない。GitHub にいまブランチがあるかは、`git ls-remote -- origin refs/heads/<名前>` で問い合わせて読む。`git push --force-with-lease=refs/heads/<名前>:<先端> origin --delete <名前>` は、成功すると手元の追跡ブランチも消す。リモートの先端が `<先端>` と違うときは `! [rejected] (delete) -> <名前> (stale info)` を出して終了コード 1 で終わる (2026-12-28 に Git の手元で確かめた)
- Git の短い参照名は、同名のタグがあると曖昧になる。新規 worktree の開始点には `refs/heads/` か `refs/remotes/origin/` で始まる完全な参照名を使う
- pre-push フックは `git push` を実行した作業ツリーで動く。既定ブランチを検査するときは、その作業ツリーで `git push` を実行する。PATH にある別の作業ツリーの `vp` では、依存の版が合わずビルドに失敗することがある。`lefthook.yml` の `check` と `build` には `./node_modules/.bin/vp` を使う
- `git clone --mirror` で作った clone は、そこから作った worktree からでも `git push origin <参照>` を `fatal: --mirror can't be combined with refspecs` で断る。ブランチを 1 本だけ push する作業には、mirror でない clone を使う (2026-12-13 に Git 2.x の手元で確かめた。`features/improvements.md`「対象のリポジトリの手元の clone」)
- `git worktree list` の出力順は作成順ではない。worktree の一覧 API は、main を先頭にした git の出力順を保つ ([Git の実装](https://github.com/git/git/blob/master/builtin/worktree.c#L1040-L1083))
- Claude Agent SDK 0.3.332 は、会話の最初の要求でシステムプロンプトを記録し、以後の要求と `resume` では記録した文をそのまま使う。分岐した会話も元の会話の記録を引き継ぐため、`systemPrompt.append` で渡した文は、`snapshot: false` にしない限りモデルに届かない。`systemPrompt.snapshot` を `false` にした会話は記録を使わず、次の番から毎回作り直した文を送る。CLI 履歴から分岐した会話の再開では、再開後の最初の `UserPromptSubmit` で、履歴の調べ方を追加コンテキストに入れる。作業場所が変わったときは、その案内も一緒に渡す。テキストのブロックを増やすと、同 SDK はスラッシュコマンドを解釈できない
- Node.js の `existsSync` は、ファイルまでのディレクトリの探索権限がない場合も false を返す。読取りでは `readFileSync` を直接呼び、`ENOENT` だけを不存在とし、アクセス拒否はエラーにする

- gh は未開始の CheckRun の日時をゼロ時刻として出す。ゼロ時刻は日時なしとして扱う。StatusContext の作成日時は `startedAt` に入る。そのため、PR の `checks` を決めるとき (`features/conversation-stage.md`「PR の確認」) は、`startedAt` がゼロ時刻の行も `startedAt` の無い行として扱う ([gh の出力](https://github.com/cli/cli/blob/v2.103.3/api/export_pr.go#L127-L155))
- Git の引用されたパスには、C 形式のエスケープと UTF-8 の八進表記が入る。制御文字・引用符・バックスラッシュ・八進表記をすべて復号する ([Git の規定](https://git-scm.com/docs/git-config#Documentation/git-config.txt-corequotePath))
- Codex の履歴一覧は作成時刻と更新時刻を秒で返す。UUIDv7 の発行秒が作成秒以前なら、識別子のミリ秒で作業場所を照合する。作成秒の方が早い場合や UUIDv7 を読めない場合は、作成秒より前の Git 登録とディレクトリを照合する。[Codex の Thread 定義](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/thread_data.rs)と[識別子の生成](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/protocol/src/thread_id.rs#L13-L31)
- Git は `git worktree add --lock --reason` のロックを checkout が終わる前に置く。再送で作成結果を確かめるときは、理由に加えてインデックスまで作られたことを確認する。[Git の worktree 文書](https://git-scm.com/docs/git-worktree)、[作成処理](https://github.com/git/git/blob/v2.56.0/builtin/worktree.c)

- rg は `RIPGREP_CONFIG_PATH` の設定でリンクの追跡や無視の対象を変えられる。一覧と中身の検索では、子プロセスの環境からこの変数だけを除く ([公式ガイド](https://github.com/BurntSushi/ripgrep/blob/master/GUIDE.md#configuration-file))
- ファイル名には改行も含まれる。rg の一覧は `--null`、Git の一覧は `-z` で NUL 区切りにし、改行で分けない
- 利用者の merge driver・属性・merge の設定を使わずに `git merge-tree` で合成するときは、合成に使う Git の設定と属性を専用の Git ディレクトリに置く (`features/worktree-terminal.md`「消す」の未 push の数え方)
- 専用の Git ディレクトリで `git merge-tree` を実行するときは、参照の名前ではなくコミットの ID を渡す。専用のディレクトリは参照を持たないので、`refs/heads/<既定ブランチ>` などの名前を解決できない
- macOS では `/var` と `/private/var` のように同じディレクトリに別の絶対表記がある。記録の差分を相対パスへ直すときは、作業ディレクトリの表記と実体の表記をともに照合する
- `realpath` の不存在エラーは、参照先が消えたシンボリックリンクにも返る。削除済みの差分の検査では、残るリンクを `lstat` で見分け、`readlink` の参照先と未解決の末尾も含めて作業ディレクトリ内かを判定する
- `rg --files` は、既定ではシンボリックリンクの名前も返さない。`git ls-files --cached --others --exclude-standard -z` の一覧から、実体をたどらず `lstat` でリンクを選ぶ。`git check-ignore --no-index -z --stdin` で無視の対象を除き、ファイルツリーと名前の検索の一覧に補う
- rg の JSON 出力では `--max-columns` が効かない。中身の検索の本文は、サーバーで先頭の 500 文字に切る。列番号は元の行の最初の一致を指す
- Zod 4.6.7 の `z.string().max()` は Unicode コードポイントを数える。履歴の検索語など、上限を UTF-16 コード単位で決めた入力は、JavaScript の文字列の `length` で検査する。例えば「𠮷」は 1 コードポイントで、UTF-16 では 2 コード単位になる
- CodeMirror の文字の位置は UTF-16 コード単位で数え、サロゲートペアは 2 単位になる。中身の検索の列も同じ単位で返す ([公式ガイド](https://codemirror.net/docs/guide/#data-structures))
- CodeMirror は、replace の widget が mark の始点と同じ位置にあると mark の外に出し、中身がすべて replace の mark は描かない。mark の内側に widget を入れるときは、mark の範囲を widget より前から後ろまで広げる
- Vite+ は中継の出力に既定の拡張子を付ける。開発と本番で同じ相対パスを使うため、`vite.config.ts` で中継の出力名を `.mjs` に固定する
- Vite+ のテストのファイルキャッシュに、`import.meta.glob` が集めたマイグレーションの一覧が残ることがある。SQL ファイルを追加したあとに一覧が更新されなければ、`vp test --clearCache` を実行してからテストを流す
- Vite+ のテストは、`it.each` の題名の `$<列名>` に日本語が続くと、その日本語までを列名として読み、`undefined` と出す。`$label` の直後には空白か括弧を置く。`-t` に合うテストが 1 件も無くても終了コードは 0 なので、`-t` で選んだテストが走ったことを件数で確かめる
- シェルに `NODE_ENV=production` があると、`vp test` は React の本番用の版を読む。部品のテストは `React.act is not a function` で軒並み落ちる。ランナーは AI に渡す環境変数からこの変数を外す (`features/operations.md`「起動」)。ほかのシェルでは `env -u NODE_ENV CI=1 vp test --run` のように外して流す
- worktree (`.claude/worktrees/` の下) で `vp` を呼ぶと、PATH の順によっては元のチェックアウトの `node_modules/.bin/vp` が動く。その `vp` では、fast-check の property テストが `Vitest failed to find the current suite` で落ちる。ランナーは AI に渡す PATH からアプリの `node_modules/.bin` を外す (`features/operations.md`「起動」)。ほかのシェルでは `./node_modules/.bin/vp` を指定して流す
- `http://macstudio:<port>` と `http://macstudio.local:<port>` は安全なオリジンではない。Service Worker、通知の許可、Web Push の購読、クリップボードの読み取り (Clipboard API の `read`) は使えない。使えるかは実行時に判定し、使えないときは通知の購読を試みない (PoC `web-push-tailscale`)。クリップボードの扱いは `features/conversation.md`「貼り付けた画像」に従う
- Playwright の `Desktop Chrome` は `navigator.userAgentData.platform` を `Windows` にする。macOS かどうかは `navigator.platform` で判定する。画像の貼り付けを確かめる E2E では、実行する OS の貼り付けキーを `ControlOrMeta+v` で指定する
- Playwright のテスト内で作る別のブラウザコンテキストは、テストの端末設定を継ぐ。スマホのテストから PC の画面を開くときは、`Desktop Chrome` の端末設定を指定する。
- Chromium では右クリックで文字を選ぶことがある。会話のボタンで単語を選んで Vim のビジュアルモードに入らないよう、ボタン内だけ `selectstart` を取り消す
- Chromium では、フォーカスのあるボタンに `disabled` を付けるとフォーカスが外れる。保存中もフォーカスを保つボタンには `aria-disabled` を付け、クリックとキーの処理でも操作を止める
- Chromium では、ラベルの文字を押すと、チェックボックスにフォーカスが移る前に元のボタンからフォーカスが外れる。編集中の範囲を `tabIndex={-1}` でフォーカスできるようにし、範囲外へ移ったときだけ編集を中止する
- Chromium は、スクロールバーの見た目を指定しない要素では、macOS で必要なときだけ重ねて出すスクロールバーを使う。常に出してレイアウトの幅を取らせるには `::-webkit-scrollbar` で見た目を指定し、同じ要素に `scrollbar-width` も `scrollbar-color` も指定しない (どちらかを指定すると `::-webkit-scrollbar` が無視される)。Playwright のヘッドレスの Chromium は `--hide-scrollbars` で起動するので、スクロールバーの高さを確かめる E2E は `launchOptions` の `ignoreDefaultArgs` でこの引数を外す。スクロールバーを隠すには、すべての要素に `::-webkit-scrollbar { display: none }` を当て、画像の並びの要素だけ `display: block` を戻す。`*` に `scrollbar-width: none` を当てると、画像の並びの `::-webkit-scrollbar` も無視され、横のスクロールバーを出せなくなる (2026-12-28 に Chromium で確かめた)。右のウィンドウのスレッドの見出しの質問の画像の並びは `scrollbar-width: thin` を指定しているので、この指定の対象外で細いスクロールバーが出る (`features/buffer-ui.md`「見た目の決まり」)
- Chromium では、CSS のコンテナーを入れ子にして外側の幅で行の配置を切り替えると、幅を変えた直後に切り替え前の行の高さが返ることがある。サブエージェントの一覧では右のウィンドウだけをコンテナーにし、見出しと行を同じ幅で切り替える
- Chromium では、`inert` 属性を付けた範囲で `focus()` を呼んでもフォーカスは移らない。所属を確認して `inert` を外したら、ほかの操作が始まっていない場合に限り、元の要素か操作中のウィンドウにフォーカスを戻す
- Chromium は、クリップボードへの書き込みと読み取りが重なると、読み取りを拒む。E2E でクリップボードに入れ直すときは、前の貼り付けの結果が画面に出るのを待ってから書き込む
- `ResizeObserver` は要素の大きさが変わったときだけ知らせる ([仕様](https://www.w3.org/TR/resize-observer/))。行数で切った段落 (`line-clamp`) は、中身が増えても切った高さのままなので知らせが来ない。切られたかを `scrollHeight > clientHeight` で測る部品は、中身が変わるたびに段落の要素を作り直して測り直す (スレッドの見出しの質問。`features/stock-thread.md`「スレッドの表示」)
- Chromium の `scrollWidth` は整数に丸めた値で、文字の幅の端数を切り捨てることがある。`scrollWidth` と同じ幅の箱に文字を入れると、末尾が「…」で切れる。右のファイルツリーの全文の表示は、`scrollWidth` に 1px を足した幅で作る
- スマホでキーボードを開くと、ページのレイアウトの高さは変わらず、画面に見える範囲だけが狭くなることがある。会話とストックでは `window.visualViewport` の `resize` と `scroll` を受けて、見える範囲に入力欄とボタンを収め、補完の一覧の高さを抑える。ページの拡大でも見える範囲は狭くなる。拡大中は表示領域の高さに拡大率を掛け、キーボードで狭くなった分だけを反映する。文字の変換中に入力欄が上下しないよう、拡大中のスクロール量は画面の上端に足さない ([MDN の VisualViewport](https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport))
- ブラウザの `history.back()` と `history.go()` は非同期で、移った結果は後の `popstate` で届く。直後に呼んだ `pushState` と `replaceState` は、戻る前の項目に当たる。スマホの画面では、戻った後の置き換えを `popstate` の受け手の中で行い、戻る操作の直後に履歴を書き換えない。単体テストの偽の履歴は同期で移るので、この順序の誤りを見つけられない (`features/phone.md`「画面と URL」)
- 通知の取り下げは Web Push の仕組みに無い。取り下げ用の push を送り、Service Worker が同じ `tag` の通知を探して閉じる。push を受けて通知を 1 件も出さないと、Chrome が代わりの通知を出すことがある
- Codex の `codex exec` (と、それを包む `@openai/codex-sdk`) は承認の要求をすぐに断り、番の途中に入力を足す口も無い。Codex の会話は `codex app-server` で動かす (PoC `codex-app-server`)
- Codex の app-server は、Git リポジトリで書き込みのできるスレッドを始めると、信頼設定を `~/.codex/config.toml` に書き足す。永続化を避けるには、スレッドの `config` に `projects` から `trust_level: "trusted"` までを入れ子にして渡す。起動引数 (`-c`) と、ドットで連結した JSON のキーでは永続化を防げない (PoC `codex-app-server`)
- `ps` のコマンド行では、引数の区切りと値の空白を区別できない。ランナーは macOS で `KERN_PROCARGS2`、Linux で `/proc/<pid>/cmdline` を読み、記録した PID の引数を確認してから停止する
- Codex の app-server は、名前が `mcp__` で始まる動的なツールの登録を断る。ランナーは動的なツールに `mantra__<name>` の名前を使う (`features/agent.md`「アプリのツール」)
- Codex の動的なツールには、Zod の入力側の JSON Schema を渡す。変換を含むスキーマは、出力側の JSON Schema を生成できない
- Codex の動的なツールはスレッドの作成時に登録し、分岐と再開で引き継ぐ。既存のスレッドを再開するときに動的なツールは追加できない
- ランナーは Codex で会話の実行を開くたびに、計画と履歴のツール、および通常の会話で設計の完了を知らせ、新しい会話を作るツールを MCP サーバー `mantra_timeline` に登録する。定期タスクと改善案のツールも同じサーバーに登録する。アプリの更新前に作ったスレッドでも、再開するとこれらのツールを使える。CLI の履歴から分岐したスレッドでは、ほかのアプリのツールを `mantra_import` に登録する (`features/agent.md`「アプリのツール」)
- Codex app-server 0.172.0 は、保存したスレッドを読み直すときに、`thread/resume` の応答より先にスレッドの知らせを配信できる。ランナーは子の起動を知らせた親の ID と、子の ID を保持する。応答で会話のスレッドと一致した親の子を、端末の停止対象に加える ([Codex の実装](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server/src/request_processors/thread_processor.rs#L4593-L4612))。
- Codex のサブエージェントのスレッドの知らせが、会話の app-server の接続に届くかは分からない。サブエージェントの表示と停止は、会話のスレッドの item だけから作り、届いたときだけ番の ID を使う (`features/agent.md`「Codex の出力の写し方」)。サブエージェントのスレッドのトークン数の知らせも、届いたときだけ数える。届かなければ数えず、利用量の画面に Codex のサブエージェントの行が出ない
- Codex app-server 0.177.1 では、親の `thread/turns/list` に子の起動を示す `collabAgentToolCall` が残らないことがある。起動の確認には `subAgentActivity` の子の ID を使い、`thread/read` で役割と応答を確かめる (PoC `codex-harness-runtime-dir`)
- Codex のサブエージェントのスレッドの知らせが、会話の app-server の接続に届くかは分からない。サブエージェントの表示と停止は、会話のスレッドの item だけから作り、届いたときだけ番の ID を使う (`features/agent.md`「Codex の出力の写し方」)
- Codex の `project_doc_max_bytes` はプロジェクトの指示文の量を制限する。題名の要約では、最後のユーザーメッセージの本文を資料として指定する
- Codex の会話から作業中に分岐すると、実行途中のツールの呼び出しがどう写るかは分からない (FEASIBILITY.md「PoC 結果 > codex-app-server」)
- Codex の app-server では、動的なツール (`dynamicTools`)、スレッドの途中からの分岐、バックグラウンドの端末の一覧と停止は実験扱いである。`initialize` で `experimentalApi` を宣言しないと断られる。選択式の質問 (`item/tool/requestUserInput`) は開発中の機能で、設定で有効にする。互換を約束する記述は無いので、`@openai/codex` の版を固定し、上げるときは手元の Codex CLI で確かめる (`features/runtime.md`「外界を使うテスト」)
- Node.js の `readline` は入力ストリームの `error` を再び送る。子プロセスの出力を読むときは、ストリームと `readline` の両方でエラーを受け、終了処理を一度だけ行う
- Codex の停止 (`turn/interrupt`) は番を止めるが、実行中のコマンドのプロセスはバックグラウンドの端末として残る。停止では、残った端末も止める (PoC `codex-app-server`)
- Agent SDK の停止は、入力を流れとして渡した実行でだけ使える。バックグラウンドへ移ったコマンドは停止では止まらず、終わると AI の番が自動で始まる。停止の操作では、動いているバックグラウンドのタスクも止める (PoC `agent-sdk-interrupt`)
- Claude Agent SDK 0.3.332 では、`stopTask(taskId)` は公開の型定義にあり、止めたタスクの `task_notification` (`status` が `stopped`) を流すと型定義にある。実機のセッションでは、止めると `background_tasks_changed` が届いて止めたタスクが集合から外れた。停止の通知はその場ではモデルに渡さず (キューに残り、次の番が始まるまで届かない)、SDK は次の番も始めなかった。ランナーは止めたあとに、会話の AI へ知らせるアプリからの発言を送る (`features/background-commands.md`「コマンドを止めたあとの AI への知らせ」)。`getTaskOutput(taskId)` は実行時のオブジェクトにあり、公開の型定義に無い。ランナーは `getTaskOutput` を実行時に確かめて呼び、無いか形が違うときは失敗を返す。`getTaskOutput` の実機のセッションでの挙動は実装の最初に確かめる
- Agent SDK 0.3.332 の options の `perTaskStopAffordance` を宣言すると、`interrupt()` はバックグラウンドのサブエージェントとワークフローを止めなくなる。ランナーはこれを渡さず、Space x の停止 (`interrupt()`) でバックグラウンドのタスクもすべて止める既存の動きを保つ。コマンドを 1 件止める操作は `stopTask(taskId)` を直接呼ぶ (`features/background-commands.md`)。SDK の `perTaskStopAffordance` の説明は `stop_task` を背景のタスクを 1 件止める操作とする。`task_started` は前景のタスクでも届く (`is_backgrounded` が偽) ので、ランナーは `background_tasks_changed` の集合のタスクにだけ `stopTask` を呼び、前景のツールは `Query.interrupt()` で止める (`features/runtime.md`「停止で止めるタスク」)
- Agent SDK は、既定ではサブエージェントのツールの実行と結果だけを流し、発言 (最後の報告の文を含む) を流さない。実行に `forwardSubagentText: true` を渡すと発言も流れる。書きかけの文 (`stream_event`) は、この設定でも流れない。アプリから会話の AI を通さずにサブエージェントへ文を送る口は無い (PoC `agent-sdk-subagent`)
- Claude Agent SDK の子の `assistant.message.usage` は発言の開始時点の値を含み、`task_notification.usage.total_tokens` は最後の呼び出しの値だった。終了直後は SDK の履歴に最後の発言がまだ無い場合もある。子の利用量は保存後の履歴から確定し、取得できない回は集計から外す (`features/runtime.md`「サブエージェントの記録」、FEASIBILITY.md「Claude Agent SDK の Ollama Cloud 用の接続設定」)
- 作業中に優先度を付けずに送った指示は、実行中のツールが終わった時点で同じ番に入る。届く前の指示は、ランナーが保持し、番の終わりを受けてから 1 通につないで送る
- Claude Agent SDK で会話を再開しても、許可の設定・使えるツール・アプリのツールは戻らない。実行を開くたび (会話の開始と、止まった会話の再開) に、プロジェクトのその時点の設定から組み立てて渡す。動いている実行には、開いたときの設定が効き続ける
- 再開のあとの作業ディレクトリは、渡したディレクトリになる。Agent SDK が返す会話の情報の作業ディレクトリは最初のままなので、いまの作業ディレクトリは `conversations.cwd` で持つ
- 同じ会話を、同時に 2 つのプロセスで再開しない。画面のサーバーやランナーを強制終了すると、Claude Code の子プロセスが残って作業を続ける
- Unix ドメインソケットは、待ち受け中でもファイルを削除できる。ランナーは `<ソケットのパス>.lock` の排他のロックで、残ったファイルの確認・削除・待ち受けの確保を直列にする。ロックは確保後に外し、復旧処理の前にほかのランナーの起動を拒む。
- Agent SDK の `plugins` で渡したプラグインは、端末用に入れたプラグインと同じ名前なら、渡した方だけが読み込まれる。`settings` の `enabledPlugins` で 1 つのキーを `false` にすると、そのプラグインは読み込まれない。読み込んだプラグインは、`init` の `plugins` にパスと `plugin.json` の `version` が並び、読み込めなかったものは `plugin_errors` に出る。`enabledPlugins` で同じ名前のキーを止めても、`plugins` で渡したプラグインは読み込まれる (Agent SDK 0.3.332。FEASIBILITY.md「PoC 結果 > agent-sdk-harness-plugin」、`features/harness.md`「実行に渡すもの」)
- Agent SDK は、`init` (`system` の `init`) を実行の始めだけでなく番ごとに流す。`init` から決める番の値 (モデルと fast mode) は番ごとに決め直し、`init` を受けずに終わった番へ前の番の値を持ち越さない (FEASIBILITY.md「PoC 結果 > agent-sdk-conversation」)
- Claude Code の CLI は、最初のユーザーメッセージを受け取るまで `system/init` を出さない。再開したセッションでも同じである (Agent SDK 0.3.332。`features/runtime.md`「Agent SDK を包む Port」の外部の契約)
- Claude Agent SDK 0.3.332 は、MCP の `tools/call` で `arguments` を省くと、空のオブジェクトを受け付けるツールでも入力エラーを返す。履歴ツールでは SDK が検査する前に、省略時だけ `{}` を補って引数を検査する。入力に誤りがあれば、最初の誤りの直し方だけを日本語で返す。
- Agent SDK のアプリのツールに入力の形 (zod の shape) を渡すと、最上位に余分なキーを付けた呼び出しを断らず、そのキーを除いてハンドラに渡す。会話の記録には除く前の入力が残るので、記録を読み直す処理とツールの判定が食い違う。アプリのツールは、最上位も余分なキーを断る形 (`z.strictObject`) で登録する (Agent SDK 0.3.332。`features/recap.md`「エッジケースの決定」2)
- Claude Code の会話の記録は、既定で 30 日後に消える。会話の実行と改善案の AI のセッションには SDK の `settings: { cleanupPeriodDays: 36500 }` を渡し、保存期間を 36,500 日にする。ユーザーの設定ファイルは書き換えない。`0` は無効なので使わない (PoC `session-retention`)
- 作業中の会話から分岐すると、実行途中のツールの呼び出しが「中断され結果不明」として分岐した側に写る (PoC `agent-sdk-thread`)
- 利用枠切れは、利用枠の状態を知らせるイベントの「上限に達した」で判定する。Codex では、番の失敗の種類 (`usageLimitExceeded`) から同じイベントを作って判定する (`features/agent.md`「利用枠」)。発言に付くエラーの種類だけでは判定しない (クレジット不足にも同じ種類が付く)。超過分の利用が許可されているときは利用枠切れと扱わない。クレジットの購入が要る場合は、時刻を待っても戻らないので自動では再開しない。戻る時刻は秒単位で、省略されることがある。無いときは 15 分ごとに再開を試みる (PoC `usage-limit-detect`)
- 上限に達したときのイベントの実物は、まだ観測していない。実装の初期にログへ残し、上の判定を実物で確かめる
- Claude Code のデフォルト接続では、利用枠のイベントが届くのは使用率が閾値を超えたときだけである。Agent SDK の実験的な問い合わせも使い、失敗しても会話は続ける (PoC `status-line-sources`)
- Ollama Cloud のモデルの上限と契約の月枠は、ランナーがそれぞれモデル情報と残高から取得する。金額は保存も配信もしない。接続先ごとの計算と失敗時の扱いは `features/status-line.md`「コンテキストの計算」「利用枠の取り方」に従う
- Fireworks の Nexus のプランの利用量は、公開の API リファレンスに無い `nexusPlanUsage` から取得する。アカウントとユーザーは `verifyApiKey` とユーザーの一覧で解決する。失敗時の扱いは `features/status-line.md`「Fireworks」に従い、値が一度も取れなければ利用枠を出さない
- ブラウザと Node.js の `setTimeout` は、2^31-1 ms (約 24.8 日) を超える待ちを渡すと、すぐに起きる。遠い時刻を待つタイマーは、待ちを 2^31-1 ms で切り、起きたら残りの待ちで仕掛け直す ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Window/setTimeout#maximum_delay_value)、[Node.js](https://nodejs.org/api/timers.html#settimeoutcallback-delay-args))
- React の StrictMode は、開発時に Effect の生成と破棄を追加で繰り返す。入力欄を閉じて本文を返す処理は、終了操作・画面移動・欄の差し替えで行う。エディターの破棄は、入力欄の終了として扱わない ([React 公式ドキュメント](https://react.dev/reference/react/StrictMode#fixing-bugs-found-by-re-running-effects-in-development))
- SWR では、キャッシュを提供する部品を外した後に、そのキャッシュの `mutate` を呼ぶと例外が起きる。ワークスペースを切り替えた後に元の設定の応答が届いたら、キャッシュを更新せずに捨てる
- SWR 2.5.1 の `mutate` で再取得したデータをキャッシュに入れると、内容が同じでも次の描画でオブジェクトの参照が変わることがある。定期タスクの詳細では、前回と今回の取得内容を比べて編集の競合を判定する
- SWR は同じキーへの再訪で、前に取得した画面を先に出してから読み直す。既定では、2 秒以内の再訪で読み直しも省く。開いた時点の状態で会話の位置を決める画面は、開くたびに再取得し、その初回取得の成功後に一度だけ位置を決める。開き直しで初めの形に戻す表示の状態 (ツールの結果の開閉など) は、画面を読み込む関数でも、その状態を表示する部品の描画の中でも戻さない。画面を離れるとき (右のウィンドウでは、表示がほかに替わったとき) に戻す ([SWR 公式ドキュメント](https://swr.vercel.app/docs/api#options))
- SWR 2.5.1 で同じキーの要求が重なると、新しい要求が成功した後でも古い要求の失敗が `error` に残る。スマホの画面では、キーごとに最後に始めた要求の失敗だけを知らせる。`keepPreviousData` でキーをまたいで引き継げるのはデータだけなので、同じ担当の詳細を表示し続ける間は取得失敗も画面で保持する
- SWR 2.5.1 は、キャッシュエージェントを作った `SWRConfig` が外れると、更新に必要な管理情報を破棄する。設定画面を離れたあとに届く保存や配信の結果を反映するため、プロジェクトの設定にはアプリ全体のキャッシュエージェントを使う。設定画面の読み込みとモデル一覧のキャッシュは、開くたびに作る ([SWR の公式ドキュメント](https://swr.vercel.app/ja/docs/advanced/cache))
- SWR は既定で、ウィンドウにフォーカスが戻ったときにも画面を読み直す (`revalidateOnFocus`)。読み直すと、画面を読み込む関数が作り直したストアと props が、表示中の同じ部品に渡る。画面を離れていなくても、部品の ref の callback の後片付けと付け直しが走る。画面を離れたときの処理は、画面を離れると知らされたときだけ後片付けで行う。画面を読み込んだ時点の値を写して渡すと、キャッシュから描くときに古い値を使う。覚えておく値は、読む関数で渡す ([SWR 公式ドキュメント](https://swr.vercel.app/docs/api#options))
- SWR 2.5.1 の既定のフォーカスの検知は、受け取ったイベントを `setTimeout` の待ち時間の引数に渡す。jsdom のテストで `window` に `focus` を送ると、Node が `TimeoutNaNWarning` を出す。テストでフォーカスによる読み直しを起こすときは、`SWRConfig` に `initFocus` を渡し、受け取った関数を呼ぶ
- `@lezer/markdown` は `</details>` の次に空行がないと、続く本文も HTML ブロックに含める。原文からリンクを探すときは、解析用の文で折りたたみの開始行・見出し行・終了行をそれぞれ同じ長さの空白に置き換える。これで原文の行と桁を保てる (`features/markdown-fold.md`「折りたたむ範囲の判定」)
- `@lezer/markdown` の GitHub Flavored Markdown (GFM) 拡張は、`www.example.com/p。![図](a.png)` の画像まで 1 つの URL として読む。Web リンクを開ける画面では、自動リンクの判定より先に原文で URL の範囲を決める。強調と取り消し線の記号は、自動リンクを無効にした構文木で対を確かめる。URL の範囲を反映した構文木を本文の装飾と画像の一覧で共有する (`features/files.md`「Web リンクを開く」)
- PC のバッファと部品のウィンドウの Markdown の見出しの太さは GitHub と同じ 600 を指定する。このアプリの Zen Kaku Gothic New は 400・500・700 のウェイトだけを持つので、画面では 700 のウェイトで描かれる (`features/files.md`「見出しとコードの見た目」)
- PC のバッファと部品のウィンドウの Markdown の絵文字のショートコードの名前の一覧は、gemoji の aliases を同梱する。GitHub の一覧が変わっても、同梱した一覧を更新するまで変わらない (`features/files.md`「絵文字のショートコード」)
- PC のバッファと部品のウィンドウの Markdown の文字参照の名前は、ブラウザの HTML の解釈で文字にする。名前の一覧をアプリに持たない。テストの jsdom も同じ解釈を使う (`features/files.md`「HTML と文字参照」)
- PC のバッファの Markdown のブロックの間の余白は、行の間の block widget で入れる。空行の行は高さ 0 にし、選択がかかる行だけ通常の高さにする。カーソルを置いても高さ 0 のままである (`features/files.md`「ブロックの間の余白」)
- GitHub の見出しにマウスを重ねると出るアンカーリンクは描かない。このアプリの Markdown の表示には、見出しへのリンクを作る機能が無い (`features/files.md`「見出しとコードの見た目」)
- CodeMirror のエディターの状態は、開くときに 1 度だけ作る。追記と行の書き換えは transaction の dispatch で行い、状態を作り直さない。読み取り専用は、追記用の印が付いた transaction だけを通す形で作る (PoC `codemirror-vim-buffer`)
- CodeMirror は文書に取り付けたテーマの CSS を保持する。静的なテーマは、種類ごとに同じ拡張を再利用する
- CodeMirror の更新中は、表示位置などのレイアウトを読み取れない。Vim のイベントに反応して表示位置を読む処理は、更新が終わってから呼ぶ
- CodeMirror のエディターを広げて折り返しが減ると、末尾の近くを見ていた場合に先頭の行が上へずれる。ブラウザが `scrollTop` を新しい上限に詰め、CodeMirror がそこから先頭より上の行の縮みの分をさらに引くためである。幅を変える前に `EditorView.scrollSnapshot()` で位置を取り、新しい幅を DOM に当ててから、その効果を dispatch して戻す
- macOS の CodeMirror では Ctrl+v で 1 ページ下へ移動する。CodeMirror Vim の Replace では、未割り当ての Ctrl+v や Cmd+V でカーソル位置の文字が v に置き換わる。入力欄では、割り当てを調べた後にこれらのキーをブラウザに渡し、移動と上書きを防ぐ (`features/buffer-ui.md`「入力欄」)
- CodeMirror は空文字を貼ると選択範囲を消す。CodeMirror Vim は文字が届かなくても Insert に入る。入力欄では、画像を添えたときや貼れる内容がないときに、貼り付けのイベントをどちらにも渡さない
- CodeMirror Vim は矩形の各行に同じ桁を使う。入力欄では、編集前の本文と選択範囲から各行の左右の端を求める。文字選択と矩形選択では、`y` でコピーするときも `d` で消すときもサロゲートペア全体を含める。追記・貼り付け・反復にも同じ計算を使う
- CodeMirror Vim は文字選択の `A` や文字を後ろに貼る `p` と `]p` で、桁を UTF-16 の 1 単位だけ進める。Normal や Visual でのブラウザからの貼り付けでも同じことが起きる。入力欄では、挿入位置がサロゲートペアの途中に来たら、そのペアの直後に移す
- CodeMirror Vim は回数を指定するとレジスタ全体を繰り返し、選択範囲に矩形を貼るときは文字列の長さを行数に使う。入力欄では、選んだ文字でレジスタが上書きされる前に元の内容を行に分ける。各行を横に繰り返し、足りない行だけを末尾に足す。複数行の文字選択や行選択では、貼り付ける各行が元の行に対応するように、選択範囲内の改行を必要な分だけ残す。補正はその入力欄の貼り付け操作の中だけで行う
- CodeMirror Vim は矩形の `A` を `.` で繰り返すときに幅を使わず、下から選んだ矩形の行数を負の値から求める。入力欄では始点と終点の行番号の差の絶対値に 1 を足し、残りの行数を上限とする。`A` は今の桁から元の幅だけ右に、`I`・`c`・`s` は左端に書く
- CodeMirror Vim は複数のカーソルに別々の文字を貼っても、反復用に先頭の分しか記録しない。入力欄では矩形の各行に挿入した内容を覚え、反復前に求めた各行の範囲にまとめて書き込む。これで、途中に改行が入っても次の行の挿入先がずれない
- CodeMirror Vim で語を補完すると、置き換えた範囲の途中にあるブックマークが消える。入力欄では矩形の各行で挿入前後の文を比べ、共通する先頭の文字を二重に入れない。挿入位置の直前にあった語と、補完でその語の末尾から何文字を置き換えたかを別々に覚える。`.` で繰り返すときは、末尾に足すだけの補完でも元の語が異なる行は変えない。例えば `@order` を `@src/order.ts` に補完すると、反復先でも `@order` の行だけで `order` を `src/order.ts` に置き換える。語を終える候補では、空白の位置と削除の有無も記録し、反復先の空白に合わせて追記の位置を決める
- CodeMirror Vim はカーソルの数だけ変更が届くと見込んで、2 件目からの記録を省く。矩形の一部だけで補完すると、次の入力も記録から抜ける。入力欄では、変更をまとめて受け取るたびに記録の省略を終える
- CodeMirror Vim の検索欄からフォーカスを移すと、少し遅れて検索欄が閉じ、本文にフォーカスが戻る。会話の本文からサブエージェントの一覧へ移るときは、先に検索欄に Esc を送って閉じる
- CodeMirror Vim は、文字単位の選択端が行末の文字にあると、その文字の右にカーソルを描くことがある。読み取り専用バッファでは、Vim が持つ文字の位置にカーソルを描く
- CodeMirror Vim の単語移動は、絵文字や結合文字の途中を単語の境界として扱うことがある。読み取り専用バッファでは表示文字ごとに単語を判定し、単語の先頭と末尾にある表示文字の先頭の桁へ移る。通常の移動、文字選択、`y` に続く単語移動では、閉じた中身と折りたたみのタグを飛ばす。コピーには両端の間の原文を使う
- CodeMirror Vim の上下の移動は、直前の移動が上下の移動・`$`・`|`・スクロールのときだけ前の横の位置を使い、ほかの移動の後は今の桁を取り直す。読み取り専用バッファで上下の移動を自前で定義するときも、直前の移動を同じ条件で判定する。判定しないと、`$` の後の `j` が行の最後の文字へ移らない
- CodeMirror Vim の `noremap` にキー列をまとめて渡すと、アプリが定義した移動を使えず、複数の操作に対して `cursorActivity` が最後に 1 回しか届かない。読み取り専用バッファでは、割り当てたキーを 1 つずつ直接入力と同じ移動の判定に通す。別の割り当ては展開しない。検索語やコマンドは途中の文字を移動と誤らないように、確定か取り消しまでをまとめて Vim に渡す
- CodeMirror Vim は `y` に続くキーを待つ間も `vim-keypress` を通知する。`vim-command-done` はコピーの実行前に届く。同じ操作の `cursorActivity` で無名レジスタの配列が入れ替わったときに、コピーした文字をクリップボードに書く。検索欄の Enter でコピーが完了するときは、Vim の操作の外でレジスタが変わるため、検索欄が Enter を処理した直後に確かめる
- CodeMirror Vim は、絵文字を 1 文字選ぶときと `y` でコピーするときに選択の末尾をそれぞれ 1 単位進め、次の文字までコピーすることがある。読み取り専用バッファの文字選択では、Vim の両端をそれぞれの表示文字の先頭にそろえる。CodeMirror の選択範囲は最後の表示文字の直後までとする
- CodeMirror Vim は、Vim の操作の外で置かれた選択を、主の範囲だけから自分の選択に写し直す。ビジュアルモードの選択を外から置くと、矩形の範囲の始まりの行が失われ、次の上下の移動で範囲が崩れる。ビジュアルモードの選択を動かすときは、Vim の motion を定義して実行し、範囲を Vim に作らせる
- CodeMirror Vim は、プログラムから渡したキーを、利用者が打ちかけたキー (回数や `f` など) の続きとして読む。続けたキーがどの割り当てにも当たらなければ、motion は実行されず、打ちかけのキーも消える。motion を渡す前に Vim の入力の状態 (`inputState`・`status`・`expectLiteralNext`) を空のものに替え、実行の後に元へ戻す
- CodeMirror Vim は、Vim の操作でカーソルが動くと、カーソルが見える位置まで表示を動かす。利用者の移動ではない motion (行を置き換えた後に矩形を作り直すなど) では、表示を動かす処理を止めて実行する。`EditorView.scrollSnapshot()` で取った位置は、文書の全体を 1 つの変更で替える置き換えをまたぐと保てないので、表示を戻す方法には使わない
- CodeMirror は、文書の変更をまたいで、表示の先頭の位置を変更に合わせて写す。表示の先頭が複数の行を替える 1 つの変更の中にあると、位置はその変更の始まりへ写る。文書の全体を 1 つの変更で替えると、表示は文書の先頭へ戻る。表示の先頭の行を 1 行の変更で書き換えても、先頭より上の行を消しても、表示は動かない。表示の先頭の行を消すと、その前の行が先頭になる。表示の先頭より上に行を足すと、`scrollTop` が変わらないので、先頭に見える行が足した行の高さの分だけ前の行になる。行を全体で置き換えるときは、文字の変わった行だけを変更にし、組にできる行は 1 行ずつの変更にする (`features/buffer-ui.md`「追記と行の書き換え」)
- Chromium の標準の選択表示は、複数行を選ぶと改行の右にも色が付く。読み取り専用バッファの文字単位の選択では、CodeMirror の装飾で選んだ文字の背景を塗る
- jsdom では、本文を置き換える dispatch をまだ受けていない CodeMirror のエディターの外に要素を足すと、`selectionchange` を受けたエディターのカーソルが先頭に移る。Chromium では移らない。カーソルの位置を確かめる単体テストは、本文を dispatch で置き換えた後の位置を見る
- CodeMirror は、ウィジェットの前後に `img` の要素 (`cm-widgetBuffer`) を置く。単体テストでエディターの中の画像を探すときは、`img[src]` か画像の部品のクラスで絞る
- jsdom では、CodeMirror が文書の先頭の一部の行しか描かず、それより後ろの行とそのウィジェットの要素は作られない。単体テストでウィジェットの要素を探すときは、その要素を文書の先頭の近くに置く。描かれない範囲で要素が無いことを確かめても、テストの対象の処理を外したまま通る
- jsdom では、`img` の `referrerPolicy` に代入しても `referrerpolicy` の属性が付かない。リファラーを送らない指定は `setAttribute("referrerpolicy", "no-referrer")` で付け、テストは属性を見る
- jsdom には `ResizeObserver` が無く、ルートの要素の `getComputedStyle` の `fontSize` は `medium` を返す。単体テストでは `src/test/setup.ts` が何もしない `ResizeObserver` を置く。px から rem に直すときは、数として読めない文字の大きさを 16px とする
- jsdom では、バッファのウィンドウで `j` を押すと、カーソルが次の行ではなく末尾の行まで動く。単体テストでバッファのカーソルの移動を確かめるときは、`G` や `<数>G` のように、行き先が行の番号で決まるキーを使う
- jsdom で `fireEvent.mouseDown` の `detail` を省くと、値が 0 になり、CodeMirror は行全体を選ぶ。クリックを再現するテストでは、1 回目に 1、ダブルクリックの 2 回目に 2 を指定する
- CodeMirror はカーソルが動くと、装飾を作り直した範囲の要素を入れ替える。ボタンを押した時点でカーソルを動かすと、離したときに元のボタンに `click` が届かない。ボタン上では `mousedown` による選択を止め、クリックが成立してからカーソルを移す。単体テストでは、装飾を作り直した後にイベントを送るたびに要素を取り直す
- CodeMirror は本文の要素で `mousedown` を受け、選択の外が押されたときは、押した位置へカーソルを動かす transaction をその場で dispatch する。エディターの外枠がバブルの段で `mousedown` を受ける時点では、カーソルはすでに動いている。押す前の表示 (カーソルの下のリンクを原文で出すか) を覚える処理は、外枠の capture の段で行う (`features/files.md`「カーソルの下のリンク」)
- CodeMirror Vim は `0m` や `2k` の先頭の数字を回数として読み、`:` で始まる複数打を Ex コマンドと解釈する。`Vim.unmap(":x", "normal")` は `Mode not supported for ex mappings` の例外を投げる。アプリで照合した後は、専用のキー名で割り当て、実行、解除を行う
- CodeMirror Vim は、途中まで合う追加キーより、最後まで合う組み込みキーを先に使う。設定したプレフィックス (既定は Space) と `Ctrl+w` は先頭で受け止め、キー列が完成してから Vim に渡す。`f` / `t` などが次の文字を待つ間は、その文字を Vim に直接渡す
- `src/front/main.tsx` で PC とスマホの組み立てを動的 import (`import()`) に分けると、`vp dev` で開いた直後のキー入力が届かないことがある。PC の E2E では、一覧が出てすぐの `Space n` で会話を始めるモーダルが開かずに落ちる。組み立ては静的に import し、端末の判定の後に一方の関数だけを呼ぶ (`features/phone.md`「実装の配置」)
- 同じ worktree で `vp build` と `vp dev` を並行すると、最適化した依存の URL が古くなり、画面の読み込みが 504 になることがある。順に実行し、発生時は `vp dev --force` で再起動する
- 同じ置き場所で `vp run prod` を二重に起動すると、2 つ目の起動の `vp build` が `.mantra-prod/dist` を作り直し、1 つ目が配信しているファイルを入れ替える。二重に起動しない (`features/operations.md`「起動」)
- `vp dev` では、Hono の WebSocket の部品が使えない。WebSocket は `ws` の受け口を 1 つ作り、開発と本番の両方から同じものを呼ぶ (PoC `vite-plus-node-stack`)
- `vp dev` のデータベースの接続・配信・WebSocket の受け口は、プロセスに 1 つのモジュールで持つ。HTTP ハンドラだけの HMR では、既存の接続と端末を保つ。`src/server/runtime.ts` やその依存を変更したときは、開発サーバーを再起動する。モジュールの再評価で接続の状態が失われるためである
- Vite+ は SSR のモジュールローダーを閉じたあとに `closeServer` を呼ぶ。起動時に WebSocket の受け口と共有した端末の管理先を閉じ、ジョブの終了を待つ。`SIGINT` でも開発サーバーの終了処理を呼ぶ
- Chromium では、接続中の WebSocket を閉じると警告が出る。表示先を切り替えた時点で接続中なら、接続した直後に購読せずに閉じる
- ブラウザの WebSocket API は、制御フレームの Ping/Pong を公開しない。死活確認は `app` の `ping` メッセージで行う。形と間隔は `features/runtime.md`「配信」に従う (WHATWG WebSockets「Ping and Pong frames」)
- SQLite の複合主キーに含まれる列の名前だけを変えるときは、`ALTER TABLE … RENAME COLUMN` を使う。Drizzle Kit 0.31.11 が生成する SQL は、表を作り直す際に元の表から新しい列名で値を読もうとして失敗することがある
- SQLite の `PRAGMA journal_mode = WAL` はファイルに残るが、`busy_timeout` と `foreign_keys` は接続ごとの設定である。`journal_mode` と `foreign_keys` はトランザクションの中では変えられない。接続を開いた直後に 3 つとも設定する
- ロックファイルの PID を読んでから削除する間には、別のプロセスが同じパスを取得できる。読み直すだけではこの競合を防げない。ファイルの作成・確認・削除を OS の排他の中で行う手順は `features/operations.md`「データベースのロック」に従う
- Node.js の ECDH で得た P-256 の秘密鍵が 32 バイトより短いときは、先頭をゼロで埋める。VAPID の鍵は 32 バイトで保存する
- Vite+ の `vp` は、自分の Node.js と pnpm の置き場所も `XDG_DATA_HOME` などから決める。テストと E2E が一時の XDG の環境変数で `vp` を起動するときは、`VP_DATA_DIR`・`VP_BIN_DIR`・`VP_CACHE_DIR` を起動元の値に固定する。固定しないと、`vp` が一時ディレクトリに Node.js と pnpm を入れ直し、起動が 10 秒ほど遅れる ([Vite+ の公式ドキュメント](https://viteplus.dev/guide/global-cli))
- macOS の `fs.watch` は、ディレクトリの変更を FSEvents の通知で受ける ([Node.js の公式ドキュメント](https://nodejs.org/api/fs.html#availability))。負荷が高いと、通知が数秒遅れるか届かない。開発用ランナーは `src/runner/dev-watch.ts` で 200 ms ごとにファイルを走査する。補完の zsh は、起動の印と依頼ごとの結果をファイルに書く。画面のサーバーは、`fs.watch` を使わず、15 ms ごとにそのファイルの有無を確かめる
- Vite+ の `vp` は、自分の環境を用意し終えた印を `$XDG_STATE_HOME/vite-plus/self-setup/` に置く。テストが一時の `XDG_STATE_HOME` で `vp` を起動すると、印が無いので、起動のたびに環境を用意し直す (`Preparing vite-plus environment`。共有の `VP_BIN_DIR` のシムを作り直し、シェルのプロファイルへの書き込みを試みる)。`VP_DATA_DIR`・`VP_BIN_DIR`・`VP_CACHE_DIR` を固定しても (上の項目)、この印の置き場所は変わらない。用意し直しが同時に走ると、シムの作成がぶつかり `File exists (os error 17)` で失敗する。`src/runner/dev.test.ts` だけを 6 本同時に流すのを 3 回繰り返すと、`vp run dev:runner` で起動する形では 18 本中 15 本が落ち、`node src/runner/dev.mjs` を直接起動する形では 0 本だった (2026-12-04)。確かめた版は、グローバルの `vp` が v1.0.0、プロジェクトの vite-plus が v1.3.0 である。`vp test` で流すテストは、確かめる振る舞いが `vp` の起動そのものでない限り、`vp` を子のプロセスとして起動しない。`vp dev` を起動する `src/server/dev-startup.test.ts` と、E2E の `e2e/start-server.sh` には、この衝突のおそれが残る
- `node-pty` は、導入のあとに補助の実行ファイルへ実行権限を付けないと動かない。`postinstall` で付ける
- `node-pty` の終了操作は、擬似端末で直接起動したプロセスだけを止める。監視役が生きている間に、macOS では制御端末、Linux ではセッションでジョブの所属を確認して止める
- Linux のファイルシステムは、削除したディレクトリの inode 番号を再利用できる。端末が動く間は作業ディレクトリのファイル記述子を開いたままにし、同じパスに作り直したディレクトリと区別する
- 端末の作業ディレクトリに入るには、検索権限が要る。macOS では `O_SEARCH` でファイル記述子を取得する。Linux では検索権限を確かめてから `O_PATH` で取得する
- zsh は `RCS` を無効にすると後続の起動ファイルを読まない。補完の zsh は、利用者の `.zshenv` を読ませたあとにサーバーが初期化のコマンドを送って補完ウィジェットを登録するので、`.zshenv` が `RCS` を無効にしても登録できる
- macOS の擬似端末が行単位で入力を受け取る間は、編集キーの意味が変わったり、長い行の末尾が欠けたりする。補完の zsh に補完ウィジェットを起動するキーを送るときは、`stty -a` で行単位の入力の解除 (`-icanon`) を確かめてから送る
- xterm.js はモード設定の制御列 (CSI) で先頭から 32 個までの主パラメータを読む。コマンド行の `:!` と `:r!` の出力も同じ範囲で代替バッファへの切り替えを判定する。途中のベルやコロン以降の副パラメータはモード番号に含めない
- xterm.js が送る制御列は端末のモードによって変わる。たとえば ↑ は通常の `ESC [ A` からアプリケーションカーソルモードの `ESC O A` に変わる。複数打の途中では、`onData` で受け取った列を保留する
- xterm.js の装飾 (`registerDecoration`) は、代替バッファ (vim・less などの全画面のプログラムが使う画面) のあいだは作れない。ターミナルの Normal モードのカーソルは、端末の上に重ねた要素で描く (`features/buffer-ui.md`「ターミナルの Normal モード」)
- xterm.js の印 (`registerMarker`) は、ブラウザ版では代替バッファでも作れ、画面がスクロールすると上へ動いて消える。`@xterm/headless` は代替バッファでは印を作らない。ターミナルの Normal モードは、代替バッファのあいだは印を置かない
- xterm.js の `write` は、解析を後のタスクに回し、書き込みごとにその解析の直後でコールバックを呼ぶ。`write` を呼んだ時点で読んだ行の番号は、先に呼んだ書き込みの解析で古くなる。ターミナルの Normal モードは、消えた行の数をコールバックごとに印から読み直す (`features/worktree-terminal.md`「ターミナルの画面」)
- xterm.js は、端末の行の数が変わったとき、代替バッファに出入りしたとき、プログラムがマウスの報告を切り替えたときに、選択を消す。アプリは選んだ範囲を自分で持ち、消されたら描き直すか選択を抜ける
- 画面のサーバーは `@xterm/headless` と `@xterm/addon-serialize` を Node.js の CommonJS ローダーで読む。端末の出力は非同期に反映される。端末の状態を書き出す前に、それまでの出力が反映されるのを待つ
- Tailscale のローカル API のポートとトークンは、Tailscale の再起動で変わる。起動時に固定せず、認証か接続に失敗したら読み直す (PoC `tailscale-identity`)
- 1 回きりの呼び出し (`features/runtime.md`「Agent SDK を包む Port」) には、題名を必ず渡す。渡さないと、題名を作る別の呼び出しが毎回走る (PoC `summary-ai-cost`)
- Codex の読み取り専用のサンドボックス (`sandbox: "read-only"`) は書き込みを断るが、読み取りの範囲を作業場所に限る指定は無い。改善案の AI のセッションで個人の指示を直すときは、対象のパスの下だけをチェックアウトした作業場所を渡し、指示でも渡した作業場所 (作業ディレクトリと追加のディレクトリ) の中だけを読むよう伝える (`features/agent.md`「改善案の AI のセッション」)
- Claude Agent SDK 0.3.332 は、子プロセスの標準出力で JSON として読めない行を読み飛ばす。最後の発言が欠けたまま正常終了の通知が届くことがある。1 回きりの呼び出しではランナーも標準出力を 1 行ずつ読み、JSON として読めない行があればその呼び出しを失敗とする
- Agent SDK では、1 つの発言が同じ `message.id` を持つ複数の `assistant` メッセージに分かれて届くことがある。1 回きりの呼び出しでは、最後の発言の `text` ブロックだけを受け取った順につなぐ (Agent SDK 0.3.332 の `SDKAssistantMessage`)
- Agent SDK の `result` は、`subtype` が `success` の場合もエラーを伝える。1 回きりの生成では、`result` を受け取り、`subtype` が `success` で `is_error` が偽と確認できたときだけ発言を使う。[Agent SDK の型定義](https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage)
- Agent SDK の `result` では、`duration_api_ms` と `modelUsage` に前の番までの累計が含まれる。`local_command` に名前があれば、ランナーは累計を使わずにローカルコマンドだけの番かを判定する。主の発言の開始も応答もなく、その番の `usage` がゼロで、エラーなく完了したことを確かめる
- Agent SDK の実行は、端末の Claude Code と同じ設定では、1 回の呼び出しごとに約 4 万 7 千トークンの固定の入力が乗る
- Agent SDK の `stream_event` のうち、`message_delta` の `delta` は `type` を持たず、出力トークンの数は `delta` ではなく `event.usage.output_tokens` にある。`delta.type` を必須にした検査では、この見本ごと捨ててしまう。写し方は `features/runtime.md`「Agent SDK のメッセージからの写し方」に従い、`event` と `delta` は知らない項目を許す形で読む (型は Agent SDK 0.3.332 が使う `@anthropic-ai/sdk` 1.14.0 の `BetaRawMessageDeltaEvent`)
- Agent SDK の `system` の `task_notification` は、`usage` を `total_tokens`・`tool_uses`・`duration_ms` の形で持つ。`result` の `usage` (`input_tokens`・`output_tokens`) と同じ名前で形が違う。`result` の形だけを許す検査では、`usage` を持つ `task_notification` を見本ごと捨て、サブエージェントの終わりを写せない。`usage` は両方の形を許して読み、メッセージの種類ごとに使う形を選ぶ (型は Agent SDK 0.3.332 の `SDKTaskNotificationMessage`)
- Agent SDK の発言の始まりの知らせは、`type` が `command_lifecycle` のメッセージで、送った発言の uuid を `command_uuid` に持つ。同じメッセージの `uuid` は知らせ自体の識別子なので、こちらで照らすと発言の始まりを見つけられず、取り消しの中断が始まりを待ち続ける。`command_uuid` と `state` の `started` で照らす。この形と、送る発言の `uuid` は、Agent SDK 0.3.332 の型の定義に無い (`features/runtime.md`「送った発言の取り消し」)
- Drizzle ORM の `text(..., { mode: "json" })` の列は、JS の `null` を書くと SQL の NULL になり、`NOT NULL` 制約に当たる。`settings` の値に `null` を書くときは、`sql` で `JSON.stringify(value)` した文字列を渡す (drizzle-orm 0.45.4)

## 未解決の論点

- **通知を有効にする手段**: ブラウザの通知を作るときに決める。候補は、サーバーに証明書を持たせて HTTPS で開く方式 (`@hono/node-server` に `node:https` の `createServer` と証明書を渡す。証明書は `mkcert` などで作り、使う端末に認証局を信頼させる) と、Chrome の例外指定である。iPhone には例外指定の手段が無いので、スマホでは証明書が要る
