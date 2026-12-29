# アプリの機能の案内と改善案の操作

- 種別: 機能設計書
- 対象 UC: UC-020 (docs/design/USECASES.md)

## 何を作るか

会話の AI が、このアプリの機能 (定期タスク・改善案・会話) と、その機能を操作するツールの使い方を理解して、開発者の指示で作業できるようにする。

**使う人**: 開発者と AI。

**流れ**:

1. 開発者が会話で、定期タスクを作る、改善案を見る・採用する、といった頼みごとをするか、機能について尋ねる
2. AI は、システムプロンプトで渡された機能の説明とツールの使い方を読み、機能を尋ねられたら説明して答え、使うよう頼まれたら対応するツールを呼ぶ
3. AI は結果を開発者に返し、足りない値があれば質問で確かめる
4. 開発者は、定期タスクと改善案の操作を会話からも行える

**主な決まり**:

- 機能の説明とツールの使い方は、開発者が始めた会話の AI にだけ、システムプロンプトの追記で渡す (BR-182)
- 会話の AI は、開発者が頼んだときだけ、定期タスクと改善案の操作をする (BR-178、BR-183)
- 改善案は、一覧・詳細・採用・採用の取り消し・理由を書いた却下・手動の回とやり直しの回の開始を会話から行える (BR-183)
- 改善案の反映と、変更の単位へのコメントは、会話の AI のツールにせず、画面で行う (BR-183)
- 改善案のツールは、スレッドとサブエージェントからは断る (BR-183)

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 機能の案内の文 | 契約 | 状態機械: 渡す文は会話の種類だけで決まり、移り変わる状態を持たない |
| 改善案の操作ツール | 契約 | 状態機械: 呼び出しごとに結果を返し、改善案の状態は改善案の操作が扱う |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| 性能 | `performance.md`「いつ選ぶか」「よくある手段と考慮すべきこと」「検証の手順」 | 会話の AI に足す案内文で、すべての開発者が始めた会話のシステムプロンプトと入力トークンを圧迫しない | 案内文を 2,000 文字以内に収める。ツールの引数と戻りの形はツールの説明と入力のスキーマに任せ、案内文で繰り返さない | 案内文は会話の実行を開くたびにシステムプロンプトに足される。長くすると入力トークンと初回応答までの時間が増える | 条件: 案内文の文 (`chat`)。手順: `CI=1 vp test --run src/runner/modules/conversation/domain/app-guide.test.ts` を流す。合格の基準: 案内文が 2,000 文字以内で、定期タスク・改善案・会話の説明とツールの使い方を含む |

当てはまらないと確認した特性:
- セキュリティ: 外部からの入力や認証・権限を扱わない。AI のツールは既存の会話の種類と主の AI の制限に従う
- アクセシビリティ: 画面を変えない
- データ量・境界: 改善案・変更の単位・コメントの件数と長さの上限は既存のままとする。ツールの一覧は差分を含めず、詳細は既存の読み出しの形を返す
- 同時実行・二重実行: 採用・却下は既存の改善案の操作を呼び、返信中・反映中・載せ替え中・反映済み・却下済みのときは既存の理由の文で断る (回の実行中でも通る)。回の開始は、回が動いているとき・更新中のゲート中・改善を止めていて件数が無いときに断る。やり直しは、回が動いているとき・更新中のゲート中・やり直す対象が無いときに断る (`features/improvements.md`「改善案を操作できるか (採用・却下)」「改善案の持ち方と状態」「改善の設定」)
- 外部依存・障害: 新しい外部のサービスに依存しない。ランナーの既存の改善案の処理を呼ぶ

## 入出力と振る舞い

### この機能の前提

- 追加の指示の渡し方と、AI に渡すツールの共通の決まり (入力の検査、`alwaysLoad`、`autoAllow`、会話 ID の取得、会話の種類ごとの制限) は `features/conversation.md`「AI の実行の設定」「AI に渡すツール」に従う
- 定期タスクのツールは `features/scheduled-tasks.md`「AI に渡すツール」、会話のツールは `features/conversation.md`「AI に渡すツール」に従う
- 改善案の状態、読み出しの形、採用・却下・回の開始の扱いは `features/improvements.md` に従う

### AI への追加の指示

ランナーは、開発者が始めた会話 (`kind` が `chat`) の実行を開くときだけ、次の文を追加の指示として渡す。スレッド (`kind` が `thread`) には渡さない。定期タスク・改善案・会話の機能の説明と、その機能を操作するツールの使い方を伝え、開発者が機能について尋ねたときや、機能を使うよう頼んだときに、AI が対応するツールを呼べるようにするためである。

