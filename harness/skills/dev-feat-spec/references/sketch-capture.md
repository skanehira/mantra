# UI スケッチを撮影して会話と設計 PR で見せる (スクリーンショットと動画)

- 種別: 手順書
- 読み手: dev-feat-spec で UI/UX を提案するエージェント
- 生成するもの: UI スケッチと、提案する画面のスクリーンショット (PNG) または動画 (WebM)
- 消費者: 会話で案を選ぶ開発者、設計 PR をレビューする人、設計を検査する subagent

会話では案を選ぶための画面の証跡 (スクリーンショットか動画) を質問に添える。設計 PR では変更前と変更後の画面の証跡を本文に貼る。どちらも UI スケッチをブラウザで描画して撮る。媒体の基準と品質・確認は `<HARNESS_ROOT>/guidelines/core/verification.md`「証跡の媒体」に従う。

## 既存の部品と用語を調べる

既存のプロジェクトに画面・表示項目・操作を足す案は、作る前に次の 3 つを調べ、それに沿って作る。調べずに作ると、既にある部品と同じものを別に作る案や、共通の決まりと違う見た目の案、既存と違う呼び名の案になる。そうなると、開発者の指摘を受けて案を作り直すことになる。

| 調べるもの | 調べ方 | 案での使い方 |
| --- | --- | --- |
| 既存の部品 | 似た表示や操作を持つ画面のコンポーネントを読む (例: 画像を表示する部品を検索して探す) | 使えるものはそのまま使う。別の画面で同じ表示をしているなら、共通部品に切り出す案にする |
| 共通の見た目の決まり | UI の語彙・テーマのトークン・スケッチの「デザイン方針」を読む (`dev-spec` の `references/ui-sketch.md`「5.0 既存の UI 語彙の取り込み」) | 選択・強調・状態の表し方は既存の決まりを使う。新しい表し方を作らない |
| 呼び名 | 画面の表示語、設計書の用語集、機能設計書での呼び方を読む | 新しい表示や項目は既存の呼び名で呼ぶ。同じものに別の名前を付けない |

案を出すときは、流用する部品・決まり・呼び名と、新しく作る部分を分けて書く。既存のものを使わない案にするときは、その理由を添える。

## 会話で UI/UX を提案する

対話のモードでは、開発者に判断を求める前に画面を撮る。画面を描く前に、上の「既存の部品と用語を調べる」を行う。issue 番号や `gh` は要らない。「使えるか確かめる」以降の PR 用の手順は、ここで参照する箇所だけを使う。

