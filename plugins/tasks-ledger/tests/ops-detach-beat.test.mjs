// ops-detach.js claims a run by creating <out>.beat exclusively: two starts at the same moment start one
// runner, a stale heartbeat (dead runner) is taken over, and a fresh one is never removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, statSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DETACH = fileURLToPath(new URL('../scripts/ops-detach.js', import.meta.url));
const detach = (...args) => spawnSync(process.execPath, [DETACH, ...args], { encoding: 'utf8' });
const detachAsync = (...args) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [DETACH, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
    let stdout = '';
    child.stdout.on('data', d => (stdout += d));
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout }));
  });

function scratch(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ops-detach-beat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A script that records each run in `marker` and answers after a while.
function countingScript(dir, marker) {
  const script = path.join(dir, 'slow.js');
  writeFileSync(
    script,
    `const fs = require('fs'); fs.appendFileSync(${JSON.stringify(marker)}, 'x'); setTimeout(() => console.log('{"ok":true}'), 1500);\n`
  );
  return script;
}

test('two starts at the same moment start one runner', async t => {
  const dir = scratch(t);
  for (let round = 0; round < 4; round++) {
    const marker = path.join(dir, `count-${round}.txt`);
    const script = countingScript(dir, marker);
    const out = path.join(dir, `run-${round}.out`);
    const answers = await Promise.all([detachAsync('start', out, script), detachAsync('start', out, script)]);
    const lines = answers.map(a => a.stdout.trim()).sort();
    assert.match(lines[0], /^RUNNING$/, `round ${round}: ${lines}`);
    assert.match(lines[1], /^STARTED \d+$/, `round ${round}: ${lines}`);
    assert.equal(detach('wait', out).stdout.trim(), '{"ok":true}');
    assert.equal(readFileSync(marker, 'utf8'), 'x', `round ${round}: the command ran once`);
  }
  assert.deepEqual(readdirSync(dir).filter(f => f.includes('.beat')), [], 'no heartbeat is left behind');
});

test('a fresh heartbeat is never removed: start prints RUNNING and leaves it as it is', t => {
  const dir = scratch(t);
  const marker = path.join(dir, 'count.txt');
  const script = countingScript(dir, marker);
  const out = path.join(dir, 'run.out');
  writeFileSync(`${out}.beat`, 'someone else');
  const before = statSync(`${out}.beat`, { bigint: true });
  assert.equal(detach('start', out, script).stdout.trim(), 'RUNNING');
  const after = statSync(`${out}.beat`, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(readFileSync(`${out}.beat`, 'utf8'), 'someone else');
  assert.equal(existsSync(marker), false, 'nothing was started');
  assert.deepEqual(readdirSync(dir).filter(f => f.includes('.stale')), []);
});

test('a stale heartbeat is taken over: start renames it aside, claims a new one and runs', t => {
  const dir = scratch(t);
  const marker = path.join(dir, 'count.txt');
  const script = countingScript(dir, marker);
  const out = path.join(dir, 'run.out');
  writeFileSync(`${out}.beat`, 'dead runner');
  const old = new Date(Date.now() - 10 * 60 * 1000);
  utimesSync(`${out}.beat`, old, old);
  assert.match(detach('start', out, script).stdout, /^STARTED \d+/);
  assert.equal(readFileSync(`${out}.beat`, 'utf8'), '', 'the heartbeat is a new file');
  assert.ok(Date.now() - statSync(`${out}.beat`).mtimeMs < 60 * 1000, 'and fresh');
  assert.equal(detach('start', out, script).stdout.trim(), 'RUNNING', 'the new heartbeat holds a second start off');
  assert.equal(detach('wait', out).stdout.trim(), '{"ok":true}');
  assert.equal(readFileSync(marker, 'utf8'), 'x');
  assert.deepEqual(readdirSync(dir).filter(f => f.includes('.beat')), [], 'neither the heartbeat nor the old one is left');
});
