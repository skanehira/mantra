# AI のエージェント
# AI のプロバイダー

- 種別: 機能設計書
- 対象 UC: UC-014 (docs/design/USECASES.md)

## 何を作るか

Claude Code と Codex から、プロジェクトの既定と、開発者が始めた個々の会話で使うプロバイダーを選べる。

**使う人**: 開発者

**流れ**:

4. 次の指示から、選んだエージェントと接続先で AI が動く

| --- | --- |
| Claude Code | Anthropic (変えられない) |
| Codex | OpenAI (変えられない) |
| DeepSeek Harness | DGX Spark (既定。使えなければ次に使えるもの)・Ollama Cloud・DeepSeek Cloud から選ぶ |
1. プロジェクトの設定で、新しい会話で使うプロバイダーを選ぶ
2. 開発者が始めた会話で「会話の設定」を開き、その会話で使うプロバイダーを選ぶ
3. 次の指示から、選んだプロバイダーで AI が動く

**主な決まり**:

- エージェントを切り替えても、画面で読める履歴と作業場所を保つ。新しい AI には直近の発言を渡す。AI は同じ会話の過去の発言を検索し、その前後を読める。質問に答えて決めた内容も対象になる (BR-129、BR-131)
- プロジェクトは「全体の設定と同じ」にできる。そのあいだは全体の値を読み、全体を変えるとそのプロジェクトも変わる
- 会話は始まった時点のエージェントと接続先を使い続ける。全体の設定を変えても、始まった会話は変わらない
- 質問や許可の確認など、普段の会話の操作はどのエージェントでも使える。DeepSeek Harness では、送った発言の取り消しと、書きかけの文の表示は使えない (BR-130)
- タイムラインには、どのエージェントでも、会話に記録した計画と定期レポートが出る。エージェントを切り替えたときも、同じ会話の計画と報告を読み直す
- Codex と DeepSeek Harness は料金を会話に記録しない。料金の目安と、サブエージェントの中の発言は表示できない
- プロバイダーを切り替えても、画面で読める履歴と作業場所を保つ。新しい AI には直近の発言を渡す。AI は同じ会話の過去の発言を検索し、その前後を読める。質問に答えて決めた内容も対象になる (BR-129、BR-131)
- ストックから分岐するスレッドは、分岐時の元の会話のプロバイダーを継ぐ (BR-129)
- 質問や許可の確認など、普段の会話の操作はどちらのプロバイダーでも使える (BR-130)
- タイムラインには、Claude Code と Codex のどちらでも、会話に記録した計画と定期レポートが出る。プロバイダーを切り替えたときも、同じ会話の計画と報告を読み直す
- Codex は料金やサブエージェントの発言を会話に記録しない。料金の目安とサブエージェントの中の発言は表示できない

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| エージェントとモデルの選び方 | デシジョンテーブル | 状態機械: どのエージェントとモデルで開くかは、呼び出しの種類と会話・プロジェクトの値だけで決まり、移り変わる状態を持たない |
| 全体の設定からプロジェクトの値を求める | デシジョンテーブル | 状態機械: 求めるたびに全体とプロジェクトの値から決まり、途中の状態を持たない |
| 会話のエージェントの変更 | デシジョンテーブル, シーケンス, 契約 | 状態機械はランナーの会話の状態を使う。メニューでは状態と種類に応じて操作の可否を決める |
| プロバイダーとモデルの選び方 | デシジョンテーブル | 状態機械: どのプロバイダーとモデルで開くかは、呼び出しの種類と会話・プロジェクトの値だけで決まり、移り変わる状態を持たない |
| 会話のプロバイダーの変更 | デシジョンテーブル, シーケンス, 契約 | 状態機械はランナーの会話の状態を使う。メニューでは状態と種類に応じて操作の可否を決める |
| Codex の実行 (app-server とのやりとり) | シーケンス, 契約 | 状態機械: 会話の状態の移り変わりは `features/runtime.md`「会話の状態の移り変わり」が持つ。Codex の実行は、app-server の知らせを同じ出力に写すだけで、自分では状態を決めない |
| Codex の出力の写し方 | デシジョンテーブル | 状態機械: 1 つの知らせの写し先は、知らせと item の種類だけで決まる |
| モデルの一覧 | 契約 | 状態機械: 一覧は問い合わせの結果を返すだけで、状態を持たない |
| エージェントごとの計画と履歴のツール、計画の催促 | 契約 | 状態機械: 会話の実行状態と催促の条件はランナーが管理する。ここでは各エージェントの実行へ渡せるものを決める |
| プロバイダーごとの計画と履歴のツール、計画の催促 | 契約 | 状態機械: 会話の実行状態と催促の条件はランナーが管理する。ここでは各プロバイダーの実行へ渡せるものを決める |
| 自動引き継ぎと履歴ツールで読む発言 | 不変条件 | 状態機械: 発言を選ぶときは会話の記録を読むだけで、状態を変えない |

## 入出力と振る舞い

### この機能の前提

- プロジェクトの設定の項目と画面の行は `features/project-settings.md`「設定の項目」が正本である。本書は、エージェントごとのモデルの選択肢を持つ
- AI の実行の Port (`AgentPort`) の契約は `features/runtime.md`「Agent SDK を包む Port」が正本である。本書は、プロバイダーごとに実物を選ぶ規則と、Codex の実物の作りを持つ
- プロジェクトの設定の項目と画面の行は `features/project-settings.md`「設定の項目」が正本である。本書は、プロバイダーごとのモデルの選択肢を持つ
- Codex には、Codex CLI の `codex app-server` (標準入出力の上の JSON-RPC) でつなぐ。Codex CLI は、依存に版を固定して入れる `@openai/codex` のものを使う (DESIGN.md「技術選定」)
- Codex の実行は、端末の Codex と同じ設定 (`~/.codex` の設定・ログイン・スキル・プラグイン・`AGENTS.md`・hooks) を読み込む。例外は、ハーネスを渡す実行で止める端末用のハーネスのスキルと、版の定義で上書きするサブエージェントの定義だけである (「ハーネスの渡し方」)
- 偽物の指定 (`SUKUNA_AGENT=fake`) は、どのエージェントの実行も同じ偽物 (`ScriptedAgent`) に差し替える (`features/runtime.md`「偽物 (`ScriptedAgent`)」)
- Codex の実行は、端末の Codex と同じ設定 (`~/.codex` の設定・ログイン・スキル・プラグイン・`AGENTS.md`・hooks) を読み込む。例外は、ハーネスを渡す実行で止める端末用のハーネスのスキルだけである (「ハーネスの渡し方」)
- 偽物の指定 (`SUKUNA_AGENT=fake`) は、どちらのプロバイダーの実行も同じ偽物 (`ScriptedAgent`) に差し替える (`features/runtime.md`「偽物 (`ScriptedAgent`)」)

### エージェントの値
### プロバイダーの値

| 値 | 画面の名前 | 実物 |
| --- | --- | --- |
| `claude` | `Claude Code` | Claude Agent SDK を包む実物 (`features/runtime.md`「Agent SDK を包む Port」) |
| `codex` | `Codex` | `codex app-server` を包む実物 (本書「Codex の実行」) |
| `dsh` | `DeepSeek Harness` | `dsh --profile acp` を包む実物 (`features/deepseek-harness.md`) |

- プロジェクトの値は `projects.agent` に持ち、登録したときは null (「全体の設定と同じ」) にする。決め方は「全体の設定からプロジェクトの値を求める」に従う
- `default_agent` のキーが無いときの初めの値は、解除していないプロジェクトの保存した `projects.agent` のうち、`claude`・`codex`・`dsh` のいちばん多い値にする。同数か、プロジェクトが 0 件か、すべて null なら `claude` にする。求めた値では数えない。改善の AI が使うエージェントを決めるとき (`features/improvements.md`「改善の設定」) も、同じ数え方をする
- 会話で現在使う値は `conversations.agent` に持つ。会話を作るときの決め方は下の表、作ったあとに変更できる条件は「会話の設定」に従う
- DeepSeek Harness の置き場所が使える状態でないとき (`features/deepseek-harness.md`「dsh の置き場所の設定」)、選択肢の `DeepSeek Harness` は選べない。選択肢の下に「DeepSeek Harness を使うには、設定の「全体」タブで置き場所を書き、ビルドしてください。」を出す
- プロジェクトの値は `projects.provider` に持ち、既定は `claude` である。今ある行も `claude` になる
- 会話で現在使う値は `conversations.provider` に持つ。会話を作るときの決め方は下の表、作ったあとに変更できる条件は「会話の設定」に従う

### プロバイダーとモデルの選び方

ランナーは、AI を呼ぶたびに、次の表でプロバイダーとモデルを決める。上の行から順に見て、最初に当てはまる行を使う。

| エージェント | 値 | 画面の名前 | 既定 |
| --- | --- | --- | --- |
| `claude` | (持たない) | `Anthropic` | — |
| `codex` | (持たない) | `OpenAI` | — |
| `dsh` | `spark` | `DGX Spark` | 既定 |
| `dsh` | `ollama-cloud` | `Ollama Cloud` | |
| `dsh` | `deepseek-cloud` | `DeepSeek Cloud` | |

- キーが無いか、`~/.dsh` に定義が無いために使えない接続先は、選択肢に出したまま選べなくする。選択肢には「使えません」を添え、選んでいる接続先が使えないときだけ、下に「DeepSeek Harness で <画面の名前> を使えません。キーが未設定か、DeepSeek Harness の設定にありません。」を出す。使えるかは「モデルの一覧」と同じ問い合わせで分かる

理由: Claude Code と Codex は、それぞれの会社の API につなぐのが最善で、接続先を替える必要が無い。DeepSeek のモデルは DGX Spark とクラウドの両方で動くので、同じ DeepSeek Harness のまま接続先を替えたい
採らなかった案: エージェントと接続先の組を 1 つの値にする (例: `dsh-spark`)。接続先だけを替えるときにエージェントの切り替えと区別できず、文脈の引き継ぎが要るように見える

### 全体の設定からプロジェクトの値を求める


| 項目 | 求めた値 |
| --- | --- |
| エージェント | `projects.agent` が null なら `settings.default_agent`、そうでなければ `projects.agent` |
| モデル | `projects.model` が null なら `settings.default_model`、そうでなければ `projects.model` |

- 求める関数は `src/shared/agent.ts` に置く。`projects` の行と `settings` の全体の値を渡す純粋な関数で、ランナーと画面のサーバーの両方が呼ぶ。`ConversationStore.projectOptions()`、`ProjectRepository.settings()`、`activeAgents()`、`lesson-repository.ts` の `agent()` は、この関数を呼ぶ

- 全体の値を変えても、`projects` の行は書き換えない。求めた値は次の読み出しから変わる
- 全体の値を変えても、始まった会話のエージェントは変わらない。Claude Code の会話は、全体のエージェントを変えたあとも、Claude Code の既定のモデル (または会話の組が合えば求めた値のモデル) で開く

決定: プロジェクトの「全体の設定と同じ」は、項目ごとに持ち、保存は null にする
理由: 全体の値を変えたときに、追従させたプロジェクトだけを変えられる。項目ごとに決めれば、エージェントだけ個別にし、モデルは全体に従わせられる
採らなかった案: 全体の値を保存時に各プロジェクトへ写す (全体を変えたあとで全体に従うのか個別なのかを区別できなくなる)

### エージェントとモデルの選び方



| 呼び出し | エージェント | モデル |
| 呼び出し | プロバイダー | モデル |
| --- | --- | --- |
| スレッドの会話の行を作る (ストックの質問、`features/stock-thread.md`) | 元の会話の `agent` を写す | (開かない) |
| 会話の行を作る (`chat`、`triage`、`design`、`impl`) | プロジェクトの値の `agent` を写す | (開かない) |
| 会話の実行を開く で、会話の組がプロジェクトの値の組と違う | 会話の `agent` | null (会話のエージェントの既定) |
| 分岐 (`fork`) | 元の会話の `agent` | (開かない) |
| 1 回きりの呼び出し (題名の要約と定期レポート) | 対象の会話の `agent` | 下の「小さいモデル」 |
| 1 回きりの呼び出し (タスクの分類の振り分け) | 振り分けるタスクの会話の `agent` (`features/stats.md`「分類の振り分け」) | 下の「小さいモデル」 |
| 1 回きりの呼び出し (教訓を拾う AI) | 設定の `improvement_agent`。無ければ `features/improvements.md`「改善の設定」の決め方で選んだエージェント | 下の「中くらいのモデル」 |
| スレッドの会話の行を作る (ストックの質問、`features/stock-thread.md`) | 元の会話の `provider` を写す | (開かない) |
| 会話の行を作る (`chat`) | プロジェクトの `provider` を写す | (開かない) |
| 会話の実行を開く (新しい会話、再開、開き直し、分岐した直後) で、会話の `provider` がプロジェクトと同じ | 会話の `provider` | プロジェクトの `model`。null ならプロバイダーの既定 |
| 会話の実行を開く で、会話の `provider` がプロジェクトと違う | 会話の `provider` | null (プロバイダーの既定) |
| 分岐 (`fork`) | 元の会話の `provider` | (開かない) |
| 1 回きりの呼び出し (題名の要約と定期レポート) | 対象の会話の `provider` | 下の「小さいモデル」 |
| 1 回きりの呼び出し (タスクの分類の振り分け) | 振り分けるタスクの会話の `provider` (`features/stats.md`「分類の振り分け」) | 下の「小さいモデル」 |
| 1 回きりの呼び出し (教訓を拾う AI) | 設定の `improvement_provider`。無ければ `features/improvements.md`「改善の設定」の決め方で選んだプロバイダー | 下の「中くらいのモデル」 |
| 1 回きりの呼び出し (教訓をまとめる AI、改善案を作る AI、ハーネスに反映する差分を検査する AI) | 拾う AI と同じ | 下の「大きいモデル」 |
| 一覧だけを取る呼び出し (スキルの候補) | 対象の会話の `agent` | (使わない) |
| モデルの一覧 (設定の画面) | 問い合わせたエージェント | (使わない) |
| 一覧だけを取る呼び出し (スキルの候補) | 対象の会話の `provider` | (使わない) |
| モデルの一覧 (設定の画面) | 問い合わせたプロバイダー | (使わない) |

