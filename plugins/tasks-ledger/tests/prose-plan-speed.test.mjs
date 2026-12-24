// 0.11.0: the planning rules that keep a run short (tasks-plan) and what tasks-run shows of them. The
// prose is checked for key terms and commands, not for whole sentences.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const PLAN = read('../skills/tasks-plan/SKILL.md');
const RUN = read('../skills/tasks-run/SKILL.md');

const flat = text => text.replace(/\s+/g, ' ');
function section(text, heading) {
  const start = text.indexOf(`\n## ${heading}`);
  assert.ok(start >= 0, `section ${heading} exists`);
  const rest = text.slice(start + 4);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
}
// One top-level bullet that starts with `- <head>`, with its continuation lines.
function bullet(text, head) {
  const start = text.indexOf(`\n- ${head}`);
  assert.ok(start >= 0, `bullet ${head} exists`);
  const rest = text.slice(start + 1);
  const end = rest.slice(1).search(/\n(?:- |\n|\d+\. )/);
  return flat(end < 0 ? rest : rest.slice(0, end + 1));
}

const SHAPE = section(PLAN, '3. Shape the tasks');
const RUN_LEVEL = section(PLAN, '4. Run-level fields');
const REPLY = section(PLAN, '5. Validate and reply');

test('suite is left out when verify.cmd already runs the same tests', () => {
  const s = bullet(RUN_LEVEL, '`suite`');
  assert.match(s, /`\.claude\/verify\.cmd`/);
  assert.match(s, /leave it out/i);
  assert.match(s, /no real databases, external services, deployments or paid APIs/, 'the safety rule stays');
});

test('proof is targeted, with the whole check only when nothing narrower shows the acceptance', () => {
  const s = bullet(SHAPE, '`proof`');
  assert.match(s, /targeted/);
  assert.match(s, /`\.claude\/verify\.cmd`/);
  assert.match(s, /only when nothing narrower/);
});

test('files are as narrow as the task allows, tests included', () => {
  const s = bullet(SHAPE, '`files`');
  assert.match(s, /narrow/);
  assert.match(s, /`src\/\*\*`/);
  assert.match(s, /test files/);
});

test('shared documentation goes into one closing task, unless verify.cmd needs it earlier', () => {
  const s = bullet(SHAPE, 'Shared documentation');
  assert.match(s, /one closing task/);
  assert.match(s, /`dependsOn`/);
  assert.match(s, /Exception/);
  assert.match(bullet(REPLY, 'the closing documentation task'), /retry <Tn>/);
});

test('maxParallel follows the widest round up to 8, never against the user or an existing value', () => {
  const s = bullet(RUN_LEVEL, '`maxParallel`');
  assert.match(s, /widest round/);
  assert.match(s, /at most 8/);
  assert.match(s, /user/);
  assert.match(s, /existing value/);
  assert.match(s, /port|database/, 'names when the check cannot run several times at once');
  assert.doesNotMatch(s, /Set it only when the user asks/);
});

test('verifyParallel stays the user\'s choice and is pointed out with the parallel tasks', () => {
  assert.match(bullet(RUN_LEVEL, '`verifyParallel`'), /only when the user asks/);
  const s = bullet(REPLY, 'how many tasks run at once');
  assert.match(s, /`verifyParallel`/);
  assert.match(s, /one at a time/);
});

test('verifyPassed is the helper\'s: never written by the planner', () => {
  assert.match(flat(PLAN), /`verifyPassed`[^.]*never/);
});

test('tasks-run shows the parallel numbers before the go, and Add follows the planning rules', () => {
  const approve = flat(section(RUN, 'New run').match(/\n3\. [\s\S]*?(?=\n4\. )/)[0]);
  assert.match(approve, /`maxParallel`/);
  assert.match(approve, /`verifyParallel`/);
  assert.match(approve, /each implementer/i);
  const add = flat(section(RUN, 'Add').match(/\n1\. [\s\S]*?(?=\n2\. )/)[0]);
  assert.match(add, /targeted/);
  assert.match(add, /documentation/);
  assert.match(add, /`dependsOn`/);
});
