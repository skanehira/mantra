import { expect, it } from "vite-plus/test";
import { issueInstructions } from "./issue-instructions";

const expected = `このプロジェクトの issue は、アプリ sukuna が管理しています。
- issue を読む・作る・直すときは、mcp__sukuna__ のツール (issue_get、issue_list、issue_create、issue_update、issue_comment) を使ってください。gh issue のコマンドと、GitHub の issue・ラベル・Project・sub-issues の API は使わないでください。
- issue の番号は、このプロジェクトの中の番号で、GitHub の issue の番号ではありません。PR の本文に Closes #<番号> などの、GitHub の issue を閉じるキーワードを書かないでください。
- issue の状態はアプリが決めます。ツールで状態を変えることはできません。
- スキル (dev-spec など) の手順が GitHub に issue を作るときは、issue_create で作ってください。親は parent、依存は depends_on で渡し、設計を終えた issue には designed: true を付けてください。設計書のコミットは、issue を作る前に既定ブランチへ入れてください。
- 作った issue は確定済みで、すぐに精査が始まります。
- 作業を issue にするときは、既定で 1 件にしてください。2 件以上に分ける前に、<issue の型のファイル> の「issue の分け方」を Read し、分けてよい理由に当たるかを確かめてください。分けたときは、親の本文に「## 実装の分け方」の節を書いてください。`;
const withoutHarness =
  "dev-spec のスキル (接頭辞の無い名前で見つからなければ harness:dev-spec) のディレクトリにある references/issue-template.md";

it("ハーネスの版があるとき、issue の型のファイルをランタイムのディレクトリの絶対パスで指す", () => {
  const path = "/state/harness/versions/abc/codex";
  expect(issueInstructions({ path })).toBe(
    expected.replace(
      "<issue の型のファイル>",
      `${path}/skills/dev-spec/references/issue-template.md`,
    ),
  );
});

it("ハーネスの版が無いとき、issue の型のファイルを dev-spec のスキルのディレクトリで指す", () => {
  expect(issueInstructions(null)).toBe(expected.replace("<issue の型のファイル>", withoutHarness));
});
