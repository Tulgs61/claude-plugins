#!/usr/bin/env node
'use strict';
// The topics list (TOPICS.md) as the handover skills need it.
//
// As a command, `node topics-links.js [--hosts "<host> <host>"] [--handover <path>] [--compare]` finds
// TOPICS.md at the main checkout's root, asks gh or glab for the state of the issues and PRs its
// entries link, and prints one fact per line. As a module, it gives the tests every step on its own.
//
// The topics-list plugin keeps its own copy of the reading rules (plugins/topics-list/hooks/core.mjs, an ES
// module for the mod engine that session-handover cannot rely on). tests/topics-links-parity.test.mjs keeps
// the two from drifting.
//
// TOPICS.md is untrusted text: it is read only as a regular file inside the main checkout root, and
// entry text is printed on one line, capped. This script writes no file; child processes are started
// with argument arrays, never through a shell.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FILE_NAME = 'TOPICS.md';
const ITEM = /^( *)([-*+]) \[([ xX])\](?: (.*))?$/;
// A fence at any depth, and what follows it: only one with nothing after it closes a block.
const FENCE = /^ *(`{3,}(?![^`\r\u2028\u2029]*`)|~{3,})([^]*)/;
// Entries and fences looked at to tell whether a code block nested deep is whole, so that a file full of fences stays quick to read.
const MAX_SCAN = 500;
const HOST = /^\w[\w.-]*$/;
const ALWAYS_ALLOWED = ['github.com', 'gitlab.com'];

// ---- reading TOPICS.md ----------------------------------------------------------------------

const indentOf = raw => /^ */.exec(raw)[0].length;

// A block with no closing fence, or one holding an entry less indented than its fence (so one seems to be
// missing), belongs to no entry as a whole.
function split(lines, from) {
  for (const l of lines.slice(from)) delete l.block;
}

// For every line the next one that is an entry or a fence, or the number of lines: text in between costs a
// look ahead nothing.
function nextMarks(raws) {
  const next = new Array(raws.length);
  let mark = raws.length;
  for (let i = raws.length - 1; i >= 0; i--) {
    next[i] = mark;
    if (ITEM.test(raws[i]) || FENCE.test(raws[i])) mark = i;
  }
  return next;
}

// The code block that a fence indented by 4 or more spaces opens at `from`: its closing line as `end`, or -1
// when the fence is read as text; then fences with its indentation are text up to line `plain`. The same
// function as in core.mjs, which says when a block is text.
function deepBlock(raws, next, from, limit) {
  const indent = indentOf(raws[from]);
  const fence = FENCE.exec(raws[from])[1];
  let end = -1;
  let entries = false; // lines like an entry in the block
  let whole = true;
  let inner = false; // other fences in the block
  let after = 0; // fences after it
  let seen = 0; // entries and fences looked at
  let j = next[from];
  for (; j < raws.length && seen < MAX_SCAN; j = next[j]) {
    seen++;
    const item = ITEM.exec(raws[j]);
    if (item) {
      if (item[1].length < indent) break;
      entries = true;
      continue;
    }
    const f = FENCE.exec(raws[j]);
    const ind = indentOf(raws[j]);
    if (ind <= 3 || (end >= 0 && ind < indent)) break;
    if (end >= 0) after++;
    else if (f[2].trim() !== '' || f[1][0] !== fence[0] || f[1].length < fence.length || ind > limit) inner = true;
    else {
      end = j;
      if (!entries) break;
      whole = !inner && ind === indent;
    }
  }
  if (entries && seen === MAX_SCAN && j < raws.length) whole = false; // there may be more fences
  if (end >= 0 && whole && after % 2 === 0) return { end, plain: -1 };
  return { end: -1, plain: end >= 0 ? j - 1 : -1 };
}

// Item lines with their indentation; lines inside a fenced code block are text, whatever they look
// like. A fence closes only on a line holding nothing but a fence of the same kind, at least as long; a line
// with a backtick after its opening ones is inline code. A fence is indented by up to 3 spaces, or by up to 3
// more than the text of the entry it is nested under. The lines of a block carry the indentation of the opening
// one (`block`): the block belongs to one entry as a whole.
function parse(text) {
  const raws = String(text ?? '').split(/\r?\n/);
  const next = nextMarks(raws);
  const lines = [];
  let fence = '';
  let block = 0;
  let opened = 0; // where the last block starts
  let deep = -1; // the last line of a block whose fence is indented by 4 or more
  let plain = { indent: -1, last: -1 }; // fences with this indentation are text up to this line
  const open = []; // the indentation of every entry the next line can be nested under
  const nest = indent => {
    while (open.length && open[open.length - 1] >= indent) open.pop();
  };
  raws.forEach((raw, i) => {
    if (i <= deep) {
      lines.push({ raw, block });
      return;
    }
    const opening = /^ {0,3}(`{3,}(?![^`\r\u2028\u2029]*`)|~{3,})/.exec(raw);
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(raw);
    if (fence) {
      lines.push({ raw, block });
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        fence = '';
        if (lines.slice(opened).some(l => (ITEM.exec(l.raw)?.[1].length ?? block) < block)) split(lines, opened);
        for (const l of lines.slice(opened)) if (l.raw.trim() !== '') nest(l.block ?? indentOf(l.raw));
      }
      return;
    }
    if (opening) {
      fence = opening[1];
      block = indentOf(raw);
      opened = lines.length;
      lines.push({ raw, block });
      return;
    }
    const m = ITEM.exec(raw);
    if (m || raw.trim() !== '') nest(indentOf(raw));
    if (!m && open.length && FENCE.test(raw)) {
      // An entry's text starts 2 characters after its bullet.
      const limit = open[open.length - 1] + 5;
      const indent = indentOf(raw);
      if (indent <= limit && (indent !== plain.indent || i > plain.last)) {
        const found = deepBlock(raws, next, i, limit);
        deep = found.end;
        if (found.plain >= 0) plain = { indent, last: found.plain };
      }
      if (deep >= i) {
        block = indent;
        lines.push({ raw, block });
        return;
      }
    }
    if (!m) lines.push({ raw });
    else {
      open.push(m[1].length);
      lines.push({ raw, indent: m[1].length, done: m[3] !== ' ', text: (m[4] ?? '').trim() });
    }
  });
  if (fence) split(lines, opened);
  return lines;
}

