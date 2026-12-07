import * as assert from 'node:assert/strict';
import test from 'node:test';

import {
  CommandTracker,
  decodeOsc633Value,
  joinCommandLines,
  parseShellMark,
  type MarkerLike,
} from './commandTracker.ts';

class FakeMarker implements MarkerLike {
  isDisposed = false;
  line: number;
  constructor(line: number) {
    this.line = line;
  }
  dispose(): void {
    this.isDisposed = true;
  }
}

function setup(options: { readText?: string | null; maxRecords?: number } = {}) {
  const state = { line: 0, col: 0, time: 1000, markers: [] as FakeMarker[], reads: [] as Array<{ line: number; col: number }> };
  const tracker = new CommandTracker({
    createMarker: () => {
      const marker = new FakeMarker(state.line);
      state.markers.push(marker);
      return marker;
    },
    cursorCol: () => state.col,
    readCommandLine: (start) => {
      state.reads.push(start);
      return options.readText === undefined ? 'typed' : options.readText;
    },
    now: () => state.time,
    maxRecords: options.maxRecords,
  });
  return { tracker, state };
}

test('parseShellMark maps 133 and 633 codes', () => {
  assert.deepEqual(parseShellMark(133, 'A'), { kind: 'prompt-start' });
  assert.deepEqual(parseShellMark(133, 'B'), { kind: 'command-start' });
  assert.deepEqual(parseShellMark(633, 'C'), { kind: 'command-executed' });
  assert.deepEqual(parseShellMark(133, 'D;2'), { kind: 'command-finished', exitCode: 2 });
  assert.deepEqual(parseShellMark(133, 'D'), { kind: 'command-finished', exitCode: null });
  assert.deepEqual(parseShellMark(133, 'D;abc'), { kind: 'command-finished', exitCode: null });
  assert.deepEqual(parseShellMark(633, 'E;ls -la;nonce'), { kind: 'command-line', commandLine: 'ls -la' });
  assert.equal(parseShellMark(133, 'E;ls'), null);
  assert.equal(parseShellMark(633, 'E;;nonce'), null);
  assert.equal(parseShellMark(633, 'P;Cwd=/tmp'), null);
  assert.equal(parseShellMark(7, 'A'), null);
});

test('decodeOsc633Value decodes backslash and hex escapes', () => {
  assert.equal(decodeOsc633Value('echo a\\x3bb \\\\x'), 'echo a;b \\x');
});

test('a full A B C D cycle gives one record with lines, exit code and duration', () => {
  const { tracker, state } = setup();
  tracker.handle({ kind: 'prompt-start' });
  state.col = 4;
  tracker.handle({ kind: 'command-start' });
  state.line = 1;
  tracker.handle({ kind: 'command-executed' });
  state.line = 3;
  state.time = 1250;
  tracker.handle({ kind: 'command-finished', exitCode: 1 });

  assert.equal(tracker.records.length, 1);
  const record = tracker.records[0];
  assert.equal(record.prompt?.line, 0);
  assert.equal(record.commandStart?.line, 0);
  assert.equal(record.commandStartCol, 4);
  assert.equal(record.output?.line, 1);
  assert.equal(record.end?.line, 3);
  assert.equal(record.exitCode, 1);
  assert.equal(record.durationMs, 250);
  assert.equal(record.commandLine, 'typed');
  assert.deepEqual(state.reads, [{ line: 0, col: 4 }]);
  assert.equal(tracker.lastFinished(), record);
  assert.equal(tracker.lastFailed(), record);
});

test('output and end columns, the finish callback and finishedAt', () => {
  const finished: unknown[] = [];
  const state = { line: 0, col: 0 };
  const tracker = new CommandTracker({
    createMarker: () => new FakeMarker(state.line),
    cursorCol: () => state.col,
    readCommandLine: () => null,
    onCommandFinished: (record) => finished.push(record),
  });
  tracker.handle({ kind: 'prompt-start' });
  state.line = 1;
  state.col = 0;
  tracker.handle({ kind: 'command-executed' });
  state.line = 4;
  state.col = 3;
  tracker.handle({ kind: 'command-finished', exitCode: 0 });
  state.line = 5;
  state.col = 0;
  tracker.handle({ kind: 'prompt-start' });

  const record = tracker.records[0];
  assert.equal(record.outputCol, 0);
  assert.equal(record.endCol, 3);
  assert.deepEqual(finished, [record]);
  assert.equal(tracker.finishedAt(0), record);
  assert.equal(tracker.finishedAt(4), record);
  assert.equal(tracker.finishedAt(5), null);

  // A 633 E after OSC C (from program output) does not relabel the command.
  tracker.handle({ kind: 'command-executed' });
  tracker.handle({ kind: 'command-line', commandLine: 'forged' });
  assert.equal(tracker.records[1].commandLine, null);
});

