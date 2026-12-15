// tasks-git.js never prunes every worktree registration: before `git worktree add` it drops only a
// registration whose directory is missing and that is registered at the target path or holds the
// target branch. Other missing worktrees (one on an unmounted volume, say) keep their registration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TOPIC, sandbox, task } from './helpers/git-sandbox.mjs';

// The registered worktrees as [{ path, branch }], from git itself.
function registered(sb) {
  const list = [];
  for (const line of sb.git(sb.repo, 'worktree', 'list', '--porcelain').split('\n')) {
    if (line.startsWith('worktree ')) list.push({ path: line.slice('worktree '.length), branch: null });
    else if (line.startsWith('branch refs/heads/')) list.at(-1).branch = line.slice('branch refs/heads/'.length);
  }
  return list;
}
const sameFile = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const isRegistered = (sb, p) => registered(sb).some(w => sameFile(w.path, p));

// A worktree outside .claude/worktrees whose directory then disappears, as on an unmounted volume.
function missingOutside(sb, name, branch) {
  const dir = path.join(sb.tmp, 'volume', name);
  sb.git(sb.repo, 'worktree', 'add', '-q', '-b', branch, dir, 'main');
  rmSync(dir, { recursive: true, force: true });
  assert.equal(isRegistered(sb, dir), true);
  return dir;
}

test('a missing worktree outside .claude/worktrees keeps its registration through prepare and worktree', t => {
  const sb = sandbox(t, { tasks: [task('T1'), task('T2', [], ['T1']), task('T3', [], ['T1', 'T2'])] });
  const away = missingOutside(sb, 'away', 'feature/away');
  sb.ok('prepare', 'run-one');
  assert.equal(isRegistered(sb, away), true, 'prepare kept it');
  sb.complete('T1');
  sb.complete('T2');
  // T3 has two prerequisites, so worktree also builds its combined base in a temporary worktree.
  const w = sb.ok('worktree', 'T3');
  assert.equal(existsSync(w.worktree), true);
  assert.equal(isRegistered(sb, away), true, 'worktree and the combined base kept it');
  assert.equal(registered(sb).find(x => sameFile(x.path, away)).branch, 'feature/away');
});

test('a task branch registered at a moved, missing path is placed again by worktree', t => {
  const sb = sandbox(t, { tasks: [task('T1')] });
  const away = missingOutside(sb, 'away', 'feature/away');
  sb.ok('prepare', 'run-one');
  const moved = missingOutside(sb, 'moved', `task/${TOPIC}/T1`);
  const w = sb.ok('worktree', 'T1');
  assert.ok(sameFile(w.worktree, path.join(sb.repo, '.claude', 'worktrees', `${TOPIC}-T1`)), w.worktree);
  assert.equal(existsSync(w.worktree), true);
  assert.equal(sb.git(w.worktree, 'rev-parse', '--abbrev-ref', 'HEAD'), `task/${TOPIC}/T1`);
  assert.equal(isRegistered(sb, moved), false, 'the stale registration of the task branch is gone');
  assert.equal(isRegistered(sb, away), true, 'the unrelated one stays');
});

test('a missing integration worktree registered at its own path is placed again by prepare', t => {
  const sb = sandbox(t, { tasks: [task('T1')] });
  const away = missingOutside(sb, 'away', 'feature/away');
  const first = sb.ok('prepare', 'run-one');
  rmSync(first.integration, { recursive: true, force: true });
  assert.equal(isRegistered(sb, first.integration), true);
  const again = sb.ok('prepare', 'run-one');
  assert.ok(sameFile(again.integration, first.integration));
  assert.equal(existsSync(again.integration), true);
  assert.equal(sb.git(again.integration, 'rev-parse', '--abbrev-ref', 'HEAD'), `task/${TOPIC}/integration`);
  assert.equal(isRegistered(sb, away), true);
});
