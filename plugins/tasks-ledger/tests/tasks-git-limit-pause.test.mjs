// Helper side of the usage-limit pause: `lock` tells the engine whether its run still holds the ledger
// after a wait, `finish paused` records a paused run and frees its lock, `worktree` reports work an
// interrupted attempt left uncommitted, and `ops-detach.js resume` keeps a result that finished while
// nobody waited for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandbox, task } from './helpers/git-sandbox.mjs';

const DETACH = fileURLToPath(new URL('../scripts/ops-detach.js', import.meta.url));
const detach = (...args) => spawnSync(process.execPath, [DETACH, ...args], { encoding: 'utf8' });

test('lock: held and refreshed while it names the run, not held once another run took it', t => {
  const sb = sandbox(t, { tasks: [task('T1')] });
  sb.ok('prepare', 'run-one');
  const before = JSON.parse(readFileSync(sb.lockFile, 'utf8'));
  writeFileSync(sb.lockFile, JSON.stringify({ ...before, at: before.at - 5 * 60 * 60 * 1000 }) + '\n');
  assert.deepEqual(sb.ok('lock', 'run-one'), { ok: true, held: true, holder: 'run-one' });
  const after = JSON.parse(readFileSync(sb.lockFile, 'utf8'));
  assert.ok(after.at > before.at - 60 * 1000, 'the stale-looking lock was refreshed');
  writeFileSync(sb.lockFile, JSON.stringify({ ...after, runId: 'run-two' }) + '\n');
  assert.deepEqual(sb.ok('lock', 'run-one'), { ok: true, held: false, holder: 'run-two' });
  assert.equal(JSON.parse(readFileSync(sb.lockFile, 'utf8')).runId, 'run-two', 'a foreign lock is left alone');
  assert.equal(sb.run('lock', 'x').ok, false, 'a bad run id is refused');
});

test('finish paused records the pause and removes the run lock; prepare resumes in_progress tasks as todo', t => {
  const sb = sandbox(t, { tasks: [task('T1')] });
  sb.ok('prepare', 'run-one');
  sb.ok('worktree', 'T1');
  const r = sb.ok('finish', 'paused', 'paused: agents unavailable', 'run-one');
  assert.equal(r.runStatus, 'paused');
  const L = sb.ledger();
  assert.equal(L.runStatus, 'paused');
  assert.equal(L.stopReason, 'paused: agents unavailable');
  assert.equal(existsSync(sb.lockFile), false);
  assert.equal(sb.taskOf('T1').status, 'in_progress');
  sb.ok('prepare', 'run-two');
  assert.equal(sb.taskOf('T1').status, 'todo');
  assert.equal(sb.ledger().runStatus, 'running');
});

test('worktree reports uncommitted work an interrupted attempt left behind', t => {
  const sb = sandbox(t, { tasks: [task('T1')] });
  sb.ok('prepare', 'run-one');
  const w = sb.ok('worktree', 'T1');
  assert.equal(w.dirty, false);
  sb.write(w.worktree, 'half-done.txt', 'x\n');
  assert.equal(sb.ok('worktree', 'T1').dirty, true);
});

test('ops-detach resume keeps a finished result for wait; start would run the command again', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ops-detach-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'count.js');
  const marker = path.join(dir, 'count.txt');
  writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(marker)}, 'x'); console.log('{"ok":true}');\n`);
  const out = path.join(dir, 'run.out');
  assert.match(detach('start', out, script, 'verify').stdout, /^STARTED/);
  const deadline = Date.now() + 20000;
  while (!existsSync(`${out}.done`) && Date.now() < deadline) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},100)']);
  assert.equal(existsSync(`${out}.done`), true, 'the detached run finished');
  assert.equal(detach('resume', out, script, 'verify').stdout.trim(), 'DONE');
  assert.equal(detach('wait', out).stdout.trim(), '{"ok":true}');
  assert.equal(readFileSync(marker, 'utf8'), 'x', 'the command ran once');
  assert.match(detach('resume', out, script, 'verify').stdout, /^STARTED/, 'without a result, resume starts the command');
});
