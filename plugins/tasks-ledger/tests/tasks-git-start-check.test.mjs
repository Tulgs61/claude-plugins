// What prepare, status and cleanup refuse so that a run does not start, or end, on a false footing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SCRIPT, sandbox, task } from './helpers/git-sandbox.mjs';

test('prepare refuses a verify.cmd that is committed here but not on the ref the tasks start from', t => {
  const sb = sandbox(t, { tasks: [task('T1', ['a/**'])] });
  sb.git(sb.repo, 'rm', '-q', '.claude/verify.cmd');
  sb.git(sb.repo, 'commit', '-qm', 'no check');
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  sb.commit(sb.repo, '.claude/verify.cmd', 'true\n');
  const r = sb.run('prepare', 'run-aaaa');
  assert.equal(r.ok, false);
  assert.match(r.error, /verify\.cmd is missing or empty on origin\/main, where the tasks start; push it there/);
  assert.equal(existsSync(sb.lockFile), false, 'a refused prepare leaves no lock');
  assert.equal(sb.tryGit(sb.repo, 'rev-parse', '-q', '--verify', 'refs/heads/task/demo/integration'), 1);

  sb.commit(sb.repo, '.claude/verify.cmd', ' \n', 'emptied');
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  assert.match(sb.run('prepare', 'run-aaaa').error, /missing or empty on origin\/main/);

  sb.commit(sb.repo, '.claude/verify.cmd', 'true\n', 'back');
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  assert.equal(sb.ok('prepare', 'run-aaaa').start, 'origin/main');
});

test('a merged task cannot be set to blocked: its work is in the integration branch', t => {
  const sb = sandbox(t, { tasks: [task('T1', ['a/**']), task('T2', ['b/**'], ['T1'])] });
  sb.ok('prepare', 'run-aaaa');
  sb.complete('T1');
  const before = sb.taskOf('T1');
  const r = sb.run('status', 'T1', 'blocked', 'merge failed: answer lost');
  assert.equal(r.ok, false);
  assert.equal(r.merged, true);
  assert.match(r.error, /T1 is already merged/);
  assert.deepEqual(sb.taskOf('T1'), before);
  sb.ok('worktree', 'T2');
});

test('cleanup keeps the branches an unfinished task still starts from', t => {
  const sb = sandbox(t, { tasks: [task('T1', ['a/**']), task('T2', ['b/**'], ['T1']), task('T3', ['c/**'], ['T1', 'T4']), task('T4', ['d/**'])] });
  sb.ok('prepare', 'run-aaaa');
  sb.complete('T1');
  sb.complete('T4');
  sb.ok('worktree', 'T3');
  sb.ok('status', 'T3', 'blocked', 'x');
  sb.ok('finish', 'stopped', 'x', 'run-aaaa');
  sb.git(sb.repo, 'merge', '-q', '--no-edit', 'task/demo/integration');
  sb.git(sb.repo, 'merge', '-q', '--no-edit', 'task/demo/T3-base');
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');

  const kept = Object.fromEntries(sb.ok('cleanup').kept.map(k => [k.branch, k.reason]));
  assert.equal(kept['task/demo/T1'], 'needed by T2, T3');
  assert.equal(kept['task/demo/T4'], 'needed by T3');
  assert.equal(kept['task/demo/T3-base'], 'needed by T3');
  sb.ok('prepare', 'run-bbbb');
  sb.ok('worktree', 'T2');
  sb.ok('worktree', 'T3');
});

// A prepare whose setup runs until `go` exists; answers once its setup has started.
async function slowPrepare(sb, runId) {
  const [started, go] = ['started', 'go'].map(name => path.join(sb.repo, '.git', name));
  const child = spawn(process.execPath, [SCRIPT, 'prepare', sb.ledgerFile, runId], { cwd: sb.repo, env: { ...sb.env, SETUP_STARTED: started, SETUP_GO: go } });
  let out = '';
  child.stdout.on('data', d => (out += d));
  const ended = new Promise(resolve => child.on('close', () => resolve(JSON.parse(out))));
  for (let i = 0; i < 400 && !existsSync(started); i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(existsSync(started), 'setup has started');
  return () => (writeFileSync(go, ''), ended);
}
const SLOW_SETUP = 'touch "$SETUP_STARTED"; while [ ! -e "$SETUP_GO" ]; do sleep 0.05; done';

test('a second prepare of the same run, or a takeover, does not run beside one whose setup still runs', async t => {
  const sb = sandbox(t, { tasks: [task('T1', ['a/**'])], setup: SLOW_SETUP });
  const finish = await slowPrepare(sb, 'run-aaaa');
  assert.match(sb.run('prepare', 'run-aaaa').error, /an earlier prepare of run-aaaa is still running \(process \d+\)/);
  const other = sb.run('prepare', 'run-bbbb', 'takeover');
  assert.equal(other.locked, true);
  assert.match(other.error, /still being prepared \(process \d+\); try again once that has ended/);
  assert.equal((await finish()).ok, true, 'the first one is not disturbed');
  assert.equal(JSON.parse(readFileSync(sb.lockFile, 'utf8')).runId, 'run-aaaa');
});

test('a prepare that outlives its run changes nothing', async t => {
  const sb = sandbox(t, { tasks: [task('T1', ['a/**'])], setup: SLOW_SETUP });
  const finish = await slowPrepare(sb, 'run-aaaa');
  sb.ok('finish', 'paused', 'usage limit', 'run-aaaa');
  const before = readFileSync(sb.ledgerFile, 'utf8');
  const r = await finish();
  assert.equal(r.ok, false);
  assert.match(r.error, /run-aaaa no longer holds the ledger's lock/);
  assert.equal(readFileSync(sb.ledgerFile, 'utf8'), before, 'the ledger still says paused');
  assert.equal(existsSync(sb.lockFile), false);
});
