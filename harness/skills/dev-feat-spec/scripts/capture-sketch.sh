#!/bin/sh
# UI_SKETCH.html の 1 画面を png に、または操作の流れを webm に撮る (references/sketch-capture.md)。
# 使い方: capture-sketch.sh <UI_SKETCH.html> <画面 ID またはフロー ID> <出力 png|webm> [--width N] [--height N] [--highlight <key>] [--hold ms]
# png は画面 ID を撮り、webm は window.SKETCH_FLOWS のフローを撮る。webm のときは出力の .webm を .frames に変えたディレクトリにフレームを置く。
# 終了コード: 0 成功、1 撮影に失敗、2 使い方の誤りか出力先に既にファイルがある。
set -eu

if [ "$#" -lt 3 ]; then
  echo "usage: capture-sketch.sh <UI_SKETCH.html> <画面 ID またはフロー ID> <出力 png|webm> [--width N] [--height N] [--highlight <key>] [--hold ms]" >&2
  exit 2
fi

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
html_dir=$(CDPATH='' cd -- "$(dirname -- "$1")" && pwd)
html="$html_dir/$(basename -- "$1")"
[ -f "$html" ] || { echo "not found: $html" >&2; exit 2; }

. "$script_dir/../../../scripts/playwright-env.sh"

screen=$2
out=$3
shift 3
node "$script_dir/capture-sketch.cjs" "$html" "$screen" "$out" "$@" || {
  status=$?
  echo "capture failed. Chromium が無ければ: npx playwright@$playwright_version install chromium" >&2
  exit "$status"
}
