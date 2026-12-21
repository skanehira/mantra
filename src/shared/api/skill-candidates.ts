import { z } from "zod";

export const skillCandidateSources = ["harness", "project", "global"] as const;
export const skillCandidateSourceSchema = z.enum(skillCandidateSources);
export type SkillCandidateSource = (typeof skillCandidateSources)[number];

export const skillCandidateSchema = z.object({
  name: z.string(),
  sources: z.array(skillCandidateSourceSchema),
});
export type SkillCandidate = z.infer<typeof skillCandidateSchema>;

export const skillCandidatesSchema = z.object({
  skills: z.array(skillCandidateSchema),
  truncated: z.boolean(),
});
export type SkillCandidates = z.infer<typeof skillCandidatesSchema>;
