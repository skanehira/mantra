# TLA+ 入門: 状態・遷移・性質で設計を検査する

- 種別: ナレッジ (入門ガイド)
- 読み手: 形式手法を学んだことがない開発者
- 目的: 開発で TLA+ を使うために必要な最低限の概念、ツール、適用方法を知る

## 結論

TLA+ は、システムの状態と遷移をルールとして書き下し、満たすべき性質を破る実行が無いかをモデル検査器に総当たりで探させるための言語である。モデル検査器は、書いたルールからたどれる状態をすべて試すツールである。検査するのはルールで書いたモデルであって実装ではない。モデル検査器が見つけるのは反例 (性質を破る状態の列) で、設計の段階で状態の漏れや並行時の穴を見つけるのに使える。実装とモデルのずれは、実装の実行を記録して仕様に照らす適合検査 (conformance) で埋める。

## 1. TLA+ とは何か

TLA+ では、プログラムを「変数の組 (状態)」と「状態から状態への遷移」のルールで書き、モデル検査器が初期状態からたどれる状態をすべて探索する。こうして書いた状態と遷移のルールをモデルと呼ぶ。人が実行の分岐や並行の組み合わせを追う代わりに、検査器が網羅的に探して、性質を破る状態に到達する手順を反例として返す。

普通の設計や単体テストとの違いは、複数の操作がどの順番で割り込んでも試す点にある。テストやレビューが通るのは 1 つの順番だけである。TLA+ は操作の組み合わせをすべてたどるので、手で思いつかない並びの穴が反例として出る。

押さえておくべき前提が 3 つある。検査するのはモデルであり、モデルが実装を正しく表していなければ実装のバグは見つけられない。状態の組み合わせが無限に増えるなら、定数や guard、cfg の `CONSTRAINT` で上限を決めて有限にする。結果は「その範囲では破れない」であり、範囲の外は対象外である。また、モデル検査が通っても、性質そのものが要件と合っていなければ要件を満たしているとは言えない。

## 2. 3 つの基本概念

TLA+ で書くものは、**状態**、**遷移**、**性質**の 3 つに分かれる。

### 2.1 状態 (state)

状態は、ある時点でシステムが記録している変数の値の組である。次の状態を決めるのに必要な情報がすべて入ったスナップショットとも言える。

自販機の実物にはコインの枚数やモーターの温度など無数の情報があるが、TLA+ の状態はそのうち性質を確かめるのに必要なものだけを抜き出したものである。自販機なら `paid` (支払い合計)、`inserted` (投入中の金額)、`stock` (在庫)、`dispensed` (商品を出した回数)、`changeGiven` (おつりの合計) の組が 1 つの状態になる。

状態は「画面の表示名」ではなく、遷移ルールと性質が参照する変数の組である。次の 3 点で状態の過不足を確かめられる。

1. 次の動きが状態の値だけで決まるか。`inserted` が値段に足りなければ買えない、足りて在庫があれば買える、のように値だけで判断できる必要がある
2. 同じ値の組は同じ状態か。100 円を 1 回入れた場合と 50 円を 2 回入れた場合で、`paid` と `inserted` の組が同じなら同じ状態として扱う。状態は履歴ではなく、いまの値である
3. 性質に出てくる変数が状態に入っているか。在庫を状態に含めなければ「在庫が負にならない」という性質は検査器に見えない

「未入金」「購入可能」「購入不可」のようなラベルは状態にしない。これらは `inserted`・値段・`stock` から計算で求められる値である。ラベルを別の状態変数にすると、`inserted = 100` なのに購入不可、のような食い違った状態が作れてしまい、その食い違い自体が新しいバグの元になる。

#### 性質から状態を導く

守りたい性質を先に決めて、その性質に出てくるものを状態にするのがよい進め方である。性質を書こうとすると、状態の漏れに気づける。

