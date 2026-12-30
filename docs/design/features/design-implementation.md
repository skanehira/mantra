# 設計から実装へ

- 種別: 機能設計書
- 対象 UC: UC-002 (docs/design/USECASES.md)
- 読み手: 設計から実装への引き渡しを実装し、検査する人

## 何を作るか

設計が終わると、同じ会話に実装の指示を預け、会話の工程を実装にする。今の番が終わると、同じ会話と作業場所で実装が始まる。新しい会話も worktree も作らない。

**使う人**: 設計の議論の続きとして、同じ会話で実装を任せたい開発者。

**流れ**:

1. 機能の設計を頼み、確定した設計を承認する
2. 実装スキルは、設計に使ったスキルで決まる。dev-feat-spec なら dev-feat-impl、dev-spec なら dev-impl である。設計スキルを起動した記録が無い会話 (Codex で dev-bugfix から読み込んだ場合など) では、設計の AI が知らせた実装スキルを使う
3. 設計の手順が済むと、設計の AI が設計の完了を知らせる。会話の工程が実装になり、実装の指示がこの会話に預けられる
4. 今の番が終わると、預けた指示が同じ会話に届き、実装が始まる。実装の AI は同じ作業場所で実装を進める。dev-spec の設計から続くときは、この会話が実装の指揮をとり、issue ごとの実装は子の会話が新しい worktree で行う
5. 実装が終わると、実装の AI は証跡を会話に並べてマージ承認を知らせる。会話は設計のときの題名と履歴のまま残る

**主な決まり**:

- 設計だけなら完了にして終える。相談やレビューだけの依頼からは実装を始めない (BR-149)
- 実装スキルは設計に使ったスキルで固定し、設定や会話で選ばない。記録が無い会話では、設計の AI が知らせた実装スキルを使う (BR-150)
- 実装の指示には、確定した設計と開発者が実装について指定したことだけを入れる (BR-150)
- 設計から実装へ移るときも、会話と作業場所 (会話の worktree かプロジェクトのディレクトリ) は変えず、新しい会話も worktree も作らない (BR-006、BR-151)
- 設計から実装へ移るときは設計完了にしない。設計完了は設計だけの完了にだけ使う (BR-151)
- 実装は設計の完了を知らせた番が終わってから同じ会話で始まり、1 回の承認につき実装の指示は 1 回だけ預ける (BR-149)
- 会話の題名は設計のときのままにする

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 設計を終えた AI が実装を依頼する条件、実装スキルの決定 | デシジョンテーブル | 状態機械: 判断のたびに依頼と承認内容から決める |
| 設計の完了を知らせるツール | 契約 | 状態機械: 呼び出しごとに結果を返す。会話の実行状態は実行の土台が扱う |
| 実装の指示の預け入れと配達 | シーケンス、不変条件 | 状態機械: 預け入れは 1 つのトランザクションで終わり、配達は既存の届く前の指示の配達に乗る。独立した進捗の状態は持たない |
| 二重の受け付け | 不変条件 | デシジョンテーブル: 結果は入力の組み合わせではなく、主キーと照合の成否で決まる |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| 同時実行・二重実行 | `concurrency.md`「いつ選ぶか」「よくある手段と考慮すべきこと」「検証の手順」 | 同じ承認の完了の知らせが重なっても、開発者の入力や番の終わりと重なっても、実装の指示が二重に預けられたり配達されたりせず、会話の工程と記録が食い違わない | 会話ごとの直列処理, 状態を 1 か所で決める (保存した工程と `design_completions` の主キー), 確認と確保を 1 つのトランザクションで行い確定前に確かめ直す, 配達はキュー行の削除と発言の追加を同じトランザクションで行う | ロックの取る順と待ち, 確定前の再確認, 遅れて届いた知らせ, 停止と再開, 開発者の指示との順序 | 条件: 本物の SQLite、Agent SDK の偽物、git の偽物、偽の時計。手順: `CI=1 vp test --run src/runner/modules/conversation/adapter/complete-design.integration.test.ts src/runner/modules/conversation/adapter/stage-tool.test.ts src/runner/modules/conversation/domain/implementation-request.test.ts src/runner/modules/conversation/domain/implementation-request.prop.test.ts` を流す。合格: 同じ承認の完了の知らせを同時に 2 回呼んでも `design_completions` の行は 1 つで、預ける実装の指示は 1 件だけになり、確定後に番が終わると実装の指示が 1 回だけ届き、工程が実装になる。確認から確定までのあいだに開発者の指示が預けられたか番が変わったときは、指示を預けず工程も変えない。同じ承認の再送では同じ結果を返し、指示を預け直さない。取り下げの会話では受け付けない。番が停止・失敗・利用枠切れで終わったときは預けた指示が配達されずに残り、再開した番が正常に終わったとき (または開発者が指示を送ったとき) に 1 回だけ届く |

当てはまらないと確認した特性:
- 性能: 完了の知らせは 1 回のトランザクションで数行を書き、新しい問い合わせを足さない。配達は既存の届く前の指示の配達のままである
- セキュリティ: 外部からの入力や認証を扱わない。実装の指示の文はシェルやコマンドとして実行しない
- アクセシビリティ: 画面の部品・操作・読み上げの名前を足さない。設計と実装の会話のリンクの行を消し、既存の「mantra」の札の発言を使う
- データ量・境界: `design_completions` は承認ごとに 1 行、`queued_instructions` は引き渡しごとに 1 行で、件数の上限は設けない。文字数の上限は完了の知らせの入力のままである
- 外部依存・障害: 外部のサービスを呼ばない。git の操作は確認のための読み取りだけで、失敗はツールの失敗として設計の AI に返す

## 入出力と振る舞い

### この機能の前提

- 本書は、設計から実装への引き渡しの正本である。会話の工程は `features/conversation-stage.md`、届く前の指示の配達は `features/conversation.md`「指示を届ける規則」と `features/runtime.md`「届く前の指示と番の終わり」に従う。未コミットの変更の数え方は `features/conversation-stage.md`「完了の知らせの受け付け」に従う。未 push のコミットと PR の結びつきは検査しない (設計書を push する前でも実装へ引き渡せるようにするため)
- 対象は開発者が始めた会話 (`kind` が `chat`) である。定期タスクが作る会話も `chat` なので同じに扱う。スレッドにはツールを渡さないので、スレッドからは設計の完了を知らせられない
- 作業場所は会話の作業ディレクトリ (`conversations.cwd`。会話の worktree かプロジェクトのディレクトリ) のままにする。完了の知らせは作業場所を変えない
- 表とその列の定義は DESIGN.md「データスキーマ」が正本である

### 設計の完了

