/**
 * Semantic command model built from OSC 133 / OSC 633 shell-integration marks.
 *
 * The terminal instance feeds the marks from xterm's OSC parser, so each
 * marker sits at the exact buffer line where the shell wrote the mark. The
 * daemon replays the same bytes after a reload, so the model comes back too.
 *
 * Pure logic: markers, the cursor column and the command-line reader are
 * injected, so the module runs under `node --test` without xterm.
 */

export interface MarkerLike {
  readonly line: number;
  readonly isDisposed: boolean;
  dispose(): void;
}

export type ShellMark =
  | { kind: 'prompt-start' }
  | { kind: 'command-start' }
  | { kind: 'command-executed' }
  | { kind: 'command-finished'; exitCode: number | null }
  | { kind: 'command-line'; commandLine: string };

export interface CommandRecord {
  /** OSC A: the prompt starts. */
  prompt: MarkerLike | null;
  /** OSC B: the user input starts, at `commandStartCol`. */
  commandStart: MarkerLike | null;
  commandStartCol: number;
  /** OSC C: the command output starts. */
  output: MarkerLike | null;
  outputCol: number;
  /** OSC D: the command ended. */
  end: MarkerLike | null;
  endCol: number;
  commandLine: string | null;
  exitCode: number | null;
  /** Wall-clock duration; `null` when the output came from a replay. */
  durationMs: number | null;
  startedAt: number | null;
  startedInReplay: boolean;
}

/** Decodes a VS Code OSC 633 value: `\\` is a backslash, `\xAB` is a hex byte. */
export function decodeOsc633Value(value: string): string {
  return value.replace(/\\(\\|x([0-9a-fA-F]{2}))/g, (_match, escaped: string, hex: string | undefined) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : escaped,
  );
}

/** Maps an OSC 133 or 633 payload (the text after `133;` or `633;`) to a mark. */
export function parseShellMark(ident: number, data: string): ShellMark | null {
  if (ident !== 133 && ident !== 633) {
    return null;
  }
  const [code, ...rest] = data.split(';');
  switch (code) {
    case 'A':
      return { kind: 'prompt-start' };
    case 'B':
      return { kind: 'command-start' };
    case 'C':
      return { kind: 'command-executed' };
    case 'D': {
      const exitCode = rest.length > 0 && /^-?\d+$/.test(rest[0]) ? Number(rest[0]) : null;
      return { kind: 'command-finished', exitCode };
    }
    case 'E':
      // 633 only: E;<command line>;<nonce>. The command line never holds a raw ';'.
      return ident === 633 && rest.length > 0 && rest[0] !== ''
        ? { kind: 'command-line', commandLine: decodeOsc633Value(rest[0]) }
        : null;
    default:
      return null;
  }
}

export interface CommandTrackerDeps {
  createMarker: () => MarkerLike;
  cursorCol: () => number;
  /** Reads the typed command from the buffer, from the OSC B position to the cursor. */
  readCommandLine: (start: { line: number; col: number }) => string | null;
  /** Called once per command that ran and ended. */
  onCommandFinished?: (record: CommandRecord) => void;
  now?: () => number;
  maxRecords?: number;
}

const DEFAULT_MAX_RECORDS = 500;

export class CommandTracker {
  /** True while the daemon replays output; durations from that time are not real. */
  replaying = false;

  private readonly list: CommandRecord[] = [];
  private readonly deps: CommandTrackerDeps;

  constructor(deps: CommandTrackerDeps) {
    this.deps = deps;
  }

  get records(): readonly CommandRecord[] {
    return this.list;
  }

  handle(mark: ShellMark): void {
    switch (mark.kind) {
      case 'prompt-start':
        this.onPromptStart();
        return;
      case 'command-start': {
        const record = this.openRecord();
        record.commandStart?.dispose();
        record.commandStart = this.deps.createMarker();
        record.commandStartCol = this.deps.cursorCol();
        return;
      }
      case 'command-line': {
        // After OSC C, a 633 E can only come from program output: do not let it relabel the command.
        const record = this.openRecord();
        if (!record.output) record.commandLine = mark.commandLine;
        return;
      }
      case 'command-executed':
        this.onCommandExecuted();
        return;
      case 'command-finished':
        this.onCommandFinished(mark.exitCode);
        return;
    }
  }

  /** The newest command that ran and ended. */
  lastFinished(): CommandRecord | null {
    for (let index = this.list.length - 1; index >= 0; index -= 1) {
      const record = this.list[index];
      if (record.output && record.end && isLive(record.output)) {
        return record;
      }
    }
    return null;
  }

