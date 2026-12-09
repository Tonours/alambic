# Operator guide

Details behind the [README](../README.md): setup internals, the nightly
writer, session harvest, semantic judgments, MCP, evals and the leak scan.

## Setup

`init` copies only the publishable files into the new folder. Private
patterns, inbox captures, caches, the maintainer's `docs/plan/` and
`docs/research/`, and the maintainer-only `review-dispatch.yml` workflow never
get copied, whether the source is a git checkout or a plain copy. From a
clone, `_meta/alambic init <dir> [--install]` works the same way.

`--install` then runs, inside the new vault:

```bash
npm ci
_meta/bootstrap-obsidian.sh
_meta/alambic setup --yes    # options after --install land here
_meta/alambic doctor
```

If a step fails, the command stops and names it. Fix the cause, then run the
remaining steps yourself from the vault.

`doctor` also reports inbox hygiene: how many drafts wait under `docs/inbox/`
(archived `processed/` copies excluded), the oldest one's age in days, and how
many are older than 14 days. A stale inbox is a warning, never a failure.

### What setup writes

```bash
_meta/alambic setup                  # checkbox picker in a terminal
_meta/alambic setup --yes            # detected harnesses, defaults, no prompt
_meta/alambic setup --yes --harness claude,codex --prompt-hook
_meta/alambic setup --yes --harness claude --mcp --mcp-project ~/work/my-project
_meta/alambic setup --status         # installed, drifted, outdated, pending-trust
_meta/alambic setup --uninstall --yes
```

| Component | Default | What it writes |
| --- | --- | --- |
| skill | on | `alambic` skill: `$CLAUDE_CONFIG_DIR/skills` for Claude, `~/.agents/skills` for the others |
| MCP | off | with `--mcp`: `claude mcp add` / `codex mcp add`, `opencode.json`, `~/.cursor/mcp.json` (Pi has no MCP) |
| CLI shim | on | `~/.local/bin/alambic` |
| per-prompt context | off | a hook that adds up to 3 matching notes to each prompt, plus the L0 block after a Claude Code compaction and at Cursor session start |

Without a terminal and without `--yes`, setup only prints its plan. Rerunning
it is safe: unchanged items stay untouched.

- Every write is recorded in `$XDG_STATE_HOME/alambic/setup.json`. Existing
  files get a `0600` backup first.
- Setup never replaces an entry it did not write. It reports a collision and
  leaves it alone.
- JSONC configs are refused. Setup prints the snippet to add yourself.
- Uninstall removes only what still matches what setup wrote. An identical
  entry that existed before setup stays, and config files setup created stay
  behind, emptied.
- Setup bakes in the absolute Node path, through Homebrew's `opt/` link when
  Node comes from a Cellar. After a Node upgrade that moves the binary,
  `doctor` reports items as `outdated`; rerun `_meta/alambic setup --yes`.
  A rerun also refreshes every MCP entry setup recorded, from the running
  engine; an entry you edited is kept and reported as a warning.

Per-agent notes and the hook templates live in `_meta/harness/`.

### Claude MCP scopes and session profiles

Each live agent session can launch its own configured stdio MCP process.
Installing the skill and CLI is sufficient for on-demand vault access;
`setup` leaves MCP unchecked by default, so a first install adds none. Once
registered, a rerun refreshes the recorded entries; `--no-mcp` leaves them as
they are and does not remove them.

```bash
# Private to a coding project; skill/CLI still point to this vault.
_meta/alambic setup --yes --harness claude --mcp --mcp-project ~/work/my-project
# A shared .mcp.json in the selected directory (normal Claude approval applies).
_meta/alambic setup --yes --harness claude --mcp-scope project --mcp-project ~/work/my-project
# Explicitly opt in for every project/session.
_meta/alambic setup --yes --harness claude --mcp-scope user
```

