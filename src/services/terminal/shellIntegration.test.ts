import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';

import {
  BASH_SCRIPT,
  POWERSHELL_SCRIPT,
  ZSH_ZSHENV,
  ZSH_ZSHRC,
  buildShellIntegrationLaunch,
  encodePowerShellCommand,
  writeIntegrationFiles,
} from './shellIntegration.ts';

const base = { enabled: true, userArgs: [] as string[], userZdotdir: undefined };

test('PowerShell gets an inline encoded command on every platform', () => {
  for (const shellType of ['powershell', 'pwsh']) {
    const launch = buildShellIntegrationLaunch({ ...base, shellType, platform: 'win32', folder: 'C:\\p\\si' });
    assert.deepEqual(launch?.args?.slice(0, 3), ['-NoLogo', '-NoExit', '-EncodedCommand']);
    assert.equal(Buffer.from(launch?.args?.[3] ?? '', 'base64').toString('utf16le'), POWERSHELL_SCRIPT);
    assert.equal(launch?.files, undefined);
  }
});

test('bash uses --init-file and zsh uses ZDOTDIR on Unix', () => {
  const bash = buildShellIntegrationLaunch({ ...base, shellType: 'bash', platform: 'linux', folder: '/v/.obsidian/plugins/scoria/shell-integration' });
  assert.deepEqual(bash?.args, ['--init-file', '/v/.obsidian/plugins/scoria/shell-integration/bash-integration.sh']);
  assert.equal(bash?.files?.['bash-integration.sh'], BASH_SCRIPT);

  const zsh = buildShellIntegrationLaunch({ ...base, shellType: 'zsh', platform: 'darwin', folder: '/si', userZdotdir: '/home/u/.config/zsh' });
  assert.deepEqual(zsh?.env, { ZDOTDIR: '/si/zsh', SCORIA_USER_ZDOTDIR: '/home/u/.config/zsh' });
  assert.deepEqual(Object.keys(zsh?.files ?? {}), ['zsh/.zshenv', 'zsh/.zshrc']);
});

test('no launch change when off, with user arguments, or for shells without integration', () => {
  assert.equal(buildShellIntegrationLaunch({ ...base, enabled: false, shellType: 'pwsh', platform: 'win32', folder: 'x' }), null);
  assert.equal(buildShellIntegrationLaunch({ ...base, userArgs: ['-NoProfile'], shellType: 'pwsh', platform: 'win32', folder: 'x' }), null);
  for (const shellType of ['cmd', 'gitbash', 'wsl', 'tmux', 'custom:C:\\x.exe', 'default']) {
    assert.equal(buildShellIntegrationLaunch({ ...base, shellType, platform: 'win32', folder: 'x' }), null, shellType);
  }
  assert.equal(buildShellIntegrationLaunch({ ...base, shellType: 'bash', platform: 'win32', folder: 'x' }), null);
  assert.equal(buildShellIntegrationLaunch({ ...base, shellType: 'zsh', platform: 'win32', folder: 'x' }), null);
});

test('scripts hold no JavaScript-interpolated text and emit all four marks', () => {
  for (const script of [POWERSHELL_SCRIPT, BASH_SCRIPT, ZSH_ZSHENV, ZSH_ZSHRC]) {
    assert.ok(!script.includes('undefined'));
  }
  for (const script of [POWERSHELL_SCRIPT, BASH_SCRIPT, ZSH_ZSHRC]) {
    for (const mark of ['133;A', '133;B', '133;C', '133;D']) {
      assert.ok(script.includes(mark), mark);
    }
  }
});

test('bash script gets real ${...} forms; Unix "powershell" (mapped to $SHELL) gets no arguments', () => {
  assert.ok(BASH_SCRIPT.includes('"${__scoria_si-}"'));
  assert.ok(BASH_SCRIPT.includes('"${PROMPT_COMMAND[@]}"'));
  assert.ok(!BASH_SCRIPT.includes('@{'));
  assert.equal(buildShellIntegrationLaunch({ ...base, shellType: 'powershell', platform: 'linux', folder: '/si' }), null);
  assert.ok(buildShellIntegrationLaunch({ ...base, shellType: 'pwsh', platform: 'linux', folder: '/si' })?.args);
});

test('writeIntegrationFiles writes once and refuses a symbolic link in the path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scoria-si-'));
  try {
    const folder = path.join(root, 'shell-integration');
    writeIntegrationFiles(fs, path, folder, { 'zsh/.zshrc': 'a' });
    assert.equal(fs.readFileSync(path.join(folder, 'zsh', '.zshrc'), 'utf8'), 'a');
    writeIntegrationFiles(fs, path, folder, { 'zsh/.zshrc': 'b' });
    assert.equal(fs.readFileSync(path.join(folder, 'zsh', '.zshrc'), 'utf8'), 'b');
    assert.ok(!fs.existsSync(path.join(folder, 'zsh', '.zshrc.tmp')));

    const outside = path.join(root, 'home');
    fs.mkdirSync(outside);
    fs.rmSync(path.join(folder, 'zsh'), { recursive: true });
    // A junction needs no admin rights on Windows; lstat reports it as a link.
    fs.symlinkSync(outside, path.join(folder, 'zsh'), 'junction');
    assert.throws(() => writeIntegrationFiles(fs, path, folder, { 'zsh/.zshrc': 'evil' }), /symbolic link/);
    assert.ok(!fs.existsSync(path.join(outside, '.zshrc')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('encodePowerShellCommand is UTF-16LE base64', () => {
  assert.equal(encodePowerShellCommand('ls'), 'bABzAA==');
});
