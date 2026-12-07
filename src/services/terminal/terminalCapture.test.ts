import * as assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildCommandCaptureBlock,
  buildTerminalCaptureBlock,
  cleanTerminalText,
  describeCommandResult,
  fenceFor,
  formatDuration,
} from './terminalCapture.ts';

test('formatDuration picks ms, seconds or minutes', () => {
  assert.equal(formatDuration(850), '850 ms');
  assert.equal(formatDuration(2440), '2.4 s');
  assert.equal(formatDuration(185_000), '3 min 5 s');
});

test('describeCommandResult joins the known values', () => {
  assert.equal(describeCommandResult(3, 2440), 'Exit code 3 · 2.4 s');
  assert.equal(describeCommandResult(0, null), 'Exit code 0');
  assert.equal(describeCommandResult(null, null), null);
});

test('buildCommandCaptureBlock puts the command line, the output and the result line', () => {
  assert.equal(
    buildCommandCaptureBlock({ commandLine: 'make test', output: '\x1b[31mfail\x1b[0m\r\n', exitCode: 2, durationMs: 700 }, 'Notes:'),
    '\n\n```console\n$ make test\nfail\n```\nExit code 2 · 700 ms\n\n',
  );
});

test('buildCommandCaptureBlock works without a command line, without output, or with neither', () => {
  assert.equal(buildCommandCaptureBlock({ commandLine: null, output: 'x', exitCode: null, durationMs: null }), '```console\nx\n```\n\n');
  assert.equal(buildCommandCaptureBlock({ commandLine: 'true', output: '', exitCode: 0, durationMs: null }), '```console\n$ true\n```\nExit code 0\n\n');
  assert.equal(buildCommandCaptureBlock({ commandLine: null, output: '  ', exitCode: 0, durationMs: 5 }), null);
});

test('cleanTerminalText removes CSI, OSC and control characters', () => {
  const raw = '\x1b(B\x1bP1$r0m\x1b\\\x1b[1;32mok\x1b[0m\x1b]133;D;0\x07 done\x07\r\nnext\x1b]0;title\x1b\\';
  assert.equal(cleanTerminalText(raw), 'ok done\nnext');
});

test('cleanTerminalText trims trailing spaces and blank edge lines but keeps inner blanks and tabs', () => {
  assert.equal(cleanTerminalText('\n\n  a  \n\n\tb   \n   \n'), '  a\n\n\tb');
});

test('fenceFor is longer than the longest backtick run', () => {
  assert.equal(fenceFor('plain'), '```');
  assert.equal(fenceFor('a ``` b'), '````');
  assert.equal(fenceFor('`````'), '``````');
});

test('buildTerminalCaptureBlock wraps text in a text fence and ends with a blank line', () => {
  assert.equal(buildTerminalCaptureBlock('ls\r\nfile.md  '), '```text\nls\nfile.md\n```\n\n');
});

test('buildTerminalCaptureBlock starts a new paragraph after text on the cursor line', () => {
  assert.equal(buildTerminalCaptureBlock('x', 'Result:'), '\n\n```text\nx\n```\n\n');
  assert.equal(buildTerminalCaptureBlock('x', '    '), '\n\n```text\nx\n```\n\n');
  assert.equal(buildTerminalCaptureBlock('x', ''), '```text\nx\n```\n\n');
});

test('buildTerminalCaptureBlock cannot be closed early by fences in the output', () => {
  const block = buildTerminalCaptureBlock('```\ninner\n```');
  assert.equal(block, '````text\n```\ninner\n```\n````\n\n');
});

test('buildTerminalCaptureBlock returns null for whitespace or escape-only text', () => {
  assert.equal(buildTerminalCaptureBlock('  \r\n\x1b[0m  '), null);
});