```text
このアプリ (mantra) の機能の説明です。尋ねられたらこの説明で答え、頼まれたら対応するツールを使ってください。

定期タスク: 決まった時刻や繰り返しの規則で、決めた指示を会話に届ける機能です。時刻は Mac のタイムゾーンで解釈し、配達先は、最初の実行で作る会話 (new_once) と実行のたびに新しい会話 (new) の 2 種です。どちらも呼び出した会話のプロジェクトに会話を作ります。エージェントと API プロバイダーとモデルは agent と api_provider と model で選べ、省略するとプロジェクトの設定に従います。時刻になると「定期タスク「<題名>」(id: <id>) から届いた指示です。」で始まる文で届き、開発者は画面の「定期タスク」で一覧・詳細・一時停止・再開・今すぐ実行・編集・削除ができます。ツールは mcp__mantra__schedule_list、mcp__mantra__schedule_view、mcp__mantra__schedule_create、mcp__mantra__schedule_edit です。開発者が頼んだときだけ作り・変えてください。配達先が決まっていなければ mcp__mantra__ask_developer で確かめてください。変更するときは schedule_view で最新を読み、revision を expected_revision に付けます。定期タスクとして届いた指示の続きで、そのタスクを一時停止・削除・変更することは開発者が頼んだとみなします。

改善案: 完了した会話や終えたスレッドから拾った教訓をもとに、AI が改善案を作ってレビューと反映をする機能です。改善案はハーネス・個人の指示・プロジェクト・アプリ自身を直す案で、教訓か判断の記録とファイルごとの変更をまとめたものです。開発者は画面の「改善案」で差分と変更の背景を見て、コメントで AI とやりとりし、採用か却下を選びます。採用した案は画面から反映します。状態は open (レビュー待ち)・adopted (採用済み)・applying (反映しています)・applied (反映しました)・rejected (却下しました) です。ツールは mcp__mantra__improvement_list、mcp__mantra__improvement_view、mcp__mantra__improvement_adopt、mcp__mantra__improvement_reject、mcp__mantra__improvement_round です。開発者が頼んだときだけ採用・却下・回の開始をしてください。却下の理由は必須なので、無ければ ask_developer で聞いてください。反映と変更の単位へのコメントは、この会話の AI にはツールがありません。画面で行うよう案内してください。

会話: 開発者が AI に調査・設計・実装・PR の作成とマージを頼む場所です。会話の工程 (応答・設計・設計レビュー・実装・実装レビュー・マージ承認・完了) は AI が知らせ、PR と merge 済みはアプリが GitHub の PR から決めます。スレッドは元の会話の履歴だけを分け、ファイルは共有します。ツールは mcp__mantra__ask_developer (判断を求める質問)、mcp__mantra__timeline_tasks・mcp__mantra__timeline_read (計画)、mcp__mantra__history_search・mcp__mantra__history_read (この会話の履歴)、mcp__mantra__report_conversation_stage (工程)、mcp__mantra__report_pull_request (PR の URL)、mcp__mantra__report_review_findings (レビュー役の指摘の記録)、mcp__mantra__complete_design (設計の完了と実装の会話への引き渡し)、mcp__mantra__create_conversation (同じプロジェクトに新しい会話と worktree を作り、最初の指示を送る)、mcp__mantra__list_created_conversations (この会話が作った会話の一覧) です。使い方はそれぞれの指示に従ってください。
```

- 文は 2,000 文字以内に収め、機能の説明とツールの使い方に要ることを落とさない。ツールの引数と戻りの形は、ツールの説明と入力のスキーマに書く
- ツール名は `mcp__mantra__<名前>` で書く。Codex の実行では、ランナーが `features/agent.md`「アプリのツール」のとおりに、使う登録先の名前に置き換える
- 定期タスクと改善案のツールは `chat` の主の AI にだけ渡すので、スレッドにこの文を渡すと、AI が使えないツールを呼ぼうとする

### 改善案の操作ツール

