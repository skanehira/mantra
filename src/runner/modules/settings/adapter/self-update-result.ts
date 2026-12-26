import { createUpdateResultFile } from "../../../../shared/settings/update-result-file";
import type { UpdateResultStore } from "../domain/self-update-ports";

export type { UpdateResultStore };

export function createUpdateResultStore(
  stateDirectory: string,
  warning: (error: unknown) => void = () => {},
): UpdateResultStore {
  return createUpdateResultFile(stateDirectory, warning);
}
