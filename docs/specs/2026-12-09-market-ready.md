---
status: approved
component: marketplace
branch: feature/market-ready
---
# Design: consistent names and a market-ready repository

## Why

The marketplace has one installer today, its owner, and is meant for other people later. Names are
the most expensive thing to change once strangers have installed a plugin, so they are settled now.
The same pass removes what makes the repository read as one person's working copy, so that a stranger
can find, trust, install and use each plugin.

## Goals

1. Every plugin id is two words that say what the plugin is.
2. Every command a plugin documents works for someone who has only that plugin installed.
3. The four plugins present themselves the same way: metadata, README structure, wording.
4. Nothing in the tracked files reads as internal working state without saying so.
5. Existing installs keep working across the rename.

## Non-goals

- No change in behaviour and no new feature in any plugin.
- No submission to Anthropic's plugin directory. The repository should pass that directory's
  automated checks (README, licence, no stray files), nothing more.
- The two known `topics` defects (a zero-padded token such as `#012` never gets a state; the GitLab
  "not found" test matches any "404") are not fixed here. They get their own issue.
- Dated plans and specs under `docs/` are records. Their text is not rewritten to the new names; only
  wrong `status` fields are corrected.
- The marketplace name `tulgs61-plugins` stays.
- Script and test file extensions (`.js`, `.mjs`, `.tsx`) are not unified, and test files are not merged.
- The owner's own machine (`~/.claude/skills`, private configuration) is out of scope.

## Anti-goals

- An install that silently stops working after an update.
- A test that existed before and no longer runs.
- A release tagged under a wrong or duplicate name.
- Deleting or rewriting existing release tags.

## Decisions (made by the owner)

| Today | Becomes | Kind |
|---|---|---|
| plugin `handover` | `session-handover` | plugin id and directory |
| plugin `topics` | `topics-list` | plugin id and directory |
| plugin `tasks-ledger` | unchanged | |
| plugin `mockup-loop` | unchanged | |
| skill `tasks-ledger:tasks` | `tasks-ledger:tasks-run` | skill name and directory |

`/tasks` is renamed because Claude Code has a built-in `/tasks`, so the bare command only works for
someone who shadows it with a personal skill. `tasks-run` sits beside `tasks-plan`; its sub-commands
(`add`, `resume`, `retry`, `status`, `cleanup`) are unchanged.

The old skill name is removed outright, with no stub that forwards to the new one: the owner is the
only installer, and a stranger's bare `/tasks` reaches the built-in command either way. The changelog
entry names the rename. Text the plugin prints at run time (for example in
`workflows/tasks-engine.js`) uses the new name.

## What keeps its name

- Skills `handover`, `pickup`, `fresh`, `show`, `click-loop`, `dispatch`, `tasks-plan`.
- The `/topics` command, the `topics` pane and the `topics` tool the hooks module registers.
- The files the plugins keep in a user's repository: `HANDOVER.md`, `TOPICS.md`, `.claude/runs/`,
  `.claude/worktrees/`, `.claude/verify.cmd`, and the fresh marker in the temp folder.
- The workflow `tasks-engine`, the agents `reviewer` and `task-implementer`, the `userConfig` key
  `forgeHosts`.

If a pane, tool or state identifier turns out to be derived from the plugin id by Claude Code (for
example a tool reachable as `mcp__<plugin>__topics`), it follows the new id and every reference to it
in skill text and tests is updated. The builder checks this against a loaded copy, not from memory.
Two places are known to embed the id today: the tool name `mcp__topics__topics` and the panel's saved
state (`atom({ plugin: 'topics', … })`) in `hooks/register.tsx`. If they must follow the id, the panel's
saved view state resets once and a permission rule a user wrote for the old tool name no longer
matches. Both are accepted, and the changelog entry says so.

## Approaches considered

1. **Two-word ids** (chosen): `session-handover`, `tasks-ledger`, `mockup-loop`, `topics-list`. Two
   renames, about 70 files. Every id describes itself, generic single words are the likeliest to be
   taken in a public directory, and the costliest plugin to rename is left alone.
2. **Keep the ids**, unify display names and metadata only. No migration, but the ids stay mixed.
3. **Single-word ids** (`handover`, `ledger`, `mockup`, `topics`). The largest change, and the names
   say less.

## How the rename reaches existing installs

- `.claude-plugin/marketplace.json` gets a top-level `renames` map: `handover` to `session-handover`,
  `topics` to `topics-list`. Claude Code migrates enabled state and saved plugin options from it. The
  builder confirms the exact shape against the current marketplace reference before writing it.
