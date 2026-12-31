import { err, ok } from "neverthrow";
import type { SaveReadInput } from "../../../../shared/recap/api";
import type { RecapDependencies } from "../domain/ports";
import { notFound } from "./context";
export function saveRead(id: string, input: SaveReadInput, deps: RecapDependencies) {
  return deps.repository.saveRead(id, input).andThen((saved) => {
    if (!saved) return err(notFound);
    if (saved.advanced) {
      if (saved.advancedThreadOf !== null) deps.threadsChanged(saved.advancedThreadOf);
      else deps.changed(id);
    }
    return ok(undefined);
  });
}