1. 提案用の HTML と画面の証跡 (画像・動画) はリポジトリの外に置く。作業用のディレクトリが無ければ `SCRATCH=$(mktemp -d)` で作る。以降の `<SCRATCH>` はその絶対パスに置き換える
2. `docs/design/UI_SKETCH.html` を `<SCRATCH>/UI_SKETCH.html` に写し、変更前の画面を残して案ごとに画面を作る。スケッチが無ければ、既存画面の部品や文言に合わせて、提案する部分だけを `<SCRATCH>/UI_SKETCH.html` に描く。どちらも「スケッチの口」に従って画面 ID を付け、架空のデータを使う
3. 案ごとに、Skill ツールで名前が `ux-heuristics` で終わるスキルを起動して使い勝手を評価し、重さの高い問題を直す。続けて、Skill ツールで名前が `frontend-design` で終わるスキルを起動して見た目を作り込む。スキルの SKILL.md を Read することや、記憶にある知識で代えることは起動に当たらない。別の subagent に評価させることや、自作の CSS で作り込むことも起動の代わりにならない。議論で方針が変わり案を差し替えるときも、前の案の評価で済ませず、新しい案ごとに 2 つを起動し直す。起動のしかたと見つからないときの扱いは `<HARNESS_ROOT>/skills/dev-spec/references/ui-sketch.md`「ux-heuristics の起動のしかた」「frontend-design の起動のしかた」に従う。評価を先に行い、作り込みを後にする (作り込んだ後に構造を直すと、作り込みをやり直すことになるため)。直さなかった問題は、手順 6 で該当する確認点に添える
4. 判断に必要な違いが分かる範囲を撮る。配置を比べるなら同じデータと幅で各案を、幅による切り替えなら広いときと狭いときを撮る。状態を変える案は、既定の状態だけでなく操作後の状態 (開いた・保存した・エラー・0 件など) も画面 ID を分けて撮る。端末ごとの置き場所と操作を含む案 (SKILL.md 設計モードの手順 4「ユーザーから見た変化」) は、スマホの幅 (`--width 390`) でも撮り、タッチでの操作を説明に添える。操作の流れを変えるなら、例えば「商品を追加」を押す前と、入力欄が開いた後を順に見せる。動き・操作の連続・タイミングが判断の対象なら、下の「動画で見せる」の手順で動画を撮る。静止した見た目・文言・配置の比較なら画像を撮る

   撮影ごとに、案・状態・幅を区別できるファイル名を付ける。撮り直すときは `list-wide-2.png` のように別の名前にし、会話に出したパスを上書きしない。同じパスに上書きすると、リロードするまでブラウザに前の画像が残る。撮影は `capture-sketch.sh` で行い、ブラウザを直接操作して撮らない。スクリプトは、画面 ID が口に無いとき、描画で例外が出たとき、出力先に既にファイルがあるときに失敗する。次の例では、幅で表示を切り替える案 (`list`) を 640 px と 368 px で撮る。4 列に固定する案 (`list-fixed`) は狭いときだけ表示が異なるので、368 px で撮る。

   ```bash
   mkdir -p <SCRATCH>/screens
   <HARNESS_ROOT>/skills/dev-feat-spec/scripts/capture-sketch.sh <SCRATCH>/UI_SKETCH.html list <SCRATCH>/screens/list-wide.png --width 640
   <HARNESS_ROOT>/skills/dev-feat-spec/scripts/capture-sketch.sh <SCRATCH>/UI_SKETCH.html list <SCRATCH>/screens/list-narrow.png --width 368
   <HARNESS_ROOT>/skills/dev-feat-spec/scripts/capture-sketch.sh <SCRATCH>/UI_SKETCH.html list-fixed <SCRATCH>/screens/list-fixed-narrow.png --width 368
   ```

5. 撮った画像と動画のフレームをすべて Read で開き、撮ろうとした画面 ID の画面で、提案どおりの箇所が写り、表示に崩れがないことを確かめる。あわせて、下の「画像を確かめる」の観点を確かめる。動画は「動画で見せる」の観点も確かめる。画面の状態が案・設計書の説明と食い違うときは、画像ではなくスケッチを直して撮り直す。開発者の指摘で直したときも、撮り直した画像で同じことを確かめてから、直したと報告する。失敗したら「4. 変更後を撮る」の表を見て直し、撮り直す。撮れないときは、どの画面を撮れなかったかと原因を伝える。存在しないパスは書かない
6. 確認点ごとに、何を決めたいか、推奨案とその理由、別の案との違いを短く書く。画像で分からない動きも説明する。開いて確かめた PNG や WebM の絶対パスは、質問ツールに画像の欄があるとき (mantra の `ask_developer`) は質問か選択肢の `images` に渡す。欄が無いときは、ツールを呼ぶ前の本文に次の例のように書く。続けて `ask_developer` で確認点を渡し、質問の文に何を決めてほしいかと背景を、`options` に案の名前・選んだときに起きること・`recommended` を入れる。記号と「推奨」の印は画面が付ける。回答では画像と動画をコードブロックに入れない

```markdown
一覧の幅に合わせて表示を切り替えるかを決めてください。

幅が広いときの表示:

![広い幅での 4 列表示](/abs/scratch/screens/list-wide.png)

幅が狭いときの表示 (幅に合わせて切り替える案):

![狭い幅での 2 段表示](/abs/scratch/screens/list-narrow.png)

幅が狭いときの表示 (常に 4 列の案):

![狭い幅での 4 列表示](/abs/scratch/screens/list-fixed-narrow.png)
```

動きの確認点では、画像の代わりに `![説明](/abs/scratch/videos/list-flow.webm)` を置き、直前に何が起きるかを 1 文で書く。動画の参照はコードブロックに入れない。画像の欄がある質問ツールでは、動画も同じように質問か選択肢の `images` に絶対パスを渡す。