設計の AI が承認と手順の完了を確かめ、専用ツール `complete_design` で知らせる。ランナーが照合して受け付けると、設計だけなら会話に「設計完了」を記録して手動で設定したステータスの印を外す。実装に進むときは、同じ会話に実装の指示を預け、会話の工程を実装にして、手動で設定した印を外す。

決定: 設計の依頼を受けた AI に、完了を知らせる条件をアプリから渡す。
理由: ハーネスごとに設計の手順や成果物は異なる。どの手順が必要で、どの案を開発者が承認したかは会話の中で分かる。
採らなかった案: 計画で「設計」のタスクが完了したら実装を始める。相談や計画も設計に分類され、承認や反映の前に実装が始まる。

通常の会話 (`chat`) の実行を開くたびに、ランナーは次の判断を追加の指示で伝える。上から最初に当てる行に従う。

追加の指示には、設計は `dev-spec` / `dev-feat-spec`、実装は `dev-impl` / `dev-feat-impl` を使うことと、実装スキルが設計に使ったスキルで決まることを明記する。`dev-feat-spec` なら `dev-feat-impl`、`dev-spec` なら `dev-impl` である。実装に進むときは必ず `skill` に実装スキルを渡し、設計スキルを起動した記録がある会話では記録に合うもの、無い会話では設計の AI が決めたものを渡す。`skill_source` は指定しないことも明記する。実装に進むときは、この番では実装を始めず、結果を報告して番を終えることと、実装の番では完了を知らせないことも明記する。

| 依頼 | 最新の設計への承認 | 必要な手順 | 設計スキルの起動記録 | 設計の AI がすること |
| --- | --- | --- | --- | --- |
| 相談、レビューのみ、設計の取りやめ | どれでも | どれでも | どれでも | 完了ツールを呼ばない |
| 設計 | 未承認、差し戻し、承認後に設計を変更 | どれでも | どれでも | 実装の予定も伝えて確定版の承認を待つ |
| 設計 | 承認済み | 未完了、失敗、判断待ち | どれでも | 残りを進めるか、先へ進めない理由を報告する |
| 設計のみ、実装は取りやめ | 承認済み | 完了 | どれでも | 設計だけの完了を知らせる。会話は設計完了になる。実装の指示は預けない |
| 実装に進む設計 | 承認済み | 完了 | `dev-feat-spec` か `dev-spec` | 実装に渡す内容と、記録の設計スキルで決まる `skill` を添えて完了を知らせ、この番を終える |
| 実装に進む設計 | 承認済み | 完了 | 記録が無い | 実装に渡す内容と、`skill` (`dev-feat-impl` か `dev-impl`) を添えて完了を知らせ、この番を終える |

**AI が確かめること**　設計だけの指定がなければ、承認後に同じ会話と作業場所で実装を始めると伝える。実装は、完了を知らせた番が終わってから預けた指示で始まるので、この番では実装を始めず、結果を報告して番を終える。開発者の発言と回答を読み、承認された版と必要な手順を確かめる。手順は依頼とプロジェクトの規則、設計に使ったスキルに従う。

- 例えば、検査、既定ブランチへの反映、issue 作成が必要なら、検査の成功、反映先のコミット、作成した issue の番号と内容を実際の結果で確認する。反映に PR の merge が必要なら、PR を作っただけでは足りない
- 会話だけで設計が確定する場合は、承認された要件と受け入れ条件を渡す。設計書や issue は必須にしない。承認の範囲が複数の issue に分かれても、まとめて 1 つの指示に渡す
- 実装スキルは開発者が指定するものではない。ランナーが設計スキルの起動記録から決めるので、AI は記録に合う実装スキルを `skill` に渡す。設計スキルの起動記録が無い会話 (Codex で dev-bugfix が `dev-feat-spec` の SKILL.md を読んで設計した場合など) では、`skill` に渡した実装スキル (`dev-feat-impl` か `dev-impl`) を使う。`skill_source` は渡さない
- `history_read` で承認した発言の番号を確かめる。最後の報告の前にツールを呼び、結果を読んでから報告する。自分の評価、質問の消去、無回答を承認と扱わない。「設計だけ」の指定は設計を承認しても変わらない
- 実装の番では完了を知らせない。実装中の計画作成や設計書の手直しは新たな設計依頼に数えない。同じ会話で別の設計を頼まれ、開発者が承認したときは、あらためて完了を知らせる

**ランナーが確かめること**　呼び出した会話、承認の発言、設計スキルの起動記録と `skill`、実装の起点と設計書、未配達の指示、受け付け済みの記録を照合する。入力の条件は「設計の完了を知らせるツール」に従う。

ランナーは承認の意味や設計の品質を判定しない。GitHub の issue やハーネス固有の検査結果も読み取らない。ツールの呼び忘れを番の終了や工程の報告から補わない。外で PR が merge されても AI を再開しないため、設計側の AI が続きの作業で反映を確かめたときに知らせる。

### 実装の指示を預ける

決定: 実装に進むときは、新しい会話と worktree を作らず、同じ会話に実装の指示を届く前の指示として預け、会話の工程を実装にする。今の番が正常に終わったら、預けた指示を同じ会話に届ける。
理由: 設計の判断と議論の続きとして実装を進められる。設計書と実装を同じ会話と作業場所にまとめると、会話を移る手間と、worktree を引き継いで共有の片付けをする仕組みが要らない。
採らなかった案: 新しい会話を作って設計の worktree を引き継ぐ (会話を移り、リンクで行き来する手間がかかる。worktree の引き継ぎと共有の片付けが要る)。設計の会話からスレッドを分ける (履歴を分けるだけで、会話は増える)。

実装の指示に、対象、承認した設計を特定できる情報、実装スキル、今回の追加の指示を入れる。実装スキルは「実装スキルを決める」に従って決まる。先頭にはスキルを呼び出すスラッシュコマンド (`/<スキル名>`) を置き、1 つの空白に続けて依頼文を書く。これにより、実装の番を始める AI がスキルを読み込む。設計書がある場合は参照するファイルや節を示し、本文を重ねて渡さない。文字列はシェルやコマンドとして実行しない。

```text
/dev-feat-impl 予約の取消期限を実装してください。
設計書　docs/design/booking.md
実装スキル　dev-feat-impl
追加の指示　期限を過ぎた場合もテストしてください。
作業場所　/Users/.../shop-api/.claude/worktrees/chat-20261230-2103
```

