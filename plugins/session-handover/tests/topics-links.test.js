'use strict';
// The topics-links script: reading TOPICS.md, the forge state of its links, the baseline recorded in
// HANDOVER.md and the command's output. No network: gh and glab are always a fake `exec`, except one
// end-to-end run against a shim `gh` on PATH.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const tl = require('../scripts/topics-links.js');

const PLUGIN = path.resolve(__dirname, '..');
const SCRIPT = path.join(PLUGIN, 'scripts', 'topics-links.js');
const SH = { skip: process.platform === 'win32' && 'needs /bin/sh' };
const LINKS = { skip: process.platform === 'win32' && 'needs symlinks' };

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'handover-topics-links-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

// ---- fixtures shared with tests/topics-links-parity.test.mjs (kept in step by hand) ----

const NESTED = [
  '# Topics',
  '',
  '- [ ] Auth rewrite #12',
  '  - [x] Login form !3',
  '  - [ ] Tokens (#4)',
  '    - [ ] Refresh ,#5',
  '- [x] Done topic',
  '  - [x] step',
  '- [ ] Prose ends the subtree',
  'Some prose at column 0',
  '  - [ ] after the prose #9',
  '',
].join('\n');

const FENCED = [
  '- [ ] Real one',
  '```text',
  '- [ ] fenced item #20',
  '```',
  '~~~',
  '- [ ] tilde fenced #21',
  '~~~',
  '```',
  '- [ ] in a fence',
  '```js',
  '- [ ] still in the fence #23',
  '```',
  '- [ ] After the fences #24',
  '',
].join('\n');

const TICKED_PARENT = '- [x] Parent\n  - [ ] open child\n- [x] All done\n  - [x] done child\n';
const CHILD_TOKENS = '- [ ] Parent\n  - [ ] child #7\n    - [ ] grandchild !8 #7\n- [ ] Other #2\n';
const LINK_TEXT = '- [ ] a#6 #7-x #12345678 page#8 (#4) ,#5 #12 !3 #12\n';
const MIXED = '* [ ] star\n    + [X] plus child #30\n- [x] dash #31\n  - [ ] open step\n\ntext\n- [x] closed #32\n';

// ---- step 1: forge hosts ----

test('plugin.json declares the forgeHosts option', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'));
  const opt = manifest.userConfig && manifest.userConfig.forgeHosts;
  assert.ok(opt, 'userConfig.forgeHosts');
  assert.equal(opt.type, 'string');
  assert.equal(opt.default, '');
  assert.equal(opt.title, 'Extra forge hosts');
  assert.match(opt.description, /the handover skills/);
  assert.doesNotMatch(opt.description, /topics list/);
});

test('hostAllowed: github.com and gitlab.com need no list', () => {
  assert.equal(tl.hostAllowed('github.com', ''), true);
  assert.equal(tl.hostAllowed('gitlab.com', ''), true);
  assert.equal(tl.hostAllowed('gitlab.com', undefined), true);
});

test('hostAllowed: other hosts only when listed', () => {
  assert.equal(tl.hostAllowed('gitlab.example.com', ''), false);
  assert.equal(tl.hostAllowed('gitlab.example.com', 'gitlab.example.com'), true);
  assert.equal(tl.hostAllowed('gitlab.example.com', 'github.example.com'), false);
});

test('hostAllowed: spaces and commas separate, case is ignored', () => {
  const list = ' github.acme.io,gitlab.example.com  GitLab.Other.org ,';
  assert.equal(tl.hostAllowed('github.acme.io', list), true);
  assert.equal(tl.hostAllowed('gitlab.example.com', list), true);
  assert.equal(tl.hostAllowed('gitlab.other.org', list), true);
  assert.equal(tl.hostAllowed('GITLAB.EXAMPLE.COM', list), true);
});

test('hostAllowed: a listed host without github or gitlab in its name is refused', () => {
  assert.equal(tl.hostAllowed('git.example.com', 'git.example.com'), false);
});

test('hostAllowed: list entries that are not plain host names are ignored', () => {
  assert.equal(tl.hostAllowed('a', 'a b"'), false);
  assert.equal(tl.hostAllowed('b"', 'a b"'), false);
  assert.equal(tl.hostAllowed('$(x)', '$(x)'), false);
  assert.equal(tl.hostAllowed('-h', '-h'), false);
  assert.equal(tl.hostAllowed('-hgitlab', '-hgitlab'), false);
  assert.equal(tl.hostAllowed('x/y', 'x/y'), false);
  assert.equal(tl.hostAllowed('gitlab.x/y', 'gitlab.x/y'), false);
  // An odd entry does not spoil the valid ones next to it.
  assert.equal(tl.hostAllowed('gitlab.example.com', '$(x) gitlab.example.com -h'), true);
});

// ---- step 2: reader ----

test('links: #n and !n tokens after a space, bracket or comma', () => {
  assert.deepEqual(tl.links('#12'), ['#12']);
  assert.deepEqual(tl.links('!3'), ['!3']);
  assert.deepEqual(tl.links('see (#4)'), ['#4']);
  assert.deepEqual(tl.links('a,#5'), ['#5']);
  assert.deepEqual(tl.links('x #1 [#2] ;#3 #1'), ['#1', '#2', '#3']);
});

test('links: not inside words, not followed by a dash or letter, not too long, not URL fragments', () => {
  assert.deepEqual(tl.links('a#6'), []);
  assert.deepEqual(tl.links('#7-x'), []);
  assert.deepEqual(tl.links('#7x'), []);
  assert.deepEqual(tl.links('#12345678'), []);
  assert.deepEqual(tl.links('page#8'), []);
  assert.deepEqual(tl.links('https://example.com/page#8'), []);
  assert.deepEqual(tl.links(LINK_TEXT), ['#4', '#5', '#12', '!3']);
});