// The item tree. A non-blank text line ends every entry it is not indented under.
function tree(text) {
  const roots = [];
  const stack = [];
  for (const line of parse(text)) {
    if (!('indent' in line)) {
      if (line.raw.trim() !== '') {
        const ind = line.block ?? indentOf(line.raw);
        while (stack.length && stack[stack.length - 1].indent >= ind) stack.pop();
      }
      continue;
    }
    while (stack.length && stack[stack.length - 1].indent >= line.indent) stack.pop();
    const node = { done: line.done, text: line.text, children: [] };
    (stack.length ? stack[stack.length - 1].node.children : roots).push(node);
    stack.push({ indent: line.indent, node });
  }
  return roots;
}

function flatten(nodes) {
  const out = [];
  const walk = list => list.forEach(n => (out.push(n), walk(n.children)));
  walk(nodes);
  return out;
}

const subtreeDone = node => node.done && node.children.every(subtreeDone);

const unique = list => [...new Set(list)];
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** `#12` (issue or GitHub PR) and `!12` (GitLab merge request) tokens in an entry's text. */
function links(text) {
  const out = new Set();
  const re = /(^|[\s(\[,;])([#!])(\d{1,7})(?![\w-])/g;
  let m;
  while ((m = re.exec(String(text ?? '')))) out.add(m[2] + m[3]);
  return [...out];
}

/** Top-level entries; `open` is "not every entry in the subtree ticked". */
function topics(text) {
  return tree(text).map(node => ({
    text: node.text,
    open: !subtreeDone(node),
    tokens: unique(flatten([node]).flatMap(n => links(n.text))),
  }));
}

/** Every token of every entry, first appearance first. */
function allTokens(text) {
  return unique(flatten(tree(text)).flatMap(n => links(n.text)));
}

// ---- forge hosts ------------------------------------------------------------------------------

// gh and glab may send a token from the environment to whatever host they are pointed at, and the
// host comes from the repository's remote: only known hosts are asked. A list entry that is not a
// plain host name is dropped, so it can never reach a command line.
function listedHosts(extra) {
  return String(extra ?? '').toLowerCase().split(/[\s,]+/).filter(h => HOST.test(h));
}

function hostAllowed(host, extra) {
  const h = String(host ?? '').trim().toLowerCase();
  if (!HOST.test(h)) return false;
  if (ALWAYS_ALLOWED.includes(h)) return true;
  if (!h.includes('github') && !h.includes('gitlab')) return false;
  return listedHosts(extra).includes(h);
}

/**
 * Forge and project from a remote URL. GitLab is recognised by a host name containing "gitlab".
 * Owner, project and host must start with a word character, so none can pass for an option.
 */
function parseRemote(url) {
  const u = String(url ?? '').trim();
  let host;
  let repoPath;
  let m = /^[\w.-]+@([^:/]+):(.+)$/.exec(u);
  if (m) [, host, repoPath] = m;
  else {
    m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(u);
    if (!m) return null;
    [, host, repoPath] = m;
  }
  repoPath = repoPath.replace(/\.git$/, '').replace(/\/+$/, '');
  if (!/^\w[\w.-]*(\/\w[\w.-]*)+$/.test(repoPath) || !HOST.test(host)) return null;
  const h = host.toLowerCase();
  if (h === 'github.com' || h.includes('github')) {
    if (repoPath.split('/').length !== 2) return null;
    return { forge: 'github', host: h, path: repoPath };
  }
  if (h.includes('gitlab')) return { forge: 'gitlab', host: h, path: repoPath };
  return null;
}

// ---- child processes ----------------------------------------------------------------------------

/** Runs a command without a shell. `stderr` is extra: callers may only rely on status and stdout. */
function defaultExec(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10000, windowsHide: true });
  const error = r.error && r.error.code ? r.error.code : r.signal ? `SIG:${r.signal}` : null;
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error };
}

/** Why a child gave no exit status: `ENOENT` (not installed), a timeout, or unknown. */
function noAnswer(tool, r) {
  if (r.error === 'ENOENT') return `${tool}: not installed`;
  if (r.error === 'ETIMEDOUT') return `${tool}: no answer in time`;
  if (typeof r.error === 'string' && r.error) return `${tool}: no answer (${oneLine(r.error, 40)})`;
  return `${tool}: no answer (not installed, or timed out)`;
}

/**
 * One printable line: control and format characters (bidi controls among them) become spaces; at
 * most `max` code points, so a surrogate pair is never split.
 */
const oneLine = (s, max = 160) => {
  const t = String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return t.length <= max ? t : [...t].slice(0, max).join('');
};

const MAX_FILE_BYTES = 1024 * 1024;
const TOO_LARGE = `${FILE_NAME} is larger than 1 MiB: left alone`;

/**
 * Reads a file only when it is a regular file of at most 1 MiB. It is opened once, without following
 * a symbolic link and without blocking on a FIFO, and checked on that descriptor, so nothing can be
 * swapped in between the check and the read. Where O_NOFOLLOW does not exist (Windows), an lstat
 * comes first. Returns `{ text }` or `{ problem: 'missing' | 'link' | 'not a regular file' |
 * 'too large' | 'unreadable' }`.
 */
function readRegular(file) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fd;
  try {
    if (O_NOFOLLOW === undefined) {
      const st = fs.lstatSync(file);
      if (st.isSymbolicLink()) return { problem: 'link' };
      if (!st.isFile()) return { problem: 'not a regular file' };
      fd = fs.openSync(file, 'r');
    } else {
      fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | (O_NONBLOCK || 0));
    }
  } catch (err) {
    const code = err && err.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { problem: 'missing' };
    if (code === 'ELOOP' || code === 'EMLINK') return { problem: 'link' };
    return { problem: 'unreadable' };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { problem: 'not a regular file' };
    if (st.size > MAX_FILE_BYTES) return { problem: 'too large' };
    // Read at most one byte past the cap, so a file that grew after the fstat is still refused.
    const buf = Buffer.alloc(MAX_FILE_BYTES + 1);
    let len = 0;
    for (let n; len < buf.length && (n = fs.readSync(fd, buf, len, buf.length - len, len)) > 0; ) len += n;
    if (len > MAX_FILE_BYTES) return { problem: 'too large' };
    return { text: buf.toString('utf8', 0, len) };
  } catch {
    return { problem: 'unreadable' };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // nothing to do
    }
  }
}
const firstLine = s => oneLine(String(s ?? '').trim().split(/\r?\n/)[0]);

