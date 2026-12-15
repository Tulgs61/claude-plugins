// verify-gate.js removes its own state files that were not written for 7 days, at every stop: only
// regular files named claude-verify-*.json in the temp directory, judged with lstat. Foreign files, fresh
// state files, the stopping session's own file and symbolic links (and what they point to) stay.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, existsSync, symlinkSync, utimesSync, lutimesSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'verify-gate.js');
const POSIX = process.platform !== 'win32';
const DAY = 24 * 60 * 60 * 1000;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'tasks-ledger-gate-sweep-')));
after(() => rmSync(root, { recursive: true, force: true }));

function setup(name) {
  const hookTmp = join(root, name, 'tmp');
  const project = join(root, name, 'project');
  mkdirSync(hookTmp, { recursive: true });
  mkdirSync(join(project, '.git'), { recursive: true });
  const env = { ...process.env, TMPDIR: hookTmp, TEMP: hookTmp, TMP: hookTmp };
  const stop = session =>
    spawnSync(process.execPath, [GATE], {
      input: JSON.stringify({ session_id: session, cwd: project, hook_event_name: 'Stop', stop_hook_active: false }),
      cwd: project,
      env,
      encoding: 'utf8',
      timeout: 60000,
    });
  const stateFile = session =>
    join(hookTmp, `claude-verify-${session}-${createHash('sha256').update(project).digest('hex').slice(0, 16)}.json`);
  return { hookTmp, project, stop, stateFile };
}

function aged(file, days, text = '{"dirty":false,"failures":0}') {
  writeFileSync(file, text);
  const t = new Date(Date.now() - days * DAY);
  utimesSync(file, t, t);
  return file;
}

test('a stop removes only its own state files older than 7 days', () => {
  const { hookTmp, stop, stateFile } = setup('own');
  const old = aged(join(hookTmp, 'claude-verify-ended-0123456789abcdef.json'), 8);
  const oldShort = aged(join(hookTmp, 'claude-verify-x.json'), 30);
  const fresh = aged(join(hookTmp, 'claude-verify-recent-0123456789abcdef.json'), 6);
  const foreign = aged(join(hookTmp, 'other-tool-state.json'), 30);
  const foreignPrefix = aged(join(hookTmp, 'claude-verify-notes.txt'), 30);
  const leftoverTmp = aged(join(hookTmp, 'claude-verify-a-0123456789abcdef.json.0011223344556677.tmp'), 30);
  // The stopping session's own file stays, whatever its age.
  const mine = aged(stateFile('sweep-now'), 30);
  // A directory with the state file name is no regular file.
  const dir = join(hookTmp, 'claude-verify-dir-0123456789abcdef.json');
  mkdirSync(dir);
  const t = new Date(Date.now() - 30 * DAY);
  utimesSync(dir, t, t);

  const r = stop('sweep-now');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(old), false, 'an old state file is removed');
  assert.equal(existsSync(oldShort), false);
  for (const kept of [fresh, foreign, foreignPrefix, leftoverTmp, mine, dir]) assert.equal(existsSync(kept), true, kept);
});

test('a stop with stop_hook_active still sweeps', () => {
  const { hookTmp, project } = setup('active');
  const old = aged(join(hookTmp, 'claude-verify-ended-0123456789abcdef.json'), 8);
  const env = { ...process.env, TMPDIR: hookTmp, TEMP: hookTmp, TMP: hookTmp };
  const r = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify({ session_id: 's', cwd: project, hook_event_name: 'Stop', stop_hook_active: true }),
    cwd: project,
    env,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(old), false);
});

test('a symbolic link with a state file name is never removed or followed', { skip: !POSIX }, () => {
  const { hookTmp, stop } = setup('links');
  const target = aged(join(root, 'links', 'target.json'), 30);
  const link = join(hookTmp, 'claude-verify-link-0123456789abcdef.json');
  symlinkSync(target, link);
  const t = new Date(Date.now() - 30 * DAY);
  lutimesSync(link, t, t);
  const dangling = join(hookTmp, 'claude-verify-dangling-0123456789abcdef.json');
  symlinkSync(join(root, 'links', 'nowhere.json'), dangling);
  lutimesSync(dangling, t, t);

  assert.equal(stop('links').status, 0);
  assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link stays');
  assert.equal(lstatSync(dangling).isSymbolicLink(), true, 'the dangling link stays');
  assert.equal(existsSync(target), true, 'its target stays');
});
