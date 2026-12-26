# 一覧とツリーの並び替え

- 種別: 機能設計書
- 対象 UC: UC-001 (docs/design/USECASES.md)

## 何を作るか

PC の一覧のカラムと、左のツリーのプロジェクトの並びを、マウスでドラッグして好きな順に変えられるようにする。変えた並びはアプリに保存し、どのタブや端末、ワークスペースで開いても同じ順で表示する。

**使う人**: PC の画面を使う開発者

**流れ**:

1. 一覧かプロジェクトのボードで、カラムの見出しを押したままマウスを動かす。カラムの見出しがマウスについて動き、離した位置に入る
2. 左のツリーで、プロジェクトの名前を押したままマウスを動かす。プロジェクトがマウスについて動き、離した位置に入る
3. 並びはすぐ画面に反映され、別のタブや端末で開いた一覧・プロジェクトのボード・切り替えの窓・移動先の候補でも同じ順になる
4. マウスのボタンを押したまま動かさずに離すと、プロジェクトを開くなど、これまでのクリックの動きのままになる
5. 途中で Esc を押すか、並べ替えられる場所の外で離すと、元の順に戻る

**主な決まり**:

- 一覧とプロジェクトのボードの 8 つのカラムは、初期状態では「要対応」「応答」「設計」「実装」「マージ承認」「PR」「ペンディング」「完了」の順に並ぶ (BR-164)
- カラムは 8 つとも同じように動かせる。要対応も左端から外せる (BR-164)
- プロジェクトの並びは全ワークスペースで 1 つとし、左のツリーのほか、切り替えの窓と移動先の候補にも同じ順を使う (BR-165)
- プロジェクトの色は登録した順のままで、並び替えても変わらない (BR-165)
- カードをドラッグしても、会話のステータスやカラムは変わらない

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| カラムの並び替えの結果 (ドロップ位置から新しい並びを決める) | デシジョンテーブル | 状態機械: ドラッグの途中の状態は画面だけが持ち、保存するのは離した時点の並びだけである |
| プロジェクトの並び替えの結果 (ドロップ位置から新しい並びを決める) | デシジョンテーブル | 状態機械: ドラッグの途中の状態は画面だけが持ち、保存するのは離した時点の並びだけである |
| カラムの並びの保存と読み出し | 不変条件, 契約 | デシジョンテーブル: 条件の組み合わせで結果が変わらず、保存した並びの全体性だけを守る |
| プロジェクトの並びの保存と読み出し (一部のプロジェクトだけを渡したときの適用を含む) | 不変条件, 契約, デシジョンテーブル | 状態機械: 保存済みの順に新しい順を当てるだけで、状態が移らない |

## 入出力と振る舞い

### この機能の前提

- 画面は UI_SKETCH.html の `pc-home--column-drag` (カラムをドラッグしている一覧) と `pc-home--project-drag` (プロジェクトをドラッグしている左のツリー) を手本にする。静止画では札を挿入位置に置いて示しているが、実際の画面では札はマウスに追従し、カラムやプロジェクトの位置は離すまで動かない
- カラムの並びは一覧とプロジェクトのボードで共通とする。どちらのボードで変えても、両方のボードの並びが変わる
- プロジェクトの並びは、左のツリー、切り替えの窓、移動先でプロジェクトを選ぶ候補でも使う。スマホのプロジェクトのタブ、会話を始める画面のプロジェクトの候補、会話履歴を引き継ぐときのプロジェクトの候補も同じ順にする
- `GET /api/workspaces` の `projectIds` は所属の確認に使うため登録順のままにする
- プロジェクトの色は、表示するプロジェクトのうち登録順で数えた位置に割り当てる (`features/inbox.md`「カードの中身」)。並び替えても変わらない
- スマホの画面にはカラムと左のツリーが無いため、並び替えの操作は作らない。スマホの一覧とプロジェクトの画面は、これまでどおり要対応と進行中をそれぞれの順に並べる

### カラムの並び替え

