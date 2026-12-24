#!/usr/bin/env node
// Repo check, run by .claude/verify.cmd: leak scan, JSON validity, JS syntax, node tests.
// Exit 0 = clean. Every failure is printed; the first one does not hide the rest.
//
// Leak scan: the patterns are private, so they are not in this file. They live in
// .claude/private/leaks.txt (ignored by git), one pattern per line:
//   /source/flags   regex literal form (the g and y flags are dropped)
//   source          anything else, compiled case-insensitive
// Blank lines and lines starting with # are ignored. The file is looked up under the current
// worktree root first, then under the main checkout, so a task worktree uses the main checkout's file.
// Without a file the leak scan is skipped with a notice; the other checks still run.
// Findings name the pattern by its line number in leaks.txt, never by its text.
//
// It checks the whole repository, from whichever of its directories it is started.
//
// --only <dir>  run only the tests under <dir>, relative to the repository root (the leak, JSON and syntax
//               checks still cover every file). A <dir> without test files is a failure.
// --no-validate skip the plugin validation below.
//
// Plugin validation: in a repository with .claude-plugin/marketplace.json, the same checks as CI's
// "validate plugins" job run when a Claude Code CLI of MIN_CLI or later is found (`claude` on PATH, else
// the newest CLI bundled with the Claude desktop app on macOS): `claude plugin validate --strict` for
// the marketplace and every plugin, and `claude plugin test` for plugins with a hooks module. Without
// such a CLI they are skipped with one notice, so a push is not the first place they run.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MIN_CLI = [2, 1, 335];

const LEAKS_REL = path.join('.claude', 'private', 'leaks.txt');
const problems = [];
const onlyAt = process.argv.indexOf('--only');
const only = onlyAt === -1 ? null : (process.argv[onlyAt + 1] || '').replace(/\/+$/, '') + '/';
if (only === '/') {
  console.error('verify: --only needs a directory');
  process.exit(2);
}

const git = args => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

const top = git(['rev-parse', '--show-toplevel']);
if (top) process.chdir(top);

function findLeaksFile() {
  const roots = [];
  if (top) roots.push(top);
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common) roots.push(path.dirname(common));
  for (const root of roots) {
    const p = path.join(root, LEAKS_REL);
    if (existsSync(p)) return p;
  }
  return null;
}

function loadLeaks(file) {
  const leaks = [];
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      const lit = /^\/(.*)\/([a-z]*)$/.exec(line);
      try {
        const re = lit ? new RegExp(lit[1], lit[2].replace(/[gy]/g, '')) : new RegExp(line, 'i');
        leaks.push({ re, id: `leaks.txt line ${i + 1}` });
      } catch {
        problems.push(`invalid leak pattern at leaks.txt line ${i + 1}`);
      }
    });
  return leaks;
}

const leaksFile = findLeaksFile();
const leaks = leaksFile ? loadLeaks(leaksFile) : [];
if (!leaksFile) console.log('verify: no .claude/private/leaks.txt, leak scan skipped');

// -z: without it git quotes names with non-ASCII characters, and the quoted name opens no file.
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);

for (const f of files) {
  let text;
  try {
    text = readFileSync(f, 'utf8');
  } catch {
    continue; // deleted in the working tree
  }
  text.split('\n').forEach((line, i) => {
    for (const { re, id } of leaks) if (re.test(line)) problems.push(`leak (${id}) at ${f}:${i + 1}`);
  });
  if (f.endsWith('.json')) {
    try {
      JSON.parse(text);
    } catch (e) {
      problems.push(`invalid JSON ${f}: ${e.message}`);
    }
  }
  if (/\.(js|mjs|cjs)$/.test(f) && !/^plugins\/[^/]+\/workflows\//.test(f)) {
    // Workflow scripts use top-level return/await inside the workflow runtime; they are checked by their tests.
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`syntax ${f}: ${(r.stderr || '').trim().split('\n').slice(0, 3).join(' | ')}`);
  }
}

// Explicit list from git, so tests inside .claude/worktrees/ (ignored) never run from the main checkout.
const tests = files.filter(f => /\.test\.(js|mjs|cjs)$/.test(f) && (!only || f.startsWith(only)));
if (tests.length) {
  const t = spawnSync(process.execPath, ['--test', ...tests], { stdio: 'inherit' });
  if (t.status !== 0) problems.push(`node --test exited ${t.status}`);
} else if (only) {
  problems.push(`--only ${only.slice(0, -1)}: no test files under that directory`);
}

const version = cli => {
  const r = spawnSync(cli, ['--version'], { encoding: 'utf8', timeout: 20000 });
  const m = r.status === 0 && /(\d+)\.(\d+)\.(\d+)/.exec(r.stdout || '');
  return m ? m.slice(1, 4).map(Number) : null;
};
const atLeast = (v, min) => {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
};

// `claude` on PATH when new enough, else the newest desktop-bundled CLI that is; null when none is.
function findCli() {
  const candidates = ['claude'];
  const bundled = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code');
  if (process.platform === 'darwin' && existsSync(bundled)) {
    for (const ver of readdirSync(bundled)) {
      const dir = path.join(bundled, ver);
      let builds = [];
      try {
        builds = readdirSync(dir);
      } catch {
        continue;
      }
      for (const b of builds) candidates.push(path.join(dir, b, 'claude.app', 'Contents', 'MacOS', 'claude'));
    }
  }
  let best = null;
  for (const cli of candidates) {
    if (cli !== 'claude' && !existsSync(cli)) continue;
    const v = version(cli);
    if (v && atLeast(v, MIN_CLI) && (!best || atLeast(v, best.v))) best = { cli, v };
  }
  return best;
}

if (!process.argv.includes('--no-validate') && existsSync(path.join('.claude-plugin', 'marketplace.json'))) {
  const found = findCli();
  if (!found) {
    console.log(`verify: no Claude Code CLI ${MIN_CLI.join('.')} or later found, plugin validation skipped`);
  } else {
    const plugins = existsSync('plugins')
      ? readdirSync('plugins', { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join('plugins', d.name))
      : [];
    for (const target of ['.', ...plugins]) {
      const r = spawnSync(found.cli, ['plugin', 'validate', '--strict', target], { encoding: 'utf8', timeout: 120000 });
      if (r.status !== 0) {
        const lines = `${r.stdout || ''}\n${r.stderr || ''}`.split('\n').filter(l => /error|✘|⚠/.test(l)).slice(0, 8);
        problems.push(`plugin validate --strict ${target} failed:\n  ${lines.join('\n  ')}`);
      }
      const hooks = path.join(target, 'hooks', 'hooks.json');
      if (target !== '.' && existsSync(hooks) && readFileSync(hooks, 'utf8').includes('"modules"')) {
        const t = spawnSync(found.cli, ['plugin', 'test', target], { encoding: 'utf8', timeout: 300000 });
        if (t.status !== 0) problems.push(`plugin test ${target} failed:\n  ${`${t.stdout || ''}${t.stderr || ''}`.trim().split('\n').slice(-8).join('\n  ')}`);
      }
    }
    console.log(`verify: plugins validated with Claude Code ${found.v.join('.')}`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`verify: ${files.length} files clean, tests passed`);
