import { z } from "zod";
const seq = z.number().int().nonnegative();
export const saveReadSchema = z.strictObject({ readSeq: seq.optional(), position: seq.optional() });
export type SaveReadInput = z.infer<typeof saveReadSchema>;
