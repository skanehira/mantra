#!/usr/bin/env bash
# anthy-unicode の辞書 (anthy.dic) をビルドして指定の場所に置く。
# 使い方: bash scripts/build-anthy-dic.sh <出力先>
# CI で E2E の日本語入力の辞書を用意するために使う。
# 終了コード: 0 は成功、それ以外は取得かビルドの失敗。
set -euo pipefail

ANTHY_REPOSITORY="https://github.com/fujiwarat/anthy-unicode"
ANTHY_COMMIT="fc2260cf60100bb868c20f7ca493e8c2e01dcf11"

out="${1:?出力先のパスを指定してください}"
work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT

source_dir="$work/anthy-unicode"
git init -q "$source_dir"
git -C "$source_dir" fetch -q --depth 1 "$ANTHY_REPOSITORY" "$ANTHY_COMMIT"
git -C "$source_dir" checkout -q FETCH_HEAD
(
  cd "$source_dir"
  ./autogen.sh
  ./configure
  make -j"$(nproc 2>/dev/null || echo 2)"
)
mkdir -p "$(dirname "$out")"
cp "$source_dir/mkanthydic/anthy.dic" "$out"