`chat` の主の AI にだけ、次の 5 つのツールを渡す。スレッドには渡さず、呼び出されても断る (「この会話では改善案を扱えません。開発者が始めた会話で使ってください。」)。サブエージェントからの呼び出しも断る (「サブエージェントからは改善案を扱えません。この会話の主の AI から呼んでください。」)。Claude Code では実行前のフックで、Codex では承認の応答で断る。どれも `alwaysLoad` を真にし、呼び出しのたびに開発者に許可を求めない (`autoAllow` を真にする)。Codex では、計画と履歴のツールと同じく `mantra_timeline` から使えるようにする (`features/agent.md`「Codex で計画のツールを渡す」)。`dynamicTools` と `mantra_import` には入れない。

| 名前 | 引数 | 戻り | 主な失敗 |
| --- | --- | --- | --- |
| `improvement_list` | `state?` (`open`・`adopted`・`applying`・`applied`・`rejected` のどれか) | `{ "improvements": [<改善案の概要>], "lastApply": <前回の反映> または null }` | 状態の値が違う |
| `improvement_view` | `id` | 改善案の詳細 | 改善案が見つからない |
| `improvement_adopt` | `id`、`adopted` (真偽) | `{ "id", "state" }` (`adopted` か `open`) | 改善案が見つからない、操作できない状態 |
| `improvement_reject` | `id`、`reason` (1〜500 文字) | `{ "id", "state": "rejected" }` | 改善案が見つからない、理由が空・500 文字を超える、操作できない状態 |
| `improvement_round` | `action` (`start` か `retry`)、`pick_limit?` (1 以上の整数、`start` のときだけ) | `{ "started": true }` | 回が動いている、改善を止めていて `pick_limit` が無い、やり直す対象が無い、更新中のゲート中 |

