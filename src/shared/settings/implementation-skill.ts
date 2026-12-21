import { z } from "zod";

export const implementationSkillKey = "implementation_skill";
export const implementationSkillMaxLength = 200;
export const invalidImplementationSkillMessage =
  "実装スキルには空白を含まない 1〜200 文字で指定してください。";

export function validSkillName(name: string): boolean {
  return (
    name !== "" &&
    !/\s/.test(name) &&
    name.trim() === name &&
    Array.from(name).length <= implementationSkillMaxLength
  );
}

export function normalizeImplementationSkill(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  return validSkillName(trimmed) ? trimmed : null;
}

export function readImplementationSkill(value: unknown): string | null {
  return typeof value === "string" ? normalizeImplementationSkill(value) : null;
}

export const implementationSkillInputSchema = z.strictObject({
  skill: z.string().nullable(),
});

export type ImplementationSkillInput = z.infer<typeof implementationSkillInputSchema>;

export type ImplementationSkillValidation =
  | { ok: true; skill: string | null }
  | { ok: false; message: string };

export function parseImplementationSkillInput(value: unknown): ImplementationSkillValidation {
  const parsed = implementationSkillInputSchema.safeParse(value);
  if (!parsed.success) return { ok: false, message: invalidImplementationSkillMessage };
  if (parsed.data.skill === null) return { ok: true, skill: null };
  const trimmed = parsed.data.skill.trim();
  if (trimmed === "") return { ok: true, skill: null };
  if (!validSkillName(trimmed)) return { ok: false, message: invalidImplementationSkillMessage };
  return { ok: true, skill: trimmed };
}

export const implementationSkillResponseSchema = z.object({
  implementationSkill: z.string().nullable(),
});

export type ImplementationSkillResponse = z.infer<typeof implementationSkillResponseSchema>;