  /** The newest command that ended with a non-zero exit code. */
  lastFailed(): CommandRecord | null {
    for (let index = this.list.length - 1; index >= 0; index -= 1) {
      const record = this.list[index];
      if (record.end && (record.exitCode ?? 0) !== 0 && isLive(record.end)) {
        return record;
      }
    }
    return null;
  }

  /** The finished command whose prompt-to-end lines hold `line`, or `null`. */
  finishedAt(line: number): CommandRecord | null {
    for (let index = this.list.length - 1; index >= 0; index -= 1) {
      const record = this.list[index];
      const first = [record.prompt, record.commandStart, record.output].find((marker) => marker && isLive(marker));
      // With endCol 0 the end mark sits on the next prompt line, so the command ends one line above.
      const last = record.end ? (record.endCol === 0 ? record.end.line - 1 : record.end.line) : -1;
      if (first && record.output && record.end && isLive(record.output) && isLive(record.end)
        && first.line <= line && line <= last) {
        return record;
      }
    }
    return null;
  }

  /** Sorted buffer lines of the prompts that are still in the buffer. */
  promptLines(): number[] {
    return this.list
      .map((record) => record.prompt ?? record.commandStart)
      .filter((marker): marker is MarkerLike => marker !== null && isLive(marker))
      .map((marker) => marker.line)
      .sort((left, right) => left - right);
  }

  dispose(): void {
    for (const record of this.list) {
      disposeRecord(record);
    }
    this.list.length = 0;
  }

  private onPromptStart(): void {
    const current = this.list[this.list.length - 1];
    // A prompt redraw before any command ran (for example PSReadLine) replaces the open record.
    let commandLine: string | null = null;
    if (current && !current.output && !current.end) {
      commandLine = current.commandLine;
      disposeRecord(current);
      this.list.pop();
    }
    this.push(newRecord(this.deps.createMarker())).commandLine = commandLine;
  }

  private onCommandExecuted(): void {
    const record = this.openRecord();
    if (record.output) {
      return;
    }
    record.output = this.deps.createMarker();
    record.outputCol = this.deps.cursorCol();
    record.startedAt = this.now();
    record.startedInReplay = this.replaying;
    if (record.commandLine === null && record.commandStart && isLive(record.commandStart)) {
      const text = this.deps.readCommandLine({ line: record.commandStart.line, col: record.commandStartCol });
      record.commandLine = text ? text : null;
    }
  }

  private onCommandFinished(exitCode: number | null): void {
    const record = this.list[this.list.length - 1];
    // D without C: an empty Enter or a cancelled prompt. Nothing ran.
    if (!record || !record.output || record.end) {
      return;
    }
    record.end = this.deps.createMarker();
    record.endCol = this.deps.cursorCol();
    record.exitCode = exitCode;
    if (!this.replaying && !record.startedInReplay && record.startedAt !== null) {
      record.durationMs = Math.max(0, this.now() - record.startedAt);
    }
    this.deps.onCommandFinished?.(record);
  }

  /** The record that takes the next mark: the newest one, unless it already ended. */
  private openRecord(): CommandRecord {
    const current = this.list[this.list.length - 1];
    if (current && !current.end) {
      return current;
    }
    return this.push(newRecord(null));
  }

  private push(record: CommandRecord): CommandRecord {
    this.list.push(record);
    const max = this.deps.maxRecords ?? DEFAULT_MAX_RECORDS;
    while (this.list.length > max) {
      const dropped = this.list.shift();
      if (dropped) disposeRecord(dropped);
    }
    return record;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

function newRecord(prompt: MarkerLike | null): CommandRecord {
  return {
    prompt,
    commandStart: null,
    commandStartCol: 0,
    output: null,
    outputCol: 0,
    end: null,
    endCol: 0,
    commandLine: null,
    exitCode: null,
    durationMs: null,
    startedAt: null,
    startedInReplay: false,
  };
}

function isLive(marker: MarkerLike): boolean {
  return !marker.isDisposed && marker.line >= 0;
}

function disposeRecord(record: CommandRecord): void {
  record.prompt?.dispose();
  record.commandStart?.dispose();
  record.output?.dispose();
  record.end?.dispose();
}

export interface BufferLineLike {
  text: string;
  isWrapped: boolean;
}

/**
 * Joins the typed command from buffer lines that the caller already cut to the
 * command cells. A wrapped line continues the previous one; an unwrapped line
 * is a shell continuation (a new line in the command).
 */
export function joinCommandLines(lines: BufferLineLike[]): string {
  return joinBufferLines(lines).trim();
}

/** Joins buffer lines: a wrapped line continues the previous one, others start a new line. */
export function joinBufferLines(lines: BufferLineLike[]): string {
  let result = '';
  lines.forEach((line, index) => {
    result += index > 0 && !line.isWrapped ? `\n${line.text}` : line.text;
  });
  return result;
}
