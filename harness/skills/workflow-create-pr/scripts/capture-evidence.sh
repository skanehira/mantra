#!/bin/sh
# 実アプリを操作して、動作確認の証跡を png か webm に撮る (references/evidence.md「画面」「動画」)。
# 使い方: capture-evidence.sh <URL> <steps.json> <出力 png|webm> [--width N] [--height N] [--hold ms] [--selector <CSS>]
# steps.json は { "steps": [...], "expect": ... }。webm のときは出力の .webm を .frames に変えたディレクトリにフレームを抜き出す。
# 終了コード: 0 成功、1 撮影に失敗、2 使い方の誤りか出力先に既にファイルがある。
set -eu

if [ "$#" -lt 3 ]; then
  echo "usage: capture-evidence.sh <URL> <steps.json> <出力 png|webm> [--width N] [--height N] [--hold ms] [--selector <CSS>]" >&2
  exit 2
fi

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
steps_file=$(CDPATH='' cd -- "$(dirname -- "$2")" && pwd)/$(basename -- "$2")
[ -f "$steps_file" ] || { echo "not found: $steps_file" >&2; exit 2; }

. "$script_dir/../../../scripts/playwright-env.sh"

url=$1
out=$3
shift 3
node "$script_dir/capture-evidence.cjs" "$url" "$steps_file" "$out" "$@" || {
  status=$?
  echo "capture failed. Chromium が無ければ: npx playwright@$playwright_version install chromium" >&2
  exit "$status"
}