会話に出した画像と動画は、会話で使っている間は残し、使わなくなったら消す。画像と動画のローカルパスは会話だけに書き、設計書や issue、公開する PR には残さない。

## 画像を確かめる

開発者に画像を見せる前と、スケッチを直したと報告する前に、撮り直した画像を Read で開いて、設計書の決定と開発者が決めたこと (確認点の回答・デザイン方針) に照らして次をすべて確かめる。開いていない画像と、観点に合わない画像は見せず、直したとも報告しない。開かずに見せると開発者が最初の検査者になり、報告の後に同じずれを指摘されるためである。

| 観点 | 確かめること |
| --- | --- |
| 画面と状態 | 撮ろうとした画面 ID の画面で、案・設計書の決定・開発者が決めたことのとおりになっている。例: マージ承認の会話なら、作業が終わって証跡がある。古い見本データのまま (「返事を待っています」「worktree なし」など) なら、スケッチを直して撮り直す |
| 見本のデータ | 変更の効果が画像で見える。例: 書式を整えて表示する変更なら、見本に見出しや箇条書きの記号を入れ、整えた結果が写っている |
| 重なり | 枠のラベル、通知、注釈が、本文や大事な文字に重なっていない |
| 列と記号 | 列の値が列の見出しと揃っている。記号 (ダッシュ、矢印、カーソル、四角) が意図した位置にあり、地の色の上でも読める |
| 本文との整合 | 画像の中の値・文言・件数が、会話や PR の説明、機能設計書と食い違っていない |
| 初見の読み取り | 説明文なしで、できる操作の一覧、記法の意味、押すキーと結果の関係が画像から読み取れる。前提になる入力項目が先にあり、状態や隣り合う面の境目は色と形で見分けられる |

余白・配置・字下げを直したときは、既定の状態の 1 枚で終えない。次の状態も画面 ID として持たせ (「スケッチの口」)、撮って開く。

- スクロールの端。先頭と末尾、左右に動く表示では左端と右端
- 狭い幅 (`--width`) と、拡大した表示
- 直した箇所と連動する記号や余白。字下げを逆にしたときに取り残される記号、隣の枠や背景の欠け

合わない画像は、断り書きを添えて出さず、描き直して撮り直す。

## 動画で見せる

スケッチの操作の流れを録画して見せる。媒体の基準と品質・確認は `<HARNESS_ROOT>/guidelines/core/verification.md`「証跡の媒体」に従う。

流れはスケッチの `window.SKETCH_FLOWS` に宣言する。`#screen=<画面 ID>` の静止状態は今までどおりスクリーンショットに使い、動画ではスケッチのボタンに実際の処理を付けて手順を再生する。静止画の切り替えで動きを代用しない。

```js
window.SKETCH_FLOWS = {
  "add-product": {
    screen: "admin-products",
    steps: [
      { click: "[data-sketch-target='add']" },
      { fill: "[data-sketch-target='name']", text: "ぶどう" },
      { click: "[data-sketch-target='save']", wait: 800 },
    ],
    expect: "ぶどう を追加しました",
  },
};
```

- `steps` は `click`・`fill` (selector と text)・`type`・`press`・`hover`・`drag` (`from` と `to`)・`goto`・`wait` を使う。要素には `data-sketch-target="<名前>"` を付けて指す
- `expect` は必須にする。表示される文言 (文字列)、`{ "text": "..." }`、`{ "selector": "..." }` のどれかを書き、流れの終わりに表示されなければ撮影を失敗にする
- 見せる流れの操作だけをスケッチで動くようにする。既存の `#screen=` の口と静止画の撮影は変えない
- `width` と `height` は省略できる。省略時はデスクトップならメインディスプレイの解像度、スマートフォンの画面 (`SKETCH_SCREENS` の `width` が 500 以下) なら 390×780 にする

撮影は `capture-sketch.sh` の出力を `.webm` にする。終了コードは 0 が成功、1 が撮影の失敗、2 が使い方の誤りか出力先に既にある場合である。出力 `after-add-product.webm` のとき、確認用のフレームは `after-add-product.frames/` に置く。

```bash
mkdir -p <SCRATCH>/videos
<HARNESS_ROOT>/skills/dev-feat-spec/scripts/capture-sketch.sh <SCRATCH>/UI_SKETCH.html add-product <SCRATCH>/videos/after-add-product.webm --highlight 12
```

