export const WORKTREE_NAME_RULE =
  "名前は 1〜60 字の英数字・.・_・- で、先頭を英数字にしてください。.lock で終わる名前、main、mantra、sukuna は使えません";

export function validWorktreeName(name: string): boolean {
  return (
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/.test(name) &&
    !name.endsWith(".lock") &&
    name !== "main" &&
    name !== "mantra" &&
    name !== "sukuna"
  );
}

export { defaultWorktreeName } from "../../../../shared/workspace/worktree-creation";