例として、A の口座から B の口座へ 100 円送る処理を「A から引く」→「B に足す」の 2 手で行うとする。性質は「合計残高が変わらない」である。A と B の残高だけを状態にすると、A から引いた直後は合計が 100 円減り、性質が破れる。現実にはお金は「A から引いたが B にはまだ足していない」途中にある。つまり性質を正しく書くには、送金中の金額 `inFlight` を状態に持つ必要があると分かる。

```tla
VARIABLES a, b, inFlight

Init == a = 100 /\ b = 100 /\ inFlight = 0

Begin == a >= 100 /\ inFlight = 0
         /\ a' = a - 100 /\ inFlight' = 100
         /\ UNCHANGED b

Finish == inFlight = 100
          /\ b' = b + 100 /\ inFlight' = 0
          /\ UNCHANGED a

MoneyOK == a + b + inFlight = 200
```

`inFlight` を足したことで `MoneyOK` がすべての状態で成り立つ。`Finish` を呼び忘れたまま止まる実行は `MoneyOK` では検出できないので、活性 (`inFlight > 0 ~> inFlight = 0`、「いつも別の操作ばかり選ばれる実行」を除く条件つき) を別に書く。

状態の漏れは「性質に出てくる量を記録していない」形で現れる。症状は、同じ操作を何度も繰り返せることと、途中で止まった状態を区別できないことである。ATM で残高の減算と現金の排出を 2 手に分けたとき、途中の状態を表す変数がないと、`Dispense` に前提条件が書けず現金を何度でも出せるし、「残高 + 出した現金 = 初期残高」という性質も書けない。

### 2.2 遷移 (action)

遷移は「前提条件 (guard) + 変数の更新」で書く。TLA+ では `x'` が次の状態の `x` を表す。自販機の例では次のようになる。

```tla
EXTENDS Integers

Init == paid = 0 /\ inserted = 0 /\ stock = 3
        /\ dispensed = 0 /\ changeGiven = 0

Insert(n) == inserted' = inserted + n /\ paid' = paid + n
             /\ UNCHANGED <<stock, dispensed, changeGiven>>

Buy == inserted >= Price /\ stock > 0       (* guard *)
       /\ stock' = stock - 1
       /\ dispensed' = dispensed + 1
       /\ changeGiven' = changeGiven + (inserted - Price)
       /\ inserted' = 0
       /\ UNCHANGED <<paid>>

Next == (\E n \in 1..200 : Insert(n)) \/ Buy
Spec == Init /\ [][Next]_<<paid, inserted, stock, dispensed, changeGiven>>

MoneyOK == paid = inserted + changeGiven + dispensed * Price
NoFreeDrink == paid >= dispensed * Price
```

`Buy` の `inserted >= Price` が「買える」条件である。このように、条件は性質ではなく遷移の前提条件に書く。在庫が負にならない性質を検査できるよう、`EXTENDS Integers` を使う。`Naturals` では `0 - 1 = 0` になり、在庫が負になったことが見えなくなる。

仕様は次の 3 つで組む。

- `Init`: 初期状態
- `Next`: 取り得る操作を並べた、次の状態を決めるルール
- `Spec == Init /\ [][Next]_vars`: 状態機械全体の定義。`[][Next]_vars` は「どのステップでも `Next` か、`vars` を変えないステップ (stutter) のどちらか」を表す。`vars` は `vars == <<paid, inserted, ...>>` のように変数を並べた組である

### 2.3 性質 (property)

性質は、要件のうち「すべての実行で必ず成り立つ」という形で書き表せて、検査器で確かめられる部分である。「ボタンは押しやすい」のような要件は書けないが、「二重送金されない」「在庫が負にならない」「送金はいつか完了する」は書ける。

性質は次の 2 種類に分かれる。

| 種別 | 意味 | 例 |
| --- | --- | --- |
| 安全性 (invariant) | すべての到達状態で成り立つ | お金は消えない (`paid = inserted + changeGiven + dispensed * Price`)、タダで買えない (`paid >= dispensed * Price`)、在庫が負にならない (`stock >= 0`) |
| 活性 (liveness) | いつか必ず成り立つ | お金を入れてボタンを押せば、いつか商品かおつりが出る |