`--highlight <N>` を渡すと、`data-sketch-change="<N>:..."` の要素に赤い枠とラベルを流れの最後の保持中だけ重ねる。`--hold <ms>` で最後の保持時間を変えられる (既定 1200 ms)。`--width` / `--height` で大きさを上書きできる。

| 出力 | 原因 | 直し方 |
| --- | --- | --- |
| `no window.SKETCH_FLOWS` | スケッチにフローの宣言が無い | `window.SKETCH_FLOWS` を書く |
| `no flow "<ID>"` | フロー ID が違う | `window.SKETCH_FLOWS` の ID を確かめる |
| `flow "<ID>" has no expect` / `has no steps` | 終了状態か手順が無い | `expect` と `steps` を書く |
| `TimeoutError: locator.waitFor` | `expect` の状態が表示されない、画面が描けない、または手順の要素が無い | スケッチの処理と手順を直す |
| `page error: ...` | スケッチの JavaScript が例外を投げた | スケッチを直す |
| `no element with data-sketch-change="<N>:..."` | 枠を付ける印が画面に無い | `data-sketch-change` を直す |
| `output already exists: <パス>` | 出力先に既にファイルがある | 別のファイル名にする |
| `flow is too long` / `output is too large` | 10 秒か 20 MB を超えた | 手順を短くする |
| `Executable doesn't exist` | Chromium が無い | `npx playwright@1.65.1 install chromium` |

撮った動画は、フレームをすべて Read で開いて確かめる。変更の核になる表示や動きが写っている、文言が機能設計書と同じ、途中の表示が崩れていない、の 3 点を見る。画面の状態が案や設計書と食い違うときは、スケッチを直して撮り直す。撮り直すときは `after-add-product-2.webm` のように別の名前にする。

会話には `![説明](/abs/scratch/videos/after-add-product.webm)` で出す。動画では alt が使われないので、直前に何が起きるかを 1 文で書く。動画の参照はコードブロックに入れない。

## 使えるか確かめる

設計 PR の作業は、作業用の worktree の最上位で行う。コマンドは `cd "$WT" && …` の形で実行する (SKILL.md「作業用の worktree を作る」)。

```bash
ls docs/design/UI_SKETCH.html
gh --version | head -1
```

- `UI_SKETCH.html` が無い (cli モードのプロジェクトなど) ときは、スケッチを新しく作らない。PR の「画面の変化」は、どの画面のどこに何が増える・変わるかを、画面の表示語で文章に書く
- gh の版が 2.99.0 未満なら `--attach` が無い。スケッチは直すが、PR には画像を貼らず、「画面の変化」を文章で書いて、末尾に「スクリーンショットは gh <版> が添付に対応していないため載せていない」と書く。画像と動画の参照を本文に残さない (ローカルのパスが PR に載るため)。このときは下の「添付して PR を作る」の照合をしない
- 動画は `gh pr create --help` の `--attach` の説明に `video` がある版で添付する (gh 2.103.3 で確認)。無ければ動画は添付せず、動画の部分だけを文章で書いて、末尾に「動画は gh <版> が動画の添付に対応していないため載せていない」と書く。動画の参照を本文に残さない (画像の参照は残す)
- Node.js と npm が要る。Playwright は撮影のスクリプトが初回にキャッシュへ入れる

## スケッチの口

撮影のスクリプト (`scripts/capture-sketch.sh`) は、スケッチに次の 3 つがあることを前提にする。

1. **`#screen=<画面 ID>` で開くと、その画面を描く。** 画面 ID はスケッチの画面一覧が持つ ID である (例: `admin-products`)
2. **描いた画面を包む要素に `data-sketch-screen="<描いた画面の ID>"` を付ける。** 知らない ID を渡されてスケッチが既定の画面に落ちたときは、渡された ID ではなく既定の画面の ID を出す。スクリプトは渡した ID の要素を待つので、知らない ID は時間切れで失敗し、別の画面を撮って成功したことにならない
3. **動画で見せる流れは `window.SKETCH_FLOWS` に宣言する。** 流れの ID、開始する画面 ID (`screen`)、手順 (`steps`)、終了状態 (`expect`) を書く (書き方は下の「動画で見せる」)。静止画の撮影には要らない

