# tasks-ledger

A Claude Code plugin that turns a list of tasks into a delegated, reviewed run:

1. `/tasks-ledger:tasks-run` plans a JSON **task ledger** (acceptance, proof, file ownership, dependencies, budget).
2. On your go it starts the **`tasks-engine` workflow**: one `task-implementer` per task in its own git
   worktree, `.claude/verify.cmd` re-run per task, an independent `reviewer` per task, dependency-ordered
   local merges into an integration branch, and — only if you asked — one draft PR per task.
3. Two hooks keep delegation honest in every session: no implementer dispatch without proof and budget,
   and no end of a main-session turn after edits while the project's verify command fails.

The rules everything here follows (dispatch contract, writer ≠ reviewer, ledger/worktree/branch layout,
the `.claude/verify.cmd` opt-in) are in [`rules/conventions.md`](rules/conventions.md).

## Install

```text
/plugin marketplace add Tulgs61/claude-plugins
/plugin install tasks-ledger@tulgs61-plugins
```

## Requirements

- Claude Code 2.1.139 or later with plugin support (the hooks are registered in exec form), `node` on
  `PATH` (hooks and the helper are Node scripts using only built-ins), `git`, and `bash` for
  `.claude/verify.cmd` and the ledger's checks. bash is taken from `PATH` by its absolute path, never from
  the repository's own directories. On Windows that is Git for Windows' bash: the WSL launcher
  `%SystemRoot%\System32\bash.exe` is skipped, and when Git's `bin` folder is not on `PATH`, its
  `bash.exe` is found next to `git.exe` or in the default install folder. For PRs: an authenticated
  `gh` (GitHub) or `glab` (GitLab).
- **Dynamic workflows** for `/tasks-run`: available on paid plans and with API access; on Pro, turn on
  *Dynamic workflows* in `/config`. They must not be disabled (`disableWorkflows` setting or
  `CLAUDE_CODE_DISABLE_WORKFLOWS=1`). Planning (`tasks-plan`), `dispatch` and the hooks work without them.
- No extra install step for the workflow: Claude Code loads workflow scripts from a plugin's `workflows/`
  directory, so [`workflows/tasks-engine.js`](workflows/tasks-engine.js) ships with the plugin and is
  available as `/tasks-ledger:tasks-engine`. The `tasks-run` skill starts it with the absolute plugin path; if
  your session may not read files outside the project, allow the plugin directory (`/add-dir` or a Read
  allow rule) or let Claude run the workflow by name.
- A committed `.claude/verify.cmd` in the target repo, also on `origin/<base>` when there is one, since tasks
  start from there (the workflow refuses to start without it), and
  `.claude/runs/` plus `.claude/worktrees/` in its `.gitignore`.

## Skills and commands