- プロジェクトの値の `model` は、プロジェクトの値の組のモデルを指す。会話の組がプロジェクトの値の組と違えば、プロジェクトの値の `model` はその会話の値ではないので使わない (例: Claude Code だけの会話に、Codex のモデルを渡さないため)
- 題名の要約とタスクの分類は、対象の会話の `agent` を使う。会話の `agent` は写した値なので、全体の設定を変えても変わらない。改善の AI の 1 回きりの呼び出しは、全体の値を読まない (`features/improvements.md`「改善の設定」)
- 許可の扱い (`projects.permission_mode`) は、どのエージェントにも同じ値を渡す。Codex での意味は「Codex の実行」の「許可の扱い」の表に従い、DeepSeek Harness での意味は `features/deepseek-harness.md`「許可の扱い」に従う
- プロジェクトの `model` は、そのプロジェクトの `provider` のモデルを指す。会話の `provider` とプロジェクトの `provider` が違えば、プロジェクトの `model` はその会話のプロバイダーの値ではないので使わない
- 許可の扱い (`projects.permission_mode`) は、どちらのプロバイダーにも同じ値を渡す。Codex での意味は「Codex の実行」の「許可の扱い」の表に従う

**小さいモデル**:

| エージェント | モデル | effort |
| プロバイダー | モデル | effort |
| --- | --- | --- |
| `claude` | `haiku` | `low` (`features/runtime.md`「Agent SDK を包む Port」の 1 回きりの呼び出し) |
| `codex` | モデルの一覧で既定 (`isDefault`) のモデル。既定のモデルが無ければ、モデルを渡さずに Codex の既定で呼ぶ | そのモデルの `supportedReasoningEfforts` の先頭の値 (低い順に並ぶ)。既定のモデルが無ければ effort も渡さない |

決定: Codex の小さいモデルは、モデルの一覧の既定のモデルを、最も低い effort で使う
理由: Codex のモデルの名前は版とアカウントで変わり、決まった名前で指すと動かなくなる。既定のモデルは必ず一覧にある
採らなかった案: モデルの名前をアプリに書く (モデルが一覧から消えると、題名の要約が止まる)。設定の画面に小さいモデルの行を足す (行が増え、開発者が選ぶ手間が増える)

**中くらいのモデルと大きいモデル**:

| エージェント | 中くらいのモデル | 大きいモデル |
| プロバイダー | 中くらいのモデル | 大きいモデル |
| --- | --- | --- |
| `claude` | `sonnet` と effort `medium` | `opus` と effort `high` |
| `codex` | モデルの一覧で既定のモデルと、その `supportedReasoningEfforts` の中央の値 (数が偶数なら低い方)。既定のモデルが無ければ、モデルも effort も渡さない | 既定のモデルと、`supportedReasoningEfforts` の最後の値 (最も高い)。既定のモデルが無ければ、モデルも effort も渡さない |

- 中くらいのモデルと大きいモデルを使うのは、改善の AI だけである。改善の AI には DeepSeek Harness を選べないので、`dsh` の行は持たない (`features/improvements.md`「改善の設定」)

決定: 教訓を拾う AI には中くらいのモデルを使う。教訓の集約、改善案の作成、ハーネスの差分の検査には大きいモデルを使う
理由: 拾う AI は閉じた会話ごとに動くので回数が多い。集約と改善案の作成は回ごとに行い、出力の質が改善案の質を決める。差分を検査するのはハーネスへの反映時だけで、個別の案件に固有の情報を見分ける必要がある。Codex では名前で指さず、既定のモデルの effort で大きさを分ける (小さいモデルと同じ理由)
採らなかった案: どの役も大きいモデルにする (利用枠を数倍使う)。どの役も中くらいのモデルにする (改善案の質が下がるおそれがある)

### 会話の設定


「会話の設定」には、上に題名の欄、下にプロバイダーの行を置く。題名の欄はどの会話でも使え、振る舞いは `features/conversation.md`「会話の題名」が正本である。開発者が始めた会話では、プロバイダーを変更できる。スレッドでは、現在のプロバイダーを確認できる。

| 操作 | 画面に起きること |
| --- | --- |
| PC で会話の見出しの「会話の設定」を押す。Normal では Space , でも開ける | 「会話の設定」のダイアログを開く。閉じたら開く前の位置へ戻る |
| スマホで「…」から「会話の設定」を押す | 「会話の設定」のシートを開く。戻ると会話に戻る |
| 別のエージェントを選ぶ | 「次の指示から、選んだエージェントを使います。会話の履歴と作業場所は残ります。あなたと AI の直近の発言を、テキストで合計 24,000 文字まで自動で引き継ぎます。新しい AI は必要に応じて、この会話の古い発言も検索できます。」を出す。引き継ぐ発言がある場合の案内は「切り替え先へ渡す発言」に従う |
| 切り替えを確定する前に現在のエージェントを選び直す | 引き継ぎの案内を消し、「切り替える」を押せない状態に戻す |
| 設定を開く | 保存済みのプロバイダーを表示する。変更できるときは「プロバイダー」の行に「Claude Code」「Codex」と「切り替える」を出す。現在の値を選んでいる間はボタンを押せない |
| 別のプロバイダーを選ぶ | 「次の指示から、選んだプロバイダーを使います。会話の履歴と作業場所は残ります。あなたと AI の直近の発言を、テキストで合計 24,000 文字まで自動で引き継ぎます。新しい AI は必要に応じて、この会話の古い発言も検索できます。」を出す。引き継ぐ発言がある場合の案内は「切り替え先へ渡す発言」に従う |
| 切り替えを確定する前に現在のプロバイダーを選び直す | 引き継ぎの案内を消し、「切り替える」を押せない状態に戻す |
| 「切り替える」を押す | 保存が終わるまで項目を操作できない。成功すると新しいプロバイダーを表示し、会話に「プロバイダーを Codex に切り替えました」のような区切りを出す |
| 保存に失敗する | メニューに理由を出し、現在の値と変更できるかどうかを読み直す。もう一度操作できる状態に戻す |
| ほかの端末から切り替わる | 最新のエージェントと選べる状態を表示し、変更前の画面で選んでいた値は取り消す。書きかけは保つ |
| ほかの端末から切り替わる | 最新のプロバイダーと選べる状態を表示し、変更前の画面で選んでいた値は取り消す。書きかけは保つ |

変更できる条件は上から順に当てる。メニューは、変更できない理由をエージェントの下に表示する。
変更できる条件は上から順に当てる。メニューは、変更できない理由をプロバイダーの下に表示する。

| 会話 | 状態 | 結果 |
| --- | --- | --- |
| スレッド | どれでも | 「この会話ではプロバイダーを切り替えられません。」 |
| 開発者が始めた会話 | 閉じている、締めくくり中、プロジェクトの登録が解除されている | 「開いている会話で切り替えられます。」。登録が解除された場合は「プロジェクトの登録が解除されています。」 |
| 開発者が始めた会話 | 作業中、質問や許可の回答待ち、裏の作業が残っている | 「AI の作業や回答待ちが終わると切り替えられます。」 |
| 開発者が始めた会話 | 上に当てはまらず、届く前の指示が残っている | 「届く前の指示を送るか取り消すと切り替えられます。」 |
| 開発者が始めた会話 | 上に当てはまらず、入力待ち、停止中、失敗、または利用枠切れ | 変更できる |

#### 保存と次の実行

1. ランナーは、同じ会話の送信・再開・分岐・終了と同じ直列処理の中で会話を読み直す。変更条件と、画面が見ていた変更の番号を照合する。
2. 前の実行が残っていれば、切り替えられるか実行に確かめる。問い合わせの終了後は、その実行の番やタスクが動いていないことと、変更条件を同期で検査してから閉じる。出力処理の終了を待ったあとに、変更条件と要求の有効性を再検査する。
3. エージェントの変更、区切りの記録、現在の AI の識別子と実行の状態の初期化を同じトランザクションで行う。会話は入力待ちになる。前の利用枠の自動再開を取り消す。すでに実行を待っていた再開も、直列処理の内側で状態を照合して取りやめる。
4. 会話の画面に更新を配信する。状況の表示、スキル候補、タイムラインは新しいエージェントとセッションの値で読み直す。利用量の集計は、切り替えの前後を別のセッションとして数える。
5. 次の指示から新しいエージェントでセッションを開く。同じエージェントへ戻す場合も、切り替え前のセッションは使わず、新しいセッションで始める。
3. プロバイダーの変更、区切りの記録、現在の AI の識別子と実行の状態の初期化を同じトランザクションで行う。会話は入力待ちになる。前の利用枠の自動再開を取り消す。すでに実行を待っていた再開も、直列処理の内側で状態を照合して取りやめる。
4. 会話の画面に更新を配信する。状況の表示、スキル候補、タイムラインは新しいプロバイダーとセッションの値で読み直す。利用量の集計は、切り替えの前後を別のセッションとして数える。
5. 次の指示から新しいプロバイダーでセッションを開く。同じプロバイダーへ戻す場合も、切り替え前のセッションは使わず、新しいセッションで始める。

- 開いている Codex の実行は、同じプロセスで `thread/backgroundTerminals/list` を最後のページまで読む。裏の端末が残っていれば「Codex の裏で動いているコマンドが終わってから切り替えてください。」と返す。期限内に確認できなければ「Codex の裏の作業を確認できませんでした。」と返す。どちらも 409 とし、実行を閉じない。
- 区切りは `agent_changed` として記録する。値は変更前と変更後のエージェント。最新の区切りの `seq` を変更の番号として使い、変更が無い会話では 0 とする。
- 会話 ID、題名、作業場所、発言、書きかけ、ストック、すでに作ったスレッドは保つ。会話の現在の `session_id` と `session_cwd`、停止の理由、利用枠が戻る時刻、現在の実行の状況 (`status_line`) は null にする。コード上の実行と UI の再取得は「API」と「実装の配置」に従う。
- 区切りは `provider_changed` として記録する。値は変更前と変更後のプロバイダー。最新の区切りの `seq` を変更の番号として使い、変更が無い会話では 0 とする。
- 会話 ID、題名、作業場所、発言、書きかけ、ストック、すでに作ったスレッドは保つ。会話の現在の `session_id`、停止の理由、利用枠が戻る時刻、現在の実行の状況 (`status_line`) は null にする。コード上の実行と UI の再取得は「API」と「実装の配置」に従う。
- 変更前に出た未回答の選択式の質問と許可の確認は履歴に残し、回答の操作を閉じる。未送信の回答は変更と同時に破棄する。対象があるときは「未回答の質問は履歴に残ります。書きかけの回答は破棄します。」と確定前に案内する。
- 画面サーバーは変更の確定を受け取ると、区切りより前の質問の秘密の下書きをメモリから消す。ランナーへの再接続時は、保存済みの区切りと照合して消す。
- 古い画面から変更前の質問や許可の確認に対する保存・送信が届いたら、区切りと対象の記録の番号を照合して 409 を返す。別の AI への指示には変換しない。
- 変更に先立つ最後の発言の取り消しは、切り替えの時点で締め切る。切り替えたあとに送った最初の発言を取り消すと、切り替えた状態で次の入力を待つ。会話の題名や過去の履歴を消さない。
- 新しいスレッドは、切り替え先で最初の番が正常に終わってから作れる。それまでは、ストックの質問を残し「切り替え先で一度やり取りしてから、質問を送ってください。」を返す。動いている既存のスレッドは、それぞれのセッションで続く。



| --- | --- |
| 2. の前の実行 | 閉じない。番やタスクが動いていないことと変更条件だけを確かめる |
| 5. の次の実行 | 同じセッションを続ける。開いている実行が `setApiProvider()` を持てば、すぐにそれで新しい接続先を送る (dsh の実物は `session/set_config_option` を送る)。持たない実行は閉じ、次に実行を開くときの初期化で送る (`features/deepseek-harness.md`「操作の作り」) |
| 引き継ぎ | 行わない。同じ AI が同じ文脈で続ける |

- 変更の番号には、`agent_changed` と `api_provider_changed` のうち最新の記録の `seq` を使う。どちらの変更も、送り先の確認 (「指示を送る画面が確認したエージェント」) の対象にする

理由: dsh は会話の途中で接続先を替えても、それまでの文脈を保ち、再開した後も新しい接続先を使う (FEASIBILITY.md「PoC 結果 > dsh-acp」)。新しいセッションにすると、直近の発言しか渡らず、文脈が欠ける
採らなかった案: エージェントの変更と同じに、新しいセッションを始めて直近の発言を引き継ぐ (文脈を保てるのに捨てることになる)

#### 切り替え先へ渡す発言

ランナーは、引き継ぎと履歴ツール (`features/conversation.md`「会話の履歴ツール」) に使う発言を、同じ規則で会話の記録から選ぶ。

