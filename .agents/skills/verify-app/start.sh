#!/usr/bin/env bash
# 動作確認用の mantra を、本番とは別のデータ・ポート・ソケットで起動する。
# 使い方: start.sh <worktree のパス> [ポート]   ポートの既定は 5180 (並べる検証は 5190・5200)
#         start.sh stop <worktree>           起動したサーバーを止め、一時ディレクトリを消す
# 環境: MANTRA_VERIFY_HOME (一時ディレクトリの親。既定は $TMPDIR)
set -euo pipefail

if [[ "${1:-}" == "stop" ]]; then
  action=stop
else
  action=start
fi
if [[ "$action" == "stop" ]]; then
  worktree="${2:?usage: start.sh stop <worktree>}"
else
  worktree="${1:?usage: start.sh <worktree> [port]}"
fi
port="${2:-5180}"
if [[ "$action" == "stop" ]]; then
  port="${3:-}"
fi
root="$(cd "$worktree" && pwd)"
name="$(basename "$root")"
# パスは末尾の / や重複した / を正規化する。状態ファイルに書いた値を、記録の探索に使うため
verify_home="${MANTRA_VERIFY_HOME:-${TMPDIR:-/tmp}}/mantra-verify/$name"
verify_home="$(cd "$(dirname "$verify_home")" 2>/dev/null && echo "$(pwd -P)/$name" || echo "$verify_home")"
state_file="$verify_home/state"
# ランナーのソケットのパスは 103 バイトまでにする決まり (features/operations.md「環境変数」)。
# 一時ディレクトリの既定のパスは長い (macOS では /private/var/folders/... になる) ので、
# ソケットは /tmp の下の短いディレクトリに置く。名前は一時ディレクトリごとに決まる。
socket_dir="/tmp/mantra-verify-$(printf '%s' "$verify_home" | cksum | awk '{print $1}')"
runner_socket="$socket_dir/runner.sock"

# あるプロセスから下にぶら下がる子孫の PID を、深い方から並べる
descendants() {
  local parent="$1" child
  for child in $(pgrep -P "$parent" 2>/dev/null || true); do
    descendants "$child"
    echo "$child"
  done
}

# 状態のファイルには、起動したプロセスの ID・ポート・データの置き場所だけが入る
loaded=""
load_state() {
  if [[ -f "$state_file" ]]; then
    loaded=1
    # shellcheck disable=SC1090
    . "$state_file"
  fi
}

stop() {
  if [[ ! -f "$state_file" ]]; then
    echo "起動していません: $name"
    # 記録が残っているときは、止める対象が無くても消しにいく
    MANTRA_VERIFY_PROJECT="$verify_home/project"
    remove_claude_logs
    remove_codex_logs
    return 0
  fi
  load_state
  server_pid="${pid:-}"
  # 自分のサーバーだけを止める。本番のサーバーには触れない。子 (ランナー) も一緒に止める。
  if [[ -n "$server_pid" ]] && kill -0 "$server_pid" 2>/dev/null; then
    # shellcheck disable=SC2086
    children="$(descendants "$server_pid")"
    # shellcheck disable=SC2086
    kill -TERM $children "$server_pid" 2>/dev/null || true
    for _ in $(seq 50); do
      kill -0 "$server_pid" 2>/dev/null || break
      sleep 0.2
    done
    # shellcheck disable=SC2086
    kill -KILL $children "$server_pid" 2>/dev/null || true
  fi
  if [[ -n "${check_port:-}" ]] && lsof -nP -iTCP:"$check_port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "ポート $check_port がまだ使われています。止まってから消してください: $verify_home" >&2
    return 1
  fi
  MANTRA_VERIFY_PROJECT="${check_project:-}"
  # Claude は止まる直前にも記録を書き足すので、プロセスが消えてから消す
  for _ in $(seq 50); do
    pgrep -f "mantra-verify" >/dev/null 2>&1 || break
    sleep 0.2
  done
  remove_claude_logs
  remove_codex_logs
  rm -rf "$verify_home" "$socket_dir"
  echo "止めました: $name (一時ディレクトリ・ソケット・ポート・検証の会話の記録を開放済み)"
}

