// findProgram('bash') never returns the WSL launcher, <SystemRoot>\System32\bash.exe, which starts a
// Linux distribution instead of a shell for the checkout; a bash further down PATH (Git for Windows')
// is taken instead. A fake PATH, fake SystemRoot and fake programs, so this runs on every platform.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONSENT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'verify-consent.js');
const { findProgram } = createRequire(import.meta.url)(CONSENT);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'tasks-ledger-wsl-bash-')));
after(() => rmSync(root, { recursive: true, force: true }));

function program(dir, name) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return file;
}

const windows = join(root, 'Windows');
const system32 = join(windows, 'System32');
const gitBin = join(root, 'Git', 'bin');
program(system32, 'bash');
program(system32, 'git');
const gitBash = program(gitBin, 'bash');
const PATH = [system32, gitBin].join(delimiter);

test('bash in <SystemRoot>/System32 is skipped and the next bash on PATH is found', () => {
  assert.equal(findProgram('bash', [], { PATH, Path: PATH, SystemRoot: windows }), gitBash);
});

test('the SystemRoot variable is found whatever the case of its name, and windir stands in for it', () => {
  assert.equal(findProgram('bash', [], { PATH, Path: PATH, SYSTEMROOT: windows }), gitBash);
  assert.equal(findProgram('bash', [], { PATH, Path: PATH, windir: windows }), gitBash);
});

test('the Sysnative and SysWOW64 views of System32 are skipped too', () => {
  for (const view of ['Sysnative', 'SysWOW64']) {
    const dir = join(windows, view);
    program(dir, 'bash');
    const p = [dir, gitBin].join(delimiter);
    assert.equal(findProgram('bash', [], { PATH: p, Path: p, SystemRoot: windows }), gitBash, view);
  }
});

test('only the launcher on PATH: no bash at all', () => {
  const p = system32;
  assert.equal(findProgram('bash', [], { PATH: p, Path: p, SystemRoot: windows }), null);
});

test('without SystemRoot nothing is skipped, and other programs in System32 are still found', () => {
  assert.equal(findProgram('bash', [], { PATH, Path: PATH }), join(system32, 'bash'));
  assert.equal(findProgram('git', [], { PATH, Path: PATH, SystemRoot: windows }), join(system32, 'git'));
});

test('the excluded (repository) directories still count: a bash inside one is never taken', () => {
  assert.equal(findProgram('bash', [join(root, 'Git')], { PATH, Path: PATH, SystemRoot: windows }), null);
});

// Git for Windows puts only <Git>\cmd on PATH by default; its bash.exe is in <Git>\bin.
test('on Windows, Git for Windows bash is found next to git.exe when no bash is on PATH', { skip: process.platform !== 'win32' }, () => {
  const win = join(root, 'Windows2');
  program(join(win, 'System32'), 'bash.exe');
  const install = join(root, 'Programs', 'Git');
  program(join(install, 'cmd'), 'git.exe');
  const bash = program(join(install, 'bin'), 'bash.exe');
  const p = [join(win, 'System32'), join(install, 'cmd')].join(delimiter);
  const found = findProgram('bash', [], { Path: p, SystemRoot: win });
  assert.equal(found && found.toLowerCase(), bash.toLowerCase());
});
