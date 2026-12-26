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
let shown = "home";
function render() {
  const root = document.getElementById("root");
  if (shown === "home") {
    root.innerHTML = '<div data-sketch-screen="home"><span>Home</span><button id="add" data-sketch-change="12:追加するボタン">Add</button><input id="name"><button id="save">Save</button><button id="go">Go</button><p id="msg"></p></div>';
    document.getElementById("add").onclick = () => {};
    document.getElementById("save").onclick = () => { document.getElementById("msg").textContent = document.getElementById("name").value + " を追加しました"; };
    document.getElementById("go").onclick = () => { shown = "list"; location.hash = "#screen=list"; render(); };
  } else {
    root.innerHTML = '<div data-sketch-screen="list"><span>List</span><button id="back" data-sketch-change="12:一覧のボタン">Back</button></div>';
  }
}
const initial = new URLSearchParams(location.hash.slice(1)).get("screen") || "home";
shown = VIEWS[initial] ? initial : "home";
render();
window.SKETCH_SCREENS = ["home", "list"];
window.SKETCH_FLOWS = {
  add: {
    screen: "home",
    steps: [
      { click: "#add" },
      { fill: "#name", text: "ぶどう" },
      { click: "#save" },
    ],
    expect: "ぶどう を追加しました",
  },
  nav: { screen: "home", steps: [{ click: "#go" }], expect: "List" },
  never: { screen: "home", steps: [{ click: "#add" }], expect: "出ない文言" },
  nofx: { screen: "home", steps: [{ click: "#add" }] },
};
</script></body></html>
HTML
}

run() {
  id=$1
  out=$2
  shift 2
  expect_timeout="${EXPECT_TIMEOUT:-}"
  EXPECT_TIMEOUT=""
  CODE=0
  CAPTURE_EXPECT_TIMEOUT_MS="$expect_timeout" sh "$SCRIPT" "$T/UI_SKETCH.html" "$id" "$out" "$@" >"$T/out.txt" 2>"$T/err.txt" || CODE=$?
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

test_captures_a_flow_as_video_with_frames() {
  sketch
  run add "$T/videos/flow.webm" --highlight 12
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

test_highlights_after_navigation() {
  sketch
  run nav "$T/nav.webm" --highlight 12
  assert_eq 0 "$(cat "$T/rc.txt")"
  if [ ! -s "$T/nav.webm" ]; then
    echo "    動画が作られていない: $T/nav.webm"
    CASE_FAILED=1
  fi
}

test_refuses_to_overwrite_an_existing_video_output() {
  sketch
  printf 'SENTINEL' >"$T/expected"
  cp "$T/expected" "$T/flow.webm"
  run add "$T/flow.webm"
  assert_eq 2 "$(cat "$T/rc.txt")"
  if ! cmp -s "$T/expected" "$T/flow.webm"; then
    echo "    既存の動画が上書きされた: $T/flow.webm"
    CASE_FAILED=1
  fi
  assert_file_contains_line "$T/err.txt" "output already exists: $T/flow.webm"
}

test_fails_when_flow_is_missing() {
  sketch
  run missing "$T/missing.webm"
  assert_eq 1 "$(cat "$T/rc.txt")"
  assert_file_contains_line "$T/err.txt" 'Error: no flow "missing" in window.SKETCH_FLOWS'
  if [ -e "$T/missing.webm" ]; then
    echo "    動画が作られている: $T/missing.webm"
    CASE_FAILED=1
  fi
}

test_fails_when_expect_is_not_met() {
  sketch
  EXPECT_TIMEOUT=300
  run never "$T/never.webm"
  assert_eq 1 "$(cat "$T/rc.txt")"
  if [ -e "$T/never.webm" ]; then
    echo "    動画が作られている: $T/never.webm"
    CASE_FAILED=1
  fi
}

test_fails_when_expect_is_missing() {
  sketch
  run nofx "$T/nofx.webm"
  assert_eq 1 "$(cat "$T/rc.txt")"
  assert_file_contains_line "$T/err.txt" 'Error: flow "nofx" has no expect'
}

test_fails_when_highlight_has_no_target() {
  sketch
  run add "$T/nohi.webm" --highlight 99
  assert_eq 1 "$(cat "$T/rc.txt")"
  assert_file_contains_line "$T/err.txt" 'Error: no element with data-sketch-change="99:..." in home'
}

test_fails_on_page_error_before_flows_load() {
  sketch
  cat >"$T/UI_SKETCH.html" <<'HTML'
<!DOCTYPE html><html><body><script>throw new Error("boom-at-load");</script></body></html>
HTML
  run add "$T/bad.webm"
  assert_eq 1 "$(cat "$T/rc.txt")"
  assert_file_contains_line "$T/err.txt" "Error: page error: Error: boom-at-load"
}

test_png_fails_on_page_error_before_screen_loads() {
  sketch
  cat >"$T/UI_SKETCH.html" <<'HTML'
<!DOCTYPE html><html><body><script>throw new Error("boom-at-load");</script></body></html>
HTML
  run home "$T/bad.png"
  assert_eq 1 "$(cat "$T/rc.txt")"
  assert_file_contains_line "$T/err.txt" "page error: Error: boom-at-load"
}

run_tests
