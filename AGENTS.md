# AGENTS.md

- 種別: エージェント向けの作業規約
- 読み手: このリポジトリで issue を実装する Codex などのエージェント

## 設計とコマンド

設計の正本は `docs/design/` にある。横断の決定は `docs/design/DESIGN.md`、機能ごとの決定は `docs/design/features/` に書く。コマンドは DESIGN.md「開発・検証コマンド」の表に従い、`vp` で実行する。

## ハーネス

`harness/` はハーネス (開発の流れのスキル・サブエージェント・規約) の原本である。ハーネスを直すときは `harness/AGENTS.md` に従う。

## テスト

- 入出力を持たない関数で入力の組み合わせが多いものには、property テストを書く。ファイルの名前、正の性質、seed の扱いは DESIGN.md「開発・検証コマンド」に従う

## 入力欄

1Password のブラウザーの拡張機能が補完候補を出さないよう、文字を入力する欄 (`input` と `textarea`) には `data-1p-ignore=""` を付ける。`autocomplete="off"` だけでは、1Password はその欄を無視しない。
