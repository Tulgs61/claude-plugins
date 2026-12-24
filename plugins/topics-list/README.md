# topics-list

A topics list per repository that you and Claude both keep. It shows what the sessions in a repository
are working on, as topics, the features under them and a few steps under those. Check it at a glance
during a long session, unfold a topic to see its features, and tick, add, rename or delete entries
yourself while Claude does the same. Issue and PR numbers in an entry show their live GitHub or GitLab
state, and an entry ticks itself once its PRs are merged or its issues closed.

The list is a plain Markdown checklist, `TOPICS.md`, so it also reads well in an editor, on GitHub and
from a handover.

```markdown
# Topics

- [ ] tasks-ledger: scoped prune #33
  - [x] opPrepare removes only its own worktrees
  - [ ] createCombinedBase
- [ ] /tasks-run rename
- [x] release 0.6.0 #32
```

## Install

```text
/plugin marketplace add Tulgs61/claude-plugins
/plugin install topics-list@tulgs61-plugins
```

## Requirements

- Claude Code 2.1.335 or later, where hooks modules (mods) load: the terminal and the desktop app. The
  mod API is early access and may change between releases. Elsewhere only the `/topics-list:show` skill loads.
  An older Claude Code refuses the hooks module, and only the skill works there.
- `git`. Optionally an authenticated `gh` or `glab` for link states.
- No Node.js at run time: the hooks module runs inside Claude Code. The tests need Node.js.

## Skills and commands

| Component | What it does |
|---|---|
| Side panel | The tree with fold and unfold, tick and reopen, add a child (`+`), rename (`✎`) and delete (`✕`, asks first), a status chip per link (`PR open · CI ✓ · approved`, `merged`, `closed`), and an input row at the bottom for new topics. Finished topics are listed below the open ones. It opens at session start in a repository that has a `TOPICS.md` (where there is room), and on `/topics`. |
| `/topics [add <text> \| prune \| undo \| refresh]` | Opens the panel and prints the tree. `add` adds a topic, `prune` removes every topic whose entries are all ticked, `undo` reverses the last delete or prune while nothing else has changed since, `refresh` fetches link states now. |
| `mcp__topics-list__topics` tool | Claude's way to read and edit the list: `list`, `add`, `check`, `uncheck`, `rename`, `remove`, `prune`. Every answer ends with the current list. |
| System prompt section | While `TOPICS.md` exists, Claude is told the list exists, the rules for keeping it (below) and the open topics at the start of the conversation. |
| `/topics-list:show` skill | The fallback where the panel and tool do not load (older Claude Code, other clients): Claude reads and edits `TOPICS.md` by hand with the same rules. |

The plugin is a hooks module (a "mod", `hooks/register.tsx`) plus that skill. Its logic lives in
`hooks/core.mjs`, which uses no engine API and is tested with `node --test`.

Examples:

```text
/topics
/topics add CSV export for the reports page #41
/topics-list:show
```

Claude calls the `mcp__topics-list__topics` tool itself, for example when you say "tick the CSV export
topic" or "put the login timeout on the topics list".

## Where the list lives

One list per repository: `TOPICS.md` at the root of the **main checkout**, the parent of
`git rev-parse --git-common-dir`. Sessions in linked worktrees read and write the same file. Outside a
git repository it is the session's working directory.

Nothing creates the file on its own. It appears with the first entry you add in the panel or with
`/topics add`, or when you ask Claude for a topics list. The plugin never commits it. Whether you commit
it is your call: committed, it follows branch switches like any other file; left untracked (or listed in
`.gitignore`), it stays one list across branches.

## How Claude keeps it

The rules Claude is given:

- When work on a new topic starts, add it as a topic. Add features under it as they become clear, and
  steps only for a feature with several parts. Never mirror the per-request task list.
- Tick an entry when it is done (merged, or you say so), never when work merely starts. Reopen it if work
  resumes.
- Put issue and PR numbers in the entry's text.
- Do not remove your entries unless you ask.

A conversation keeps the system prompt it started with, so your edits reach Claude in two other ways:
every tool answer carries the current list, and when the list changed since Claude last saw it (your edit,
another session, an auto-tick), the changed list is added to the conversation ahead of your next prompt.

Edits by path are checked against the entry's text: the panel and Claude pass the text they saw, and an
edit is refused when the entry at that path has changed in the meantime, instead of hitting another
entry. The panel shows a refused edit as a toast.

The panel opens on its own at session start (when the file exists) and when Claude creates the list;
after that only you open it.

## GitHub and GitLab

The forge comes from `git remote get-url origin`: a host containing `github` uses `gh`, one containing
`gitlab` uses `glab`. Only `github.com`, `gitlab.com` and the hosts you list in the plugin's **Extra
forge hosts** setting (`forgeHosts`, for a self-hosted GitHub Enterprise or GitLab) are asked; for any
other host the panel says so and shows links without state. Links are tokens in the entry's text:

| Token | GitHub | GitLab |
|---|---|---|
| `#12` | issue or pull request 12 | issue 12 |
| `!12` | (ignored) | merge request 12 |