React で画面を切り替えるスケッチ (`dev-spec` の `references/ui-sketch.md` の手順で作るもの) なら、次の 2 か所を直せば口ができる。

```jsx
const [screen, setScreen] = useState(
  () => new URLSearchParams(location.hash.slice(1)).get("screen") ?? "login",
);

<div data-sketch-screen={VIEWS[screen] ? screen : "login"}>
  <View />
</div>
```

`VIEWS` (画面 ID から画面のコンポーネントを引く表) と既定の画面 `login` は、そのスケッチの名前に合わせる。

**操作で出る状態は、別の画面 ID として持たせる。** モーダルを開いた状態、保存を拒否されてエラーが出た状態、一覧が 0 件の状態などは、`<画面 ID>--<状態>` (例: `admin-products--add-modal`) の画面としてスケッチの画面一覧に足し、その状態を最初から描く。撮影のスクリプトはボタンを押さない。スケッチのボタンには処理の無いものが多く、押しても状態が変わらないまま撮れてしまうためである。

動画で見せる流れは、スケッチのボタンに実際の処理を付け、`window.SKETCH_FLOWS` の手順で再生する。撮影のスクリプトは `steps` の操作を順に実行する。

## 手順

画像は `<SCRATCH>/issue-<N>/screens/` に置き、リポジトリの中には置かない (コミットに混ざるため)。ファイル名は `before-<slug>.png` / `after-<slug>.png` で、slug は英小文字・数字・`-` だけにする (日本語や括弧を入れると、本文の画像参照が壊れることがある)。`screens/` には検査と PR に載せる最新の画像だけを置く。撮り直したら、古い画像は使わなくなるので `screens/` から消し (残す必要があれば別のディレクトリへ移し)、`after-<slug>-2.png` のように別の名前で撮る (スクリプトは既にあるパスに書かない)。会話に出した画像を、撮り直しの間も会話の参照先として残すのは、対話のモードの `<SCRATCH>/screens/` だけである。撮るのは変わる画面と、変わる状態だけにする。動画は `<SCRATCH>/issue-<N>/videos/` に置き、ファイル名は `before-<slug>.webm` / `after-<slug>.webm` にする。撮り直しと会話の参照先の扱いは画像と同じで、対話のモードでは `<SCRATCH>/videos/` に置く。

### 1. 口と、いまの画面をスケッチに足す (無いときだけ)

スケッチに口が無いか、変わる画面がスケッチに無いときは、設計の変更を入れる前に足す。

- 口が無ければ、上の「スケッチの口」の 2 か所 (と、動画で見せる流れがあれば変更前のスケッチにも `window.SKETCH_FLOWS`) を足す
- 変わる画面が無ければ、いまの実装 (画面のコンポーネント) を読み、いまの見た目と文言のとおりにスケッチへ足す。クラスと部品の名前は実装の UI の語彙からそのまま写す (`dev-spec` の `references/ui-sketch.md`「5.0 既存の UI 語彙の取り込み」)。設計で足す要素はまだ入れない

足したら、設計の変更とは別のコミットにする (`📝 docs: [STRUCTURAL] UI スケッチに <画面名> を足す` など)。いまの画面を写しただけで、設計の判断を含まないためである。このコミットは手順 7 の push で設計の変更と一緒に出る。

### 2. 変更前を撮る

設計の変更を入れる前のスケッチで、変わる画面と状態を撮る。

```bash
<HARNESS_ROOT>/skills/dev-feat-spec/scripts/capture-sketch.sh docs/design/UI_SKETCH.html <画面 ID> <SCRATCH>/issue-<N>/screens/before-<slug>.png
```

新しく作る画面には変更前が無いので撮らない。動きの変化を動画で見せるときは、「動画で見せる」の手順で `before-<slug>.webm` を撮る。変更前の動きがあるときだけ撮り、新しく増える動きだけなら変更後の動画だけにする。

### 3. スケッチを設計どおりに直す

機能設計書の「入出力と振る舞い」に書いた操作と画面に起きることを、スケッチに写す。