カラムの見出しを主ボタンで押し、4px 以上動かすとドラッグを始める。見出しを押しただけで離したときは何もしない。ドラッグを始めたら、押したカラムの見出しを半透明の札にしてマウスに追従させ、元のカラムを薄くする。挿入位置には、カラムの高さの 2px の accent の縦線を出す。ドラッグ中はマウスのカーソルを `grabbing` にし、ボードの中の文字を選べないようにする。

| 操作 | 画面に起きること |
| --- | --- |
| カラムの見出しを押したままマウスを動かす | 札と挿入位置の縦線が出る。ボードの左右の端に近づくと、ボードが横に自動でスクロールする |
| 見出しの列の中央より左で離す | そのカラムの前に挿入する |
| 見出しの列の中央より右で離す | そのカラムの後ろに挿入する |
| ボードの中で離す | 挿入位置にカラムを移し、新しい並びを保存する。元の位置と同じなら何もしない |
| ボードの外で離す、Esc を押す、ポインタが取り消される | 元の順に戻してドラッグをやめる |
| 保存に失敗する | 最後に保存できた並びに戻し、メッセージ行にサーバーが返した `message` を出す。応答が無いときは「カラムの並び順を保存できませんでした。もう一度お試しください。」を出す |

| 離した場所 | ドロップ位置 | 結果 |
| --- | --- | --- |
| 並べ替えられる場所の外 | どれでも | 何もしない。元の順のまま |
| 並べ替えられる場所の中 | 元の位置と同じ | 何もしない。元の順のまま |
| 並べ替えられる場所の中 | 元の位置と違う | その位置に移し、新しい順を保存する |

- ボードの中で離したときの挿入位置は、ポインタの横位置で決める。カラムの矩形の外 (カラムの下の余白など) でも、ボードの内側なら横位置にいちばん近いカラムの境界に入れる。ポインタがボードの矩形の外にあるときは元に戻す
- ドラッグ中はボードのカーソルを動かさない。並び替えたあとも、カーソルは同じ会話のカードに付いていく (`features/inbox.md`「開いたままの更新とカーソルの追従」)
- 並び替えたあとのキー操作 (`h` / `l`、`0` / `$`、検索) は、画面に表示している新しい並びのとおりにカラムを移る。マーク中の移動先のカラムの選択も同じ
- 保存が終わるまで、そのボードでは次のドラッグを始められない

### プロジェクトの並び替え

左のツリーのプロジェクト名を主ボタンで押し、4px 以上動かすとドラッグを始める。押しただけで離したときは、これまでどおりそのプロジェクトのボードを開く。プロジェクトの開閉ボタンからはドラッグを始めない。検索語が空でないときは、プロジェクトのドラッグを始めない。

プロジェクトのドラッグ中は、押した名前を書いた半透明の札がマウスについて動く。元のプロジェクトの見出しと子は薄くなる。挿入位置は、プロジェクトの一覧の幅いっぱいの 2px の accent の横線で示す。マウスのカーソルは `grabbing` にし、ツリーの中の文字は選べない。

| 操作 | 画面に起きること |
| --- | --- |
| プロジェクト名を押したままマウスを動かす | 札と挿入位置の横線が出る。ツリーの中央の上下の端に近づくと、ツリーが縦に自動でスクロールする |
| プロジェクトの塊 (見出しと子) の中央より上で離す | そのプロジェクトの前に挿入する |
| プロジェクトの塊の中央より下で離す | そのプロジェクトの後ろに挿入する |
| プロジェクトの一覧の中で離す | 挿入位置にプロジェクトを移し、新しい並びを保存する。元の位置と同じなら何もしない |
| プロジェクトの一覧の外で離す、Esc を押す、ポインタが取り消される | 元の順に戻してドラッグをやめる |
| 保存に失敗する | 最後に保存できた並びに戻し、メッセージ行にサーバーが返した `message` を出す。応答が無いときは「プロジェクトの並び順を保存できませんでした。もう一度お試しください。」を出す |

