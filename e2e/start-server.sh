#!/usr/bin/env bash
set -euo pipefail

PORT="$1"
E2E_HOME="${MANTRA_E2E_HOME:-}"
cleanup_home="${MANTRA_E2E_CREATED_HOME:-}"
if [[ -z "$E2E_HOME" ]]; then
  E2E_HOME="$(mktemp -d)"
  cleanup_home="$E2E_HOME"
fi
cd "$(dirname "${BASH_SOURCE[0]}")/.."
MANTRA_RUNNER_SOCKET="$E2E_HOME/runner.sock"
MANTRA_AGENT="fake"
MANTRA_AGENT_SCRIPT="$E2E_HOME/agent.json"
MANTRA_GH="$E2E_HOME/gh.json"
MANTRA_INBOX_CLOSED_SHOWN="2"
MANTRA_FAKE_CLOCK="1"
CLAUDE_CONFIG_DIR="$E2E_HOME/claude-config"
if [[ "${MANTRA_E2E_SHELL:-}" == zsh ]]; then
  [[ -x /bin/zsh ]] || { echo "/bin/zsh がありません" >&2; exit 1; }
  export ZDOTDIR="$E2E_HOME"
  SHELL="$E2E_HOME/zsh"
  cat > "$SHELL" <<'ZSH'
#!/bin/sh
export HOME="$(dirname "$0")"
exec /bin/zsh "$@"
ZSH
  mkdir -p "$E2E_HOME/zsh-bin"
  cat > "$E2E_HOME/zsh-bin/shop-zshenv-cmd" <<'ZSHBIN'
#!/bin/sh
echo shop
ZSHBIN
  chmod 700 "$E2E_HOME/zsh-bin/shop-zshenv-cmd"
  cat > "$E2E_HOME/.zshenv" <<ZSHENV
export PATH="$E2E_HOME/zsh-bin:\$PATH"
ZSHENV
  cat > "$E2E_HOME/.zshrc" <<'ZSHRC'
zstyle ':completion:*:*:git:*' user-commands shopcmd:'shop command'
ZSHRC
else
  SHELL="$E2E_HOME/terminal-shell"
  cat > "$SHELL" <<'TERMINAL_SHELL'
#!/bin/sh
if [ "${1:-}" = "-c" ]; then
  exec /usr/bin/env -i PATH=/usr/bin:/bin TERM=xterm-256color /bin/sh "$@"
fi
exec /usr/bin/env -i PATH=/usr/bin:/bin TERM=xterm-256color /bin/sh -i
TERMINAL_SHELL
fi
chmod 700 "$SHELL"
export SHELL
vite_plus_data="$HOME/.local/share"
[[ "${XDG_DATA_HOME:-}" == /* ]] && vite_plus_data="$XDG_DATA_HOME"
vite_plus_cache="$HOME/.cache"
[[ "${XDG_CACHE_HOME:-}" == /* ]] && vite_plus_cache="$XDG_CACHE_HOME"
VP_DATA_DIR="${VP_DATA_DIR:-$vite_plus_data/vite-plus}"
VP_BIN_DIR="${VP_BIN_DIR:-$VP_DATA_DIR/bin}"
VP_CACHE_DIR="${VP_CACHE_DIR:-$vite_plus_cache/vite-plus}"
export VP_DATA_DIR VP_BIN_DIR VP_CACHE_DIR
XDG_DATA_HOME="$E2E_HOME/data"
XDG_STATE_HOME="$E2E_HOME/state"
XDG_RUNTIME_DIR="$E2E_HOME/runtime"
APP_REPO="$E2E_HOME/app-repo"
mkdir -p "$APP_REPO/docs"
cp docs/improvement-criteria.md "$APP_REPO/docs/improvement-criteria.md"
git -C "$APP_REPO" init -q -b main
git -C "$APP_REPO" -c user.name=E2E -c user.email=e2e@example.invalid -c commit.gpgsign=false add .
git -C "$APP_REPO" -c user.name=E2E -c user.email=e2e@example.invalid -c commit.gpgsign=false commit -qm base
MANTRA_APP_REPOSITORY="$APP_REPO"
GIT_AUTHOR_NAME="E2E"
GIT_AUTHOR_EMAIL="e2e@example.invalid"
GIT_COMMITTER_NAME="E2E"
GIT_COMMITTER_EMAIL="e2e@example.invalid"
mkdir -p "$E2E_HOME/bin"
cat > "$E2E_HOME/bin/catshop" <<'CATSHOP'
#!/bin/sh
exit 0
CATSHOP
chmod 700 "$E2E_HOME/bin/catshop"
PATH="$E2E_HOME/bin:$PATH"
export XDG_DATA_HOME XDG_STATE_HOME XDG_RUNTIME_DIR MANTRA_RUNNER_SOCKET
export MANTRA_AGENT MANTRA_AGENT_SCRIPT MANTRA_GH MANTRA_INBOX_CLOSED_SHOWN MANTRA_FAKE_CLOCK CLAUDE_CONFIG_DIR MANTRA_APP_REPOSITORY
export GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL
export PATH

runner_pid=""
cleanup() {
  if [[ -n "$runner_pid" ]]; then
    kill "$runner_pid" 2>/dev/null || true
    wait "$runner_pid" || true
  fi
  if [[ "$E2E_HOME" == "$cleanup_home" ]]; then
    rm -rf "${E2E_HOME:?}"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

node e2e/seed-pr-review.mjs "$E2E_HOME" "$PWD/e2e/agent-scripts/conversation.json"
runner_node="$(vp exec node -p 'process.execPath')"
"$runner_node" src/runner/dev.mjs &
runner_pid=$!
node e2e/seed-project.mjs "$E2E_HOME" "$MANTRA_RUNNER_SOCKET"
node e2e/seed-work-monitor.mjs "$E2E_HOME"
vp dev --port "$PORT" --strictPort
