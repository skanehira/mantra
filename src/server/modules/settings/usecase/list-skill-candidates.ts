import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type {
  SkillCandidates,
  SkillCandidateSource,
} from "../../../../shared/api/skill-candidates";
import { mergeSkillCandidates } from "../domain/skill-candidates";
import type { SettingsDependencies } from "../domain/ports";

export type SkillCandidatesError = { code: "not_found"; message: string };

export const skillCandidatesProjectNotFound =
  "プロジェクトが見つかりません。一覧から選び直してください。";

export function projectSkillLocations(projectPath: string): string[] {
  return [join(projectPath, ".claude", "skills"), join(projectPath, ".agents", "skills")];
}

export function globalSkillLocations(deps: {
  home: string;
  claudeConfigDir: string | null;
  codexHome: string | null;
}): string[] {
  return [
    join(deps.claudeConfigDir ?? join(deps.home, ".claude"), "skills"),
    join(deps.home, ".agents", "skills"),
    join(deps.codexHome ?? join(deps.home, ".codex"), "skills"),
  ];
}

export async function listSkillCandidates(
  projectId: string | undefined,
  deps: Pick<
    SettingsDependencies,
    "projectPath" | "skillFiles" | "home" | "appRepository" | "claudeConfigDir" | "codexHome"
  >,
): Promise<Result<SkillCandidates, SkillCandidatesError>> {
  let projectPath: string | null = null;
  if (projectId !== undefined) {
    projectPath = deps.projectPath(projectId);
    if (projectPath === null)
      return err({ code: "not_found", message: skillCandidatesProjectNotFound });
  }
  const harnessPaths = deps.appRepository ? [join(deps.appRepository, "harness", "skills")] : [];
  const locations: { source: SkillCandidateSource; path: string }[] = [
    ...harnessPaths.map((path) => ({ source: "harness" as const, path })),
    ...(projectPath === null
      ? []
      : projectSkillLocations(projectPath).map((path) => ({ source: "project" as const, path }))),
    ...globalSkillLocations({
      home: deps.home(),
      claudeConfigDir: deps.claudeConfigDir,
      codexHome: deps.codexHome,
    }).map((path) => ({ source: "global" as const, path })),
  ];
  const reads = await Promise.all(
    locations.map(async ({ source, path }) => {
      const read = await deps.skillFiles.readLocation(path);
      return read === null ? null : { source, ...read };
    }),
  );
  return ok(mergeSkillCandidates(reads.filter((read) => read !== null)));
}
