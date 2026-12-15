# Contributing

Thanks for helping. This repository is a Claude Code plugin marketplace: `.claude-plugin/marketplace.json`
lists the plugins under `plugins/`, and each plugin is versioned and released on its own.

## Development setup

- **Node.js 22 or newer** on `PATH`. Every hook, script and test uses only Node built-ins, except the
  `topics-list` hooks module (TypeScript run by Claude Code itself) and its `*.test.tsx` files.
- **git**.
- **Claude Code**, for `claude plugin validate`, `claude plugin test` and for trying a plugin out (2.1.335
  or later for `topics-list`).

There is no `package.json` and nothing to install: no `npm install`, no build step.

Try a plugin from your clone by adding the clone as a marketplace inside Claude Code:

```text
/plugin marketplace add /path/to/clone
/plugin install session-handover@tulgs61-plugins
```

## Checks

Run both before you open a pull request:

```bash
node scripts/verify.mjs
claude plugin validate --strict .
claude plugin test plugins/topics-list
```

`scripts/verify.mjs` (also run by `.claude/verify.cmd`) does a leak scan, checks every JSON file and the
syntax of every JavaScript file, and runs all `*.test.js`, `*.test.mjs` and `*.test.cjs` files with
`node --test`. It exits 0 when the repository is clean and prints every problem it finds otherwise.
`node scripts/verify.mjs --only <dir>` runs only the tests under `<dir>`; the other checks still cover
every file. When a Claude Code CLI 2.1.335 or later is found (`claude` on `PATH`, else the newest CLI
bundled with the desktop app on macOS), it also runs what CI's "validate plugins" job runs:
`claude plugin validate --strict` for the marketplace and every plugin, and `claude plugin test` for a
plugin with a hooks module (its `*.test.tsx` files). Without such a CLI it says so and skips them;
`--no-validate` skips them on purpose. Run it before every push, so CI is not the first place a check runs.

### Optional leak patterns

The leak scan has no built-in patterns. To catch strings that must never be committed (names, hosts,
paths, tokens of your own), put them in `.claude/private/leaks.txt`. The file is ignored by git and
never leaves your machine. Format, one pattern per line:

```text
# comments and blank lines are ignored
/Exact Case Name/        regex literal form: /source/flags (the g and y flags are dropped)
internal-host-\d+        bare source: compiled as a case-insensitive regex
```

A task worktree uses the main checkout's file unless it has its own. Without the file the leak scan is
skipped with a notice and the other checks still run. Findings name the pattern by its line number in
`leaks.txt`, never by its text.

Workflow actions are pinned to full commit SHAs, with the release tag as a trailing comment, and
Dependabot proposes updates to both. The actionlint download script in `ci.yml` is fetched by commit
inside a `run:` step, which Dependabot does not see, so that pin and its version argument are updated
by hand.

## Pull requests

- One concern per pull request.
- Add or update tests under the plugin's `tests/` (or `tests/` at the root for marketplace checks).
  Name a test file `<area>-<topic>.test.<ext>`: the area is the part of the plugin it covers
  (`fresh-marker`, `hooks-verify-gate`, `tasks-git`, `prose` for skill text), the topic says what it checks
  (`tasks-git-lock-race.test.mjs`). No revision or round numbers in file names; when a new file would
  take an existing name, pick a more specific topic.
- Update the plugin's `README.md` when behaviour changes.
- Add the change to the plugin's section in `CHANGELOG.md` when it will ship in a release.

## The `docs/` folder

`docs/plans/` and `docs/specs/` hold dated design records (`YYYY-MM-DD-<topic>.md`): the plan or design
a change was built from, kept for history. They are not user documentation and may describe behaviour
that has changed since; each plugin's `README.md` is the reference for how it works today.

## Release process

Each plugin has its own version, following [Semantic Versioning](https://semver.org/): a patch for
fixes, a minor version for new backward-compatible features, a major version for breaking changes.

1. Bump `version` in the plugin's `plugins/<name>/.claude-plugin/plugin.json` **and** in its entry in
   `.claude-plugin/marketplace.json`, to the same value. The tests fail when the two differ or when a
   version is not strict semver.
2. Add a `### [<version>] - YYYY-MM-DD` entry under the plugin's `## <name>` section in `CHANGELOG.md`
   ([Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format). The tests fail when the entry for
   the current version is missing.
3. Merge to `main`.

On every push to `main`, the [release workflow](.github/workflows/release.yml) checks each marketplace
entry. When the tag `<name>--v<version>` (the same convention as `claude plugin tag`) does not exist
yet, it creates that annotated tag, pushes it and publishes a GitHub release titled `<name> <version>`
whose notes are the plugin's CHANGELOG entry for that version. Versions that already have a tag are
skipped, so a merge that changes no version releases nothing. The workflow can also be started by hand
(`workflow_dispatch`).

Do not create release tags or GitHub releases by hand.

Installed users only receive an update when the plugin's `version` changes. A change merged without a
version bump stays invisible to them until the next release.
