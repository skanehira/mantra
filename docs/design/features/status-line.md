# ステータス行

- 種別: 機能設計書
- 対象 UC: UC-011 (docs/design/USECASES.md)

## 何を作るか

画面下部のステータス行に、会話の経過時間、コンテキストの使用率、利用枠、プロバイダーとモデル、セッションを並べる。

**使う人**: 開発者

**流れ**:

1. 会話を開くと、モードの札と現在のワークスペース名に続いて「6m37s | ctx:15% | 7d:78% →12/6 16:00 | デフォルト / Opus 5.5, high, think | sid:a02857f8」の形で値が出る
2. AI の番が終わるたびに、値が新しくなる
3. 一覧や設定など、会話を出していない画面では、AI の値のうち利用枠だけが出る
4. 一覧とプロジェクトのボードでカードをマークすると、モードの札の右にマークの件数と移動先のカラムが出る

**主な決まり**:

- 並びと書式は、開発者が Claude Code で使っているステータスラインを参考にする (BR-112)
- 値が分からない要素は出さない (BR-112)。例えば、利用枠を 1 度も受け取っていなければ利用枠の要素が無い
- ツリーを閉じても、ステータス行で今のワークスペース名を確認できる。キーのヒント、件数、ウィンドウの名前は出さない。例外として、一覧とプロジェクトのボードでカードをマークしているあいだは、マークの件数と移動先のカラムを出す (一覧と通知の設計書「カードをまとめて移す」参照)
- コンテキストの使用率は、その会話のモデルで使える上限から求める。利用枠は接続先ごとに分け、Ollama Cloud では契約の月枠を、Fireworks では Nexus のプランの 5 時間の窓と月枠を出す。Nexus のプランがないアカウントでは Fireworks の利用枠を出さない
- Claude Code の 2 行目にある許可の扱いの行は出さない

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| コンテキストの使用率 | デシジョンテーブル | 状態機械: 今回の応答と上限、前回の測定値とモデル ID で決まる |
| 利用枠の取得と配信 | シーケンス, 契約 | 状態機械: 各接続先から最後に得た値と時刻で表示が決まる |
| Fireworks の利用枠の取得と配信 | シーケンス, 契約 | 状態機械: 取得のたびに前回値と時刻を比べて表示を決めるだけ |
| セッションの状況の表示 | 契約 | 状態機械: 表示は現在のセッションの値と接続先を読むだけで、実行の状態は会話が持つ |

## 入出力と振る舞い

### この機能の前提

- 本書は、ステータス行に何をどの順に出すか、値の書式、値の集め方と持ち方の正本である
- ステータス行の高さ、文字の大きさ、モードの札の見た目は `features/buffer-ui.md`「ステータス行」が持つ
- Agent SDK のメッセージから値を写す規則、ランナーの知らせ、配信の形は `features/runtime.md` が正本である。本書は、その上でどの値をどう使うかを書く
- 本書の並びは PC の画面のものである。スマホの画面の状況の行は、本書の書式と出す値の決め方を使い、並びと見た目を `features/phone.md`「状況の行」で決める (BR-114)
- 本書は、ステータス行に出す値の並びと書式、値の集め方と持ち方を決める。作業中の表示は本書の対象外で、`features/work-monitor.md`「作業中の会話の表示」が正本である
- 書式の手本は、開発者の Claude Code のステータスラインのスクリプト (dotfiles の `agents/scripts/statusline-command.sh`) である

### ステータス行の並び

PC のステータス行には、左から次の順で並べる。

| 位置 | 中身 | 見た目 |
| --- | --- | --- |
| 1 | モードの札 | `features/buffer-ui.md`「ステータス行」 |
| 2 | 一覧とプロジェクトのボードのマークの状態 (マークがあるときだけ)。`マーク <件数> 件`、移動先のカラムがマークしたカラムと違うときは続けて ` → <カラム名>` | accent の太字 |
| 3 | 表示中のワークスペース名。登録欄を開いている間は名前の前に「表示中」を添える | 12px の太字。行幅の 25% を上限に名前の末尾を省略する。未選択なら出さない |
| 4 | 「つながりません」(サーバーにつながらないときだけ。DESIGN.md「アプリシェル」) | wait の太字 |
| 5 | ステータスラインの文字列 (下の「出す要素と書式」) | 等幅 12px の ink。はみ出した分は末尾を切る |

どの値を出すかは、操作中の分割ウィンドウの画面で決める。分割ウィンドウの間でフォーカスを移すと、値は移った先の分割ウィンドウの画面に切り替わる (`features/window-manager.md`)。

| 操作中の分割ウィンドウの画面 | 出す値 |
| --- | --- |
| 会話・スレッド | 会話の値と、その会話の接続先の利用枠。モデル名がまだなくても接続先で決める |
| それ以外 (一覧、プロジェクト、設定、ヘルプ、ファイル、ターミナルなど) | 利用枠だけ。`GET /api/usage/windows` が返す `providers` の順に、値のあるものを出す |

- 右のウィンドウに出しているスレッドやサブエージェントの値は出さない。右のウィンドウを操作しているあいだも、操作中の分割ウィンドウの会話の値を出す
- 狭い窓では、ステータスラインの文字列を末尾から切る。セッション、モデル、プロバイダーの順に見えなくなる
- 出す要素が 1 つも無いときは、位置 5 に何も出さない
- 位置 2 のマークの状態は、操作中の分割ウィンドウが一覧かプロジェクトのボードで、そのボードにマークがあるときだけ出す。マークがないときと、ほかの分割ウィンドウを操作しているときは出さない
- 狭い窓でも、位置 2 のマークの状態と位置 3 のワークスペース名は残し、位置 5 のステータスラインの文字列を末尾から切る

決定: ステータス行には、作業中の表示を出さない
理由: 開発者の判断。作業中の表示は会話の流れの中に出し、ステータス行は値だけに絞って狭い窓でも読めるようにする
採らなかった案: ステータスラインの文字列のすぐ右に作業中の表示を出す (作業中の表示と値が場所を取り合い、狭い窓では値を先に切ることになる)

### 出す要素と書式

要素を次の順に並べ、要素の間を ` | ` (空白、縦線、空白) で区切る。値が分からない要素は、区切りごと出さない。

| 順 | 要素 | 値 | 書式 | 例 | 出さないとき |
| --- | --- | --- | --- | --- | --- |
| 1 | 経過時間 | 現在のセッションで AI が API の応答を待った時間の累計 (ミリ秒)。Codex では、番の始まりから終わりまでの時間の累計 (`features/agent.md`「作業の見張りで使えないもの」) | 1 時間以上は `<時>h<分 2 桁>m`、1 分以上は `<分>m<秒 2 桁>s`、それ未満は `<秒>s`。秒未満は切り捨てる | `1h05m`、`6m37s`、`42s` | 番が 1 度も終わっていない |
| 2 | コンテキスト | コンテキストの使用率 (%) | `ctx:<整数>%`。小数は切り捨てる | `ctx:15%`、`ctx:0%` | 番が 1 度も終わっていないか、コンテキストの大きさが分からない |
| 3 | 利用枠 | 接続先の使用率と枠が戻る時刻 | デフォルトと Codex は `5h:<整数>%`、`7d:<整数>%` の順に、Fireworks は `5h:<整数>%`、`m:<整数>%` の順に `, ` で区切る。Ollama Cloud の月枠は `m:<整数>%`。各値に ` →<月>/<日> <時>:<分>` を添える | `m:27% →12/15 18:30`、`5h:2% →12/26 03:07, m:43% →1/21 09:00` | 不明な枠は省く。デフォルトと Codex の 5 時間と 7 日の枠で時刻が分からなければ矢印以降を省く。Fireworks の窓は時刻が分からなければ窓ごと省く。Fireworks の月枠は戻る時刻を過ぎたら省く |
| 4 | モデル | プロバイダーとモデルの表示名、effort、思考、fast mode | 名前は `<プロバイダー> / <モデル>` と書き、続く項目を `, ` で区切る。思考が有効なら `think`、fast mode なら `fast` を添える | `デフォルト / Opus 5.5, high, think` | 不明な項目と無効の `think` / `fast` は省く。モデルが不明ならプロバイダー名と `/` も省き、残りの項目が無ければ要素ごと出さない |
| 5 | セッション | Agent SDK のセッションの識別子 (Codex ではスレッドの ID) | `sid:<先頭 8 文字>` | `sid:a02857f8` | 会話の識別子がまだ無い (最初の実行が始まる前) |