test('topics: nesting by indentation, tokens of the whole subtree', () => {
  const t = tl.topics(NESTED);
  assert.deepEqual(t.map(x => x.text), ['Auth rewrite #12', 'Done topic', 'Prose ends the subtree', 'after the prose #9']);
  assert.deepEqual(t[0].tokens, ['#12', '!3', '#4', '#5']);
  assert.deepEqual(t.map(x => x.open), [true, false, true, true]);
});

test('topics: a prose line at column 0 ends a subtree', () => {
  const t = tl.topics(NESTED);
  assert.deepEqual(t[2].tokens, []);
  assert.deepEqual(t[3].tokens, ['#9']);
});

test('topics: items inside fenced blocks are text (backticks, tildes, info strings)', () => {
  const t = tl.topics(FENCED);
  assert.deepEqual(t.map(x => x.text), ['Real one', 'After the fences #24']);
  assert.deepEqual(tl.allTokens(FENCED), ['#24']);
});

test('topics: CRLF input reads like LF input', () => {
  const crlf = NESTED.replace(/\n/g, '\r\n');
  assert.deepEqual(tl.topics(crlf), tl.topics(NESTED));
  assert.equal(tl.topics(crlf)[0].text, 'Auth rewrite #12');
});

test('topics: a ticked topic with an open child is open', () => {
  assert.deepEqual(tl.topics(TICKED_PARENT).map(x => [x.text, x.open]), [['Parent', true], ['All done', false]]);
});

test('topics: tokens of children count for the topic, first appearance first', () => {
  const t = tl.topics(CHILD_TOKENS);
  assert.deepEqual(t[0].tokens, ['#7', '!8']);
  assert.deepEqual(t[1].tokens, ['#2']);
});

test('topics: other bullets and wider indentation', () => {
  const t = tl.topics(MIXED);
  assert.deepEqual(t.map(x => [x.text, x.open, x.tokens]), [
    ['star', true, ['#30']],
    ['dash #31', true, ['#31']],
    ['closed #32', false, ['#32']],
  ]);
});

test('allTokens: every item token in order of first appearance, no duplicates', () => {
  assert.deepEqual(tl.allTokens(NESTED), ['#12', '!3', '#4', '#5', '#9']);
  assert.deepEqual(tl.allTokens(CHILD_TOKENS), ['#7', '!8', '#2']);
  assert.deepEqual(tl.allTokens('#1 in prose\n- [ ] item #2 #2\n'), ['#2']);
  assert.deepEqual(tl.allTokens(''), []);
});

// ---- helpers for git and fake forge calls ----

// git with nothing from the calling environment that could point it at another repository, no
// system or user configuration, and no repository above the temporary directory.
const GIT_ENV = (() => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^GIT_/.test(k)) delete env[k];
  const globalConfig = path.join(base, 'empty-gitconfig');
  fs.writeFileSync(globalConfig, '');
  return { ...env, GIT_CEILING_DIRECTORIES: path.dirname(base), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
})();

const GIT_SETTINGS = ['user.name=t', 'user.email=t@example.com', 'init.defaultBranch=main', 'commit.gpgsign=false'];

