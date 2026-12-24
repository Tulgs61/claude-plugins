// verify-gate.js: an edit made while the check runs, a check that leaves a background process, and the
// spellings of a project's path. The hook is spawned with JSON on stdin.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withConsentStore, approveCheck } from './helpers/verify-consent.mjs';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'verify-gate.js');
const POSIX = { skip: process.platform === 'win32' && 'needs a POSIX shell' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const root = mkdtempSync(join(tmpdir(), 'tasks-ledger-gate-concurrent-'));
after(() => rmSync(root, { recursive: true, force: true }));
const hookTmp = join(root, 'tmp');
mkdirSync(hookTmp);
const env = withConsentStore({ ...process.env, TMPDIR: hookTmp, TEMP: hookTmp, TMP: hookTmp }, root);

function makeRepo(name, verify) {
  const repo = join(root, name);
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(repo, '.claude'), { recursive: true });
  writeFileSync(join(repo, '.claude', 'verify.cmd'), verify);
  chmodSync(join(repo, '.claude', 'verify.cmd'), 0o644);
  approveCheck(env, repo, verify);
  return repo;
}
const input = (event, session_id, cwd, extra = {}) =>
  JSON.stringify({ session_id, cwd, hook_event_name: event, tool_name: 'Edit', stop_hook_active: false, ...extra });
const run = (event, session, cwd, extra) =>
  spawnSync(process.execPath, [GATE], { input: input(event, session, cwd, extra), cwd: root, env, encoding: 'utf8', timeout: 30000 });
const edit = (session, cwd, extra) => run('PostToolUse', session, cwd, extra);
const stop = (session, cwd) => run('Stop', session, cwd);
function stopAsync(session, cwd) {
  const child = spawn(process.execPath, [GATE], { cwd: root, env, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => (stderr += d));
  child.stdin.end(input('Stop', session, cwd));
  return new Promise(resolve => child.on('close', status => resolve({ status, stderr })));
}
async function until(file) {
  for (let i = 0; i < 200 && !existsSync(file); i++) await sleep(25);
  assert.ok(existsSync(file), `${file} appeared`);
}

// The check says it started, waits for `go`, and judges the tree as it was when it started.
const SLOW = 'broken=0; [ -e broken ] && broken=1; touch started; while [ ! -e go ]; do sleep 0.05; done; exit $broken\n';

test('an edit made while a passing check runs is checked at the next stop', POSIX, async () => {
  const repo = makeRepo('edit-during-pass', SLOW);
  edit('pass', repo);
  const first = stopAsync('pass', repo);
  await until(join(repo, 'started'));
  writeFileSync(join(repo, 'broken'), '');
  edit('pass', repo);
  writeFileSync(join(repo, 'go'), '');
  assert.equal((await first).status, 0, 'the tree it judged was fine');
  assert.equal(stop('pass', repo).status, 2, 'the broken edit is not forgotten');
});

test('an edit made while a failing check runs starts a new count', POSIX, async () => {
  const repo = makeRepo('edit-during-fail', SLOW);
  writeFileSync(join(repo, 'go'), '');
  writeFileSync(join(repo, 'broken'), '');
  edit('fail', repo);
  assert.match(stop('fail', repo).stderr, /failure 1 of 3/);
  assert.match(stop('fail', repo).stderr, /failure 2 of 3/);
  rmSync(join(repo, 'go'));
  rmSync(join(repo, 'started'));
  const third = stopAsync('fail', repo);
  await until(join(repo, 'started'));
  edit('fail', repo);
  writeFileSync(join(repo, 'go'), '');
  const r = await third;
  assert.equal(r.status, 2, 'the gate does not give up on work it has not seen fail three times');
  assert.match(r.stderr, /failure 1 of 3/);
});

test('parallel stops on one failing tree count as one failure and do not end the gate', POSIX, async () => {
  const repo = makeRepo('parallel-stops', 'echo x >> runs; for i in $(seq 200); do [ $(wc -l < runs) -ge 3 ] && break; sleep 0.05; done; sleep 0.2; exit 1\n');
  edit('par', repo);
  const all = await Promise.all([1, 2, 3].map(() => stopAsync('par', repo)));
  assert.deepEqual(all.map(r => r.status), [2, 2, 2]);
  assert.equal(stop('par', repo).status, 2, 'the broken tree is still checked');
});

test('a leftover process that ignores SIGTERM is killed', POSIX, async () => {
  const repo = makeRepo('leaves-stubborn', "bash -c 'trap \"\" TERM; echo $$ > pid; while :; do sleep 0.1; done' & while [ ! -s pid ]; do sleep 0.05; done; exit 0\n");
  edit('stubborn', repo);
  assert.equal(stop('stubborn', repo).status, 0);
  const pid = Number(readFileSync(join(repo, 'pid'), 'utf8'));
  await sleep(200);
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});

test('a check that ends but leaves a background process counts by its exit status, at once', POSIX, async () => {
  for (const [name, code, expected] of [['leaves-ok', 0, 0], ['leaves-bad', 3, 2]]) {
    const repo = makeRepo(name, `sleep 60 & echo $! > pid; echo checked; exit ${code}\n`);
    edit(name, repo);
    const started = Date.now();
    const r = stop(name, repo);
    assert.equal(r.status, expected, r.stderr);
    assert.ok(Date.now() - started < 15000, 'it does not wait for the background process');
    if (code) assert.match(r.stderr, /exit 3\)[\s\S]*checked/);
    const pid = Number(readFileSync(join(repo, 'pid'), 'utf8'));
    await sleep(200);
    assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the leftover process is ended');
  }
});

test('a working directory that is a symlink into a subdirectory finds the check of its repository', POSIX, () => {
  const repo = makeRepo('linked', 'exit 7\n');
  mkdirSync(join(repo, 'pkg'));
  symlinkSync(join(repo, 'pkg'), join(root, 'lnk'));
  edit('link', join(root, 'lnk'));
  const r = stop('link', join(root, 'lnk'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /exit 7/);
});

test('an edit whose path has another letter case marks the same project on a case-insensitive file system', POSIX, t => {
  const repo = makeRepo('CaseRepo', 'exit 7\n');
  if (!existsSync(join(root, 'caserepo'))) return t.skip('case-sensitive file system');
  edit('case', root, { tool_input: { file_path: join(root, 'caserepo', 'a') } });
  assert.equal(stop('case', repo).status, 2);
});
