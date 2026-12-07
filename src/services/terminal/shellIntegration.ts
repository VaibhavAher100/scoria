/**
 * Shell integration: makes PowerShell, bash and zsh emit OSC 133 / 633 marks,
 * so the command model (commandTracker.ts) sees each prompt and command.
 *
 * The scripts only add marks around the user's own prompt; they load the
 * user's profile or rc files first. Pure logic: the caller writes the files
 * and starts the shell.
 */

/**
 * PowerShell 5.1 and 7. Sent inline with -EncodedCommand, so no script file is
 * needed and a "Restricted" execution policy does not block it. The user's
 * profile has already run when this runs.
 */
export const POWERSHELL_SCRIPT = String.raw`
if (-not $Global:__ScoriaShellIntegration) {
  $Global:__ScoriaShellIntegration = $true
  $Global:__ScoriaOriginalPrompt = $function:prompt
  $Global:__ScoriaCommandRan = $false
  function Global:__ScoriaEscape([string]$Value) {
    $builder = [System.Text.StringBuilder]::new()
    foreach ($ch in $Value.ToCharArray()) {
      if ($ch -eq '\') { [void]$builder.Append('\\') }
      elseif ([int]$ch -lt 32 -or $ch -eq ';') { [void]$builder.Append(('\x{0:x2}' -f [int]$ch)) }
      else { [void]$builder.Append($ch) }
    }
    $builder.ToString()
  }
  function Global:prompt {
    $succeeded = $?
    # A profile with Set-StrictMode would make unset globals throw; this is function-scoped.
    Set-StrictMode -Off
    $exitCode = $Global:LASTEXITCODE
    $esc = [char]27
    $bel = [char]7
    $marks = ''
    if ($Global:__ScoriaCommandRan) {
      # A failed cmdlet leaves $LASTEXITCODE from an older native command; use it only if it changed.
      # shortcut: two native failures in a row with the same code report 1 the second time; clearing $LASTEXITCODE before each command would fix it but changes what scripts see.
      $code = if ($succeeded) { 0 } elseif ($exitCode -and $exitCode -ne $Global:__ScoriaCodeBefore) { $exitCode } else { 1 }
      $marks = "$esc]133;D;$code$bel"
    }
    $Global:__ScoriaCommandRan = $false
    # Give the user's prompt the real $? (an error indicator in the prompt reads it).
    if (-not $succeeded) { Write-Error 'failure' -ErrorAction Ignore }
    $text = & $Global:__ScoriaOriginalPrompt
    $Global:LASTEXITCODE = $exitCode
    "$marks$esc]133;A$bel$text$esc]133;B$bel"
  }
  if (Test-Path Function:\PSConsoleHostReadLine) {
    $Global:__ScoriaOriginalReadLine = $function:PSConsoleHostReadLine
    function Global:PSConsoleHostReadLine {
      Set-StrictMode -Off
      $line = & $Global:__ScoriaOriginalReadLine
      # An empty Enter runs nothing, so it gets no command marks.
      if ($line -and $line.Trim()) {
        $Global:__ScoriaCommandRan = $true
        $Global:__ScoriaCodeBefore = $Global:LASTEXITCODE
        [Console]::Write("$([char]27)]633;E;$(__ScoriaEscape $line)$([char]7)$([char]27)]133;C$([char]7)")
      }
      $line
    }
  }
}
`;

/**
 * bash, started with --init-file. That replaces ~/.bashrc, so the script
 * loads it first. An existing DEBUG trap is left alone (no OSC C then).
 */