| Skill | What it does |
|---|---|
| `/tasks-ledger:tasks-run <task list> [open PRs]` | Plans the ledger via `tasks-plan`, shows the rounds, asks once, runs the workflow, reports per task. Also `add <task>` (joins a running run through the ledger's `.inbox.jsonl`), `resume`, `retry <Tn>`, `status`, `cleanup`. |
| `/tasks-ledger:tasks-plan [goal or spec]` | Writes or refreshes `.claude/runs/YYYY-MM-DD-<topic>.json` (schema: [`schemas/tasks.schema.json`](schemas/tasks.schema.json)) and stops. Partitions by file, serialises overlapping file globs with `dependsOn`, picks the base branch from the project's documented git rules or else the repo's default branch. Runs in a forked context. |
| `/tasks-ledger:dispatch [task id or task]` | Renders the six-part dispatch contract (outcome, proof, constraints, deliverable, budget, escalation) for one task, as an Agent call, a `claude --bg` command or a `/goal`. Refuses without proof and budget. |

Examples:

```text
/tasks-ledger:tasks-run fix the login timeout; add a CSV export to the reports page; open PRs
/tasks-ledger:tasks-plan docs/specs/csv-export.md
/tasks-ledger:dispatch T2
```

`/tasks-ledger:tasks-run` starts the `tasks-engine` workflow, which starts the `task-implementer` and
`reviewer` agents; see [How a run works](#how-a-run-works) and [Agents](#agents).

## How a run works

### Long runs

The workflow keeps its run lock fresh with a `sync` at least every 30 minutes while an implementer or
reviewer is working, and right before and after each of them when one is due. A failed refresh is logged
and does not stop the run. Two limits remain:

- The refresh is itself an agent call and counts towards Claude Code's limit on concurrent workflow
  agents (documented as min(16, CPUs − 2)). When implementers and reviewers take every slot, the refresh
  waits until one of them returns, so the lock can go stale during one very long agent call.
- The refresh timer does not run while the host process is suspended, for example while the computer
  sleeps.

`prepare` fetches `origin` first; a fetch that fails, or still hangs after 60 seconds, is reported as a
warning and the run starts from the local refs. When the helper creates the integration worktree or a
task's worktree, it removes at most the stale registration that would block it: one whose folder is gone
and that is registered at the same path or holds the same branch (a worktree folder that was moved or
deleted). It never runs `git worktree prune`, so other worktrees whose folders cannot be seen right now,
such as one on an unmounted volume, keep their registration; a locked registration is never removed.

`prepare`, `verify` and `merge` run detached through `scripts/ops-detach.js`. Its `start` claims the run by
creating the heartbeat file `<out>.beat` exclusively, so two starts at the same moment run the command
once. A heartbeat not touched for a minute (its runner is gone) is replaced; a fresh one is never removed.

### Relayed helper answers

The workflow script has no file access, so an agent runs each `scripts/tasks-git.js` call and copies
its one JSON line back. That copy is checked. Every line the helper prints ends with `len` and `sum`:
the length of the JSON text of the rest of the answer and its FNV-1a 32-bit hash. The workflow
recomputes both on the copy it receives. A copy that was shortened, changed, reordered or that lacks
the check counts as a failed attempt, and the command is run again, up to 3 times. After that the
call fails with `helper answer was altered in transit`. A failed `verify` call is made once more and then
blocks the task; it never sends an implementer to fix work that nothing is known against. A changed answer is never used, even an
`ok: false` one. Whitespace around the JSON values does not count as a change.

Ops agents only run a command and copy its line. They run as the plugin's `tasks-ledger:relay` agent,
which has only the Bash tool and so starts with a fraction of the context of a general agent (about 9k
tokens against 40k in a probe), on `haiku` at low effort. The third and last attempt of a call runs on
`sonnet`. When a session does not know the relay agent (an older install of the plugin), the run falls
back to the plain workflow subagent once and for all and logs it. `prepare` runs the ledger's `setup`, `verify`
and `merge` the repository's check, which can take longer than the Bash tool's 10-minute limit. They run detached through
`scripts/ops-detach.js`, and the ops agent waits for them in slices of at most 9 minutes.

The helper also keeps answers short, since long answers are the ones relays tend to abridge. `prepare`,
`sync` and `finish` list only each task's scheduling fields (`id`, `status`, `dependsOn`, `files`,
`branch`, `base`, `worktree`, `pr` and `needsAcceptance`). `sync` also leaves out the tasks the
workflow names as already known (`known T1,T2,…`), so a lock refresh lists only tasks the workflow
does not know yet (new from the inbox, also when an earlier answer was lost). Right before a task is
dispatched, the
workflow fetches its full record with `task <ledger> <id>` and takes the title, acceptance, proof,
budget and constraints for the implementer and reviewer prompts from there. A task is blocked as not
dispatchable only when that record has no proof or no budget. A task may name the model of its
implementer (`model`) and of its reviewer (`reviewModel`): `haiku`, `sonnet` or `opus`. Without a
`reviewModel` the reviewer runs on the task's `model`; with neither, the agent definitions' models apply.
The helper refuses a ledger that names any other value.

A rejected review sends the task back to its implementer with the reviewer's findings, in the same
worktree, up to two times; each fix round is verified and reviewed again (on the same review model),
and the next rejection blocks the task. A `needs_input` verdict blocks at once.

### Parallel tasks

The workflow runs at most 3 tasks at once. A ledger can set its own limit with the top-level
`maxParallel` (an integer from 1 to 16). Tasks with overlapping `files` never run together, whatever
the limit. A ready task waiting for a free slot starts as soon as one of the running tasks ends.

The workflow's own verification of a task runs for one task at a time, since each run of
`.claude/verify.cmd` is the project's whole check and several at once can load the machine heavily. A
ledger can allow more with the top-level `verifyParallel` (an integer from 1 to 16). The limit covers
only those verify runs: a merge's combined check (one at a time, since merges are serialised), the
implementers' own runs of the check and the verify gate hook come on top. Keep the check itself bounded
as well, for example with `--maxWorkers=50%` for jest or `-n 2` for pytest-xdist.

A relay waits for a long check in slices of 9 minutes, up to 60 turns per attempt (about 9 hours), so
`checkTimeoutMin` values that let a merge's setup, verify and suite together run longer than that use
up attempts.

The planner keeps runs short: targeted proofs, narrow `files`, no `suite` that repeats `verify.cmd`, shared
documentation in one closing task, and `maxParallel` set to the widest round (at most 8) when that is more
than 3 and the check can run several times at once. A number you name wins.

### Skipped merge checks

A merge runs `setup`, `verify.cmd` and `suite` on the integration branch. `verify.cmd` and `suite` are
skipped when they would only repeat the `verify` the helper itself ran in the task's worktree, which is
common in chains of dependent tasks. After a passing `verify` the helper records the commit, the command and
a digest of the files on disk in the task's `verifyPassed`; what an implementer reports never counts. The
merge skips only when all of this holds:

- the record is for the tip of the task branch and for the verify command the merge would run;
- `suite` is absent or the same command;
- the merged tree is the tree of that commit, and `setup` changed no tracked file;
- with a `setup`, no dependency file changed since the run's start (the ledger's `startCommit`): the usual
  manifests, lock files, settings and patches of npm, yarn, pnpm, bun, pip, Poetry, uv, Pipenv, Cargo, Go, Bundler
  and Composer, as listed in `DEPENDENCY_FILE_RE` in `scripts/tasks-git.js`;
