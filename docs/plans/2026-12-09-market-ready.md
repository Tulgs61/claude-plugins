---
status: done
branch: feature/market-ready
pr: "#42, #43, #44, #45, #46"
---
# Plan: consistent names and a market-ready repository

**Goal:** two-word plugin ids, commands that work for everyone, one presentation for all four plugins,
and no unexplained internal traces, without changing any plugin's behaviour.

**Spec:** [docs/specs/2026-12-09-market-ready.md](../specs/2026-12-09-market-ready.md). Read it first; this
plan does not repeat its reasons.

**Approach:** five pull requests, each from `main`, each implemented by an implementer agent, certified
by a separate reviewer, merged, and followed until `main`'s CI and the Release workflow are green
before the next one starts.

## Problem summary

| Problem | Root cause |
|---|---|
| Plugin ids are mixed: `handover`, `topics`, `tasks-ledger`, `mockup-loop` | Each plugin was named on its own, at different times |
| `/tasks` only works on the owner's machine | Claude Code has a built-in `/tasks`; the owner shadows it with a personal skill |
| Manifests and READMEs differ in fields, order and sections | No shared template and no test for it |
| 82 test files are named `-rev<N>`; two docs have stale statuses; two READMEs describe a personal setup | Leftovers of how the work was done |
| Windows CI runs one plugin's tests | The other suites were assumed to be POSIX-only and never tried |

## Global constraints

- No behaviour change. A diff in `scripts/`, `hooks/` or `workflows/` is a renamed string or path, nothing else.
- The number of passing tests never drops. Baseline on `main` at 96aef18: `tests 883, pass 876, fail 0, skipped 7`.
- Kept names: skills `handover`, `pickup`, `fresh`, `show`, `click-loop`, `dispatch`, `tasks-plan`; the
  `/topics` command; `HANDOVER.md`, `TOPICS.md`, `.claude/runs/`, `.claude/worktrees/`,
  `.claude/verify.cmd`; workflow `tasks-engine`; agents `reviewer`, `task-implementer`; option `forgeHosts`;
  marketplace `tulgs61-plugins`.
- Dated files under `docs/` are not rewritten, except the `status` lines named below.
- Existing release tags are never deleted or moved.
- A pull request that changes what a user installs raises that plugin's version in `plugin.json` and in
  `.claude-plugin/marketplace.json` and adds a `CHANGELOG.md` entry. Test-only changes raise nothing.
- Every phase ends with `node scripts/verify.mjs` and `claude plugin validate --strict .` passing. Use
  the desktop CLI (2.1.335 or later) for `claude plugin …`; the terminal CLI here is too old.
- User-facing text never says how the code was produced.

## Review focus

Conditions the spec implies and that are most likely to hurt a user; each has a check in the phase named.

1. An install made under the old id, then updated: both plugins must come out enabled under the new id
   with `forgeHosts` intact (phase 1, migration trial).
2. The Release workflow after the rename: exactly two new tags, each with non-empty notes read from the
   renamed changelog header (phase 1, `changelog-section.mjs` check).