- モデルの表示名は ` (` 以降を省く (例: ` (1M context)`)。Ollama Cloud なら `Ollama Cloud / deepseek-v4.1-flash:1214`、Fireworks なら `Fireworks / deepseek-v4p1-flash-1214-ultrafast`、Codex なら `OpenAI / GPT-6.2 Sol` のように出す
- 利用枠の使用率は切り捨てる。Fireworks の使用率は 100 に丸めず、切り捨てた値をそのまま出す (例: `m:105%`)。時刻はブラウザの地域の時刻で、月と日は 0 を付けず、時と分は 2 桁にする
- 一覧の対象が複数あるときと、対象外の接続先で会話を開いたときは、利用枠に名前を付ける。デフォルトは `claude`、Codex は `codex`、Ollama Cloud は `ollama`、Fireworks は `fireworks` とする。例は `claude 7d:78% →12/6 16:00 | ollama m:27% →12/15 18:30 | fireworks 5h:2% →12/26 03:07, m:43% →1/21 09:00`。値のある接続先だけを、1 件ずつ別の要素にする
- 使用率が 0 なら `ctx:0%` や `7d:0%` と出す
- 書式は、入力の組み合わせの多い純粋な関数にする (AGENTS.md「テスト」の property テストの対象)

### 値の集め方

会話の AI の設定を変えたときは、PC とスマホで次のように表示する。

- Claude Code の接続先かモデルを替えたら、セッションの識別子と経過時間を残す。上限の違うモデルで前の使用率を見せないよう、コンテキストの使用率もモデル名、effort、思考、fast mode と一緒に消す。次の `init` でモデルが分かるまでプロバイダー名は添えない
- Claude Code と Codex の間で変えたときは、前のセッションの識別子とステータス行の会話ごとの値をすべて消す
- 利用枠は変更先のものだけを出す。トークン数は `features/project-settings.md`「利用量」に従って実行時のプロバイダーとモデルごとに集計する

ランナーが会話の実行から値を集める。Claude Code の値は `features/runtime.md`「Agent SDK のメッセージからの写し方」に従う。Codex の値は `features/agent.md`「Codex の実行」「Codex の出力の写し方」に従い、思考と fast mode は出さない。

| 値 | 集めるとき | 出どころと決まり |
| --- | --- | --- |
| プロバイダーの表示名 | 会話の状態を読むとき | 会話のエージェントと API プロバイダーから求める。Claude Code のデフォルトは `デフォルト`、Ollama Cloud は `Ollama Cloud`、Fireworks は `Fireworks`、Codex は `OpenAI` |
| モデルの表示名 | 実行の `init` を受けたとき | Claude Code のデフォルトでは `supportedModels()` から、モデル ID が一致して値が `default` でない最初の行の表示名を使う。見つからなければモデル ID を使う。Ollama Cloud と Fireworks は実行中のモデル ID を使う |
| 思考 | `init` を受けたとき | アプリは思考の設定を Agent SDK に渡さないので、Claude Code の設定が効く。会話の作業ディレクトリで Claude Code の有効な設定 (`resolveSettings`) を読み、`alwaysThinkingEnabled` が偽なら無効、それ以外は有効とする |
| fast mode | `init` と番の終わり | `fast_mode_state` が `on` なら有効とする |
| effort | 番の終わり | 番の終わりのフック (Stop) の入力の `effort.level`。Ollama Cloud と Fireworks の会話では、`features/agent.md`「Claude Code から Ollama Cloud に接続する」に従って渡した effort が入る。サブエージェントのフック (`agent_id` がある) は使わない。入力に無ければ前の値を消す |
| 経過時間 | 番の終わり | 番の終わりの `duration_api_ms`。同じセッションの再開をまたいだ累計である |
| コンテキストの使用率 | 番の終わり | 下の「コンテキストの計算」に従う |
| 利用枠 | 番の終わりと、利用枠のイベントを受けたとき | 下の「利用枠の取り方」。Fireworks は番の終わりだけ |
| セッションの識別子 | 会話の `session_id` を保存したとき | `conversations.session_id` |

決定: effort は番の終わりのフックの入力から取る。
理由: アプリは Claude Code のデフォルト接続の会話では effort を Agent SDK に渡さないので、Claude Code の設定とモデルで決まる。Ollama Cloud と Fireworks では `features/agent.md`「Claude Code から Ollama Cloud に接続する」に従って effort を渡す。フックの入力には、その番の effort が入る。`init` には effort が無い。
採らなかった案: Claude Code の有効な設定の `effortLevel` を読む (モデルが受けない effort に下がったときに、実際の値と違う)。

### コンテキストの計算

最後に主の AI が応答したときの入力トークン数を、その応答で使える上限で割って 100 倍する。出力、子の分、番全体の累計は足さない。表示するときだけ小数を切り捨てる。

| 実行時の接続先 | 入力 | 上限 |
| --- | --- | --- |
| Claude Code のデフォルト | 最後の主の発言の入力、キャッシュ作成、キャッシュ読み取りの和 | 同じモデルの `modelUsage[モデル ID].contextWindow` |
| Claude Code の Ollama Cloud | 最後の主の応答で確定した同じ 3 項目の和。確定の条件は `features/runtime.md`「Agent SDK のメッセージからの写し方」に従う | 同じモデルについて、Claude Code の上限と Ollama Cloud のモデルの上限のうち小さいほう |
| Claude Code の Fireworks | Ollama Cloud と同じ、最後の主の応答で確定した 3 項目の和 | 同じモデルの Claude Code の上限 (`modelUsage[モデル ID].contextWindow`)。Fireworks には上限を問い合わせない |
| Codex | `last.inputTokens`。キャッシュ分を再度足さない | 同じスレッドの `modelContextWindow` (`features/agent.md`「Codex の出力の写し方」) |

Claude Code の上限は応答のモデル ID と完全に一致するキーで引く。一致しないときだけ、末尾のコンテキスト指定 (例 `[1m]`) を除いて一致する候補が 1 件なら使う。タグの `:1214` などは除かない。上限を固定したり、別のモデルやサブエージェントの値で補ったりしない。

