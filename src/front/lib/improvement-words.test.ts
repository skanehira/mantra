import { describe, expect, it } from "vite-plus/test";
import {
  canOperateItem,
  failureText,
  fileChange,
  kindWords,
  itemStateWords,
  rangeText,
  targetWords,
} from "./improvement-words";

describe("直す先と変え方の言葉", () => {
  it("直す先ごとに、画面に出す名前とリポジトリを返す", () => {
    const base = {
      source: "lessons" as const,
      repository: "owner/harness",
      project: null,
    };
    expect(targetWords({ ...base, target: "harness" })).toEqual({
      full: "AI の開発手順",
      short: "AI の開発手順",
      where: "ハーネス: owner/harness",
      note: "ハーネス: owner/harness",
    });
    expect(targetWords({ ...base, target: "personal" }).full).toBe("あなたの共通の指示");
    expect(
      targetWords({
        ...base,
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
      }),
    ).toEqual({
      full: "プロジェクト 在庫 の設計書・規約",
      short: "在庫 の設計書・規約",
      where: "在庫",
      note: "在庫",
    });
    expect(targetWords({ ...base, source: "criteria", target: "app" })).toEqual({
      full: "改善案を作る基準",
      short: "改善案を作る基準",
      where: "このアプリの docs/improvement-criteria.md",
      note: "このアプリの docs/improvement-criteria.md",
    });
  });

  it.each([
    ["add", "wrong", "規約を直す"],
    ["add", "absent", "規約を足す"],
    ["enforce", "not_followed", "規約を守られる形にする"],
    ["praise", "none", "認められた進め方を書く"],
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

  it("変更の単位の状態と操作できるかは、状態と返信中かの組で決まる", () => {
    expect(itemStateWords("open")).toEqual({ text: "レビュー待ち", tone: "muted" });
    expect(itemStateWords("adopted")).toEqual({ text: "採用済み", tone: "done" });
    expect(itemStateWords("applying")).toEqual({ text: "反映しています", tone: "doing-strong" });
    expect(canOperateItem({ state: "open", replying: false })).toBe(true);
    expect(canOperateItem({ state: "adopted", replying: false })).toBe(true);
    expect(canOperateItem({ state: "open", replying: true })).toBe(false);
    expect(canOperateItem({ state: "applying", replying: false })).toBe(false);
    expect(canOperateItem({ state: "rejected", replying: false })).toBe(false);
  });

  it("行範囲と失敗の文を組み立てる", () => {
    expect(rangeText({ start: 58, end: 59 })).toBe("行 58〜59");
    expect(rangeText({ start: 58, end: 58 })).toBe("行 58");
    expect(
      failureText({
        repository: "owner/harness",
        path: "a.md",
        range: { start: 1, end: 2 },
        itemId: "i",
        reason: "push を拒まれました",
      }),
    ).toBe("push を拒まれました — owner/harness の a.md — 行 1〜2");
  });
});