- 変わる画面を直す。ボタン・見出し・入力欄の名前と、案内・エラーの文言は、機能設計書に書いたものと同じにする
- 機能設計書の表に書いた状態のうち、レビューで見てほしいもの (モーダル・エラーの表示など) を `<画面 ID>--<状態>` の画面として足す
- **変わった要素に印を付ける。** 足した・変えた要素を包む要素に `data-sketch-change="<issue 番号>:<ラベル>"` を付ける。ラベルは変わり方を 10 字前後で書く (例: `追加するボタン`、`新しいモーダル`、`今日の日付が入る`)。部品が属性を受け取らないときは `<span className="inline-flex">` か `<div>` で包む。印は撮影のときだけ枠になり、スケッチの見た目は変えない。前の設計 PR の印は消さなくてよい (撮影は issue 番号の合う印にだけ枠を付ける)

```jsx
<span data-sketch-change="12:追加するボタン" className="inline-flex">
  <Btn tone="outline">商品を追加</Btn>
</span>
```

スケッチを直したら、`<HARNESS_ROOT>/skills/dev-spec/references/ui-sketch.md`「ux-heuristics の起動のしかた」「frontend-design の起動のしかた」に従って使い勝手を評価し、見た目を作り込んでから、手順 4 で撮る。

### 4. 変更後を撮る

```bash
<HARNESS_ROOT>/skills/dev-feat-spec/scripts/capture-sketch.sh docs/design/UI_SKETCH.html <画面 ID> <SCRATCH>/issue-<N>/screens/after-<slug>.png --highlight <N>
```

スクリプトは画面を包む要素だけを撮る。`--highlight <N>` を渡すと、`data-sketch-change="<N>:..."` の要素に赤い枠と、その上にラベルを重ねて撮る。モーダルの背景の下に隠れた要素 (中心に別の要素が重なっているもの) には枠を付けない。変更前は `--highlight` を付けずに撮る。幅は 1280 px で、スマートフォン向けの画面は `--width 390` を渡す。終了コードが 0 でなければ、出力の 1 行目で原因を見る。動画は `<SCRATCH>/issue-<N>/videos/` を作ってから「動画で見せる」の手順で撮る。`--highlight <N>` は流れの最後の保持中だけ枠を重ねる。

| 出力 | 原因 | 直し方 |
| --- | --- | --- |
| `no element with data-sketch-change="<N>:..."` | その画面に、見えている印が 1 つも無い | 手順 3 の印を付ける。新しく描いた画面全体を見せたいときは、画面を包む要素に印を付ける |
| `TimeoutError: locator.waitFor` | 画面 ID がスケッチに無い、口が無い、またはスケッチが描画の前に壊れた | 画面 ID と口を確かめる。ブラウザで `#screen=<ID>` を付けて開くと、どこで止まるかが見える |
| `page error: ...` | スケッチの JavaScript が例外を投げた | スケッチを直す。エラーの出たまま撮った画像は使わない |
| `output already exists: <パス>` | 出力先に既にファイルがある | 別のファイル名にする。会話に出した画像や、本文に貼った画像は上書きしない |
| `Executable doesn't exist` | Chromium が無い | `npx playwright@1.65.1 install chromium` |

### 5. 画像を開いて確かめる

撮った png をすべて Read で開き、次を確かめる。

- 変更前と変更後で、設計で変えた箇所が見て分かる (足したボタン、開いたモーダル、出したエラーなど)
- 変更後の枠が、変えた箇所をすべて囲み、変えていない箇所を囲んでいない。ラベルが枠の中身や大事な文字を隠していない
- 文言が機能設計書と同じである
- 表示が崩れていない (文字の重なり、はみ出し、読み込みの途中の画面)
- 上の「画像を確かめる」の観点を満たす。余白・配置・字下げを変えたときは、同節の状態も撮って開く

確かめられなければ、スケッチを直して撮り直す。

## PR の本文に載せる

「画面の変化」の節に、変わる画面ごとに小見出しを立て、変更前と変更後の画面の証跡を縦に並べる。動きの変化は動画、静止した変化はスクリーンショットにする。表のセルには画像や動画を入れない。画像の参照は `![画面名と状態](/abs/path.png)` と書く。同じパスを `--attach` に渡すと、gh が alt 付きの参照をアップロード先の URL に書き換える。動画の参照は `![説明](/abs/path.webm)` と書くが、`--attach` では alt 付きの参照にならず、alt なしのベア URL に置き換わる。GitHub はその URL を動画プレーヤーで表示する。画像の alt には画面名と状態を書き、`|` と `]` は全角にする。動画の直前に何が変わるかを 1 文で書く。