| 離した場所 | ドロップ位置 | 結果 |
| --- | --- | --- |
| 並べ替えられる場所の外 | どれでも | 何もしない。元の順のまま |
| 並べ替えられる場所の中 | 元の位置と同じ | 何もしない。元の順のまま |
| 並べ替えられる場所の中 | 元の位置と違う | その位置に移し、新しい順を保存する |

- プロジェクトの一覧の中で離したときの挿入位置は、ポインタの縦位置で決める。行の隙間や一覧の下の余白は、直前のプロジェクトの後ろ (先頭の上なら先頭の前) とみなす。ポインタがプロジェクトの一覧の外にあるときは元に戻す
- 並べ替えられるのは「プロジェクト」の見出しの下に並ぶプロジェクトだけとする。要対応、ホームのターミナル、見出しの「＋」は動かせない
- 展開しているプロジェクトは、子の会話とターミナルを含む塊ごと動かす。開閉の状態はプロジェクトに付いたままにする
- ドラッグ中は、マウスを乗せたプロジェクト名の全文カードを出さない
- ドラッグのあとも、フォーカスは同じプロジェクト名のボタンに残る。並び替えたあとのキー操作 (`j` / `k`、`h` / `l`) は、画面に表示している新しい並びのとおりに移る
- 「すべてのワークスペース」の表示中は全プロジェクトを並べ替えられる。1 つのワークスペースの表示中は、そのワークスペースのプロジェクトだけを並べ替える
- 保存が終わるまで、そのツリーでは次のプロジェクトのドラッグを始められない

### 並び順の保存と読み出し

カラムの並びは、アプリ全体の設定の `settings` テーブルのキー `board_column_order` に、8 つのカラムの名前の配列で保存する。プロジェクトの並びは、`projects` テーブルの `sort_order` に保存する。`sort_order` は空を許し、値が無い行は登録順 (`rowid`) として読む。既存の行は移行で `rowid` の値で埋める。

| 保存するもの | 守る約束 | どこで守るか |
| --- | --- | --- |
| カラムの並び | 8 つのカラムの名前がそれぞれちょうど 1 回ずつ現れる。未知の名前と重複は保存しない。保存値に欠けた名前や知らない名前があるときは、正しい名前を保存した順に並べ、欠けた名前を既定の順で末尾に足して読む。同じ名前が重複していたら最初の 1 つだけを使う | 保存 API の検査で確かめ、読み出し時に正規化する |
| プロジェクトの並び | 登録中のプロジェクトが、それぞれちょうど 1 回ずつ順に現れる。並び替えの要求に含まれないプロジェクトは元の位置を保つ。未知・未登録の ID と重複は保存しない。新しいプロジェクトは、解除済みを含む全行の最大値の次に足す。解除・復元・ワークスペースの移動では位置を変えない。同じ値の行は登録順 (`rowid`) で並べる | 保存 API の検査とトランザクションで確かめ、読み出し時に `sort_order` と `rowid` で並べる |

| 要求に含まれるプロジェクト | 現在の並びでの位置 | 結果 |
| --- | --- | --- |
| 登録中のすべてのプロジェクト | どれでも | 要求の順に全体を並べ直す |
| 登録中の一部のプロジェクト | そのプロジェクトが現在の並びで占める位置 | その位置に要求の順で入れ、含まれないプロジェクトは元の位置のまま |
| 未知・未登録の ID を含む、または同じ ID が 2 回以上ある | どれでも | 保存せず、400 `invalid_input` を返す |
| 空の配列 | どれでも | 何もせず、現在の並びを返す |

