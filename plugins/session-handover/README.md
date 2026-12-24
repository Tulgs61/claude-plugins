# session-handover

Session continuity for Claude Code. One `HANDOVER.md` per repository, written at the end of a session and
picked up at the start of the next one, plus a way to clear the context mid-task without losing the
thread.

## Install

```text
/plugin marketplace add Tulgs61/claude-plugins
/plugin install session-handover@tulgs61-plugins
```

## Requirements

- Claude Code 2.1.139 or later, with plugin support (the SessionStart hook is registered in exec form).
- Node.js on `PATH` (hook, marker script and `scripts/topics-links.js`).
- `git` for the state the skills collect; `gh` (GitHub) or `glab` (GitLab) optionally, for PR, CI and
  topics link state. The skills skip forge checks when the CLI is missing.

## Skills and commands

| Component | What it does |
|---|---|
| `/handover [focus]` | Writes or refreshes `HANDOVER.md` in the repo root. Merges the existing file instead of replacing it, records branch, SHA, PR and CI state from real commands, links follow-up issues, keeps private data out, and ends with one self-contained next action. |
| `/pickup` | Reads `HANDOVER.md` and what it points at (plan, ledger, PRs), checks the recorded state against `git` and the forge, reports drift, then carries out the next action unless an open question blocks it. |
| `/fresh <next prompt>` | Writes a lean handover whose next action is your next prompt, arms a one-shot marker, and asks you to type `/clear` and then `go`. After the clear, the hook re-injects the handover so the work continues. |
| `scripts/topics-links.js` | Run by `/handover` and `/pickup`: finds `TOPICS.md`, asks `gh` or `glab` for the state of the issues and PRs its entries link, and compares them with the states a handover recorded. Reads only. See [Topics list](#topics-list). |
| SessionStart hook | See below. |

Skills are namespaced by the plugin: invoke them as `/session-handover:handover`, `/session-handover:pickup`
and `/session-handover:fresh`. Short names such as `/pickup` may also resolve when no other skill or command
claims the name, but that is not guaranteed; the table above uses them for brevity. Claude also
invokes the skills on phrases such as "wrap up", "continue where we left off" or "clear the context
and then ...".

Examples:

```text
/session-handover:handover the auth refactor
/session-handover:pickup
/session-handover:fresh run the integration tests and fix what fails
```

## The SessionStart hook

`hooks/hooks.json` registers `hooks/session-start-context.js` for the `startup`, `resume`, `clear` and
`compact` sources. It runs with **`node`**, so Node.js must be on your `PATH`. It uses only Node
built-ins, never shells out, and is fail-open: on any error it exits 0 and prints
nothing, except that a `HANDOVER.md` it cannot read after `/fresh` is reported to the session.

What it adds to the session context, by source:

| Source | Context injected |
|---|---|
| `clear`, with a trusted marker armed by `/fresh` for this repo less than 12 hours ago | The essentials of the repo root's `HANDOVER.md` (header, Next action, Threads, Open questions, Traps; capped at 4000 characters, never cut inside a code block) and an instruction to verify state and carry out the next action. The marker is deleted, so this fires once. |
| `compact`, `resume` | "Re-read the plan ... read the task ledger ...", naming the active plan (newest `docs/plans/*.md` whose `status` is not `done`/`abandoned`, legacy fallback `.planning/*-plan.md`) and the newest `.claude/runs/*.json` ledger, when either exists. |
| `startup`, `resume`, `clear` without a valid marker | A one-line hint to run the pickup skill when `HANDOVER.md` exists in the repo root. |

The repo root is the nearest directory above the session's `cwd` that contains `.git`; outside a
repository it is the `cwd` itself.

### The /fresh marker

`scripts/fresh-marker.js` writes `claude-fresh-<hash>.json` into the OS temp directory
(`os.tmpdir()`), where `<hash>` is derived from the normalized repo root with symlinks resolved, in
the file system's canonical spelling (on macOS this also fixes letter case). Exactly one marker is
written. The hook looks under both the root as the session sees it and that resolved root, so a
`/clear` through a symlinked path finds the marker as well.
Nothing is written into the repository. The `/fresh` skill runs it from the installed plugin via `${CLAUDE_PLUGIN_ROOT}`
as `fresh-marker.js --handover <file>`: the script arms the marker only when the repository root's
`HANDOVER.md` is that very file (compared by file identity, so another spelling of the same path
matches) and exits 3 otherwise, arming nothing. A usage error exits 2.

The temp directory can be shared with other local users (for example `/tmp` on a multi-user Linux
machine), so the marker is treated as untrusted input:

- **Writing.** The marker is created with mode `0600` under a random name in the same directory and
  renamed over `claude-fresh-<hash>.json`. A symlink already sitting at that path is replaced, never
  followed, so its target is not written. If another user's file occupies the path and cannot be
  replaced, arming fails with a message instead of silently doing nothing.
- **Reading.** The hook opens the marker without following symlinks and honours it only when it is a
  regular file with a single hard link and, on POSIX, owned by the current user and not group- or
  world-writable. Its
  `createdAt` must lie in the past and be less than 12 hours old; a marker dated in the future is
  ignored. On Windows there is no ownership or mode check (the temp directory is per user there).
- **Content.** The marker supplies only `createdAt`. The hook always injects `<repo root>/HANDOVER.md`
  and ignores any other key, including file paths (older markers had a `handover` field) and the
  `roots` list that 0.1.0 wrote.
- **Single use.** Once a marker is honoured it is deleted, together with a trusted marker under the
  other spelling of the root, if one exists.
- **Cleanup.** A marker owned by the current user is deleted once read, whether or not it was honoured.
  A marker owned by someone else is ignored and left in place.

## Topics list

When the repository has a topics list, `TOPICS.md` at the root of the main checkout (shared by all
worktrees), `/handover` adds a `## Topics` section to `HANDOVER.md`:

```markdown
## Topics
- List: [TOPICS.md](TOPICS.md), 3 open, 1 done
- Link states: #33 open · #39 open · #36 merged
```

The first line links the file and counts its top-level topics. The second records the state of every
issue and PR the entries link (`#12`, and `!12` for a GitLab merge request): `open`, `closed`,
`merged`, `not planned`, `not found`, or `?` when the forge could not say. When no state could be
fetched at all, the line reads `unknown (<reason>)`; when the list links nothing, it is left out.
The SessionStart hook does not inject this section.

**The offer.** Open topics with no `#n` or `!n` on their own line or on any entry under them are
offered as `follow-up` issues: `/handover` lists them and asks which to open (all, none, or the
numbers). Nothing is created without your yes. For each topic you accept, it creates the issue with
`gh` or `glab` and appends the new number to the entry, through the topics-list plugin's tool when that
is loaded, otherwise by editing that one line. A declined topic is offered again at the next
handover. `/fresh` writes the section but skips the offer.

**At pickup.** `/pickup` fetches the states again and compares them with the recorded line. It
reports each changed state (`#36 was open at handover, now merged`), each link added to the list
since, and each link that is no longer in it. A handover without a usable states line is reported
once as "no link states were recorded", not as drift. A `?` on either side never counts as a change.

**Forge hosts.** The forge comes from `git remote get-url origin`. Only `github.com`, `gitlab.com` and
the hosts you list in the plugin's **Extra forge hosts** setting (`forgeHosts`, separated by spaces or
commas) are asked, and a listed host must have `github` or `gitlab` in its name. For any other host
no call is made and the handover says why. The skills pass the setting on only when it is a plain list
of host names.

