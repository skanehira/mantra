import { describe, expect, it } from "vite-plus/test";
import {
  invalidImplementationSkillMessage,
  readImplementationSkill,
  parseImplementationSkillInput,
  validSkillName,
} from "./implementation-skill";

describe("実装スキル名の形", () => {
  it("前後の空白を除いて 1〜200 文字 (コードポイント) で、空白を含まない名前だけを受け付ける", () => {
    expect(validSkillName("dev-impl")).toBe(true);
    expect(validSkillName("harness:api-build")).toBe(true);
    expect(validSkillName("😀".repeat(200))).toBe(true);
    expect(validSkillName("😀".repeat(201))).toBe(false);
    expect(validSkillName("")).toBe(false);
    expect(validSkillName("dev impl")).toBe(false);
    expect(validSkillName("dev　impl")).toBe(false);
    expect(validSkillName(" dev-impl")).toBe(false);
  });

  it("保存済みの値を読むときは、文字列でないか形に合わなければ未設定として読む", () => {
    expect(readImplementationSkill("dev-impl")).toBe("dev-impl");
    expect(readImplementationSkill("  dev-impl  ")).toBe("dev-impl");
    expect(readImplementationSkill("dev impl")).toBeNull();
    expect(readImplementationSkill("")).toBeNull();
    expect(readImplementationSkill("   ")).toBeNull();
    expect(readImplementationSkill(123)).toBeNull();
    expect(readImplementationSkill(null)).toBeNull();
    expect(readImplementationSkill(undefined)).toBeNull();
    expect(readImplementationSkill({ skill: "dev-impl" })).toBeNull();
    expect(readImplementationSkill("😀".repeat(201))).toBeNull();
  });
});

describe("PUT /api/settings/implementation-skill の入力", () => {
  it("文字列は前後の空白を除き、空なら null にする", () => {
    expect(parseImplementationSkillInput({ skill: " dev-impl " })).toEqual({
      ok: true,
      skill: "dev-impl",
    });
    expect(parseImplementationSkillInput({ skill: "" })).toEqual({ ok: true, skill: null });
    expect(parseImplementationSkillInput({ skill: "   " })).toEqual({ ok: true, skill: null });
    expect(parseImplementationSkillInput({ skill: null })).toEqual({ ok: true, skill: null });
  });

  it.each([
    ["空白を含む名前", { skill: "dev impl" }],
    ["全角の空白を含む名前", { skill: "dev　impl" }],
    ["200 文字を超える名前", { skill: "a".repeat(201) }],
    ["余分なキー", { skill: "dev-impl", extra: true }],
    ["skill が無い", {}],
    ["skill が文字列でも null でもない", { skill: 1 }],
    ["skill が配列", { skill: ["dev-impl"] }],
    ["本文がオブジェクトでない", "dev-impl"],
  ])("%sは断る", (_name, input) => {
    expect(parseImplementationSkillInput(input)).toEqual({
      ok: false,
      message: invalidImplementationSkillMessage,
    });
  });
});
