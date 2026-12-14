export const titleMaxLength = 100;

export type TitleValidation = { ok: true; title: string } | { ok: false; message: string };

const lineBreakOrControl = /[\p{Cc}\u2028\u2029]/u;

export function validateTitle(input: string): TitleValidation {
  const title = input.trim();
  if (title === "") return { ok: false, message: "題名を入力してください。" };
  if (Array.from(title).length > titleMaxLength)
    return { ok: false, message: "題名は 100 文字までです。" };
  if (lineBreakOrControl.test(title))
    return { ok: false, message: "題名は 1 行で入力してください。" };
  return { ok: true, title };
}
