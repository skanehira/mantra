import { describe, expect, it } from "vite-plus/test";
import type { ImprovementDetail, ImprovementItem } from "../../shared/api/improvements";
import {
  batchWords,
  cardStatus,
  cautions,
  confirmText,
  fileChange,
  headline,
  judgmentLabel,
  kindWords,
  operationNote,
  rejectInput,
  targetNames,
} from "./improvement-words";

const item: ImprovementItem = {
  id: "i",
  kind: "add",
  target: "harness",
  project: null,
  title: "題",
  repository: "owner/harness",
  defaultBranch: "main",
  headCommit: "abc1234def",
  lessonStatement: "教訓",
  stage: null,
  evidenceCount: 2,
  loosensVerification: false,
  state: "open",
  error: null,
  revertError: null,
  regenerating: false,
  createdAt: 1,
};
const detail = {
  ...item,
  body: "- 設計の差し戻しの割合: 10% → 30%",
  justification: null,
  repository: "owner/harness",
  defaultBranch: "main",
  headCommit: "abcdef0123",
  appliedCommit: null,
  lesson: {} as ImprovementDetail["lesson"],
  files: [],
  rejectReason: null,
  rejectCategory: null,
  rejectedBy: null,
  duplicateOf: null,
  revisionNote: null,
  replacedBy: null,
  watchResult: null,
  reverts: null,
  issueDraft: null,
  createdIssue: null,
  sukunaProject: null,
  judgments: [],
} satisfies ImprovementDetail;
const issueDetail = {
  ...detail,
  target: "sukuna",
  repository: "sukuna",
  defaultBranch: null,
  headCommit: null,
  issueDraft: { kind: "bug", body: "## いま困っていること" },
  sukunaProject: { id: "s", name: "sukuna" },
} satisfies ImprovementDetail;

describe("一覧のカードの状態の文", () => {
  it.each([
    [
      { state: "failed", error: "反映できませんでした: 衝突しました" },
      "反映に失敗しました: 衝突しました",
      "wait-strong",
    ],
    [
      { state: "open", error: "作り直せませんでした: 期限切れ" },
      "作り直しに失敗しました: 期限切れ",
      "wait-strong",
    ],
    [{ state: "applied", revertError: "当てられない" }, "戻す案を作れませんでした", "wait-strong"],
    [{ state: "applying" }, "反映しています", "doing-strong"],
    [{ state: "open" }, "レビュー待ち", "muted"],
  ] as const)("%o は「%s」", (patch, text, tone) => {
    expect(cardStatus({ ...item, ...patch })).toEqual({ text, tone });
  });

  it("操作の後に画面が覚えておく結果は、サーバーの状態より先に出す", () => {
    expect(cardStatus(item, "regenerating")).toEqual({ text: "作り直しています", tone: "doing" });
  });
});

describe("直す先と変え方の言葉", () => {
  it("プロジェクトはカードに短い名前、詳細に長い名前とリポジトリを出す", () => {
    expect(targetNames("project", { id: "p", name: "在庫" }, "在庫")).toEqual({
      full: "プロジェクト 在庫 の設計書・規約",
      short: "在庫 の設計書・規約",
      where: "在庫",
    });
  });

  it.each([
    ["add", "wrong", "規約を直す"],
    ["add", "absent", "規約を足す"],
  ] as const)("%s で規約が %s なら %s", (kind, ruleStatus, name) => {
    expect(kindWords(kind, { ruleStatus, strength: "none" }).name).toBe(name);
  });

  it("一段強くする案は、いまの形の言葉を説明に入れる", () => {
    expect(kindWords("strengthen", { ruleStatus: "absent", strength: "review" }).description).toBe(
      "反映した後にも同じことが起きたので、いまの形 (レビューの観点) より強い形にします",
    );
  });

  it("ファイルの変わり方は、0 の側の行数を書かない", () => {
    const line = (kind: "add" | "del") => ({ kind, oldNo: null, newNo: null, text: "" });
    expect(
      fileChange({
        path: "a.md",
        status: "added",
        binary: false,
        hunks: [
          { oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: [line("add"), line("add")] },
        ],
      }),
    ).toBe("新しいファイル、追加 2 行");
  });
});

describe("題の下の文と気を付ける点", () => {
  it("作り直しを送った後は、操作の節を出さずに作り直し中の文を出す", () => {
    expect(headline(detail, true)).toEqual({
      text: "作り直しています。できると一覧に出ます",
      tone: "doing",
      operations: false,
    });
  });

  it("反映済みは、反映したコミットの先頭 7 字を出す", () => {
    expect(headline({ ...detail, state: "applied", appliedCommit: "1234567890" }, false).text).toBe(
      "反映しました (コミット 1234567)",
    );
  });

  it("反映の失敗・戻す案・検証を緩める印を、決めた順に並べる", () => {
    expect(
      cautions({
        ...detail,
        kind: "revert",
        error: "反映できませんでした: push を拒まれました",
        loosensVerification: true,
        justification: "60 日で 0 件",
        reverts: { id: "r", title: "索引を足す" },
      }),
    ).toEqual([
      { title: "反映に失敗しました", text: "push を拒まれました" },
      {
        title: "反映を戻す案です",
        text: "「索引を足す」の反映を戻します。反映の後に、次の指標が悪くなりました。",
        extra: "- 設計の差し戻しの割合: 10% → 30%",
      },
      {
        title: "検証を緩める変更を含みます",
        text: "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。",
        extra: "AI が示した根拠: 60 日で 0 件",
      },
    ]);
  });

  it("反映済みで注意が残っていれば、手元の clone が古いことを出す", () => {
    expect(cautions({ ...detail, state: "applied", error: "手元の clone が古い" })).toEqual([
      { title: "手元の clone が古いままです", text: "手元の clone が古い" },
    ]);
  });
});