安全性は「悪い状態に決してならない」、活性は「良い状態にいつか必ずなる」である。活性は「ボタンを押さない」「お金を回収し続ける」のような実行を除く条件 (公平性) を足さないと成り立たないので、安全性より上級である。また、有限の記録を照合する適合検査では活性は検査されない。

### 2.4 検査の例

自販機の `Buy` から guard `inserted >= Price` を書き忘れると、検査器は `Insert(50)` → `Buy` の 2 手で `dispensed = 1` かつ `paid = 50 < Price = 100` に到達し、`NoFreeDrink` を破る反例を返す。これが「性質を書く → 検査器が反例を返す」の基本の流れである。

## 3. 反例の読み方

モデル検査器の出力は、初期状態から違反状態までの、操作付きの状態の列である。TLC の出力を日本語にすると次の形になる。

```text
エラー: 不変条件 NoFreeDrink が破られました。
エラー: ここまでの実行の流れは次のとおり:
状態 1: <初期状態>
  支払い合計 (paid) = 0 円
  投入中の金額 (inserted) = 0 円
  在庫 (stock) = 3 本
  商品を出した回数 (dispensed) = 0 回
  おつりの合計 (changeGiven) = 0 円

状態 2: <Vending モジュール 10 行 15 列〜11 行 30 列の操作 Insert(50) で遷移>
  支払い合計 = 50 円
  投入中の金額 = 50 円

状態 3: <Vending モジュール 14 行 8 列〜19 行 25 列の操作 Buy で遷移>
  支払い合計 = 50 円
  投入中の金額 = 0 円
  在庫 = 2 本
  商品を出した回数 = 1 回
  おつりの合計 = 0 円
```

読み方は 4 点である。見やすさのため、状態 2 では変わった変数だけを出している。

1. 何が破れたか。1 行目に破れた性質の名前が出る
2. 各状態の中身。状態 3 で `dispensed = 1` なのに `paid = 50` (値段 100 未満) なので違反になっている
3. どの操作で遷移したか。操作名と、その操作が書かれているファイルの行・列が出る
4. 最短の反例。TLC では、不変条件違反の反例は最短ステップ数の経路になる。検査器は `Init` から広げて最初に見つかった到達経路を出す

並行のモデルでは、各ステップにどのプロセスのどの操作かが入る。A が途中のまま B が割り込んだ、という並行の穴がそのまま分かる。活性の違反は状態が循環し続ける実行として示され、輪 (lasso) の形で出る。

反例が出たら、まず最後の状態が本当に性質を破っているかを確かめる。次に、途中の操作がモデルの想定通りかを確かめる。反例が本物の設計ミスなら遷移や状態を直し、操作の順番が現実には起きないなどのモデルの間違いならモデルを直す。

## 4. ツール

### 4.1 モデル検査器

| ツール | 実装 | 特徴 |
| --- | --- | --- |
| TLC | Java | TLA+ の標準の検査器。TLA+ Toolbox と VS Code 拡張から使える |
| Apalache | Scala | 数式を解いて状態をまとめて扱う検査器 (SMT ベース) |
| everystate | Rust (ネイティブと WebAssembly) | TLC 互換で Java が不要。Node >= 20 で使える。MIT ライセンス |

### 4.2 everystate の使い方

everystate には「仕様単体を検査する」と「実システムの記録を仕様に照らす (conform)」の 2 つの使い道がある。

```sh
npm install -g everystate
everystate Spec.tla                 # 隣の Spec.cfg を読んで検査する
everystate -json Spec.tla           # 結果を JSON で出す
everystate conform -trace run.jsonl Spec.tla
```

モデル検査の設定は `Spec.cfg` に書く。

```text
SPECIFICATION Spec
INVARIANT NoFreeDrink
CHECK_DEADLOCK FALSE
```

- 終了コードは 0 成功、11 デッドロック、12 不変条件 (安全性) 違反、13 活性違反である
- `everystate test [paths/globs]` で複数の仕様をまとめて回せる
- JS API は `check({ root, modules, config })` と `conform({ root, modules, config, trace })` を提供する
- `conform` の終了コードは 0 適合、20 不適合、21 不正な trace、12 不変条件違反、13 活性違反である