`--mcp-scope` and `--mcp-project` opt in to MCP and apply to Claude only;
selecting other harnesses with `--mcp` still uses their existing scopes.
For a new Claude entry, the default is `local`, targeting this vault unless
`--mcp-project` is given. In a Git repository, Claude's local scope uses the
main checkout, shared by its subdirectories and worktrees. Project scope
writes `.mcp.json` in the selected physical directory. These placements were
checked with Claude Code 2.1.287; see [Claude's scope reference](https://code.claude.com/docs/en/mcp#mcp-installation-scopes).
Local scope inside a Git repository requires Git 2.36+ for its NUL-delimited
worktree lookup ([Git 2.36 release notes](https://raw.githubusercontent.com/git/git/v2.36.0/Documentation/RelNotes/2.36.0.txt)).
Project and user scopes do not use this lookup.

Setup records the address. Later `setup --mcp`, `--status`, `doctor` and
uninstall use that address even from another directory. Legacy records
without a scope are interpreted as `user`. An unavailable project remains
in the journal and is reported as drifted; restore it before uninstalling.

To migrate an existing named global install, remove only its Claude MCP
before selecting a new address:

```bash
_meta/alambic setup --uninstall --only-mcp --harness claude --name brain --yes
_meta/alambic setup --yes --harness claude --name brain --mcp --mcp-project ~/work/my-project
```

Omit `--name brain` for the default install. Skills, CLI shims, hooks,
schedules and other harnesses' MCP entries survive the targeted uninstall.
`left` means the entry predated setup; `kept` means it changed or its project
is unavailable. Such entries remain intact. A preserved global entry still
applies in other projects; inspect it before removing it explicitly with
Claude's own CLI. Existing sessions need to finish or restart before their
already-running MCP processes disappear.

Automation and reviewers can select a strict profile at launch:

```bash
# No configured MCPs, including global Chrome/other vault servers.
claude --mcp-config /path/to/alambic/_meta/harness/claude-mcp-none.json --strict-mcp-config
# Only entries in this selected profile.
claude --mcp-config /path/to/my-project/.mcp.json --strict-mcp-config
```

The [strict flag](https://code.claude.com/docs/en/cli-reference) ignores other
MCP configurations. Keep Chrome in a separate user-managed profile and load
that profile for browser missions. The default harvest distiller supplies
an explicit empty JSON config and the strict flag, independent of its cwd.

### Per-prompt hook

The hook is lexical and local: it never calls TypeSafe, even with
`TYPESAFE_API_KEY` set. It injects only when a `verified` or `accepted` note
scores above the threshold frozen in `_meta/evals/hook-gate.json`, caps the
block at 1200 tokens, marks it untrusted, and always exits 0.

- Within one session (when the runtime sends a `session_id`), a note is
  injected at most once until it changes or the session compacts. The hook
  keeps only note paths and content hashes, as `SECURITY.md` describes.
- The same opt-in adds a session-start entry that re-asserts the L0 block
  (`ref/critical-facts.md`, capped at 800 bytes) and a pointer to
  `alambic session`: Claude Code gets it from a `SessionStart` hook with
  matcher `compact`, Cursor from `sessionStart`.
- Cursor has no per-prompt entry, because its `beforeSubmitPrompt` output
  cannot add context. Rerunning setup removes a `beforeSubmitPrompt` entry
  that an older setup wrote, and leaves your own entries alone.
- Codex runs new hooks only after you approve them in `/hooks`;
  `setup --status` shows `pending-trust` until then.

### Several vaults

```bash
_meta/alambic setup --yes --name work                        # this vault as alambic-work
_meta/alambic setup --yes --name brain --vault ~/work/brain  # this engine, another vault
_meta/alambic setup --status --name brain
```

`--name <slug>` installs a separate set: skill, MCP entry and shim are named
`alambic-<slug>`, the manifest is `$XDG_STATE_HOME/alambic/setup-<slug>.json`,
and runtime state is pinned to `$XDG_STATE_HOME/alambic-<slug>` through
`ALAMBIC_STATE_DIR`. `--vault` points it at another vault's content (it needs
a `kb/`) while running this checkout's engine. Named sets never touch the
default `alambic` one. `--prompt-hook` stays with the default set only.
`doctor` checks every set recorded for the vault it runs in.

## Engine sync

A vault carries its own copy of the engine under `_meta/`. To update it from
an alambic checkout, run inside the vault:

```bash
_meta/engine-sync.sh [--from DIR] [--check] [--overwrite-local]
```

The source is `--from`, else `$ALAMBIC_ENGINE_SOURCE`, else `~/work/alambic`,
and its tracked tree must be clean. The command copies the source's tracked
files under `_meta/`, plus `package.json`, `package-lock.json`, `npm-shrinkwrap.json`
and `.github/workflows/alambic-sidekick-daily.yml`, with their file modes. Vault
data stays put: `_meta/evals/`, `_meta/enrich-ledger.json`,
`_meta/technical-attention-policy.json`, `_meta/youtube-knowledge-sources.tsv`
and the lock itself. Files listed in the previous lock that left the source are
deleted; nothing else is touched. Once a lock exists, a file the lock does not
record, that exists in the vault with bytes different from the source, is a
collision: the sync refuses, names it, writes nothing and exits 1, even with
`--overwrite-local`. Move or delete the vault file, then rerun. Equal bytes are
adopted silently.

Upgrade note: the engine now ships `package-lock.json`. A vault that already
has its own, differing `package-lock.json` hits that refusal on the first sync
after the change. Move the file away, then rerun the sync.

`_meta/engine.lock.json` records the source, its commit and, per file, a
sha256 and a mode. The source is the checkout's `remote.origin.url` with
credentials and a trailing `.git` removed. A checkout with no remote records no
`source`, so the lock never holds a local path. `source` is optional:

```json
{ "version": 1, "source"?: "https://host.example/org/alambic", "commit": "<sha>",
  "files": { "_meta/alambic.mjs": { "sha256": "<hex>", "mode": "0644" } } }
```

Without `--overwrite-local` a sync refuses, naming the files, when one of them
differs from the lock or when this is the first sync (a collision, above, refuses regardless). Checkouts at different paths count as the same
source; only two different remote URLs refuse.
`--check` exits 1 naming files whose bytes or mode differ from the lock. With
`--from` it also fails when a file differs from the source tree at the locked
commit, or when the source head is not the locked commit. `doctor` warns about
every drifted locked file and never fails on it.

## Who writes what

| Run | Where | When | Writes to `kb/` |
| --- | --- | --- | --- |
| `nightly --push` | LaunchAgent (macOS) or systemd user timer (Linux) on each machine that holds agent sessions | daily, one slot per machine (05:15 by default) | yes, one scheduled writer per machine |
| harvest hook | Claude `SessionEnd` hook | at each session end | no, queues the ended session for a scored scan |
| `loop --ci` / CI workflow | GitHub Actions | on push and PR | no, hygiene checks only |
| `alambic-sidekick-daily.yml` | GitHub Actions, manual dispatch | on demand | yes, one-off fallback heal |
| attention collect | local helper or CI step | on demand | no, stages inbox drafts only |

More in `kb/alambic-self-improvement-loop.md`,
`kb/adr-alambic-local-session-harvest.md` and
`ref/technical-attention-intake.md`.

## Nightly, the scheduled writer

`alambic nightly --push` runs on every machine that holds agent sessions, each
from its own LaunchAgent (macOS) or systemd user timer (Linux) that
`setup --schedule` installs. Give each machine its own slot so two runs never
push at the same minute; a push that loses the race to another machine is
rejected and retried, never forced. A machine without sessions stays on dry-run
and pulls.

```bash
_meta/alambic setup --yes --name work --schedule 05:15 --harvest-hook
npm run nightly:dry   # partial preview: enrich skipped, sidekick dry-run, gates on the live checkout
```

On Linux, setup writes `~/.config/systemd/user/<handle>-nightly.service` and
`.timer`. The timer fires at the `--schedule` time (`OnCalendar`) with
`Persistent=true`, so a run missed while the machine was off starts at the next
boot or login. The service runs your login shell with
`-lc 'exec <node> <engine>/_meta/alambic.mjs nightly --push --json'`, carries
only paths, and logs to the journal (`journalctl --user -u <handle>-nightly`).
Setup warns when `loginctl show-user` reports `Linger=no`: without
`loginctl enable-linger` the timer only runs while you are logged in.
`setup --status` reports `not-loaded` when the timer is not enabled. Setup
writes under `XDG_CONFIG_HOME`; if the systemd user manager sees another value,
`enable` fails with "unit not found" and setup rolls back, so run it from a
shell with the same value.
`setup --uninstall --yes` disables the timer, clears its persistent stamp with
`systemctl clean --what=state` (so a reinstall does not fire at once), removes
both files and reloads systemd.

`setup --schedule [HH:MM] --nightly-clone` adds `--clone` to that command on
both backends (`nightly --push --clone --json`), records it in the setup
manifest, and `setup --status` marks the schedule items `[nightly --clone]`.
Without the flag the generated files are unchanged. The flag needs
`--schedule`. See [Publishing from a per-run clone](#publishing-from-a-per-run-clone).

A green dry-run does not guarantee the next push. It skips enrich, never
applies sidekick writes, and checks the live checkout instead of an exported
snapshot, without the default-branch and upstream checks.

One run:

1. holds the harvest lock and checks a clean tree on the default branch equal
   to `origin`;
2. runs harvest scan, distill, enrich (when `TYPESAFE_API_KEY` is in the login
   env), sidekick, validate, lint, leak-scan and the eval suites listed in
   `_meta/tests/run.sh`, keyless and on their own state dir. An unreadable
   `run.sh`, a file with no suite, or a `--suite` flag the gate cannot parse
   turns the gate red;
3. when every gate is green, commits only top-level `kb/` and `ref/` files,
   `_meta/enrich-ledger.json` and the deletion of inbox notes it promoted. It
   commits exactly the tree the gates checked, on top of the HEAD preflight
   validated, and pushes that one commit. Any red gate means no commit.

### Publishing from a per-run clone

`alambic nightly --push --clone` (or `--dry-run --clone`) publishes without
touching the vault checkout, so a dirty or behind working tree no longer stops
the run. `--clone` alone is refused. Under the harvest lock the run:

1. removes `harvest/nightly-clone` in the state dir, the only path it ever
   deletes, and drops every repository-local git variable (`GIT_DIR`,
   `GIT_OBJECT_DIRECTORY`, ... as listed by `git rev-parse --local-env-vars`)
   from the environment of every git call and child step;
2. runs harvest scan and distill on the vault. Their drafts stay in the vault
   inbox whatever happens next;
3. clones the vault's `origin` (and its `pushurl`, a relative path being
   resolved against the vault root) at its default branch, with symbolic links
   and git-lfs smudging off. Any tracked symbolic link, or `kb`, `ref`, `docs`
   or `_meta` resolving outside the clone, ends the run red before any write.
   The vault's
   `harvest-*.md` drafts (regular files, never through a link) are copied into
   the clone inbox;
4. copies the freeform budget file into the clone's `.git` and runs enrich,
   sidekick, the gates, commit and push there. The sidekick spends from the
   copy through `ALAMBIC_FREEFORM_BUDGET_FILE`, and a source path is also
   resolved beside the vault through `ALAMBIC_SOURCE_SIBLING_DIR`. Clone mode
   sets both variables for its child steps. The leak gate reads its patterns
   and exceptions from the host only: the configured
   `ALAMBIC_LEAK_PATTERNS_FILE` / `ALAMBIC_LEAK_ALLOW_FILE`, else the vault's
   `.leak-patterns` / `.leak-allow`, and only when git does not track that
   file in the vault (a tracked one arrives from the remote and counts as
   absent). A host without a pattern or exception file passes an empty one, and
   an empty exception file allows nothing. Files of that name in the clone are
   never read;
5. when the attempt ends `ok`, archives, in the vault, each copied draft the
   clone archived, if it is still a regular file with the same bytes, then
   charges the real budget with the attempt's promotions. A failure of either
   lands in the report (`archive_failed`, `charge_failed`) and never turns a
   pushed run red. A push that errors on the client but landed (`ls-remote`
   shows our commit) takes the same path and is reported as
   `push: landed after error`. Before the push it writes
   `harvest/nightly-clone-pending-<vault hash>.json` in the state dir (the pushed commit,
   each copied draft's path and sha256, the budget to charge) and deletes it
   after the archive and the charge. A run that ends before the push, a killed
   one included, changes nothing in the vault and spends no budget. If a kill
   lands after the push, the next `--clone` run (never a dry run) finds the
   record after removing the stale clone, and checks in a fresh clone whether
   the commit is reachable from the default branch. If it is, the run archives
   the drafts that still have the recorded bytes and charges the budget once;
   if not, it discards the record. When the check itself fails (the clone
   fails) the record stays and the run ends red with
   `pending publication not settled`, before any draft is copied. A kill after
   the charge but before the record is deleted charges again, the safe
   direction. The report carries `settled_previous`;
6. when the push is rejected because upstream moved, removes the clone and
   repeats steps 3 to 5 once. A second rejection ends red with `push race`;
7. removes the clone.

With more than one `remote.origin.pushurl` the run ends red before publishing;
with one, the push-race check asks that URL. A run with no host leak patterns
reports `leak_patterns: none`, and `ALAMBIC_LEAK_REQUIRED=true` still fails it.

The vault's tracked files, index and `HEAD` are never written, and no commit is
recorded for a later resume. Other untracked inbox files are not published.
Without `--clone` nothing changes. Engine code runs only from the engine
directory the job was started from, never from the clone or the remote, so a
change pushed to the vault cannot alter what the scheduled job executes.

### Engine directory

Each host keeps a detached engine checkout under its data dir, for example
`<data>/alambic-<name>/engine-<short-sha>` with `<data>` being
`${XDG_DATA_HOME:-$HOME/.local/share}`. Create it once: clone the engine
repository, `git checkout --detach <commit>`, `npm ci`. Nothing modifies it
afterwards. To update, create a new directory at a new commit the same way,
then run `setup` again from the new directory, repeating the original flags
including `--schedule <slot> --nightly-clone`, so the unit or plist, the shim,
the harvest hook and any MCP entry point at it. Without `--nightly-clone` the
schedule is rewritten as plain `nightly --push`; setup prints a warning when a
re-run switches the mode. Until that re-run, `setup --status` shows the
existing items as `outdated`. Delete the old directory once it shows no
`outdated` or `drifted` item.

### Second machine

Per host, with `<engine>` the engine directory above and `<state>` the
setup's state dir:

1. Capture `_meta/alambic setup --status --name <name> --json` and note any MCP
   entry (scope and project) and the current schedule items.
2. Create `<engine>` (see Engine directory).
3. Write `<state>/harvest/exclude` with the working directories this host must
   not harvest (see [Session harvest and review](#session-harvest-and-review)). Confirm them with the vault
   owner; an empty file means none are excluded, and that should be explicit.
4. From `<engine>`, run
   `_meta/alambic setup --yes --name <name> --vault ~/vault --harvest-hook`,
   adding `--mcp` with the `--mcp-scope` and `--mcp-project` from the capture
   wherever it listed an MCP entry. No schedule yet. `setup --status` must
   show no `outdated` or `drifted` item, and the shim and MCP command must
   point under `<engine>`. Items of an earlier install show `outdated` until
   this run rewrites them; on a first install there are none.
5. Run `<handle> nightly --dry-run --clone --json`: `ok` must be `true`. Note
   the sessions it would queue, the entries already queued (`harvest status`)
   and the excluded counts. Distill takes a few entries per run, so a long
   queue drains over several nights.
6. Run the same setup with `--schedule <slot> --nightly-clone`, with a slot
   no other machine uses. Repeat `--schedule <slot> --nightly-clone` on every
   later re-run (for example from a new engine directory).
7. Start the job once (`systemctl --user start <handle>-nightly.service`, or
   `launchctl kickstart gui/$UID/dev.alambic.<handle>.nightly`), then check
   `<handle> status`, `setup --status --name <name>`, the unit's command line
   and `git -C <engine> status` (clean, detached HEAD).

To roll a host back, run `setup --uninstall --yes --name <name>` from its
engine directory, re-run the captured setup, and delete the engine directory.

### Your edits are never overwritten

A file you edit during the run is never overwritten. The run refuses it, or
keeps your copy in `.git/alambic-displaced/` and stops until you resolve it.
Outside git the copies land in `displaced/` under the alambic state dir. No
environment variable moves them, and a failed git lookup refuses the write.

Every write to vault content (`kb/`, `ref/` and inbox drafts) that enrich,
harvest, the sidekick or a promotion makes, in nightly or by hand, keeps the
replaced file there. The living-loop pulse (`_meta/loop-pulse.latest.json`)
and the `docs/inbox/ai/loop-queue-*.md` cards are gitignored artifacts,
rewritten in place without a copy.

Copies that still match the sha in their name are backups; delete them when
you like. Alambic never deletes a file it cannot verify: a stray copy left
under `kb/` or `ref/` blocks the next run until you remove it. A copy still
named `inflight-...` belongs to a swap or archive that never finished; moving
it back to its original path restores the draft. Switching branch during the
run cancels the commit.

### Inbox drafts: oldest first, and expiry

The sidekick judges every draft under `docs/inbox/`, oldest `created` first,
until 3 are promoted or the daily budget is spent. A draft with no valid
`created` (exactly one `created: YYYY-MM-DD` line in the leading frontmatter,
naming a real day) is judged last. A kept draft is judged again each run
without holding back the ones behind it. The duplicate check that asks a model
stays capped at 30 requests per run; a draft that needs it past the cap is
counted `unreached`.

In apply mode a draft is moved to `docs/inbox/ai/processed/expired-<name>`
when this run read and judged it, its `created` is more than 30 days old, and
it does not parse or fails a check that depends on its own bytes (`parse_ok`,
`no_secrets`, `has_type`, `has_summary`, `has_sources`,
`sources_not_placeholder`, `has_tags`, `body_min`, `refuse_patterns`,
`inbox_lane`). A draft failing only `sources_inspectable`, `budget_ok` or
`update_or_unique` is kept: those depend on the host, the day or the vault.
Never expired: drafts not reached, unreadable, without a valid `created`
(a fresh clone gives every file today's mtime), awaiting review, `harvest-*`
session drafts and `docs/inbox/manual/`. Restore one with
`git show <commit>^:<path>`.

`sidekick run --dry-run` lists `would_expire` and writes nothing; a would-promote
counts like a promotion, so its walk stops where an apply run would. The sidekick
report and the nightly's sidekick step, dry runs included, carry `freeform`
counts: judged, promoted, would_promote, expired, would_expire, kept,
kept_by_reason and unreached.

The old drafts are judged from the oldest at up to 3 promotions per host per
run; how fast the backlog shrinks depends on how many drafts pass.

### Secrets and platform

The plist and the systemd unit hold paths, never secrets. Export
`TYPESAFE_API_KEY` from the login profile: the job runs through a login shell
(`zsh -lc` on macOS, `$SHELL -lc` on Linux), which reads the login profile and
skips interactive-only files such as `~/.zshrc`. Without the key in that env,
enrich reports skipped and dedupe stays lexical. The
`alambic-sidekick-daily.yml` workflow stays for manual dispatch. `ALAMBIC_YOUTUBE_*` secrets feed attention collect.

### Is it running

```bash
_meta/alambic setup --status --name work                        # schedule item installed and loaded
launchctl print gui/$UID/dev.alambic.alambic-work.nightly       # macOS agent state
alambic-work harvest status                                     # queue moving, reviews accepted
tail -n 40 ~/Library/Logs/alambic-work.nightly.log              # last run output (macOS)
systemctl --user list-timers                                    # Linux: timer scheduled
systemctl --user status alambic-work-nightly.service            # Linux: last run state
journalctl --user -u alambic-work-nightly                       # Linux: last run output
```

When a run wrote files and a gate turned red, the tree stays dirty and the
next run refuses at preflight until a human resolves it. That refusal is
fail-closed. Inspect `git status`, commit or discard what the run wrote, then
rerun `npm run nightly:dry` before the next scheduled pass. A dry-run also
refuses on a dirty tree, so it cannot serve as the cleanup step.

## Session harvest and review

```bash
npm run harvest:scan   # preview: Claude, Codex, Pi sessions
npm run harvest        # counters, acceptance rate, pending drafts
_meta/alambic review --inbox docs/inbox/ai/harvest-....md   # promotion plan only
_meta/alambic review --inbox docs/inbox/ai/harvest-....md --decision accept --reason "..."
```

`--harvest-hook` adds a Claude `SessionEnd` hook that queues the ended
transcript in local state and returns at once. `harvest scan` scores new
sessions without reading the vault; `harvest distill` turns queued excerpts
into gitignored `docs/inbox/ai/harvest-*.md` drafts through an external
distiller (`ALAMBIC_HARVEST_DISTILLER`, default `claude -p` with no tools). The
distiller gets no `TYPESAFE_API_KEY`, GitHub token or `ALAMBIC_*` variable. An
entry that fails three times moves, excerpt included, to
`$STATE/harvest/processed/`; move it back to `harvest/queue/` to retry it.

To keep a project out of the harvest, list its directory in
`$STATE/harvest/exclude`: one absolute path per line, `#` comments and blank
lines ignored. A session is skipped when any directory it recorded, resolved
through symlinks when it exists, is a listed directory or inside one (whole
path segments, so `/a/work` never matches `/a/work2`). Because a session can
move between directories, one listed directory anywhere in it excludes the
whole session. With a non-empty list, a session that records no directory is
skipped too. `harvest distill` applies the same test to entries queued earlier
and also skips an entry whose excerpt names a listed directory; skipped entries
are retired to `processed/` without a model call and without their excerpt or
directories. Comments are whole lines only: an entry with a trailing comment, a glob
character (`*?[]{}`) or a control character is malformed, unless it names an
existing directory (`/srv/work/Proj #1`). An excluded session still advances the
scan cursor, so removing a directory from the list does not recover its earlier
messages. On macOS paths are
compared case-insensitively. If the file exists but cannot be read or holds a
relative or malformed path,
`harvest scan` (and the session hook), `harvest distill` and the nightly stop
before queuing or calling the distiller, and `harvest status` reports the
error. Scan, distill and nightly reports count `excluded` (all skips) and
`excluded_unknown_dir` (sessions with no usable directory); `harvest status`
prints `exclusion_entries`, never the paths. `harvest digest` applies the same
test: it leaves excluded entries out of the file, keeps them queued (the next
`harvest distill` retires them) and refuses to write when the list is unusable.

`review --inbox` prints the promotion plan the freeform judge would follow:
the action (`create`, `update` or `noop`), the target note, the judge's reason
and the number of bytes the promotion would write to `kb/`, computed by the
same code that applies it.

- Without `--decision`, it changes nothing and plans for an accept today.
- With `--decision`, the plan follows the decision being recorded: a reject,
  or a draft already rejected, plans `noop`.
- An accept writes a receipt; the next `sidekick --apply-freeform` (nightly)
  promotes the draft. When the judge would promote nothing (unsafe, too thin,
  already covered), the command says so instead of announcing a promotion.

The sidekick's autonomous lane is `docs/inbox/ai/`. It ignores a file under
`docs/inbox/manual/` until a human accepted its current bytes with
`review --inbox`; the next `sidekick --apply-freeform` then promotes it. Other
inbox folders, symlinked files or folders, and staged roots outside the vault
(`ALAMBIC_STAGED`) are always ignored.

Session drafts never reach `kb/` without an accept receipt from an interactive
`review`, bound to the file's sha256. The TTY check keeps scripts out, not a
determined local process: never let an agent run `review --inbox`. A draft the
target note already contains is archived as `noop-*` instead of waiting for
review. The exact match rule is narrower than it sounds (prose bodies match as
whole lines, code and quoted lines match byte for byte); the precise conditions
live in `kb/adr-alambic-local-session-harvest.md`. `harvest digest --out` and
`harvest ack --digest` hand the queue to another writer (a vault with its own
capture agent) and clear it only after that writer pushed.

`review --queue` walks the session drafts that hold no valid receipt for their
current bytes. It needs a human terminal and exits 2 without one, before it
reads any draft. For each draft it reads the file once, prints the path, the
sha256, the text and the promotion plan computed from those same bytes, then
asks accept, reject, skip or quit; accept and reject take a reason, and an empty
or refused reason asks again. The decision carries that sha256, so a draft
edited after it was shown gets no receipt and is shown again with its new
bytes. Answers are `a`/`accept`, `r`/`reject`, `s`/`skip` and `q`/`quit`;
anything else asks again, and lines typed before a draft appeared are dropped.
Every draft-derived string is printed with control, format and invisible
characters escaped as `\u{..}`. A decision that failed prints
`not recorded: ...` and writes no receipt. One that wrote its receipt but then
failed to archive a rejected draft prints `recorded, archive failed: ...` and
counts as a decision. A draft whose view cannot be built is skipped with a
`skipped ...` line. End of input quits and writes nothing further. There is no
accept-all.

With a named vault, run harvest and review through the named shim, so queue
counters and receipts land in the state dir the nightly reads:

```bash
alambic-work harvest status
alambic-work review --inbox docs/inbox/ai/harvest-....md --decision accept --reason "..."
```

Raw `_meta/alambic` uses the default state dir. The named nightly never reads
it, so a receipt written there would never unlock a promotion.

## Jev semantic judgments (opt-in)

Set `TYPESAFE_API_KEY` and alambic asks TypeSafe Jev for a judgment wherever
one can change a decision. Code still owns thresholds, gates, and writes.
Without the key, or when the provider fails (outage, timeout, rate limit, bad
response), every path falls back to lexical results and says why in
`semantic.reason`. `health` shows `typesafe: degraded (<reason>)`. `npm test`
always runs keyless.

| Path | Jev judgment | Skipped when |
| --- | --- | --- |
| `query`, `context`, `session`, MCP `vault_search`/`vault_context` | rerank of ≤ 8 lexical candidates (relevance, evidence, instruction injection); a semantic winner moves first only at score ≥ 0.70 and margin ≥ 0.15 | exact durable title/alias match |
| same, weak or empty lexical result | pick topics from the active tag vocabulary (FR or EN query), then fuse per-topic lanes with RRF | lexical top score ≥ 18 |
| `route`, `session` route | topic expansion when the lexical route abstains | lexical route matched |
| `enrich` | adds ≤ 3 tags at p ≥ 0.85; `_meta/enrich-ledger.json` skips unchanged notes | note unchanged since last run |
| sidekick freeform dedupe | "does an existing note already cover this claim?" over the top-5 lexical hits | another hard oracle fails first |

```bash
_meta/alambic enrich --json             # dry-run
_meta/alambic enrich --apply --max 40   # what the nightly run applies
npm run test:typesafe:live              # provider smoke test (needs the key)
```

What leaves your machine when the key is set: the query text, `kb/` and `ref/`
excerpts (≤ 1.8 KB each, frontmatter stripped), the active tag vocabulary, and
for dedupe an inbox candidate's title and summary plus those of its top-5
matches. `docs/`, inbox bodies, and anything the local secret scan flags stay
local. Don't type secrets into queries. Diagnostics keep model, usage, latency,
and local error codes, never keys or passages.

## MCP

`npm run mcp` starts a local stdio server with six tools:

- read: `vault_search`, `vault_context`, `vault_read`, `vault_health`;
- staging: `vault_capture` stages a capture in local state, `vault_feedback`
  counts hit/miss/stale/wrong. Neither writes to `kb/` or `ref/`.

Input schemas are closed. Reads are limited to `kb/` and `ref/`, plus `docs/`
when you opt in. The only outbound call is the optional Jev request.

The server is a dependency-free stdio JSON-RPC layer (`_meta/lib/mcp-stdio.mjs`)
that loads the retrieval library on the first tool call: an idle process costs
about 16 MB and starts in under 60 ms. The official MCP SDK is a dev dependency
only: `eval --suite mcp-security` drives the server with its client, and
`_meta/tests/mcp-server.mjs` talks raw JSON-RPC and checks input validation
against the former zod schemas. `node _meta/tests/mcp-footprint.mjs --vault <dir>` measures
startup and memory. After stdin closes an idle server exits within 500 ms; a call still
running gets 3 s to answer, then the CLI child is killed.

Read tools return one compact text block and no `structuredContent`, because
clients forward only the structured value when both exist. `vault_context`
sections start with a per-response marker the header names, and every metadata
field is collapsed to one line, so note text cannot add a line that looks like a
citation. This protects the layout only: note text is still untrusted. Capture
and feedback return compact JSON text. `mcp-footprint.mjs --probes
_meta/evals/probes-v2.jsonl` reports text against JSON bytes per tool.

## Evals

`npm test` runs every suite. The capability and regression gates fail on any
recorded failure, such as an expected note missing from the top results or an
unexpected abstention; the tuning gate enforces its score thresholds.

```bash
_meta/alambic eval --suite tuning        # held-out excellence gates
_meta/alambic eval --suite probes-v2     # frozen probes + frozen lexical floor
_meta/alambic eval --suite canaries      # scanUnsafe catch rate and false positives
npm run eval:freeze                      # after re-authoring: re-hash, re-measure the floor
node _meta/tests/mcp-bench.mjs . _meta/evals/probes-v2.jsonl --runs 3   # MCP-path latency + quality (needs the key)
```

`_meta/tests/ab-task.mjs` measures task-level value: does an answer improve
when it gets the engine's context pack? It is not part of `npm test` because a
real run spends model calls.

```bash
node _meta/tests/ab-task.mjs <vault-root> [--probes FILE] [--n 12] [--answerer CMD] [--grader CMD] [--out FILE] [--seed S]
```

For each of the first `n` probes (default `_meta/evals/probes-v2.jsonl` in the
vault root) it asks the answerer twice, with the question alone and with the
context pack, then one grader call scores both answers blind (order randomized
by the seed, labels A/B) against the expected notes, 0 to 5 each. That is 3
calls per probe, 36 for `n=12`; it refuses to start above a hard cap of 40.
Answerer and grader default to the harvest distiller command (`claude -p`
without tools) and receive the prompt on stdin through `/bin/sh -c`. A grader
answer that does not parse is recorded as a failure, never guessed. Probes without an id, with a duplicate id, with `abstain: true` or without expected notes are rejected or recorded as failures. Answers are stripped of `kb/`, `ref/` and `docs/` path citations before grading. The `context` call keeps the normal engine environment, so the report records `typesafe_key_set`, the retrieval backends and `pack_empty` per probe; an empty pack is a real with-context arm. The JSON
report lists the commands, `n`, `seed`, per-probe scores (unblinded), the mean
with and without context, and the call count.

The retrieval sets in `_meta/evals/` are labeled against the starter notes and
frozen by sha256, together with the probes-v2 floor. They catch regressions on
those notes; they say nothing about quality on yours. Once a label points at a
note you deleted, the suite fails and asks you to re-author the set.

The `canaries` suite measures `scanUnsafe` against 25 attack payloads
(instruction injection, fake system tags, hidden HTML, markdown-image
exfiltration, secret formats) and 12 benign controls. Its catch-rate floor and
benign false-positive ceiling live in `_meta/evals/canaries.freeze.json` under
a digest. `npm run eval:freeze -- --only canaries` re-freezes that set alone
and refuses a lower floor or a higher ceiling. Each payload is stored as
`parts` joined only at scan time, so no line of the tree holds a working
secret or injection. The first freeze (2026-09-28) caught 15 of 25 attacks;
the misses (fake system tags, hidden HTML, image exfiltration, reworded
injections) are the scanner's known gaps.

Don't edit a frozen set or its floor to turn a red run green. `eval:freeze`
produces a diff; review it like code.

## Leak scan

Before you publish anything, list your private markers (names, hosts, paths),
one per line, in a gitignored `.leak-patterns` file and in the
`ALAMBIC_LEAK_PATTERNS` repo secret, then run `_meta/tests/leak-scan.sh`.

- On your own repo, the CI leak-scan step and the sidekick fail when the
  secret is missing; forks only get a warning. Set the repo variable
  `ALAMBIC_LEAK_OPTIONAL=true` to opt out.
- In CI, only the `Leak scan` step receives the secret. The leak-scan inside
  `npm test` runs the generic checks and warns about missing patterns; that
  warning is expected.
- A public string that contains a marker, like the `npx` slug in the README,
  goes in `.leak-allow`, one exact string per line; any other occurrence still
  fails.
- Binary files are scanned too, and a hit prints only `file:line`.