describe("sukuna 自身を直す案と基準を直す案の言葉", () => {
  it("sukuna 自身は、詳細に issue を作るプロジェクトを出す", () => {
    expect(targetNames("sukuna", null, "sukuna")).toEqual({
      full: "sukuna 自身",
      short: "sukuna 自身",
      where: "sukuna に issue を作る",
    });
  });

  it.each([
    ["add", null, "sukuna の issue を作る"],
    ["strengthen", null, "sukuna をもう一度直す"],
    ["criteria", "consolidate", "「教訓をまとめる」の基準を直す"],
  ] as const)("直す先が sukuna の %s (段 %s) は「%s」", (kind, stage, name) => {
    expect(kindWords(kind, null, { target: "sukuna", stage }).name).toBe(name);
  });

  it("基準を直す案の説明には、段の名前を入れる", () => {
    expect(kindWords("criteria", null, { target: "sukuna", stage: "extract" }).description).toBe(
      "開発者の却下と作り直し、AI の除外から、「教訓を拾う」のずれをまとめました。反映すると、基準を直す sukuna の issue ができます",
    );
  });

  it("issue の下書きの改善案は、作った issue の番号を題の下に出す", () => {
    expect(
      headline(
        {
          ...issueDetail,
          state: "applied",
          createdIssue: { id: "I", projectId: "s", number: 362 },
        },
        false,
      ).text,
    ).toBe("issue #362 を作りました。精査から自動で進みます");
  });

  it.each([[{ kind: "criteria" }, "却下しました。使った判断の記録は次の案に使いません"]] as const)(
    "却下の文は %o なら「%s」",
    (patch, text) => {
      expect(headline({ ...detail, ...patch, state: "rejected" }, false).text).toBe(text);
    },
  );

  it("issue の下書きの改善案の反映の確認と操作の下の文は、issue を作る先を出す", () => {
    expect([confirmText(issueDetail), operationNote(issueDetail), operationNote(detail)]).toEqual([
      "sukuna に issue「題」を作りますか? issue は精査待ちで作ります。",
      "反映すると、sukuna に精査待ちの issue を作ります。",
      "反映すると、owner/harness の main ブランチへ直接 commit・push します。PR は作りません。",
    ]);
  });

  it.each([
    ["revert", { target: "書かなくても却下できる。書いた理由は改善案に残る", allowEmpty: true }],
  ] as const)("%s の改善案の却下の入力欄は %o", (kind, expected) => {
    expect(rejectInput(kind)).toEqual(expected);
  });

  it.each([
    [{ kind: "rejected", category: null }, "却下"],
    [{ kind: "regenerated", category: null }, "作り直し"],
    [{ kind: "excluded", category: "sukuna_cause" }, "AI: 原因は sukuna にある"],
  ] as const)("判断の記録の %o は「%s」", (judgment, label) => {
    expect(judgmentLabel(judgment)).toBe(label);
  });
});

describe("まとめた反映の帯と確認の言葉", () => {
  const project = { id: "p", name: "在庫" };
  it("直す先ごとの件数、リポジトリと既定ブランチごとの件数、戻す案と検証を緩める案の件数を出す", () => {
    const entries: ImprovementItem[] = [
      { ...item, id: "a" },
      { ...item, id: "b", kind: "revert" },
      {
        ...item,
        id: "c",
        target: "project",
        project,
        repository: "在庫",
        loosensVerification: true,
      },
      { ...item, id: "d", loosensVerification: true },
      { ...item, id: "e", target: "personal", repository: "~/dotfiles", defaultBranch: "trunk" },
    ];
    expect(batchWords(entries)).toEqual({
      heading: "5 件をチェックしています",
      targets: "AI の開発手順 3 件、在庫 の設計書・規約 1 件、あなたの共通の指示 1 件",
      apply: "チェックした 5 件を反映する",
      question: "チェックした 5 件を commit・push しますか? 取り消せません。",
      repositories: [
        "owner/harness の main ブランチへ 3 件",
        "在庫 の main ブランチへ 1 件",
        "~/dotfiles の trunk ブランチへ 1 件",
      ],
      reverts: "反映を戻す案が 1 件あります",
      loosens: "検証を緩める変更を含む案が 2 件あります",
    });
  });

  it("戻す案と検証を緩める案が無ければ、その行を出さない", () => {
    expect(batchWords([item])).toEqual({
      heading: "1 件をチェックしています",
      targets: "AI の開発手順 1 件",
      apply: "チェックした 1 件を反映する",
      question: "チェックした 1 件を commit・push しますか? 取り消せません。",
      repositories: ["owner/harness の main ブランチへ 1 件"],
      reverts: null,
      loosens: null,
    });
  });
});
