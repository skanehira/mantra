import type { Result } from "neverthrow";
import type { RecapError } from "../../../../shared/recap/ports";
export type { RecapError };
export type SavedRead = { advanced: boolean; advancedThreadOf: string | null };
export interface RecapRepository {
  saveRead(
    id: string,
    input: { readSeq?: number; position?: number },
  ): Result<SavedRead | undefined, RecapError>;
}
export type RecapDependencies = {
  repository: RecapRepository;
  changed(id: string): void;
  threadsChanged(parentId: string): void;
};
