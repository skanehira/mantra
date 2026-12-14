import type { Result } from "neverthrow";
import type { RecapResponse } from "../../../../shared/recap/api";
import type { RecapError } from "../../../../shared/recap/ports";
export type { RecapError };
export type SavedRead = { advancedThreadOf: string | null };
export type DismissOutcome = "dismissed" | "unchanged" | "choice" | "missing";
export interface RecapRepository {
  recap(id: string): Result<RecapResponse | undefined, RecapError>;
  saveRead(
    id: string,
    input: { readSeq?: number; position?: number },
  ): Result<SavedRead | undefined, RecapError>;
  dismissQuestion(id: string, questionId: string): Result<DismissOutcome, RecapError>;
}
export type RecapDependencies = {
  repository: RecapRepository;
  changed(id: string): void;
  threadsChanged(parentId: string): void;
};
