# Playwright を共有キャッシュに入れ、NODE_PATH を設定する。呼び出し元は . で読む。
# utility-nvim-ui-capture と同じ版にそろえ、ダウンロード済みの Chromium を共有する。
playwright_version=1.65.1
playwright_home="${XDG_CACHE_HOME:-$HOME/.cache}/dev-feat-spec/playwright"
if [ ! -f "$playwright_home/node_modules/playwright/package.json" ]; then
  echo "installing Playwright $playwright_version into $playwright_home (one-time)" >&2
  mkdir -p "$playwright_home"
  (cd "$playwright_home" && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --no-audit --no-fund "playwright@$playwright_version" >/dev/null) || {
    echo "failed to install Playwright" >&2
    exit 1
  }
fi
NODE_PATH="$playwright_home/node_modules"
export NODE_PATH