### 4.3 実装の実行を仕様に照らす (conform)

`conform` に渡す観測列は JSON Lines で、1 行が 1 ステップである。初期状態の行には `action` を書かない。

```json
{"state": {"savedStage": "reply", "manual": false, "openPRs": 0}}
{"action": "SetStatus", "state": {"savedStage": "pending", "manual": true}}
{"action": "ReportStage", "state": {"savedStage": "implement", "manual": false}}
{"action": "PrOpen", "state": {"openPRs": 1}}
```

- `action` は仕様の `Next` で使っている名前付き操作名に一致させる
- `state` は仕様変数の一部だけ書けばよい。書かなかった変数は制約なしとして扱われる
- 変数やステップを省略した記録は、記録に一致する実行が複数あり得る。違反は一致するすべての実行で確定したときだけ報告される
- 有限の記録なので活性 (liveness) は検査されない

観測列を出すコードはテスト側のアダプターに置く。Hono のミドルウェアにはせず、テストから API やランナーを呼んだあとに SQLite の行を読んで、仕様の変数の値に変換して JSONL に書き出す。

mantra の `PUT /api/conversations/:id/status` と AI の工程の知らせを例にすると、仕様は次の形になる。

```tla
---- MODULE ConversationStage ----
EXTENDS Naturals

VARIABLES savedStage, manual, openPRs, shownStage

Settable == {"reply", "design", "design_review", "implement", "impl_review", "pending", "done"}
Reportable == {"reply", "design", "design_review", "implement", "impl_review", "merge_approval", "done"}

Init == savedStage = "reply" /\ manual = FALSE /\ openPRs = 0
        /\ shownStage = "reply"

SetStatus(s) == s \in Settable
               /\ savedStage' = s
               /\ manual' = TRUE
               /\ shownStage' = s
               /\ UNCHANGED openPRs

ReportStage(s) == s \in Reportable
                  /\ savedStage' = s
                  /\ manual' = FALSE
                  /\ shownStage' = IF openPRs > 0 THEN "pr" ELSE s
                  /\ UNCHANGED openPRs

PrOpen == openPRs < 2
          /\ openPRs' = openPRs + 1
          /\ shownStage' = IF manual THEN savedStage ELSE "pr"
          /\ UNCHANGED <<savedStage, manual>>

Next == (\E s \in Settable : SetStatus(s))
        \/ (\E s \in Reportable : ReportStage(s))
        \/ PrOpen
Spec == Init /\ [][Next]_<<savedStage, manual, openPRs, shownStage>>

ManualWins == manual => shownStage = savedStage
OpenPRShows == (openPRs > 0 /\ ~manual) => shownStage = "pr"
====
```

```text
# ConversationStage.cfg
SPECIFICATION Spec
INVARIANT ManualWins
INVARIANT OpenPRShows
CHECK_DEADLOCK FALSE
```

この仕様は決定表の一部だけを写した小さな例である。`openPRs` は `PrOpen` の guard で 2 未満に抑え、状態の組み合わせの数を有限にしている。`shownStage` を状態変数にして各操作で更新するので、更新を忘れた遷移があれば `ManualWins` や `OpenPRShows` の反例になる。

`everystate conform -trace run.jsonl ConversationStage.tla` で、記録した API の実行が仕様の遷移として許されるかを確かめられる。`ReportStage` の遷移で `manual` を FALSE にするのを忘れていれば、記録は仕様に一致せず不適合になる。

### 4.4 TypeScript から使えるもの

公式の TLC と SANY は Java 製で、TypeScript のライブラリは公式には無い。TS プロジェクトから使えるものは npm にある。

