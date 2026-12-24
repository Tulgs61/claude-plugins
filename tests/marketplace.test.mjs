// Consistency checks between .claude-plugin/marketplace.json and the plugins it lists.
// Node built-ins only. Run: node --test tests/marketplace.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changelogSection } from '../.github/scripts/changelog-section.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = p => JSON.parse(readFileSync(p, 'utf8'));
const marketplace = readJson(path.join(ROOT, '.claude-plugin', 'marketplace.json'));
const entries = marketplace.plugins || [];

const isDir = p => existsSync(p) && statSync(p).isDirectory();
const isFile = p => existsSync(p) && statSync(p).isFile();
const pluginDir = entry => path.resolve(ROOT, entry.source);
const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

test('marketplace has a kebab-case name, an owner and plugin entries', () => {
  assert.match(marketplace.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.equal(typeof marketplace.owner?.name, 'string');
  assert.ok(marketplace.owner.name.length > 0);
  assert.ok(Array.isArray(entries) && entries.length > 0, 'plugins must be a non-empty array');
  const names = entries.map(e => e.name);
  assert.equal(new Set(names).size, names.length, `duplicate plugin names: ${names}`);
});

test('every directory under plugins/ is listed in the marketplace', () => {
  const dirs = readdirSync(path.join(ROOT, 'plugins'), { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort();
  const listed = entries.map(e => path.relative(path.join(ROOT, 'plugins'), pluginDir(e))).sort();
  assert.deepEqual(listed, dirs);
});

for (const entry of entries) {
  test(`${entry.name}: source dir holds a matching plugin.json and a README.md`, () => {
    assert.equal(typeof entry.source, 'string', 'source must be a relative path string');
    assert.ok(entry.source.startsWith('./'), `source must start with ./ (got ${entry.source})`);
    assert.ok(!entry.source.split('/').includes('..'), 'source must not contain ..');
    const dir = pluginDir(entry);
    assert.ok(inside(dir, ROOT), `source ${entry.source} resolves outside the repo`);
    assert.ok(isDir(dir), `missing plugin dir ${entry.source}`);

    const manifestPath = path.join(dir, '.claude-plugin', 'plugin.json');
    assert.ok(isFile(manifestPath), `missing ${entry.source}/.claude-plugin/plugin.json`);
    const manifest = readJson(manifestPath);
    assert.equal(manifest.name, entry.name, 'plugin.json name differs from the marketplace entry name');
    assert.equal(typeof entry.version, 'string', 'marketplace entry needs a version');
    assert.equal(manifest.version, entry.version, 'plugin.json version differs from the marketplace entry version');
    assert.ok(typeof entry.description === 'string' && entry.description.length > 0, 'entry needs a description');
    assert.equal(entry.description, manifest.description, 'marketplace description differs from plugin.json description');

    assert.ok(isFile(path.join(dir, 'README.md')), `missing ${entry.source}/README.md`);
  });

  const hooksPath = path.join(pluginDir(entry), 'hooks', 'hooks.json');
  if (!isFile(hooksPath)) continue;

  test(`${entry.name}: every hook in hooks/hooks.json refers to an existing file in the plugin`, () => {
    const dir = pluginDir(entry);
    const { hooks, modules } = readJson(hooksPath);
    if (modules !== undefined) {
      // A hooks module (mod): each path is relative to hooks.json itself and must stay in the plugin.
      assert.ok(Array.isArray(modules) && modules.length > 0, 'modules must be a non-empty array of paths');
      for (const m of modules) {
        assert.equal(typeof m, 'string', `module path must be a string: ${JSON.stringify(m)}`);
        const target = path.resolve(path.dirname(hooksPath), m);
        assert.ok(inside(target, dir), `module path leaves the plugin: ${m}`);
        assert.ok(isFile(target), `module refers to a missing file: ${m}`);
      }
      if (hooks === undefined) return;
    }
    assert.ok(hooks && typeof hooks === 'object', 'hooks.json needs a hooks object');
    let checked = 0;
    for (const [event, groups] of Object.entries(hooks)) {
      assert.ok(Array.isArray(groups), `${event} must be an array of matcher groups`);
      for (const group of groups) {
        for (const hook of group.hooks || []) {
          if (hook.type !== 'command') continue;
          // Exec form puts the script in args; a shell-form command string is split into words.
          const parts = [
            ...(typeof hook.command === 'string' ? hook.command.split(/\s+/) : []),
            ...(Array.isArray(hook.args) ? hook.args : []),
          ]
            .filter(p => typeof p === 'string' && p.includes('${CLAUDE_PLUGIN_ROOT}'))
            .map(p => p.replace(/^["']|["']$/g, ''));
          assert.ok(parts.length > 0, `${event} hook does not reference \${CLAUDE_PLUGIN_ROOT}: ${JSON.stringify(hook)}`);
          for (const part of parts) {
            const target = path.resolve(dir, part.replaceAll('${CLAUDE_PLUGIN_ROOT}', '.'));
            assert.ok(inside(target, dir), `${event} hook path leaves the plugin: ${part}`);
            assert.ok(isFile(target), `${event} hook refers to a missing file: ${part}`);
            checked++;
          }
        }
      }
    }
    assert.ok(checked > 0, 'hooks.json has no command hooks to check');
  });
}

// Every plugin presents itself the same way: the same manifest keys in the same order, and a README with
// the same sections in the same order.
const MANIFEST_ORDER = [
  'name', 'displayName', 'version', 'description', 'author', 'license', 'homepage', 'repository', 'keywords',
  'types', 'userConfig',
];
const README_HEADINGS = [
  '## Install', '## Requirements', '## Skills and commands', '## Configuration', '## Files it writes',
  '## Limitations', '## Security', '## Tests', '## License',
];

// The README's lines outside fenced code blocks, so that a heading inside an example does not count.
function proseLines(text) {
  const out = [];
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (m) {
      if (fence === null) fence = m[1][0];
      else if (m[1][0] === fence) fence = null;
      continue;
    }
    if (fence === null) out.push(line);
  }
  return out;
}

// The lines of the section that starts with `heading`, up to the next `## ` heading.
function sectionOf(text, heading) {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(heading);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(l => /^## /.test(l));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

for (const entry of entries) {
  const manifest = () => readJson(path.join(pluginDir(entry), '.claude-plugin', 'plugin.json'));
  const readme = () => readFileSync(path.join(pluginDir(entry), 'README.md'), 'utf8');

  test(`${entry.name}: plugin.json has a displayName`, () => {
    const { displayName } = manifest();
    assert.equal(typeof displayName, 'string', 'displayName must be a string');
    assert.ok(displayName.trim().length > 0, 'displayName must not be empty');
  });

  test(`${entry.name}: plugin.json has five to seven keywords`, () => {
    const { keywords } = manifest();
    assert.ok(Array.isArray(keywords), 'keywords must be an array');
    assert.ok(keywords.length >= 5 && keywords.length <= 7, `expected 5 to 7 keywords, got ${keywords.length}`);
    for (const k of keywords) assert.ok(typeof k === 'string' && k.length > 0, `bad keyword ${JSON.stringify(k)}`);
    assert.equal(new Set(keywords).size, keywords.length, 'duplicate keywords');
  });

  test(`${entry.name}: plugin.json keys follow the shared order`, () => {
    const keys = Object.keys(manifest());
    const unknown = keys.filter(k => !MANIFEST_ORDER.includes(k));
    assert.deepEqual(unknown, [], `keys outside the shared order: ${unknown}`);
    const expected = MANIFEST_ORDER.filter(k => keys.includes(k));
    assert.deepEqual(keys, expected);
  });

  test(`${entry.name}: README has the shared sections in the shared order`, () => {
    const lines = proseLines(readme());
    assert.equal(lines[0], `# ${entry.name}`, 'the README starts with the plugin id as its title');
    const opening = lines.slice(1).find(l => l.trim() !== '');
    assert.ok(opening && !/^(#|\||```)/.test(opening), 'an opening paragraph follows the title');
    const headings = lines.filter(l => /^## /.test(l));
    const positions = README_HEADINGS.map(h => {
      const found = headings.filter(x => x === h).length;
      assert.equal(found, 1, `expected exactly one "${h}" heading, found ${found}`);
      return headings.indexOf(h);
    });
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, `headings out of order: ${headings.join(' | ')}`);
    assert.equal(headings[0], '## Install', 'Install is the first section');
    assert.equal(headings[1], '## Requirements', 'Requirements follows Install');
    assert.equal(headings[2], '## Skills and commands', 'Skills and commands follows Requirements');
    assert.equal(headings.at(-1), '## License', 'License is the last section');
    const tail = headings.slice(headings.indexOf('## Configuration'));
    assert.deepEqual(tail, README_HEADINGS.slice(3), 'nothing else between Configuration and License');
  });

  test(`${entry.name}: README install section names ${entry.name}@${marketplace.name}`, () => {
    const install = sectionOf(readme(), '## Install');
    assert.notEqual(install, null, 'no ## Install section');
    assert.ok(install.includes('/plugin marketplace add '), 'the install section adds the marketplace');
    assert.ok(install.includes(`/plugin install ${entry.name}@${marketplace.name}`), 'the install section installs the plugin');
  });
}

// Strict SemVer 2.0.0 (the regex from semver.org): no leading zeros, no "v" prefix.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const CHANGELOG = path.join(ROOT, 'CHANGELOG.md');

for (const entry of entries) {
  test(`${entry.name}: version is strict semver`, () => {
    assert.match(String(entry.version), SEMVER, `marketplace version ${entry.version} is not semver`);
  });

  test(`${entry.name}: CHANGELOG.md has a ### [${entry.version}] entry under ## ${entry.name}`, () => {
    assert.ok(isFile(CHANGELOG), 'missing CHANGELOG.md');
    const section = changelogSection(readFileSync(CHANGELOG, 'utf8'), entry.name, entry.version);
    assert.notEqual(section, null, `no ### [${entry.version}] entry under ## ${entry.name}`);
    assert.ok(section.length > 0, `the ### [${entry.version}] entry under ## ${entry.name} is empty`);
  });
}

test('changelogSection: finds the entry only under its own plugin heading', () => {
  const text = [
    '# Changelog', '', '## alpha', '', '### [1.1.0] - 2026-01-02', '', '- alpha new', '',
    '### [1.0.0] - 2026-01-01', '', '- alpha old', '', '## beta', '', '### [2.0.0] - 2026-01-03', '', '- beta', '',
  ].join('\n');
  assert.equal(changelogSection(text, 'alpha', '1.1.0'), '- alpha new');
  assert.equal(changelogSection(text, 'alpha', '1.0.0'), '- alpha old');
  assert.equal(changelogSection(text, 'beta', '2.0.0'), '- beta');
  assert.equal(changelogSection(text, 'beta', '1.0.0'), null, 'another plugin\'s version does not count');
  assert.equal(changelogSection(text, 'alpha', '1.1'), null, 'no prefix match');
  assert.equal(changelogSection(text, 'gamma', '1.0.0'), null);
  assert.equal(changelogSection('## alpha\n### [1.0.0]\n\n## beta\n', 'alpha', '1.0.0'), '', 'an empty entry is not missing');
});

test('changelog-section.mjs CLI prints the notes and fails on a missing entry', () => {
  const script = path.join(ROOT, '.github', 'scripts', 'changelog-section.mjs');
  const [first] = entries;
  const ok = spawnSync(process.execPath, [script, first.name, first.version], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.trim().length > 0);
  const missing = spawnSync(process.execPath, [script, first.name, '999.0.0'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no ### \[999\.0\.0\] entry/);
});

// scripts/verify.mjs reads its leak patterns from .claude/private/leaks.txt. These tests run a copy of it
// in throwaway git repositories with made-up patterns; the real pattern file is never read here.
const VERIFY = path.join(ROOT, 'scripts', 'verify.mjs');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, env: cleanEnv, encoding: 'utf8' });
const gitIn = (cwd, ...args) => {
  const r = run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], cwd);
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};

function scratchRepo(t, files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'verify-leaks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  gitIn(dir, 'init', '-q');
  mkdirSync(path.join(dir, 'scripts'));
  copyFileSync(VERIFY, path.join(dir, 'scripts', 'verify.mjs'));
  writeFileSync(path.join(dir, '.gitignore'), '.claude/private/\nwt/\n');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const writeLeaks = (dir, text) => {
  mkdirSync(path.join(dir, '.claude', 'private'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'private', 'leaks.txt'), text);
};
const verifyIn = cwd => run(process.execPath, [path.join('scripts', 'verify.mjs')], cwd);

test('verify.mjs: without leaks.txt the leak scan is skipped with one notice and the rest runs', t => {
  const dir = scratchRepo(t, { 'notes.txt': 'zebra-quokka-7731\n', 'bad.json': '{' });
  const r = verifyIn(dir);
  assert.equal(r.stdout.split('\n').filter(l => l === 'verify: no .claude/private/leaks.txt, leak scan skipped').length, 1);
  assert.equal(r.status, 1, 'the JSON check must still run');
  assert.match(r.stderr, /invalid JSON bad\.json/);
  assert.doesNotMatch(r.stderr, /leak/);
});

test('verify.mjs: bare and literal patterns match, comments and blanks are ignored, the pattern text is not printed', t => {
  const dir = scratchRepo(t, { 'a.txt': 'ok\nZEBRA-QUOKKA-7731\n', 'b.txt': 'Mixed Case Wombat\nmixed case wombat\n' });
  writeLeaks(dir, '# comment line\n\nzebra-quokka-\\d+\n/Mixed Case Wombat/g\n');
  const r = verifyIn(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /leak \(leaks\.txt line 3\) at a\.txt:2/, 'bare pattern is case-insensitive');
  assert.match(r.stderr, /leak \(leaks\.txt line 4\) at b\.txt:1/);
  assert.doesNotMatch(r.stderr, /b\.txt:2/, 'literal form keeps its own flags (no i)');
  assert.doesNotMatch(r.stderr + r.stdout, /quokka|Wombat/, 'pattern text never appears in the output');
});

test('verify.mjs: an invalid pattern line is a reported problem, not a crash', t => {
  const dir = scratchRepo(t, { 'a.txt': 'fine\nnarwhal-3318\n' });
  writeLeaks(dir, 'narwhal-\\d+\n(unclosed\n/x/q\n');
  const r = verifyIn(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /leak \(leaks\.txt line 1\) at a\.txt:2/, 'the valid line still matches');
  assert.match(r.stderr, /invalid leak pattern at leaks\.txt line 2/);
  assert.match(r.stderr, /invalid leak pattern at leaks\.txt line 3/);
  assert.doesNotMatch(r.stderr, /SyntaxError|at file:/);
});

test('verify.mjs: a linked worktree uses the main checkout leaks.txt, and verify.mjs itself is scanned', t => {
  const dir = scratchRepo(t, { 'a.txt': 'clean\n' });
  writeLeaks(dir, 'platypus-0042\n');
  const wt = path.join(dir, 'wt');
  gitIn(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
  writeFileSync(path.join(wt, 'scripts', 'verify.mjs'), readFileSync(VERIFY, 'utf8') + '\n// platypus-0042\n');
  const r = verifyIn(wt);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /leak \(leaks\.txt line 1\) at scripts\/verify\.mjs:\d+/);
  assert.doesNotMatch(r.stdout, /leak scan skipped/);
});

test('verify.mjs: worktree leaks.txt wins over the main checkout', t => {
  const dir = scratchRepo(t, { 'a.txt': 'clean\nmain-only-axolotl-11\nworktree-only-ibex-22\n' });
  writeLeaks(dir, 'main-only-axolotl-\\d+\n');
  const wt = path.join(dir, 'wt');
  gitIn(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
  writeLeaks(wt, '# worktree patterns\nworktree-only-ibex-\\d+\n');
  const r = verifyIn(wt);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /leak \(leaks\.txt line 2\) at a\.txt:3/, 'the worktree pattern is reported');
  assert.doesNotMatch(r.stderr, /a\.txt:2/, 'the main checkout pattern is not used');
  assert.equal(r.stderr.split('\n').filter(l => /leak \(/.test(l)).length, 1);
});

test('verify.mjs: plugin validation runs only in a marketplace repository, and --no-validate skips it', t => {
  const plain = scratchRepo(t, { 'a.txt': 'ok\n' });
  assert.doesNotMatch(verifyIn(plain).stdout, /plugin validation|plugins validated/, 'no marketplace, no validation');
  const market = scratchRepo(t, { '.claude-plugin/marketplace.json': '{"name":"x","owner":{"name":"o"},"plugins":[]}' });
  const r = run(process.execPath, [path.join('scripts', 'verify.mjs'), '--no-validate'], market);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /plugin validation|plugins validated/);
});

const PASSING_TEST = "import test from 'node:test';\ntest('ok', () => {});\n";

test('verify.mjs: --only with a directory that matches no test file fails and names the directory', t => {
  const dir = scratchRepo(t, { 'a/x.test.mjs': PASSING_TEST, 'b/note.txt': 'no tests here\n' });
  const only = (...args) => run(process.execPath, [path.join('scripts', 'verify.mjs'), '--only', ...args], dir);
  assert.equal(only('a').status, 0, 'a directory with tests passes');
  assert.equal(only('a/').status, 0, 'a trailing slash is ignored');
  for (const gone of ['b', 'renamed']) {
    const r = only(gone);
    assert.equal(r.status, 1, `--only ${gone} tested nothing and must fail`);
    assert.match(r.stderr, new RegExp(`--only ${gone}: no test files`));
  }
  assert.equal(only().status, 2, 'a missing directory argument is a usage error');
});

test('verify.mjs: a file with a non-ASCII name is checked like any other', t => {
  const dir = scratchRepo(t, { 'größe.json': '{' });
  const r = verifyIn(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /invalid JSON gr.*e\.json/);
});

test('verify.mjs: run from a subdirectory it still covers the whole repository', t => {
  const dir = scratchRepo(t, { 'bad.json': '{', 'sub/ok.json': '{}' });
  const r = run(process.execPath, [path.join('..', 'scripts', 'verify.mjs')], path.join(dir, 'sub'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /invalid JSON bad\.json/);
});