- Release tags are derived from the id, so new releases are tagged `session-handover--v…` and
  `topics-list--v…`. Old tags stay as they are.
- `CHANGELOG.md` keeps one section per plugin. The renamed sections carry the whole history under the
  new header (the release-notes script reads the header), and the first entry under the new name says
  what the plugin was called before.
- The root README says once which plugins were renamed and from what.
- Not documented and therefore unverified: whether a marketplace synced through claude.ai follows
  `renames`. The owner re-syncs it by hand and may have to enable the two plugins again.

**Proof before the rename is merged.** Merging tags the new ids, and tags are not deleted, so the
migration is tried first: with a throwaway configuration directory (never the owner's own), add a
local clone of the marketplace from before the rename, install and enable both plugins and set
`forgeHosts`, then point the same marketplace at the renamed tree, update, and check that both plugins
are enabled under the new ids with the option intact. The result goes into the pull request.

**If `renames` cannot be used** (the validator rejects it under `--strict`, or the trial does not
migrate the install): the rename goes ahead without it. No stub entries are kept under the old ids.
The README then tells an existing user to install the plugin under its new name and remove the old
one, and the owner does that by hand. This is acceptable only because there is one installer.

## Versions

A pull request that changes what a user installs from a plugin (manifest, skills, hooks, scripts,
README) raises that plugin's version and adds a changelog entry: a minor step for a rename, a patch
step for metadata and documentation. Changes to tests alone raise nothing. Expected first versions
under the new scheme: `session-handover` 0.3.0, `topics-list` 0.2.0, `tasks-ledger` 0.8.0,
`mockup-loop` 0.1.1.

The version stays in both `plugin.json` and the marketplace entry: the tests and the Release workflow
depend on the two agreeing.

## One presentation for all four

**Manifest.** Every plugin has `displayName` (`Session Handover`, `Tasks Ledger`, `Mockup Loop`,
`Topics List`), the same key order, a description of one sentence on what it does plus at most one on
how, and five to seven keywords on one line. The marketplace entry's description is the same text; the
existing check in `tests/marketplace.test.mjs` keeps the two from drifting. `category` and `tags` are added to the marketplace entries only if
`claude plugin validate --strict` accepts the values.

**README.** Every plugin README has the same sections in the same order: what it does, install (the
two commands, so a reader who lands there needs nothing else), requirements with the minimum Claude
Code version, skills and commands with one example each, configuration, files it writes, limitations,
security, tests. A section that does not apply says so in one line instead of being left out.

**Wording.** User-facing text describes the plugin, not where it came from or how it was written. The
"personal setup" and "written fresh against that spec" passages go.

## Internal traces

- Test files named `…-rev<N>` are renamed after what they test. Where two files would end up with the
  same name, the name gets a more specific topic; files are not merged. The number of passing tests
  must not drop (876 before this work).
- `CONTRIBUTING.md` states the test naming rule and says what `docs/` is: dated design records kept
  for history, not user documentation.
- `docs/plans/2026-12-08-topics-handover.md` goes to `done`. `docs/specs/2026-10-02-mockup-loop.md`
  gets a true status and loses its task-branch reference.
- The README sentence about what was tested by hand is checked against reality or removed.

## Windows

CI tries every plugin's Node test suite and the root tests on Windows, not only `mockup-loop`. The unit
is a plugin directory, which is what `scripts/verify.mjs --only <dir>` can select; no per-file
exclusion is added. A plugin whose suite passes whole on Windows stays in the Windows job. A plugin
with any failing file is taken out again, whatever the cause (the plugin's code or a test that assumes
POSIX), named in the README sentence on Windows coverage, and gets an issue. Nothing is fixed for
Windows in this work, so this pull request may end up adding only `topics-list` and the root tests.

## Order of work

Five pull requests, each from `main`, each reviewed and merged before the next starts:

1. Rename the two plugins.
2. Rename the `tasks` skill to `tasks-run`.
3. Manifest and README presentation.
4. Internal traces.
5. Windows CI.

## Done when

- `node scripts/verify.mjs` passes with at least as many passing tests as before.
- `claude plugin validate --strict .` and `claude plugin test plugins/topics-list` pass.
- CI is green on every pull request, and the Release workflow has tagged the new ids.
- A search for the old ids finds them only in the `renames` map, the changelog history, the rename
  note in the README, and dated documents under `docs/`.
- A session started with each renamed plugin loaded lists its skills under the new id, and
  `/tasks-run status` reaches the skill with only `tasks-ledger` installed.

## Left to the builder

The exact new test file names; the exact README wording; whether the marketplace entries get
`category` and `tags`; the patch or minor step where one pull request touches a plugin a second time.
