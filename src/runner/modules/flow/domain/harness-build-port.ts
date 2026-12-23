import type { Result } from "neverthrow";

export type HarnessBuildError = { message: string };

export interface HarnessBuild {
  build(workspace: string): Promise<Result<void, HarnessBuildError>>;
}