// ---- locating TOPICS.md -------------------------------------------------------------------------

/** The main checkout's root, so every worktree of a repository shares one list. */
function mainRoot(dir, exec) {
  const common = exec('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  const c = common && common.status === 0 ? String(common.stdout).trim() : '';
  if (c && path.basename(path.resolve(dir, c)) === '.git') return path.dirname(path.resolve(dir, c));
  const top = exec('git', ['-C', dir, 'rev-parse', '--show-toplevel']);
  const t = top && top.status === 0 ? String(top.stdout).trim() : '';
  return t ? path.resolve(dir, t) : dir;
}

const realpath = p => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

/** Whether `child` resolves to a place strictly inside `parent`. */
function resolvesInside(child, parent) {
  const c = realpath(child);
  const p = realpath(parent);
  if (!c || !p) return false;
  const rel = path.relative(p, c);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * TOPICS.md at the main checkout's root (outside git: at `cwd`). A cloned repository can ship it as a
 * link to a file elsewhere, so anything but a regular file inside the root is left alone, with a note.
 */
function findTopicsFile(cwd, exec = defaultExec) {
  const dir = path.resolve(String(cwd ?? '.'));
  const root = mainRoot(dir, exec);
  const file = path.join(root, FILE_NAME);
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return { file: null, root, note: null };
    return { file: null, root, note: `${FILE_NAME} could not be read: left alone` };
  }
  if (st.isSymbolicLink()) {
    const outside = !resolvesInside(file, root);
    return { file: null, root, note: `${FILE_NAME} is a symbolic link${outside ? ' to a place outside the repository' : ''}: left alone` };
  }
  if (!st.isFile()) return { file: null, root, note: `${FILE_NAME} is not a regular file: left alone` };
  if (st.size > MAX_FILE_BYTES) return { file: null, root, note: TOO_LARGE };
  if (!resolvesInside(file, root)) return { file: null, root, note: `${FILE_NAME} resolves outside the repository: left alone` };
  return { file, root, note: null };
}

// ---- forge states -------------------------------------------------------------------------------

const MAX_GITHUB_LINKS = 100;
const MAX_GITLAB_LINKS = 40;
const STATE = /^(open|closed|merged|not planned|not found|\?)$/;
const TOKEN = /^[#!]\d{1,7}$/;
/** An HTTP 404 answer from glab, not just any "404" in its message (an issue number, a URL). */
const NOT_FOUND = /\b404 Not Found\b|\bHTTP 404\b/i;
/** GitLab has no batch lookup: no new call starts once a refresh has run this long. */
const GITLAB_DEADLINE_MS = 30000;
/** Tokens listed per line at most; more end the line with ` · +<N> more`. */
const MAX_LISTED = 100;
const MORE_TAIL = / · \+\d+ more$/;

/** Joins the parts of a states line, the first 100 of them and a `+<N> more` tail. */
function listLine(parts) {
  const shown = parts.slice(0, MAX_LISTED);
  if (parts.length > MAX_LISTED) shown.push(`+${parts.length - MAX_LISTED} more`);
  return shown.join(' · ');
}

/** One GraphQL query for the given `#n` tokens of a GitHub repository. */
function githubQuery(tokens) {
  const nums = [...new Set(tokens.map(t => Number(t.slice(1))))];
  const fields = '__typename ... on Issue { state stateReason } ... on PullRequest { state }';
  const parts = nums.map(n => `n${n}: issueOrPullRequest(number: ${n}) { ${fields} }`);
  return `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${parts.join(' ')} } }`;
}

function githubStates(json, tokens) {
  const repo = json && typeof json === 'object' ? json.data && json.data.repository : null;
  const out = {};
  if (!repo || typeof repo !== 'object') return out;
  for (const token of tokens) {
    // By number, so `#012` gets the state of issue 12 (the query asks `n12`).
    const key = `n${Number(token.slice(1))}`;
    if (!has(repo, key)) continue;
    const node = repo[key];
    if (!node) out[token] = 'not found';
    else if (node.__typename === 'PullRequest') out[token] = node.state === 'MERGED' ? 'merged' : node.state === 'CLOSED' ? 'closed' : 'open';
    else out[token] = node.state === 'OPEN' ? 'open' : node.stateReason === 'NOT_PLANNED' ? 'not planned' : 'closed';
  }
  return out;
}

/** Why a GraphQL answer holds no states, or null. */
function githubProblem(json) {
  if (json && json.data && json.data.repository) return null;
  const msg = (json && Array.isArray(json.errors) && json.errors[0] && json.errors[0].message) || (json && json.message);
  return `gh: ${typeof msg === 'string' ? oneLine(msg) : 'repository not found'}`;
}

function fromGithub(list, info, exec) {
  const states = {};
  let note = null;
  const nums = list.filter(t => t.startsWith('#'));
  const asked = nums.slice(0, MAX_GITHUB_LINKS);
  if (asked.length) {
    const [owner, name] = info.path.split('/');
    const args = ['api', 'graphql', '-f', `query=${githubQuery(asked)}`, '-f', `owner=${owner}`, '-f', `name=${name}`];
    // Always named, so gh never picks a host from its own configuration or the environment.
    args.push('--hostname', info.host);
    const r = exec('gh', args) || {};
    if (r.status === null || r.status === undefined) note = noAnswer('gh', r);
    else {
      // gh exits non-zero when one of the numbers does not exist but still prints the rest.
      let json = null;
      try {
        json = JSON.parse(r.stdout);
      } catch {
        note = `gh: ${firstLine(r.stderr) || 'no answer'}`;
      }
      if (json !== null && typeof json === 'object') {
        note = githubProblem(json);
        Object.assign(states, githubStates(json, asked));
      } else if (!note) note = 'gh: no answer';
    }
  }
  if (nums.length > asked.length) note = note || `only the first ${MAX_GITHUB_LINKS} links were asked`;
  return { states, note };
}

function gitlabPath(project, token) {
  const kind = token.startsWith('!') ? 'merge_requests' : 'issues';
  return `projects/${encodeURIComponent(project)}/${kind}/${Number(token.slice(1))}`;
}

function gitlabState(j, token) {
  const state = j && typeof j === 'object' ? j.state : undefined;
  if (token.startsWith('!')) return state === 'merged' ? 'merged' : state === 'opened' ? 'open' : j ? 'closed' : 'not found';
  if (!j) return 'not found';
  return state === 'opened' ? 'open' : 'closed';
}

function fromGitlab(list, info, exec, now = Date.now) {
  const states = {};
  let note = null;
  const asked = list.slice(0, MAX_GITLAB_LINKS);
  const started = now();
  for (let i = 0; i < asked.length; i++) {
    if (now() - started > GITLAB_DEADLINE_MS) {
      note = `glab answered too slowly: ${asked.length - i} links were not asked`;
      break;
    }
    const token = asked[i];
    const r = exec('glab', ['api', gitlabPath(info.path, token), '--hostname', info.host]) || {};
    if (r.status === 0) {
      try {
        states[token] = gitlabState(JSON.parse(r.stdout), token);
      } catch {
        note = 'glab: unreadable answer';
      }
    } else if (r.status !== null && r.status !== undefined && NOT_FOUND.test(`${r.stderr || ''}\n${r.stdout || ''}`)) {
      states[token] = gitlabState(null, token);
    } else {
      note = r.status === null || r.status === undefined
        ? noAnswer('glab', r)
        : `glab: ${firstLine(r.stderr) || firstLine(r.stdout) || 'failed'}`;
      break;
    }
  }
  if (list.length > MAX_GITLAB_LINKS) note = note || `only the first ${MAX_GITLAB_LINKS} links were asked`;
  return { states, note };
}

/**
 * The state of each token, from one `gh api graphql` call or one `glab api` call per token.
 * `remote` is `{ url, hosts }`: the origin URL and the --hosts value. Tokens left out of `states`
 * are unknown; `note` says why, when it is not just a number the forge does not have.
 */
function fetchStates(tokens, remote, exec = defaultExec, now = Date.now) {
  const list = unique((tokens || []).filter(t => TOKEN.test(t)));
  if (!list.length) return { states: {}, note: null };
  const r = typeof remote === 'string' ? { url: remote, hosts: '' } : remote || {};
  const info = parseRemote(r.url);
  if (!info) return { states: {}, note: 'no GitHub or GitLab remote named origin' };
  if (!hostAllowed(info.host, r.hosts)) {
    return { states: {}, note: `${info.host} is not an allowed forge host; add it to the session-handover plugin's forgeHosts option to ask it` };
  }
  return info.forge === 'github' ? fromGithub(list, info, exec) : fromGitlab(list, info, exec, now);
}

/** `#33 open · #36 merged`; a token without a known state is `?`; past 100 tokens, `+<N> more`. */
function formatStates(tokens, states) {
  const s = states || {};
  return listLine(
    tokens.map(t => {
      const v = has(s, t) ? s[t] : '?';
      return `${t} ${typeof v === 'string' && STATE.test(v) ? v : '?'}`;
    }),
  );
}

// ---- baseline in HANDOVER.md --------------------------------------------------------------------

/**
 * The link states recorded by the `- Link states:` line of the `## Topics` section, outside code
 * fences; null when there is none, it says `unknown (...)`, or it does not read as states.
 */
function baselineOf(handoverText) {
  let fence = '';
  let inSection = false;
  let value = null;
  for (const raw of String(handoverText ?? '').split(/\r?\n/)) {
    const open = /^ {0,3}(`{3,}(?![^`\r\u2028\u2029]*`)|~{3,})/.exec(raw);
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(raw);
    if (fence) {
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = '';
      continue;
    }
    if (open) {
      fence = open[1];
      continue;
    }
    if (/^#{1,2}\s/.test(raw)) {
      if (inSection) break;
      inSection = /^##\s+Topics\s*$/.test(raw);
      continue;
    }
    const m = inSection && /^- Link states:(.*)$/.exec(raw);
    if (m) {
      value = m[1].trim();
      break;
    }
  }
  // A `+<N> more` tail names tokens that were not recorded: only the listed ones count.
  if (value) value = value.replace(MORE_TAIL, '');
  if (!value) return null;
  const out = {};
  for (const part of value.split(' · ')) {
    const m = /^([#!]\d{1,7}) (.+)$/.exec(part.trim());
    if (!m || !STATE.test(m[2])) return null;
    if (!has(out, m[1])) out[m[1]] = m[2];
  }
  return out;
}

/** What changed between two state maps. A `?` on either side is never a change. */
function diffStates(baseline, current) {
  const b = baseline || {};
  const c = current || {};
  const changed = [];
  const added = [];
  const dropped = [];
  for (const [token, now] of Object.entries(c)) {
    if (!has(b, token)) added.push([token, now]);
    else if (b[token] !== '?' && now !== '?' && b[token] !== now) changed.push([token, b[token], now]);
  }
  for (const token of Object.keys(b)) if (!has(c, token)) dropped.push(token);
  return { changed, added, dropped };
}

// ---- the command --------------------------------------------------------------------------------

const USAGE = 'usage: node topics-links.js [--hosts "<host> <host>"] [--handover <path>] [--compare]';
const MAX_ITEM_CHARS = 200;
const MAX_UNLINKED = 40;

/** An entry's text as printed: one line, capped, and unable to open or close a code fence. */
const shown = text => {
  const t = oneLine(text, Infinity).replace(/`{3,}/g, "'''");
  const points = [...t];
  return points.length > MAX_ITEM_CHARS ? points.slice(0, MAX_ITEM_CHARS - 1).join('') + '…' : t;
};

/** What ends a --hosts value: the script's other options. Anything else is the value. */
const isOption = a => a === '--handover' || a === '--compare' || a.startsWith('--handover=') || a.startsWith('--hosts=');

/**
 * `{ hosts, handover, compare }`, or `{ error }`. An empty or missing --hosts value is valid; a value
 * that starts with `--` is still a value (a malformed host entry, dropped later).
 */
function parseArgs(argv) {
  const opts = { hosts: '', handover: null, compare: false };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    const eq = /^(--hosts|--handover)=(.*)$/s.exec(a);
    if (eq && eq[1] === '--hosts') opts.hosts = eq[2];
    else if (eq) {
      if (!eq[2]) return { error: '--handover needs a path' };
      opts.handover = eq[2];
    } else if (a === '--hosts') {
      const next = argv[i + 1];
      if (next !== undefined && !isOption(String(next))) opts.hosts = String(argv[++i]);
      else opts.hosts = '';
    } else if (a === '--handover') {
      const next = argv[i + 1];
      if (next === undefined || next === '' || String(next).startsWith('--')) return { error: '--handover needs a path' };
      opts.handover = String(argv[++i]);
    } else if (a === '--compare') opts.compare = true;
    else return { error: a.startsWith('-') ? `unknown option ${oneLine(a, 40)}` : `unexpected argument ${oneLine(a, 40)}` };
  }
  return opts;
}

/** TOPICS.md relative to the handover's directory, with forward slashes. */
function linkPath(handoverPath, file) {
  const dir = path.dirname(handoverPath);
  const from = realpath(dir) || dir;
  const to = realpath(file) || file;
  return path.relative(from, to).split(path.sep).join('/');
}

function report(opts, cwd, exec, out) {
  const found = findTopicsFile(cwd, exec);
  let text = null;
  let note = found.note;
  if (found.file) {
    const r = readRegular(found.file);
    if (has(r, 'text')) text = r.text;
    else if (r.problem === 'too large') note = TOO_LARGE;
    else if (r.problem === 'link') note = `${FILE_NAME} is a symbolic link: left alone`;
    else if (r.problem === 'not a regular file') note = `${FILE_NAME} is not a regular file: left alone`;
    else if (r.problem !== 'missing') note = `${FILE_NAME} could not be read: left alone`;
  }
  if (text === null) {
    out.push('topics: none');
    if (note) out.push(`note: ${oneLine(note)}`);
    return;
  }
  const handover = opts.handover ? path.resolve(cwd, opts.handover) : null;
  out.push(`topics: ${found.file}`);
  if (handover) out.push(`link: ${linkPath(handover, found.file)}`);
  const tops = topics(text);
  const open = tops.filter(t => t.open).length;
  out.push(`counts: ${open} open, ${tops.length - open} done`);

  const tokens = allTokens(text);
  let states = {};
  if (tokens.length) {
    const r = exec('git', ['-C', found.root, 'remote', 'get-url', 'origin']) || {};
    const url = r.status === 0 ? String(r.stdout).trim() : '';
    ({ states, note } = fetchStates(tokens, { url, hosts: opts.hosts }, exec));
    // A line of nothing but `?` says less than the note that explains it.
    if (!note || tokens.some(t => has(states, t))) out.push(`states: ${formatStates(tokens, states)}`);
  }
  if (note) out.push(`note: ${oneLine(note)}`);

  const unlinked = tops.filter(t => t.open && !t.tokens.length);
  out.push(`unlinked: ${unlinked.length}`);
  unlinked.slice(0, MAX_UNLINKED).forEach((t, i) => out.push(`${i + 1}. ${shown(t.text)}`));

  if (!opts.compare) return;
  // The handover is read like TOPICS.md: a regular file of at most 1 MiB, never through a link.
  const read = handover ? readRegular(handover) : null;
  const baseline = read && has(read, 'text') ? baselineOf(read.text) : null;
  if (!baseline) {
    out.push('baseline: none');
    return;
  }
  out.push(`baseline: ${formatStates(Object.keys(baseline), baseline)}`);
  const current = Object.fromEntries(tokens.map(t => [t, has(states, t) ? states[t] : '?']));
  const d = diffStates(baseline, current);
  if (d.changed.length) out.push(`changed: ${listLine(d.changed.map(([t, was, now]) => `${t} ${was} -> ${now}`))}`);
  if (d.added.length) out.push(`added: ${listLine(d.added.map(([t, now]) => `${t} ${now}`))}`);
  if (d.dropped.length) out.push(`dropped: ${listLine(d.dropped)}`);
}

/**
 * The command. Exit code 0 for every outcome except a usage error (2). `io.error` (optional) takes
 * the usage message; it defaults to stderr.
 */
function main(argv, io = {}) {
  const cwd = io.cwd || process.cwd();
  const exec = io.exec || defaultExec;
  const write = io.write || (s => process.stdout.write(s));
  const error = io.error || (s => process.stderr.write(s));
  const opts = parseArgs(argv || []);
  if (opts.error) {
    error(`${USAGE}\n${opts.error}\n`);
    return 2;
  }
  const out = [];
  try {
    report(opts, cwd, exec, out);
  } catch (err) {
    out.push(`note: topics-links failed: ${firstLine(err && err.message) || 'unknown error'}`);
  }
  write(out.join('\n') + '\n');
  return 0;
}

module.exports = {
  FILE_NAME,
  tree,
  links,
  topics,
  allTokens,
  parseRemote,
  hostAllowed,
  findTopicsFile,
  fetchStates,
  formatStates,
  baselineOf,
  diffStates,
  main,
  defaultExec,
};

if (require.main === module) process.exitCode = main(process.argv.slice(2));
