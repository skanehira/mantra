---
name: utility-create-skill
description: >-
  新しいスキルを作成し、公式ベストプラクティスに沿ったレビューと自動修正まで行う。
  作成は Claude Code の skill-creator プラグインに、レビューは utility-reviewing-skills に任せる。
  「スキルを作って」「スキルを作成して」「SKILL.md を作って」「スキル作成からレビューまで」など、スキルを新しく作るときに起動する。
targets:
  - '*'
claudecode:
  allowed-tools: Read, Edit, Write, Glob, Grep, Skill, AskUserQuestion
  argument-hint: '[スキル名] [スキルの説明]'
---
# スキルを作成する

新しいスキルを作り、公式ベストプラクティスに沿ったレビューで指摘がなくなるまで直す。

**`<HARNESS_ROOT>`**: このスキルの置き場所 (起動したときに渡される、この SKILL.md があるディレクトリ) の 2 つ上のディレクトリの絶対パスに置き換えて読む。ほかのエージェントへの指示文にパスを書くときも、`<HARNESS_ROOT>` を絶対パスに置き換えて書く。

**このスキルは Claude Code の `skill-creator` プラグインと組み合わせて使う。** スキルの作成は、プラグインが持つスキル `skill-creator:skill-creator` の手順で行う。プラグインが無いランタイムでは作成を進められない。

## 進捗を付ける

次の 3 件をタスクリストに登録する。

1. skill-creator でスキルを作成する
2. utility-reviewing-skills でスキルをレビューする
3. レビューの指摘に合わせてスキルを直す

## 1. スキル情報を取る

`$ARGUMENTS` の最初の語をスキル名、残りをスキルの説明とする。

スキル名が無ければ、作るスキルの名前を尋ねる。例として `pdf-converter`・`code-review`・`data-analyzer` を示す。

説明が無ければ、何をするスキルかを尋ねる。例として「PDF ファイルを画像に変換し、OCR 処理を行う」「コードレビューを自動化し、改善点を提案する」「データを分析してレポートを生成する」を示す。

質問の形式は `<HARNESS_ROOT>/guidelines/core/questions.md` に従う。

## 2. skill-creator でスキルを作成する

スキル `skill-creator:skill-creator` を起動し、スキル名とスキルの説明を渡す。

skill-creator が対話的に質問してくる場合は、手元の情報で答え、決まっていない点は開発者に確かめる。評価ケースの作成と実行を含め、skill-creator の手順に従って作成を進める。

作成が終わったら、`SKILL.md` ができているか、必要なディレクトリ (references/・scripts/・assets/ など) ができているかを確かめる。

## 3. レビューして直す

作成したスキルのディレクトリの絶対パスを渡して、スキル `utility-reviewing-skills` を起動する。

指摘が無ければ 4 に進む。指摘があれば、Critical と Warning を直し、直したあとにまた `utility-reviewing-skills` でレビューする。直す回数は最大 3 回とする。

3 回直しても指摘が残る場合は、直していない指摘とその理由を開発者に渡す。

## 4. 結果を返す

次の形式で結果を返す。

```
スキルの作成が完了した

スキル名: <スキル名>
説明: <スキルの説明>

作成したファイル:
- <ファイルパスのリスト>

レビュー結果:
- <指摘なし、または直した指摘の件数と残った指摘>
```

## エラーへの対応

- `skill-creator` を起動できない場合は、このスキルが Claude Code の `skill-creator` プラグインを前提にしていることを伝えて止まる
- `utility-reviewing-skills` を起動できない場合は、起動をやり直すか尋ね、作成したファイルをそのまま返す
- 直せない指摘は、残したまま結果を返す
