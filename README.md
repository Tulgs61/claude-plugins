# tulgs61-plugins

A Claude Code plugin marketplace with four plugins: two for longer, multi-session and multi-agent work,
one for deciding UI designs by clicking through variants, and one that keeps a shared topics list per
repository.

| Plugin | What it does |
|---|---|
| [`session-handover`](plugins/session-handover/README.md) | Session continuity. `/handover` writes one `HANDOVER.md` per repository (merged in place, with branch, SHA, PR and CI state), `/pickup` continues from it after a drift check, and `/fresh <next prompt>` clears the context and carries the next prompt across `/clear`. With a `TOPICS.md` topics list, `/handover` links it with the state of its issues and PRs and offers topics without an issue as follow-ups, and `/pickup` reports which of those states changed. A SessionStart hook re-injects the handover after `/fresh` and asks Claude to re-read the active plan and task ledger after compaction or resume. |
| [`tasks-ledger`](plugins/tasks-ledger/README.md) | Runs a list of tasks as a delegated, reviewed workflow. `/tasks-run` plans a JSON task ledger (acceptance, proof, file ownership, dependencies, budget), then the `tasks-engine` workflow starts one implementer per task in its own git worktree, an independent reviewer per task, dependency-ordered local merges and, only if you asked, one draft PR per task. Two hooks block implementer dispatches without proof and budget and send Claude back to work when the project's verify command fails at the end of a turn. |
| [`mockup-loop`](plugins/mockup-loop/README.md) | Pick UI variants by clicking. `/mockup-loop:click-loop` shows 2-4 variants side by side, inline in the chat, as a private artifact for larger mockups, or in a local page on `127.0.0.1` when neither is available. You click the one that fits, Claude builds the next round from your pick, until the design fits and is implemented 1:1. For the local page, a small Node CLI serves it, records picks and wakes Claude through a background waiter. No hooks. |
| [`topics-list`](plugins/topics-list/README.md) | A topics list per repository that you and Claude both keep. `TOPICS.md` holds topics, features and steps as a nested checklist; a side panel (`/topics`) folds, ticks, adds and deletes entries, Claude edits it through a tool, issue and PR numbers show their live GitHub or GitLab state, and an entry ticks itself once its PRs are merged. A hooks module (mod); needs Claude Code 2.1.335 or later. |

The plugins are independent; install any of them. Each plugin README has the full reference.

## Install

Inside Claude Code, add the marketplace from GitHub:

```text
/plugin marketplace add Tulgs61/claude-plugins
```

or from a local clone:

```text
/plugin marketplace add /path/to/clone
```

Then install the plugins you want. The install id is `<plugin>@<marketplace>`:

```text
/plugin install session-handover@tulgs61-plugins
/plugin install tasks-ledger@tulgs61-plugins
/plugin install mockup-loop@tulgs61-plugins
/plugin install topics-list@tulgs61-plugins
```

The same works from a shell with `claude plugin marketplace add ...` and `claude plugin install ...`.
Plugin skills are namespaced by the plugin, for example `/session-handover:pickup`, `/tasks-ledger:tasks-run`
or `/mockup-loop:click-loop`.

## Updating

Every plugin carries a fixed version, in its `plugin.json` and in the marketplace manifest. An installed
plugin changes only when that version is raised; commits that leave the version alone do not reach
existing installs. What changed in each version is listed in [CHANGELOG.md](CHANGELOG.md).

Claude Code does not auto-update third-party marketplaces unless you ask it to. To have it check this one
at startup, open `/plugin`, go to *Marketplaces*, pick `tulgs61-plugins` and choose *Enable auto-update*.

To update by hand, refresh the marketplace inside Claude Code:

```text
/plugin marketplace update tulgs61-plugins
```

and then update the plugin from the `/plugin` menu, or do both from a shell:

```bash
claude plugin marketplace update tulgs61-plugins
claude plugin update session-handover@tulgs61-plugins
```

Replace `session-handover` with each plugin you have installed.

## Renamed plugins

