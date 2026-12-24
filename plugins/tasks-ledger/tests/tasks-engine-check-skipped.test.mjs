// 0.11.0: a merge whose combined check was skipped says so in the task's note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { task } from './helpers/git-sandbox.mjs';
import { runEngine } from './helpers/relay.mjs';

const noteWith = async answer => {
  const { result } = await runEngine([task('T1', ['src/**'])], { answers: { merge: () => answer } });
  return result.results.find(r => r.id === 'T1').note;
};

test('the note names a skipped combined check, and nothing otherwise', async () => {
  assert.equal(await noteWith({ ok: true, sha: 'def456', checkSkipped: true }), 'merged @ def456, combined check skipped');
  assert.equal(await noteWith({ ok: true, sha: 'def456' }), 'merged @ def456');
});
