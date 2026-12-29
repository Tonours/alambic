# Implemented: Refuse unknown options in `session`, `context` and `query`

## Metadata
- Archived: 2026-12-29
- Source plan: `PLAN.md` — Refuse unknown options in `session`, `context` and `query`
- Source plan SHA-256: `ce507992fb9365e09a7397e4bda06a522631fd7bc3c892e6f9f706bd7a6e1868`
- Status: IMPLEMENTED
- Tier: standard; review: single
- Commit / branch: `3a5f0c1` on `fleet/tjrwew3rv4-refuse-unknown-options`, [PR 65](https://github.com/Tonours/alambic/pull/65)
- Workflow initiative: none

## Outcome
- `--help` and `-h` on the three commands, and on `session --attention`, print the usage on stdout and exit 0, even without a vault.
- An argument that starts with `-` and is not an option of the command is refused before any search: its name and the usage on stderr, exit 2.
- Everything after the first `--` is query text.
- Accepted options and their JSON and text output are unchanged.

## Context
- `_meta/lib/retrieval-cli.mjs`: each command removed the options it knew and joined the rest into the query. A typo changed both the query and the token budget without a message.
- `_meta/alambic.mjs`: `session --attention` had its own copy of that parsing.
- `_meta/lib/retrieval-args.mjs`: the parser all four forms now share.

## Decisions
### Validate options before answering help
- Choice: an unknown option is refused even next to `--help`.
- Rationale: a typo must never exit 0.

### Accept only finite negative numbers as dash-prefixed values
- Choice: `--limit -1` is still read as a value; `-Infinity` and an option name are refused.
- Rationale: negative numbers were accepted before; the others hid an unsupported argument.

### Consume repeated value options
- Choice: the first value wins, as before, and the repeat no longer leaks into the query. In `--limit --limit 2` the first occurrence has no value, so 2 is used.
- Rationale: a known option is never reported as unknown.

### Pass `--` where the repository forwards free text
- Choice: the SessionStart pointer, the loop next action, `ab-task.mjs` and `bench.mjs` send it. `bench.mjs` does so only when the selected engine has the parser.
- Rationale: `bench.mjs --vault` can select an older engine, which searches `--` as text.

## Accepted Drift
- Original plan: one repository script forwards free text to these commands.
- Implemented reality: review also found the two command templates and `bench.mjs`.
- Why accepted: a dash-leading task would otherwise be refused, and existing callers had to keep working.

## Validation Evidence
- `node _meta/tests/retrieval-options.mjs .`: fails on the base commit, passes on `3a5f0c1`.
- `help`, `prompt-hook`, `ab-task-unit`, `setup`, `validate-kb.sh` and `lint --check`: pass on `3a5f0c1`.
- 87 invocations compared with the base on `7dfce05`: identical except 4 calls that already failed with the usage line, which now shows `[--]`.
- Full suite: the required CI check passes on `3a5f0c1`. Locally, `engine-sync.sh` fails on the base too, on a case-insensitive macOS volume.
- Review: two Logic and Threat rounds by a separate reviewer. Round 2 findings were fixed with regression tests, except the installed skill template, refuted below. No third round ran on those fixes.

## Follow-up State
- Remaining risks: the installed skill template, the harness docs and the dev-workflow skill show the commands without `--`. A dash-leading question copied there is refused, and the usage line shows `[--]`. The template is pinned by a fingerprint in `_meta/tests/setup.mjs`, and agent instruction files were outside this change.
- Parking lot: none.
- Superseded docs/specs: none.