```markdown
## 画面の変化

画面は UI スケッチから撮ったもので、例のデータは架空です。変更後の画像の赤い枠が、この PR で変わる箇所です。

### 商品一覧 (管理者)

変更前:

![商品一覧 (変更前)](/abs/scratch/issue-12/screens/before-admin-products.png)

変更後: 「商品を追加」のボタンが増える。

![商品一覧 (変更後)](/abs/scratch/issue-12/screens/after-admin-products.png)

### 商品を追加 (新しいモーダル)

![商品を追加のモーダル](/abs/scratch/issue-12/screens/after-admin-products-add-modal.png)

### 商品を追加する流れ

「商品を追加」を押すとモーダルが下から開き、保存すると一覧に商品が入る。

![商品を追加する流れ](/abs/scratch/issue-12/videos/after-admin-products-add.webm)
```

各画像と動画の前に、何が変わったかを 1 文で書く。画像と動画だけでは、どこを見ればよいかが伝わらないためである。変更前の動きも比べる必要があるときは、変更前の動画 (`before-<slug>.webm`) も並べる。動きが新しく増えるだけのときは変更後の動画だけにする。

## 添付して PR を作る

本文を書き出したら、本文の画面の証跡の参照と添付するファイルが一致することを確かめる。一致しないと、添付されなかったローカルのパスが PR に残る。

```bash
rg -o '!\[[^]]*\]\(([^)]+)\)' -r '$1' <PR の本文のファイル> | sort
find <SCRATCH>/issue-<N>/screens <SCRATCH>/issue-<N>/videos -maxdepth 1 \( -name '*.png' -o -name '*.webm' \) 2>/dev/null | sort
# 2 つの出力が同じであること
```

動画を添付できない gh のときは、`-name '*.webm'` を外して png だけを並べる (本文に動画の参照を書かないため)。`--attach` が無い gh のときは、本文に画像と動画の参照を書かないので、この照合はしない。

動画の参照は `--attach` でベアの URL に置き換わる。添付に失敗したときだけ `![説明](/abs/...webm)` が本文に残る。

PR は撮った png と webm を全件、1 つずつ `--attach` に渡して作る。

```bash
gh pr create --repo "$REPO_SLUG" --base "$DEFAULT" --head design/issue-<N> \
  --title "<タイトル>" --body-file <PR の本文のファイル> \
  --attach <before-...png> --attach <after-...png> --attach <after-...webm>
```

作ったら本文を読み直し、ローカルのパスが残っていないことを確かめる。

```bash
gh pr view <PR 番号> --repo "$REPO_SLUG" --json body -q .body | rg -n '!\[[^]]*\]\(/'
# 何も出なければよい
```

何か出たら、添付に失敗した画像か動画がある。`gh pr edit <PR 番号> --repo "$REPO_SLUG" --body-file <PR の本文のファイル> --attach <png>... --attach <webm>...` で 1 回だけやり直す。それでも残れば、残った参照を「(画面の証跡の添付に失敗した: <画面名>)」の 1 行に置き換えて `gh pr edit --body-file` で書き戻し、最終報告に書く。ローカルのパスを PR に残したままにしない。

PR に画面の証跡を添付できたら、PR の本文はアップロード先の URL を参照する。ローカルの画像と動画は使わなくなるので消す。

## 直しのモード

指摘でスケッチを直したときは、手順 3〜5 をやり直して変更後を撮り直す (変更前は撮り直さない)。撮り直しは別のファイル名で撮り、古い画像と動画は `screens/` と `videos/` に残さない (「手順」)。PR の本文の画像と動画の参照を新しい png と webm の絶対パスに書き換え、`gh pr edit <PR 番号> --repo "$REPO_SLUG" --body-file <PR の本文のファイル> --attach <png>... --attach <webm>...` で更新する。更新した後も、上と同じコマンドでローカルのパスが残っていないことを確かめる。直しのモードのセッションには設計時の `<SCRATCH>` が無いので、変更前の画面は撮り直さず、本文に貼られている画像と動画 (アップロード先の URL) をそのまま残す。