- ドラッグ中に別のタブでの並び替えなどで並びが変わっても、ドラッグを終えるまで画面の並びは変えない。離したあとに最新の一覧へ合わせる
- ドラッグ中の札と挿入位置の線は `aria-hidden` にし、読み上げソフトには読ませない。保存中であることを示す専用の表示は出さず、並び替えの結果を読み上げる専用の通知も出さない
- カラムの並びを保存すると、登録中の全プロジェクトの ID を `project_ids` に入れ、`membership_changed: false` を付けて一覧の変更を配信し、開いているほかのタブの一覧とボードも読み直す
- プロジェクトの並びを保存すると、登録中の全プロジェクトの ID を `project_ids` に入れ、`membership_changed: false` を付けて一覧の変更を配信し、開いているほかのタブの一覧・ボード・ツリーも読み直す
- プロジェクトの並びの位置は、登録中のプロジェクトのうちで数える。解除したプロジェクトは表示しないが、`sort_order` は残す。復元すると元の位置に戻る。新しく登録するプロジェクトの `sort_order` は、解除済みを含む全行の `sort_order` の最大値に 1 を足した値 (行が無ければ 1) とする。`sort_order` が無い行は `rowid` を値とみなして最大値を求める

## API

共通の規約 (接続範囲、エラーの形) は DESIGN.md「横断規約」の「接続範囲」と「エラー応答」に従う。

### PUT /api/settings/board-columns

カラムの並びを保存する。

```json
{ "columns": ["urgent", "reply", "design", "implement", "merge", "pr", "pending", "done"] }
```

- 応答: 200 `{ "columns": [ ... ] }`。保存した 8 つのカラムの並びを返す
- 失敗: `columns` が 8 つのカラム名をそれぞれ 1 回ずつ含まないときは 400 `invalid_input`、保存できなければ 500 `internal`。メッセージは「カラムの並び順が正しくありません。読み直してください。」または「カラムの並び順を保存できませんでした。もう一度お試しください。」

### PUT /api/projects/order

画面に表示しているプロジェクトの新しい並びを保存する。

```json
{ "projectIds": ["01JC…", "01JK…"] }
```

- `projectIds` は、その画面に表示している登録中のプロジェクトの ID を新しい順に並べた配列とする。すべてのワークスペースの表示中は全プロジェクト、1 つのワークスペースの表示中はそのワークスペースのプロジェクトを渡す
- 応答: 200 `{ "projectIds": [ ... ] }`。保存後の、登録中の全プロジェクトの並びを返す
- 失敗: `projectIds` に重複や未知・未登録の ID があるときは 400 `invalid_input`、保存できなければ 500 `internal`。メッセージは「プロジェクトの並び順が正しくありません。読み直してください。」または「プロジェクトの並び順を保存できませんでした。もう一度お試しください。」

### 一覧とプロジェクトの応答

