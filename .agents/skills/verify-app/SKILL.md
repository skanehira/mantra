---
name: verify-app
description: mantra の動作確認を、本番とは別のデータ・ポート・ソケットで立てた環境で行う。UI の操作（chrome-devtools）、API の直接呼び出し、SQLite の中身の確認までを 1 つの手順にまとめ、終わったら作った環境を消す。「動作確認して」「動かして確かめて」「この変更を実際に触ってみて」「API を叩いて確かめて」など、テストとは別に実物のアプリで確かめるときに使う。
---

# mantra の動作確認

実物のアプリを、本番で動いているものとは別のデータ・ポート・ソケットで立てて確かめる。確かめ終わったら、作ったものは全部消す。

## 最初に守ること

- **本番のサーバーを止めない。** 本番は 5173 番で動いていることが多い。止めるのは `start.sh stop` が記録した自分のプロセスの PID だけで、ポートやプロセス名での `pkill` は使わない。ポートを止める前に `lsof -nP -iTCP:<ポート> -sTCP:LISTEN` で、自分の起動したものかを確かめる
- **データの置き場所を全部分ける。** データのディレクトリは `XDG_DATA_HOME` で決まる。`XDG_STATE_HOME` だけを変えても DB は本番の `~/.local/share/mantra/mantra.db` のままになる。`start.sh` は `XDG_DATA_HOME`・`XDG_STATE_HOME`・`XDG_RUNTIME_DIR` を一時ディレクトリに向け、`MANTRA_RUNNER_SOCKET` も別のパスにする。ソケットのパスは 103 バイトまでなので、ソケットは `/tmp/mantra-verify-<番号>` の下に置く。分ける環境変数は `docs/design/DESIGN.md`「開発・検証コマンド」と `e2e/start-server.sh` に合わせる
- **`vp dev` は既に動いているランナーに相乗りする。** `MANTRA_RUNNER_SOCKET` を別のパスにしないと、本番のランナーにつながり、本番の DB を書き換える
- **親のシェルの接続先と認証の環境変数を引き継がない。** `start.sh` は `OLLAMA_API_KEY`・`FIREWORKS_API_KEY`・`ANTHROPIC_*`・`CLAUDE_CODE_*`・`CLAUDE_MODEL*` と E2E 用の `MANTRA_AGENT` 系を消してから `vp dev` を起動する。親のシェルに Ollama Cloud 用の環境変数があると、検証の会話が別の接続先につながり認証で止まる
- **Claude Code の設定のディレクトリは分けない。** 認証はキーチェーンにあり、`CLAUDE_CONFIG_DIR` を指定するだけで（同じ `~/.claude` を指しても）`Not logged in · Please run /login` になる。中身をシンボリックリンクで揃えても同じだった。`HOME` を一時ディレクトリにするのも駄目で、`vp` が `HOME` から自分の置き場所を探して元の値を戻す。そのため `start.sh` は本物の `~/.claude` を使う
- **Codex の設定とログインは分けない。** 検証の会話は本物の `~/.codex` の設定とログインを使う。`start.sh` は `CODEX_HOME` を変えない
- **`~/.claude` と `~/.codex` は空ではない。** 検証の会話も本物のプラグイン・スキル・`CLAUDE.md` や Codex の設定・ログインを読む。分離できるのは mantra のデータ（DB・ランナー・ソケット・状態のディレクトリ）だけである
- **Claude と Codex の会話の記録は、止めるときに消す。** Claude の記録は本物の `~/.claude/projects/<作業ディレクトリを - にした名前>/*.jsonl` に、Codex の記録は本物の `~/.codex/sessions/` の `rollout-*.jsonl` と `~/.codex/session_index.jsonl` に残る。`start.sh stop` は、Claude は各行の `cwd` が、Codex は 1 行目の `payload.cwd` が検証の作業ディレクトリ (`<一時ディレクトリ>/project`) の記録だけを消し、空になった Claude のディレクトリも消す。Codex は消した記録の会話の ID を `session_index.jsonl` からも除く。本物の会話の記録には触れない。この掃除は `stop` を呼んだときだけ動くので、確かめ終わったら必ず `stop` を呼ぶ
- **会話の作業ディレクトリは空のプロジェクト。** ここで `git init` するので、AI に worktree を作らせても元のリポジトリは増えない。ハーネスのスキルは、ランナーが mantra の `harness/` をプラグインとして渡す
- **`vp build` は main のチェックアウトの `dist/` を書き換える。** `.mantra-prod/dist` から配る版で `vp run prod` を起動し直したあとの本番は影響しない。起動し直す前の旧い本番は `dist/` から配るので、`vp build` を流すと本番の画面のファイルが入れ替わる。動作確認には `vp dev` を使う。ビルドした成果物を確かめたいときは、本番が起動し直されているかを確かめてから流す
- **本物のツールを呼ぶ。** 動作確認の環境の会話は本物の Codex (OpenAI、モデルは Codex の既定) で、`gh` も本物である。別の接続先で確かめたいときは `PUT /api/settings/agent` で切り替える。AI に頼むなら、何をするか（読むだけ・commit しない・push しない・PR を作らない・issue を変えない）を最初の指示に書く。確認は DB の行を直接作らず、会話を作ってエージェントとツールが実際に呼ばれる経路で行う