- `improvement_list` は `state` を省略すると、反映していない改善案 (`open`・`adopted`・`applying`) を返す (画面の `GET /api/improvements` の既定と同じ)。`state` を付けると、その状態の改善案だけを返す (1 つの状態だけを指定できる。画面の `?state=` はカンマ区切りで複数指定できる)。改善案の概要は、画面の `GET /api/improvements` の改善案のうち、下に挙げる項目だけを返す。`{ "id", "title", "state", "source", "target", "project", "repository", "loosensVerification", "lessons", "items": [{ "id", "path", "replying", "error" }], "createdAt" }` に挙げない項目 (本文・変更の背景・差分・コメント・`diffHash` など) は入れず、`lessons` は教訓の件数、`items` は変更の単位の id とパス (返信中かと注意の 1 行を含む) にする。`lastApply` は画面の `lastApply` から `messages` と `failures[].itemId` を落とした `{ "id", "state", "appliedCount", "failures": [{ "repository", "path", "range", "reason" }], "replying", "createdAt", "finishedAt" }` とし、前回の反映が無ければ `null` にする
- `improvement_view` は、画面の `GET /api/improvements/:id` と同じ形の改善案を返す。本文 (`body`)・変更の背景 (`why`)・注意 (`cautions`)・差分 (`items[].diff`)・変更の単位ごとのコメント・教訓・判断の記録を含む
- `improvement_adopt` と `improvement_reject` は、画面の採用・却下と同じ処理を呼ぶ。操作できないとき (返信中の変更の単位がある・反映中・載せ替え中・反映済み・却下済み) は、その理由の文 (`features/improvements.md`「API」、反映済みと却下済みは「この改善案は操作できません。」) を返して何も変えない
- `improvement_round` の `start` は、画面の「今すぐまとめる」と同じ処理を呼ぶ。`pick_limit` を付けると、拾う会話の件数をその数にする。改善を止めているときは `pick_limit` が要る。`retry` は、画面の「作れなかった改善案をやり直す」と同じ処理を呼ぶ (改善を止めていても始められる)。断るときの理由の文は `features/improvements.md`「API」のとおりにし、更新中のゲート中は `features/operations.md`「自動の更新」の文を返す。`action` が `retry` のときに `pick_limit` が付いていれば、入力の誤りとして断る
- 入力の誤りは `isError` を真にし、何が合わないかと次にできることを日本語の 1〜2 文で返す。例は「state は open・adopted・applying・applied・rejected のどれかにしてください。」「却下の理由を書いてください。」である。改善案が見つからないときは「改善案が見つかりません。improvement_list で一覧を確認してください。」を返す
- 反映と、変更の単位へのコメントは、会話の AI のツールにしない。画面の「採用した k 件を反映する」とコメントの欄から行う
- 改善案の読み出しと、採用・却下・回の開始の処理は、画面の API とツールで同じものを使う。画面と会話で結果が食い違わないようにするためである

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 機能の案内の文 (定期タスク・改善案・会話の説明とツールの使い方) | ドメイン | `src/runner/modules/conversation/domain/app-guide.ts` | 作る |
| 機能の案内の追加の指示の登録 | 組み立て | `src/runner/app.ts` | 足す |
| 改善案の操作ツール (improvement_list・improvement_view・improvement_adopt・improvement_reject・improvement_round) | アダプター (MCP) | `src/runner/modules/flow/adapter/improvement-tools.ts` | 作る |
| 改善案の採用・却下・回の開始・やり直しの操作 (画面の API とツールで共有する。既存の `improvement-items.ts` と `lesson-round.ts` を呼ぶ。更新中のゲートは回の開始とやり直しだけに掛け、採用と却下はゲート中も通す。処理中の印は 4 つとも掛ける) | ユースケース | `src/runner/modules/flow/usecase/improvement-actions.ts` | 作る |
| 画面の API の採用・却下・回の開始・やり直しを共有の操作に切り替える | アダプター | `src/runner/modules/flow/adapter/improvement-handler.ts` | 足す |
| 改善案の読み出し (画面の API とツールで共有する) | インフラ (Repository) | `src/shared/improvements/read-repository.ts` | 作る |
| 改善案のツールの登録と、読み出しの組み立て (`createImprovementReader` を作ってツールに渡す) | 組み立て | `src/runner/app.ts` | 足す |
| 改善案のツールを Codex の `mantra_timeline` で渡す | アダプター | `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 足す |
| 改善案のツールの名前と、スレッド・サブエージェントから呼ばれたときの断りの文 | 共有 | `src/shared/improvements/tools.ts` | 作る |
| サブエージェントからの改善案のツールの呼び出しを断る (Claude Code のフック) | アダプター | `src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| サブエージェントからの改善案のツールの呼び出しを断る (Codex の承認) | アダプター | `src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| 改善案の読み出しの参照先の付け替え | アダプター | `src/server/modules/flow/adapter/improvement-routes.ts` | 足す |
| 機能の案内の文のテスト | テスト | `src/runner/modules/conversation/domain/app-guide.test.ts` | 作る |
| 改善案の操作ツールのテスト | テスト | `src/runner/modules/flow/adapter/improvement-tools.test.ts` | 作る |
| 改善案の読み出しの property テスト (移す) | テスト | `src/shared/improvements/read-repository.prop.test.ts` | 作る |

## エッジケースの決定

1. 空・最小データ: 改善案が 0 件なら `improvement_list` は空の配列を返し、前回の反映が無ければ `lastApply` を `null` にする。改善案に変更の単位が無くても `improvement_view` は詳細を返す
2. 上限・境界値: 却下の理由は、空白だけの文を断り、1〜500 文字 (Unicode コードポイント。前後の空白は除かずに数え、そのまま保存する) とする。500 文字ちょうどは受け付ける。`pick_limit` は 1 以上の整数で、上限は設けない。案内文は 2,000 文字以内とする (ちょうど 2,000 文字は含む)。一覧と詳細の改善案・変更の単位・コメントの件数と長さの上限は既存の読み出しのままとする
3. エラー時に利用者へ見えるもの: ツールの失敗は `isError` を真にし、理由と次にできることを返す。理由の文は「改善案の操作ツール」に従う
4. 並行操作・二重実行: 採用・却下・回の開始・やり直しを断る条件は「改善案の操作ツール」に従う。同じ採用を 2 回呼んでも同じ結果になり、却下を 2 回呼ぶと 2 回目は操作できない理由で断る
5. 再表示時の整合: ツールは呼び出しのたびに保存済みの改善案を読み直す。AI は一覧と詳細を呼び直して最新の状態を確かめる。画面は既存の知らせ (`improvement`) で読み直す
6. 表示の寿命: 該当なし (画面を変えない)
7. 送る前のデータ: 該当なし (ツールは呼び出しごとに値を渡し、書きかけを残さない)
8. 状態の移り変わり: 改善案の状態は `features/improvements.md`「改善案の持ち方と状態」の表で決まる。ツールはその操作を呼ぶだけで、独自の状態を持たない
9. 自動で進むこと: 該当なし (ツールは AI が呼んだときだけ動き、自動で呼び直さない)
10. 端末と画面をまたぐこと: 改善案の操作の結果はサーバーに 1 つだけ持つ。会話の AI はツールの戻りで結果を受け取り、左のツリー・改善案の画面・スマホの一覧は既存の知らせで読み直す
11. 並びと数え方: `improvement_list` の並びは画面の `GET /api/improvements` と同じにする (作った時刻の新しい順)。状態の絞り込みは 1 つの状態だけを指定でき、指定しなければ画面の既定と同じ反映していない改善案を返す
12. 既存への波及:
    - `features/conversation.md`「AI の実行の設定」に機能の案内の追加の指示を足す。「会話の種類ごとに渡すツール」の `chat` の行に 5 つの改善案のツールを足し、`autoAllow` の項に改善案のツールを足す
    - `features/scheduled-tasks.md`「AI に渡すツール」に機能の案内の文の参照を足す。`features/improvements.md`「この機能の前提」にツールと機能の案内の文の参照を足す。`features/agent.md` の「Codex の実行」の表と「部品と設計手法」のツールの一覧に改善案のツールを足す
    - `features/agent.md`「Codex で計画のツールを渡す」と「アプリのツール」のツールの一覧に 5 つの改善案のツールを足す
    - `features/improvements.md` の「実装の配置」と「既存への波及」、`features/harness.md` の「実装の配置」にある読み出しのファイルのパスを `src/shared/improvements/read-repository.ts` に変える
    - 改善案の読み出しを移すのに合わせ、`src/server/modules/flow/adapter/improvement-routes.ts`、`src/server/modules/flow/adapter/improvement-routes.test.ts`、`src/runner/modules/flow/improvement-integration.test.ts` の参照を変え、`src/server/modules/flow/adapter/improvement-read-repository.ts` と `src/server/modules/flow/adapter/improvement-read-repository.prop.test.ts` を消す
    - `src/runner/modules/flow/adapter/improvement-handler.ts` の採用・却下・回の開始・やり直しを `improvement-actions.ts` に切り替える。`src/server/modules/conversation/adapter/http.test.ts` の追加の指示とツールの一覧の期待値を合わせる
    - ツールの一覧とサブエージェントのフックを確かめる既存のテストを合わせる: `src/runner/modules/conversation/adapter/timeline-mcp.test.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.test.ts`、`src/runner/modules/conversation/adapter/codex-app-server.test.ts`
    - `docs/design/OVERVIEW.md`「機能の一覧」に機能の行を足し、上限 (16,000 バイト) に収めるため「仕事の流れ」の既存の文を短くする。`docs/design/USECASES.md` の UC-020 と BR、`docs/design/USER_STORIES.md` の US-104、`docs/design/DESIGN.md`「AI の実行の作り」と「既知の制約」(`mantra_timeline` に登録するツール) を合わせる

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-104）開発者が始めた会話の AI には、定期タスク・改善案・会話の機能の説明と、それぞれのツールの使い方が書かれた追加の指示が、システムプロンプトで渡る | 単体 |
| （US-104）会話の AI に渡す機能の案内の文は、2,000 文字以内で、定期タスク・改善案・会話の機能の説明とそれぞれのツールの使い方を含む | 単体 |
| （US-104）スレッドの AI には、アプリの機能の案内の追加の指示を渡さない | 単体 |
| （US-104）会話の AI のツールで、改善案の一覧と詳細を見て、採用・採用の取り消し・理由を書いた却下ができる | 結合 |
| （US-104）会話の AI のツールで、手動の回 (拾う会話の件数を指定できる) とやり直しの回を始められる | 結合 |
| （US-104）改善案のツールの一覧は、既定で反映していない改善案を返し、状態を指定するとその状態だけを返す。前回の反映の結果も返す | 結合 |
| （US-104）改善案のツールの詳細は、画面と同じ改善案の詳細 (本文・変更の背景・差分・コメント・教訓) を返す | 結合 |
| （US-104）改善案のツールは、スレッドとサブエージェントから呼ばれると断り、採用・却下は改善案が返信中・反映中・載せ替え中・反映済み・却下済みのとき、手動の回は回が動いているときと更新中のゲート中に、やり直しの回は回が動いているときと更新中のゲート中とやり直す対象が無いときに、理由を返して何も変えない | 単体 |
| （US-104）改善を止めているときに件数を指定せずに手動の回を始めようとすると、件数を入れるように理由を返す | 単体 |

E2E 対象動線: なし (画面を変えず、会話の AI に渡す追加の指示とツールのテストで確かめる)

- 単体は案内の文・入力の検査・断り・操作できないときの応答を偽物の依存で確かめる。結合は本物の SQLite と本物の改善案の読み出し・操作・回を、git と Agent SDK の偽物を差し替えて確かめる