- 実装の AI は決まったスキルが使えることを確かめ、設計書、対象の issue、または確定した要件に従って実装と検証を進める。issue を読むのは AI である。アプリは GitHub の issue を読み書きしない
- 作業場所の行に会話の作業ディレクトリを書き、同じ場所で実装するよう伝える。`dev-feat-impl` のときは、この会話の作業場所で実装し、別の worktree を作らないよう伝える。`dev-impl` のときは、この会話の作業場所で issue ごとに `create_conversation` で実装の会話を作って管理し、実装は子の会話が worktree を作って行うよう伝える
- `dev-impl` が作る子の会話の worktree は、既定ブランチの先端から作る (`features/conversation-creation.md`「作成と配達の順」)。設計書が会話のブランチにだけあり、既定ブランチに無いときは、子の会話から設計書を読めない。そのため `dev-impl` のときは、設計書が既定ブランチに無ければ子の会話を作らず、設計書を既定ブランチへ反映するよう伝える。設計の会話のブランチを既定ブランチへ取り込む操作は開発者が行う (AI がマージの列を通らずに既定ブランチを動かさないため)
- 決まった実装スキルにも作業場所と対象を伝える。別の worktree の作成や対象外の issue の処理が必須で両立できなければ、作業を広げず理由を伝える
- 実装の開始だけで、PR 作成、push、merge の権限は増えない。どこまで進めるかは、開発者の依頼と選んだ手順、プロジェクトの規則に従う
- 依頼は組み立て後 8,000 文字まで (Unicode コードポイント) とする。超えるときはツールの失敗を返し、指示を預けない

**預け入れの順**

1. 設計の AI から呼び出しを受け、ランナーは呼び出し元の会話とプロジェクトを実行の情報から得る。引数を検査し、同じ会話の同じ承認に対する要求を直列に扱う。同じ承認の記録がすでにあれば「二重の受け付けと失敗を防ぐ」に従う。設計だけなら「設計の完了を知らせるツール」に従って確定し、以下の処理は行わない
2. 新規なら、会話が `chat` で、実行が終わっておらず、取り下げでなく、作業中で、プロジェクトが登録されたままであることと、承認した発言が残っていることを確かめる。届く前の指示が 1 件以上あれば、預けずに「届く前の指示があります。実装を保留して、この番を終えてください」と返す。この件数には、前に預けた実装の指示 (`origin` が `implementation` の行) も含める
3. 実装スキルを決め、照合する (「実装スキルを決める」)。実装の起点と設計書は「設計の完了を知らせるツール」の条件で照合する。会話が worktree で作業しているときは、その worktree が消えていないことも確かめる。その worktree に未コミットの変更が 1 件以上あれば、ツールの失敗「作業場所に未コミットの変更が <件数> 件あるので、実装に引き渡せません。変更をコミットするか片付けてから、もう一度お知らせください。」を返す (件数は `features/conversation-stage.md`「完了の知らせの受け付け」と同じ数え方)。会話だけで決めたときは `documents` を省いてよい
4. 1 つのトランザクションで、次を書く。書く前に、会話が作業中で取り下げでなく、プロジェクトが登録されたままで、呼び出しのあいだに番が変わっておらず、届く前の指示が無く、同じ承認の記録が無いことを確かめ直す。変わっていれば書かずに失敗を返す
   - `design_completions` に 1 行 (`source_id`、`approval_seq`、`request_hash`、`mode=implement`、`completed_at`)
   - `queued_instructions` に 1 行 (`origin=implementation`、`text=実装の指示`、`images=[]`、`position=最後の + 1`、`client_id=null`)。開発者の届く前の指示とまとめない指示として扱う
   - `conversations` の `stage` を `implement`、`stage_changed_at` を今の時刻にし、`stage_manual` を外す。求め直した工程が変われば `conversation_stage_events` を足す (きっかけ `report`)。マージ承認から離れるときは `conversation_merge_approvals` の行 (`merged_at` がある行は残す) と `conversation_merge_queue` の行を消す
5. 確定したら、知らせ `conversation_parts` (`stage`) を出す。会話は終了しないので、worktree の片付けもしない。設計の AI に結果を返す

### 配達

預けた実装の指示は、届く前の指示の配達の規則に従い、今の番が正常に終わったときに同じ会話へ届く。

- 実装の指示は、開発者の届く前の指示とまとめず、別の `user_message` (`origin` が `implementation`) として届ける。開発者の届く前の指示とまとめない指示の扱いは、`child_merged`・`command_stopped`・`schedule` と同じである (`features/conversation.md`「指示を届ける規則」)
- 開発者が作業中に送った指示が前後にあるときも、実装の指示だけを別の発言として届ける。AI に渡す文では、開発者の指示の後ろに実装の指示を続ける
- 会話が作業中のときに預けられるので、普通は番の終わりに届く。番が停止、失敗、利用枠切れで終わったときは、預けたまま残す。再開した番が正常に終わったとき、または開発者が指示を送ったときに、ほかの預けた指示と同じ規則で届く
- 届けるのは 1 回だけ。配達のトランザクションで `queued_instructions` の行を消し、`user_message` を足す。行が無ければ何もしない
- 実装の指示は「届く前の指示」の行に並べず、編集、取り消し、今すぐ送るの対象にもしない (`child_merged`・`command_stopped`・`schedule` と同じ)
- 届いた実装の指示は、会話に「mantra」の札と本文 (Markdown) で出し、開発者の発言には数えない。題名の要約のきっかけにもしない
- 実装の番が始まると、実装の AI は `dev-feat-impl` か `dev-impl` の手順で実装と検証を進める。`dev-feat-impl` のときは同じ作業場所で実装し、別の worktree を作らない。`dev-impl` のときは issue ごとに子の会話を作り、子の会話が worktree を作る

### 実装スキルを決める

実装スキルは開発者が指定するものではなく、設計スキルの起動記録からランナーが決める。設計スキルの起動記録が無い会話では、設計の AI が完了の知らせの `skill` に渡した実装スキルを使う。設定やプロジェクトの指示ファイルで実装スキルを選ぶことはしない。

決定: 設計スキルの起動記録が無い会話では、設計の AI が完了の知らせに渡した実装スキルを使う。
理由: Codex では AI がスキルを読み込んでも起動の記録が残らない。記録が無い会話で実装を断ると、dev-bugfix から dev-feat-spec に引き継いだ設計を実装に渡せない。
採らなかった案: 記録が無い会話では実装を始めない (Codex で dev-bugfix から引き継げない)。実装スキルを開発者が会話で選ぶ (実装スキルが設計に使ったスキルで固定されなくなる)。

| 設計に使ったスキル | 実装スキル |
| --- | --- |
| `dev-feat-spec` | `dev-feat-impl` (同じ作業場所で実装する) |
| `dev-spec` | `dev-impl` (同じ作業場所でオーケストレーションする) |