- the task's worktree is still as `verify` left it, and both worktrees hold the same folders and files, with the same
  bytes and executable bit, compared on disk because `git status` does not show every difference (empty folders,
  line endings, filters). An ignored entry counts by its name and by whether it is a folder; a folder that is
  ignored as a whole is one entry. The integration worktree may have more ignored entries than the task's.

In any doubt the full check runs. `verify` records nothing when its check left files behind, when a file is
hidden from `git status` (`skip-worktree`, `assume-unchanged`) or when the repository has submodules.
`setup` always runs. The first merge of a run often runs in full, because the check's own ignored output (a
cache, a coverage folder) is not in the integration worktree yet. Ignored output with a new name each time,
and new files whose line endings differ from a fresh checkout (`core.autocrlf=true` on Windows), lead to the
full check as well. The task's evidence says that the check was skipped, or why it was not, and the `merge`
answer carries `checkSkipped`. [Limitations](#limitations) names what a skipped check can miss.

### Removing worktrees after a merge

Set `"removeWorktreeAfterMerge": true` at the top level of the ledger (boolean, default `false`) to remove
a task's worktree as soon as the task merges; build output can take gigabytes. The task branch stays, so
a dependant still starts from it. The `merge` answer then carries `worktreeRemoved` (the removed path) or
`worktreeKept` (the reason it stayed, also recorded in the task's evidence). Only a worktree inside
`<root>/.claude/worktrees` is removed; one on the task branch elsewhere (made by hand) is kept with the
reason `outside .claude/worktrees`, like `cleanup` does. A worktree with tracked or
untracked changes, whose status cannot be read, or that git refuses to remove (locked) is kept; the merge
itself still succeeds. Ignored files, including ones ignored by global excludes such as `.env` or local
settings, go with the worktree without a warning. The removal never uses `--force`. If git's removal
fails half way (a file held open by an editor), the folder that is left is no longer a worktree: the
answer carries `worktreeRemoved` and `worktreeLeftover` (the path), and the task's evidence says so.
A later `worktree <Tn>` for that task fails while the leftover folder exists (`git worktree add`
refuses a non-empty path): delete the folder first.

### Cleanup

A run leaves its task worktrees under `.claude/worktrees/`, the local `task/<topic>/<Tn>` and
`task/<topic>/<Tn>-base` branches, and the integration branch. Once the work has landed,
`/tasks-run cleanup` removes them through the helper's `cleanup` command. It shows a dry run first and
removes nothing until you agree.

- A task branch is removed only when its merge is confirmed. Either its tip is contained in the base
  branch (or in `origin/<base>`, which it fetches first), or its recorded PR is merged and the PR's
  head is exactly the local tip, which covers squash merges. A PR that is still open keeps the branch
  as `pr open`, and a commit made after the merged head keeps it as unconfirmed.
- A `-base` branch goes with its confirmed task. The integration branch goes when it is in the base
  branch, or when every task branch left is confirmed and each of its non-merge commits is in the base,
  in a confirmed task, or in the merged head of a task's PR (so it also goes once squash-merged PRs
  were cleaned up over several passes).
- A branch an unfinished task still starts from is kept as `needed by <Tn>`, so that task can be resumed
  or retried after a part of the run has landed.
- A worktree with any change, tracked or untracked, is kept as `dirty`. A worktree outside
  `.claude/worktrees/` is kept as `outside`, and so is its branch. Worktrees are removed without
  `--force`; ignored files in a removed worktree (such as a local `.env`) go with it.
- Cleanup holds the run lock while it works and is refused while a run is live. It never writes the
  ledger and never touches remote branches or PRs.

A finished run reminds you to run `/tasks-run cleanup` once its work has landed: after its PRs merge, or
after you merge the integration branch.

## Agents

| Agent | Role |
|---|---|
| `tasks-ledger:task-implementer` | Implements exactly one ledger task inside the worktree the workflow created; stays in the task's `files` scope; runs the proof and `verify.cmd`; commits; never pushes, merges or edits the ledger. `model: opus`, `maxTurns: 120`. |
| `tasks-ledger:reviewer` | Independent, read-only review of a diff against the task's acceptance, scope and constraints; answers with a JSON verdict (`verified` / `rejected` / `needs_input`). Tools `Read, Grep, Glob, Bash` only and no `memory` field (agent memory would add Read/Write/Edit and share notes across repositories), so it stays read-only. `model: opus`, `maxTurns: 40`. |

The agent that wrote a change never certifies it.

### Using your own agents

Plugin agents are namespaced by the plugin name, so the workflow starts `tasks-ledger:task-implementer` and
`tasks-ledger:reviewer` by default. Two optional workflow args change that:

| Arg | Default | Use |
|---|---|---|
| `implementerAgent` | `tasks-ledger:task-implementer` | Agent type started once per task (once more on a verification retry, and once per review fix round). |
| `reviewerAgent` | `tasks-ledger:reviewer` | Agent type that reviews each task's diff; it must answer with the JSON verdict the workflow asks for. |
| `relayAgent` | `tasks-ledger:relay` | Agent type that runs each helper command and copies its answer back. `default` selects the plain workflow subagent, for example to rule the relay agent out when a run misbehaves. A custom type runs on the model of its own definition; the default and `default` get `haiku` at low effort, and `sonnet` for the last attempt. |

One more optional arg changes what a failure does: `keepGoing: true` lets the run continue past a blocked
task (tasks that do not depend on it keep starting; its dependents stay `todo`). The default `false` stops
new starts at the first failure. `keepGoing` suits failures specific to one task; a shared one (a broken
verify command, a failing helper) would block every independent task in turn.

### Usage limits

On a Claude subscription a run can reach the session (5-hour) or weekly limit while it works. Claude
Code tells a workflow nothing about that limit: a subagent that hits it simply returns no answer. So when
an implementer, reviewer or relay call gives no answer, the engine sends one tiny availability probe of
the same agent type and model:

- **The probe answers**: the failure was the call's own, and it is handled as before (the task blocks).
- **The probe gets no answer either**: agents are unavailable. The run **pauses in place**: no task is
  blocked and nothing is written. Every call that fails meanwhile joins the same wait. The engine probes
  again every `limitProbeMinutes` (default 15, from 1 to 60) for up to `limitWaitMinutes` over the whole
  run (default 240, from 0 to 300; 0 stops at once).
- **Agents answer again**: the engine checks that the ledger's lock still names this run (`lock`), then
  repeats the interrupted step. A helper command is repeated as is (a verify or merge that finished during
  the wait keeps its result), and an agent gets its prompt again with a note that the worktree may hold
  the interrupted attempt's work.
- **The wait runs out** (usually a weekly limit): nothing new starts, running tasks pause instead of
  blocking, and the engine records `runStatus: paused` with `finish paused`, which also frees the lock.
  The result has `paused: true` and the paused task ids. When no agent is left to write even that, the
  `tasks-run` skill records it with the helper on the next turn. `/tasks-run resume` then continues
  cleanly: `prepare` turns `in_progress` tasks back into `todo`, `verified` ones are merged, and an
  implementer is told about uncommitted work in its worktree. Where the session can schedule a message
  to itself, the skill schedules that resume an hour later (at most twice in a row).

An agent type or model that always gives no answer (for example a model the plan cannot use) looks
the same as a per-model limit: the run then waits `limitWaitMinutes` and ends paused instead of
blocking at once. The wait is capped at 300 minutes because the run lock goes stale after six hours. If another run took a
stale lock during the wait, the engine stops without writing anything.

A workflow's `agent()` call matches its agent type exactly (verified against Claude Code 2.1.265): a bare
name such as `reviewer` reaches a project (`.claude/agents/`) or user (`~/.claude/agents/`) agent of that
name and never this plugin's own agent. That is why the defaults are plugin-scoped. Pass a bare name such
as `task-implementer` to use your own project or user agent of that name, or another plugin's scoped name
such as `my-plugin:reviewer`.
Ask for it when starting the run (for example "run the tasks with my own `reviewer` agent") and the `tasks-run`
skill passes it in the Workflow args. A name may contain only letters, digits, `_`, `-` and `:`; any other
value stops the workflow before an agent starts. Whatever agent you pick still gets the contract the
workflow writes (worktree, proof, files scope, budget) and must respect it.

The ledger's `agents` object takes the same three roles as `implementer`, `reviewer` and `relay`. The
relay's type from the ledger applies after `prepare`, which always runs on the argument or the default,
and not at all once the run fell back to the plain subagent (the log says so).
The `tasks-run` skill records the overrides in the ledger's `agents` object before the run starts, so a
`/tasks-ledger:tasks-run resume` in a new session uses them again. Workflow args still take precedence.

## Hooks

Registered in [`hooks/hooks.json`](hooks/hooks.json), each run in exec form as `node ${CLAUDE_PLUGIN_ROOT}/hooks/<script>`.
Both fail open: any internal error exits 0 and never wedges a turn.

If you already registered your own copies of `dispatch-guard` or `verify-gate` in your settings
(`~/.claude/settings.json` or a project's `.claude/settings.json`), remove them before you enable the
plugin. Otherwise both copies run on every event and the two verify gates share state files, so they
clear and count each other's state. The state is kept per session and project, in
`claude-verify-<session>-<project hash>.json` in the OS temp dir. Each stop removes the gate's state files
that were not written for 7 days: only regular files with that name pattern, checked without following
links; other files, links and the stopping session's own state stay.

| Event | Script | Effect |
|---|---|---|
| `PreToolUse` on `Agent` | [`dispatch-guard.js`](hooks/dispatch-guard.js) | Blocks (exit 2) an Agent call to `implementer` or `task-implementer` (any plugin prefix) whose prompt has no `PROOF` or no `BUDGET` section, and points at the dispatch skill. Other agents pass. |
| `PostToolUse` on `Edit\|Write\|MultiEdit\|NotebookEdit` | [`verify-gate.js`](hooks/verify-gate.js) | Marks the edited file's project (its repository or worktree root) dirty for this session. |
| `Stop`, `SubagentStop` | [`verify-gate.js`](hooks/verify-gate.js) | If the stopping session's or subagent's project is dirty, looks for `.claude/verify.cmd`: inside a repository from the working directory upward to the nearest directory that contains `.git` (the repository or worktree root) inclusive, nearest file wins; outside any repository only `<cwd>/.claude/verify.cmd`. On POSIX a `verify.cmd` not owned by the current user or group/world-writable is skipped, with a one-time warning. An unapproved command is skipped and the approve command is shown once per check directory in each session (see [verify consent](../../README.md#the-claudeverifycmd-opt-in)). Runs an approved one with bash (see [Requirements](#requirements)) in the directory where it was found, in its own process group, with a 3-minute timeout after which the whole group is ended (on Windows only the direct child); a process the check leaves in the background with its output open is ended 2 seconds after the check. On failure it blocks that stop (exit 2) and hands Claude the output tail. It blocks once per stop chain: a stop that follows a block (`stop_hook_active`) is allowed without re-running the check. After 3 failed runs without a new edit it stops blocking and only warns. Does nothing without the file. It follows the hook input's `cwd` and ignores `CLAUDE_PROJECT_DIR`. |

## Layout

```text
.claude-plugin/plugin.json   manifest
skills/                      tasks-run, tasks-plan, dispatch
agents/                      task-implementer, reviewer, relay
hooks/                       hooks.json, dispatch-guard.js, verify-gate.js
workflows/tasks-engine.js    the workflow /tasks-run runs
scripts/tasks-git.js         every ledger and git side effect of the workflow (one JSON line per call)
scripts/ops-detach.js        runs prepare, verify and merge detached, waits for them in 9-minute slices
scripts/verify-consent.js    approve, list and revoke verify.cmd approvals
schemas/tasks.schema.json    ledger schema
rules/conventions.md         conventions the skills, agents and hooks follow
tests/                       node:test suites
```

## Configuration

The plugin has no settings of its own. A run is configured in its ledger and in the workflow args:
`maxParallel`, `verifyParallel` and `removeWorktreeAfterMerge` at the top level of the ledger and
`model` and `reviewModel` per task (see [How a run works](#how-a-run-works)); `implementerAgent`,
`reviewerAgent`, `relayAgent`, `keepGoing`, `limitWaitMinutes` and `limitProbeMinutes` as workflow args (see [Using your own agents](#using-your-own-agents)); `prs: true` in
the ledger only when you asked for PRs. A repository turns the verify gate on by committing
`.claude/verify.cmd` and approving it (see [Hooks](#hooks) and [Security](#security)).

## Files it writes

- The ledger, `.claude/runs/YYYY-MM-DD-<topic>.json`, and next to it the run lock (`.lock`, with its
  `.lock.guard`), the inbox of `/tasks-run add` (`.inbox.jsonl`), a copy of each inbox once it is read
  (`.inbox.jsonl.ingested-<ms>`; these are not removed) and the output of detached `prepare`, `verify` and `merge`
  runs (`.ops-*`).
- One worktree per task under `.claude/worktrees/<topic>-*`, the local branches `task/<topic>/<Tn>`,
  `task/<topic>/<Tn>-base` and `task/<topic>/integration`, and the commits and merges on them.
  `/tasks-run cleanup` removes them once the work has landed, after a dry run and your agreement.
- Only with `prs: true`: pushed `task/<topic>/*` branches and draft PRs.
- The verify gate's state, `claude-verify-<session>-<project hash>.json`, in the OS temp directory (removed
  by a later stop once it is 7 days old), and verify approvals in `verify-consent.json` in the plugin's
  data directory.

## Limitations

- `/tasks-run` needs dynamic workflows (see [Requirements](#requirements)); without them only
  `tasks-plan`, `dispatch` and the hooks work.
- The run lock can go stale during one very long agent call when every workflow agent slot is taken,
  and its refresh does not run while the computer sleeps (see [Long runs](#long-runs)).
- At most 16 tasks run at once (`maxParallel`, default 3), and tasks with overlapping `files` never run
  together. The workflow verifies one task at a time unless the ledger sets `verifyParallel`, so a run
  with many ready tasks can wait on verification; a merge's check and the implementers' own checks can
  still run alongside it.
- A merge skips its check without comparing the content of ignored files and folders (see
  [Skipped merge checks](#skipped-merge-checks)). It can miss an ignored file whose content differs or that lies
  in a folder ignored as a whole, ignored files only the integration worktree has, an ignored file the check itself
  removes, a package installed by hand and never declared, packages that were outdated
  before the run, stale build output, a changed dependency file that is not on the helper's list, and a check
  that inspects git state or its own path instead of files. Such a problem shows up at the
  next full check, in a dependent task's `verify` or in CI. The record is a plain ledger field: whoever edits the
  ledger by hand can fake it, like a task's status.

## Security

- **Hooks run `node`** on scripts from this plugin in every session where the plugin is enabled.
  `dispatch-guard.js` only reads stdin. `verify-gate.js` writes small state files to the OS temp dir and,
  on `Stop` or `SubagentStop` after edits, executes with bash and your user's rights the nearest
  `.claude/verify.cmd` between the working directory and its repository root (only
  `<cwd>/.claude/verify.cmd` outside a repository), and only after you approved that exact command for
  that repository in a terminal; on POSIX it ignores one not owned by you or writable by group or others.
  Approvals live in the plugin's data directory (`verify-consent.json`). Read the command `approve` shows
  you before typing `yes`.
- **Consent.** An approval covers one check directory: the directory that contains `.claude/`, relative to
  the top level of its checkout (linked worktrees share the main checkout's approvals). The approve command
  the gate prints pins the store it reads (for the `~/.claude` default, `CLAUDE_PLUGIN_DATA=` and
  `CLAUDE_CONFIG_DIR='<home>/.claude'`), so it records there whatever your terminal exports. Outside
  Windows it is for a POSIX shell such as bash or zsh; a path with a backslash that shells quote
  differently inside single quotes (before another backslash or a single quote, or at the end), or with a
  control character, gets no command. On native Windows `approve` asks in the console window it runs in
  (it writes to `CONOUT$` and reads the answer from `CONIN$`; without a console it exits 2 at once), and
  the command is for PowerShell: `$env:` assignments, then `node`, every value in single quotes with every
  single-quote character doubled (also `‘` and `’`). Those `$env:` assignments stay set in that PowerShell
  window. The store's location (`CLAUDE_PLUGIN_DATA`, else `CLAUDE_CONFIG_DIR`, else your home directory)
  must be an absolute path (on Windows a fully qualified one: a drive letter followed by `\` or `/`, or a
  UNC path); otherwise no approval applies, no command is offered, and `approve`, `revoke` and `list`
  change nothing and exit 2. See [verify consent](../../README.md#the-claudeverifycmd-opt-in).
- **Nothing is pushed by default.** [`scripts/tasks-git.js`](scripts/tasks-git.js) pushes only when the
  ledger has `prs: true` (set only when you asked for PRs), and then only `task/<topic>/*` branches —
  never `task/<topic>/integration`, never a permanent branch. It opens draft PRs and never merges them.
- The workflow's agents use your normal permission rules. The main checkout is never switched; all work
  happens in `.claude/worktrees/<topic>-*`.

## Tests

```bash
node --test plugins/tasks-ledger/tests/*.test.mjs
```

`tests/hooks.test.mjs` spawns both hooks with JSON on stdin in temp directories (with an isolated temp dir
for hook state) and removes them afterwards.

## License

MIT