Ollama Cloud では、ランナーが番ごとに最初の主の要求を始めるときに [モデルの情報](https://docs.ollama.com/api-reference/show-model-details) を並行して取得する。

- `POST https://ollama.com/api/show` に認証情報を付けず、本文に `{"model":"<実行するモデルの ID>"}` だけを送る。`model_info` の `general.architecture` の値を使い、同じオブジェクトの `<その値>.context_length` を読む
- 接続先とタグを含むモデル ID ごとに取得中の要求を共有する。成功した値はランナーのメモリに 60 秒間置く。同じ実行を再利用するときも番の開始時に期限を調べ、期限切れなら取り直す。番の途中で期限を迎えても、その番の値は使える
- 応答のモデルが一致しない、取得に失敗した、または番の終了に間に合わない場合、その番の上限は不明とする。遅れた応答で終了済みの番の値は書き替えない。取得に失敗した場合は次の番で再試行する。生成や自動圧縮の設定は変えない

| 入力と上限の条件 (上から最初に当たる行) | 会話に残す使用率 |
| --- | --- |
| ローカルのコマンドだけで AI への要求がない | 実行開始時のモデル ID が測定元と一致すれば前回値、それ以外は null |
| Ollama Cloud か Fireworks の入力が未確定、Ollama Cloud で 2 つの上限が一方でも不明、または Fireworks で Claude Code の上限が不明 | null |
| デフォルトか Codex で、実行開始からモデルが変わらず、入力数か上限が届かない | その番のモデル ID が測定元と一致すれば前回値、それ以外は null |
| モデルを識別できない、または変更後の測定値が届かない | null |
| 入力が非負の整数でない、上限が正の整数でない、または入力が上限を超える | null |
| それ以外 | 0〜100% の計算結果 |

決定: Ollama Cloud では、最後の応答の確定値と両方の上限を使う。
理由: 生成中の入力数は後で訂正されることがある。Claude Code の上限が同じでも、モデルごとに使える量は違う。
採らなかった案: 100% を超えた値を 100% と出す。まだ入力できる会話も上限に達したように見える。

決定: Fireworks では、上限に Claude Code の値だけを使う。
理由: Fireworks で使うモデルは 1 つに固定していて、Claude Code が返すそのモデルの上限は、Fireworks のモデルのカタログにある上限を超えない。入力は Ollama Cloud と同じく、後で訂正されない確定値を使う。
採らなかった案: Ollama Cloud と同じく、番ごとに Fireworks のモデルのカタログから上限を取る (固定の 1 つのモデルのために、取得と失敗の扱いが増える)。

### 利用枠の取り方

ランナーは実行時の接続先ごとに利用枠を問い合わせる。同じ契約やアカウントの枠を使う会話やスレッドは、一つの枠を共有する。表示用の枠から、会話の停止や自動再開を決めない。

#### デフォルトと Codex

1. **番の終わりの問い合わせ**: ランナーは番を終えた実行に、接続先ごとに 60 秒に 1 回まで問い合わせる。
   - Claude Code は `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })` を呼ぶ。`rate_limits.five_hour` と `rate_limits.seven_day` の `utilization` (0〜100) と `resets_at` (ISO 8601) を使う
   - Codex は `account/rateLimits/read` を呼ぶ。窓の見分け方と値の写し方は [AI のエージェントの利用枠](agent.md#利用枠) に従う
2. **利用枠のイベント**: イベントを受け取ったエージェントの窓を更新する。
   - Claude Code は `rateLimitType` が `five_hour` か `seven_day` で `utilization` (0〜1) があれば、使用率を 100 倍した値に替え、`resetsAt` (Unix 秒) を使う
   - Codex は `account/rateLimits/updated` を受け取り、問い合わせと同じ規則で値を写す

- 問い合わせが失敗したとき、問い合わせの関数が無いとき、`rate_limits_available` が偽のときは、窓の値を変えない。失敗した問い合わせも 60 秒の数に入れる (失敗が続くときに、番ごとに問い合わせを繰り返さないため)
- 応答で窓が null か、窓のキーが無いなら、その窓の値を消す (5 時間の窓が無いプランがある)。窓はあるが `utilization` が null なら、その窓の値を変えない
- 利用枠のイベントに `resetsAt` が無ければ、使用率だけを替え、戻る時刻は前の値を残す
- 戻る時刻を過ぎた窓は、次に値を受け取るまで、使用率を出したまま ` →` 以降だけを出さない。過ぎた時刻を出し続けないためである

決定: Claude Code のデフォルトの利用枠は、実験的な利用量の問い合わせで取る。利用枠のイベントの値でも上書きする。
理由: 利用枠のイベントは、使用率が閾値 (例: 75%) を超えたときにしか届かず、届く間隔も一定でない。それより低い使用率は、問い合わせでしか取れない。問い合わせが無くなったり形が変わったりしても、値が更新されなくなるだけで、会話は止まらない。
採らなかった案: 利用枠のイベントだけを使う (使用率が閾値を超えるまで利用枠の要素が出ない)。

#### Ollama Cloud の月枠

ランナーは Ollama Cloud の番の終わりに [Balance API](https://docs.ollama.com/api/balance) から月枠を読む。モデルの情報や月枠の取得で、会話の開始や完了を待たせない。どちらも 8 秒で打ち切る。

1. ランナーの `OLLAMA_API_KEY` を Bearer 認証に使い、`GET https://ollama.com/api/balance` に問い合わせる。リダイレクトには従わない。キーの扱いは `features/agent.md`「Claude Code から Ollama Cloud に接続する」に従う
2. `included` の月枠の総額を A (`allowance_usd`)、残高を B (`balance_usd`) とする。金額は有限の数で、A > 0、0 ≦ B ≦ A を満たすことを確かめる。`period.from` 以上、`period.until` 未満の期間だけを使う。どちらも UTC の日時である
3. 使用率は `(A − B) × 100 ÷ A` とし、十進の計算で整数の境界をまたぐ誤差を避ける。例えば総額 100、残高 72.5 なら 27.5% なので `m:27%` と出す。枠が戻る時刻は `period.until` とする。追加購入分の `purchased` は含めない
4. 保存と配信は「値の持ち方」「画面への届け方」に従う。キー、金額、応答本文は DB やログに残さず、画面にも送らない。失敗のログは処理名と失敗の種類だけにする

- 問い合わせはランナー全体で 60 秒に 1 回まで。同時に終わった番の分は一度に済ませ、失敗も 1 回と数える。429 のときは `Retry-After` の秒数も経過するまで待つ。次の番の終了が再試行の機会になる。キーがなければ問い合わせない
- 通信失敗や 429、サーバーの障害では、有効期間内の前回値を残す。認証拒否、月枠のない契約、金額や期間の不備では月枠を消す。新しい月の値を受け取るまでは期限切れの枠を出さない。0% は未取得と区別する
- Claude Code の利用量の問い合わせや利用枠のイベントは使わない。Anthropic の枠、確認時刻、利用枠切れの判定を更新しない。`usage.rate_limit` と利用量の画面のトークン集計は `features/project-settings.md`「利用量」に従う

決定: 利用枠の期間は契約から取得する。
理由: 月枠が戻る日は契約によって違う。月枠を使い切っても追加購入分があれば使い続けられる。
採らなかった案: [利用履歴](https://docs.ollama.com/api/cloud-usage) の直近 7 日や 30 日の合計を使う。集計の開始日が契約の更新日と一致しない。

#### Fireworks

Fireworks の会話では、番が終わるたびに Nexus のプランの利用量を問い合わせる。この問い合わせで会話の開始や完了を待たせない。アカウントとユーザーの解決から利用量の取得まで、まとめて 8 秒で打ち切る。Fireworks のどの問い合わせもリダイレクトには従わない。3xx の応答は `err` で前回値を残して warn を出す。

1. **アカウントとユーザーを求める**: ランナーの `FIREWORKS_API_KEY` を Bearer 認証に使い、`GET https://api.fireworks.ai/verifyApiKey` の応答ヘッダー `x-fireworks-account-id` と `x-fireworks-developer-email` からアカウント ID とメールを取る。続けて `GET https://api.fireworks.ai/v1/accounts/<account>/users?filter=email="<email>"&pageSize=2` を呼ぶ。メールは URL エンコードする。返ったユーザーが 1 件で、`name` が `accounts/<account>/users/<user>` の形ならそれを使う。0 件か 2 件以上か、1 件でも `name` が形に合わないときは利用枠を出さない。求めた組はキーの値と一緒にランナーのメモリに覚え、キーが変わらないあいだは繰り返し求めない
2. **利用量を問い合わせる**: `GET https://api.fireworks.ai/v1/accounts/<account>/users/<user>/nexusPlanUsage` に Bearer 認証で問い合わせる。応答の `rollingWindow` を 5 時間の窓、`monthly` を月枠とする。`usedPercent` が使用率、`endTime` が枠の戻る時刻 (UTC の ISO 8601) である。`usedPercent` は 0 以上の有限の数で、`endTime` は解釈できる日時であることを確かめる。`usedPercent` は 100 を超える値を許す (上限を超えて超過分の利用に切り替わったとき)
3. **値の扱い**: 保存と配信、キーと応答本文の扱い、失敗のログの残し方は「Ollama Cloud の月枠」の手順 4 と同じである。メールも DB やログに残さず、画面にも送らない。問い合わせた結果を返すときは `available: true` とし、`available: false` はキーが無いなど問い合わせないときだけにする

- 応答の HTTP の状態を先に判定し、成功した応答 (2xx) にだけヘッダーと本文の検査を当てる。401 は認証拒否として `err` の `clearWindows` で利用枠を消して warn を出す。401 と 408・429 を除く 4xx は Nexus のプランがないものとして `ok` で両方の窓を null にして返す。このとき利用枠を消し、warn を出さない。408 と 429 は一時的な失敗として `err` (`clearWindows` なし) で前回値を残し、warn を出す。5xx、通信の失敗、時間切れ、3xx でも `err` (`clearWindows` なし) で前回値を残し、warn を出す
- 成功した応答で、`verifyApiKey` のヘッダーにアカウント ID かメールが無いか空のとき、ユーザーを特定できないものとして扱う。ユーザーが 0 件か 2 件以上か、1 件でも `name` が形に合わないときも同じである。このとき `ok` で両方の窓を null にして返し、warn を出さず、失敗した解決も覚えない
- 成功した応答の本文が JSON として読めないときは、`err` の `clearWindows` で利用枠を消して warn を出す。`verifyApiKey` は本文を読まない
- 利用量の応答で値が不正または欠けた窓は、`{ percent: null }` ではなく `null` で返し、その窓の前の値を消す。片方の窓だけ不正なときは、もう片方を保存する (warn を出さない)。両方の窓が無いか不正なときは `ok` で両方の窓を null にして返す (warn を出さない)
- Fireworks の問い合わせも、ランナー全体で 60 秒に 1 回までとする。同時に終わった番の分は一度にまとめ、失敗した問い合わせも 1 回に数える。408 と 429 の応答に `Retry-After` の秒数があれば、その時間も経過するまで待つ。次の番の終了で再試行する。キーが無ければ問い合わせない
- 5 時間の窓は戻る時刻を過ぎたら使用率を出したまま矢印以降を消し、月枠は戻る時刻を過ぎたら表示しない。どちらも次に値を受け取るまで保存値は残る。0% は未取得と区別する
- 401 を受けたら、覚えたアカウントとユーザーの組を消して、次の番で取り直す。408・429 と no plan の 4xx では組を残す
- Anthropic の利用枠、確認時刻、利用枠切れの判定、`usage.rate_limit`、利用量の画面のトークン集計への扱いは、「Ollama Cloud の月枠」の最後の項目と同じである

決定: Fireworks の利用枠は Nexus のプランの利用量 API (`nexusPlanUsage`) から取る。
理由: ステータス行で見せる 5 時間の窓と月枠の使用率と戻る時刻を、`FIREWORKS_API_KEY` だけで取れる。公開の API リファレンスには載っていないが、Fireworks 公式の Nexus CLI が Claude Code のステータスライン用に同じ API を使っている。Serverless の TPM の上限は推論の応答ヘッダーに付くことがあるだけである。使用量や残量は取れず、Claude Agent SDK はヘッダーをランナーに渡さない。Nexus のプランがないアカウントでは利用枠を出さない。
採らなかった案: Fireworks の Serverless の TPM の上限を推論の応答ヘッダー (`X-Ratelimit-Limit-Tokens-*`) から読む (使用量や残量が無く、ヘッダーが付かない応答もある。Claude Agent SDK がヘッダーを渡さない)。アカウントの予算の上限 (`monthly-spend-usd`) を読む (使用量の `usage` が更新されない)。Nexus の Web の画面の API (`/api/serverless/model-metrics` など) から読む (ログインのセッションが要り、API キーでは 401 になる)。

### 値の持ち方

会話ごとの値は `conversations.status_line` に、接続先ごとの枠は次の `settings` のキーに持つ。どちらもランナーだけが JSON で書く (`features/runtime.md`「書くプロセスの分担」)。

| 利用枠の識別子 | 接続先 | キー | 値のある窓 |
| --- | --- | --- | --- |
| `claude` | Claude Code のデフォルト | `usage.windows` | 5 時間、7 日 |
| `codex` | Codex の OpenAI | `usage.windows.codex` | 5 時間、7 日 |
| `ollama-cloud` | Claude Code の Ollama Cloud | `usage.windows.ollama-cloud` | 月枠だけ |
| `fireworks` | Claude Code の Fireworks (Nexus のプラン) | `usage.windows.fireworks` | 5 時間、月枠 |

```ts
// conversations.status_line。まだ値が無い会話は null
type ConversationStatusLine = {
  model: string | null; // 表示名 (例: "Opus 5.5")
  effort: string | null; // 例: "high"
  thinking: boolean | null;
  fast: boolean | null;
  apiDurationMs: number | null;
  contextPercent: number | null; // 0〜100 の有限の数
  contextModel: string | null; // 使用率を測定した主の応答のモデル ID
};

// settings の接続先ごとの値。月枠がない JSON も読める
type UsageWindows = {
  fiveHour: { percent: number; resetsAt: number | null } | null; // percent は 0 以上の有限の数 (Fireworks は 100 を超えることがある)、resetsAt は Unix ミリ秒
  sevenDay: { percent: number; resetsAt: number | null } | null;
  monthly?: { percent: number; resetsAt: number } | null; // 月枠の使用率 (0 以上の有限の数) と期間の終わり (Unix ミリ秒)。Fireworks は 100 を超えることがある
  observedAt: number; // Unix ミリ秒
};
```

- Claude Code の接続先やモデルを替えたときは、`apiDurationMs` 以外を null にする。値が未記録なら null のままとする。別のエージェントへの変更では `status_line` 全体を null にする
- `init` でモデル・思考・fast mode を書く。プロバイダー名はモデル名に含めず、「値の集め方」の規則で画面が添える。番の終わりには表の「番の終わり」の値を書き替える
- スレッドは分岐直後の値が null で、最初の実行の `init` から値が入る。利用枠にはスレッド自身の接続先を使う
- ランナーは使用率と測定元のモデル ID を一緒に保存し、消すときも両方を null にする。実行開始時に表示したモデルと、最後に主の応答を返したモデルが異なることがあるためである
- ランナーの再起動後も、実行を開き直すたびに `init` のモデル ID と測定元の ID を照合する。一致を確認できない場合や表示名が替わった場合は使用率を消す
- 測定元の ID がない保存値や範囲外の使用率は、読み取り時に使用率と測定元だけを null として扱う。番の累計から復元せず、次の番で測り直す。DB の移行は要らない
- 割合と更新日時が同じなら書き直さない。利用枠を消すときも、ほかの接続先の値は変えない
- Fireworks の値は、5 時間の窓と月枠の両方が無いときは保存値を消す。片方だけ分かるときは、分かる方だけを保存する
- `monthlyWindowSchema` の上限 (100) を外し、`usageWindowSchema` と `monthlyWindowSchema` の `percent` は schema で範囲を絞らない。範囲はアダプターと画面の書式の関数で確かめる。Fireworks の 5 時間の窓と月枠は 0 以上の有限の数 (100 を超えても出す)。Ollama Cloud の月枠とコンテキストは 0〜100 とする。Fireworks と Ollama Cloud の窓、コンテキストは範囲外なら出さない (ほかの窓があればそちらは出す)。デフォルトと Codex の 5 時間と 7 日の窓は、これまでどおり保存値をそのまま出す
- ランナーは起動して操作を受け付ける前に、保存済みの Fireworks の利用枠を消す。キーのアカウントが変わることがあるためである。次の取得で表示する

### 画面への届け方

- 会話の値は、`GET /api/conversations/:id` の応答の `statusLine` で返す (`features/conversation.md`)。保存値 `ConversationStatusLine` から `contextModel` を除き、`sessionId` (`conversations.session_id`。無ければ null) を足す。まだ値が無い会話は `statusLine` の各値が null になる
- 会話の値が変わったら、ランナーは `conversation_parts` (`status_line`) を知らせ、画面のサーバーは `conversation:<id>` の `changed` (`parts: ["status_line"]`) を配信する。画面は `GET /api/conversations/:id` を読み直す (`features/runtime.md`「配信」)
- 画面のサーバーがランナーと接続したら、利用枠と一覧の対象を SQLite から読み直す。変更の有無にかかわらず `app` の `usage_windows` を全接続に配信する。再起動時に消した月枠や Fireworks の利用枠も、ブラウザの接続を保ったまま画面から消える
- 全体やプロジェクトの設定の保存、プロジェクトの登録や解除で `providers` が変わったら、画面のサーバーも `app` の `usage_windows` を配信する
- 利用枠が変わったら、ランナーは `usage_windows` を知らせ、画面のサーバーは `app` の `usage_windows` を、`GET /api/usage/windows` の応答と同じ形を `payload` にして全部の接続へ配信する。画面は受け取った値で表示を替える
- 画面は、開いたときと、つなぎ直したときに `GET /api/usage/windows` で利用枠を読む。配信を受け取るか次の取得を始めたら、進行中だった取得の応答は捨てる

### 画面の変化

UI_SKETCH.html の `pc-conv--cloud` と `pc-home--cloud` が Ollama Cloud の例である。Fireworks の例は `pc-conv--fireworks`、`pc-conv--fireworks-over`、`pc-home--fireworks` である。スマホでは `phone-chat--cloud`、`phone-chat--cloud-status`、`phone-chat--fireworks`、`phone-chat--fireworks-status`、`phone-chat--fireworks-over-status` を参照する。

| 操作・きっかけ | 画面に起きること |
| --- | --- |
| 会話を開く | モードの札とワークスペース名に続けて、値の分かる項目を出す。モデルにはその会話のプロバイダー名を添える |
| AI の番が終わる | 経過時間・コンテキストの使用率・effort が新しい値に変わる。利用枠を問い合わせた番では、利用枠も変わる |
| Ollama Cloud に切り替える | 変更先の月枠が有効ならすぐ出す。次の応答の確定まで前のコンテキストの使用率は出さない |
| Fireworks に切り替える | Nexus のプランの利用枠が有効ならすぐ出す。Nexus のプランがなければ利用枠の要素を出さない。次の応答の確定まで前のコンテキストの使用率は出さない |
| 月枠の更新日時になる | 月枠を区切りごと消す。開いたままのスマホの「状況」も同時に更新する |
| Fireworks の 5 時間の窓の戻る時刻になる | 5 時間の窓の矢印以降を消す。開いたままのスマホの「状況」も同時に更新する |
| Fireworks のプランがなくなるか、認証に失敗する | Fireworks の利用枠を消す |
| 一覧や設定へ移る | ステータス行に、モードの札、ワークスペース名、分かっている利用枠が出る |
| AI が作業を始める (指示を送る、再開する、質問や許可の確認に答える) | ステータス行の値は変わらない。作業中の表示は会話の本文の末尾に出る (`features/work-monitor.md`「作業中の会話の表示」) |
| サーバーとつながらなくなる | ワークスペース名の右に「つながりません」が出る。最後に受け取った値を残し、月枠は期限で消す |

## API

共通のエラー応答と接続範囲は DESIGN.md「横断規約 > エラー応答」「横断規約 > 接続範囲」参照。

### GET `/api/usage/windows`

`windows` は接続先ごとの最後の値を返す。値が無い接続先は null とする。`providers` は、登録中のプロジェクトの実効接続先を「値の持ち方」の識別子で重複なく表す。表の順に並べる。Ollama Cloud と Fireworks はエージェントの種類に加えない。Fireworks は Nexus のプランの利用量を持つので、`providers` に加える。Nexus のプランがないアカウントでも、プロジェクトが Fireworks なら `providers` に含める。

```json
{
  "windows": {
    "claude": { "fiveHour": null, "sevenDay": { "percent": 78, "resetsAt": 1796540400000 }, "observedAt": 1796200000000 },
    "codex": null,
    "ollama-cloud": { "fiveHour": null, "sevenDay": null, "monthly": { "percent": 27.5, "resetsAt": 1797327000000 }, "observedAt": 1796200000000 },
    "fireworks": { "fiveHour": { "percent": 2.9637631725, "resetsAt": 1798222064000 }, "sevenDay": null, "monthly": { "percent": 43.505420118, "resetsAt": 1800489600000 }, "observedAt": 1798200000000 }
  },
  "agents": ["claude", "codex"],
  "providers": ["claude", "codex", "ollama-cloud", "fireworks"]
}
```

- `agents` は互換のため `providers` のうち `claude` と `codex` だけの配列とする (Ollama Cloud と Fireworks は含めない)。古い応答や配信に `providers` がなければ `agents` を使う。月枠がなければ不明として扱う
- `windows.fireworks` は `windows.ollama-cloud` と同じく省略可能とし、古い応答や配信に無ければ値なし (null) として扱う
- 一覧は `providers` にある接続先の値を出す。PC は主の会話、スマホは開いた会話かスレッドを基準とする。登録状況にかかわらず、対象の `conversation.agent` と `conversation.apiProvider` で枠を選ぶ。`statusLine` が届く前も別の枠で補わない

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| プロバイダー名をモデルに添え、接続先ごとの要素、書式、区切り、戻る時刻を過ぎた窓の表示を決める。provider ごとの範囲 (Fireworks の 5 時間の窓と月枠は 100 を超えても出し、Ollama Cloud の月枠は 0〜100 の範囲外なら出さない) を確かめる。Fireworks の窓は `resetsAt` が null なら出さない | UI (ドメイン) | `src/front/lib/status-line/format.ts` | 足す |
| 書式の関数の property テスト (Fireworks の `5h` と `m` を含む) | テスト | `src/front/lib/status-line/format.prop.test.ts` | 足す |
| 操作中の分割ウィンドウにある会話の接続先と値を読み、利用枠を購読する。戻る時刻を過ぎたら描画し直す | UI | `src/front/lib/status-line/use-status-line.ts` | 足す |
| モードの札に続けてワークスペース名を表示し、接続状態と AI の値を並べる | UI (土台) | `src/front/buffer/StatusLine.tsx` | 足す |
| ステータス行から作業中の表示を外す。ステータス行に作業中の部品を渡さず、操作中の分割ウィンドウの会話の作業中の表示を選ぶ仕組みも消す | UI (土台)、UI | `src/front/buffer/StatusLine.tsx`、`src/front/buffer/Layout.tsx`、`src/front/App.tsx`、`src/front/desktop.tsx`、`src/front/lib/conversation/workspace.tsx` | 足す |
| ステータス行のヒントと状況の登録の仕組みを消す (`setHints`、`currentHints`、`registerStatusItem`、`statusItems`、行の `status`)。入力欄の画像の段の下の段の案内は、入力欄が自分で組み立てる (`features/buffer-ui.md`「入力欄」)。`hints.ts` は入力欄の下の段とコマンド行の案内に残す | UI (土台) | `src/front/buffer/controller.ts`、`src/front/buffer/line.ts`、`src/front/buffer/PromptEditor.tsx`、`src/front/buffer/hints.ts` | 足す |
| 各画面の `setHints` と `registerStatusItem` の呼び出しを消す | UI | `src/front/pages/inbox.tsx`、`src/front/pages/project.tsx`、`src/front/pages/terminal/terminal-page.tsx`、`src/front/components/tree.tsx`、`src/front/components/listing-buffer.tsx`、`src/front/components/settings/project-section.tsx`、`src/front/lib/conversation/session.ts`、`src/front/lib/conversation/work-monitor.tsx`、`src/front/lib/lifecycle/workspace.tsx`、`src/front/lib/stock/workspace.tsx`、`src/front/lib/subagent/workspace.tsx` | 足す |
| 画像のモーダルのキーの案内を、ステータス行からモーダルの名前の行へ移す (`features/buffer-ui.md`「画像のモーダル」) | UI | `src/front/buffer/ImageModal.tsx` | 足す |
| ターミナルの入力のモードで、見出しに Normal へ戻るキーを出す (`features/worktree-terminal.md`) | UI | `src/front/pages/terminal/terminal-page.tsx` | 足す |
| ヘルプの行に動作の名前の桁を足し、先頭の `note` の行に `:map` の使い方を書く (`features/operations.md`「ヘルプの画面」) | UI | `src/front/buffer/help-lines.ts`、`src/front/pages/help.tsx` | 足す |
| ステータス行の保存値と API で返す値の型 → conversations (`status_line`)、settings (`usage.windows.fireworks`)。`monthlyWindowSchema` の上限 (100) を外し、`percent` の範囲は schema で絞らない。`fireworks` の識別子と `usage.windows.fireworks` を足し、`windows.fireworks` を `nullish()` にする | 共有、インフラ | `src/shared/status-line.ts`、`src/shared/db/schema.ts` | 足す |
| Port の型 (`AgentOutput` の `init`・`context_usage`・`effort`・`rate_limit`・`turn_end`、`AgentSession.usageWindows()`、`UsageWindowsError` の `clearWindows`) | ドメイン | `src/runner/modules/conversation/domain/agent-port.ts` | 足す |
| モデルの表示名・思考の設定を `init` で読み、Stop のフックで effort を受け、利用枠と上限の取得先を接続先で選ぶ | インフラ (Agent SDK の Port) | `src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| `init`・`assistant`・`result`・`rate_limit_event` から値を写す (`model`、`message.usage`、`duration_api_ms`、`modelUsage`、`fast_mode_state`、`rateLimitType`、`utilization`) | インフラ | `src/runner/modules/conversation/adapter/sdk-message-mapping.ts` | 足す |
| 偽物の台本の `session`・`end` の `values`・`rate_limit` の使用率・`usage_windows` (`features/runtime.md`「偽物 (`ScriptedAgent`)」) | インフラ (テスト用の偽物) | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| 主の応答ごとに確定した入力とモデルを対応させ、Ollama Cloud と Fireworks の番の最後に渡す | インフラ | `src/runner/modules/conversation/adapter/sdk-message-mapping.ts` | 足す |
| ランナーが起動して操作を受け付ける前に保存済みの月枠と Fireworks の利用枠を消す | ランナー | `src/runner/app.ts` | 足す |
| モデルの上限と契約の月枠の取得、検証、同時取得の共有 | インフラ | `src/runner/modules/conversation/adapter/ollama-cloud.ts` | 足す |
| Nexus のプランの利用量の取得、検証、アカウントとユーザーの解決、同時取得の共有 | インフラ | `src/runner/modules/conversation/adapter/fireworks.ts` | 足す |
| Nexus のプランの利用量の取得のテスト (テスト方針の `fireworks.test.ts` と `usage-windows.test.ts` の列挙) | テスト | `src/runner/modules/conversation/adapter/fireworks.test.ts` | 足す |
| 接続先とモデルを替えたときに使用率を消す | ユースケース | `src/runner/modules/conversation/usecase/switch-agent.ts` | 足す |
| Fireworks の会話で利用枠の識別子を `fireworks` とし、確定した入力と Claude Code の上限から使用率を出す。モデルにプロバイダー名 `Fireworks` を添える | 共有・インフラ・UI | `src/shared/status-line.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.ts`、`src/runner/modules/conversation/adapter/sdk-message-mapping.ts`、`src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/usecase/usage-windows.ts`、`src/server/modules/conversation/adapter/usage-windows-repository.ts`、`src/front/lib/status-line/format.ts` | 足す |
| スマホで会話とスレッドの接続先を状況の行とシートへ渡す | UI | `src/front/phone/screens/ConversationScreen.tsx` | 足す |
| 出力から会話の値を組み立てて保存し、番の終わりに利用量の問い合わせを頼む | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| 会話の値を `conversations.status_line` に書き、`conversation_parts` (`status_line`) を知らせる → conversations | ユースケース | `src/runner/modules/conversation/usecase/status-line.ts` | 足す |
| `conversations.status_line` と `settings` の接続先別の利用枠の読み書き → conversations, settings | インフラ (Repository) | `src/runner/modules/conversation/domain/conversation-store.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 接続先別の利用枠の問い合わせと保存、`usage_windows` の知らせ → settings。Fireworks の 5 時間の窓と月枠の保存、片方だけの更新、`clearWindows` による消去、`Retry-After` の扱い | ユースケース | `src/runner/modules/conversation/usecase/usage-windows.ts` | 足す |
| 利用枠のイベントの使用率をエージェント別に保存する → settings | ユースケース | `src/runner/modules/conversation/usecase/record-rate-limit.ts` | 足す |
| ランナーの知らせの型 (`conversation_parts` の `status_line`、`usage_windows`) | インフラ | `src/shared/ipc.ts` | 足す |
| 会話の変化を配信する。利用枠の変更とランナーへの再接続で全接続に枠を配信する | API ハンドラ | `src/server/runtime.ts`、`src/server/ws-hub.ts`、`src/shared/ws.ts` | 足す |
| `GET /api/conversations/:id` の `statusLine` | API ハンドラ | `src/server/modules/conversation/adapter/http.ts`、`src/server/modules/conversation/adapter/repository.ts` | 足す |
| `GET /api/usage/windows` と、利用枠の対象になる接続先の判定 → projects, settings | API ハンドラ、インフラ | `src/server/modules/conversation/adapter/usage-routes.ts`、`src/server/modules/conversation/adapter/usage-windows-repository.ts` | 足す |

- マイグレーションの SQL は `src/shared/db/migrations/` に `drizzle-kit` が作る
- `src/front/lib/subagent/workspace.tsx` は `features/subagent.md` が作る。その実装がステータス行の状況を登録していれば、ここで外す

## エッジケースの決定

1. 空・最小データ: 新規の会話は、最初の `init` までは利用枠だけを出す。スレッドは、分岐した時点で保存したセッションの識別子も出せる。`init` でモデルが分かったらプロバイダー名と一緒に出す。Fireworks の会話では、Nexus のプランの利用量を取得するまで利用枠を出さない。Nexus のプランを持たないアカウントでは値が無く、利用枠の要素も出ない。表示できる要素がなければ位置 5 は空になる
2. 上限・境界値: 経過時間は 59 秒で `59s`、60 秒で `1m00s`、3600 秒で `1h00m` になる。コンテキストと Ollama Cloud の月枠は 0% と 100% の両端を含み、範囲外の値は画面でも省く。Fireworks の 5 時間の窓と月枠は 0 以上の有限の数で、100 に丸めず、切り捨てた値を出す (例: `m:105%`)。負の値や解釈できない日時の窓は出さない (ほかの窓があればそちらは出す)。デフォルトと Codex の 5 時間と 7 日の窓は、これまでどおり保存値をそのまま出す。小数の切り捨ては範囲の確認後に行う
3. エラー時に利用者へ見えるもの: 値が取れないときは要素が出ないだけで、通知もメッセージも出さない。利用量の問い合わせと、モデルの一覧・設定の読み取りの失敗は、ランナーのログに warn で 1 行出す (`features/runtime.md`「ログ」)。Fireworks の利用量の取得とアカウント・ユーザーの解決では、408、429、5xx、通信の失敗、時間切れ、3xx のときは `err` (`clearWindows` なし) で前回値を残して warn を出す。401 と応答の本文が読めないときは `err` の `clearWindows` で利用枠を消して warn を出す。401 と 408・429 を除く 4xx、ユーザーを特定できないとき、両方の窓が無いか不正なときは `ok` で両方の窓を null にして返し、warn を出さない。片方の窓だけ不正なときはその窓を `null` にして省き、warn を出さない
4. 並行操作・二重実行: 複数の会話の番が同時に終わっても、利用量の問い合わせはランナー全体で接続先ごとに 60 秒に 1 回までにする。Fireworks のアカウントとユーザーの解決も、同時に始まった番で共有する。会話ごとの値は、その会話の実行だけが書く (1 つの会話を動かす実行は同時に 1 つ)
5. 再表示時の整合: 画面は、会話を開いたときとつなぎ直したときに `GET /api/conversations/:id` と `GET /api/usage/windows` を読む。会話の接続先が `fireworks` なら `windows.fireworks` の値で表示が決まる。一覧では `providers` に `fireworks` が含まれるときにその値が出る。配信が欠けても、次に読み直したときに最新になる
6. 表示の寿命: 同じ設定のままなら、AI が止まっても会話を閉じても最後の値を出す。実行を開き直したときは「値の持ち方」に従う。5 時間と 7 日の窓は戻る時刻に矢印以降を消す。月枠は枠ごと消す。Fireworks の 5 時間の窓は戻る時刻に矢印以降を消し、月枠は戻る時刻に枠ごと消す。ランナーの再起動、認証拒否、Nexus のプランがないときは消す。通信の失敗では前回値を残す。次の更新までがタイマーの上限を超えるときは分けて待つ。再接続後の取得と配信では期限を判定し直す
7. 送る前のデータ: 該当なし (この機能は表示だけで、開発者が書くものが無い)
8. 状態の移り変わり: 設定の変更、実行の開始、番の終了、利用枠の通知、期間の終了を反映する。ランナーの再起動後もデフォルトと Codex の保存値を使う。Ollama Cloud は契約の異なるキーに替わることがあるため、起動時に月枠だけを消し、次の取得で表示する。Fireworks はキーのアカウントが替わることがあるため、起動時に利用枠を消し、次の取得で表示する。Fireworks は番の終わり、利用量の取得、プランの喪失、認証拒否、ランナーの再起動で変わる。Nexus のプランがないアカウントでは値を持たない
9. 自動で進むこと: 利用量の問い合わせは、番の終わりにランナーが自動で行う。番が終わらなければ問い合わせない (時間だけで問い合わせない)。Fireworks の利用量から会話の停止や自動再開を決めない
10. 端末と画面をまたぐこと: 値はサーバーに持つので、どの端末でも同じ値が出る。Fireworks の利用枠もサーバーに持つので、PC とスマホで同じ値が出る。時刻の書式だけは、ブラウザの地域の時刻で出す
11. 並びと数え方: 経過時間は API の応答を待った時間の累計にする。Codex の会話は、番の始まりから終わりまでの時間 (待ち時間を含む) の累計にする。Fireworks の利用枠は `5h` を先、`m` を後に並べる。複数の接続先では `fireworks` の名前を付ける
12. 既存への波及: PC とスマホは同じ書式を使う。行の高さやキー操作は変えない。狭い画面では末尾を切り、スマホのシートでは折り返す。読み上げには既存の `status` とシートの項目名を使う。アプリの更新は DESIGN.md「インフラ」に従い、ランナーと画面のサーバーを一緒に更新し、ブラウザで読み直す。保存値と配信の互換性は「値の持ち方」と「API」に従う。`usageProvider` が `fireworks` を返すように変える。`GET /api/usage/windows` の `windows` に `fireworks` を足す。`windows.fireworks` は `ollama-cloud` と同じく `nullish()` にし、古い応答で無ければ null として扱う。`providers` に `fireworks` が加わり、`agents` には加えない。`agents` は `claude` と `codex` だけにする。`usageWindowSchema` と `monthlyWindowSchema` の変更は「値の持ち方」に従う。`src/shared/status-line.ts` の「Fireworks は利用枠を持たない」のコメントを直す。`format.test.ts` の Fireworks のテストは、テスト名と期待値を変える。`status-line-integration.test.ts` の Fireworks のテストは、テスト名と期待値を変える。`claude-agent-sdk.test.ts` の Fireworks のテストは、テスト名と期待値を変える。`app.test.ts` の起動時のテストに `usage.windows.fireworks` を足す。`status-line.test.tsx`、`usage.test.ts`、`project-routes.test.ts`、`ws-hub.test.ts` の `windows` と `providers` の期待値に `fireworks` を足す。`usage-windows.test.ts` に Fireworks の取得と保存のテストを足す。`UI_SKETCH.html` に Fireworks の例を足す

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-083）会話を開くと、ステータス行のモードの札とワークスペース名に続き、その会話の経過時間・コンテキストの使用率・利用枠・プロバイダーとモデル・セッションが `6m37s \| ctx:15% \| 7d:78% →12/6 16:00 \| デフォルト / Opus 5.5, high, think \| sid:a02857f8` の形で並ぶ | 単体 |
| （US-083）AI の番が終わると、ステータス行の経過時間とコンテキストの使用率が、その番の終わりの値に変わる | 単体 |
| （US-083）Ollama Cloud の会話で、最後の番の effort が max のとき、ステータス行のモデルの項目に max が出る | 単体 |
| （US-083）Ollama Cloud の会話では、最後の応答で確定した入力が 939,176 トークン、使える上限が 1,000,000 トークンなら `ctx:93%` と出る | 結合 |
| （US-083）Claude Code の上限が同じでも、Ollama Cloud のモデルの上限がそれより小さければ、そのモデルの上限で使用率を計算する | 結合 |
| （US-083）使用率が 100% を超える保存値は会話を開いても出ない。Ollama Cloud で入力数や上限が分からない番は、前の使用率も出ない | 結合 |
| （US-083）Claude Code の接続先やモデルを替えると前のコンテキストの使用率が消え、次の応答で新しい値が出る | 結合 |
| （US-083）PC では右に別のスレッドを開いても、主の会話が Ollama Cloud なら月枠の使用率と更新日時が `m:27% →12/15 18:30` の形で出る。追加購入分や他社の枠は含めない | 結合 |
| （US-083）ランナーの再起動、認証拒否、契約の更新日時で、開いたままの画面からも Ollama Cloud の月枠が消える。次の取得に成功すると再び出る | 結合 |
| （US-083）登録中のプロジェクトで接続先だけを替えると、一覧の利用枠も切り替わる。同じ接続先の月枠は一つだけ出る | 結合 |
| （US-083）値が分からない要素は、区切りごとステータス行に出ない | 単体 |
| （US-083）会話を出していない PC の一覧には、ステータス行にモードの札、現在のワークスペース名、分かっている利用枠が出る | 単体 |
| （US-083）ステータス行に、キーのヒント・ウィンドウの名前・「:h ヘルプ」が出ない。一覧とプロジェクトのボードでカードをマークしているあいだだけ、マークの件数と移動先のカラムが出る | 単体 |
| （US-083）利用枠の通信に失敗しても会話は止まらず、前回の値が残る。月枠は契約の更新日時まで残る | 結合 |
| （US-083）ヘルプの画面で、キーを割り当て直せる動作の行に `:map` で使う名前が出て、設定と左のツリーの固定のキーとコマンドの行は「—」になる | 単体 |
| （US-083）ターミナルの入力中は、見出しの右に、今の割り当ての Normal へ戻るキーが出る | 単体 |
| （US-083）Fireworks の会話では、モデルが `Fireworks / deepseek-v4p1-flash-1214-ultrafast` と出て、利用枠が `5h:2% →12/26 03:07, m:43% →1/21 09:00` の形で出る。Anthropic の利用枠と確認時刻は変わらない | 結合 |
| （US-083）Fireworks の会話のコンテキストの使用率は、最後の応答で確定した入力と Claude Code の上限から求める | 結合 |
| （US-083）Fireworks の会話で Nexus のプランの使用率が 100% を超えたときは、100 に丸めず、切り捨てた値が `m:105%` のように出る | 単体 |
| （US-083）Fireworks の会話で Nexus のプランがないアカウントでは、利用枠の要素が出ない | 結合 |
| （US-083）Fireworks の利用枠の取得に失敗しても会話は止まらず、通信の失敗、408、429、5xx、時間切れでは前回の値が残る | 結合 |
| （US-083）Fireworks の利用枠で 401 か応答の本文が読めないときは利用枠が消え、Nexus のプランがないときとユーザーを特定できないときも利用枠が消える | 結合 |
| （US-083）Fireworks の利用量の応答で片方の窓だけ値が不正なときは、その窓だけが消え、もう片方の窓は出る | 結合 |
| （US-083）Fireworks の利用量の応答で両方の窓が無いか不正なときは利用枠が消える | 結合 |
| （US-083）Fireworks の 5 時間の窓は戻る時刻を過ぎると矢印以降が消え、月枠は戻る時刻を過ぎると消える。戻る時刻が分からない窓は出ない | 単体 |
| （US-083）登録中のプロジェクトに Fireworks と他の接続先があるとき、一覧のステータス行には他の接続先の利用枠に続いて `fireworks 5h:2% →12/26 03:07, m:43% →1/21 09:00` の形で出る | 結合 |

E2E 対象動線: なし (番の終わりの値が画面まで届かない不具合は起こりにくい。各層のテストで確かめる。下の決定を参照)

- 結合テストは、本物の SQLite と Agent SDK の偽物で確かめる。偽物の台本に、モデル、番の終わりの値、利用枠のイベント、利用量の問い合わせの応答を書く (`features/runtime.md`「偽物 (`ScriptedAgent`)」)
- `sdk-message-mapping.test.ts` と `status-line-integration.test.ts` で、生成途中の 2,187,034 が、同じ応答の確定値 (入力 3,112、作成 0、読み取り 936,064) に置き換わることを確かめる。上限が 1,000,000 と 1,048,576 なら 93%、入力 65,536 で上限が 1,000,000 と 131,072 なら 50% になる
- 子の発言の割り込み、複数応答、出力数しかない通知、タグ違い、期限切れ、切り替え後の遅い応答も確かめる。`status-line.test.ts` の上限不明時の前回値はデフォルトの同じモデルで守る。初期化時にモデル名が替わる例は前の使用率を消す
- `claude-agent-sdk.test.ts` と `usage-windows.test.ts` では通信を差し替える。月枠、認証拒否、429、他社との同時実行を試す。Ollama Cloud から Anthropic に問い合わせないことも確かめる
- `fireworks.test.ts` と `usage-windows.test.ts` では通信を差し替える。アカウントとユーザーの解決、5 時間の窓と月枠の写し方、401 と 403/404 などの 4xx を試す。408 と 429 の `Retry-After`、5xx、通信の失敗、8 秒の時間切れ、3xx を試す。ヘッダー欠落・空、ユーザー 0 件・2 件以上、`name` の形が違う 1 件、本文が読めない、片方だけ不正な窓、両方不正な窓、同時取得も試す。warn の有無、`available: true` で返すこと、401 で組を消して次の番で取り直すこと、408・429 と no plan の 4xx では組を残すことも確かめる。`status-line-integration.test.ts` では、Fireworks の番の終わりに利用量を問い合わせ、保存した値がステータス行に出ることを確かめる
- `format.test.ts` と `format.prop.test.ts` で、Fireworks の `5h` と `m` の並び、100% を超える値、複数の接続先での `fireworks` の名前を確かめる。Fireworks の 105% は出し、Ollama Cloud の 105% は出さないことも確かめる。負の値や非有限の値はその窓を出さず、ほかの窓は出すことも確かめる。会話の例は `providers` が `["fireworks"]`、一覧の例は複数の接続先のときを確かめ、時計とタイムゾーン (`Asia/Tokyo`) を固定する。Fireworks の 5 時間の窓は戻る時刻を過ぎると矢印だけ消えることも確かめる。月枠は期限で消え、戻る時刻が欠けた窓は出ないことも確かめる。組み合わせの多い書式は property テストに Fireworks を足す
- `ws-hub.test.ts` では、ブラウザとの接続を維持したままランナーだけが再起動した場合も、月枠のない値が届くことを確かめる。配信の通し番号と応答全体の期待値は `project-routes.test.ts` と合わせて見直す
- `usage.test.ts` と `status-line.test.tsx` で、登録先を替えたときの配信、再接続、一覧と会話の違いを確かめる。`format.test.ts` の 103.4% の例は非表示とする。組み合わせの多い計算と書式は property テストで確かめる。入力が増えると同じ上限での使用率は下がらず、残高が増えると同じ月枠での使用率は上がらない
- 表の 1 行目の単体テストでは、プロバイダーとモデルの組、要素の並び、区切り、経過時間・使用率・戻る時刻の書き方を完全一致で確かめる
- 時刻の書式は、単体テストで時計とタイムゾーンを固定して確かめる
- 利用量の問い合わせが、番が続けて終わっても 60 秒に 1 回までしか呼ばれず、失敗した問い合わせも数に入ることを、時計を差し替えた単体テストで確かめる。戻る時刻を過ぎた窓で ` →` 以降が消えることは、書式の関数の単体テストで確かめる
- 書式の関数は property テストで、出した文字列を ` | ` で分けた要素の数が、有効な値のある要素の数と一致することを確かめる

決定: ステータス行には E2E を置かず、表の 2 行目は層ごとのテストをあわせて確かめる。
理由: 保存した値が画面に出るまでの道は、会話のほかの変化と同じ読み直しを通るので、ここだけが届かない不具合は起こりにくい。E2E を置くと、1 本数秒かかるうえ、書式を変えるたびに単体テストと一緒に直すことになる。表の 2 行目は、次のテストをあわせて確かめたことにする。
- ランナーの結合テスト: 番が終わると、経過時間とコンテキストの使用率が番の終わりの値で会話に保存され、`status_line` が知らされる
- 配信と API のテスト: 会話の値の変化を `conversation:<id>` の `changed` で送り、`GET /api/conversations/:id` が `statusLine` を返す
- 画面の単体テスト (表のレベル): 会話を開いたあとに `changed` (`parts: ["status_line"]`) を受けると、会話を読み直し、ステータス行が新しい値に変わる。会話の画面は `timeline` だけの変化では読み直さないので、`status_line` だけの変化でも読み直すことを、このテストで守る

採らなかった案: E2E で文字列全体を完全一致で比べる (書式を変えるたびに、単体テストと一緒に E2E も落ちる)。E2E でセッションの識別子とモデルが出たことだけを確かめる (起こりにくい不具合のために、1 本数秒の E2E を持ち続けることになる)。