export const BASH_SCRIPT = withShellBraces(String.raw`
if [ -r ~/.bashrc ]; then . ~/.bashrc; fi
# "@{name-}" forms keep "set -u" in ~/.bashrc from failing on unset names.
if [ -z "@{__scoria_si-}" ]; then
  __scoria_si=1
  __scoria_ran=0
  # The first PROMPT_COMMAND run comes next; no command ran before it.
  __scoria_in_prompt=1
  __scoria_precmd() {
    local code=$?
    __scoria_in_prompt=1
    if [ "$__scoria_ran" = 1 ]; then printf '\033]133;D;%s\007' "$code"; fi
    __scoria_ran=0
    return $code
  }
  __scoria_preexec() {
    # PROMPT_COMMAND itself (also after an empty Enter) and completion are not commands.
    if [ "$__scoria_in_prompt" = 1 ] || [ -n "@{COMP_LINE-}" ] || [ "$BASH_COMMAND" = "__scoria_precmd" ]; then return; fi
    if [ "$__scoria_ran" = 0 ]; then
      __scoria_ran=1
      printf '\033]133;C\007'
    fi
  }
  # Runs after the user's PROMPT_COMMAND, so a theme that rewrites PS1 there keeps the marks.
  __scoria_prompt_done() {
    case "$PS1" in
      *'133;A'*) ;;
      *) PS1='\[\033]133;A\007\]'"$PS1"'\[\033]133;B\007\]' ;;
    esac
    __scoria_in_prompt=0
  }
  if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
    PROMPT_COMMAND=(__scoria_precmd "@{PROMPT_COMMAND[@]}" __scoria_prompt_done)
  else
    # Newlines separate the parts, so a user PROMPT_COMMAND that ends in ";" stays valid.
    PROMPT_COMMAND=$'__scoria_precmd\n'"@{PROMPT_COMMAND-}"$'\n__scoria_prompt_done'
  fi
  # Passing "$_" keeps $_ for the user's next command.
  if [ -z "$(trap -p DEBUG)" ]; then trap '__scoria_preexec "$_"' DEBUG; fi
fi
`);

/** zsh, started with ZDOTDIR pointing at Scoria's folder. Restores the user's ZDOTDIR. */
export const ZSH_ZSHENV = String.raw`
__scoria_zdotdir="$ZDOTDIR"
ZDOTDIR="$SCORIA_USER_ZDOTDIR"
if [[ -z "$ZDOTDIR" ]]; then ZDOTDIR="$HOME"; fi
if [[ -r "$ZDOTDIR/.zshenv" ]]; then . "$ZDOTDIR/.zshenv"; fi
SCORIA_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$__scoria_zdotdir"
unset __scoria_zdotdir
`;

export const ZSH_ZSHRC = withShellBraces(String.raw`
__scoria_dir="$ZDOTDIR"
ZDOTDIR="$SCORIA_USER_ZDOTDIR"
if [[ -z "$ZDOTDIR" ]]; then ZDOTDIR="$HOME"; fi
unset SCORIA_USER_ZDOTDIR
# /etc/zshrc (macOS) sets HISTFILE from ZDOTDIR while it is Scoria's folder in the vault; move it back.
if [[ "@{HISTFILE-}" == "$__scoria_dir"/* ]]; then HISTFILE="$ZDOTDIR/.zsh_history"; fi
unset __scoria_dir
if [[ -r "$ZDOTDIR/.zshrc" ]]; then . "$ZDOTDIR/.zshrc"; fi
# "@{name-}" forms keep "setopt nounset" in the user's rc files from failing on unset names.
if [[ -z "@{__scoria_si-}" ]]; then
  __scoria_si=1
  __scoria_ran=0
  __scoria_precmd() {
    local code=$?
    if (( __scoria_ran )); then print -n "\e]133;D;$code\a"; fi
    __scoria_ran=0
    return $code
  }
  # Last precmd hook, so a theme that rewrites PS1 in its own hook keeps the marks.
  __scoria_prompt_wrap() {
    local code=$?
    if [[ "$PS1" != *'133;A'* ]]; then PS1=$'%{\e]133;A\a%}'"$PS1"$'%{\e]133;B\a%}'; fi
    return $code
  }
  __scoria_preexec() {
    __scoria_ran=1
    print -n "\e]133;C\a"
  }
  precmd_functions=(__scoria_precmd $precmd_functions __scoria_prompt_wrap)
  preexec_functions+=(__scoria_preexec)
fi
`);

