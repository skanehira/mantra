---
name: verify-app
description: sukuna の動作確認を、本番とは別のデータ・ポート・ソケットで立てた環境で行う。UI の操作（chrome-devtools）、API の直接呼び出し、SQLite の中身の確認までを 1 つの手順にまとめ、終わったら作った環境を消す。「動作確認して」「動かして確かめて」「この変更を実際に触ってみて」「API を叩いて確かめて」など、テストとは別に実物のアプリで確かめるときに使う。
---

# sukuna の動作確認

実物のアプリを、本番で動いているものとは別のデータ・ポート・ソケットで立てて確かめる。確かめ終わったら、作ったものは全部消す。

## 最初に守ること

- **本番のサーバーを止めない。** 本番は 5173 番で動いていることが多い。止めるのは `start.sh stop` が記録した自分のプロセスの PID だけで、ポートやプロセス名での `pkill` は使わない。ポートを止める前に `lsof -nP -iTCP:<ポート> -sTCP:LISTEN` で、自分の起動したものかを確かめる
- **データの置き場所を全部分ける。** データのディレクトリは `XDG_DATA_HOME` で決まる。`XDG_STATE_HOME` だけを変えても DB は本番の `~/.local/share/sukuna/sukuna.db` のままになる。`start.sh` は `XDG_DATA_HOME`・`XDG_STATE_HOME`・`XDG_RUNTIME_DIR`・`SUKUNA_RUNNER_SOCKET` を一時ディレクトリに向ける
- **`vp dev` は既に動いているランナーに相乗りする。** `SUKUNA_RUNNER_SOCKET` を別のパスにしないと、本番のランナーにつながり、本番の DB を書き換える
- **Claude Code の設定のディレクトリは分けない。** 認証はキーチェーンにあり、`CLAUDE_CONFIG_DIR` を指定するだけで（同じ `~/.claude` を指しても）`Not logged in · Please run /login` になる。中身をシンボリックリンクで揃えても同じだった。`HOME` を一時ディレクトリにするのも駄目で、`vp` が `HOME` から自分の置き場所を探して元の値を戻す。そのため `start.sh` は本物の `~/.claude` を使う
- **`~/.claude` は空ではない。** 検証の会話も本物のプラグイン・スキル・`CLAUDE.md` を読む。分離できるのは sukuna のデータ（DB・ランナー・ソケット・状態のディレクトリ）だけである
- **Claude の会話の記録は、止めるときに消す。** 記録は本物の `~/.claude/projects/<作業ディレクトリを - にした名前>/*.jsonl` に残る。`start.sh stop` は、各行の `cwd` が検証の作業ディレクトリ (`<一時ディレクトリ>/project`) の記録だけを消し、空になったディレクトリも消す。本物の会話の記録には触れない。この掃除は `stop` を呼んだときだけ動くので、確かめ終わったら必ず `stop` を呼ぶ
- **会話の作業ディレクトリは、使っているプロジェクトのスキルをリンクした空のプロジェクト。** ここで `git init` するので、AI に worktree を作らせても元のリポジトリは増えない。`start.sh` が、元のプロジェクトの `.claude/skills`・`.agents/skills` をこのプロジェクトにリンクするので、このスキルは Claude・Codex・dsh のどれからも起動できる（スキルの実体は `.agents/skills/verify-app` にあり、`.claude/skills` と `.dsh/skills` からリンクしている）
- **`vp build` は本番が使う `dist/` を書き換える。** 動作確認には `vp dev` を使う。ビルドした成果物を確かめたいときだけ `vp build` を流し、終わったら本番を再起動するかどうか開発者に確かめる
- **本物のツールを呼ぶ。** 動作確認の環境では、会話のエージェントは本物の Claude Code・Codex・DeepSeek Harness で、`gh` も本物である。AI に頼むなら、何をするか（読むだけ・commit しない・push しない・PR を作らない・issue を変えない）を最初の指示に書く

## 起動する

```bash
bash .agents/skills/verify-app/start.sh <worktree の絶対パス> 5180
```

