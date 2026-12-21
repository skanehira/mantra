import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  parseImplementationSkillInput,
  readImplementationSkill,
  validSkillName,
} from "./implementation-skill";

const text = fc
  .array(fc.constantFrom("a", "Z", "-", ":", ".", "/", " ", "　", "\t", "😀", "決"), {
    maxLength: 230,
  })
  .map((items) => items.join(""));

test.prop([text])(
  "受け付けた実装スキルは前後の空白を除いて形に合い、そのまま読み戻すと同じ値になる",
  (input) => {
    const parsed = parseImplementationSkillInput({ skill: input });
    if (!parsed.ok) {
      expect(validSkillName(input.trim())).toBe(false);
      return;
    }
    if (parsed.skill === null) {
      expect(input.trim()).toBe("");
      return;
    }
    expect(validSkillName(parsed.skill)).toBe(true);
    expect(parsed.skill).toBe(input.trim());
    expect(readImplementationSkill(parsed.skill)).toBe(parsed.skill);
  },
);

test.prop([text])("形に合わない名前は保存済みの値としても読み出さない", (input) => {
  if (validSkillName(input.trim())) return;
  expect(readImplementationSkill(input)).toBeNull();
  expect(parseImplementationSkillInput({ skill: input }).ok).toBe(input.trim() === "");
});
