// The session-handover plugin reads TOPICS.md and forge answers with its own copy of the topics-list
// plugin's rules (plugins/session-handover/scripts/topics-links.js). This test holds the two copies together.
// Node built-ins only. Run: node --test tests/topics-links-parity.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as core from '../plugins/topics-list/hooks/core.mjs';

const require = createRequire(import.meta.url);
const tl = require('../plugins/session-handover/scripts/topics-links.js');

// The fixtures of plugins/session-handover/tests/topics-links.test.js, plus a few edge cases.
const FIXTURES = {
  nested: [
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
  ].join('\n'),
  fenced: [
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
  ].join('\n'),
  nestedFence: '- [ ] a #1\n  ```sh\nnpm run x\n- [ ] no entry #2\n\n  ```\n  - [ ] child #3\n- [ ] b\n  ~~~\nopen\n  - [ ] inside #4\n',
  inlineFence: '- [ ] a #1\n  ```npm run x``` fixes it\n- [ ] b #2\n',
  missingFence: '- [x] a #1\n  ```\n  x\n- [ ] b #2\n  ```sh\n  y\n  ```\n  - [ ] d #4\n- [ ] c #3\n',
  unclosedFence: '- [x] a #1\n  ```\nx\n  - [ ] c #2\n- [ ] b #3\n',
  deepFence: '- [ ] a #1\n  - [ ] b #2\n    ```sh\nnpm run x\n    - [ ] no entry #3\n    ```\n  - [ ] c #4\n    - [x] d #5\n      ~~~\nx\n       ~~~\n- [ ] e #6\n',
  deepUnclosed: '- [x] a #1\n  - [x] b #2\n    ```sh\n    x\n- [ ] c #3\n  - [ ] d #4\n    ```\n    y\n    ```\n',
  deepMissingFence: '- [x] a #1\n  - [x] b #2\n    ```\n    x\n    - [ ] c #3\n      ```\n      y\n      ```\n- [ ] d #4\n',
  deepOddFences: '- [x] a #1\n  - [x] b #2\n    ```\n    x\n    - [ ] c #3\n    ```\n    y\n    ```\n- [ ] d #4\n',
  deepManyEntries: `- [x] a #1\n  - [x] b #2\n    \`\`\`\n    - [ ] c #3\n    \`\`\`\n${'    - [x] y\n'.repeat(600)}    \`\`\`\n- [ ] d #4\n`,
  deepLongTail: `- [x] a #1\n  - [x] b #2\n    \`\`\`\n    - [ ] c #3\n    \`\`\`\n${'    y\n'.repeat(600)}    \`\`\`\n- [ ] d #4\n`,
  separatorInFence: '- [ ] a #1\n  ```sh\u2028`x`\n  y\n  ```\n- [ ] b #2\n',
  deepTooDeep: '- [ ] a #1\n      ```\n      - [ ] b #2\n      ```\nprose\n    ```\n    - [ ] c #3\n    ```\n',
  tickedParent: '- [x] Parent\n  - [ ] open child\n- [x] All done\n  - [x] done child\n',
  childTokens: '- [ ] Parent\n  - [ ] child #7\n    - [ ] grandchild !8 #7\n- [ ] Other #2\n',
  linkText: '- [ ] a#6 #7-x #12345678 page#8 (#4) ,#5 #12 !3 #12\n',
  mixed: '* [ ] star\n    + [X] plus child #30\n- [x] dash #31\n  - [ ] open step\n\ntext\n- [x] closed #32\n',
  empty: '',
  unclosedFence: '- [ ] before #1\n~~~~\n- [ ] inside #2\n~~~\n- [ ] still inside #3\n',
  noFinalNewline: '- [x] a #40\n\t- [ ] tab is not an indent #41\n  - [ ] child #42',
};

const crlf = Object.fromEntries(Object.entries(FIXTURES).map(([k, v]) => [`${k} (CRLF)`, v.replace(/\n/g, '\r\n')]));

for (const [name, text] of Object.entries({ ...FIXTURES, ...crlf })) {
  test(`parity: tokens and counts agree with the topics-list plugin for ${name}`, () => {
    const doc = core.parse(text);
    const coreTokens = [...new Set(core.flatten(core.tree(doc)).flatMap(n => core.links(n.text)))];
    assert.deepEqual(tl.allTokens(text), coreTokens);
    const t = tl.topics(text);
    const open = t.filter(x => x.open).length;
    assert.deepEqual({ open, done: t.length - open }, core.counts(doc));
    assert.deepEqual(t.map(x => x.text), core.tree(doc).map(n => n.text));
  });
}

