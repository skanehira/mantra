#!/bin/sh
# capture-sketch.sh のテスト。Node.js と、キャッシュ済みの Playwright が無い環境では何もせずに通す
# (初回のインストールにはネットワークが要り、テストの中では入れない)。
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../capture-sketch.sh"
# shellcheck source=../../../dev-spec/scripts/tests/assert.sh
. "$HERE/../../../dev-spec/scripts/tests/assert.sh"

if ! command -v node >/dev/null 2>&1 || [ ! -f "${XDG_CACHE_HOME:-$HOME/.cache}/dev-feat-spec/playwright/node_modules/playwright/package.json" ]; then
  echo "skip: node か Playwright のキャッシュが無い"
  exit 0
fi

sketch() {
  cat >"$T/UI_SKETCH.html" <<'HTML'
<!DOCTYPE html><html><body><div id="root"></div><script>
const VIEWS = { home: "Home", list: "List" };
const id = new URLSearchParams(location.hash.slice(1)).get("screen") || "home";
const shown = VIEWS[id] ? id : "home";
document.getElementById("root").innerHTML = '<div data-sketch-screen="' + shown + '">' + VIEWS[shown] + "</div>";
</script></body></html>
HTML
}

run() {
  CODE=0
  sh "$SCRIPT" "$T/UI_SKETCH.html" "$1" "$2" >"$T/out.txt" 2>"$T/err.txt" || CODE=$?
  echo "$CODE" >"$T/rc.txt"
}

test_captures_a_new_output_path() {
  sketch
  run home "$T/home.png"
  assert_eq 0 "$(cat "$T/rc.txt")"
  if [ ! -s "$T/home.png" ]; then
    echo "    画像が作られていない: $T/home.png"
    CASE_FAILED=1
  fi
}

# 同じパスに撮り直すと、会話に貼った画像がブラウザのキャッシュで古いままになる
test_refuses_to_overwrite_an_existing_output() {
  sketch
  printf 'SENTINEL' >"$T/expected"
  cp "$T/expected" "$T/home.png"
  run home "$T/home.png"
  assert_eq 2 "$(cat "$T/rc.txt")"
  if ! cmp -s "$T/expected" "$T/home.png"; then
    echo "    既存のファイルが上書きされた: $T/home.png"
    CASE_FAILED=1
  fi
  assert_file_contains_line "$T/err.txt" "output already exists: $T/home.png"
}

run_tests