# Claude の会話の記録は本物の ~/.claude/projects に残る。検証の作業ディレクトリの記録だけを、
# 行の中の cwd を読んで確かめてから消す (本物の会話の記録は消さない)。
remove_claude_logs() {
  local dir file
  for dir in "$HOME/.claude/projects/"*; do
    [[ -d "$dir" ]] || continue
    for file in "$dir"/*.jsonl; do
      [[ -e "$file" ]] || continue
      grep -qF "\"cwd\":\"$MANTRA_VERIFY_PROJECT\"" "$file" || continue
      rm -f "$file"
    done
    # 空になったディレクトリ (memory だけ残る) も消す
    rmdir "$dir/memory" "$dir" 2>/dev/null || true
  done
}

normalize_path() {
  local path="$1" resolved
  if [[ -n "$path" ]] && resolved="$(cd "$path" 2>/dev/null && pwd -P)"; then
    printf '%s' "$resolved"
  else
    printf '%s' "$path"
  fi
}

remove_codex_logs() {
  [[ -n "${MANTRA_VERIFY_PROJECT:-}" ]] || return 0
  local codex_home="${CODEX_HOME:-$HOME/.codex}"
  local sessions="$codex_home/sessions"
  [[ -d "$sessions" ]] || return 0
  local project cwd id file first
  project="$(normalize_path "$MANTRA_VERIFY_PROJECT")"
  local ids=()
  while IFS= read -r -d '' file; do
    first=""
    IFS= read -r first <"$file" 2>/dev/null || [[ -n "$first" ]] || continue
    cwd="$(printf '%s\n' "$first" | jq -r '((.payload? | .cwd?) // .cwd?) | select(type == "string")' 2>/dev/null)" || continue
    [[ -n "$cwd" ]] || continue
    cwd="$(normalize_path "$cwd")"
    [[ "$cwd" == "$project" || "$cwd" == "$project/"* ]] || continue
    id="$(printf '%s\n' "$first" | jq -r '((.payload? | .id?) // .id?) | select(type == "string")' 2>/dev/null)" || id=""
    if [[ -z "$id" ]] && [[ "$(basename "$file")" =~ ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}) ]]; then
      id="${BASH_REMATCH[1]}"
    fi
    rm -f "$file" || continue
    if [[ -n "$id" ]]; then
      ids+=("$id")
    fi
  done < <(find "$sessions" -type f -name 'rollout-*.jsonl' -print0 2>/dev/null)
  [[ "${#ids[@]}" -gt 0 ]] || return 0
  local index="$codex_home/session_index.jsonl"
  [[ -r "$index" ]] || return 0
  local tmp line line_id keep matched=0
  tmp="$(mktemp "$codex_home/.session_index.XXXXXX" 2>/dev/null)" || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line_id="$(printf '%s\n' "$line" | jq -r '(.id? // empty) | select(type == "string")' 2>/dev/null)" || line_id=""
    keep=1
    for id in "${ids[@]}"; do
      if [[ -n "$line_id" && "$line_id" == "$id" ]]; then
        keep=0
        break
      fi
    done
    if [[ "$keep" == 0 ]]; then
      matched=$((matched + 1))
    else
      printf '%s\n' "$line"
    fi
  done <"$index" >"$tmp"
  if [[ "$matched" -gt 0 ]]; then
    mv "$tmp" "$index"
  else
    rm -f "$tmp"
  fi
}

if [[ "$action" == "stop" ]]; then
  stop
  exit 0
fi

load_state
if [[ -n "$loaded" ]] && kill -0 "${pid:-0}" 2>/dev/null; then
  echo "既に起動しています: http://localhost:$check_port （データは $verify_home/home）"
  exit 0
fi

if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "ポート $port は既に使われています。別のポートを渡してください (例: 5190)。" >&2
  echo "何が動いているかは次で確かめてください。本番を止めてはいけません。" >&2
  lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2
  exit 1
fi

rm -rf "$verify_home" "$socket_dir"
mkdir -p "$verify_home/home/data" "$verify_home/home/state" "$verify_home/runtime" \
  "$verify_home/logs" "$verify_home/project" "$socket_dir"

export PORT="$port"
export XDG_DATA_HOME="$verify_home/home/data"
export XDG_STATE_HOME="$verify_home/home/state"
export XDG_RUNTIME_DIR="$verify_home/runtime"
export MANTRA_RUNNER_SOCKET="$runner_socket"
# Claude Code の設定のディレクトリは分けない。CLAUDE_CONFIG_DIR を指定すると、同じ ~/.claude を
# 指しても認証が切れる (認証はキーチェーンにあり、指定があると引かないため)。HOME も変えない
# (vp が HOME から自分の置き場所を探すので、変えると環境が戻る)。そのため Claude のプラグイン・
# スキル・会話の記録は本物の ~/.claude を使う。
unset CLAUDE_CONFIG_DIR
# 親のシェルの接続先・認証・E2E 用の環境変数は引き継がない。引き継ぐと、検証の会話が
# 別の接続先につながって認証で止まったり、偽物のエージェントや gh が動いたりする
for key in $(compgen -e); do
  case "$key" in
    OLLAMA_API_KEY | FIREWORKS_API_KEY | ANTHROPIC_* | CLAUDE_CODE_* | CLAUDE_MODEL | CLAUDE_MODEL_* | MANTRA_AGENT | MANTRA_AGENT_SCRIPT | MANTRA_GH | MANTRA_APP_REPOSITORY | MANTRA_FAKE_CLOCK | MANTRA_INBOX_CLOSED_SHOWN | MANTRA_BUILD_OUT_DIR)
      unset "$key"
      ;;
  esac
done
export MANTRA_VERIFY_PROJECT="$verify_home/project"
# 会話の作業ディレクトリに使う空のプロジェクト。エージェントの一覧の呼び出しに cwd を渡すので、
# ホームの外の絶対パスにする (`~` は展開されない)。ハーネスのスキルは、ランナーが mantra の
# `harness/` をプラグインとして渡す。ここで作ったプロジェクトは、止めるときに一時ディレクトリごと消える
git init -q "$MANTRA_VERIFY_PROJECT"

cd "$root"

# テストの seed (e2e/seed-project.mjs) と同じく、DB にプロジェクトを 1 件だけ入れる。
# スキーマは src/shared/db の migrations が正本で、ここは最初の 1 行を入れる分だけを写している。
# ランナーがマイグレーションを終えるまで待ってから呼ぶ。
seed_project() {
  vp exec node --input-type=module -e '
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
const db = new DatabaseSync(join(process.env.XDG_DATA_HOME, "mantra", "mantra.db"));
db.exec("PRAGMA busy_timeout=5000");
db.prepare("insert or ignore into workspaces (id, name, created_at) values (?, ?, ?)").run(
  "01VERJFY00000000000000000W", "動作確認", Date.now());
db.prepare("insert or ignore into projects (id, name, path, default_branch, workspace_id) values (?, ?, ?, ?, ?)").run(
  "verify-app", "verify-app", process.env.MANTRA_VERIFY_PROJECT, "main", "01VERJFY00000000000000000W");
db.close();
'
}
# 別のセッション (nohup) で起動し、止めるときに PID とその子孫だけを止める
nohup vp dev --port "$port" --strictPort >"$verify_home/logs/app.log" 2>&1 &
pid=$!
printf 'pid=%s\ncheck_port=%s\ncheck_project=%s\n' "$pid" "$port" "$MANTRA_VERIFY_PROJECT" >"$state_file"

# 起動を待ち、マイグレーションが終わってからプロジェクトを入れる
for _ in $(seq 240); do
  if curl -sf -m 1 "http://localhost:$port/api/health" >/dev/null 2>&1; then
    for _ in $(seq 120); do
      if seed_project 2>/dev/null; then break; fi
      sleep 0.5
    done
    if ! sqlite3 "$XDG_DATA_HOME/mantra/mantra.db" "select 1 from projects where id = 'verify-app';" | grep -q 1; then
      echo "プロジェクトを登録できませんでした。ログ: $verify_home/logs/app.log" >&2
      exit 1
    fi
    agent_set=""
    for _ in $(seq 120); do
      if curl -sf -m 10 -X PUT "http://localhost:$port/api/settings/agent" \
        -H 'content-type: application/json' \
        -d '{"agent":"codex","apiProvider":null,"model":null}' >/dev/null 2>&1; then
        agent_set=1
        break
      fi
      sleep 0.5
    done
    if [[ -z "$agent_set" ]]; then
      echo "会話の接続先を Codex に設定できませんでした。ログ: $verify_home/logs/app.log" >&2
      exit 1
    fi
    echo "起動しました: http://localhost:$port"
    echo "DB: sqlite3 $XDG_DATA_HOME/mantra/mantra.db"
    echo "ログ: $verify_home/logs/app.log （一時ディレクトリ: $verify_home）"
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.5
done
tail -40 "$verify_home/logs/app.log" >&2
echo "起動できませんでした。次で片付けてください: $0 stop $root" >&2
exit 1