| パッケージ | 中身 | 向いている用途 |
| --- | --- | --- |
| `tla-ts` (別名 `tla`) | TLA+ のインタプリタとモデル検査器を TypeScript で書いたもの | TS だけで完結させたい。版が 0.0.x なので実験的 |
| `tla-checker` | Rust 製の検査器を WebAssembly にしたもの | ブラウザや Node から WASM で検査したい |
| `@tlaplus-plugin/cli` | TLC と SANY のネイティブバイナリを npm で配る | 本家 TLC を npm scripts から呼びたい |
| `@informalsystems/quint` | TLA+ に似た別言語 Quint を TLA+ にコンパイルし、Apalache で検査する | TLA+ の構文を書きたくない TS 開発者 |
| `tlaplus-mcp` | TLA+ の MCP サーバー | AI と壁打ちしながら書く・検査する |
| `@0no-co/react-tla` | React 向けの TLA+ モデルと適合ハーネス | React の契約を検査する |

学ぶ段階では公式の TLA+ Toolbox か VS Code 拡張で TLC を回すのが一番安定している。npm パッケージは新しいものが多く、学習中にツールの不具合に当たると本来の学習に集中しにくくなる。

### 4.5 react-tla の位置づけ

`kitten/react-tla` は、React 本体の公開契約を、状態や手順の範囲を区切った TLA+ モデルとして記述する。Everystate で検査したあと、実際の React でトレースを再生して突き合わせる検証スイートである。カスタムフックを直接検査する口は文書化されていない。

見つけるのは「普段は起きない操作の重なりで性質が破れる」形の穴である。

- `SelectorStore#FreshSelection`: `useSyncExternalStore` の購読者が 2 人いる状態で、DOM の挿入中の同期書き込みとキャッシュされた選択結果が重なると、古いスナップショットで一致してしまう
- update-queue: 同じフレームへの複数の編集が合体して片方が失われる並び
- `SuspenseContract#ShowContent`: 準備ができていないのにコンテンツを公開すると安全性が破れる
- `CommitErrors#Capture`: 失敗したコミットと同期の回復の区別
- Flight: 配信の分割位置によって兄弟ストリームのバイトが失われる

`react-tla find` と `explain` で、使っている API に関係するルールと反例を引ける。`conformance` で手元の React の版が契約を守るかを確かめられる。カスタムフックが React の API の上に成り立っているなら、その API の契約が守られていることは分かる。フック自身の性質は別に確かめる。

## 5. 開発で TLA+ を使う手順

### 5.1 題材の選び方

TLA+ は、複数の操作が重なる部分、割り込みがある部分、複数の書き手がいる部分に向いている。純粋関数や決定表は property テストで足りる。

mantra の会話の工程を例にすると、工程は保存した工程・手動の印・PR の集合・`stage_changed_at` と最新の `merged_at` の比較から毎回決定表で求める値で、移れない組が無い。この表そのものは純粋関数なので、property テストで確かめられる。TLA+ が役立つのは、その表を複数の操作がどんな順番で重なっても成り立つかを見る部分である。

- 書き手: AI の `report_conversation_stage`、`complete_design`、`report_pull_request`、開発者の `:status`、PR の取得 (AI の知らせ・番の終わり・60 秒ごと・起動時)、開発者の入力、開き直し、マージの操作
- 設計書の「エッジケースの決定 4」に挙がっている競合のうち、たとえば次の 2 つ: 完了を確かめているあいだ (最大 10 秒) に開発者の入力が届いたら完了を記録しない、AI の知らせと PR の書き込みが同時に来たら後から書いた側の求め直しが最新になる

### 5.2 進め方

1. 守りたい性質を決める。要件を「すべての実行で成り立つ文」に翻訳する
2. 性質から状態を導く。性質に出てくる変数が状態にあるかを確かめる
3. 遷移を書く。前提条件と変数の更新を並べ、`Next` にまとめる
4. モデル検査器で回す。反例が出たら、本物の設計ミスかモデルの書き過ぎかを見分ける
5. 実装を書いたら、実装の実行を記録して `conform` で仕様に照らす

最初から全部をモデルに含めず、1 会話・1 PR・操作 4 つくらいに切る。対象の「完了の知らせの受け付け」なら、状態は保存した工程・`seq`・worktree で作業しているか・git の検査が成功したか・未コミット変更の有無・検査中か・開発者の入力の有無に絞る。操作は「AI が `done` を知らせる」「git 検査が終わる」「開発者の入力が届く」の 3 つで始められる。