## 起動する

```bash
bash .agents/skills/verify-app/start.sh <worktree の絶対パス> 5180
```

- ポートの既定は 5180。同時に何本か並べるときは 5190、5200 とずらす（`docs/design/DESIGN.md`「開発・検証コマンド」の決まり）
- 一時ディレクトリは `${TMPDIR:-/tmp}/mantra-verify/<worktree のディレクトリ名>` に作る。中に `home`（`XDG_DATA_HOME`・`XDG_STATE_HOME`。DB は `home/data/mantra/mantra.db`）、`runtime`、`logs`、`project`（会話の作業ディレクトリにする空のプロジェクト）ができる
- ランナーのソケットは `/tmp/mantra-verify-<番号>/runner.sock` に置く。一時ディレクトリの既定のパスは 103 バイトを超えることがあるためである。番号は一時ディレクトリごとに決まる
- 会話は Codex (OpenAI) に設定して起動する。API キーは要らない。端末の Codex にログイン済み (`~/.codex/auth.json`) でないと会話が始まらない。Codex の設定とログインは本物の `~/.codex` を使う
- 起動できたら、URL・DB のパス・ログのパスを出す。DB のパスはこのあとの確認で使う

| 出すもの                          | 使い方                                          |
| --------------------------------- | ----------------------------------------------- |
| URL (`http://localhost:<ポート>`) | chrome-devtools で開く。API は `curl` で叩く    |
| DB のパス                         | `sqlite3 <パス>` で中身を読む                   |
| ログのパス                        | 起動に失敗したり、想定外の 500 が出たときに読む |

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
- 作った会話は Codex である (`agent` は `codex`、`apiProvider` は null、`model` は Codex の既定)
- 起動直後はプロジェクトの登録が終わっていないことがある。`/api/projects` に `verify-app` が出ないときは少し待つ

### 画面を操作する

chrome-devtools で `http://localhost:<ポート>` を開き、開発者と同じ操作をする。見た目やキー操作は `docs/design/features/buffer-ui.md` が正本である。

### DB を読む

```bash
sqlite3 <DB のパス> ".tables"
sqlite3 <DB のパス> "select id, title, run_state from conversations order by created_at desc limit 5;"
```

- テーブルと列の意味は `docs/design/DESIGN.md`「データスキーマ」と `docs/design/features/runtime.md`「書くプロセスの分担」にある
- 書き換えは最後の手段にする。動きを確かめるときは API や画面から操作し、DB は読むだけにする。会話が認証で止まるときは DB を書き換えず、`PUT /api/settings/agent` の接続先と、検証サーバーに渡った環境変数を確かめる

## 片付ける

```bash
bash .agents/skills/verify-app/start.sh stop <worktree の絶対パス>
```

- 自分のプロセスだけを止め、一時ディレクトリ（データ・ログ）とソケットのディレクトリを消す。ポートが残っていたら止まり、パスを出して失敗する
- Claude と Codex の会話の記録 (`~/.claude/projects` と `~/.codex/sessions`・`~/.codex/session_index.jsonl`) のうち、検証の作業ディレクトリのものだけを消す。起動していないときに `stop` を呼んでも、記録が残っていれば消す
- 会話が worktree を作ったときは、DB ごと消えるので作業の残骸は残らない。元のリポジトリの worktree を触った場合だけ `git worktree list` で残っていないか確かめる
- 終わったら、本番のサーバーが動いていることを確かめる（`curl -s -o /dev/null -w '%{http_code}' http://localhost:5173/api/health` が 200）

## 記録する

- 何を確かめたか、結果（通った・落ちた）、証跡（API の応答、スクリーンショット、DB の行）を開発者に返す
- 見つけた不具合は、直す前に再現の手順を書く。勝手にコードを直さない