- ポートの既定は 5180。同時に何本か並べるときは 5190、5200 とずらす（`docs/design/DESIGN.md`「開発・検証コマンド」の決まり）
- 一時ディレクトリは `${TMPDIR:-/tmp}/sukuna-verify/<worktree のディレクトリ名>` に作る。中に `home`（`XDG_DATA_HOME`・`XDG_STATE_HOME`。DB は `home/data/sukuna/sukuna.db`）、`runtime`、`logs`、`project`（会話の作業ディレクトリにする空のプロジェクト）ができる
- 起動できたら、URL・DB のパス・ログのパスを出す。DB のパスはこのあとの確認で使う

| 出すもの                          | 使い方                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| URL (`http://localhost:<ポート>`) | chrome-devtools で開く。API は `curl` で叩く                                                                                                                                  |
| dsh の状態                        | `GET /api/settings` の `dsh` が `ready` なら、会話のエージェントを dsh に変えて確かめられる。`start.sh` は本物の置き場所を入れておく（`SUKUNA_VERIFY_DSH_PATH` で変えられる） |
| DB のパス                         | `sqlite3 <パス>` で中身を読む                                                                                                                                                 |
| ログのパス                        | 起動に失敗したり、想定外の 500 が出たときに読む                                                                                                                               |

起動に失敗したら、出力されたログを読み、`start.sh stop <worktree>` で片付けてから原因を直す。

## 確かめる

### API を直接叩く

画面のサーバーの口は `/api` の下にある。`docs/ARCHITECTURE.md`「画面のサーバー」と、機能ごとの `docs/design/features/*.md` の「API」の節が正本である。

```bash
curl -s http://localhost:5180/api/health
curl -s http://localhost:5180/api/projects | jq .
ID=$(curl -s -X POST http://localhost:5180/api/conversations -H 'content-type: application/json' \
  -d '{"projectId":"verify-app","workspace":{"kind":"project"}}' | jq -r .conversation.id)
curl -s "http://localhost:5180/api/conversations/$ID/events?after=0&limit=200" | jq .
```

- 会話を作ったあとの操作は、画面が使うのと同じ `/api/conversations/<id>/...` を叩く
- 起動直後はプロジェクトの登録が終わっていないことがある。`/api/projects` に `verify-app` が出ないときは少し待つ

### 画面を操作する

chrome-devtools で `http://localhost:<ポート>` を開き、開発者と同じ操作をする。見た目やキー操作は `docs/design/features/buffer-ui.md` が正本である。

### DB を読む

```bash
sqlite3 <DB のパス> ".tables"
sqlite3 <DB のパス> "select id, title, run_state from conversations order by created_at desc limit 5;"
```

- テーブルと列の意味は `docs/design/DESIGN.md`「データスキーマ」と `docs/design/features/runtime.md`「書くプロセスの分担」にある
- 書き換えは最後の手段にする。動きを確かめるときは API や画面から操作し、DB は読むだけにする

## 片付ける

```bash
bash .agents/skills/verify-app/start.sh stop <worktree の絶対パス>
```

- 自分のプロセスだけを止め、一時ディレクトリ（データ・ログ・リンク）を消す。ポートが残っていたら止まり、パスを出して失敗する
- Claude の会話の記録 (`~/.claude/projects`) のうち、検証の作業ディレクトリのものだけを消す。起動していないときに `stop` を呼んでも、記録が残っていれば消す
- 会話が worktree を作ったときは、DB ごと消えるので作業の残骸は残らない。元のリポジトリの worktree を触った場合だけ `git worktree list` で残っていないか確かめる
- 終わったら、本番のサーバーが動いていることを確かめる（`curl -s -o /dev/null -w '%{http_code}' http://localhost:5173/api/health` が 200）

## 記録する

- 何を確かめたか、結果（通った・落ちた）、証跡（API の応答、スクリーンショット、DB の行）を開発者に返す
- 見つけた不具合は、直す前に再現の手順を書く。勝手にコードを直さない