## 依拠する外部事実

| 事実 | 確認元 | 確認日 |
| --- | --- | --- |
| `gh pr create --attach` は 2.99.0 から使え、画像の `![alt](<path>)` のうち添付と同じファイルを指す参照をアップロード先の URL に書き換える | `workflow-create-pr` の SKILL.md「添付できる gh か」「gh pr create の実行」 | 2026-11-16 に同書を読んだ |
| `gh pr edit --attach` も画像の参照をアップロード先の URL (`https://github.com/user-attachments/assets/...`) に書き換える | gh 2.103.3 で、既存の設計 PR の本文を 3 枚の画像つきで差し替え、本文にローカルのパスが残らないことを `gh pr view --json body` で確かめた | 2026-11-16 |
| 撮影のスクリプトは、口のあるスケッチの既知の画面 ID で exit 0 になり、知らない画面 ID・口の無いスケッチ・ページの例外で exit 1 になる | 業務アプリのスケッチ (React 19 + Tailwind の CDN 版、約 210 KB) の写しで実行 (既知の ID は約 4 秒で撮影) | 2026-11-16 |
| 撮影のスクリプトは、出力先に既にファイルがあると exit 2 になり、既存のファイルを上書きしない | `capture-sketch_test.sh` の `test_refuses_to_overwrite_an_existing_output` | 2026-12-23 |
| `--highlight <N>` は、見えている印に枠とラベルを重ね、モーダルの背景の下に隠れた印には付けない。合う印が 0 件 (issue 番号の違い、印の無い画面) なら exit 1 になり、`--highlight` を付けなければ枠は写らない | 同じスケッチで、一覧とモーダルを開いた状態の 2 画面を撮って画像を開き、枠の位置を目で確かめた | 2026-11-16 |
| Playwright 1.65.1 は、`utility-nvim-ui-capture` と同じ版で、ダウンロード済みの Chromium を共有する | `utility-nvim-ui-capture/scripts/nvim-ui-capture.sh` の `playwright@1.65.1` | 2026-11-16 |
| Playwright の `recordVideo` は viewport の大きさで録り、`deviceScaleFactor` を上げても解像度は上がらない | viewport 1280×800、`deviceScaleFactor: 2`、`size: 2560×1600` で撮ると、2560×1600 の映像の左上に 1280×800 のページが描かれ、残りが灰色になった | 2026-12-26 |
| メインディスプレイの解像度は macOS の `system_profiler SPDisplaysDataType` の「Main Display: Yes」のブロックの「UI Looks like」から取る | このマシンのメインディスプレイは 1920×1080 | 2026-12-26 |
| 実際の `docs/design/UI_SKETCH.html` を 1920×1080 で撮ると、1920×1080・VP9・約 740 KB (4.2 秒) になる | プロトタイプで録画して `ffprobe` で確かめた | 2026-12-26 |
| `gh pr create --attach` と `gh pr edit --attach` は、画像の `![alt](/abs/path.png)` を `![alt](https://github.com/user-attachments/assets/...)` に書き換え、動画の `![alt](/abs/path.webm)` は alt なしのベア URL に置き換える。GitHub はその URL を動画プレーヤー (details と video) として表示する | skanehira/mantra-skill-verify のテスト PR #5 で、作成時と編集時の `gh pr view --json body` と GraphQL の `bodyHTML` を確かめた | 2026-12-26 |
| mantra は会話の `![説明](/abs/path.webm)` をその場で自動再生し (ミュート・ループ)、クリックで操作付きモーダルを開く | `e2e/markdown-image.spec.ts` の US-077 と `src/front/buffer/image-item.ts` | 2026-12-26 |
| 動画の撮影スクリプトは、フローを webm に撮り、フレームを抜き、終了状態やページエラーで失敗する | `capture-sketch_test.sh` の 8 件 | 2026-12-26 |
| 表のセルの中の画像参照が `--attach` で書き換わるかは確かめていない | `workflow-create-pr` の SKILL.md「確かめていない前提」 | 2026-12-26 |