test('finishedAt ends one line above an end mark at column 0', () => {
  const state = { line: 0, col: 0 };
  const tracker = new CommandTracker({
    createMarker: () => new FakeMarker(state.line),
    cursorCol: () => state.col,
    readCommandLine: () => null,
  });
  tracker.handle({ kind: 'prompt-start' });
  state.line = 1;
  tracker.handle({ kind: 'command-executed' });
  state.line = 3;
  tracker.handle({ kind: 'command-finished', exitCode: 0 });
  assert.equal(tracker.finishedAt(2), tracker.records[0]);
  assert.equal(tracker.finishedAt(3), null);
});

test('a 633 E command line wins over the buffer read', () => {
  const { tracker, state } = setup();
  tracker.handle({ kind: 'prompt-start' });
  tracker.handle({ kind: 'command-start' });
  tracker.handle({ kind: 'command-line', commandLine: 'git status' });
  tracker.handle({ kind: 'command-executed' });
  assert.equal(tracker.records[0].commandLine, 'git status');
  assert.equal(state.reads.length, 0);
});

test('D without C is not a command, and a prompt redraw replaces the open record', () => {
  const { tracker, state } = setup();
  tracker.handle({ kind: 'prompt-start' });
  tracker.handle({ kind: 'command-start' });
  tracker.handle({ kind: 'command-finished', exitCode: 0 });
  assert.equal(tracker.records[0].end, null);

  const first = state.markers[0];
  state.line = 1;
  tracker.handle({ kind: 'prompt-start' });
  assert.equal(tracker.records.length, 1);
  assert.equal(first.isDisposed, true);
  assert.equal(tracker.records[0].prompt?.line, 1);
  assert.equal(tracker.lastFinished(), null);

  tracker.handle({ kind: 'command-line', commandLine: 'kept' });
  tracker.handle({ kind: 'prompt-start' });
  assert.equal(tracker.records[0].commandLine, 'kept');
});

test('marks without a prompt mark still make a command (shells that emit only B C D)', () => {
  const { tracker } = setup();
  tracker.handle({ kind: 'command-start' });
  tracker.handle({ kind: 'command-executed' });
  tracker.handle({ kind: 'command-finished', exitCode: 0 });
  tracker.handle({ kind: 'command-start' });
  assert.equal(tracker.records.length, 2);
  assert.equal(tracker.lastFinished(), tracker.records[0]);
  assert.equal(tracker.lastFailed(), null);
});

test('replayed commands have no duration', () => {
  const { tracker, state } = setup();
  tracker.replaying = true;
  tracker.handle({ kind: 'prompt-start' });
  tracker.handle({ kind: 'command-executed' });
  tracker.replaying = false;
  state.time = 5000;
  tracker.handle({ kind: 'command-finished', exitCode: 0 });
  assert.equal(tracker.records[0].durationMs, null);
});

test('records over the cap are dropped and their markers disposed', () => {
  const { tracker, state } = setup({ maxRecords: 2 });
  for (let index = 0; index < 3; index += 1) {
    state.line = index;
    tracker.handle({ kind: 'prompt-start' });
    tracker.handle({ kind: 'command-executed' });
    tracker.handle({ kind: 'command-finished', exitCode: 0 });
  }
  assert.equal(tracker.records.length, 2);
  assert.equal(state.markers[0].isDisposed, true);
  assert.deepEqual(tracker.promptLines(), [1, 2]);
});

test('promptLines skips disposed and trimmed markers', () => {
  const { tracker, state } = setup();
  tracker.handle({ kind: 'prompt-start' });
  state.line = 5;
  tracker.handle({ kind: 'command-executed' });
  tracker.handle({ kind: 'command-finished', exitCode: 0 });
  tracker.handle({ kind: 'prompt-start' });
  state.markers[0].line = -1;
  assert.deepEqual(tracker.promptLines(), [5]);
  tracker.dispose();
  assert.equal(tracker.records.length, 0);
  assert.ok(state.markers.every((marker) => marker.isDisposed));
});

test('joinCommandLines joins wrapped lines and keeps shell continuation lines', () => {
  assert.equal(joinCommandLines([{ text: 'echo hel', isWrapped: false }, { text: 'lo', isWrapped: true }]), 'echo hello');
  assert.equal(joinCommandLines([{ text: 'for i in 1', isWrapped: false }, { text: '> do echo', isWrapped: false }]), 'for i in 1\n> do echo');
  assert.equal(joinCommandLines([{ text: '   ', isWrapped: false }]), '');
});