- 設計スキルの起動記録は、呼び出した会話の次の 2 つから求める
  - 利用者の発言 (`user_message`) のうち、取り消されていないもの。先頭が設計スキルの起動になっているものの最後を見る
  - 主の AI が `Skill` ツールで設計スキルを起動した記録。`tool_use` イベントのうち、`name` が `Skill`、`parent_tool_use_id` が null、`input.skill` が設計スキルの名前 (`dev-feat-spec`・`dev-spec`) か、ハーネスの接頭辞を付けた名前 (`harness:dev-feat-spec`・`harness:dev-spec`) のものを数える。サブエージェントの起動は数えない
  - 両方あるときは、イベントの順 (番号) に並べ、最後のものを使う
- 起動は `/dev-feat-spec`・`/dev-spec`、ハーネスの接頭辞を付けた `/harness:dev-feat-spec`・`/harness:dev-spec`、Codex の `$dev-feat-spec`・`$dev-spec` を受け付ける。スキルの名前の後ろは空白か文末であること
- 設計スキルの起動記録が見つかったときは、その設計スキルで決まる実装スキルと、完了の知らせの `skill` が一致することを確かめる。合わなければ実装を始めない
- 設計スキルの起動記録が見つからないときは、`skill` を実装スキルに使う。`skill` は `dev-feat-impl` か `dev-impl` だけを受け付ける。無いときと、それ以外の値のときは実装を始めない
- 設計の会話を開いた後に設定を変えても、実装スキルは変わらない。実装スキルは設定を持たない
- 設定画面に「実装スキル」の行は置かない。旧いデータに残る `settings` の `implementation_skill` はマイグレーションで消す

実装の指示の先頭に置くスラッシュコマンドのスキル名には、決まった実装スキルの名前を使う。ハーネスの原本に同じ名前のスキルがあるときは、ハーネスのプラグインの名前を付ける (`harness:dev-feat-impl` など)。原本に無ければ接頭辞を付けない。原本の読み方は `features/harness.md`「ハーネスの原本の読み出し」に従う。Codex では、先頭の `/<スキル名>` を `$<スキル名>` に替えて送る (`features/agent.md`「スキルの呼び出し」)。実装の番でスキルが使えないと分かった場合は、同じ会話で再指定を求める。返答までセットアップや変更を行わず、同じ会話で続ける。

### 二重の受け付けと失敗を防ぐ

| 守ること | いつ、どこで守るか |
| --- | --- |
| 1 回の承認につき実装の指示は 1 回だけ | `design_completions` の主キー (`source_id`、`approval_seq`) で一意にする。確定後の再送では記録した結果だけを返し、指示を預け直さない。異なる入力なら既存の依頼と異なることを伝え、二重に始めない |
| 依頼の内容が変わらない | `request_hash` に入力を固定のキー順で JSON にした値の SHA-256 を保存し、同じ承認に異なる入力が届いたら断る。`skill` は解決後の値ではなく入力の値を含め、`skill` が異なる依頼は別の内容として断る。旧い形式 (`skill` を含まない `request_hash`) で保存された行は、`skill` を除いた内容が同じ再送と見なし、確定済みなら `existing` を返す |
| 実装の記録が空のまま残らない | `design_completions` の行、`queued_instructions` の行、会話の工程と時刻、工程の履歴を同じトランザクションで確定する。確定前に会話の番、状態、届く前の指示、プロジェクトを確かめ直す |
| 実装の指示が二重に預からない | 届く前の指示の件数は `origin` が `implementation` の行も数える。前に預けた実装の指示がまだ配達されていないあいだに、別の承認で完了を知らせると、届く前の指示があるものとして断る |
| 配達が 1 回だけ | 配達のトランザクションで `queued_instructions` の行を消し、`user_message` を足す。同じ番の終わりで 2 回配達しようとしても、行が無いので何もしない |

- **確定前の失敗**　設計の AI に失敗した箇所と直し方を返す。何も書かない
- **確定後の中断**　呼び出し元に結果を返せなくても、記録と預けた指示は残る。同じ承認で再送すると `existing` を返す
- **返答の消失**　設計の会話で同じ依頼を送り直すと、既存の結果を返す。終了した会話や削除した会話を勝手に作り直さない。ランナーの起動時に預けた指示を自動で配達しない

### 設計の途中で届いた指示

受け付けの前と確定するトランザクションの中で、設計の会話に預かった指示が残るかを確かめる。処理を始めた後に設計の会話の番が替わっていないことも確かめる。未配達の指示があれば実装の指示を預けず、「届く前の指示があります。実装を保留して、この番を終えてください」と返す。

設計の AI は番を終え、指示の配達後に判断し直す。実装の取りやめなら設計だけの完了を知らせる。設計の変更なら承認を取り直す。実装方法の補足だけなら、元の承認に対して指示を更新して依頼する。確定後に届いた指示は同じ会話で受け、実装の番で扱う。

### 確定後の再開

実装の指示への応答が始まる前に止まったら、同じ会話で再開の文に保存した実装の指示を添える。開発者の再開と利用枠が戻ったときの再開に同じ規則を使う。ランナーの再起動だけでは再開しない。AI が作った会話の最初の指示も同じ規則に従う (`features/conversation-creation.md`「最初の指示の表示と再開」)。

- 対象は、最後に保存した実装の指示 (`origin` が `implementation`) か、AI が作った会話の最初の指示 (`origin` が `delegation`) で、そのあとに応答が始まっておらず、開発者の新しい指示や回答が届いていないもの。応答の開始は `src/shared/events.ts` の `startsAssistantResponse` で決める。発言、ツールの実行、質問、許可の確認のいずれかが記録されたら、その後は通常どおり再開する。セッション ID の保存だけでは指示が届いたか分からない
- 取り消した指示とその番は数えない。再開の記録は `origin=resume` とし、再び中断しても同じ指示だけを参照する
- 再開は新しい実装の依頼ではない。最初の指示や工程を追加せず、画面には通常どおり再開の区切りだけを出す
- 実装の指示がまだ配達されていない (`queued_instructions` に残っている) ときは、再開では届けない。再開した番が正常に終わったら、配達の規則で届ける

### PC とスマホの表示