- 開発者の指示と会話本文に出る AI の発言のうち、本文があるものを対象にする。指示は `origin` が `developer`、`queued`、`interrupt`、`answer_text` の配達済みの発言とする。
- AI の質問に直接答えた場合は、質問と回答を開発者の 1 発言として扱う。発言番号には回答の記録 (`as_message` が偽の `answer`) の番号を使う。同じ会話で回答より前に出た質問のうち、`request_id` が一致する最後の質問と組み合わせる。対応する質問がなければ、その回答は使わない。
- 質問と回答は `features/runtime.md`「ランナーの再起動」の「Q: … / A: …」の形で並べる。選んだ項目と自由記入の両方があれば「A、B: 補足」のようにまとめる。秘密の回答は「質問と許可の確認」に従って伏せる。
- 停止後などに回答を指示として送る場合 (`as_message` が真) は、配達済みの発言の本文だけを使う。別の指示とまとめたときも、編集や再送をしたときも、実際に届けた文を 1 回だけ含める。預けたままの回答や、届ける前に取り消した回答は含めない。
- 取り消した発言とその番の出力や回答、画像、ツールの入出力、許可への返答、サブエージェントの発言は対象から外す。ストックから送った指示は `stock_items.sent_seq` で識別する。ストックと入力欄をまとめて送った発言も、引用を含むため発言全体を対象から外す。

履歴ツールでは、切り替えの有無にかかわらず、会話の最初から最新の発言までを対象にする。切り替えの区切りと次の文字数の上限は、自動で添える引き継ぎにだけ適用する。履歴を取得するたびに対象の発言を選び直すため、取り消し後はその発言番号を指定しても読めない。

決定: 直近の発言は自動で渡し、それより前の発言は AI が必要に応じて取得する。
理由: 長い会話の途中で AI を替えても、開発者が過去の決定を説明し直さずに済むようにする。
採らなかった案: 最初の指示にすべての発言を添える。長い会話では、次の作業に使う文脈の余裕が減り、入力に収まらないこともある。

引き継ぎは、切り替え先で最初の番が正常に終わるまで、届ける指示に添える。ランナーは、最後の区切りより後の通常の番の終了記録を見て、引き継ぎが済んだかを判定する。この記録の `input_seq` は `features/runtime.md`「会話の記録の種類」に従う。

- 最新の区切りより前の本文を、新しいものから合計 24,000 Unicode コードポイントまで選ぶ。上限で欠ける発言は末尾を使い、省略を示す。渡すときは発言順に戻し、各発言に話者を添える。AI がそこから前後を読めるように、引用の冒頭に先頭の発言番号 (`conversation_events.seq`) を示す。対象が無ければ通常の最初の指示として届ける。
- AI に渡す入力では、履歴を引用として囲み、今回届ける指示と区別する。アプリの記録や画面には開発者の今回の指示だけを残す。初回の実行や番の開始が失敗した場合も、次の指示や再開に渡す。最初の発言を取り消した場合は、書きかけを送るときに同じ規則で組み立てる。
- 引き継ぐ発言がある状態では、空白を除いた先頭が `/` の指示を 409 `conflict` で断り、書きかけを保つ。DeepSeek Harness の会話で `session_id` と `session_cwd` があり、`session_cwd` が現在の `cwd` と違うときも、まだ `session_restarted` を書く前だが、引き継ぐ発言がある状態として扱う。切り替え先で最初の番が正常に終わったら、切り替え先のコマンドを通常どおり使える。変更を確定する前と対象となる入力を断るときに「切り替え後の最初のやり取りは、スラッシュコマンド以外の文で送ってください。」と案内する。
- 引き継ぐ発言がある状態では、空白を除いた先頭が `/` の指示を 409 `conflict` で断り、書きかけを保つ。切り替え先で最初の番が正常に終わったら、切り替え先のコマンドを通常どおり使える。変更を確定する前と対象となる入力を断るときに「切り替え後の最初のやり取りは、スラッシュコマンド以外の文で送ってください。」と案内する。

### モデルの一覧

設定の画面のモデルの行の選択肢は、プロジェクトのエージェントのモデルの一覧から作る。
設定の画面のモデルの行の選択肢は、プロジェクトのプロバイダーのモデルの一覧から作る。

| エージェント | 一覧の出どころ | 選択肢 |
| プロバイダー | 一覧の出どころ | 選択肢 |
| --- | --- | --- |
| `claude` | 決まった 3 つ | `Claude Code の既定`・`opus`・`sonnet`・`haiku` |
| `codex` | `codex app-server` の `model/list` | `Codex の既定` と、一覧のモデルの表示名 (`displayName`) を一覧の順に。値はモデルの `id` |

- ランナーが一覧を取り、10 分のあいだメモリに覚える。取るたびに、指示を送らない app-server を起動し、`initialize` と `model/list` (`nextCursor` が null になるまで続けて読む) のあと閉じる。8 秒で読み終わらなければ失敗にする。画面のサーバーとランナーのあいだの応答待ち (10 秒) より前に、失敗を返すためである
- 画面のサーバーは、ランナーの `GET /agents/:agent/models` で一覧を読む (DESIGN.md「API 一覧」の `GET /api/agents/:agent/models`)
- 画面のサーバーは、ランナーの `GET /providers/:provider/models` で一覧を読む (DESIGN.md「API 一覧」の `GET /api/providers/:provider/models`)
- 一覧を取れないときは、選択肢を `Codex の既定` と、いま保存している値だけにし、選択肢の下に「Codex のモデルの一覧を読めませんでした: <理由>」を出す
- dsh の一覧は、指示を送らない dsh のプロセスを、ランナーの状態のディレクトリ (`<XDG_STATE_HOME>/sukuna/dsh/probe`) を作業ディレクトリにして起動し、`initialize` と `session/new` の応答の `configOptions` から作る。設定の層には、接続先とモデルを書かない (dsh の既定の接続先で始める)。8 秒で読み終わらなければ失敗にする。起動のたびに、dsh の会話の記録が `~/.dsh` に 1 件残る
- `configOptions` の `model` の候補は、dsh の接続先ごとのグループに分かれる。dsh は、既定の接続先のモデルが一覧に無いときだけ、それを 1 件として足す。そのため、既定の接続先のグループの候補が現在の値の 1 件だけなら、その接続先は使えないものとして扱い、その 1 件を一覧から除く。候補が 2 件以上あれば、足した 1 件ではないので除かない。キーが無い接続先のグループは、そもそも出ない (FEASIBILITY.md「PoC 結果 > dsh-acp」)
- dsh の一覧を覚える時間は 1 分にする。開発者がキーを足してから選べるようになるまでの待ちを短くするためである。ランナーは、一覧を覚えたときの置き場所を一緒に覚え、`settings` の `dsh.path` が変わっていれば覚えた一覧を捨てる
- dsh の一覧を取れないときは、選択肢を `DeepSeek Harness の既定` と、いま保存している値だけにし、選択肢の下に「DeepSeek Harness のモデルの一覧を読めませんでした: <理由>」を出す

### Codex の実行

ランナーは、Codex の会話の実行 (`AgentSession`) ごとに、`codex app-server` のプロセスを 1 つ起動する。1 回きりの呼び出し、一覧だけを取る呼び出し、モデルの一覧、分岐も、それぞれ短い間だけ動くプロセスを起動する。

決定: Codex の会話の実行ごとに、app-server のプロセスを 1 つ起動する
理由: 渡すハーネスの版はプロセス全体の設定 (`skills/extraRoots/set`) で渡すので、会話ごとに違う版を使うには、プロセスを分ける必要がある。子プロセスを PID で止める後始末も、Claude Code の会話と同じ作りで済む
採らなかった案: 1 つの app-server に、すべての会話のスレッドを載せる (1 つのプロセスで複数のスレッドを同時に動かせるが、ハーネスの版を会話ごとに分けられない。プロセスが落ちると、すべての会話が止まる)

**起動と初期化**:

- 依存の `@openai/codex` が入れるプラットフォームのバイナリを、`app-server` の引数で直接起動する。起動を中継する node のプロセスを挟まない。PID で止めるためである
- 起動した PID は、Claude Code の子プロセスと同じく `runner/children` に書く。ランナーの再起動のときの止め方は `features/runtime.md`「ランナーの再起動」に従う
- 起動したら `initialize` (`clientInfo.name` は `sukuna`、`capabilities.experimentalApi` は真) を送り、応答のあと `initialized` を知らせる。アプリのツールと、バックグラウンドの端末の一覧と停止に、実験扱いの口を使うためである
- 1 行 1 件の JSON を読み、要求 (`id` と `method` を持つ)、応答 (`id` だけ)、知らせ (`method` だけ) に分ける。知らない知らせは読み飛ばす。読めない行は `warn` のログに残して読み飛ばす
- 起動の順は、`initialize` → `initialized` → (ハーネスがあれば) `skills/extraRoots/set` → `thread/start` か `thread/resume` である。ここまでは前の要求の応答を待ってから次を送る。それより後の要求 (`turn/start`、`turn/interrupt`、利用量の問い合わせなど) は、ほかの要求の応答を待たずに送る。停止を、時間のかかる問い合わせの後ろで待たせないためである
- 同じ `id` の応答が 2 回届いたら、2 回目を読み飛ばす。知らない `id` の応答も読み飛ばす
- プロセスが番の途中で終わったとき (標準出力が閉じる、終了コードを受ける) は、待っている要求をすべて失敗で解き、保留している質問と許可の確認を断る。番が動いていれば `turn_end` (`subtype` は `error_during_execution`) を出し、実行の出力を終える。`assistant_error` は出さない (出すと止まった理由が `api_error` になる)。app-server の標準エラーの最後の行は、`warn` のログに残す。ランナーは会話を `failed` (`error`) にする

**スレッドの設定**: 会話の実行を開くときと再開するときに、毎回同じものを渡す。

| 項目 | 値 |
| --- | --- |
| `cwd` | 会話の `cwd` |
| `model` | 「エージェントとモデルの選び方」の表のモデル。null なら渡さない |
| `model` | 「プロバイダーとモデルの選び方」の表のモデル。null なら渡さない |
| `approvalPolicy`、`sandbox` | 下の「許可の扱い」の表 |
| `developerInstructions` | 追加の指示 (`OpenParams.appendSystemPrompt`) のツール名を Codex 用に置き換えたもの (下の「アプリのツール」)。組み込みの指示は置き換えない |
| `dynamicTools` | 計画と履歴のツールを除くアプリのツール (下の「アプリのツール」)。新しいスレッドを作るときだけ渡す。分岐したスレッドと再開したスレッドは、作ったときのツールを引き継ぐ |
| `config.projects.<cwd>.trust_level` | `trusted` |
| `config.features.default_mode_request_user_input` | 真 (下の「質問と許可の確認」) |

- `config.projects` を渡すのは、Codex が書き込みのできる実行を始めたディレクトリを、ユーザーの `~/.codex/config.toml` に書き足すのを止めるためである。worktree を作るたびに設定ファイルが育つのを防ぐ
- 再開 (`thread/resume`) には `dynamicTools` を渡さない。動的なツールはスレッドに残り、計画と履歴のツールは実行を開くたびに渡す (DESIGN.md「既知の制約」)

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
理由: 開発者は、プロバイダーを替えても同じ値を選べ、同じ程度の確認を受ける。Codex には Claude Code と同じ名前の値が無いので、確認が出る操作が最も近い組を選ぶ
採らなかった案: プロバイダーごとに別の許可の扱いの値を持つ (プロバイダーを替えるたびに選び直しが要り、プロジェクトの既定の「確認しない」が崩れうる)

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
| 1 回きりの呼び出し | 短いプロセスで、`ephemeral` を真、`sandbox` を `read-only`、`approvalPolicy` を `never`、`baseInstructions` を `CompleteParams.system`、`cwd` をランナーの状態のディレクトリにしたスレッドを作る。`config` で、作業ディレクトリの文書、スキル、フック、プラグイン、メモリー、ツール、ウェブの検索を読ませない。`turn/start` に `prompt` と、`CompleteParams.model` (`small` / `medium` / `large`) に応じたモデルと effort を渡す (本書「エージェントとモデルの選び方」の「小さいモデル」「中くらいのモデルと大きいモデル」)。既定のモデルが無ければ、モデルも effort も渡さない。最後の `agentMessage` の文を返す。トークンは、最後に届いた `thread/tokenUsage/updated` の `total` から返す。入力は `inputTokens` から `cachedInputTokens` を引いた値、キャッシュの読み取りは `cachedInputTokens`、キャッシュの作成は `cacheWriteInputTokens` (無ければ 0)、出力は `outputTokens` である。`costUsd` は null、`model` は渡したモデル (渡さなければ null) を返す |
| 1 回きりの呼び出し | 短いプロセスで、`ephemeral` を真、`sandbox` を `read-only`、`approvalPolicy` を `never`、`baseInstructions` を `CompleteParams.system`、`cwd` をランナーの状態のディレクトリにしたスレッドを作る。`config` で、作業ディレクトリの文書、スキル、フック、プラグイン、メモリー、ツール、ウェブの検索を読ませない。`turn/start` に `prompt` と、`CompleteParams.model` (`small` / `medium` / `large`) に応じたモデルと effort を渡す (本書「プロバイダーとモデルの選び方」の「小さいモデル」「中くらいのモデルと大きいモデル」)。既定のモデルが無ければ、モデルも effort も渡さない。最後の `agentMessage` の文を返す。トークンは、最後に届いた `thread/tokenUsage/updated` の `total` から返す (入力は `inputTokens` から `cachedInputTokens` を引いた値) |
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
| `mcpServer/elicitation/request` で、承認を求めるもの (`_meta.codex_approval_kind` が `mcp_tool_call`) | Sukuna のアプリのツールは「アプリのツール」と「Codex で計画のツールを渡す」に従う。他は `onPermission` (`toolName` と `input` を渡す) | 許可なら受け入れ、拒否なら断る |
| ほかの `mcpServer/elicitation/request` | 呼ばない | 断る |

