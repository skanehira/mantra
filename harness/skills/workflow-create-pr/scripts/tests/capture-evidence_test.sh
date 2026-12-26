#!/bin/sh
# capture-evidence.sh のテスト。Node.js と、キャッシュ済みの Playwright が無い環境では何もせずに通す
# (初回のインストールにはネットワークが要り、テストの中では入れない)。
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../capture-evidence.sh"
# shellcheck source=../../../dev-spec/scripts/tests/assert.sh
. "$HERE/../../../dev-spec/scripts/tests/assert.sh"

if ! command -v node >/dev/null 2>&1 || [ ! -f "${XDG_CACHE_HOME:-$HOME/.cache}/dev-feat-spec/playwright/node_modules/playwright/package.json" ]; then
  echo "skip: node か Playwright のキャッシュが無い"
  exit 0
fi

app() {
  cat >"$T/app.html" <<'HTML'
<!DOCTYPE html><html><body>
<button id="add">Add</button>
<input id="name" data-1p-ignore="">
<button id="save">Save</button>
<p id="msg"></p>
<script>
document.getElementById("add").onclick = () => {};
document.getElementById("save").onclick = () => {
  document.getElementById("msg").textContent = document.getElementById("name").value + " を追加しました";
};
</script>
</body></html>
HTML
  cat >"$T/steps.json" <<'JSON'
{
  "steps": [
    { "click": "#add" },
    { "fill": "#name", "text": "ぶどう" },
    { "click": "#save" }
  ],
  "expect": "ぶどう を追加しました"
}
JSON
  cat >"$T/never.json" <<'JSON'
{ "steps": [{ "click": "#add" }], "expect": "出ない文言" }
JSON
  cat >"$T/nofx.json" <<'JSON'
{ "steps": [{ "click": "#add" }] }
JSON
  cat >"$T/bad.html" <<'HTML'
<!DOCTYPE html><html><body><p>OK</p><script>throw new Error("boom");</script></body></html>
HTML
  cat >"$T/bad.json" <<'JSON'
{ "steps": [{ "wait": 100 }], "expect": "OK" }
JSON
}

run() {
  url=$1
  steps=$2
  out=$3
  shift 3
  expect_timeout="${EXPECT_TIMEOUT:-}"
  EXPECT_TIMEOUT=""
  CODE=0
  CAPTURE_EXPECT_TIMEOUT_MS="$expect_timeout" sh "$SCRIPT" "$url" "$steps" "$out" "$@" >"$T/out.txt" 2>"$T/err.txt" || CODE=$?
  echo "$CODE" >"$T/rc.txt"
}

test_captures_a_flow_as_video_with_frames() {
  app
  run "file://$T/app.html" "$T/steps.json" "$T/videos/flow.webm" --width 640 --height 480
  assert_eq 0 "$(cat "$T/rc.txt")"
  if [ ! -s "$T/videos/flow.webm" ]; then
    echo "    動画が作られていない: $T/videos/flow.webm"
    CASE_FAILED=1
  fi
  if ! ls "$T/videos/flow.frames/"*.png >/dev/null 2>&1; then
    echo "    フレームが作られていない: $T/videos/flow.frames"
    CASE_FAILED=1
  fi
  assert_file_contains_line "$T/out.txt" "$T/videos/flow.webm"
}

test_captures_a_screenshot() {
  app
  run "file://$T/app.html" "$T/steps.json" "$T/flow.png" --width 640 --height 480
  assert_eq 0 "$(cat "$T/rc.txt")"
  if [ ! -s "$T/flow.png" ]; then
    echo "    画像が作られていない: $T/flow.png"
    CASE_FAILED=1
  fi
}

test_refuses_to_overwrite_an_existing_output() {
  app
  printf 'SENTINEL' >"$T/expected"
  cp "$T/expected" "$T/flow.webm"
  run "file://$T/app.html" "$T/steps.json" "$T/flow.webm"
  assert_eq 2 "$(cat "$T/rc.txt")"
  if ! cmp -s "$T/expected" "$T/flow.webm"; then
    echo "    既存の動画が上書きされた: $T/flow.webm"
    CASE_FAILED=1
  fi
  assert_file_contains_line "$T/err.txt" "output already exists: $T/flow.webm"
}

test_fails_when_expect_is_not_met() {
  app
  EXPECT_TIMEOUT=300
  run "file://$T/app.html" "$T/never.json" "$T/never.webm"
  assert_eq 1 "$(cat "$T/rc.txt")"
  if [ -e "$T/never.webm" ]; then
    echo "    動画が作られている: $T/never.webm"
    CASE_FAILED=1
  fi
}

test_fails_when_expect_is_missing() {
  app
  run "file://$T/app.html" "$T/nofx.json" "$T/nofx.webm"
  assert_eq 1 "$(cat "$T/rc.txt")"
  if ! grep -Fq "has no expect" "$T/err.txt"; then
    echo "    エラーが出ていない"
    sed 's/^/    | /' "$T/err.txt"
    CASE_FAILED=1
  fi
}

test_fails_on_page_error() {
  app
  run "file://$T/bad.html" "$T/bad.json" "$T/bad.webm"
  assert_eq 1 "$(cat "$T/rc.txt")"
  assert_file_contains_line "$T/err.txt" "Error: page error: Error: boom"
}

test_fails_with_page_error_while_expect_is_missing() {
  app
  cat >"$T/bad-expect.html" <<'HTML'
<!DOCTYPE html><html><body><p>OK</p><script>throw new Error("boom");</script></body></html>
HTML
  cat >"$T/bad-expect.json" <<'JSON'
{ "steps": [{ "wait": 100 }], "expect": "出ない文言" }
JSON
  EXPECT_TIMEOUT=300
  run "file://$T/bad-expect.html" "$T/bad-expect.json" "$T/bad-expect.webm"
  assert_eq 1 "$(cat "$T/rc.txt")"
  assert_file_contains_line "$T/err.txt" "Error: page error: Error: boom"
}

run_tests