/** Writes "${" in a String.raw script, where JavaScript would read it as interpolation. */
function withShellBraces(script: string): string {
  return script.replace(/@\{/g, '$' + '{');
}

type FsLike = Pick<typeof import('fs'), 'lstatSync' | 'existsSync' | 'readFileSync' | 'mkdirSync' | 'writeFileSync' | 'renameSync' | 'rmSync'>;
type PathLike = Pick<typeof import('path'), 'join' | 'dirname' | 'relative' | 'sep'>;

/**
 * Writes the script files under `folder`. Refuses (throws) when the folder or
 * any path part below it is a symbolic link, so a synced vault cannot redirect
 * the write to, for example, ~/.zshrc. Each write goes to a temporary file and
 * a rename, which replaces a link entry instead of following it.
 */
export function writeIntegrationFiles(fs: FsLike, path: PathLike, folder: string, files: Record<string, string>): void {
  const isLink = (target: string): boolean => {
    try {
      return fs.lstatSync(target).isSymbolicLink();
    } catch {
      return false;
    }
  };
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(folder, name);
    let current = folder;
    const parts = [folder, ...path.relative(folder, file).split(path.sep).map((part) => (current = path.join(current, part)))];
    const link = parts.find(isLink);
    if (link) {
      throw new Error(`Refusing to write shell integration through a symbolic link: ${link}`);
    }
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    // rmSync removes a planted link itself, never its target; 'wx' fails instead of following a new one.
    fs.rmSync(temporary, { force: true });
    fs.writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o644, flag: 'wx' });
    fs.renameSync(temporary, file);
  }
}

/** Encodes a script for `powershell -EncodedCommand` (UTF-16LE, base64). */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export interface ShellIntegrationLaunch {
  /** Shell arguments that replace the empty user arguments. */
  args?: string[];
  /** Extra environment variables. */
  env?: Record<string, string>;
  /** Files to write first: path relative to the integration folder, then content. */
  files?: Record<string, string>;
}

/**
 * The launch change for one shell, or `null` when Scoria leaves the launch as
 * it is: the setting is off, the user set their own shell arguments, or the
 * shell has no integration (cmd, Git Bash, WSL, tmux, custom).
 */
export function buildShellIntegrationLaunch(options: {
  enabled: boolean;
  shellType: string;
  platform: NodeJS.Platform;
  userArgs: readonly string[];
  /** Absolute folder for script files. Paths use the platform separator. */
  folder: string;
  userZdotdir: string | undefined;
}): ShellIntegrationLaunch | null {
  if (!options.enabled || options.userArgs.length > 0) {
    return null;
  }
  const isWindows = options.platform === 'win32';
  const separator = isWindows ? '\\' : '/';

  switch (options.shellType) {
    case 'powershell':
    case 'pwsh':
      // Off Windows the daemon maps "powershell" to $SHELL, which cannot take these arguments.
      if (options.shellType === 'powershell' && !isWindows) return null;
      return { args: ['-NoLogo', '-NoExit', '-EncodedCommand', encodePowerShellCommand(POWERSHELL_SCRIPT)] };
    case 'bash':
      // On Windows "bash" can be WSL bash, which cannot read a Windows path.
      return isWindows ? null : {
        args: ['--init-file', `${options.folder}${separator}bash-integration.sh`],
        files: { 'bash-integration.sh': BASH_SCRIPT },
      };
    case 'zsh':
      return isWindows ? null : {
        env: {
          ZDOTDIR: `${options.folder}${separator}zsh`,
          SCORIA_USER_ZDOTDIR: options.userZdotdir ?? '',
        },
        files: { 'zsh/.zshenv': ZSH_ZSHENV, 'zsh/.zshrc': ZSH_ZSHRC },
      };
    default:
      return null;
  }
}
