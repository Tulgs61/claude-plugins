'use strict';
// Spec rev 7, amendments 1 (no directory change before arming), 2 (same-file check, done by the script's
// --handover since session-handover 0.3.2), 3 (quoting) and 4 (whole-sequence tests). The marker is armed through a real shell, so PWD is set as a shell sets
// it, and the outcome is judged by running the SessionStart hook.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN = path.resolve(__dirname, '..');
const ARM = path.join(PLUGIN, 'scripts', 'fresh-marker.js');
const HOOK = path.join(PLUGIN, 'hooks', 'session-start-context.js');
const SKILL = fs.readFileSync(path.join(PLUGIN, 'skills', 'fresh', 'SKILL.md'), 'utf8');
const SH = { skip: process.platform === 'win32' && 'needs /bin/sh and symlinks' };

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-marker-rev7-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const HANDOVER = '# Handover: rev7\n\n## Next action\nRUN-THE-NEXT-STEP\n\n## Traps\nnone\n';

let n = 0;
// A repository at <dir>/real/<name>, reached through the symlink <dir>/link.
function sandbox(name = 'repo') {
  const dir = path.join(base, `case-${++n}`);
  const repo = path.join(dir, 'real', name);
  const link = path.join(dir, 'link');
  const tmp = path.join(dir, 'tmp');
  const home = path.join(dir, 'home');
  for (const d of [path.join(repo, '.git'), tmp, home]) fs.mkdirSync(d, { recursive: true });
  fs.symlinkSync(repo, link);
  const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
  delete env.PWD;
  return { dir, repo, link, tmp, env };
}

// Arms the marker the way the skill does: the bare command, in the shell's current directory.
// `cd` here only stands in for the session's shell already being in `dir`; it sets PWD logically.
function arm(env, dir, ...extra) {
  return spawnSync('/bin/sh', ['-c', 'cd "$1" && shift && exec "$@"', 'sh', dir, process.execPath, ARM, ...extra], { env, encoding: 'utf8' });
}

function hook(env, cwd) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ source: 'clear', cwd }), env, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(r.status, 0, r.stderr);
  if (r.stdout === '') return '';
  return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}

