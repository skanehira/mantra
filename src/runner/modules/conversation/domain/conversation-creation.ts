import { createHash } from "node:crypto";
import { z } from "zod";

export const conversationTitleMax = 40;
export const conversationInstructionMax = 8_000;

export const createConversationInputSchema = z.strictObject({
  title: z.string(),
  instruction: z.string(),
});
export const createConversationInputShape = createConversationInputSchema.shape;

export type CreateConversationRequest = {
  title: string;
  instruction: string;
};

export type CreateConversationValidation =
  | { ok: true; request: CreateConversationRequest }
  | { ok: false; message: string };

const invalidInput =
  "create_conversation の引数は title と instruction の 2 つを指定してください。";
const invalidTitle = "title には空白だけでない 1〜40 文字の題名を指定してください。";
const invalidInstruction = "instruction には空白だけでない最初の指示を指定してください。";
const controlCharacters = /[\p{Cc}\p{Zl}\p{Zp}]/u;

function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function parseCreateConversationInput(value: unknown): CreateConversationValidation {
  const parsed = createConversationInputSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    const unknown = issues.find((issue) => issue.code === "unrecognized_keys");
    if (unknown && "keys" in unknown)
      return {
        ok: false,
        message: `指定できない引数が含まれています (${(unknown as { keys: string[] }).keys.join("、")})。create_conversation の引数は title と instruction だけです。`,
      };
    return { ok: false, message: invalidInput };
  }
  const title = parsed.data.title.trim();
  if (title === "") return { ok: false, message: invalidTitle };
  if (controlCharacters.test(title))
    return {
      ok: false,
      message: "title には改行や制御文字を含めないでください。1 行の題名に指定してください。",
    };
  const titleLength = codePointLength(title);
  if (titleLength > conversationTitleMax)
    return {
      ok: false,
      message: `title は ${conversationTitleMax} 文字以内にしてください (指定された題名は ${titleLength} 文字です)。短い題名に変更してください。`,
    };
  const instruction = parsed.data.instruction.trim();
  if (instruction === "") return { ok: false, message: invalidInstruction };
  const instructionLength = codePointLength(instruction);
  if (instructionLength > conversationInstructionMax)
    return {
      ok: false,
      message: `instruction は ${conversationInstructionMax.toLocaleString("en-US")} 文字以内にしてください (指定された指示は ${instructionLength} 文字です)。指示を分けるか、ファイルに書いて参照してください。`,
    };
  return { ok: true, request: { title, instruction } };
}

export function conversationCreationRequestHash(request: CreateConversationRequest): string {
  const ordered = { title: request.title, instruction: request.instruction };
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}