| 操作・出来事 | PC | スマホ |
| --- | --- | --- |
| `skill` が dev-feat-impl か dev-impl でない、または設計スキルの起動記録と合わない | 実装に進まず、会話に理由を返す | 同じ理由を読む |
| 設計だけを完了する | 会話を完了のカラムに移し、一覧とプロジェクトの「完了」に出す。会話には「設計完了 作業 25分」などと出す。worktree は完了にしたときと同じ条件で消す | 上部に「設計完了」と出す。作業を終えると待ちの一覧から外れる |
| 実装に進む設計を完了する | 画面とカーソルを保つ。会話のカードが一覧の実装のカラムへ移る。会話の本文は変わらず、続けて設計の AI の報告が出る | 表示中の画面を保つ。一覧の作業中にその会話が並ぶ |
| 預けた実装の指示が届く | 本文の末尾に「mantra」の札と実装の指示 (Markdown) が並び、実装が始まる | 同じ発言を左側に出す |
| 実装がマージ承認を知らせる | 会話のカードがマージ承認のカラムへ移る | 上部の工程がマージ承認になる |

**依頼の札と本文**　実装の指示は、ほかのアプリからの発言 (`merge_conflict` など) と同じく、小さな muted の文字の札「mantra」の下に全文を出す。本文は AI と開発者の発言と同じく Markdown として整える。改行を保ち、長いパスは折り返す。スマホでも AI の発言と同じ左側に出す。「あなた」の印、送信の取り消し、空の会話の案内を付けない。新しい表示の部品は作らない。

**完了と失敗**　確定前に失敗したときは、工程を変えず、指示も預けず、会話に原因と対処を知らせる。受け付け後に実装が止まった場合は、同じ会話に通常の停止理由を出す。未解決の判断と PR の表示の優先順は `features/inbox.md`「一覧のセクション分け」「ボードのカラム」に従う。

新しい流れに専用の画面は無い。同じ会話のカードが一覧のカラムを移るだけである。`docs/design/UI_SKETCH.html` の `pc-handoff-board`・`pc-handoff-design`・`pc-handoff-implementation`・`phone-handoff-design`・`phone-handoff-implementation` と、その見本の `HANDOFF` は消す。

## API

### 設計の完了を知らせるツール

`complete_design` は、承認した設計の完了を記録する。`chat` の主の AI に使わせる。呼び出しのたびにユーザーに許可を求めない。実装スキルは設計スキルの起動記録から決め、記録が無いときは `skill` に渡された実装スキルを使う。設定やハーネスには依存しない。

| 入力 | 型・制約 |
| --- | --- |
| `mode` | `design_only` は設計の完了のみ、`implement` は実装の指示の預け入れも行う |
| `approval_seq` | 正の整数。`history_read` で確認した、開発者が設計を承認した発言の番号 |
| `skill` | `mode=implement` のとき必須。実装スキルの名前。`dev-feat-impl` か `dev-impl` だけを入れる。`design_only` のときは指定しない |
| `subject` | 実装の対象を表す 1 行。例は「予約の取消期限」。題名の接頭辞やスキル名は入れない |
| `base_commit` | このプロジェクトで照合できる実装の起点の完全なコミット ID。40 桁または 64 桁の小文字の 16 進数 |
| `documents` | 省略可。設計書のリポジトリ相対パスの配列。例は `["docs/design/booking.md"]` |
| `issues` | 省略可。このリポジトリで今回実装する issue 番号の配列。正の整数だけを入れる |
| `requirements` | 省略可。設計書の対象の節、または参照先がない場合の確定した要件と受け入れ条件 |
| `instructions` | 省略可。開発者が明示した実装時の指示 |

`design_only` の入力は `mode` と `approval_seq` の 2 つだけにする。開発者が実装を望まない場合に限る。未指定のスキルを理由にこのモードを選ばない。承認と未配達の指示の検査を通ったら、設計だけの完了と設計側の工程を同時に記録し、`result=design_only` を返す。実装の指示は預けない。

`implement` は `mode`、`approval_seq`、`skill`、`subject`、`base_commit` が必須である。実装スキルの確認は記録を書く前に行う。

- 設計スキルの起動記録が見つかれば、`dev-feat-spec` なら `dev-feat-impl`、`dev-spec` なら `dev-impl` とし、`skill` が一致することを確かめる。記録が無ければ `skill` を使う (「実装スキルを決める」)
- `skill` が `dev-feat-impl` か `dev-impl` でないときは受け付けず、どちらかを指定することを返す。設計スキルの起動記録の実装スキルと合わないときは受け付けず、記録に合う実装スキルを返す
- 同じ承認で受け付け済みの依頼を再送したときも、同じ規則で実装スキルを決める。`request_hash` には入力の `skill` を含め (解決後の実装スキルではない)、`skill` が異なる依頼は別の内容として断る。旧い形式 (`skill` を含まない `request_hash`) で保存された行は、`skill` を除いた内容が同じ再送と見なし、確定済みなら `existing` を返す。別の承認は同じ会話でも別に扱う
- 空白だけの文、空の配列、重複項目、未定義のキーを断る。`documents`、`issues`、`requirements` のうち 1 つ以上を必須にする。実装の指示は先頭のスキルのスラッシュコマンドに続けて、対象、設計書、対象 issue、要件、実装スキル、追加の指示、作業場所の順にする。文字列はシェルやコマンドとして実行しない
- 起点は、会話の作業場所の HEAD か、手元の既定ブランチ (`refs/heads/<既定ブランチ>`) の履歴にあるコミットに限る。会話が worktree で作業しているときは、その worktree の HEAD と一致すること。パスは絶対パス、上位への移動、シンボリックリンクによる範囲外の参照を断る。指定の版で追跡する通常ファイルだけを使う
- `features/agent.md`「切り替え先へ渡す発言」で履歴に残る開発者の指示か回答を承認の根拠にする。承認の意味と手順の完了は設計の AI が判断する。アプリは本文を「はい」などの語で判定せず、発言の所属、種類、取り消しの有無を検査する。新しい指示や回答で条件が変わっていれば、AI が最新の決定を確認してから呼ぶ
- 追加の指示と説明文の両方で、主の AI が呼び、サブエージェントに委ねないよう伝える。会話 ID、プロジェクト、作業ディレクトリ、エージェント、実行コマンドを引数で指定させない。実行に結び付いた会話と登録先を再照合し、スレッドや終了した実行からは受け付けない
- 成功は `isError: false` で、`text` に結果を JSON で返す。設計だけなら再送でも `result=design_only` とする。実装に進む場合は `result` (`started` / `existing`)、`conversation_id` (呼び出した会話の ID)、`run_state` を返す。成功は依頼の受け付けを示す。実装や検証の完了を意味しない
- 失敗は `isError: true` で、`text` に失敗箇所と対処を書く。例は「実装を始められませんでした。指定したコミットに docs/design/booking.md がありません。反映先を確認してください」「届く前の指示があります。実装を保留して、この番を終えてください」

### ランナーとエージェントの接続