function git(cwd, ...args) {
  const r = spawnSync('git', [...GIT_SETTINGS.flatMap(s => ['-c', s]), ...args], {
    cwd, env: GIT_ENV, encoding: 'utf8',
  });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// The real git (clean environment) for `git`, and `forge` for gh and glab. Every call is recorded.
function fakeExec(forge = () => ({ status: null, stdout: '' })) {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git') {
      const r = spawnSync('git', args, { env: GIT_ENV, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
    }
    return forge(cmd, args);
  };
  exec.calls = calls;
  exec.forgeCalls = () => calls.filter(c => c[0] !== 'git');
  return exec;
}

let caseNo = 0;
function freshDir(name) {
  const dir = path.join(base, `${++caseNo}-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// A repository with one commit and an origin remote (never contacted).
function repo(name, remote = 'https://github.com/acme/widgets.git') {
  const dir = freshDir(name);
  git(dir, 'init', '-q');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  if (remote) git(dir, 'remote', 'add', 'origin', remote);
  return dir;
}

// The root as git prints it, in this platform's spelling.
const rootOf = dir => path.resolve(git(dir, 'rev-parse', '--show-toplevel'));

// ---- step 4: file lookup ----

test('findTopicsFile: a normal repository, from a subdirectory', () => {
  const dir = repo('normal');
  fs.writeFileSync(path.join(dir, 'TOPICS.md'), '- [ ] a\n');
  fs.mkdirSync(path.join(dir, 'sub'));
  const r = tl.findTopicsFile(path.join(dir, 'sub'), fakeExec());
  assert.equal(r.root, rootOf(dir));
  assert.equal(r.file, path.join(rootOf(dir), 'TOPICS.md'));
  assert.equal(r.note, null);
});

test('findTopicsFile: a linked worktree finds the main checkout', () => {
  const dir = repo('worktree');
  fs.writeFileSync(path.join(dir, 'TOPICS.md'), '- [ ] a\n');
  const wt = path.join(dir, '.claude', 'worktrees', 'wt1');
  git(dir, 'worktree', 'add', '-q', '-b', 'wt1', wt);
  const r = tl.findTopicsFile(wt, fakeExec());
  assert.equal(r.root, rootOf(dir));
  assert.equal(r.file, path.join(rootOf(dir), 'TOPICS.md'));
});

test('findTopicsFile: outside git the root is the directory itself', () => {
  const dir = freshDir('outside');
  fs.writeFileSync(path.join(dir, 'TOPICS.md'), '- [ ] a\n');
  const r = tl.findTopicsFile(dir, fakeExec());
  assert.equal(r.root, path.resolve(dir));
  assert.equal(r.file, path.join(path.resolve(dir), 'TOPICS.md'));
  assert.equal(r.note, null);
});

test('findTopicsFile: no TOPICS.md gives no file and no note', () => {
  const r = tl.findTopicsFile(repo('absent'), fakeExec());
  assert.deepEqual([r.file, r.note], [null, null]);
});

test('findTopicsFile: a directory named TOPICS.md is left alone', () => {
  const dir = repo('directory');
  fs.mkdirSync(path.join(dir, 'TOPICS.md'));
  const r = tl.findTopicsFile(dir, fakeExec());
  assert.equal(r.file, null);
  assert.match(r.note, /TOPICS\.md is not a regular file/);
});

test('findTopicsFile: TOPICS.md as a symbolic link is left alone', LINKS, () => {
  const dir = repo('symlink');
  fs.writeFileSync(path.join(dir, 'other.md'), '- [ ] a #1\n');
  fs.symlinkSync('other.md', path.join(dir, 'TOPICS.md'));
  const r = tl.findTopicsFile(dir, fakeExec());
  assert.equal(r.file, null);
  assert.match(r.note, /TOPICS\.md is a symbolic link/);
});

test('findTopicsFile: a link that resolves outside the root is left alone', LINKS, () => {
  const dir = repo('symlink-out');
  const outside = path.join(freshDir('elsewhere'), 'secret.md');
  fs.writeFileSync(outside, '- [ ] a #1\n');
  fs.symlinkSync(outside, path.join(dir, 'TOPICS.md'));
  const r = tl.findTopicsFile(dir, fakeExec());
  assert.equal(r.file, null);
  assert.match(r.note, /symbolic link.*outside the repository/);
});

test('findTopicsFile: a dangling link is left alone', LINKS, () => {
  const dir = repo('symlink-dangling');
  fs.symlinkSync(path.join(dir, 'missing.md'), path.join(dir, 'TOPICS.md'));
  const r = tl.findTopicsFile(dir, fakeExec());
  assert.equal(r.file, null);
  assert.match(r.note, /symbolic link/);
});

// ---- step 5: forge ----

const GH = 'git@github.com:acme/widgets.git';
const json = v => JSON.stringify(v);
const answer = (status, body, stderr = '') => () => ({ status, stdout: typeof body === 'string' ? body : json(body), stderr });

const GITHUB_ALL = {
  data: {
    repository: {
      n1: { __typename: 'Issue', state: 'OPEN', stateReason: null },
      n2: { __typename: 'Issue', state: 'CLOSED', stateReason: 'COMPLETED' },
      n3: { __typename: 'Issue', state: 'CLOSED', stateReason: 'NOT_PLANNED' },
      n4: { __typename: 'PullRequest', state: 'OPEN' },
      n5: { __typename: 'PullRequest', state: 'MERGED' },
      n6: { __typename: 'PullRequest', state: 'CLOSED' },
      n7: null,
    },
  },
  errors: [{ message: 'Could not resolve to an issue or pull request with the number of 7.' }],
};

test('parseRemote: GitHub and GitLab forms; an owner starting with a dash is ignored', () => {
  assert.deepEqual(tl.parseRemote(GH), { forge: 'github', host: 'github.com', path: 'acme/widgets' });
  assert.deepEqual(tl.parseRemote('https://GitLab.com/group/sub/proj.git'),{ forge: 'gitlab', host: 'gitlab.com', path: 'group/sub/proj' });
  assert.equal(tl.parseRemote('git@github.com:-x/widgets.git'), null);
  assert.equal(tl.parseRemote('https://github.com/-x/widgets'), null);
  assert.equal(tl.parseRemote('git@example.com:a/b.git'), null);
  assert.equal(tl.parseRemote(''), null);
});

test('fetchStates: GitHub issues and PRs in every state, from one gh call', () => {
  const exec = fakeExec(answer(1, GITHUB_ALL));
  const tokens = ['#1', '#2', '#3', '#4', '#5', '#6', '#7'];
  const r = tl.fetchStates(tokens, { url: GH, hosts: '' }, exec);
  assert.deepEqual(r.states, {
    '#1': 'open', '#2': 'closed', '#3': 'not planned', '#4': 'open', '#5': 'merged', '#6': 'closed', '#7': 'not found',
  });
  assert.equal(r.note, null);
  const calls = exec.forgeCalls();
  assert.equal(calls.length, 1);
  const [cmd, ...args] = calls[0];
  assert.equal(cmd, 'gh');
  assert.deepEqual(args.slice(0, 3), ['api', 'graphql', '-f']);
  assert.match(args[3], /^query=query\(\$owner: String!, \$name: String!\)/);
  assert.match(args[3], /n7: issueOrPullRequest\(number: 7\)/);
  assert.deepEqual(args.slice(4), ['-f', 'owner=acme', '-f', 'name=widgets', '--hostname', 'github.com']);
});

test('the tests run git without the machine configuration', () => {
  assert.equal(GIT_ENV.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(fs.readFileSync(GIT_ENV.GIT_CONFIG_GLOBAL, 'utf8'), '');
  const r = spawnSync('git', ['config', '--global', '--list'], { env: GIT_ENV, encoding: 'utf8' });
  assert.equal(r.stdout, '');
  assert.ok(GIT_SETTINGS.includes('commit.gpgsign=false'));
});

test('fetchStates: a zero-padded token gets the state of its number', () => {
  const exec = fakeExec(answer(0, { data: { repository: { n12: { __typename: 'Issue', state: 'OPEN' } } } }));
  const r = tl.fetchStates(['#012', '#12'], { url: GH, hosts: '' }, exec);
  assert.deepEqual(r.states, { '#012': 'open', '#12': 'open' });
  assert.equal(exec.forgeCalls()[0][4].match(/n12: /g).length, 1);
  const gl = fakeExec(answer(0, { state: 'opened' }));
  const r2 = tl.fetchStates(['#012', '!007'], { url: 'git@gitlab.com:g/p.git', hosts: '' }, gl);
  assert.deepEqual(r2.states, { '#012': 'open', '!007': 'open' });
  assert.deepEqual(gl.forgeCalls().map(c => c[2]), ['projects/g%2Fp/issues/12', 'projects/g%2Fp/merge_requests/7']);
});

test('fetchStates: a glab error that only contains 404 is not "not found"', () => {
  const exec = fakeExec(answer(1, '', 'glab: GET https://gitlab.com/api/v4/projects/g%2Fp/issues/1404: 401 Unauthorized'));
  const r = tl.fetchStates(['#1404', '#2'], { url: 'git@gitlab.com:g/p.git', hosts: '' }, exec);
  assert.deepEqual(r.states, {});
  assert.match(r.note, /^glab: .*401 Unauthorized/);
  assert.equal(exec.forgeCalls().length, 1);
  const nf = tl.fetchStates(['#3'], { url: 'git@gitlab.com:g/p.git', hosts: '' }, fakeExec(answer(1, '', 'glab: 404 Not Found (HTTP 404)')));
  assert.deepEqual(nf.states, { '#3': 'not found' });
});

test('links: duplicates are dropped, first appearance kept', () => {
  const text = Array.from({ length: 3000 }, (_, i) => `#${i % 7} !${i % 5}`).join(' ');
  assert.deepEqual(tl.links(text), ['#0', '!0', '#1', '!1', '#2', '!2', '#3', '!3', '#4', '!4', '#5', '#6']);
});

test('formatStates: more than 100 tokens end with a +N more tail', () => {
  const tokens = Array.from({ length: 103 }, (_, i) => `#${i + 1}`);
  const line = tl.formatStates(tokens, { '#1': 'open' });
  assert.equal(line.split(' · ').length, 101);
  assert.match(line, /^#1 open · #2 \? · /);
  assert.match(line, / · #100 \? · \+3 more$/);
  assert.doesNotMatch(tl.formatStates(tokens.slice(0, 100), {}), /more/);
});

test('baselineOf ignores the +N more tail', () => {
  const tokens = Array.from({ length: 103 }, (_, i) => `#${i + 1}`);
  const b = tl.baselineOf(`## Topics\n- Link states: ${tl.formatStates(tokens, { '#5': 'merged' })}\n`);
  assert.equal(Object.keys(b).length, 100);
  assert.equal(b['#5'], 'merged');
  assert.equal(b['#100'], '?');
});

test('fetchStates: a listed GitHub Enterprise host is passed with --hostname', () => {
  const exec = fakeExec(answer(0, GITHUB_ALL));
  tl.fetchStates(['#1'], { url: 'git@github.acme.io:acme/widgets.git', hosts: 'github.acme.io' }, exec);
  assert.deepEqual(exec.forgeCalls()[0].slice(-2), ['--hostname', 'github.acme.io']);
});

test('fetchStates: GitLab issue and merge request, one glab call each', () => {
  const exec = fakeExec((cmd, args) => {
    if (args[1].endsWith('/issues/1')) return { status: 0, stdout: json({ state: 'opened' }) };
    if (args[1].endsWith('/merge_requests/2')) return { status: 0, stdout: json({ state: 'merged' }) };
    return { status: 1, stdout: '', stderr: 'glab: 404 Not Found (HTTP 404)' };
  });
  const r = tl.fetchStates(['#1', '!2', '#3'], { url: 'git@gitlab.com:group/sub/proj.git', hosts: '' }, exec);
  assert.deepEqual(r.states, { '#1': 'open', '!2': 'merged', '#3': 'not found' });
  assert.equal(r.note, null);
  assert.deepEqual(exec.forgeCalls(), [
    ['glab', 'api', 'projects/group%2Fsub%2Fproj/issues/1', '--hostname', 'gitlab.com'],
    ['glab', 'api', 'projects/group%2Fsub%2Fproj/merge_requests/2', '--hostname', 'gitlab.com'],
    ['glab', 'api', 'projects/group%2Fsub%2Fproj/issues/3', '--hostname', 'gitlab.com'],
  ]);
});

test('fetchStates: gh missing or timing out leaves every state unknown, with a note', () => {
  const r = tl.fetchStates(['#1', '#2'], { url: GH, hosts: '' }, fakeExec(answer(null, '')));
  assert.deepEqual(r.states, {});
  assert.match(r.note, /^gh: /);
});

test('fetchStates: glab missing stops after the first call, with a note', () => {
  const exec = fakeExec(answer(null, ''));
  const r = tl.fetchStates(['#1', '#2'], { url: 'git@gitlab.com:g/p.git', hosts: '' }, exec);
  assert.deepEqual(r.states, {});
  assert.match(r.note, /^glab: /);
  assert.equal(exec.forgeCalls().length, 1);
});

test('fetchStates: glab failing for another reason stops with its message', () => {
  const exec = fakeExec(answer(1, '', 'glab: 401 Unauthorized\nmore'));
  const r = tl.fetchStates(['#1', '#2'], { url: 'git@gitlab.com:g/p.git', hosts: '' }, exec);
  assert.equal(r.note, 'glab: glab: 401 Unauthorized');
  assert.equal(exec.forgeCalls().length, 1);
});

test('fetchStates: gh failing with an error body reports its message', () => {
  const r = tl.fetchStates(['#1'], { url: GH, hosts: '' }, fakeExec(answer(1, { message: 'Bad credentials' })));
  assert.deepEqual(r.states, {});
  assert.equal(r.note, 'gh: Bad credentials');
  const r2 = tl.fetchStates(['#1'], { url: GH, hosts: '' }, fakeExec(answer(1, 'not json', 'HTTP 502\n')));
  assert.equal(r2.note, 'gh: HTTP 502');
});

test('fetchStates: a host that is not allowed is never asked', () => {
  const exec = fakeExec(answer(0, { state: 'opened' }));
  const r = tl.fetchStates(['#1'], { url: 'git@gitlab.example.com:g/p.git', hosts: '' }, exec);
  assert.equal(exec.forgeCalls().length, 0);
  assert.deepEqual(r.states, {});
  assert.match(r.note, /gitlab\.example\.com is not an allowed forge host/);
  assert.match(r.note, /forgeHosts/);
  tl.fetchStates(['#1'], { url: 'git@gitlab.example.com:g/p.git', hosts: 'gitlab.example.com' }, exec);
  assert.equal(exec.forgeCalls().length, 1);
});

test('fetchStates: a remote that is not GitHub or GitLab, or whose owner starts with a dash, is never asked', () => {
  const exec = fakeExec(answer(0, GITHUB_ALL));
  for (const url of ['git@example.com:a/b.git', 'git@github.com:-x/widgets.git', 'https://github.com/--help/x', '']) {
    const r = tl.fetchStates(['#1'], { url, hosts: '' }, exec);
    assert.deepEqual(r.states, {}, url);
    assert.match(r.note, /no GitHub or GitLab remote/, url);
  }
  assert.equal(exec.forgeCalls().length, 0);
});

test('fetchStates: odd forgeHosts entries never reach a command line', () => {
  const exec = fakeExec(answer(0, GITHUB_ALL));
  tl.fetchStates(['#1'], { url: GH, hosts: '$(touch x) -h --hostname=evil a"b' }, exec);
  const line = exec.forgeCalls()[0].join('\n');
  for (const bad of ['$(touch', '-h\n', 'evil', 'a"b']) assert.ok(!line.includes(bad), bad);
});

test('fetchStates: no tokens make no call and no note', () => {
  const exec = fakeExec(answer(0, GITHUB_ALL));
  assert.deepEqual(tl.fetchStates([], { url: GH, hosts: '' }, exec), { states: {}, note: null });
  assert.equal(exec.calls.length, 0);
});

test('fetchStates: more than 100 GitHub links: the first 100 are asked, the rest stay unknown', () => {
  const tokens = Array.from({ length: 105 }, (_, i) => `#${i + 1}`);
  const repository = {};
  for (let i = 1; i <= 100; i++) repository[`n${i}`] = { __typename: 'Issue', state: 'OPEN' };
  const exec = fakeExec(answer(0, { data: { repository } }));
  const r = tl.fetchStates(tokens, { url: GH, hosts: '' }, exec);
  const query = exec.forgeCalls()[0][4];
  assert.match(query, /n100: issueOrPullRequest/);
  assert.doesNotMatch(query, /n101: /);
  assert.equal(Object.keys(r.states).length, 100);
  assert.match(tl.formatStates(tokens, r.states), /#100 open · \+5 more$/);
  assert.equal(tl.formatStates(tokens.slice(100), r.states), '#101 ? · #102 ? · #103 ? · #104 ? · #105 ?');
  assert.match(r.note, /first 100/);
});

test('fetchStates: more than 40 GitLab links: the first 40 are asked', () => {
  const tokens = Array.from({ length: 45 }, (_, i) => `#${i + 1}`);
  const exec = fakeExec(answer(0, { state: 'opened' }));
  const r = tl.fetchStates(tokens, { url: 'git@gitlab.com:g/p.git', hosts: '' }, exec);
  assert.equal(exec.forgeCalls().length, 40);
  assert.equal(Object.keys(r.states).length, 40);
  assert.match(r.note, /first 40/);
});

// ---- step 6: baseline and difference ----

const STATES = { '#33': 'open', '#36': 'merged', '!4': 'not planned', '#9': 'not found', '#2': 'closed' };
const TOKENS = ['#33', '#36', '!4', '#9', '#2', '#10'];
const LINE = '#33 open · #36 merged · !4 not planned · #9 not found · #2 closed · #10 ?';
const handover = (states, extra = '') =>
  `# Handover: x\n\n## Traps\nnone\n${extra}\n## Topics\n- List: [TOPICS.md](TOPICS.md), 2 open, 1 done\n- Link states: ${states}\n\n## Follow-ups\n- #5\n`;

test('formatStates: every token in order, unknown as ?', () => {
  assert.equal(tl.formatStates(TOKENS, STATES), LINE);
  assert.equal(tl.formatStates([], STATES), '');
  assert.equal(tl.formatStates(['#1'], { '#1': 'weird' }), '#1 ?');
});

test('baselineOf reads back what formatStates wrote', () => {
  const expected = { ...STATES, '#10': '?' };
  assert.deepEqual(tl.baselineOf(handover(LINE)), expected);
  assert.deepEqual(tl.baselineOf(handover(LINE).replace(/\n/g, '\r\n')), expected);
  assert.deepEqual(Object.keys(tl.baselineOf(handover(LINE))), TOKENS);
});

test('baselineOf: null without a ## Topics section', () => {
  assert.equal(tl.baselineOf('# Handover\n\n## Traps\n- Link states: #1 open\n'), null);
  assert.equal(tl.baselineOf(''), null);
  assert.equal(tl.baselineOf('## Topics\n- List: [TOPICS.md](TOPICS.md), 1 open, 0 done\n\n## Follow-ups\n- Link states: #1 open\n'), null);
});

test('baselineOf: null when the states were unknown', () => {
  assert.equal(tl.baselineOf(handover('unknown (gh: Bad credentials)')), null);
});

test('baselineOf: null when the line sits inside a code fence', () => {
  assert.equal(tl.baselineOf('## Topics\n```\n- Link states: #1 open\n```\n'), null);
  assert.equal(tl.baselineOf(handover(LINE).replace('## Topics', '~~~\n## Topics').replace('## Follow-ups', '~~~\n## Follow-ups')), null);
});

test('baselineOf: null when the line is garbled', () => {
  for (const bad of ['', '#33 opened', '#33 open · ', 'open #33', '#33 open, #36 merged', '#12345678 open', '33 open']) {
    assert.equal(tl.baselineOf(handover(bad)), null, JSON.stringify(bad));
  }
});

test('diffStates: changed, added, dropped; ? on either side is never a change', () => {
  const baseline = { '#1': 'open', '#2': 'open', '#3': '?', '#4': 'open', '#5': 'closed' };
  const current = { '#1': 'merged', '#2': '?', '#3': 'closed', '#5': 'closed', '#6': 'open', '#7': '?' };
  assert.deepEqual(tl.diffStates(baseline, current), {
    changed: [['#1', 'open', 'merged']],
    added: [['#6', 'open'], ['#7', '?']],
    dropped: ['#4'],
  });
  assert.deepEqual(tl.diffStates(baseline, { ...baseline }), { changed: [], added: [], dropped: [] });
});

test('diffStates: gh unavailable now reports no change', () => {
  const baseline = tl.baselineOf(handover('#1 open · #2 merged'));
  assert.deepEqual(tl.diffStates(baseline, { '#1': '?', '#2': '?' }), { changed: [], added: [], dropped: [] });
});

// ---- step 7: the command ----

const TOPICS = [
  '# Topics',
  '',
  '- [ ] Auth rewrite #33',
  '  - [x] Login form #36',
  '- [ ] Write the docs',
  '- [x] Old cleanup #12',
  '- [ ] Release notes',
  '  - [ ] Draft them',
  '',
].join('\n');

const GITHUB_MAIN = {
  data: {
    repository: {
      n33: { __typename: 'Issue', state: 'OPEN', stateReason: null },
      n36: { __typename: 'PullRequest', state: 'MERGED' },
      n12: { __typename: 'Issue', state: 'CLOSED', stateReason: 'COMPLETED' },
    },
  },
};

function run(argv, cwd, exec) {
  let out = '';
  let err = '';
  const code = tl.main(argv, { cwd, exec, write: s => (out += s), error: s => (err += s) });
  return { code, out, err };
}

function topicsRepo(name, text = TOPICS, remote) {
  const dir = repo(name, remote);
  fs.writeFileSync(path.join(dir, 'TOPICS.md'), text);
  return dir;
}

const head = dir => [
  `topics: ${path.join(rootOf(dir), 'TOPICS.md')}`,
  'link: TOPICS.md',
  'counts: 3 open, 1 done',
];
const tail = ['unlinked: 2', '1. Write the docs', '2. Release notes'];

test('main: the plain run prints every fact in order', () => {
  const dir = topicsRepo('main-plain');
  const exec = fakeExec(answer(0, GITHUB_MAIN));
  const r = run(['--hosts', '', '--handover', path.join(rootOf(dir), 'HANDOVER.md')], dir, exec);
  assert.equal(r.code, 0);
  assert.equal(r.out, [...head(dir), 'states: #33 open · #36 merged · #12 closed', ...tail, ''].join('\n'));
  assert.equal(exec.forgeCalls().length, 1);
});

test('main: without --handover there is no link line', () => {
  const dir = topicsRepo('main-nolink');
  const r = run([], dir, fakeExec(answer(0, GITHUB_MAIN)));
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /^link:/m);
  assert.match(r.out, /^counts: 3 open, 1 done$/m);
});

test('main: --compare prints the baseline and what changed', () => {
  const dir = topicsRepo('main-compare');
  const ho = path.join(rootOf(dir), 'HANDOVER.md');
  fs.writeFileSync(ho, '# Handover: x\r\n\r\n## Topics\r\n- List: [TOPICS.md](TOPICS.md), 3 open, 1 done\r\n- Link states: #33 open · #36 open · #99 open\r\n');
  const r = run(['--compare', '--handover', ho], dir, fakeExec(answer(0, GITHUB_MAIN)));
  assert.equal(r.code, 0);
  assert.equal(r.out, [
    ...head(dir),
    'states: #33 open · #36 merged · #12 closed',
    ...tail,
    'baseline: #33 open · #36 open · #99 open',
    'changed: #36 open -> merged',
    'added: #12 closed',
    'dropped: #99',
    '',
  ].join('\n'));
});

test('main: --compare without a usable states line says baseline: none', () => {
  const dir = topicsRepo('main-nobaseline');
  const ho = path.join(rootOf(dir), 'HANDOVER.md');
  const exec = fakeExec(answer(0, GITHUB_MAIN));
  let r = run(['--compare', '--handover', ho], dir, exec);
  assert.equal(r.code, 0);
  assert.match(r.out, /\nbaseline: none\n$/);
  fs.writeFileSync(ho, '# Handover: old\n\n## Next action\nship it\n');
  r = run(['--compare', '--handover', ho], dir, exec);
  assert.match(r.out, /\nbaseline: none\n$/);
  r = run(['--compare'], dir, exec);
  assert.match(r.out, /\nbaseline: none\n$/);
});

test('main: no TOPICS.md prints topics: none and nothing else', () => {
  const dir = repo('main-absent');
  const exec = fakeExec(answer(0, GITHUB_MAIN));
  for (const argv of [[], ['--compare', '--handover', path.join(dir, 'HANDOVER.md')]]) {
    const r = run(argv, dir, exec);
    assert.equal(r.code, 0);
    assert.equal(r.out, 'topics: none\n');
  }
  assert.equal(exec.forgeCalls().length, 0);
});

test('main: a TOPICS.md link is left alone, with a note', LINKS, () => {
  const dir = repo('main-symlink');
  const outside = path.join(freshDir('main-elsewhere'), 'x.md');
  fs.writeFileSync(outside, TOPICS);
  fs.symlinkSync(outside, path.join(dir, 'TOPICS.md'));
  const exec = fakeExec(answer(0, GITHUB_MAIN));
  const r = run([], dir, exec);
  assert.equal(r.code, 0);
  assert.match(r.out, /^topics: none\nnote: TOPICS\.md is a symbolic link to a place outside the repository: left alone\n$/);
  assert.equal(exec.forgeCalls().length, 0);
});

test('main: the link line from a linked worktree points at the main checkout', () => {
  const dir = topicsRepo('main-worktree');
  const wt = path.join(dir, '.claude', 'worktrees', 'wt1');
  git(dir, 'worktree', 'add', '-q', '-b', 'wt1', wt);
  const r = run(['--handover', path.join(rootOf(wt), 'HANDOVER.md')], wt, fakeExec(answer(0, GITHUB_MAIN)));
  assert.equal(r.code, 0);
  assert.match(r.out, /^link: \.\.\/\.\.\/\.\.\/TOPICS\.md$/m);
  assert.equal(r.out.split('\n')[0], `topics: ${path.join(rootOf(dir), 'TOPICS.md')}`);
  assert.match(r.out, /^states: #33 open · #36 merged · #12 closed$/m);
});

test('main: gh missing: no states line, a note, exit 0, no false changes', () => {
  const dir = topicsRepo('main-nogh');
  const ho = path.join(rootOf(dir), 'HANDOVER.md');
  fs.writeFileSync(ho, '## Topics\n- Link states: #33 open · #36 open · #12 closed\n');
  const r = run(['--compare', '--handover', ho], dir, fakeExec(answer(null, '')));
  assert.equal(r.code, 0);
  assert.equal(r.out, [
    ...head(dir),
    'note: gh: no answer (not installed, or timed out)',
    ...tail,
    'baseline: #33 open · #36 open · #12 closed',
    '',
  ].join('\n'));
});

test('main: a remote on a host that is not allowed is never asked', () => {
  const dir = topicsRepo('main-host', TOPICS, 'git@gitlab.example.com:group/proj.git');
  const exec = fakeExec(answer(0, { state: 'opened' }));
  let r = run(['--hosts', '$(touch x),-h'], dir, exec);
  assert.equal(r.code, 0);
  assert.match(r.out, /^note: gitlab\.example\.com is not an allowed forge host/m);
  assert.doesNotMatch(r.out, /^states:/m);
  assert.equal(exec.forgeCalls().length, 0);
  r = run(['--hosts=gitlab.example.com'], dir, exec);
  assert.match(r.out, /^states: #33 open · #36 open · #12 open$/m);
  assert.equal(exec.forgeCalls().length, 3);
});

test('main: entry text is printed on one line, capped at 200 characters, unable to open a fence', () => {
  const long = 'x'.repeat(300);
  const bell = String.fromCharCode(7);
  const dir = topicsRepo('main-long', `- [ ] ${long}\n- [ ] a \`\`\` b \`\`\`\`text\n- [ ] tab\tand${bell}return\n`);
  const r = run([], dir, fakeExec());
  const lines = r.out.split('\n');
  const first = lines.find(l => l.startsWith('1. '));
  assert.equal(first, `1. ${'x'.repeat(199)}…`);
  assert.equal(first.length, 203);
  assert.ok(lines.includes("2. a ''' b '''text"));
  assert.ok(lines.includes('3. tab and return'));
  assert.doesNotMatch(r.out, /```/);
});

test('main: unlinked lists at most 40 topics', () => {
  const text = Array.from({ length: 45 }, (_, i) => `- [ ] topic ${i + 1}`).join('\n') + '\n- [ ] linked #1\n';
  const dir = topicsRepo('main-many', text);
  const r = run([], dir, fakeExec(answer(0, GITHUB_MAIN)));
  assert.match(r.out, /^unlinked: 45$/m);
  assert.match(r.out, /^40\. topic 40$/m);
  assert.doesNotMatch(r.out, /^41\. /m);
});

test('main: usage errors exit 2 and print nothing on stdout', () => {
  const dir = topicsRepo('main-usage');
  for (const argv of [['--nope'], ['--handover'], ['stray'], ['--compare=yes'], ['-h']]) {
    const r = run(argv, dir, fakeExec());
    assert.equal(r.code, 2, argv.join(' '));
    assert.equal(r.out, '', argv.join(' '));
    assert.match(r.err, /^usage: /, argv.join(' '));
  }
});

test('main: an empty or missing --hosts value is valid', () => {
  const dir = topicsRepo('main-hosts');
  for (const argv of [['--hosts'], ['--hosts', ''], ['--hosts='], ['--hosts', '--compare'], ['--hosts', '${user_config.forgeHosts}']]) {
    const r = run(argv, dir, fakeExec(answer(0, GITHUB_MAIN)));
    assert.equal(r.code, 0, argv.join(' '));
    assert.match(r.out, /^states: #33 open/m, argv.join(' '));
  }
  assert.match(run(['--hosts', '--compare'], dir, fakeExec(answer(0, GITHUB_MAIN))).out, /^baseline: none$/m);
});

test('end to end: the command asks a gh found on PATH, without a shell', SH, () => {
  const dir = topicsRepo('e2e');
  const bin = freshDir('bin');
  const argsFile = path.join(bin, 'args.txt');
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nprintf '%s' '${json(GITHUB_MAIN)}'\n`,
    { mode: 0o755 },
  );
  const r = spawnSync(process.execPath, [SCRIPT, '--hosts', '', '--handover', path.join(rootOf(dir), 'HANDOVER.md')], {
    cwd: dir,
    env: { ...GIT_ENV, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [...head(dir), 'states: #33 open · #36 merged · #12 closed', ...tail, ''].join('\n'));
  const args = fs.readFileSync(argsFile, 'utf8').split('\n');
  assert.deepEqual(args.slice(0, 3), ['api', 'graphql', '-f']);
  assert.deepEqual(args.slice(4, 10), ['-f', 'owner=acme', '-f', 'name=widgets', '--hostname', 'github.com']);
});

// Runs the script as a process, so a read that blocks ends in a timeout instead of a hung test run.
function runProcess(argv, cwd) {
  return spawnSync(process.execPath, [SCRIPT, ...argv], {
    cwd, env: GIT_ENV, encoding: 'utf8', timeout: 5000,
  });
}

const mkfifo = p => {
  const r = spawnSync('mkfifo', [p]);
  assert.equal(r.status, 0, 'mkfifo');
};

test('main: a HANDOVER.md that links to a FIFO gives baseline: none without blocking', SH, () => {
  const dir = topicsRepo('fifo-link', '- [ ] plain topic\n');
  const fifo = path.join(dir, 'pipe');
  mkfifo(fifo);
  fs.symlinkSync(fifo, path.join(dir, 'HANDOVER.md'));
  const r = runProcess(['--compare', '--handover', 'HANDOVER.md'], dir);
  assert.equal(r.signal, null, 'the script did not finish in time');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\nbaseline: none\n$/);
});

test('main: a HANDOVER.md that is a FIFO gives baseline: none without blocking', SH, () => {
  const dir = topicsRepo('fifo', '- [ ] plain topic\n');
  mkfifo(path.join(dir, 'HANDOVER.md'));
  const r = runProcess(['--compare', '--handover', 'HANDOVER.md'], dir);
  assert.equal(r.signal, null, 'the script did not finish in time');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\nbaseline: none\n$/);
});

test('main: a HANDOVER.md that is a link, a directory or larger than 1 MiB gives baseline: none', () => {
  const dir = topicsRepo('handover-odd');
  const exec = fakeExec(answer(0, GITHUB_MAIN));
  const good = '## Topics\n- Link states: #33 open\n';
  const ho = path.join(dir, 'HANDOVER.md');
  fs.writeFileSync(ho, good);
  assert.match(run(['--compare', '--handover', ho], dir, exec).out, /^baseline: #33 open$/m);
  fs.writeFileSync(ho, good + 'x'.repeat(1024 * 1024));
  assert.match(run(['--compare', '--handover', ho], dir, exec).out, /\nbaseline: none\n$/);
  fs.rmSync(ho);
  fs.mkdirSync(ho);
  assert.match(run(['--compare', '--handover', ho], dir, exec).out, /\nbaseline: none\n$/);
  if (process.platform !== 'win32') {
    const real = path.join(dir, 'real.md');
    fs.writeFileSync(real, good);
    const link = path.join(dir, 'LINKED.md');
    fs.symlinkSync(real, link);
    assert.match(run(['--compare', '--handover', link], dir, exec).out, /\nbaseline: none\n$/);
  }
});

test('findTopicsFile and main: a TOPICS.md larger than 1 MiB is left alone', () => {
  const dir = repo('topics-large');
  fs.writeFileSync(path.join(dir, 'TOPICS.md'), '- [ ] big #1\n' + 'x'.repeat(1024 * 1024));
  const f = tl.findTopicsFile(dir, fakeExec());
  assert.equal(f.file, null);
  assert.match(f.note, /TOPICS\.md is larger than 1 MiB/);
  const exec = fakeExec(answer(0, GITHUB_MAIN));
  const r = run(['--compare'], dir, exec);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'topics: none\nnote: TOPICS.md is larger than 1 MiB: left alone\n');
  assert.equal(exec.forgeCalls().length, 0);
});

test('main: the states, baseline and difference lines list at most 100 tokens', () => {
  const now = Array.from({ length: 105 }, (_, i) => `- [ ] topic #${i + 1}`).join('\n') + '\n';
  const dir = topicsRepo('main-cap', now);
  const repository = {};
  for (let i = 1; i <= 100; i++) repository[`n${i}`] = { __typename: 'Issue', state: 'OPEN' };
  const before = Array.from({ length: 105 }, (_, i) => `#${i + 1001} open`).join(' · ');
  const ho = path.join(dir, 'HANDOVER.md');
  fs.writeFileSync(ho, `## Topics\n- Link states: ${before}\n`);
  const r = run(['--compare', '--handover', ho], dir, fakeExec(answer(0, { data: { repository } })));
  const line = name => r.out.split('\n').find(l => l.startsWith(`${name}: `));
  for (const name of ['states', 'baseline', 'added', 'dropped']) {
    assert.ok(line(name), name);
    assert.equal(line(name).split(' · ').length, 101, name);
    assert.match(line(name), / · \+5 more$/, name);
  }
  assert.equal(line('changed'), undefined);
});

test('main: a --hosts value starting with -- is a value, not an option', () => {
  const dir = topicsRepo('main-dashhost', TOPICS, 'git@gitlab.example.com:group/proj.git');
  const exec = fakeExec(answer(0, { state: 'opened' }));
  const r = run(['--hosts', '--gitlab.example.com', '--compare'], dir, exec);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^note: gitlab\.example\.com is not an allowed forge host/m);
  assert.match(r.out, /^baseline: none$/m);
  assert.equal(exec.forgeCalls().length, 0);
});

test('main: entry text drops format characters and is cut by code points', () => {
  const rlo = String.fromCharCode(0x202e);
  const zwsp = String.fromCharCode(0x200b);
  const smile = String.fromCodePoint(0x1f600);
  const dir = topicsRepo('main-unicode', `- [ ] safe${rlo}txt.exe${zwsp}\n- [ ] ${'a'.repeat(198)}${smile.repeat(5)}\n`);
  const lines = run([], dir, fakeExec()).out.split('\n');
  assert.ok(lines.includes('1. safe txt.exe'), lines[3]);
  const cut = lines.find(l => l.startsWith('2. ')).slice(3);
  assert.equal(cut, `${'a'.repeat(198)}${smile}…`);
  assert.equal(Buffer.from(cut, 'utf8').toString('utf8'), cut, 'no lone surrogate');
});

test('fetchStates: GitLab lookups stop at the 30-second deadline and say how many were left out', () => {
  const exec = fakeExec(answer(0, { state: 'opened' }));
  let t = 0;
  const clock = () => t;
  const counting = (...a) => {
    t += 11000; // each call takes 11 s
    return exec(...a);
  };
  counting.forgeCalls = exec.forgeCalls;
  const r = tl.fetchStates(['#1', '#2', '#3', '#4', '#5'], { url: 'git@gitlab.com:g/p.git', hosts: '' }, counting, clock);
  assert.deepEqual(Object.keys(r.states), ['#1', '#2', '#3']);
  assert.equal(r.note, 'glab answered too slowly: 2 links were not asked');
});

test('fetchStates: a missing glab and a timeout are told apart', () => {
  const gone = () => ({ status: null, stdout: '', stderr: '', error: 'ENOENT' });
  assert.equal(tl.fetchStates(['#1'], { url: 'git@gitlab.com:g/p.git', hosts: '' }, gone).note, 'glab: not installed');
  const slow = () => ({ status: null, stdout: '', stderr: '', error: 'ETIMEDOUT' });
  assert.equal(tl.fetchStates(['#1'], { url: 'git@github.com:o/r.git', hosts: '' }, slow).note, 'gh: no answer in time');
});