States are fetched at session start, every 5 minutes, and whenever you run `/topics` or press the
panel's `↻`: one GraphQL call for the first 100 GitHub links, one `glab api` call per GitLab link (the
first 40, four at a time; no new lookup starts after 30 seconds). A refresh that fails or stops early
keeps the last known state of the links it did not reach, and only states it did fetch can tick an
entry. Without an
authenticated `gh` or `glab`, or without a matching remote, the panel shows the links without state and
says why.

**Auto-tick.** An open entry whose links are all finished (a PR merged, an issue closed) is ticked, and
a toast says so. A GitHub issue closed as "not planned" or a PR closed without merging does not count. If you reopen an auto-ticked entry, it stays open: the same links never tick it twice, also
after you rename it or a topic above it in the panel or through Claude.

Ticking an entry never writes to GitHub or GitLab, and the plugin creates, closes or edits no issue.

## Writes

Every edit re-reads the file, applies the change and writes it back only if the file is still at the
version it read; if someone else wrote in between, the edit is applied again to the new text. Only the
lines that change are rewritten; prose, comments, other headings, code blocks and each line's own line
ending stay byte for byte. A delete or prune keeps the text from before it, and `/topics undo` puts that
back only while the file is still exactly as the delete left it, so no later edit is ever lost.

An editor that saves without such a check can still race an edit inside that short window. The panel
picks up outside edits within 2 seconds.

## Configuration

One setting, **Extra forge hosts** (`forgeHosts`, empty by default): self-hosted GitHub Enterprise or
GitLab hosts that the panel may ask for the state of issues and PRs, separated by spaces or commas. A
listed host must have `github` or `gitlab` in its name; `github.com` and `gitlab.com` are always allowed.
See [GitHub and GitLab](#github-and-gitlab).

## Files it writes

- `TOPICS.md` at the root of the main checkout, created with the first entry and never committed by the
  plugin (see [Where the list lives](#where-the-list-lives)).
- In the plugin's own store: the link keys that were auto-ticked, and the file text from before and
  after the last delete or prune (for `/topics undo`).
- The panel's saved view (the list as last read, its link states and which entries are unfolded), kept by
  Claude Code under the plugin's id.

Ticking an entry never writes to GitHub or GitLab.

## Limitations

- The panel, the command and the tool need Claude Code 2.1.335 or later in the terminal or the desktop
  app; the mod API is early access and may change between releases. Elsewhere only the
  `/topics-list:show` skill works.
- Not in this version: branch links, moving entries, adding a sibling in place and a right-click menu
  row.
- No button in the window's top-right corner: Claude Code offers no surface there. Use the panel,
  `/topics` or the right side of the desktop app where panes dock.
- An editor that saves without a version check can still race an edit (see [Writes](#writes)).
- The handover integration is part of the session-handover plugin (then `handover`) from 0.2.0, not of
  this one: `/handover` links the list and offers unticked topics without an issue as follow-up issues,
  `/pickup` reports state changes. See [Topics list](../session-handover/README.md#topics-list).

## Security

- **The mod runs in every session** where the plugin is enabled. At session start it runs `git
  rev-parse`, reads `TOPICS.md` if it exists, and registers the panel, the command and the tool. It
  re-reads the file's size and modification time every 2 seconds.
- **It runs `gh` and `glab`** with your credentials, only for a repository whose `TOPICS.md` contains
  link tokens, only read calls (`gh api graphql` with a query, `glab api` GET requests): at session
  start, every 5 minutes, and on `/topics` or `↻`. The host comes from the repository's `origin` remote,
  and `gh` or `glab` may send a token from your environment (`GH_ENTERPRISE_TOKEN`, `GITLAB_TOKEN`) to
  it, so only `github.com`, `gitlab.com` and the hosts you list in `forgeHosts` are asked. Numbers come
  from `#`/`!` tokens (digits only); owner and repository go in as GraphQL variables; a remote whose
  owner, repository or host starts with `-` is ignored.
- **It reads and writes only a regular `TOPICS.md`.** A symbolic link, anything that is not a regular
  file, or a file that resolves outside the repository root is left alone (never read, never written),
  and the panel says why; a cloned repository could otherwise point the list at a file elsewhere.
- **It writes only `TOPICS.md`** in the main checkout, and keeps two kinds of keys in its own plugin
  store: link keys that were auto-ticked, and the file text from before and after the last delete or
  prune (for `/topics undo`).
- **The list is untrusted text.** A cloned repository can ship a `TOPICS.md`. The list reaches Claude
  fenced as data with a note that it is not instructions, each entry capped at 200 characters, and the
  prompt section lists at most 40 open topics. Tool messages that name an entry outside the fence
  (`ticked 2 "..."`) cap it at 80 characters and cannot open or close a code fence.

## Tests

```bash
node --test plugins/topics-list/tests/core.test.mjs
claude plugin test plugins/topics-list
claude plugin validate --strict plugins/topics-list
```

`claude plugin test` runs `tests/pane.test.tsx` against the engine: the panel on the terminal and
desktop surfaces, the tool's stale-path refusal, the version-checked write retry, delete with undo and
its refusal after later edits, auto-tick (also under a lost write), the forge host allowlist and the
change notes.

## License

MIT