- `GET /api/inbox` は、`columns` を保存したカラムの並びで返す (`features/inbox.md`「GET /api/inbox」)
- `GET /api/projects` は、`projects` を保存したプロジェクトの並びで返し、各プロジェクトに `colorIndex` を入れる (`features/inbox.md`「GET /api/projects」)
- `GET /api/switcher` は、`projects` を保存したプロジェクトの並びで返し、各プロジェクトに `colorIndex` を入れる。各ワークスペースの `projectIds` も保存した並びで返す (`features/switcher.md`「GET /api/switcher」)
- `GET /api/workspaces/:id/projects` は、保存したプロジェクトの並びで返し、各プロジェクトに `colorIndex` を入れる (`features/workspaces.md`「移動元の候補と削除」)
- `colorIndex` は、その応答に含めるプロジェクトを登録順 (登録したときの順) に並べたときの 0 から始まる位置である。並び替えても変わらない。色の割り当ては `features/inbox.md`「カードの中身」に従う

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| カラムの並びの既定値、入力の検査、保存値の正規化 | 共有 | `src/shared/settings/board-columns.ts` | 作る |
| カラムの並びの正規化の性質テスト | テスト | `src/shared/settings/board-columns.prop.test.ts` | 作る |
| プロジェクトの並びの列を足す → projects。マイグレーションの SQL は Drizzle Kit で生成し、既存の行を `rowid` で埋める | DB | `src/shared/db/schema.ts` | 足す |
| プロジェクトの色の位置 (`colorIndex`) を応答に足す | 共有 | `src/shared/inbox/schema.ts`、`src/shared/api/workspaces.ts` | 足す |
| カラムの並びの保存 | ユースケース | `src/server/modules/settings/usecase/save-board-columns.ts` | 作る |
| カラムの並びの保存と配信 → settings | インフラ・API | `src/server/modules/settings/domain/ports.ts`、`src/server/modules/settings/adapter/dependencies.ts`、`src/server/modules/settings/adapter/routes.ts` | 足す |
| プロジェクトの並びの適用 (一部のワークスペースだけを渡したときの位置の保ち方を含む) | ドメイン | `src/server/modules/workspace/domain/project-order.ts` | 作る |
| プロジェクトの並びの適用の性質テスト | テスト | `src/server/modules/workspace/domain/project-order.prop.test.ts` | 作る |
| プロジェクトの並びの保存 → projects、配信 | ユースケース | `src/server/modules/workspace/usecase/reorder-projects.ts` | 作る |
| プロジェクトの並びの保存の経路と配信 | ドメイン・インフラ・API | `src/server/modules/workspace/domain/project-settings.ts`、`src/server/modules/workspace/adapter/project-routes.ts`、`src/server/modules/workspace/adapter/project-repository.ts`、`src/server/modules/workspace/adapter/workspace-repository.ts`、`src/server/modules/workspace/adapter/project-dependencies.ts`、`src/server/main.ts`、`src/server/dev.ts` | 足す |
| 一覧の並びの読み出し → projects、settings | インフラ | `src/server/modules/inbox/adapter/inbox-repository.ts` | 足す |
| 一覧・ツリー・切り替えの窓の応答に並びと `colorIndex` を入れる | ユースケース・インフラ | `src/server/modules/inbox/domain/ports.ts`、`src/server/modules/inbox/usecase/build-inbox.ts`、`src/server/modules/inbox/usecase/build-tree.ts`、`src/server/modules/inbox/usecase/build-switcher.ts` | 足す |
| 一覧のボードのカラムのドラッグ | UI | `src/front/components/board/Board.tsx` | 足す |
| ドロップ位置から新しいカラムの並びを決めること | UI | `src/front/components/board/board-drag.ts` | 作る |
| 左のツリーのプロジェクトのドラッグ | UI | `src/front/components/tree.tsx` | 足す |
| ドロップ位置から新しいプロジェクトの並びを決めること | UI | `src/front/components/tree-drag.ts` | 作る |
| 並び順の保存の呼び出しと読み直し | UI | `src/front/lib/inbox-store.ts`、`src/front/pages/inbox.tsx`、`src/front/pages/project.tsx` | 足す |
| プロジェクトの色を `colorIndex` から引く | UI | `src/front/pages/inbox.tsx`、`src/front/components/tree.tsx`、`src/front/components/settings/SettingsForm.tsx`、`src/front/components/settings/project-section.tsx`、`src/front/components/MoveProjectDialog.tsx`、`src/front/components/switcher/Switcher.tsx`、`src/front/lib/switcher/candidates.ts` | 足す |
| ドラッグの結果の単体テスト | テスト | `src/front/components/board/board-drag.test.ts`、`src/front/components/tree-drag.test.ts` | 作る |
| 画面の並び替えの単体テスト | テスト | `src/front/pages/inbox.test.tsx`、`src/front/pages/project.test.tsx`、`src/front/components/tree.test.tsx` | 足す |
| 並び順の保存と読み出しの結合テスト | テスト | `src/server/modules/inbox/adapter/routes.test.ts`、`src/server/modules/workspace/adapter/project-routes.test.ts`、`src/server/modules/settings/adapter/settings.integration.test.ts` | 足す |
| カラムとプロジェクトをドラッグして並び替える E2E | E2E | `e2e/ordering.spec.ts` | 作る |

## エッジケースの決定

