import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const hooks = String.raw`
_sukuna_begin() {
  typeset -g _sukuna_active=1
  builtin printf '\033]133;C\007'
}
_sukuna_status() { return "$1" }
_sukuna_install() {
  preexec_functions+=(_sukuna_begin)
  precmd_functions=("${"$"}{precmd_functions[@]:#_sukuna_install}")
  if (( ${"$"}{+functions[precmd]} )); then
    functions -c precmd _sukuna_precmd
  fi
  precmd() {
    local _sukuna_code=$?
    if [[ -n ${"$"}{_sukuna_active-} ]]; then
      unset _sukuna_active
      builtin printf '\033]133;D;%d\007' "$_sukuna_code"
    fi
    if (( ${"$"}{+functions[_sukuna_precmd]} )); then
      _sukuna_status "$_sukuna_code" && :
      _sukuna_precmd "$@"
    fi
  }
}
unsetopt prompt_sp
precmd_functions+=(_sukuna_install)
`;

function quoted(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function prepareZsh(env: NodeJS.ProcessEnv, dir: string) {
  const restore =
    env.ZDOTDIR === undefined ? "unset ZDOTDIR" : "export ZDOTDIR=" + quoted(env.ZDOTDIR);
  for (const file of [".zshenv", ".zprofile", ".zshrc", ".zlogin"]) {
    const before =
      file === ".zshenv"
        ? restore
        : `if (( _sukuna_set )); then ZDOTDIR=$_sukuna_dir; else unset ZDOTDIR; fi
unset _sukuna_set _sukuna_dir`;
    writeFileSync(
      join(dir, file),
      `${before}
if [[ -r "${"$"}{ZDOTDIR-$HOME}/${file}" ]]; then
  builtin source "${"$"}{ZDOTDIR-$HOME}/${file}"
fi
if [[ -o rcs && ${quoted(file)} != .zlogin ]]; then
  _sukuna_set=${"$"}{+ZDOTDIR}
  _sukuna_dir=${"$"}{ZDOTDIR-}
  ZDOTDIR=${quoted(dir)}
else
${hooks}
fi
`,
      { mode: 0o600 },
    );
  }
  env.ZDOTDIR = dir;
}

export function preparePromptShell(env: NodeJS.ProcessEnv, shell: string) {
  const dir = mkdtempSync(join(tmpdir(), "sukuna-prompt-"));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    if (basename(shell) === "zsh") prepareZsh(env, dir);
    const marker = join(dir, "started");
    let exited: boolean | undefined;
    return {
      marker,
      async spawned() {
        while (exited === undefined && !existsSync(marker)) await sleep(15);
        return exited ?? true;
      },
      cleanup() {
        exited = existsSync(marker);
        remove();
      },
    };
  } catch (error) {
    remove();
    throw error;
  }
}