性質の候補は次のとおりである。

- worktree で作業している会話で、git の検査が成功し、未コミットの変更があるあいだは `done` が記録されない
- 完了を検査しているあいだに開発者の入力が届いたら、完了が記録されない
- 手動の印が無く、数える PR が 1 件以上あり、すべて merge 済みでないあいだは、工程が PR のままである
- 手動の印は、AI の知らせ、設計完了、完了かペンディングかマージ承認の会話への開発者入力、マージ操作、開き直しで外れる
- 数える PR が 1 件以上あり、すべて merge 済みで、手動の印が無く、`done` と `design_completed` でもなく、`stage_changed_at` が最新の `merged_at` より後でもないときは、工程が merge 済みになる

### 5.3 CI への組み込み

適合検査は、vitest の結合テストと `everystate conform` の 2 段にする。

1. vitest の結合テストで、本物の SQLite と偽の `gh` を使って API やランナーを呼び、観測列を `run.jsonl` に書き出す。git は設計書のテスト方針に合わせ、一時ディレクトリに作った本物のリポジトリを worktree にする。検査を待たせているあいだに、開発者の入力を API かランナー経由で送る
2. 別のステップで `everystate conform -trace run.jsonl Spec.tla` を回し、終了コード 0 以外 (20・21・12・13) を失敗として扱う
3. 依存の追加は devDependency に限る。本番コードと Hono のルーティングには手を入れない

### 5.4 AI との分担

TLA+ の構文は小さく、AI は書くのも読むのも得意である。検査器の反例が客観的なフィードバックになるので、AI に書かせて検査を回すループは相性がよい。ただし次の 3 点は人が点検する。

1. 性質が自分の言いたいことと合っているか。検査器は書いた性質を満たすかしか見ない
2. モデルが実装から抜き出したものとして妥当か。AI は性質が自明に成り立つモデルを書きがちである。たとえば送金を 1 手にまとめれば途中でお金が消えないは当たり前に成り立つが、実装は 2 手で、その間の危険を検査していない
3. 反例が本物の設計ミスか、モデルの書き過ぎか

この 3 点を AI に任せると、検査が通っても要件を満たしているとは言えない。

## 6. よくあるつまずき

| つまずき | 症状 | 直し方 |
| --- | --- | --- |
| 状態の漏れ | 性質が書けない、同じ操作を何度も繰り返せる | 性質に出てくる変数を状態に足す |
| 計算で求まる値の重複 | 食い違った状態が作れる | ラベルを状態変数にせず、変数から計算して求める |
| guard の書き忘れ | 反例で前提条件を破る遷移が出る | 操作の前提条件を書く |
| 状態を減らしすぎる | 検査は通るが、実装の危険を検査していない | 実装の手順と途中の状態をモデルに含める |
| 性質の取り違え | 検査は通るが、要件とズレている | 性質を人が読み直す |

## 依拠する外部事実

| 事実 | 確認元 | 確認日 |
| --- | --- | --- |
| everystate 0.4.14 は Node >= 20、MIT ライセンス、Java 不要。Rust 実装で TLC 互換。CLI と JS API を持つ | npm registry の everystate メタデータと README | 2026-12-26 |
| everystate の CLI・終了コード・trace 形式・`-json`・`test`・`conform` の仕様 | everystate の README | 2026-12-26 |
| react-tla のモデルと検査内容、`find` / `explain` / `conformance` サブコマンド | kitten/react-tla の README | 2026-12-23 |
| TypeScript から使えるパッケージとその説明 | npm registry (tla-ts、tla-checker、@tlaplus-plugin/cli、@informalsystems/quint、tlaplus-mcp、@0no-co/react-tla) | 2026-12-26 |
| 会話の工程の決まりと「完了の知らせの受け付け」 | docs/design/features/conversation-stage.md | 2026-12-26 |
