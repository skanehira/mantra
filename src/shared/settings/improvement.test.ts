import { fc, it as property } from "@fast-check/vitest";
import { describe, expect, it } from "vite-plus/test";
import {
  improvementRepositorySource,
  improvementView,
  readImprovementRepository,
} from "./improvement";

describe("個人の指示のリポジトリの値", () => {
  it.each([
    ["https の URL", "https://example.com/me/harness.git", "https://example.com/me/harness.git"],
    ["ssh の URL", "ssh://git@example.com/me/harness.git", "ssh://git@example.com/me/harness.git"],
    ["scp の形の URL", "git@github.com:me/harness.git", "git@github.com:me/harness.git"],
    ["~/ で始まる絶対パス", "~/dev/harness", "/home/me/dev/harness"],
  ])("%s は書いたまま保存し、取得に使う場所へ直す", (_label, value, source) => {
    expect(readImprovementRepository(value)).toEqual({ ok: true, value });
    expect(improvementRepositorySource(value, "/home/me")).toBe(source);
  });

  it("null は設定を外す", () => {
    expect(readImprovementRepository(null)).toEqual({ ok: true, value: null });
  });

  it.each([
    ["repo に / を含む", "me/harness/extra"],
    ["repo に使えない文字を含む", "me/har ness"],
    ["~ だけで始まるパス", "~harness"],
    ["https の後ろが空", "https://"],
    ["git@ にパスが無い", "git@github.com:"],
    ["http の URL", "http://example.com/harness.git"],
  ])("%s は保存しない", (_label, value) => {
    expect(readImprovementRepository(value)).toEqual({ ok: false });
  });

  it("500 字までは保存し、501 字は保存しない", () => {
    const path = (length: number) => `/${"あ".repeat(length - 1)}`;
    expect(readImprovementRepository(path(500))).toEqual({ ok: true, value: path(500) });
    expect(readImprovementRepository(path(501))).toEqual({ ok: false });
  });
});

const owner = fc.stringMatching(/^[A-Za-z0-9-]{1,20}$/);
const repo = fc.stringMatching(/^[A-Za-z0-9._-]{1,20}$/);
const space = fc.stringMatching(/^[ \t\n]{0,3}$/);

property.prop([owner, repo, space, space])(
  "前後に空白のある owner/repo は、空白を除いて保存し GitHub の URL から取得する",
  (name, repository, before, after) => {
    const value = `${name}/${repository}`;
    expect(readImprovementRepository(`${before}${value}${after}`)).toEqual({ ok: true, value });
    expect(improvementRepositorySource(value, "/home/me")).toBe(`https://github.com/${value}.git`);
  },
);

it("進み具合を足す前に保存した回の状態は、進み具合を null として読み、ほかの項目を保つ", () => {
  const saved = {
    lastStartedAt: 10,
    lastFinishedAt: 20,
    lastKind: "daily",
    lastFullStartedAt: 10,
    running: false,
    lastError: "失敗",
  };
  expect(improvementView(new Map([["improvement_state", saved]])).state).toEqual({
    ...saved,
    progress: null,
    criteriaCheckedAt: null,
    retry: null,
  });
});

it("やり直しの対象を足す前に保存した回の状態は、やり直しの対象を null として読み、やり直しの回の種類を読む", () => {
  const saved = {
    lastStartedAt: 10,
    lastFinishedAt: 20,
    lastKind: "retry",
    lastFullStartedAt: 5,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
  };
  expect(improvementView(new Map([["improvement_state", saved]])).state).toEqual({
    ...saved,
    retry: null,
  });
  expect(
    improvementView(
      new Map([["improvement_state", { ...saved, retry: { candidates: 2, lessons: 3 } }]]),
    ).state.retry,
  ).toEqual({ candidates: 2, lessons: 3 });
});