3. Text a plugin injects or prints that still names an old id or `/tasks`, sending the user to a command
   that no longer exists (phases 1 and 2, grep checks and the hook's output test).
4. The topics tool's registered name differing from the name the `show` skill tells Claude to look for,
   which would make Claude fall back to file edits although the tool is there (phase 1, new test).
5. A repository that already holds a `HANDOVER.md` with a `## Topics` section or a `TOPICS.md` written by
   the old versions: both must still be read (phase 1, existing tests must pass unchanged).

---

## Phase 0: before any edit

- Commit the spec and this plan on `feature/market-ready`.
- Open one issue (label `follow-up`) for the two `topics` defects the spec leaves out: the zero-padded
  token in `parseGithub` (`hooks/core.mjs`) and the loose "404" match (`hooks/register.tsx`).

## Phase 1: rename two plugins (PR 1, branch `feature/market-ready`)

`handover` becomes `session-handover` (0.3.0), `topics` becomes `topics-list` (0.2.0).

**First, the migration trial** (its result decides whether `renames` is used; spec section "Proof before
the rename is merged"):

1. Read the current marketplace reference for the exact shape of `renames`.
2. In a scratch directory make a git repository holding `main`'s tree, and a throwaway
   `CLAUDE_CONFIG_DIR`. Add that repository as a marketplace, install and enable `handover` and `topics`,
   set `forgeHosts` on both.
3. Commit the renamed tree (this phase's result) into the scratch repository, update the marketplace and
   the plugins, and list them.
4. Expected: `session-handover@tulgs61-plugins` and `topics-list@tulgs61-plugins` enabled, `forgeHosts`
   kept, no entry under the old ids. Put the commands and their output in the pull request.
5. If the validator rejects `renames` under `--strict` or step 4 fails: remove `renames`, and add to the
   root README's rename note that an existing user installs the new name and removes the old one.

**Changes:**

- `git mv plugins/handover plugins/session-handover`, `git mv plugins/topics plugins/topics-list`.
- `.claude-plugin/marketplace.json`: both entries' `name`, `source`, `version`; the top-level description;
  a top-level `renames` map (`handover` to `session-handover`, `topics` to `topics-list`).
- `plugins/session-handover/.claude-plugin/plugin.json`: `name`, `version` 0.3.0.
  `plugins/topics-list/.claude-plugin/plugin.json`: `name`, `version` 0.2.0.
- Namespaced references: `handover:handover`, `handover:pickup`, `handover:fresh` in
  `plugins/session-handover/hooks/session-start-context.js`, its README and skills; `topics:show` in
  `plugins/topics-list/README.md` (lines 28, 134 today). `topics:list` in `register.tsx` is a prompt
  section id, not a skill: leave it.
- Identifiers that embed the id: `plugins/topics-list/hooks/register.tsx:10` (`mcp__topics__topics`) and
  `:25` (`atom({ plugin: 'topics', … })`). Load the renamed plugin (`claude plugin test`, and one headless
  run with `--plugin-dir` that prints the tool list) to see what Claude Code registers. If the name
  follows the id, change the constant and every reference: `tests/pane.test.tsx`, `tests/core.test.mjs:223-224`,
  `skills/show/SKILL.md:10`, `README.md:26`, and `plugins/session-handover/skills/handover/SKILL.md` where
  it names the tool. If it does not, change nothing here.
- New test in `plugins/topics-list/tests/core.test.mjs`: the tool name in `skills/show/SKILL.md` and in
  the README equals the constant exported for the registered tool (review focus 4).
- New test beside the existing `session-start-context` tests: the text the SessionStart hook injects
  names no skill under the old id (no `handover:pickup`, `handover:handover` or `handover:fresh` that is
  not preceded by `session-`) (review focus 3).
- Paths `plugins/handover` and `plugins/topics` in: root `README.md`, `CONTRIBUTING.md`, `SECURITY.md`,
  `.github/workflows/ci.yml` (the comment at lines 40-41), `tests/topics-links-parity.test.mjs`,
  `plugins/topics-list/README.md:141-143`, the header comments of the moved tests, and
  `plugins/session-handover/scripts/topics-links.js` where it names the other plugin.
- Prose: where "handover" or "topics" denotes the plugin, use the new id; where it denotes the document
  or the list, leave it.
- `CHANGELOG.md`: header `## handover` becomes `## session-handover`, `## topics` becomes `## topics-list`;
  new entries `### [0.3.0]` and `### [0.2.0]` under `#### Changed` saying the plugin was renamed, from
  what, that enabled state and options migrate, and (topics-list only, if it applies) that the panel's
  saved view resets once and the tool name changed.
- Root `README.md`: plugin table, install commands, and a short "Renamed plugins" note.

**Proof:**

```bash
node scripts/verify.mjs
claude plugin validate --strict .
claude plugin test plugins/topics-list
node .github/scripts/changelog-section.mjs session-handover 0.3.0
node .github/scripts/changelog-section.mjs topics-list 0.2.0
grep -rInE 'plugins/(handover|topics)/|"name": "(handover|topics)"|(^|[^-])handover:(handover|pickup|fresh)|(^|[^-])topics:show|(^|[^-])(handover|topics)@tulgs61' . --exclude-dir=.git --exclude-dir=docs --exclude-dir=.claude --exclude=HANDOVER.md --exclude=CHANGELOG.md
```

The grep prints nothing except the README's rename note. A headless run with only
`--plugin-dir plugins/session-handover` lists `session-handover:handover`, `session-handover:pickup` and
`session-handover:fresh` in its init message, and one with `--plugin-dir plugins/topics-list` lists
`topics-list:show`. After the merge the
Release workflow tags `session-handover--v0.3.0` and `topics-list--v0.2.0` (`gh release list | head -3`).

**What the trial showed, and what was built instead of step 5** (2026-12-09, directory-source marketplace,
throwaway configuration, CLI 2.1.335): after the update, `enabledPlugins` and `pluginConfigs` were
rewritten to the new ids with `forgeHosts` intact, but the install records were dropped, so the two
plugins were not installed until `claude plugin install <new id>@tulgs61-plugins` was run; the options
were still there afterwards. Step 4 therefore failed in part. `renames` is kept all the same, because
with it the settings and options carry over and without it nothing does, and the README's rename note
tells an existing user to install under the new name if the plugin is missing after the update. Not
tried: a git-hosted marketplace, and whether a session start reinstalls on its own.

The panel's saved state and the tool name do follow the plugin id (`atom({ plugin: 'topics-list' })`,
`mcp__topics-list__topics`): the engine rejects a state write under another plugin's name, and composes
the tool name from the plugin name. The tool name was read from the engine and the tests, not seen in a
live session.

## Phase 2: `tasks` skill becomes `tasks-run` (PR 2, branch `refactor/tasks-run-skill`)

- `git mv plugins/tasks-ledger/skills/tasks plugins/tasks-ledger/skills/tasks-run`; frontmatter
  `name: tasks-run`; the heading; every `/tasks` that means the command, with its sub-commands
  (`/tasks-run add`, `resume`, `retry <Tn>`, `status`, `cleanup`).
- The same replacement, command and `tasks-ledger:tasks` only, in: `plugins/tasks-ledger/README.md`,
  `hooks/dispatch-guard.js`, `rules/conventions.md`, `schemas/tasks.schema.json` (descriptions),
  `scripts/verify-consent.js`, `skills/tasks-plan/SKILL.md`, `workflows/tasks-engine.js` (run-time text,
  lines 969-970 today), root `README.md`, the marketplace description, `plugins/topics-list/README.md`.
- Not renamed, although the strings look alike: `tasks-plan`, `tasks-engine`, `tasks-git`,
  `tasks.schema.json`, the ledger's `tasks` key, branch names `task/<topic>/…`.
- Tests that assert on the skill's name or prose (`frontmatter.test.mjs`, `vocabulary.test.mjs`, the
  `prose-*` and `tasks-engine*` tests that quote `/tasks`) follow the new name. Add to
  `frontmatter.test.mjs`: there is no `skills/tasks/` directory, and `skills/tasks-run/SKILL.md` has
  `name: tasks-run`.
- Versions: `tasks-ledger` 0.8.0; changelog entry under `#### Changed`.

**Proof:** `node scripts/verify.mjs`; `claude plugin validate --strict .`; a headless run with only
`--plugin-dir plugins/tasks-ledger` whose init lists `tasks-ledger:tasks-run` and in which
`/tasks-run status` reaches the skill; and

```bash
grep -rInE '(^|[^a-z-])/tasks( |`|$|\.)|tasks-ledger:tasks([^-]|$)|skills/tasks/' plugins README.md .claude-plugin
```

prints nothing.

## Phase 3: one presentation (PR 3, branch `docs/plugin-presentation`)

- The four `plugin.json` files: `displayName` (`Session Handover`, `Tasks Ledger`, `Mockup Loop`,
  `Topics List`); key order `name`, `displayName`, `version`, `description`, `author`, `license`,
  `homepage`, `repository`, `keywords`, then `types` and `userConfig` where present; a description of one
  sentence on what it does plus at most one on how; five to seven keywords on one line. The `forgeHosts`
  description uses the same wording in both plugins apart from the plugin's own name.
- `.claude-plugin/marketplace.json`: the same descriptions; `category` and `tags` only if
  `claude plugin validate --strict .` accepts them.
- The four plugin READMEs, sections in this order: opening paragraph, `## Install`, `## Requirements`
  (with the minimum Claude Code version), `## Skills and commands` (one example each),
  plugin-specific sections that exist today, `## Configuration`, `## Files it writes`, `## Limitations`,
  `## Security`, `## Tests`, `## License`. A section that does not apply says so in one line.
  `## Origin` sections are removed; `## Security notes` and `## Development` take the common names.