// Lists put together at random from the lines that matter to the reading rules, the same ones on every run.
test('parity: generated lists read the same on both sides', () => {
  let seed = 67;
  const pick = list => list[(seed = (seed * 48271) % 2147483647) % list.length];
  const shape = nodes => nodes.map(n => ({ done: n.done, text: n.text, children: shape(n.children) }));
  for (let i = 0; i < 20000; i++) {
    let text = '';
    for (let n = 2 + (i % 12); n > 0; n--) {
      const body = pick(['- [ ] e', '- [x] e', '- [ ] e', '```', '```', '```sh', '~~~', '````', 'text', '']);
      text += ' '.repeat(pick([0, 0, 2, 2, 3, 4, 4, 5, 6, 8])) + body + (body.endsWith('e') ? ` #${n}` : '') + '\n';
    }
    assert.deepEqual(shape(tl.tree(text)), shape(core.tree(core.parse(text))), text);
  }
});

test('parity: links agree on single texts', () => {
  for (const s of ['#12', '!3', '(#4)', ',#5', 'a#6', '#7-x', '#12345678', 'page#8', 'x [#1] ;#2 #1 !1', '#007']) {
    assert.deepEqual(tl.links(s), core.links(s), s);
  }
});

test('parity: parseRemote agrees', () => {
  for (const url of [
    'git@github.com:acme/widgets.git',
    'https://github.com/acme/widgets',
    'ssh://git@github.example.com:2222/acme/widgets.git',
    'https://gitlab.com/group/sub/proj.git',
    'git@gitlab.example.com:group/proj.git',
    'git@github.com:-x/y.git',
    'https://github.com/a/b/c',
    'https://example.com/a/b',
    'not a url',
    '',
  ]) {
    assert.deepEqual(tl.parseRemote(url), core.parseRemote(url), url);
  }
});

// The kind-independent part of what the topics list shows for a link.
const word = s => core.chip({ kind: s.kind, state: s.state }).replace(/^PR /, '');

const GITHUB_ANSWERS = [
  {
    data: {
      repository: {
        n1: { __typename: 'Issue', state: 'OPEN', stateReason: null },
        n2: { __typename: 'Issue', state: 'CLOSED', stateReason: 'COMPLETED' },
        n3: { __typename: 'Issue', state: 'CLOSED', stateReason: 'NOT_PLANNED' },
      },
    },
  },
  {
    data: {
      repository: {
        n1: { __typename: 'PullRequest', state: 'OPEN', isDraft: true },
        n2: { __typename: 'PullRequest', state: 'MERGED' },
        n3: { __typename: 'PullRequest', state: 'CLOSED' },
      },
    },
  },
  {
    data: { repository: { n1: null, n2: { __typename: 'Issue', state: 'CLOSED', stateReason: 'REOPENED' } } },
    errors: [{ message: 'Could not resolve to an issue or pull request with the number of 1.' }],
  },
];

for (const [i, answer] of GITHUB_ANSWERS.entries()) {
  test(`parity: GitHub answer ${i + 1} gives the state words the topics list shows`, () => {
    const tokens = ['#1', '#2', '#3', '#002'];
    const exec = () => ({ status: 0, stdout: JSON.stringify(answer) });
    const { states } = tl.fetchStates(tokens, { url: 'git@github.com:acme/widgets.git', hosts: '' }, exec);
    const coreStates = core.parseGithub(answer, tokens);
    assert.deepEqual(Object.keys(states), Object.keys(coreStates));
    for (const t of Object.keys(coreStates)) assert.equal(states[t], word(coreStates[t]), t);
  });
}

const GITLAB_ANSWERS = [
  { '#1': { state: 'opened' }, '!2': { state: 'merged' }, '#3': { state: 'closed' } },
  { '#1': { state: 'closed' }, '!2': { state: 'opened', draft: true }, '#3': null },
  { '#1': null, '!2': { state: 'closed' }, '#3': { state: 'opened' } },
];

for (const [i, answer] of GITLAB_ANSWERS.entries()) {
  test(`parity: GitLab answer ${i + 1} gives the state words the topics list shows`, () => {
    const tokens = Object.keys(answer);
    const exec = (cmd, args) => {
      const token = tokens.find(t => args[1] === core.gitlabPath('group/proj', t));
      return answer[token] === null ? { status: 1, stdout: '', stderr: '404 Not Found' } : { status: 0, stdout: JSON.stringify(answer[token]) };
    };
    const { states } = tl.fetchStates(tokens, { url: 'git@gitlab.com:group/proj.git', hosts: '' }, exec);
    for (const t of tokens) assert.equal(states[t], word(core.parseGitlab(answer[t], t)), t);
  });
}

test('parity: a zero-padded token asks GitLab for the same path on both sides', () => {
  for (const token of ['#007', '!012', '#7']) {
    const asked = [];
    tl.fetchStates([token], { url: 'git@gitlab.com:group/proj.git', hosts: '' }, (cmd, args) => {
      asked.push(args[1]);
      return { status: 0, stdout: JSON.stringify({ state: 'opened' }) };
    });
    assert.deepEqual(asked, [core.gitlabPath('group/proj', token)], token);
  }
});
