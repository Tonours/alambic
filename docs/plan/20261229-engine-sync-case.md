# Implemented: Engine-sync tests pass on a case-insensitive volume

## Metadata
- Archived: 2026-12-29
- Source plan: `PLAN.md` — Make the engine-sync tests pass on a case-insensitive volume
- Source plan SHA-256: `3a1ab9a4fc73a5973e890f14cbac3e11925f3724b980fe027f54fd17b9463ded`
- Status: IMPLEMENTED
- Tier: standard; review: single
- Commit / branch: `992b803`, on a branch from `main` at `c210ec3`
- Workflow initiative: none

## Outcome
- `npm test` runs to its end on a case-insensitive volume, the default on macOS.
- `_meta/tests/engine-sync.sh` is the only file changed. The engine sync is untouched: no defect of it was found on such a volume.
- On a case-insensitive volume the script prints one line for each of the three checks it leaves out, with the reason, and runs a replacement for each.

## Context
- `_meta/tests/engine-sync.sh`: `[ ! -e "$VAULT/_meta/Evals" ]` resolved to the vault's own `_meta/evals`, so the script failed on an unchanged tree and `run.sh` stopped there.
- The fixture was wrong there too: it wrote through to the lower-case files, so the source commit held no case variant and the lock check proved nothing.
- `_meta/lib/engine-sync.mjs` reads the source from git, not from its working tree. A commit can hold both names on any volume.

## Decisions
### Commit the case variants through the git index
- Context: the working tree of a case-insensitive volume cannot hold `Evals` beside `evals`.
- Choice: add the variants with `git update-index --cacheinfo`, and assert that the source commit holds them.
- Rejected options: skipping the check alone, which would have left the lock check testing nothing.
- Rationale: the sync still meets the variants on every volume.
- Consequences: the ledger variant keeps the bytes of its twin, or later clones of the source would be dirty and refused.

### Probe the volume that holds the fixtures
- Choice: create a file in the temporary folder and look it up in another case.
- Rejected options: testing the operating system, or the repository's volume.
- Rationale: the temporary folder can be on another volume than the repository.

### Keep the former lines on a case-sensitive volume
- Choice: the former fixture and assertions stay as they were in the `else` branches.
- Consequences: the CI on Linux checks what it did, plus the assertion on the source commit.

## Accepted Drift
- None.

## Validation Evidence
- `npm test`, case-insensitive volume:
  - exit 0, `alambic tests: ok`, three left-out lines.
- `_meta/tests/engine-sync.sh` with `TMPDIR` on a case-sensitive APFS image:
  - exit 0, no left-out line.
- Two defects injected in a disposable copy of `engine-sync.mjs` (vault data matched without case folding; old name removed after a case-only rename):
  - exit 1 on both volumes for each.
- `npm run validate`, `npm run lint`, `_meta/tests/leak-scan.sh`:
  - exit 0.
- Independent logic review of `992b803`, one round:
  - no finding.

## Follow-up State
- Remaining risks: none known.
- Parking lot: shellcheck, which is not a repository check, warns SC2010 on `ls | grep`. Left as is, since the fixture names are fixed.