- 要求の `threadId` が会話のスレッドと違えば (サブエージェントのスレッド)、`fromSubagent` を真にする
- 開発者が答えるまで要求への応答を保留する。Codex は応答が届くまで待つ
- 秘密の回答の下書きは、画面のサーバーのメモリだけに置く。会話の記録と、待ちが消えた質問への指示には、秘密の回答を `(秘密の回答)` と書く。ランナーは下書きの版を使って、受付前の保存を検出する (`features/runtime.md`「画面のサーバーからランナーへの操作」)
- Codex には複数を選ぶ質問が無いので、`multi_select` はいつも偽である

**アプリのツール**:

- 計画と履歴のツールは「Codex で計画のツールを渡す」に従う。ほかのアプリのツール (`AppTool`) は、Sukuna でスレッドを作るときに `dynamicTools` (`type` は `function`) で渡す。名前は `sukuna__<name>`、入力の形は Zod のスキーマを JSON Schema に直したものにする
- app-server の要求 `item/tool/call` を受けたら、名前の `sukuna__` を外して `AppTool` を引き、`handler` を `OpenParams.context` で呼ぶ。結果は `{ contentItems: [{ type: "inputText", text }], success: !isError }` で返す
- その会話の種類に渡すツール (`features/conversation.md`「会話の種類ごとに渡すツール」) に無い名前には、`handler` を呼ばずに `success` を偽にして「このツールはこの会話では使えません: <name>」を返す。分岐したスレッドは元の会話のツールを引き継ぎ、スレッドに渡さない工程と PR の知らせのツールも AI から見えるためである
- アプリのツールには許可の確認を出さない。動的なツールは、Codex の承認の方針に関係なく呼ばれる
- 会話の記録では、アプリのツールの呼び出しを `mcp__sukuna__<name>` の名前で写す (「Codex の出力の写し方」)。会話の画面のアプリのツールの行の決まり (`features/conversation.md`) をそのまま使うためである
- アプリのツール名を Codex 用に置き換えるのは、追加の指示と今回届ける指示の中だけにする。計画と履歴のツールは `mcp__sukuna_timeline__<名前>` にする。ほかの `mcp__sukuna__<名前>` は、登録先に応じて `sukuna__<名前>` か `mcp__sukuna_import__<名前>` にする
- 自動で添える引用は、今回の指示と分けて扱う。本文を選んだ後でツール名を置き換えると、元の発言と異なる文になり、24,000 文字を超えることもある。引用内のツール名は変換しない。本文に「今回の指示:」と書かれていても、その文字列で境目を判定しない

CLI 履歴から分岐した Codex のセッションを再開するときは、計画と履歴のツールを除くアプリのツールを MCP サーバー `sukuna_import` に登録する。そのセッションから分岐したスレッドでも同じ中継を使う。動的なツールを追加できるのは新規のスレッドだけである。

- 登録先は会話の `codex_import_tools` で決める。Codex の引き継ぎを確定するときに真にし、その会話からスレッドを分岐するときも値を写す。エージェントを切り替えて別のセッションを始めるときは偽にする。
- 登録先は会話の `codex_import_tools` で決める。Codex の引き継ぎを確定するときに真にし、その会話からスレッドを分岐するときも値を写す。プロバイダーを切り替えて別のセッションを始めるときは偽にする。
- MCP の中継・トークン・会話の照合は「Codex で計画のツールを渡す」と同じ方式を使う。その会話の種類に渡すアプリのツールだけを公開し、呼び出し時にも同じ条件を確かめる。
- AI からは `mcp__sukuna_import__<名前>` で見える。対応を確かめた呼び出しの記録と結果は、通常のアプリのツールと同じ `mcp__sukuna__<名前>` の名前を使う。許可の確認を省く条件は、ランナーが登録したこのサーバーの、会話で使えるツールに限る。

決定: Sukuna で始めた Codex のスレッドには、計画と履歴を除くアプリのツールを `sukuna__<name>` の名前で渡す。CLI 履歴から分岐したスレッドでは中継を使う。AI に送る文の中の名前は、使う登録先に合わせる
理由: Codex は `mcp__` で始まるツールの名前を予約している。`mcp__sukuna__<name>` の名前では、動的なツールを登録できない (FEASIBILITY.md「PoC 結果 > codex-app-server」)。置き換えは機械的に決まるので、指示の文をエージェントごとに 2 通り持たずに済む
理由: Codex は `mcp__` で始まるツールの名前を予約している。`mcp__sukuna__<name>` の名前では、動的なツールを登録できない (FEASIBILITY.md「PoC 結果 > codex-app-server」)。置き換えは機械的に決まるので、指示の文をプロバイダーごとに 2 通り持たずに済む
採らなかった案: アプリのツールをすべて MCP サーバーとして渡す (計画と履歴以外のツールも呼び出し先と許可の扱いを変える必要がある)。名前空間 (`namespace` を `sukuna`) で渡す (AI から見える名前が確かめられておらず、指示の文の置き換え先が決まらない)

**ハーネスの渡し方**: 渡すものの表は `features/harness.md`「実行に渡すもの」が正本である。Codex の実物は次のとおりに渡す。

以下の `<ランタイムのディレクトリ>` は `<版のディレクトリ>/codex` で、無い古い版では版のディレクトリである (`features/harness.md`「実行に渡すもの」)。
1. ハーネスの版があれば、プロセスを起動するときに、端末用に入れた同じ名前のハーネスのスキルを止める設定を渡す。止めるのは、スキルの名前が `<ハーネスの名前>:` で始まり、パスが版のディレクトリの下に無いスキルである。設定は、スキルのパスごとの `skills.config` (`enabled` を偽) にする
2. `initialize` のあと、`skills/extraRoots/set` に版のディレクトリを渡す
3. 止めるスキルのパスは、版ごとに 1 度、指示を送らない app-server で `skills/extraRoots/set` と `skills/list` を呼んで求め、ランナーのメモリに覚える。ランナーの再起動で消え、次に要るときに求め直す

1. ハーネスの版があれば、プロセスを起動するときに、端末用に入れた同じ名前のハーネスのスキルを止める設定を渡す。止めるのは、スキルの名前が `<ハーネスの名前>:` で始まり、パスがランタイムのディレクトリの下に無いスキルである。設定は、スキルのパスごとの `skills.config` (`enabled` を偽) にする
2. 同じく起動するときに、版のサブエージェントの定義を設定の上書きで渡す。`<ランタイムのディレクトリ>/agents/<名前>.toml` ごとに、`agents.<名前>.config_file` にそのパスを渡す。端末の `~/.codex/config.toml` が同じ名前で端末用の定義を指していても、上書きが勝つ
3. `initialize` のあと、`skills/extraRoots/set` にランタイムのディレクトリを渡す
4. 止めるスキルのパスは、版ごとに 1 度、指示を送らない app-server で `skills/extraRoots/set` と `skills/list` を呼んで求め、ランナーのメモリに覚える。ランナーの再起動で消え、次に要るときに求め直す

Codex CLI 0.177.1 で skanehira/harness 0.2.0 の `codex/` を `skills/extraRoots/set` に渡すと、版のスキルが `skills/list` に並んだ。端末用のスキルを止め、版の TOML を起動引数で指定すると `harness-smoke-agent` が応答した (FEASIBILITY.md「PoC 結果 > codex-harness-runtime-dir」)。

- `init` の `plugins` には、`skills/list` にランタイムのディレクトリの下のスキルが 1 つでもあれば、`{ name: OpenParams.harness.name, path: <ランタイムのディレクトリ>, version: OpenParams.harness.version }` を入れる。無ければ空にし、`pluginErrors` に `skills/list` の失敗を入れる。使った版の記録は `features/harness.md`「使った版の記録」に従う
- `init` の `plugins` には、`skills/list` に版のディレクトリの下のスキルが 1 つでもあれば、`{ name: <ハーネスの名前>, path: <版のディレクトリ>, version: <plugin.json の version> }` を入れる。無ければ空にし、`pluginErrors` に `skills/list` の失敗を入れる。使った版の記録は `features/harness.md`「使った版の記録」に従う

決定: 端末用のハーネスは、スキルのパスごとに止める
理由: プラグインの名前で止める設定 (`plugins."harness@harness".enabled`) を起動の引数で渡しても、スキルの一覧から端末用のハーネスのスキルが消えなかった。パスごとの設定では消えた (FEASIBILITY.md「PoC 結果 > codex-app-server」)
採らなかった案: 端末用のハーネスを止めずに並べる (同じ名前のスキルが 2 つ並び、どちらの版で動いたかが記録と食い違う)

### Codex の出力の写し方

app-server の知らせを、`features/runtime.md`「Agent SDK を包む Port」の `AgentOutput` に写す。ツールの名前と入力は Claude Code の同じ働きのツールに合わせ、会話の画面の表示の決まりをそのまま使う。

写すのは、`threadId` が会話のスレッドの知らせだけである。ほかのスレッド (サブエージェント) の知らせは写さない。ただし、サブエージェントのスレッドの `turn/started` の番の ID だけは覚え、止めるときの `turn/interrupt` に使う。サブエージェントのスレッドの `thread/tokenUsage/updated` だけは、会話の実行が写しの部品の別の口に渡す。渡すのは、起動を写したスレッド (`subagent_started` の `taskId` に当たるスレッド) の知らせである。この口は、スレッドごとに `total` の最後の値だけを覚え、会話のスレッドの `total`・起点・番のトークン数には触れない。そのサブエージェントの `subagent_ended` を出すときに、覚えた値から `tokens` を作って出力に入れる (`features/runtime.md`「サブエージェントの記録」)。`tokens` の 4 つの値は、番の終わりの `usage` と同じ換算で `total` から作り、起点との差は取らない。写しの部品は実行ごとに作るので、覚えた値は実行を閉じると消える。番の ID を知らないサブエージェントは、実行を閉じるときにプロセスと一緒に止まる。サブエージェントの起動と終わりは、会話のスレッドの `collabAgentToolCall` の item から写す。サブエージェントのスレッドの番の終わりを、会話の番の終わりと取り違えないためである。
写すのは、`threadId` が会話のスレッドの知らせだけである。ほかのスレッド (サブエージェント) の知らせは写さない。ただし、サブエージェントのスレッドの `turn/started` の番の ID だけは覚え、止めるときの `turn/interrupt` に使う。番の ID を知らないサブエージェントは、実行を閉じるときにプロセスと一緒に止まる。サブエージェントの起動と終わりは、会話のスレッドの `collabAgentToolCall` の item から写す。サブエージェントのスレッドの番の終わりを、会話の番の終わりと取り違えないためである。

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
| `item/started`・`item/completed` | `mcpToolCall` | `tool_use` と `tool_result`。`sukuna_timeline` と `sukuna_import` に登録したアプリのツールは `mcp__sukuna__<名前>` とする (「アプリのツール」)。その他は `mcp__<サーバー>__<ツール>` とする |
| `item/started`・`item/completed` | `dynamicToolCall` | `tool_use` と `tool_result` (`name` は `mcp__sukuna__<name>`。`sukuna__` を外した名前に付ける) |
| `item/started`・`item/completed` | `webSearch` | `tool_use` と `tool_result` (`name` は `WebSearch`、`input` は `{ query }`) |
| `item/started` | `collabAgentToolCall` で、サブエージェントを起動するもの | `tool_use` (`name` は `Agent`、`input` は `{ prompt }`、`toolUseId` は item の `id`) |
| `item/completed` | `collabAgentToolCall` で、サブエージェントを起動するもの | `tool_result` (`content` は起動したスレッドの ID の一覧)。続けて、相手のスレッド (`receiverThreadIds`) ごとに `subagent_started` (`taskId` は相手のスレッドの ID、`toolUseId` は item の `id`、`prompt` は起動の引数、`description` は `prompt` の 1 行目の先頭 40 字、`background` は真)。最後に、動いているサブエージェントの集合の `background_tasks` |
| `item/completed` | `collabAgentToolCall` で、サブエージェントを閉じるか終わりを待つもの | 終わったサブエージェントごとに `subagent_ended` (`status` は `completed`。覚えた `total` があれば `tokens`)。最後に `background_tasks`。同じサブエージェントに 2 回は出さない |
| `item/completed` | `collabAgentToolCall` で、サブエージェントを閉じるか終わりを待つもの | 終わったサブエージェントごとに `subagent_ended` (`status` は `completed`)。最後に `background_tasks`。同じサブエージェントに 2 回は出さない |
| `item/started`・`item/completed` | `subAgentActivity` で、`kind` が終わりを表すもの | 上と同じ `subagent_ended`。`status` は、`completed` なら `completed`、`interrupted` なら `stopped`、失敗なら `failed`。最後に `background_tasks` |
| `thread/tokenUsage/updated` | | `context_usage` (`tokens` は `last` の `inputTokens`)。`total` は番の利用量のために覚える |
| `error` | `willRetry` が偽 | `assistant_error` |
| `turn/completed` | | 利用枠切れなら先に `rate_limit` (下の「利用枠」)。続けて `turn_end` |
| `account/rateLimits/updated` | | 利用枠の値を替える (下の「利用枠」) |