1. 空・最小データ: プロジェクトが 0 件のときは、ボードの代わりに空の表示が出るため、カラムもプロジェクトも並び替えられない。プロジェクトが 1 件のときは並びが変わらないので保存しない。保存値が無い・読めないときは、カラムは既定の順、プロジェクトは登録順で表示する
2. 上限・境界値: カラムは 8 つで固定である。プロジェクトの件数に上限を設けない。ドラッグを始めるのは 4px 以上動かしたときとし、それ未満はクリックとして扱う。長いプロジェクト名は、ドラッグ中の札ではツリーの幅まで折り返して全文を出し、ツリーの行ではこれまでどおり末尾を「…」で切る
3. エラー時に利用者へ見えるもの: 保存に失敗したら、最後に保存できた並びに戻し、メッセージ行にエラーを出す。読み込みに失敗したときの表示は、これまでどおり (`features/inbox.md`「サーバーにつながらないとき」)
4. 並行操作・二重実行: 同じ一覧で保存が終わるまで次のドラッグを始められない。別のタブで同時に並び替えたときは、後に保存した並びを使う。保存に失敗した操作を自動でやり直さない
5. 再表示時の整合: 並び順は一覧・ツリー・切り替えの窓・移動候補の応答から読む。ドラッグ中に配信や 5 秒ごとの読み直しで並びが変わっても、ドラッグを終えるまで画面の並びは変えない。離したあとに最新の一覧へ合わせる
6. 表示の寿命: ドラッグ中の札・薄くなった元の項目・挿入位置の線は、離すか取り消すと消える。保存に失敗したときのメッセージは、メッセージ行の決まりに従う (`features/notices.md`「メッセージ行」)
7. 送る前のデータ: 並び順は離した時点ですぐ保存する。下書きや取り消しの猶予は持たない。保存に失敗したときは、最後に保存できた並びを残す
8. 状態の移り変わり: カラムの並び替えの結果とプロジェクトの並び替えの結果: デシジョンテーブルで決めた
9. 自動で進むこと: 保存の失敗を自動でやり直さない。別のタブの変更は配信で読み直す。ドラッグの自動スクロールはマウスが端に近いあいだだけ動き、離すか端から離れると止まる
10. 端末と画面をまたぐこと: カラムとプロジェクトの並びはサーバーに置き、すべてのタブと端末で共有する。ドラッグ中の札と挿入位置の線は、操作しているタブの中だけに出す。スマホの画面には並び替えの操作を置かない
11. 並びと数え方: カラムの中のカードの並びと枚数は変えない (`features/inbox.md`「並びと経過」)。プロジェクトの並びを変えても、プロジェクトの色と件数は変わらない。切り替えの窓の候補は、未読の会話を先頭に置く。未読の会話とそれ以外の候補の中では、最近開いた記録と最後の更新の順を優先し、記録の無いプロジェクトの間だけで保存した並びを使う
12. 既存への波及: 次の決まりと振る舞いを変える
   - 設計書の `DESIGN.md`「データスキーマ」「API 一覧」「横断規約」の「画面の共通の作り」、`USECASES.md` の BR-001・BR-164・BR-165 と受け入れ基準、`OVERVIEW.md` の機能の一覧、`phone.md`・`conversation.md`・`conversation-resume.md` のプロジェクトの並びの記述を、この設計に合わせて変える
   - 一覧のカラムの順を固定する決まり (`features/inbox.md`「ボードのカラム」「並びと経過」) と、要対応をいちばん左に置く決まり (BR-001、US-002 の受け入れ基準) を、初期状態の並びとして変える
   - プロジェクトを登録順に並べる決まり (`features/inbox.md`「左のツリー」、`features/switcher.md`、`features/workspaces.md`、US-001 の受け入れ基準) を、保存した並びに変える
   - プロジェクトの色を、表示する一覧の番号からではなく、登録順で数えた位置 (`colorIndex`) から引くように変える (`src/front/pages/inbox.tsx`、`src/front/components/tree.tsx`、`src/front/components/settings/SettingsForm.tsx`、`src/front/components/settings/project-section.tsx`、`src/front/components/MoveProjectDialog.tsx`、`src/front/components/switcher/Switcher.tsx`、`src/front/lib/switcher/candidates.ts`)
   - `projects` に `sort_order` を足す移行では、既存の行を登録順 (`rowid`) の値で埋め、既存の並びを保つ
   - 一覧とプロジェクトのボード・左のツリー・切り替えの窓・移動候補のテストで、固定の並びを前提にしている期待値を合わせる (`src/front/pages/inbox.test.tsx`、`src/front/pages/project.test.tsx`、`src/front/components/tree.test.tsx`、`src/front/components/settings/project-section.test.tsx`、`src/server/modules/inbox/adapter/routes.test.ts`、`src/server/modules/workspace/adapter/project-routes.test.ts`)
   - `colorIndex` を足す応答の見本と完全一致の期待値を合わせる (`src/front/lib/inbox.test-support.ts`、`src/front/lib/inbox-store.test.ts`、`src/front/lib/notifications.test.ts`、`src/front/lib/conversation/status-command.test.ts`、`src/front/components/switcher/Switcher.test.tsx`、`src/front/components/WorkspacePicker.test.tsx`、`src/front/lib/switcher/candidates.test.ts`、`src/front/lib/switcher/candidates.prop.test.ts`、`src/front/components/tree-state.prop.test.ts`、`src/front/lib/workspaces/move-candidates.prop.test.ts`、`src/front/buffer/history-ready.test.tsx`、`src/front/buffer/interaction.test.tsx`、`src/front/components/lifecycle/close-from-row.test.tsx`、`src/server/modules/inbox/adapter/switcher.integration.test.ts`)
   - `projects` に直接 INSERT するテストの前提データ (`src/test/workspace-fixture.ts`、`src/server/modules/inbox/test-support.ts`、`e2e/seed-project.mjs` など) は `sort_order` を省いたままでよい。値が無い行は登録順 (`rowid`) として読むため、既存の並びを保つ
   - スマホの一覧は、応答の `columns` の順ではなく、これまでどおり要対応と進行中をそれぞれの比較で並べる (`src/front/phone/screens/ListScreens.tsx`)
   - `UI_SKETCH.html` に、カラムとプロジェクトをドラッグしている画面 (`pc-home--column-drag`、`pc-home--project-drag`) を足す

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-002）一覧のボードでカラムの見出しをマウスでドラッグして離すと、そのカラムが離した位置に移り、別のタブで開いた一覧とプロジェクトのボードでも同じ並びになる | E2E |
| （US-002）左のツリーでプロジェクトの名前をマウスでドラッグして離すと、そのプロジェクトが離した位置に移り、切り替えの窓と移動先の候補でも同じ並びになり、プロジェクトの色は変わらない | E2E |
| （US-002）「すべてのワークスペース」の表示中にプロジェクトを並び替えると全プロジェクトが 1 つの順になり、1 つのワークスペースの表示中に並び替えても、ほかのワークスペースのプロジェクトの位置は変わらない | 結合 |
| （US-002）カラムかプロジェクトの並び順の保存に失敗したときは、最後に保存できた並びに戻り、メッセージ行にエラーが出る | 単体 |
| （US-002）左のツリーで検索語を入れているあいだはプロジェクトをドラッグできず、検索語を消すと元の並びのままになる | 単体 |
| （US-002）カラムの見出しやプロジェクト名を押したまま動かさずに離すと、並びは変わらず、プロジェクト名ではプロジェクトのボードが開く | 単体 |
| （US-002）カラムやプロジェクトのドラッグ中に Esc を押すか、並べ替えられる場所の外で離すと、並びは変わらず元の位置に戻る | 単体 |

E2E 対象動線: （US-002）一覧のボードでカラムの見出しをマウスでドラッグして離すと、そのカラムが離した位置に移り、別のタブで開いた一覧とプロジェクトのボードでも同じ並びになる

E2E 対象動線: （US-002）左のツリーでプロジェクトの名前をマウスでドラッグして離すと、そのプロジェクトが離した位置に移り、切り替えの窓と移動先の候補でも同じ並びになり、プロジェクトの色は変わらない
