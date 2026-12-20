import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  conversationCreationRequestHash,
  parseCreateConversationInput,
} from "./conversation-creation";

const text = (min: number, max: number, chars: string[]) =>
  fc
    .array(fc.constantFrom(...chars), { minLength: min, maxLength: max })
    .map((items) => items.join(""))
    .filter((value) => value.trim() !== "");

const title = text(1, 45, ["a", "決", "😀", "-", " ", "　", "B"]).filter(
  (value) => Array.from(value.trim()).length <= 40,
);
const instruction = text(1, 60, ["a", "決", "😀", "-", " ", "　", "B", "\n"]);

test.prop([title, instruction])(
  "受け付けた依頼は前後の空白を除いた題名と指示になり、照合値は前後の空白を変えても変わらない",
  (rawTitle, rawInstruction) => {
    const padded = ` 　${rawTitle}\n`.replace(/\n$/, "");
    const withSpaces = ` 　${rawInstruction} 　`;
    const parsed = parseCreateConversationInput({
      title: padded,
      instruction: withSpaces,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.request).toEqual({
      title: rawTitle.trim(),
      instruction: rawInstruction.trim(),
    });
    expect(parsed.request.title).not.toContain("\n");
    const hash = conversationCreationRequestHash(parsed.request);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(
      conversationCreationRequestHash({
        title: rawTitle.trim(),
        instruction: rawInstruction.trim(),
      }),
    );
    expect(hash).not.toBe(
      conversationCreationRequestHash({
        title: `${parsed.request.title}。`,
        instruction: parsed.request.instruction,
      }),
    );
    expect(hash).not.toBe(
      conversationCreationRequestHash({
        title: parsed.request.title,
        instruction: `${parsed.request.instruction}。`,
      }),
    );
  },
);