const SUCCESS = /^fresh marker armed for (.+) \((.+)\)$/m;
const q = s => `'${s.replace(/'/g, `'\\''`)}'`;

function codeBlocks(text) {
  return [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(b => b[1]);
}
const STEP3 = SKILL.slice(SKILL.indexOf('**Set the marker.**'), SKILL.indexOf('4. **'));
const ARM_LINE = 'node "${CLAUDE_PLUGIN_ROOT}/scripts/fresh-marker.js" --handover \'<HANDOVER.md written in step 2>\'';

// Runs the skill's arm command from `dir` with the placeholder filled in, quoted as amendment 3
// requires, through a real shell. Answers the script's result.
function armChecked(env, dir, written) {
  const cmd = ARM_LINE.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN.replace(/"/g, '\\"'))
    .replace(/'<HANDOVER\.md written in step 2>'/, () => q(written))
    .replace(/^node /, () => `${q(process.execPath)} `);
  return spawnSync('/bin/sh', ['-c', `cd "$1" && ${cmd}`, 'sh', dir], { env, encoding: 'utf8' });
}

// --- Amendment 4: the whole sequence, judged by the hook ---

test('amendment 4: armed from a symlinked repository, a clear through the symlink resumes', SH, () => {
  const { repo, link, env } = sandbox();
  fs.writeFileSync(path.join(repo, 'HANDOVER.md'), HANDOVER);
  const r = arm(env, link);
  assert.equal(r.status, 0, r.stderr);
  const ctx = hook(env, link);
  assert.match(ctx, /Continuing from /);
  assert.match(ctx, /RUN-THE-NEXT-STEP/);
});

test('amendment 4: armed from a nested directory under the symlink, the clear still resumes', SH, () => {
  const { repo, link, env } = sandbox();
  fs.writeFileSync(path.join(repo, 'HANDOVER.md'), HANDOVER);
  fs.mkdirSync(path.join(repo, 'src'));
  assert.equal(arm(env, path.join(link, 'src')).status, 0);
  assert.match(hook(env, link), /Continuing from /);
});

test('amendment 4: a marker armed for another repository does not resume', SH, () => {
  const { repo, link, env } = sandbox();
  fs.writeFileSync(path.join(repo, 'HANDOVER.md'), HANDOVER);
  const other = path.join(path.dirname(repo), 'other');
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  fs.writeFileSync(path.join(other, 'HANDOVER.md'), HANDOVER);
  assert.equal(arm(env, other).status, 0);
  assert.doesNotMatch(hook(env, link), /Continuing from/);
  assert.doesNotMatch(hook(env, repo), /Continuing from/);
});

test('amendment 4: a path with a single quote survives the whole sequence', SH, () => {
  const { repo, link, env } = sandbox("it's repo");
  fs.writeFileSync(path.join(repo, 'HANDOVER.md'), HANDOVER);
  assert.equal(arm(env, link).status, 0);
  assert.match(hook(env, link), /Continuing from /);
});

// --- Amendment 1: no directory change before arming ---

test('amendment 1: the skill arms with the bare command and no cd', () => {
  const blocks = codeBlocks(SKILL);
  const armBlock = blocks.find(b => b.includes('scripts/fresh-marker.js'));
  assert.ok(armBlock, 'a code block runs the marker script');
  assert.deepEqual(armBlock.split('\n').map(l => l.trim()).filter(Boolean), [ARM_LINE]);
  for (const b of codeBlocks(STEP3)) assert.doesNotMatch(b, /(^|[\s;&|(])cd(\s|$)/m, b);
  assert.match(STEP3, /Do not `cd`/);
});

// --- Amendment 2: same-file check by identity ---

test('amendment 2: the skill lets the script compare the HANDOVER.md files by identity, never as strings', () => {
  assert.match(STEP3, /by identity/);
  assert.match(STEP3, /never compare paths as strings\s+yourself/);
  assert.doesNotMatch(STEP3, /-ef/, 'the shell check moved into the script');
});

test('amendment 2: a failed arm sends the user to /pickup after /clear', () => {
  assert.match(STEP3, /Anything else is a\s+failed arm/);
  assert.match(STEP3, /run `\/clear` and then continue with `\/pickup`/);
});

test('amendment 2: the check holds across a symlink and refuses another repository', SH, () => {
  const { repo, link, env } = sandbox("it's repo");
  fs.writeFileSync(path.join(repo, 'HANDOVER.md'), HANDOVER);
  // The skill wrote the file under the root git prints, which has symlinks resolved.
  const written = path.join(fs.realpathSync(repo), 'HANDOVER.md');
  const r = armChecked(env, link, written);
  assert.equal(r.status, 0, r.stderr);
  const m = r.stdout.match(SUCCESS);
  assert.ok(m);
  assert.equal(m[1], link, 'the success line keeps the symlinked spelling');
  assert.match(hook(env, link), /Continuing from /);

  const other = path.join(path.dirname(repo), 'other');
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  fs.writeFileSync(path.join(other, 'HANDOVER.md'), HANDOVER);
  const o = armChecked(env, other, written);
  assert.equal(o.status, 3, 'an equal-content file elsewhere is not the same file');
  assert.doesNotMatch(o.stdout, SUCCESS);
  assert.match(o.stderr, /no marker armed/);
  assert.doesNotMatch(hook(env, other), /Continuing from/, 'nothing was armed for the other repository');
});

test('amendment 2: the check holds across letter case on a case-insensitive file system', SH, (t) => {
  const { repo, env } = sandbox('casedrepo');
  fs.writeFileSync(path.join(repo, 'HANDOVER.md'), HANDOVER);
  const upper = path.join(path.dirname(repo), 'CASEDREPO');
  if (!fs.existsSync(upper)) return t.skip('case-sensitive file system');
  assert.equal(armChecked(env, upper, path.join(repo, 'HANDOVER.md')).status, 0);
});

test('amendment 2: a missing handover file is never the same file', SH, () => {
  const { repo, env } = sandbox();
  const r = armChecked(env, repo, path.join(repo, 'HANDOVER.md'));
  assert.equal(r.status, 3);
});

// --- Amendment 3: quoting ---

test('amendment 3: paths in shell commands are single-quoted with single quotes escaped', () => {
  assert.ok(codeBlocks(STEP3).some(b => b.trim() === ARM_LINE), 'the arm command single-quotes its path');
  assert.match(STEP3, /single quotes, and write each single quote inside it as `'\\''`/);
  assert.match(STEP3, /`\/a\/it's`\s+becomes `'\/a\/it'\\''s'`/);
});
