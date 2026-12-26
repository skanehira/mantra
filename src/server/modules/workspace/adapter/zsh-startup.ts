import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function quoted(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export type ZshCompletionStartup = {
  dir: string;
  initPath: string;
  startedPath: string;
  requestPath: string;
  resultPath(id: string): string;
  cleanup(): void;
};

function initScript(dir: string, startedPath: string, requestPath: string): string {
  return `_mantra_dir=${quoted(dir)}
_mantra_started=${quoted(startedPath)}
_mantra_request=${quoted(requestPath)}

if (( ! $+functions[_main_complete] )); then
  autoload -Uz compinit
  compinit -i -d "$_mantra_dir/zcompdump"
fi

_mantra_write_gone() {
  local _mantra_id=$1
  local _mantra_out="$_mantra_dir/result-$_mantra_id"
  local _mantra_tmp="$_mantra_out.tmp"
  {
    print -r -- "$_mantra_id"
    print -r -- "gone"
    print -r -- "done"
  } > "$_mantra_tmp"
  command mv -f -- "$_mantra_tmp" "$_mantra_out"
}

_mantra_complete_func() {
  local _mantra_id _mantra_cwd _mantra_text
  { IFS= read -r _mantra_id; IFS= read -r _mantra_cwd; IFS= read -r _mantra_text } < "$_mantra_request" || return 1
  local -a _mantra_captured
  compadd() {
    local -a _mantra_args=("$@")
    local -A _mantra_opts
    if ! zparseopts -E -D -A _mantra_opts a b c C d e f F: k l n q Q r: R: s: S: p: P: i: I: W: J: V: X: x: M: m: E: o:: 1 2 U D: O: A: 2>/dev/null; then
      builtin compadd "\${_mantra_args[@]}"
      return
    fi
    if (( \${+_mantra_opts[-D]} || \${+_mantra_opts[-O]} || \${+_mantra_opts[-A]} )); then
      builtin compadd "\${_mantra_args[@]}"
      return
    fi
    local -a _mantra_matches
    builtin compadd -O _mantra_matches "\${_mantra_args[@]}"
    local _mantra_prefix="\${IPREFIX}\${_mantra_opts[-i]-}\${_mantra_opts[-P]-}\${_mantra_opts[-p]-}"
    local _mantra_suffix="\${_mantra_opts[-s]-}\${_mantra_opts[-S]-}\${_mantra_opts[-I]-}"
    local _mantra_file=0
    (( \${+_mantra_opts[-f]} )) && _mantra_file=1
    local _mantra_m
    for _mantra_m in "\${_mantra_matches[@]}"; do
      local _mantra_full="\${_mantra_prefix}\${_mantra_m}\${_mantra_suffix}"
      local _mantra_kind="f"
      if (( _mantra_file )); then
        local _mantra_check="$_mantra_full"
        if [[ $_mantra_check == '~/'* ]]; then
          _mantra_check="$HOME/\${_mantra_check#??}"
        fi
        if [[ -d "$_mantra_check" ]]; then
          _mantra_kind="d"
          if [[ "$_mantra_full" != */ ]]; then
            _mantra_full="\${_mantra_full}/"
          fi
        fi
      fi
      _mantra_captured+=("\${_mantra_kind}"$'\\t'"\${_mantra_full}")
    done
    builtin compadd "\${_mantra_args[@]}"
  }
  compstate[list]=''
  compstate[insert]=''
  _main_complete
  local _mantra_rc=$?
  unfunction compadd
  local _mantra_out="$_mantra_dir/result-$_mantra_id"
  local _mantra_tmp="$_mantra_out.tmp"
  {
    print -r -- "$_mantra_id"
    local _mantra_line
    for _mantra_line in "\${_mantra_captured[@]}"; do
      print -r -- "$_mantra_line"
    done
    print -r -- "done"
  } > "$_mantra_tmp"
  command mv -f -- "$_mantra_tmp" "$_mantra_out"
  return $_mantra_rc
}

_mantra_trigger() {
  local _mantra_id _mantra_cwd _mantra_text
  { IFS= read -r _mantra_id; IFS= read -r _mantra_cwd; IFS= read -r _mantra_text } < "$_mantra_request" || return 1
  if ! builtin cd -q -- "$_mantra_cwd" 2>/dev/null; then
    _mantra_write_gone "$_mantra_id"
    return 0
  fi
  BUFFER=$_mantra_text
  CURSOR=\${#BUFFER}
  zle _mantra_complete
}

zle -C _mantra_complete .complete-word _mantra_complete_func
zle -N _mantra_trigger _mantra_trigger
bindkey -M emacs '^X^_' _mantra_trigger 2>/dev/null
bindkey -M viins '^X^_' _mantra_trigger 2>/dev/null
print -r -- 1 > "$_mantra_started"
`;
}

export function prepareZshCompletion(env: NodeJS.ProcessEnv): ZshCompletionStartup {
  const dir = mkdtempSync(join(tmpdir(), "mantra-shell-completion-"));
  const startedPath = join(dir, "started");
  const requestPath = join(dir, "request");
  const restore =
    env.ZDOTDIR === undefined ? "unset ZDOTDIR" : `export ZDOTDIR=${quoted(env.ZDOTDIR)}`;
  try {
    writeFileSync(
      join(dir, ".zshenv"),
      `${restore}
if [[ -r "\${ZDOTDIR-$HOME}/.zshenv" ]]; then
  builtin source "\${ZDOTDIR-$HOME}/.zshenv"
fi
skip_global_compinit=1
export ZDOTDIR=${quoted(dir)}
`,
      { mode: 0o600 },
    );
    for (const name of [".zprofile", ".zshrc", ".zlogin"])
      writeFileSync(join(dir, name), "", { mode: 0o600 });
    const initPath = join(dir, "init.zsh");
    writeFileSync(initPath, initScript(dir, startedPath, requestPath), { mode: 0o600 });
    return {
      dir,
      initPath,
      startedPath,
      requestPath,
      resultPath: (id) => join(dir, `result-${id}`),
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