- `background_tasks` の集合は、起動して終わりを写していないサブエージェントの全部である。各要素は `taskId` が相手のスレッドの ID、`taskType` が `local_agent`、`subagentType` と `parentTaskId` が null、`description` が `subagent_started` と同じ、`ambient` が偽である。数え方は `features/runtime.md`「バックグラウンドのタスクの数」に従う
- `uuid` は、`tool_use` を `<toolUseId>:tool`、`tool_result` を `<toolUseId>:result` にする。1 つの item から複数の記録を出しても、記録の `sdk_uuid` が重ならないようにするためである
- `reasoning` の item と、ほかの知らない item は写さない
- `turn_end` は、`subtype` を番の `status` から決める (`completed` は `success`、`interrupted` は `error_during_execution`、`failed` は `error_during_execution`)。`usage` は、番の終わりまでに受けた最後の `total` から、起点の `total` を引いた差にする。起点は、番の `turn/started` より前に最後に受けた `total` で、どの番の知らせかは問わない (再開した直後は、それまでの累計が前の番の ID で届くため)。起点が無ければ、その番で最初に受けた知らせの `total` から `last` を引いた値を起点にする。入力は `inputTokens` から `cachedInputTokens` を引いた値、キャッシュの読み取りは `cachedInputTokens`、キャッシュの作成は `cacheWriteInputTokens` (無ければ 0)、出力は `outputTokens` である。`costUsd` は null にする。`durationMs` は番の `durationMs`、`apiDurationMs` は会話の前の番の終わりの記録の値に番の `durationMs` を足した累計 (前の記録が無ければ番の値) にする。`contextWindows` は `{ <モデル>: modelContextWindow }` にする
- `turn_end` の `terminalReason` は、番の `error.codexErrorInfo` が利用枠切れでない失敗なら `api_error`、それ以外は null にする

**利用枠**:

- 使う値は、`account/rateLimits/read` の応答と `account/rateLimits/updated` の `rateLimits` (Codex の利用枠) だけにする。区分ごとの値 (`rateLimitsByLimitId`) は使わない
- 窓は `windowDurationMins` で見分ける。300 分を 5 時間、10080 分を 7 日の窓として使う。使用率は `usedPercent`、戻る時刻は `resetsAt` (Unix 秒を 1000 倍) から得る。通知に窓、戻る時刻、利用枠切れの区分の欄が無ければ、最後に得た値を使う。完全な照会応答に窓が無ければ、その窓を消す
- `account/rateLimits/updated` を受けて、`status` か戻る時刻が前と変わったら、`rate_limit` を出す (`raw` は受けた `rateLimits`)。`status` は、`rateLimitReachedType` が null でなければ `rejected`、どれかの窓の使用率が 75 以上なら `allowed_warning`、ほかは `allowed` にする。`resetsAt` は使用率がいちばん高い窓の戻る時刻 (Unix 秒)、`rateLimitType`・`utilization`・`overageStatus`・`errorCode` は null にする。`rateLimitType` を null にするのは、Claude Code の窓の値を上書きしないためである。`rateLimitReachedType` がクレジット切れ (`workspace_owner_credits_depleted`・`workspace_member_credits_depleted`) なら、`errorCode` を `credits_required` にする。時刻を待っても戻らないので、自動では再開しない
- 番が `usageLimitExceeded` で失敗したら、`turn_end` の前に `rate_limit` (`status` は `rejected`、`resetsAt` は使用率が 100 の窓の戻る時刻のうち最も早いもの (Unix 秒)、ほかは上と同じ) を出す。`apiKeySpendLimitExceeded`・`projectSpendLimitExceeded`・`organizationSpendLimitExceeded` なら、`errorCode` を `credits_required` にした `rate_limit` を出す。利用枠切れの判定は DESIGN.md「既知の制約」の規則に従い、Claude Code の利用枠のイベントと同じに扱う
- `rateLimitExceeded` は、Codex が自分で再試行する一時の失敗なので、利用枠切れにしない
- 利用枠の値の持ち方と画面への出し方は `features/status-line.md`「利用枠の取り方」に従う。Codex の会話の `rate_limit` は、利用量の画面の利用枠の状態 (`settings` の `usage.rate_limit`) には保存しない。利用量の画面は Codex の利用枠の状態を出さず、Codex のトークン数だけを出す (`features/project-settings.md`「利用量」)
- 利用枠の値の持ち方と画面への出し方は `features/status-line.md`「利用枠の取り方」に従う。Codex の会話の `rate_limit` は、利用量の画面の利用枠の状態 (`settings` の `usage.rate_limit`) には保存しない。利用量の画面は Codex に対応しない (`features/project-settings.md`「利用量」)

### エージェントごとのタイムラインの扱い
### プロバイダーごとのタイムラインの扱い

どのエージェントでも、アプリのツールを実行に渡し、呼び出しと結果を共通の会話の記録に写す。ツールなしの 1 回きりの呼び出しで定期レポートを作れる。木の組み立て、催促の判定、報告の時計と保存は共通で持つ (`features/work-monitor.md`「タイムラインの読み方」「計画の催促」「概要と定期レポートの生成」)。
どのプロバイダーでも、アプリのツールを実行に渡し、呼び出しと結果を共通の会話の記録に写す。ツールなしの 1 回きりの呼び出しで定期レポートを作れる。木の組み立て、催促の判定、報告の時計と保存は共通で持つ (`features/work-monitor.md`「タイムラインの読み方」「計画の催促」「定期レポートの生成」)。

| エージェント | 組み込みの計画ツール | 番の途中の催促 | サブエージェントの計画 |
| プロバイダー | 組み込みの計画ツール | 番の途中の催促 | サブエージェントの計画 |
| --- | --- | --- | --- |
| Claude Code | `disallowedTools` に `TodoWrite`、`TaskCreate`、`TaskUpdate`、`TaskList`、`TaskGet` を渡す | 主の AI の要求の開始とツール終了を検出し、次の要求に補足を渡す | 会話に保存した呼び出しと結果を使う |
| Codex | `update_plan` は残る。追加の指示は sukuna のツールを計画と進捗の記録先に指定する | 実行を開くときの指示を使う。現行の出力が知らせるのは番の開始なので、モデルへの要求の回数には使わない | 別スレッドのツールは会話の記録に入らない。会話の AI が sukuna のツールを呼んで更新する |
| DeepSeek Harness | `tool-todo` の行を無効にして組み込みの計画ツール (`todo_write`) を外す。追加の指示は sukuna のツールを計画と進捗の記録先に指定する | 主の AI の要求の開始とツール終了を検出し、dsh が次のステップのモデルへの入力に足す補足で渡す (下の「DeepSeek Harness で計画の催促を届ける」) | dsh のサブエージェントのツールは会話の記録に入らない。会話の AI が sukuna のツールを呼んで更新する |
| 今後足すエージェント | 外せる場合は実行の設定で外す。外せない場合は sukuna のツールを使う指示を渡す | 主の AI の要求を数え、動いている同じ番へ補足を安全に渡せる場合に対応する。それ以外は実行を開くときの指示を使う | 会話に記録した呼び出しと結果を使う。記録に無ければ会話の AI が更新する |
| 今後足すプロバイダー | 外せる場合は実行の設定で外す。外せない場合は sukuna のツールを使う指示を渡す | 主の AI の要求を数え、動いている同じ番へ補足を安全に渡せる場合に対応する。それ以外は実行を開くときの指示を使う | 会話に記録した呼び出しと結果を使う。記録に無ければ会話の AI が更新する |

- 実行中の催促は任意の機能である。対応しない実装は催促の口を公開しない。Codex の `turn/steer` は「Codex の実行」の指示の送信に使い、催促には使わない
- Codex の計画ツールは、既存のスレッドを再開するときも渡せるように「Codex で計画のツールを渡す」の方法で渡す

#### DeepSeek Harness で計画の催促を届ける

DeepSeek Harness の会話でも、主の AI が番の途中で催促を受け取る。Claude Code と同じ「この会話には sukuna の計画がまだありません」と「sukuna の計画がしばらく更新されていません」の催促を、次の流れで届ける。

1. ランナーは、実行を開くたびに、dsh の実行の設定の層に催促の処理の行 (`id: dsh-reminders`) を足し、ランナーのソケットのパスと実行ごとの一時トークンと中継の入口のパスを環境変数で渡す (`features/deepseek-harness.md`「計画の催促を届ける設定の層」)
2. 処理は、主の AI のセッションで、ステップの始まりとツールの終わりを検出し、中継を通してランナーに催促が要るかを尋ねる。サブエージェントのセッションには当てない
3. ランナーは、`features/work-monitor.md`「計画の催促」の表で要否を決め、催促の文を返す。返らなければ何も付けない
4. 返った文は、そのステップのツールの結果の後にモデルへ渡す補足 (`additionalContexts`) になり、次のステップの前にモデルへの入力に足される。補足は、dsh の `repeat-tool-reminder` と同じく、会話の発言や預かった指示と区別できる出所 (`source`) と 1 行の要約を持つ。会話の発言や預かった指示としては保存しない

- ツールの成功は、dsh の `tools/post-execute` に渡された結果 (`result`) の `isError` と、後ろの処理の判定 (`next()` の `kind` が `block` でない) で決める。結果の記録 (`tool/result`) は `tools/post-execute` の後に保存されるので、記録を待たずに成功を決める。dsh のツールの失敗と、ランナーが断ったツールの呼び出しは、成功として数えない
- 催促の処理は、ツールの実行を止めたり、結果を差し替えたりしない。判断はランナーが持つ。dsh 側の処理は、数えることと、返った文を届けることだけをする。ランナーが 5 秒以内に答えないときは、催促を付けずにツールの結果をそのまま返す
- モデルの一覧を取る起動と、1 回きりの呼び出し (題名の要約・定期レポート・タスクの分類) には、催促の処理を登録しない
- 要求と応答の形、環境変数、中継の入口、サブエージェントのセッションと見分け方は `features/deepseek-harness.md`「計画の催促を届ける設定の層」「`POST /dsh/reminders`」「計画の催促の判断」が持つ

決定: dsh の催促は、ツールの結果に付ける補足 (`tools/post-execute` の `additionalContexts`) で届ける
理由: dsh の `repeat-tool-reminder` と同じ仕組みで、次のステップのモデルへの入力に足せる。ACP の `session/prompt` は番の実行中に重ねて送れない (`a prompt is already in flight`) ので、実行中のモデルに文を届けるには、この口しか無い
採らなかった案: 番が終わったところで `session/prompt` で follow-up を送る (モデルが作業を終えた後に知らせることになり、進行中のタイムラインに出ない。dsh は番の実行中の `session/prompt` を断る)

#### Codex で計画のツールを渡す

決定: Codex では、計画と履歴のツールを各実行で登録する MCP サーバー `sukuna_timeline` から使う。
理由: `thread/resume` には動的ツールを追加する欄が無い。この方法なら、既存のスレッドを同じ ID で再開できる。
採らなかった案: 計画と履歴のツールも `thread/start` の `dynamicTools` で渡す。更新前に作ったスレッドではツールを使えない。

1. Codex アダプターは、実行ごとにランナーのメモリに接続用の一時トークンを発行し、呼び出し元の会話に結び付ける
2. 新規・再開の両方で、`config.mcp_servers.sukuna_timeline` に stdio の中継を指定する。Node.js で中継専用の入口を実行し、稼働中のランナーの Unix ソケットへ接続する
3. 中継は `initialize`、`tools/list`、`tools/call` を扱う。ツールの定義と実行は Unix ソケット経由でランナーに求める。設定の `required` を真にする。接続に失敗したら、既存の起動失敗の経路で知らせる。再開では `threadId` に会話の既存の ID を使う
4. Unix ソケットの MCP 中継専用の IPC は、トークンに結び付けた会話だけを扱う。台帳には期限を設けず、実行を閉じるときに取り消す。トークンは中継の環境に渡し、会話の記録やログには書かない
5. `sukuna_timeline` で公開し、許可の確認を省くのは `timeline_tasks`、`timeline_read`、`history_search`、`history_read` の 4 つに限る。アダプターは主のスレッドの呼び出しを、共通名 `mcp__sukuna__<名前>` で記録する