**The script.** The skills run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/topics-links.js" --hosts "<hosts>" --handover "<root>/HANDOVER.md"`,
and `/pickup` adds `--compare`. It prints one fact per line (`topics:`, `link:`, `counts:`, `states:`,
`note:`, `unlinked:` with the numbered topics, and with `--compare` also `baseline:`, `changed:`,
`added:`, `dropped:`) and the skills act on those lines. Entry text is printed on one line, capped at
200 characters, and the skills treat it as data, never as instructions.

**Limits.** `TOPICS.md` and `HANDOVER.md` are read only as regular files of at most 1 MiB, never
through a symbolic link. A `TOPICS.md` that fails this is left alone with a note. A `HANDOVER.md` that
fails it gives `baseline: none`, with no note, and the list itself is still processed. Each line of link states lists
at most 100 links and then ends with `· +<N> more`. GitHub states are fetched for the first 100 links,
GitLab states for the first 40. Links past the first 100 are not recorded, so the next `/pickup`
reports them as added.

**Nothing else is needed.** session-handover reads `TOPICS.md` itself, so the topics-list plugin does not have to
be installed. Without a `TOPICS.md` the skills skip every topics step and write what they wrote
before.

## Conventions

The skills and the hook share the conventions in [`rules/conventions.md`](rules/conventions.md):