- Root `README.md`: `## Origin and status` loses the passages about a personal setup and about how the
  code was written; the hand-test sentence (lines 257-258 today) is checked against `node --version`
  and CI's matrix, and corrected or removed.
- `tests/marketplace.test.mjs`, new per-plugin tests: `displayName` is set; five to seven keywords; the
  README has the required headings in the required order; the README's install block names
  `<id>@tulgs61-plugins`.
- Versions: `session-handover` 0.3.1, `topics-list` 0.2.1, `tasks-ledger` 0.8.1, `mockup-loop` 0.1.1;
  one changelog entry each.

**Proof:** `node scripts/verify.mjs` (with the new tests); `claude plugin validate --strict .`.

## Phase 4: internal traces (PR 4, branch `chore/internal-traces`)

- Rename the 82 test files named `-rev<N>` (13 in `plugins/session-handover/tests`, 69 in
  `plugins/tasks-ledger/tests`) to `<area>-<topic>.test.<ext>`. Eleven stems collide once the suffix is
  dropped (`fresh-marker`, `session-start-context`, `hooks-verify-gate`, `prose`, `tasks-engine`,
  `tasks-engine-relay`, `tasks-git-ledger`, `tasks-git-lock`, `tasks-git-prepare`, `tasks-git-prs`,
  `tasks-git-tasks`): give those a more specific topic taken from what the file tests. `git mv` only; the
  content changes only where a file names itself. The old-to-new table goes in the pull request.