- 中継はツールの成否を MCP の応答に入れ、`structuredContent.sukunaAccepted` にも真偽を入れる。アダプターは、エラーが無く、`completed` と真の値が揃ったときだけ `tool_result` に成功を記録する。接続や検査に失敗した呼び出しを計画の木に反映させない
- この 4 つは `dynamicTools` にも `sukuna_import` にも登録しない。ほかのアプリのツールの登録と許可は「アプリのツール」に従う
- 候補の取得、分岐だけを行う呼び出し、定期レポートなどの 1 回きりの呼び出しには、このサーバーを渡さない。分岐後の実行を開くときに渡す
- 中継の起動にはランナーと同じ Node.js の絶対パスを使う。開発と本番では、ランナーの入口と同じディレクトリにある `timeline-mcp-relay.mjs` を使う
- 中継は Unix ソケットだけを使う。Codex のユーザー設定を書き換えず、実行の設定だけに中継を入れる
- 外部の契約は、[Codex App Server](https://developers.openai.com/codex/app-server) のスレッド再開と、[Codex の MCP 設定](https://developers.openai.com/codex/mcp) の stdio の項に従う

### 作業の見張りで使えないもの

- サブエージェントのツールの記録: タイムラインへの反映は「エージェントごとのタイムラインの扱い」に従う
- サブエージェントのツールの記録: タイムラインへの反映は「プロバイダーごとのタイムラインの扱い」に従う
- 料金の目安: Codex は料金を知らせないので、Codex の会話の `turn_end` の料金は null になる。ステータス行の料金の要素は出ず、利用量の料金の目安は null の番を数えない
- 経過時間: Codex は API の応答を待った時間を知らせないので、Codex の会話の経過時間は、番の始まりから終わりまでの時間 (質問や許可の確認を待った時間を含む) の累計になる
- バックグラウンドの端末: Codex の会話の裏の作業として数えるのは、動いているサブエージェントだけである。番が終わっても残るコマンドの端末は数えず、停止と実行を閉じるときに止める
- 使えないアプリのツール: Codex の会話の AI には、その会話の種類に渡さないアプリのツールも見える。呼ぶと、ランナーが断る (「アプリのツール」)
- DeepSeek Harness の会話で使えないものは `features/deepseek-harness.md`「使えないもの」に従う

## API

### `PUT /api/conversations/:id/provider`

### `PUT /api/conversations/:id/agent`

- 要求は `{ agent: "claude" | "codex" | "dsh", apiProvider: "spark" | "ollama-cloud" | "deepseek-cloud" | null, expectedRevision: number }`。変更の番号は、会話の状態の `agentRevision` から送る。`agent` が `dsh` なら `apiProvider` は null にできない。ほかのエージェントなら null でなければならない
- `GET /api/conversations/:id` の `conversation` に `agentRevision` と `agentSwitchBlocked` を含める。後者に保存済みの状態から分かる変更不可の理由を入れ、理由が無ければ null とする。ランナーは、締めくくりの予約など実行中に分かる条件も保存の直前に照合する。
- 保存済みの状態で変更できる場合は、`GET /api/conversations/:id` の応答に `agentSwitchPreview` を含める。`handoff` は引き継ぐ発言があるときに真、`discardsAnswers` は未回答の選択式の質問か許可の確認が残っているときに真である。
- 要求は `{ provider: "claude" | "codex", expectedRevision: number }`。変更の番号は、会話の状態の `providerRevision` から送る。
- 成功は 200 と `{ provider, providerRevision }`。現在値と同じ要求は、同じ値と番号で返し、記録を増やさない。現在と別の値に変更する要求で番号が一致しなければ 409 とする。
- 400 `invalid_input` は値の範囲外。404 `not_found` は会話が無い。409 `conflict` は変更条件を満たさないか表示が古い。503 `runner_unavailable` はランナーに接続できない場合。切り替え前の条件を満たさない場合は「会話の設定」の理由を返す。
- `GET /api/conversations/:id` の `conversation` に `providerRevision` と `providerSwitchBlocked` を含める。後者に保存済みの状態から分かる変更不可の理由を入れ、理由が無ければ null とする。ランナーは、締めくくりの予約など実行中に分かる条件も保存の直前に照合する。
- 保存済みの状態で変更できる場合は、`GET /api/conversations/:id` の応答に `providerSwitchPreview` を含める。`handoff` は引き継ぐ発言があるときに真、`discardsAnswers` は未回答の選択式の質問か許可の確認が残っているときに真である。
- 成功後、会話のイベントと `changed` を既存の購読へ流す。取得した番号が現在の表示より古い場合は応答を反映しない。同じ番号の取得が重なった場合は、先に始めた取得の応答で後の応答を上書きしない。
- ランナーが変更の要求を受け付けない旧版なら、画面の API は 503 を返し、ランナーの更新を案内する。旧版の画面は新しい区切りを処理できないため、接続し直したときのアプリの更新通知から再読み込みする (`features/operations.md`「更新」)。

#### 指示を送る画面が確認したエージェント
#### 指示を送る画面が確認したプロバイダー

| 対象の操作 | 送る値 |
| --- | --- |
| 指示を送る・割り込む・届く前の指示を届ける・取り消した指示を戻す | `POST /api/conversations/:id/messages` の `expectedAgentRevision` |
| ストックの指示や質問を送る | `POST /api/conversations/:id/stock/send` の `expectedAgentRevision` |
| 指示を送る・割り込む・届く前の指示を届ける・取り消した指示を戻す | `POST /api/conversations/:id/messages` の `expectedProviderRevision` |
| ストックの指示や質問を送る | `POST /api/conversations/:id/stock/send` の `expectedProviderRevision` |

- 画面は、操作した時点で表示していた `agentRevision` を送る。ランナーは、会話の直列処理で受付を確定する前に照合する。番号が省略された要求は 0 として扱う。
- 先に受け付けた送信を通信の失敗で送り直した場合は、照合する前に既存の受付結果を返す。未受付の要求で番号が異なる場合は、`409 conflict` と「エージェントが変更されました。送り先を確認して、もう一度送ってください。」を返す。
- 画面は、操作した時点で表示していた `providerRevision` を送る。ランナーは、会話の直列処理で受付を確定する前に照合する。番号が省略された要求は 0 として扱う。
- 先に受け付けた送信を通信の失敗で送り直した場合は、照合する前に既存の受付結果を返す。未受付の要求で番号が異なる場合は、`409 conflict` と「プロバイダーが変更されました。送り先を確認して、もう一度送ってください。」を返す。
- この 409 では、番を始めず、書きかけ・添付・ストックを保つ。画面は会話を読み直し、送り先を表示する。自動では送り直さない。

### `GET /api/agents/:agent/models`
### `GET /api/providers/:provider/models`

エージェントのモデルの一覧を返す。設定の画面のモデルの行の選択肢に使う。
プロバイダーのモデルの一覧を返す。設定の画面のモデルの行の選択肢に使う。

- `:agent` は `claude`・`codex`・`dsh`。ほかの値は 404 `not_found`
- 応答 200: `{ models: { id: string; displayName: string; isDefault: boolean; apiProvider: string | null }[]; apiProviders: { id: string; available: boolean }[] }`。`claude` は `opus`・`sonnet`・`haiku` の 3 つで、`isDefault` はどれも偽
- ランナーが一覧を取れなければ 502 `models_failed` を返す。`message` は「<エージェントの画面の名前> のモデルの一覧を読めませんでした: <理由>」とする。ランナーにつながらなければ、DESIGN.md「エラー応答」の決まりに従う
- `:provider` は `claude` か `codex`。ほかの値は 404 `not_found`
- 応答 200: `{ models: { id: string; displayName: string; isDefault: boolean }[] }`。`claude` は `opus`・`sonnet`・`haiku` の 3 つで、`isDefault` はどれも偽
- ランナーが一覧を取れなければ 502 `models_failed` (`message` は「Codex のモデルの一覧を読めませんでした: <理由>」)。ランナーにつながらなければ、DESIGN.md「エラー応答」の決まりに従う

ランナーの口は `GET /agents/:agent/models` で、同じ形を返す。
ランナーの口は `GET /providers/:provider/models` で、同じ形を返す。

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| エージェントの値の Zod のスキーマと画面の名前 | 共有 | `src/shared/agent.ts` | 作る |
| `projects.agent` は null を許し、列の既定も null にする。`conversations.agent` は `claude` を既定にして、null を許さない (SQL は `src/shared/db/migrations/` に Drizzle Kit が作る) → projects, conversations | 共有 | `src/shared/db/schema.ts` | 足す |
| `AgentPort` の呼び出しに `agent` を足す。`models()` を足す。`OpenParams.model` を文字列にする。`turn_end` の `costUsd` を null も許す形にする。`prompt_started` と `resumeAt` に番の ID を足す | ドメイン | `src/runner/modules/conversation/domain/agent-port.ts` | 足す |
| 呼び出しの `agent` で実物を選ぶ `AgentPort` | アダプター | `src/runner/modules/conversation/adapter/agent-router.ts` | 作る |
| 会話の行を作るときの `agent` の決め方と、実行を開くときのモデルの決め方 (「エージェントとモデルの選び方」) | ユースケース | `src/runner/modules/conversation/usecase/start.ts`、`src/runner/modules/conversation/usecase/run-options.ts`、`src/runner/modules/conversation/usecase/fork.ts` | 足す |
| 会話の `agent` の読み書き → conversations | アダプター | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/runner/modules/conversation/domain/conversation-store.ts` | 足す |
| プロバイダーの値の Zod のスキーマと画面の名前 | 共有 | `src/shared/provider.ts` | 作る |
| `projects.provider` と `conversations.provider` の列と、列を足すマイグレーション (既定は `claude`。SQL は `src/shared/db/migrations/` に Drizzle Kit が作る) → projects, conversations | 共有 | `src/shared/db/schema.ts` | 足す |
| `AgentPort` の呼び出しに `provider` を足す。`models()` を足す。`OpenParams.model` を文字列にする。`turn_end` の `costUsd` を null も許す形にする。`prompt_started` と `resumeAt` に番の ID を足す | ドメイン | `src/runner/modules/conversation/domain/agent-port.ts` | 足す |
| 呼び出しの `provider` で実物を選ぶ `AgentPort` | アダプター | `src/runner/modules/conversation/adapter/provider-router.ts` | 作る |
| 会話の行を作るときの `provider` の決め方と、実行を開くときのモデルの決め方 (「プロバイダーとモデルの選び方」) | ユースケース | `src/runner/modules/conversation/usecase/start.ts`、`src/runner/modules/conversation/usecase/run-options.ts`、`src/runner/modules/conversation/usecase/fork.ts` | 足す |
| 会話の `provider` の読み書き → conversations | アダプター | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/runner/modules/conversation/domain/conversation-store.ts` | 足す |
| 会話の設定の API、入力の検査、画面とランナー間の中継 | 共有・API ハンドラ | `src/shared/conversation/api.ts`、`src/shared/ipc.ts`、`src/server/modules/conversation/adapter/http.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts` | 足す |
| エージェント変更の直列処理と履歴から作る引き継ぎ | ユースケース | `src/runner/modules/conversation/usecase/switch-agent.ts` | 作る |
| 引き継ぎと履歴ツールに使う発言の抽出、質問と回答の整形、引き継ぐ本文の文字数の制限 | 共有 | `src/shared/conversation/sqlite-agent-switch.ts`、`src/shared/conversation/answers.ts`、`src/shared/conversation/agent-handoff.ts` | 足す |
| 引き継ぐ引用と今回の指示を区別し、Codex に渡す指示だけのツール名を変換する | ユースケース・アダプター | `src/runner/modules/conversation/usecase/switch-agent.ts`、`src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| プロバイダー変更の直列処理と履歴から作る引き継ぎ | ユースケース | `src/runner/modules/conversation/usecase/switch-provider.ts` | 作る |
| 引き継ぎと履歴ツールに使う発言の抽出、質問と回答の整形、引き継ぐ本文の文字数の制限 | 共有 | `src/shared/conversation/sqlite-provider-switch.ts`、`src/shared/conversation/answers.ts`、`src/shared/conversation/provider-handoff.ts` | 足す |
| 引き継ぐ引用と今回の指示を区別し、Codex に渡す指示だけのツール名を変換する | ユースケース・アダプター | `src/runner/modules/conversation/usecase/switch-provider.ts`、`src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| 変更の番号の読み出し、会話と区切りの保存、公開する変更条件 | インフラ | `src/runner/modules/conversation/domain/conversation-store.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/shared/conversation/sqlite-public-conversation.ts`、`src/shared/events.ts` | 足す |
| 変更前の未回答の質問と許可の確認を閉じる。古い要求は断る | 共有・API ハンドラ・ユースケース | `src/shared/conversation/sqlite-question.ts`、`src/server/modules/conversation/adapter/message-routes.ts`、`src/runner/modules/conversation/usecase/answers.ts` | 足す |
| 変更番号つきの指示とストックの送信、競合時の再取得 | 共有・API ハンドラ・ユースケース | `src/shared/conversation/api.ts`、`src/shared/ipc.ts`、`src/server/modules/conversation/adapter/message-routes.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts`、`src/runner/modules/stock/usecase/send-stock.ts` | 足す |
| 開いている Codex の実行に裏の端末が残っていないか調べる | Port とアダプター | `src/runner/modules/conversation/domain/agent-port.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| エージェント変更後の利用量と状況の表示 | ユースケース・API ハンドラ | `src/runner/modules/conversation/usecase/status-line.ts`、`src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| プロバイダー変更後の利用量と状況の表示 | ユースケース・API ハンドラ | `src/runner/modules/conversation/usecase/status-line.ts`、`src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| 最初の入力の組み立てと、区切りを越える再開点・取り消し・分岐の制限 | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/usecase/retract.ts`、`src/runner/modules/conversation/usecase/fork.ts`、`src/runner/modules/stock/usecase/start-stock-thread.ts` | 足す |
| PC とスマホが共用する設定フォーム。引き継ぎの案内には本文を切り詰める処理と同じ上限を使う | UI | `src/front/components/conversation/ConversationSettings.tsx` | 足す |
| 見出しと「…」からフォームを開く操作、キーの案内、更新の取得と区切りの表示 | UI | `src/front/pages/conversation/ConversationPage.tsx`、`src/front/lib/conversation/keymap.ts`、`src/front/buffer/keymap/defaults.ts`、`src/front/lib/conversation/workspace.tsx`、`src/front/lib/conversation/api.ts`、`src/front/lib/conversation/conversation-store.ts`、`src/front/lib/conversation/lines.ts`、`src/front/phone/screens/ConversationScreen.tsx` | 足す |
| 小さいモデルの呼び出しに会話の `agent` を渡す | ユースケース | `src/runner/modules/conversation/usecase/summarize-title.ts` | 足す |
| スキルの一覧の覚え方を、プロジェクトとエージェントの組で分ける | アダプター | `src/runner/modules/conversation/adapter/command-cache.ts` | 足す |
| 小さいモデルの呼び出しに会話の `provider` を渡す | ユースケース | `src/runner/modules/conversation/usecase/summarize-title.ts` | 足す |
| スキルの一覧の覚え方を、プロジェクトとプロバイダーの組で分ける | アダプター | `src/runner/modules/conversation/adapter/command-cache.ts` | 足す |
| app-server のプロセスの起動、JSON-RPC の読み書き、要求への応答 | アダプター | `src/runner/modules/conversation/adapter/codex-rpc.ts` | 作る |
| Codex の実物 (`AgentPort` の各操作、スレッドの設定、許可の扱いの写し方、質問と許可の確認、アプリのツール、ハーネスの渡し方、利用枠) | アダプター | `src/runner/modules/conversation/adapter/codex-app-server.ts` | 作る |
| app-server の知らせを `AgentOutput` に写す (「Codex の出力の写し方」) | アダプター | `src/runner/modules/conversation/adapter/codex-mapping.ts` | 作る |
| app-server の知らせと要求の Zod のスキーマ (使う項目だけ。知らない項目を許す) | アダプター | `src/runner/modules/conversation/adapter/codex-protocol.ts` | 作る |
| app-server の子プロセスの PID の記録と、再起動のときの止め方 | アダプター | `src/runner/modules/conversation/adapter/child-processes.ts` | 足す |
| 組み立てで、2 つの実物とエージェントの振り分けをつなぐ。`GET /agents/:agent/models` を受ける | インフラ | `src/runner/app.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts`、`src/shared/ipc.ts` | 足す |
| `GET /api/agents/:agent/models` のハンドラ | API ハンドラ | `src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| エージェントの検査と保存、選択時のエージェントの照合、エージェントを替えたときのモデルのリセット。`projectSettingsFields` の `agent`・`apiProvider`・`model` に `.nullable()` を付ける | 共有、ユースケース、API ハンドラ | `src/shared/api/project.ts`、`src/server/modules/workspace/usecase/update-project.ts`、`src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| 全体の値の読み出しと、`expectedAgent` の照合 | ユースケース | `src/server/modules/workspace/usecase/update-project.ts`、`src/server/modules/workspace/domain/project-settings.ts` | 足す |
| 設定の読み直しと保存応答の反映、読み直し中のモデルの送信保留。エージェントを変えないときは `agent` と `apiProvider` を送らない (`project-setting-values.prop.test.ts` の性質を同じ形に直す) | UI | `src/front/components/settings/project-details.ts`、`src/front/components/settings/project-setting-values.prop.test.ts` | 足す |
| 組み立てで、2 つの実物とプロバイダーの振り分けをつなぐ。`GET /providers/:provider/models` を受ける | インフラ | `src/runner/app.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts`、`src/shared/ipc.ts` | 足す |
| `GET /api/providers/:provider/models` のハンドラ | API ハンドラ | `src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| プロバイダーの検査と保存、選択時のプロバイダーの照合、プロバイダーを替えたときのモデルのリセット | 共有、ユースケース、API ハンドラ | `src/shared/api/project.ts`、`src/server/modules/workspace/usecase/update-project.ts`、`src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| 設定の画面のプロバイダーの行と、プロバイダーごとのモデルの選択肢 | UI | `src/front/components/settings/project-setting-values.ts`、`src/front/components/settings/project-section.tsx` | 足す |
| 設定の読み直しと保存応答の反映、読み直し中のモデルの送信保留 | UI | `src/front/components/settings/project-details.ts` | 作る |
| `turn_end` の `cost_usd` の null と、`user_message` の `retract.turn_id` のスキーマ | 共有 | `src/shared/events.ts` | 足す |
| 利用枠をエージェントごとに持つ形 (`GET /api/usage/windows` と配信の `usage_windows` の形) | 共有 | `src/shared/status-line.ts`、`src/shared/ws.ts` | 足す |
| 利用枠の問い合わせと保存を、エージェントごとのキー (`usage.windows.codex`) に分ける。Codex の会話の `rate_limit` は `usage.rate_limit` に保存しない → settings | ユースケース | `src/runner/modules/conversation/usecase/usage-windows.ts`、`src/runner/modules/conversation/usecase/record-rate-limit.ts` | 足す |
| 実行を開くときに `OpenParams.agent` とモデルを渡し、候補の一覧をプロジェクトとエージェントの組で覚える | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| ストックのスレッドを作るときに、元の会話のエージェントを写して分岐する | ユースケース | `src/runner/modules/stock/usecase/start-stock-thread.ts` | 足す |
| `GET /api/usage/windows` のエージェントごとの形と、`GET /api/usage` の料金が null の番を除く集計 | API ハンドラ | `src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| ステータス行の利用枠の要素を、エージェントの名前を付けて並べる。料金が null なら料金の要素を出さない | UI | `src/front/lib/status-line/format.ts`、`src/front/lib/status-line/use-status-line.ts`、`src/front/lib/status-line/api.ts` | 足す |
| 偽物が `OpenParams` の `agent` を覚え、`models()` に台本の一覧を返す。切り替えのテストでエージェントごとに違う返答を返せるようにする | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| 利用枠をプロバイダーごとに持つ形 (`GET /api/usage/windows` と配信の `usage_windows` の形) | 共有 | `src/shared/status-line.ts`、`src/shared/ws.ts` | 足す |
| 利用枠の問い合わせと保存を、プロバイダーごとのキー (`usage.windows.codex`) に分ける。Codex の会話の `rate_limit` は `usage.rate_limit` に保存しない → settings | ユースケース | `src/runner/modules/conversation/usecase/usage-windows.ts`、`src/runner/modules/conversation/usecase/record-rate-limit.ts` | 足す |
| 実行を開くときに `OpenParams.provider` とモデルを渡し、候補の一覧をプロジェクトとプロバイダーの組で覚える | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| ストックのスレッドを作るときに、元の会話のプロバイダーを写して分岐する | ユースケース | `src/runner/modules/stock/usecase/start-stock-thread.ts` | 足す |
| `GET /api/usage/windows` のプロバイダーごとの形と、`GET /api/usage` の料金が null の番を除く集計 | API ハンドラ | `src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| ステータス行の利用枠の要素を、プロバイダーの名前を付けて並べる。料金が null なら料金の要素を出さない | UI | `src/front/lib/status-line/format.ts`、`src/front/lib/status-line/use-status-line.ts`、`src/front/lib/status-line/api.ts` | 足す |
| 偽物が `OpenParams` の `provider` を覚え、`models()` に台本の一覧を返す。切り替えのテストでプロバイダーごとに違う返答を返せるようにする | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| `@openai/codex` を版を固定して依存に足す | 共有 | `./package.json` | 足す |

| 起動設定と許可、MCP ツールの出力を会話の記録に写す | アダプター | `src/runner/modules/conversation/adapter/codex-app-server.ts`, `src/runner/modules/conversation/adapter/codex-mapping.ts` | 足す |
| サブエージェントのスレッドの `thread/tokenUsage/updated` を、会話のスレッドでない知らせを捨てる前に、別の口で写しに渡す。写しはスレッドごとの `total` を覚え、`subagent_ended` の `tokens` に入れる。1 回きりの呼び出しが `Completion` を返す | アダプター | `src/runner/modules/conversation/adapter/codex-mapping.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| stdio の中継の入口と、ランナーでの会話ごとの接続の管理 | アダプター | `src/runner/timeline-mcp-relay.mjs`, `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 作る |
| 中継のビルドと Unix ソケット IPC の配線 | 配線・アダプター | `./vite.config.ts`, `src/runner/main.ts`, `src/runner/app.ts`, `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 足す |
| 呼び出しの `agent` で dsh の実物も選ぶ。dsh のモデルの一覧を 1 分覚える | アダプター | `src/runner/modules/conversation/adapter/agent-router.ts` | 足す |
| 会話の設定の API の `apiProvider` と、モデルの一覧の `apiProvider`・`apiProviders` | 共有・API ハンドラ | `src/shared/conversation/api.ts`、`src/shared/agent.ts`、`src/server/modules/conversation/adapter/http.ts`、`src/server/modules/workspace/adapter/project-routes.ts` | 足す |
| プロジェクトの `apiProvider` と `expectedApiProvider` の検査と保存 → projects | 共有・ユースケース | `src/shared/api/project.ts`、`src/server/modules/workspace/usecase/update-project.ts` | 足す |
| 会話の設定の変更と、モデルの一覧の `apiProviders` をランナーの口で受け渡す | 共有・アダプター | `src/shared/ipc.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts` | 足す |
| DeepSeek Harness の会話の発言を取り消せない種類にし、取り消しの操作を断る (`features/runtime.md`「送った発言の取り消し」) | ユースケース | `src/runner/modules/conversation/usecase/send.ts`、`src/runner/modules/conversation/usecase/retract.ts` | 足す |
| DeepSeek Harness の会話の `session_cwd` を保存し、実行を開く前に現在の `cwd` と違えば `session_restarted` を記録して、直近の発言を渡した新しい会話を始める (`features/deepseek-harness.md`「起動と初期化」) → conversations, conversation_events | ユースケース・インフラ | `src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 利用量の集計から DeepSeek Harness の番を外す (`features/deepseek-harness.md`「使えないもの」) | API ハンドラ | `src/server/modules/conversation/adapter/usage-routes.ts` | 足す |
| 偽物が `OpenParams` の `apiProvider` を覚え、`setApiProvider()` を持ち、`dsh` の `models()` に接続先ごとの候補と `available` を返す | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |

## エッジケースの決定

2. 上限・境界値: モデルの一覧は、Codex は 10 分、DeepSeek Harness は 1 分覚え (`dsh.path` が変われば捨てる)、8 秒で読み終わらなければ失敗にする。一覧だけを取る呼び出しは 30 秒、利用量の問い合わせは 10 秒で失敗にする。閉じるときは SIGTERM から 5 秒で SIGKILL にする
3. エラー時に利用者へ見えるもの: DeepSeek Harness のエラーの見え方は `features/deepseek-harness.md`「エッジケースの決定」に従う。Codex CLI にログインしていないときと、app-server が起動できないときは、会話を `failed` (`error`) にする。止まった理由の説明は `features/conversation.md`「状態と止まった理由」に従い、ログインしていないときは「認証に失敗しました。この Mac の Codex にログインし直してください」を出す。会話を失敗に移すので、AI 側の知らせは出さない (`features/notices.md`)。保存したモデルが一覧に無くなったときは、`thread/start` の失敗として同じに扱う。モデルの一覧を読めないときは「モデルの一覧」の文を出す
5. 再表示時の整合: 画面は現在のエージェントに対応するモデルの選択肢を表示する。プロジェクトのタブは、求めた値と、どの項目を全体の設定と同じにしたかを `GET /api/projects/:id` で読む。全体の値を変えると、そのタブは配信の `app` の `settings_changed` で読み直す。設定の再取得と保存が重なったときの扱いは、`features/project-settings.md`「設定の項目」に従う
1. 空・最小データ: 今あるプロジェクトと会話は、マイグレーションで `claude` になる。プロジェクトの `model` が null なら、プロバイダーの既定のモデルで開く。Codex のモデルの一覧が空なら、選択肢は `Codex の既定` だけにする
2. 上限・境界値: モデルの一覧は 10 分覚え、8 秒で読み終わらなければ失敗にする。一覧だけを取る呼び出しは 30 秒、利用量の問い合わせは 10 秒で失敗にする。閉じるときは SIGTERM から 5 秒で SIGKILL にする
3. エラー時に利用者へ見えるもの: Codex CLI にログインしていないときと、app-server が起動できないときは、会話を `failed` (`error`) にする。止まった理由の説明は `features/conversation.md`「状態と止まった理由」に従い、ログインしていないときは「認証に失敗しました。この Mac の Codex にログインし直してください」を出す。会話を失敗に移すので、AI 側の知らせは出さない (`features/notices.md`)。保存したモデルが一覧に無くなったときは、`thread/start` の失敗として同じに扱う。モデルの一覧を読めないときは「モデルの一覧」の文を出す
4. 並行操作・二重実行: 会話ごとに操作を 1 列に並べるランナーの決まり (`features/runtime.md`「Agent SDK を包む Port」) は、Codex の実行にも当たる。番が動いているあいだに届ける指示は `turn/steer` で同じ番に足す。`turn/steer` と番の終わりが重なったら、`turn/start` で送り直す。プロジェクトのプロバイダーを、会話が動いているあいだに替えても、その会話は止めない
5. 再表示時の整合: 画面は現在のプロバイダーに対応するモデルの選択肢を表示する。設定の再取得と保存が重なったときの扱いは、`features/project-settings.md`「設定の項目」に従う
6. 表示の寿命: モデルの一覧を読めなかった文は、次に一覧を読めるか、設定の画面を閉じるまで出す
7. 送る前のデータ: 「会話の設定」では「切り替える」を押すまで選択を保存しない。確定せずに閉じると選択を破棄する。プロジェクトの設定では選んだらすぐ保存する
8. 状態の移り変わり: 会話の状態の移り変わりは `features/runtime.md`「会話の状態の移り変わり」に従い、Codex の出力も同じ `AgentOutput` で移る。プロバイダーを変更したときの状態は「保存と次の実行」に従う
9. 自動で進むこと: 利用枠切れからの自動の再開 (`features/runtime.md`「再開と利用枠の戻り」) は、Codex の会話でも、写した `rate_limit` の戻る時刻で行う。一時の失敗 (`willRetry` が真) は Codex が再試行する。ランナーからは呼び直さない。1 回きりの呼び出しで返す回答は「Codex の実行」に従う
10. 端末と画面をまたぐこと: 端末の Codex の設定とログインを、アプリの Codex の実行も使う。アプリは `~/.codex` の設定ファイルを書き換えない (スレッドの設定の `config.projects`)
12. 既存への波及: 変える挙動に頼る箇所と扱いを次に挙げる
    - `src/shared/agent.ts` の `agentSchema` と `apiProviderSchema` は、保存する値の検査に使う。`src/shared/api/project.ts` の `projectSettingsFields` で、`agent`・`apiProvider`・`model` に `.nullable()` を付け、`GET /api/projects/:id` と `PATCH /api/projects/:id` でだけ null を許す。`conversations` の `agent` は null を許さない
    - 画面では「全体の設定と同じ」の選択肢の `value` を `"inherit"` にし、API へは null を送る。`src/front/components/settings/project-setting-values.ts` の `toPatch` で直す
    - 設定の画面の単体テストと E2E は、プロジェクトのエージェントの選択肢の先頭が「全体の設定と同じ」になることを前提にする。`e2e/agent-settings.spec.ts` は、次の 3 か所を直す。選択肢の一覧で最初に開く「エージェント」の操作 (`openSetting(page, "エージェント")`) は、選択肢の先頭が「全体の設定と同じ (Claude Code)」になるので、現在値は `expect(menuitemradio, { checked: true, name: "全体の設定と同じ (Claude Code)" })` で確かめる。Codex に切り替える操作は、`/Codex/` の部分一致だと「全体の設定と同じ (Codex)」にも当たるので、`{ name: "Codex", exact: true }` で選ぶ。モデルは同じく表示名で選ぶ。`src/front/components/settings/project-section.test.tsx` も表示名で確かめる
11. 並びと数え方: Codex のモデルの選択肢は `model/list` の順に並べる。Codex の会話の経過時間は、番の `durationMs` の累計にする

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-088）設定の画面でプロジェクトのエージェントを Codex に替えると、モデルの行が `Codex の既定` に戻り、選択肢が Codex のモデルの一覧に替わる | E2E |
| （US-088）エージェントを Codex にしたプロジェクトで会話を始めると、その会話の AI は Codex で動き、プロジェクトの設定を替える前に Claude Code で始めた会話は Claude Code のまま続く | 結合 |
| （US-088）Claude Code と Codex のプロジェクトがどちらもあるとき、一覧の画面のステータス行に、2 つのエージェントの利用枠が `claude` と `codex` の名前を付けて並ぶ | 単体 |
| （US-088）設定の画面でプロジェクトのプロバイダーを Codex に替えると、モデルの行が `Codex の既定` に戻り、選択肢が Codex のモデルの一覧に替わる | E2E |
| （US-088）プロバイダーを Codex にしたプロジェクトで会話を始めると、その会話の AI は Codex で動き、プロジェクトの設定を替える前に Claude Code で始めた会話は Claude Code のまま続く | 結合 |
| （US-088）Claude Code と Codex のプロジェクトがどちらもあるとき、一覧の画面のステータス行に、2 つのプロバイダーの利用枠が `claude` と `codex` の名前を付けて並ぶ | 単体 |
| （US-088）Codex の会話で AI がコマンドを実行してファイルを書き換えると、会話にツールの行と差分が Claude Code の会話と同じ形で並ぶ | 単体 |
| （US-088）許可の扱いを毎回確認するにした Codex のプロジェクトで AI がファイルを書き換えようとすると、許可の確認が出て、拒否するとファイルは書き換わらない | 単体 |
| （US-088）Codex の会話で AI が選択式の質問をすると、質問が会話に出て、答えると AI が続きを行う | 単体 |
| （US-088）Codex の会話で AI がアプリのツールで工程を知らせると、Claude Code の会話と同じに工程が記録される | 単体 |
| （US-088）Codex の会話から分岐したスレッドは、元の会話の文脈を持って Codex で動く | 単体 |
| （US-088）Codex の会話で送った発言を取り消すと、AI の文脈からもその発言が消える | 単体 |
| （US-088）ハーネスを設定すると、Codex の会話にもその版のスキルが渡り、端末用に入れたハーネスのスキルは止められる | 単体 |
| （US-088）Codex の会話の題名は、Claude Code を呼ばずに Codex の小さいモデルで作られる | 単体 |
| （US-088）Codex の会話が利用枠切れで止まると、会話は利用枠切れになり、戻る時刻のあとに自動で再開する | 単体 |
| （US-088）会話の設定で Claude Code から Codex に切り替えると、同じ会話で過去の発言と作業場所を確認でき、次に送った指示から Codex で動く | E2E |
| （US-088）スマホの「この会話」から「会話の設定」を開いてエージェントを変更でき、PC にも変更が届く | E2E |
| （US-088）利用枠切れの会話を切り替えると、前の利用枠が戻っても自動再開せず、次の指示を新しいエージェントへ届ける | 結合 |
| （US-088）AI が作業中、回答待ち、または届く前の指示があるときは、会話の設定からエージェントを変更できない | 結合 |
| （US-088）スマホの「この会話」から「会話の設定」を開いてプロバイダーを変更でき、PC にも変更が届く | E2E |
| （US-088）利用枠切れの会話を切り替えると、前の利用枠が戻っても自動再開せず、次の指示を新しいプロバイダーへ届ける | 結合 |
| （US-088）AI が作業中、回答待ち、または届く前の指示があるときは、会話の設定からプロバイダーを変更できない | 結合 |
| （US-088）切り替え先に直近の発言を引き継ぎ、取り消した発言、画像、ツールの入出力は渡さない | 結合 |
| （US-088）「会話の設定」で切り替え先を選ぶと、直近の発言を合計 24,000 文字まで自動で渡すことと、同じ会話の古い発言も検索できることが分かる | 単体 |
| （US-088）切り替え前の対象発言が合計 24,000 文字を超えると、自動で渡す本文は最新の 24,000 文字だけになり、先頭の発言が途中からなら省略を示す | 結合 |
| （US-088）Codex に切り替えたとき、今回の指示にあるツール名は Codex 用に変換し、引用した発言の中の同じ名前は原文のまま渡す | 結合 |
| （US-088）エージェントを切り替えると、自動で渡す引用の先頭に発言番号が付き、新しい AI はその番号から引用より前の発言も読める | 結合 |
| （US-088）プロバイダーを切り替えると、自動で渡す引用の先頭に発言番号が付き、新しい AI はその番号から引用より前の発言も読める | 結合 |
| （US-088）Claude Code と Codex のどちらでも、会話の開始・再開時に履歴ツールと、過去の決定が分からなければ推測や再確認の前に履歴を調べる指示が届く | 結合 |
| （US-088）AI が履歴を検索すると、切り替えの有無にかかわらず、同じ会話で引き継ぎの対象になる発言だけが見つかる | 結合 |
| （US-088）同じ会話で AI の質問に答えると、質問と回答を一緒に検索し、前後の発言とともに読める。切り替え先にも同じ内容を引き継ぐ | 結合 |
| （US-088）停止後に指示として送った回答も、実際に届けた本文が一度だけ対象になる。預けたままの回答や取り消した発言、秘密の回答の原文、許可への返答は検索にも自動引き継ぎにも含めない | 結合 |
| （US-088）検索結果が 10 件を超えると、AI は新しい順に重複なく続きを取得できる | 結合 |
| （US-088）AI は指定した発言と前後各 2 件までを発言順に読める。発言番号を省くと直近の 5 件までを読める | 結合 |
| （US-088）長い発言の検索結果から続きをたどると、絵文字を含む本文も抜粋の開始位置から末尾まで欠けずに読める | 単体 |
| （US-088）AI が別の会話の指定や範囲外の発言番号で履歴を求めると、本文を返さずに条件の直し方を伝える | 結合 |
| （US-088）切り替え前の表示から指示を送ると、新しい AI には届かず、書きかけを残してエージェントの変更が表示される | 結合 |
| （US-094）DeepSeek Harness の会話で送った発言を取り消そうとすると、取り消せないことが分かり、発言は AI に届いたまま残る | 単体 |
| （US-094）DeepSeek Harness の会話で作業場所を切り替えて指示を送ると、作業場所が変わったことを示す区切りが出て、直近の発言を受け取った新しい DeepSeek Harness の会話で AI が続ける | 結合 |
| （US-094）DeepSeek Harness の会話の番は、利用量の画面のトークン数と料金の目安に数えない | 単体 |
| （US-096）設定の「全体」でエージェントを Codex にすると、あとで登録したプロジェクトのタブのエージェントが Codex で始まり、行の選択肢が「全体の設定と同じ」のまま表示される | 結合 |
| （US-096）始まった会話のあるプロジェクトで、設定の「全体」のエージェントを Codex から Claude Code に変えると、そのプロジェクトの新しい会話は Claude Code で動き、始まった会話は Codex のまま続く | 結合 |
| （US-096）設定の「全体」でエージェントを Codex にしたあと、プロジェクトのタブでエージェントを Claude Code にしたプロジェクトで会話を始めると、その会話は Claude Code で動く | 結合 |
| （US-096）設定の「全体」でエージェントを変えると、エージェントを「全体の設定と同じ」にしたプロジェクトのタブのエージェントの行も、新しい名前で表示される | 結合 |
| （US-096）設定の「全体」で「すべてのプロジェクトで全体の設定を使う」を押し、解除済みのプロジェクトが混じっていても、解除済みのプロジェクトの行は変えずに、解除していないプロジェクトだけを「全体の設定と同じ」にする | 結合 |
E2E 対象動線: （US-088）設定の画面でプロジェクトのエージェントを Codex に替えると、モデルの行が `Codex の既定` に戻り、選択肢が Codex のモデルの一覧に替わる
| （US-088）切り替え前の表示から指示を送ると、新しい AI には届かず、書きかけを残してプロバイダーの変更が表示される | 結合 |

E2E 対象動線: （US-088）設定の画面でプロジェクトのプロバイダーを Codex に替えると、モデルの行が `Codex の既定` に戻り、選択肢が Codex のモデルの一覧に替わる

E2E 対象動線: （US-088）会話の設定で Claude Code から Codex に切り替えると、同じ会話で過去の発言と作業場所を確認でき、次に送った指示から Codex で動く

E2E 対象動線: （US-088）スマホの「この会話」から「会話の設定」を開いてエージェントを変更でき、PC にも変更が届く
E2E 対象動線: （US-088）スマホの「この会話」から「会話の設定」を開いてプロバイダーを変更でき、PC にも変更が届く



- 結合と E2E は、本物の SQLite と AI の偽物 (`ScriptedAgent`) で確かめる。偽物は `OpenParams` の `agent` と `apiProvider` を覚え、`setApiProvider()` を持って替えた接続先を覚え、`models()` に台本のモデルの一覧を返す
- 結合と E2E は、本物の SQLite と AI の偽物 (`ScriptedAgent`) で確かめる。偽物は `OpenParams` の `provider` を覚え、`models()` に台本のモデルの一覧を返す
- 履歴の結合テストでは、引き継ぎの上限を超える本文と、同じ検索語を含む対象外の発言や別の会話を用意する。切り替え先で引用の先頭の発言番号からさかのぼり、対象の発言だけを検索・取得できることを確かめる。
- Codex に送る直前の入力で、引用の本文がちょうど 24,000 文字のときも原文が保たれることを確かめる。引用と今回の指示には、変換すると長くなる同じツール名を含める。
- エージェントごとの結合テストでは、Claude Code の SDK と Codex の通信相手をそれぞれ偽物にする。会話の開始・再開時に、指示に書いた名前で履歴ツールを呼べることを確かめる。Codex では既存のスレッドと CLI 由来のスレッドも再開し、計画と同じ MCP サーバーにだけ登録されることを確かめる。
- PC の切り替えの E2E は、切り替えの前後で同じ会話 ID と worktree を確認する。偽物は、開いたときのエージェントに応じて違う返答を返す。切り替え先の返答が、元の会話の履歴の続きに出ることを確かめる。
- プロバイダーごとの結合テストでは、Claude Code の SDK と Codex の通信相手をそれぞれ偽物にする。会話の開始・再開時に、指示に書いた名前で履歴ツールを呼べることを確かめる。Codex では既存のスレッドと CLI 由来のスレッドも再開し、計画と同じ MCP サーバーにだけ登録されることを確かめる。
- PC の切り替えの E2E は、切り替えの前後で同じ会話 ID と worktree を確認する。偽物は、開いたときのプロバイダーに応じて違う返答を返す。切り替え先の返答が、元の会話の履歴の続きに出ることを確かめる。
- 結合テストは、古い画面からの同時送信、質問への回答、切り替え直後の失敗と取り消しを確かめる。切り替え後の分岐、セッションをまたぐ料金、Codex の裏の端末が残るときの拒否も確かめる。
- エージェントを DeepSeek Harness にしたときの全体の値は、偽物のモデルの一覧で使える接続先を返す。使える接続先が無いときに保存を断ることを確かめる
- Codex の実物の単体は、app-server のプロセスを偽物の JSON-RPC の相手に差し替えて確かめる。偽物は、台本どおりに知らせを流し、要求を送り、受けた要求と応答を覚える。本物の Codex CLI は、テストから呼ばない (DESIGN.md「開発・検証コマンド」)