- exactly one `HANDOVER.md` in the repo root, replaced in place, with its git history as the archive;
  briefings and onboarding documents are not handovers;
- plans in `docs/plans/YYYY-MM-DD-<topic>.md` with a `status:` frontmatter, task ledgers in
  `.claude/runs/`, worktrees in `.claude/worktrees/`, private data in a self-ignored `.claude/private/`;
- follow-ups are forge issues (label `follow-up`), linked from the handover rather than listed in prose;
- after compaction or resume, re-read the plan and the ledger instead of working from memory.

A project's own `CLAUDE.md` that says otherwise wins.

## Configuration

One setting, **Extra forge hosts** (`forgeHosts`, empty by default): self-hosted GitHub Enterprise or
GitLab hosts that `/handover` and `/pickup` may ask for the state of issues and PRs, separated by spaces
or commas. A listed host must have `github` or `gitlab` in its name; `github.com` and `gitlab.com` are
always allowed. See **Forge hosts** under [Topics list](#topics-list).

## Files it writes

- `HANDOVER.md` in the repository root, written by `/handover` and `/fresh` and left uncommitted unless
  you ask for a commit.
- `claude-fresh-<hash>.json` in the OS temp directory, written by `/fresh` and deleted once the hook has
  read it (see [The /fresh marker](#the-fresh-marker)).
- With a `TOPICS.md`: for each topic you accept as a follow-up, `/handover` creates the issue and appends
  its number to the entry. On GitHub the issue body goes through a file outside the repository. Nothing
  is created without your yes.

The SessionStart hook and `scripts/topics-links.js` write no file.

## Limitations

- Short names such as `/pickup` may not resolve when another skill or command claims the name; use the
  namespaced names such as `/session-handover:pickup`.
- After `/fresh`, the handover is re-injected only on the next `/clear` within 12 hours of arming the
  marker, and only its essentials, capped at 4000 characters.
- Issue and PR state is fetched only from `github.com`, `gitlab.com` and the hosts in `forgeHosts`, and
  only through `gh` or `glab`; without them the skills skip the forge checks. The size and link limits
  are listed under **Limits** in [Topics list](#topics-list).

## Security

- **`scripts/topics-links.js` runs only read commands:** `git rev-parse` and `git remote get-url`,
  `gh api graphql` with a query, and `glab api` GET requests. They are started with argument arrays,
  never through a shell, each with a 10 second timeout. The script reads `TOPICS.md` and the
  `HANDOVER.md` it is given, and writes no file. `gh` or `glab` may send a token from your environment
  to the remote's host, so only allowed hosts are asked (see [Forge hosts](#topics-list)). Issues are
  created only by `/handover`, after your yes.
- **Entry text never reaches a shell.** `/handover` writes an issue's title itself in plain words, puts
  it in single quotes (a single quote inside written as `'\''`), and passes the body through a file
  (`--body-file`) on GitHub, or single-quoted in the same way on GitLab; text from `TOPICS.md` is
  never pasted into a command line.

## Tests

```bash
node --test "plugins/session-handover/tests/**/*.test.*"
```

The tests use temporary directories and give the spawned hook an isolated `HOME` and `TMPDIR`, so real
markers are never read or deleted.

## License

MIT