Two plugins have new ids: `handover` is `session-handover` from 0.3.0, and `topics` is `topics-list`
from 0.2.0. Their skills, the `/topics` command and the files they keep are unchanged; only the prefix
changes, as in `/session-handover:pickup` and `/topics-list:show`. The marketplace records the renames,
so updating it moves your enabled state and the `forgeHosts` setting to the new ids. If `/plugin` does
not list a renamed plugin after the update, install it under its new name (the setting is kept), and if
the old id is still listed, remove it:

```bash
claude plugin install session-handover@tulgs61-plugins
claude plugin install topics-list@tulgs61-plugins
claude plugin uninstall handover@tulgs61-plugins
claude plugin uninstall topics@tulgs61-plugins
```

The topics tool is now `mcp__topics-list__topics`: a permission rule written for `mcp__topics__topics`
needs the new name. The panel forgets once which entries you had unfolded.

## Team rollout

To give everyone who works in a repository the same plugins, commit the marketplace and the plugins to
enable in the project's `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "tulgs61-plugins": {
      "source": { "source": "github", "repo": "Tulgs61/claude-plugins" }
    }
  },
  "enabledPlugins": {
    "session-handover@tulgs61-plugins": true,
    "tasks-ledger@tulgs61-plugins": true
  }
}
```

List only the plugins the team should run. The entries take effect only after a member accepts the
workspace trust dialog for the folder; Claude Code then registers the marketplace and loads the listed
plugins from it. Nothing from an untrusted folder is applied.
Administrators can put the same two keys in managed settings to roll the plugins out across an
organisation.

## Requirements

- Claude Code 2.1.139 or later, with plugin support (the hooks are registered in exec form, see
  [Security notes](#security-notes)).
- `node` on `PATH`: every hook, helper script and the `mockup-loop` server is a Node script that uses only
  built-ins. Nothing is installed from npm.
- `git`. Optionally an authenticated `gh` (GitHub) or `glab` (GitLab) for PR and CI state and, in
  `tasks-ledger`, for draft PRs.
- For `/tasks-run` in `tasks-ledger`: **dynamic workflows**. They are available on paid plans and with API
  access; on Pro, turn on *Dynamic workflows* in `/config`. They must not be disabled (`disableWorkflows`
  setting or `CLAUDE_CODE_DISABLE_WORKFLOWS=1`). There is no separate install step for the workflow:
  Claude Code loads workflow scripts from a plugin's `workflows/` directory, so `tasks-engine` ships with
  the plugin. Planning (`tasks-plan`), `dispatch` and the hooks work without workflows. See
  [tasks-ledger requirements](plugins/tasks-ledger/README.md#requirements).
- For `mockup-loop`'s local loop: a browser on the same machine as Claude Code, since the mockup page is
  served on `127.0.0.1` only. In the Claude desktop app it shows variants inline or as an artifact
  instead. See [mockup-loop requirements](plugins/mockup-loop/README.md#requirements).
- For `topics-list`: Claude Code 2.1.335 or later in the terminal or the desktop app, where hooks
  modules (mods) load. The mod API is early access. Elsewhere only its `/topics-list:show` skill loads.
  See [topics-list requirements](plugins/topics-list/README.md#requirements).

## The `.claude/verify.cmd` opt-in

A repository opts in to verification by committing `.claude/verify.cmd`. Its content is one bash
command, usually a single line, that runs the repository's fast and safe checks (unit tests, lint, type
check; never a suite that reaches real databases or services) and exits 0 when they pass, for example
`npm test --silent && npm run lint`. With `tasks-ledger` enabled:

- the `Stop` and `SubagentStop` hooks run it before a turn ends after edits, in the main session and in
  subagents (each in its own working directory, for example a task worktree). If it fails, the hook
  blocks that stop once and hands Claude the output tail. It blocks once per stop chain: the stop that
  follows a block is allowed (`stop_hook_active`), so a still-failing check does not hold the turn open.
  After 3 failed runs without a new edit it stops blocking and only warns. It is a nudge to fix the
  failure, not a guarantee that the turn ends green;
- the `tasks-engine` workflow requires it to start a run and re-runs it in every task's worktree.

Without the file the gate does nothing. The workflow verifies and merges with the `verify.cmd` committed
on each task's base, never with a copy a task branch changed. It refuses a task whose branch changes it
in any letter case, so change `verify.cmd` outside a run.

**Approve it once per repository and check directory.** The gate runs a repository's `verify.cmd` only
after that exact command was approved for that repository and the directory that holds it. A cloned
repository is owned by you, so ownership checks cannot tell a hostile command apart, and hooks run outside
Claude Code's permission prompts. The first time the gate meets an unapproved command it skips it and
prints the approve command once, for example:

```bash
CLAUDE_PLUGIN_DATA='<plugin data dir>' node '<plugin root>/scripts/verify-consent.js' approve '<repo>'
```

The printed command pins the approval store the gate reads: it sets the store variables explicitly
(`CLAUDE_PLUGIN_DATA=` and `CLAUDE_CONFIG_DIR='<home>/.claude'` for the `~/.claude` default, with the home
directory the hook resolved), so it records into that store whatever your terminal exports and whatever
its `HOME` is. It is for a POSIX shell such as bash or zsh: paste it exactly as printed into one in a
terminal. When a path in it contains a backslash that shells quote differently inside single quotes (one
before another backslash or a single quote, or at the end of the path), or a control character, no
command is printed; the message names the path instead. It shows the command with any control or
invisible characters escaped, plus its line count and hash, and records it only when you type `yes` at
the terminal. A changed `verify.cmd` needs a new approval.

An approval covers one check directory: the directory that contains `.claude/`, relative to the top
level of its checkout. An identical `verify.cmd` in another directory of the same repository needs its own
approval. Linked worktrees share the main checkout's approvals, so approving `<main>/pkg` also covers
`<worktree>/pkg`. Use the same environment prefix with `verify-consent.js list` and
`verify-consent.js revoke '<repo>'`; without it they work on a different store. `revoke` removes every
approval for the repository, whatever the directory.

The terminal prompt keeps a plain shell call from answering, but it is not the security boundary: a
program can fake a terminal. The boundary is Claude Code's permission prompt. Deny any tool call that runs
`verify-consent.js` or writes `verify-consent.json`, unless you asked for it.

On native Windows `approve` asks in the console window it runs in, and the printed command is for
PowerShell instead of a POSIX shell; see [tasks-ledger security](plugins/tasks-ledger/README.md#security).

**Which file runs.** The hook starts from the working directory of the session that stops and takes the
nearest `.claude/verify.cmd` between that directory and its git root (the repository or worktree root,
inclusive). Outside a repository it looks only at `<cwd>/.claude/verify.cmd`. On POSIX it skips a
`verify.cmd` that is not owned by the current user or is group- or world-writable, and warns once per
session and repository when it does.

A skipped file disables the gate. If your umask is `002` (common on Linux distributions
with per-user groups), new files are group-writable. Git records only the executable bit, not the write
bits, so every clone and every worktree created under umask `002` gets a group-writable `verify.cmd`
again. Run this in each clone and each worktree:

```bash
chmod go-w .claude/verify.cmd
```

or set `umask 022` in your shell profile before you clone or create worktrees.

The same trust rule applies to the `session-handover` plugin's `/fresh` marker: the SessionStart hook honours it
only when it is a regular file owned by you and not group- or world-writable. See
[The /fresh marker](plugins/session-handover/README.md#the-fresh-marker).

## Security notes

- **Hooks execute Node scripts from the plugin** in every session where `session-handover` or `tasks-ledger`
  is enabled (`mockup-loop` has no hooks). Every hook is registered in exec form: `command` is `node` and
  the script path under `${CLAUDE_PLUGIN_ROOT}` is passed in `args`, so no shell parses it. Exec-form
  hooks need Claude Code 2.1.139 or later. The scripts use only Node built-ins and fail open on internal
  errors. Read [`plugins/session-handover/hooks/`](plugins/session-handover/hooks/) and
  [`plugins/tasks-ledger/hooks/`](plugins/tasks-ledger/hooks/) before you enable them.
- **`verify.cmd` runs with your user's rights, and only after you approve it.** The gate never runs a
  repository's `verify.cmd` until you have approved that exact command for that repository in a terminal
  (see [the opt-in](#the-claudeverifycmd-opt-in)). Read the command before you type `yes`.
- **Nothing is pushed by default.** Only when a ledger has `prs: true` (set only when you ask for PRs)
  does `tasks-git` push, and then only `task/<topic>/<id>` branches and, for a merged task with several
  prerequisites, its `task/<topic>/<id>-base` branch (the stacked PR's target). It never pushes the
  integration branch (`task/<topic>/integration`) and never anything outside `task/<topic>/*`. It opens
  draft PRs and never merges them.
- The workflow's agents run under your normal permission rules. The main checkout is never switched; task
  work happens in `.claude/worktrees/<topic>-*`.
- **`mockup-loop` uploads only when you agree, and serves only locally.** Inline widgets and artifacts run
  nothing on your machine; an artifact uploads the mockup to your claude.ai account, private to you, after
  Claude asks. It runs a local HTTP server while a local loop is active, started by its skill in the Bash
  tool's background mode. It binds `127.0.0.1` only, answers only requests whose `Host` is
  `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding guard), accepts picks only by `POST` and rejects
  them from a foreign `Origin`, serves only files inside its loop directory (never `picks.jsonl`, `server.json`
  or dotfiles), and exits after 30 idle minutes or 4 hours. It has no hooks. The text note of a pick is
  treated as untrusted data. See [mockup-loop security](plugins/mockup-loop/README.md#security).
- **`topics-list` runs a hooks module in every session** where it is enabled, not a Node script: it reads
  `TOPICS.md` in the main checkout every 2 seconds (size and modification time), writes only that file,
  and, when the list holds issue or PR numbers, runs read-only `gh api graphql` or `glab api` calls with
  your credentials at session start, every 5 minutes and on request, only against `github.com`,
  `gitlab.com` and hosts you list in its `forgeHosts` setting. The file's text reaches Claude fenced as untrusted data. See
  [topics-list security](plugins/topics-list/README.md#security).

To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## Repository layout

```text
.claude-plugin/marketplace.json   marketplace manifest
.github/workflows/                CI and release workflows
plugins/session-handover/         session-handover plugin
plugins/tasks-ledger/             tasks-ledger plugin
plugins/mockup-loop/              mockup-loop plugin
plugins/topics-list/              topics-list plugin (hooks module)
docs/plans/                       implementation plans
docs/specs/                       design specs
tests/marketplace.test.mjs        manifest consistency, verify.mjs leak-list handling
scripts/verify.mjs                repo check: leak scan, JSON, JS syntax, all tests
.claude/verify.cmd                runs scripts/verify.mjs
CHANGELOG.md                      release notes, one section per plugin
CONTRIBUTING.md                   development setup, checks and release process
SECURITY.md                       how to report a vulnerability
```

Check everything locally:

```bash
claude plugin validate .
node scripts/verify.mjs
```

The leak scan in `verify.mjs` has no built-in patterns. It reads them from `.claude/private/leaks.txt`
(ignored by git), one per line: `/source/flags` in regex literal form, or a bare source that is matched
case-insensitive; blank lines and `#` comments are ignored. A task worktree uses the main checkout's file.
Without the file the leak scan is skipped with a notice and the other checks still run.

How to propose changes and cut a release is described in [CONTRIBUTING.md](CONTRIBUTING.md).

## Status

Each plugin's current version is in the marketplace manifest and its changelog section.

CI runs `node scripts/verify.mjs` on Linux with Node 22 and 24. It has no macOS job: hosted macOS runners
were often not handed out in time, and the same script runs on macOS before every push. On Windows the JSON and
syntax checks cover every file, and of the tests the `mockup-loop` and `topics-list` suites, the root
tests and the two `tasks-ledger` tests of approving a check on native Windows run. The
`session-handover` and `tasks-ledger` suites are not run there, because some of their tests fail on
Windows ([#47](https://github.com/Tulgs61/claude-plugins/issues/47)). CI has no leak pattern file, so
the leak scan is skipped on every runner.

## License

[MIT](LICENSE)
