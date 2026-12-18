import { describe, expect, it } from "vite-plus/test";
import type { ImprovementDetail, ImprovementItem } from "../../shared/api/improvements";
import {
  batchWords,
  cardStatus,
  cautions,
  confirmText,
  fileChange,
  headline,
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
  evidenceCount: 2,
  loosensVerification: false,
  state: "open",
  error: null,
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

  it("反映の失敗と検証を緩める印を、決めた順に並べる", () => {
    expect(
      cautions({
        ...detail,
        error: "反映できませんでした: push を拒まれました",
        loosensVerification: true,
        justification: "60 日で 0 件",
      }),
    ).toEqual([
      { title: "反映に失敗しました", text: "push を拒まれました" },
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

  it("反映の確認と操作の下の文は、リポジトリと既定ブランチを出す", () => {
    expect([confirmText(detail), operationNote(detail)]).toEqual([
      "owner/harness の main ブランチへ「題」を commit・push しますか? 取り消せません。",
      "反映すると、owner/harness の main ブランチへ直接 commit・push します。PR は作りません。",
    ]);
  });

  it("却下の入力欄は理由を書くことを求める", () => {
    expect(rejectInput).toEqual({
      target: "書いた理由は改善案に残り、AI が教訓の拾い方と改善案の作り方を直すのに使う",
      allowEmpty: false,
    });
  });
});

describe("まとめた反映の帯と確認の言葉", () => {
  const project = { id: "p", name: "在庫" };
  it("直す先ごとの件数、リポジトリと既定ブランチごとの件数、検証を緩める案の件数を出す", () => {
    const entries: ImprovementItem[] = [
      { ...item, id: "a" },
      { ...item, id: "b" },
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
      loosens: "検証を緩める変更を含む案が 2 件あります",
    });
  });

  it("検証を緩める案が無ければ、その行を出さない", () => {
    expect(batchWords([item])).toEqual({
      heading: "1 件をチェックしています",
      targets: "AI の開発手順 1 件",
      apply: "チェックした 1 件を反映する",
      question: "チェックした 1 件を commit・push しますか? 取り消せません。",
      repositories: ["owner/harness の main ブランチへ 1 件"],
      loosens: null,
    });
  });
});