- `.github/workflows/ci.yml:48` names two of those files: update the paths.
- `CONTRIBUTING.md`: the test naming rule, and one paragraph on `docs/` (dated design records, kept for
  history, not user documentation).
- `docs/plans/2026-12-08-topics-handover.md`: `status: done`.
  `docs/specs/2026-10-02-mockup-loop.md`: `status: approved`, remove the `branch:` line.

**Proof:** `node scripts/verify.mjs` reports the same `tests` and `pass` numbers as before this phase;
`ls plugins/*/tests | grep -c -- '-rev'` prints 0; `git diff -M --stat main` shows the test files as
renames.

## Phase 5: Windows CI (PR 5, branch `ci/windows-suites`)

1. `.github/workflows/ci.yml`: on Windows, one step per directory (`node scripts/verify.mjs --only <dir>`
   for each of the four plugins and for `tests`). Push and read the Windows jobs once.
2. Keep the steps that passed on both Node versions. Remove the others; if `tasks-ledger` is removed,
   keep today's step that runs its two Windows approval tests.
3. Update the comment in `ci.yml` and the Windows sentence in the root `README.md` (lines 259-260 today)
   to name exactly what runs.
4. One issue (label `follow-up`) listing each removed plugin with its failing files.
5. Set this plan to `status: done`.

**Proof:** CI is green on the pull request with the new Windows steps, and the README sentence matches
`ci.yml`.

**Result of the trial** (2026-12-09, `windows-latest`): `topics-list` and the root tests pass (Node 24 in the
trial, Node 22 and 24 in the final run) and stay in the Windows job beside `mockup-loop`. `session-handover` (1 failing test) and `tasks-ledger`
(18 failing tests) are left out; issue #47 lists the tests.

---

## Files changed, by phase

| Phase | Files |
|---|---|
| 0 | `docs/specs/2026-12-09-market-ready.md`, `docs/plans/2026-12-09-market-ready.md` |
| 1 | everything under `plugins/handover` and `plugins/topics` (moved), `.claude-plugin/marketplace.json`, `CHANGELOG.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `.github/workflows/ci.yml`, `tests/topics-links-parity.test.mjs` |
| 2 | `plugins/tasks-ledger/skills/tasks` (moved), about 30 files under `plugins/tasks-ledger`, both manifests of `tasks-ledger`, `CHANGELOG.md`, `README.md`, `plugins/topics-list/README.md` |
| 3 | four `plugin.json`, `.claude-plugin/marketplace.json`, four plugin READMEs, `README.md`, `CHANGELOG.md`, `tests/marketplace.test.mjs` |
| 4 | 82 test files (moved), `.github/workflows/ci.yml`, `CONTRIBUTING.md`, two files under `docs/` |
| 5 | `.github/workflows/ci.yml`, `README.md`, this plan |

## What does not change

- Any plugin's behaviour, any script's logic, any hook's matcher.
- The names listed under "Global constraints".
- `tasks-ledger` and `mockup-loop` as plugin ids.
- Existing tags and the text of dated documents under `docs/`.
- `scripts/verify.mjs` (no per-file exclusion is added).
- File extensions of scripts and tests; no test files are merged.
- The owner's `~/.claude` and the marketplace copy on claude.ai (re-synced by hand after phase 1).

## After the last merge (owner)

Re-sync the `claude-plugins` marketplace on claude.ai and, if the two renamed plugins come back disabled,
enable them once.
