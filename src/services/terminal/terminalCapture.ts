/**
 * Terminal-to-note capture: turns terminal text into a Markdown fenced block.
 *
 * Pure string logic, no Obsidian or xterm imports, so it runs under
 * `node --test`.
 */

// eslint-disable-next-line no-control-regex -- terminal text can hold CSI, OSC and other escape sequences
const ESCAPE_SEQUENCES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[()*+][0-~]|\x1b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex -- remove C0 controls except tab and newline
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g;

/** Removes escape sequences and control characters, normalizes line ends and trailing spaces. */
export function cleanTerminalText(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(ESCAPE_SEQUENCES, '')
    .replace(CONTROL_CHARS, '')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''));

  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

/** A fence that is longer than every backtick run in the text, so the text cannot close it. */
export function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) {
    longest = Math.max(longest, run.length);
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * Builds the Markdown block for terminal text. Returns `null` when nothing is
 * left after cleanup. `lineBefore` is the text on the note line before the
 * cursor: if it is not empty, the block starts on a new line.
 */
export function buildTerminalCaptureBlock(text: string, lineBefore = ''): string | null {
  const body = cleanTerminalText(text);
  if (!body) {
    return null;
  }

  const fence = fenceFor(body);
  // Any text before the cursor (also only spaces, a list or a quote marker) would indent or break the fence.
  const lead = lineBefore ? '\n\n' : '';
  // The trailing blank line keeps the next capture a separate block.
  return `${lead}${fence}text\n${body}\n${fence}\n\n`;
}

/** "850 ms", "2.4 s", "3 min 5 s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  // Below 59.95 s, so the rounded value never reads "60.0 s".
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** "Exit code 3 · 2.4 s", or `null` when neither value is known. */
export function describeCommandResult(exitCode: number | null, durationMs: number | null): string | null {
  const parts: string[] = [];
  if (exitCode !== null) parts.push(`Exit code ${exitCode}`);
  if (durationMs !== null) parts.push(formatDuration(durationMs));
  return parts.length > 0 ? parts.join(' · ') : null;
}

export interface CommandCapture {
  commandLine: string | null;
  output: string;
  exitCode: number | null;
  durationMs: number | null;
}

/**
 * Builds the Markdown block for one command: `$ <command line>`, its output,
 * and a result line under the fence. Returns `null` when there is no command
 * line and no output.
 */
export function buildCommandCaptureBlock(
  command: CommandCapture,
  lineBefore = '',
): string | null {
  const commandLine = command.commandLine ? cleanTerminalText(command.commandLine) : '';
  const output = cleanTerminalText(command.output);
  const body = [commandLine ? `$ ${commandLine}` : '', output].filter(Boolean).join('\n');
  if (!body) {
    return null;
  }

  const fence = fenceFor(body);
  const lead = lineBefore ? '\n\n' : '';
  const result = describeCommandResult(command.exitCode, command.durationMs);
  return `${lead}${fence}console\n${body}\n${fence}\n${result ? `${result}\n` : ''}\n`;
}