- Claude Code は通常のアプリのツール、Codex は新規・再開とも `mantra_timeline` で渡す。`features/agent.md`「Codex で計画のツールを渡す」に従う。追加の指示には共通名 `mcp__mantra__complete_design` を書く。ツールを公開できない実行では完了したことにせず、会話で理由を知らせる
- 実装の指示は、既存の届く前の指示の配達に乗る。届けるときの `user_message` は `origin=implementation`、`images=[]` とし、`payload` の `queued_ids` に預けた行の id を入れる。教訓ではアプリの発言とする。開発者の回答、題名の要約、送信の取り消しの対象に含めない。アプリの指示を使って次の実装を承認することもできない
- 関連する制約は DESIGN.md「既知の制約」の Git の参照名、Codex のツール登録、エージェントの再開時の設定に従う

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 実行ごとの指示、入力検査、実装の指示の文、実装スキルの対応、追加の指示 | ドメイン | `src/runner/modules/conversation/domain/implementation-request.ts` | 足す |
| 設計スキルの起動記録の読み出し (発言と `Skill` ツール) → conversation_events | インフラ | `src/runner/modules/conversation/adapter/implementation-store.ts` | 足す |
| 設計の完了を知らせるツールの登録と応答 | アダプター | `src/runner/modules/conversation/adapter/implementation-tool.ts` | 足す |
| 承認の照合、重複の判定、起点と設計書の照合、実装の指示の預け入れと工程の確定 | ユースケース | `src/runner/modules/conversation/usecase/start-implementation.ts` | 足す |
| 実装の指示の預け入れと工程の確定 → design_completions, queued_instructions, conversations, conversation_stage_events, conversation_merge_approvals, conversation_merge_queue | インフラ | `src/runner/modules/conversation/adapter/implementation-store.ts` | 足す |
| テーブル定義 (`design_completions` の列を記録だけに縮める) → design_completions | 共有 | `src/shared/db/schema.ts` | 足す |
| `design_completions` の列を記録だけに縮め、終わっていない旧い予約の行を消すマイグレーション | インフラ | `src/shared/db/migrations/0071_design_completion_record.sql` | 作る |
| マイグレーションの登録 | インフラ | `src/shared/db/migrations/meta/_journal.json` | 足す |
| ツール、追加の指示、Git の照合の処理の組み立て | 組み立て | `src/runner/app.ts` | 足す |
| Codex での中継と名前の対応 | アダプター | `src/runner/modules/conversation/adapter/timeline-mcp.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| 実装の指示の配達 (`origin` が `implementation` の行を、開発者の指示とまとめない指示として扱う) | ユースケース、共有 | `src/runner/modules/conversation/usecase/runtime.ts`、`src/shared/conversation/store.ts`、`src/shared/db/schema.ts` | 足す |
| 届く前の指示の削除と、会話の状態の読み取りで `implementation` を開発者の指示に含めない (届く前の指示の件数の判定では `implementation` を除かない) → queued_instructions | インフラ、サーバー | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/shared/conversation/sqlite-public-conversation.ts`、`src/server/modules/conversation/adapter/repository.ts`、`src/server/modules/conversation/adapter/message-repository.ts` | 足す |
| 応答の前に止まった実装の指示を、最後の 1 件から読む → conversation_events | インフラ、ユースケース | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/runner/modules/conversation/usecase/resume.ts` | 足す |
| 設計完了の保存値、分類、工程の履歴 → conversations, conversation_stage_events | 共有、ユースケース | `src/shared/activity/stage.ts`、`src/runner/modules/pull-request/usecase/watch-pull-requests.ts` | 足す |
| 設計と実装の会話のリンクを消し、`relatedConversations` を AI が作った会話だけにする → conversation_creations, conversations | 共有、サーバー、UI | `src/shared/conversation/api.ts`、`src/server/modules/conversation/adapter/repository.ts`、`src/server/modules/conversation/adapter/lifecycle-repository.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/server/modules/conversation/usecase/delete.ts`、`src/server/runtime.ts`、`src/server/ws-hub.ts`、`src/front/lib/conversation/related.ts`、`src/front/lib/conversation/session.ts`、`src/front/lib/conversation/lines.ts`、`src/front/phone/screens/ConversationScreen.tsx` | 足す |
| 追加の指示とツールの説明の文、案内の文 | ドメイン、アダプター | `src/runner/modules/conversation/domain/implementation-request.ts`、`src/runner/modules/conversation/domain/app-guide.ts`、`src/runner/modules/conversation/adapter/implementation-tool.ts` | 足す |
| 一覧の判定、完了時刻と順序 | ドメイン、ユースケース、共有 | `src/server/modules/inbox/domain/section.ts`、`src/server/modules/inbox/usecase/refresh-row.ts`、`src/shared/inbox/schema.ts`、`src/shared/inbox/order.ts` | 足す |
| ボードの状況の文 | UI | `src/front/components/board/inbox-board.tsx` | 足す |
| 現在の工程の読み出し、詳細の応答 → conversations, conversation_pull_requests, conversation_stage_events | 共有、アダプター | `src/shared/conversation/api.ts`、`src/server/modules/conversation/domain/ports.ts`、`src/server/modules/conversation/adapter/repository.ts`、`src/server/modules/conversation/adapter/http.ts` | 足す |
| 詳細の取り直しとリンクの行の更新 | UI | `src/front/lib/conversation/conversation-store.ts`、`src/front/lib/conversation/session.ts` | 足す |
| PC とスマホのリンク、依頼の札と本文 | UI | `src/front/lib/conversation/lines.ts`、`src/front/phone/screens/ConversationScreen.tsx` | 足す |

## エッジケースの決定

1. 空・最小データ。設計スキルの起動記録が無く、`skill` も無いときは実装を始めない。取り消した設計スキルの発言は数えない。`skill` は `dev-feat-impl` か `dev-impl` だけを受け付ける。実装に進む場合は設計の参照先も確定要件も無ければ開始しない。ハーネスの原本は無くてもよい。設計だけの完了は同じ会話を設計完了にする
2. 上限・境界値。対象は 1〜40 文字、実装の指示は組み立て後 8,000 文字までとし、いずれも Unicode コードポイントで数える。設計に使ったスキルの起動は、発言の先頭にあり、スキル名の後ろが空白か文末であるものだけを認める。`Skill` ツールの起動は、`tool_use` イベントのうち `name` が `Skill`、`parent_tool_use_id` が null、`input.skill` が設計スキルの名前か `harness:` を付けた名前であるものだけを認める
3. エラー時に利用者へ見えるもの。`skill` が `dev-feat-impl` か `dev-impl` でないとき、または設計スキルの起動記録の実装スキルと合わないときは、会話に理由を返し、工程を変えず、指示も預けない。失敗箇所と対処は設計の AI が会話で伝える。確定後の実行エラーは同じ会話に通常の停止理由を出す
4. 並行操作・二重実行。同じ承認の完了の知らせが重なっても、会話ごとの直列処理と `design_completions` の主キーで 1 行に限る。実装の指示が預けられているあいだに別の承認で完了を知らせると、届く前の指示があるものとして断る。実装スキルは設定を持たないので、設定の保存と重なっても変わらない。別の承認は同じ会話でも別に扱う
5. 再表示時の整合。設計の会話の追加の指示は実行を開くときに読み、会話の途中で設計に使ったスキルが変わっても、追加の指示の文は変わらない。実装の完了の照合は呼び出しの時点で会話の記録から設計スキルの起動を求め、`skill` と突き合わせる
6. 表示の寿命。設定画面に実装スキルの行は無い。実装の指示の発言は会話の記録とともに残る。設計と実装の会話のリンクは無い
7. 送る前のデータ。実装の指示は、開発者の書きかけ、預かった指示、送る前の回答、ストック、計画、添付画像を変えない。実装スキルの設定や候補は持たない
8. 状態の移り変わり。実装スキルは設計スキルの起動記録と `skill` で決まり、設定の値で変わらない。実装に進むと会話の工程は実装になり、設計完了にはならない。設計完了は設計だけの完了にだけ使う。作業場所は会話のまま変わらず、worktree は完了にしたときとマージが済んだときに条件に従って消える。設計の会話に続きを送っても、工程は AI の知らせまで実装のままである
9. 自動で進むこと。設計の承認と手順の完了を受けて設計の AI が完了を知らせたときだけ、1 回だけ実装の指示を預ける。工程の変化、再起動、PR の取得、設定の変更をきっかけにしない。預けた指示は番の終わりに 1 回だけ配達される
10. 端末と画面。設定画面は PC だけで開き、スマホでは開けない (BR-080)。実装スキルを変える操作はどの端末にも無い。設計と実装の会話のリンクは PC とスマホのどちらにも無い
11. 並びと数え方。会話、通知などの数え方は従来どおり。実装の指示は 1 通の `user_message` として数え、開発者の発言には数えない
12. 既存への波及。
    - `design_completions` の列を記録だけに縮める移行を作る。`source_id`・`approval_seq`・`request_hash`・`mode`・`completed_at` を残し、`base_commit`・`worktree_id`・`creation`・`target_id`・`source_seq` と、その一意の索引を消す。`completed_at` が空の行 (旧い実装の予約) は移行で消す。旧い行が参照していた `worktrees` の行と実体は消さず、worktree の一覧に残る。`docs/design/DESIGN.md`「設計から実装への引き継ぎ」と「データスキーマ」の `design_completions` を合わせる
    - `relatedConversations` から `design` と `implementation` を消し、`direction` も消す (`created` だけになる)。`src/shared/conversation/api.ts` のスキーマ、`src/server/modules/conversation/adapter/repository.ts` の問い合わせ、`src/server/modules/conversation/usecase/delete.ts`・`src/server/runtime.ts`・`src/server/ws-hub.ts` の相手への更新、`src/front/lib/conversation/related.ts`・`lines.ts`・`session.ts`・`src/front/phone/screens/ConversationScreen.tsx` を合わせる。改題・削除で相手に詳細の更新を知らせる相手は `conversation_creations` から求める。`relatedConversationIds` (`src/server/modules/conversation/adapter/lifecycle-repository.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`) は `design_completions` を読まないようにする (移行で列を消すため)。`src/server/modules/conversation/adapter/design-links.integration.test.ts` は作成のリンクだけの検査に直す。`src/server/lifecycle-delete-link.test.ts`・`src/front/lib/conversation/related.test.ts`・`src/front/lib/conversation/session.test.ts`・`src/front/phone/screens/ConversationScreen.test.tsx` も合わせる
    - `docs/design/features/conversation-creation.md` を、新しい会話と worktree の作成の共通のユースケースの正本にし、リンクの API と画面の作りを本書から移す。`conversation.md`・`phone.md`・`conversation-lifecycle.md`・`worktree-preparation.md`・`harness.md` の参照と記述を合わせる
    - `docs/design/UI_SKETCH.html` の `pc-handoff-board`・`pc-handoff-design`・`pc-handoff-implementation`・`phone-handoff-design`・`phone-handoff-implementation` と、その見本の `HANDOFF` を消す
    - 追加の指示の文とツールの説明、案内の文を合わせる。期待値と見本を持つ `src/server/modules/conversation/adapter/http.test.ts`、`src/runner/modules/conversation/adapter/complete-design.integration.test.ts`、`src/runner/modules/conversation/domain/implementation-request.test.ts`、`src/runner/modules/conversation/domain/implementation-request.prop.test.ts`、`src/runner/modules/conversation/domain/app-guide.test.ts` を合わせる
    - 設計完了の会話の worktree の片付けの記述を合わせる (`conversation-lifecycle.md`、`worktree-terminal.md`)。旧いデータで設計完了の会話と実装の会話が同じ worktree を使っているときの規則 (`shared` で残すこと、マージが済んだときの片付けで設計完了の会話を共有に数えないこと) はそのままにする
    - `docs/design/USECASES.md` の BR-006・BR-149・BR-150・BR-151、UC-002 の代替フロー G、US-040 の受け入れ基準、`docs/design/USER_STORIES.md` の US-040、`docs/design/OVERVIEW.md`「何のシステムか」「だれが何をするか」「仕事の流れ」「仕様の中心になる決まり」「機能の一覧」、`docs/design/DESIGN.md`「目的とスコープ」「AI の実行の作り」「データスキーマ」「トランザクション境界」「既存のスキルと GitHub」を合わせる
    - `harness/skills/dev-feat-spec/SKILL.md` と `harness/skills/dev-feat-impl/SKILL.md`、`harness/skills/dev-spec/SKILL.md` と `harness/skills/dev-impl/SKILL.md`、`harness/skills/dev-bugfix/SKILL.md`、`harness/guidelines/core/implementation.md`、`harness/README.md` を合わせる
    - `src/shared/db/schema.test.ts` の `design_completions` の列の期待値を残す 5 列に合わせる
    - E2E (`e2e/design-implementation.spec.ts`) を、同じ会話で工程が実装に移り、実装の指示が届いて実装が始まる流れに直す。設計の会話が完了のカラムに移る期待値と、リンクの行の検査を消す
    - 定期タスクが作る会話も `chat` なので同じ流れを使う。`features/scheduled-tasks.md` の配達先と前回の結果の持ち方は変えない

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-040）通常の会話の追加の指示に、設計は dev-spec と dev-feat-spec、実装は dev-impl と dev-feat-impl を使うことと、実装スキルが設計スキルの起動記録で決まることと、記録が無い会話では skill に実装スキルを渡すことが書かれる | 単体 |
| （US-040）設計を承認し、設計に使ったスキルで実装スキルが決まって手順が済むと、会話の工程が実装になり、今の番が終わると同じ会話に実装の指示が届いて実装が始まる。会話と作業場所は変わらず、新しい会話も worktree も作られない | E2E |
| （US-040）設計を dev-feat-spec で行うと、実装は dev-feat-impl で始まる。dev-spec で行うと、実装は dev-impl で始まる | 結合 |
| （US-040）skill が dev-feat-impl でも dev-impl でもないとき、または skill が無いときは、実装を始めずに理由を返す | 結合 |
| （US-040）設計スキルの起動記録が無い会話では、skill に渡した実装スキル (dev-feat-impl か dev-impl) で実装を始める | 結合 |
| （US-040）主の AI が Skill ツールで設計スキルを起動した記録を設計に使ったスキルとして読み、skill と合うことを確かめる | 結合 |
| （US-040）設定画面に実装スキルの行が無く、実装スキルを設定や会話で選べない | 単体 |
| （US-040）旧いデータの settings の implementation_skill はマイグレーションで消える | 結合 |
| （US-040）設計だけの依頼、相談、レビュー、承認待ち、設計の手順が失敗した場合には、実装を依頼しないという指示が設計の AI に届く。工程や計画の更新だけでは実装は始まらない | 結合 |
| （US-040）設計書や issue がなくても、会話で承認した要件と受け入れ条件で実装を始められる | 結合 |
| （US-040）設計だけを頼んで承認した場合は、手順の完了後に会話が設計完了に移る。設計完了の後も読み続けられ、指示待ちの通知は出ない | 結合 |
| （US-040）設計の完了を知らせたとき、承認の発言を照合できないか、設計スキルの起動記録と skill が合わなければ、工程を変えず、実装の指示も預けない | 結合 |
| （US-040）実装の番で決まったスキルが使えないと分かったら、作業を始めずに再指定を求める。使えるスキルが指定されたら同じ会話で続ける | 結合 |
| （US-040）会話が worktree で作業しているとき、`base_commit` が worktree の HEAD と違うか、未コミットの変更があるときは、実装の指示を預けない | 結合 |
| （US-040）会話がプロジェクトのディレクトリで作業しているときは、`base_commit` が会話の作業ディレクトリか既定ブランチの履歴にあれば実装の指示を預け、worktree を作らない。`git fetch` と `origin/<既定ブランチ>` は使わない | 結合 |
| （US-040）同じ承認の完了の知らせが重なっても、`design_completions` の行と預ける実装の指示は 1 つだけになる | 結合 |
| （US-040）同じ承認で完了の知らせを再送すると、指示を預け直さずに同じ結果を返す。同じ承認で違う内容を送ると断る | 結合 |
| （US-040）起点のコミットや設計書を確認できないと、実装の指示を預けずに会話に理由を返す。確定後に中断して同じ承認で再送すると同じ結果を返す | 結合 |
| （US-040）実装の指示が預けられているあいだに、開発者の届く前の指示があるか番が変わると、指示を預けずに工程も変えない | 結合 |
| （US-040）預けた実装の指示は、番が正常に終わったときに開発者の届く前の指示とまとめずに別の「mantra」の発言として届き、開発者の発言には数えない。届く前の指示の行には並ばず、編集も取り消しもできない | 結合 |
| （US-040）番が停止か失敗か利用枠切れで終わったときは、預けた実装の指示は配達されずに残る。再開した番が正常に終わったとき、または開発者が指示を送ったときに届く | 結合 |
| （US-040）実装の指示への応答前に止まり、別の指示や回答が届いていないときは、手動の再開でも利用枠が戻ったときの再開でも、同じ会話で元の実装の指示を再開の文に添える | 結合 |
| （US-040）PC とスマホの会話では、実装の指示が「mantra」の札と Markdown として出る。設計と実装の会話のリンクは出ない | 単体 |
| （US-040）旧いデータの設計と実装の会話のリンクは、画面にも API にも出ない。移行で `design_completions` の使わない列と終わっていない旧い予約の行が消える | 結合 |
| （US-040）スマホでは設計だけで完了した場合も、会話に「設計完了」と出る。次の工程に移ると表示が外れる | 結合 |
| （US-040）dev-spec の設計から同じ会話で dev-impl が始まるとき、設計書が既定ブランチに無ければ、子の会話を作らずに設計書を既定ブランチへ反映するよう伝える | 結合 |
| （US-040）PC の完了カラムでは設計完了を含めて新しい順に 10 件を表示し、11 件目から畳む | 結合 |

E2E 対象動線: （US-040）設計を承認し、設計に使ったスキルで実装スキルが決まって手順が済むと、会話の工程が実装になり、今の番が終わると同じ会話に実装の指示が届いて実装が始まる。会話と作業場所は変わらず、新しい会話も worktree も作られない

- E2E は設計の会話を `/dev-feat-spec` で始めて承認し、偽物の設計 AI が完了を知らせる。同じ会話の工程が実装のカラムへ移り、番が終わると「mantra」の札で実装の指示が届き、同じ worktree の中で実装の AI が `/dev-feat-impl` の指示を受け取るまでを通す。新しい会話が一覧に加わらないことと、worktree が 1 つのままであることも確かめる
- 結合テストでは Claude Code と Codex それぞれの通信相手を偽物にする。実際に渡る指示、ツールの登録範囲、作業場所、届く前の指示と配達を検査する。設計スキルの起動記録の読み出しは、発言の先頭のスキル起動、ハーネスの接頭辞、Codex の `$`、取り消した発言、設計スキル以外の起動、`Skill` ツールの起動を用意して確かめる。`skill` の指定、記録との一致と不一致、記録が無い会話も確かめる
- 入力検査と指示の組み立ては、受け付ける入力から対象と指定が過不足なく届く性質を property テストで確かめる。確認と確定の境で処理を止め、再試行しても記録と指示が増えないことを確かめる。取りやめの指示を預けた場合、セッション ID だけが届いた後の停止と再開、利用枠の回復も含める
- 設定の移行は、旧い `implementation_skill` を入れた本物の SQLite にマイグレーションを当て、キーが消えることを確かめる
- 設定画面の単体テストでは、実装スキルの行と候補の補完が無いことを確かめる
- `design_completions` の移行は、旧い列と終わっていない予約の行を入れた本物の SQLite にマイグレーションを当て、使う列と確定済みの行だけが残ることを確かめる
