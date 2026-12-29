#!/bin/bash
# Tests for _meta/engine-sync.sh: copy, lock, refusal, drift and removal.
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
unset ALAMBIC_ENGINE_SOURCE
TEMP="$(mktemp -d "${TMPDIR:-/tmp}/alambic-engine-sync.XXXXXX")"
trap 'rm -rf "$TEMP"' EXIT
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null HOME="$TEMP/home"
mkdir -p "$HOME"

SRC="$TEMP/source"
VAULT="$TEMP/vault"
failures=0
fail() { printf 'engine-sync tests: %s\n' "$1" >&2; failures=$((failures + 1)); }
expect_status() {
  local want="$1" label="$2"
  shift 2
  local got=0
  "$@" >"$TEMP/out" 2>"$TEMP/err" || got=$?
  if [ "$got" -ne "$want" ]; then fail "$label: exit $got, wanted $want: $(cat "$TEMP/err")"; fi
}
expect_err() {
  grep -q -- "$2" "$TEMP/err" || fail "$1: stderr missing '$2': $(cat "$TEMP/err")"
}
sync() { "$VAULT/_meta/engine-sync.sh" "$@"; }
mode_of() { node -e 'process.stdout.write((fs.statSync(process.argv[1]).mode & 0o777).toString(8))' "$1"; }
lock_field() { node -e 'const l=JSON.parse(fs.readFileSync(process.argv[1]));process.stdout.write(String(eval(process.argv[2])))' "$VAULT/_meta/engine.lock.json" "$1"; }
left_out() { printf 'engine-sync tests: left out on a case-insensitive volume: %s\n' "$1"; }
commit_source() { git -C "$SRC" add -A && git -C "$SRC" commit -q -m "$1"; }

# Probed where the fixtures live: the repository can be on another volume.
printf 'probe\n' >"$TEMP/case-probe"
case_insensitive=false
if [ -e "$TEMP/CASE-PROBE" ]; then case_insensitive=true; fi

mkdir -p "$SRC/_meta/lib" "$SRC/_meta/sub" "$SRC/_meta/evals" "$SRC/.github/workflows"
cp "$ROOT/_meta/engine-sync.sh" "$SRC/_meta/engine-sync.sh"
cp "$ROOT/_meta/lib/engine-sync.mjs" "$SRC/_meta/lib/engine-sync.mjs"
printf 'alpha\n' >"$SRC/_meta/a.txt"
printf '#!/bin/sh\necho b\n' >"$SRC/_meta/sub/b.sh"
chmod 755 "$SRC/_meta/sub/b.sh"
printf 'upstream eval\n' >"$SRC/_meta/evals/case.json"
printf 'upstream ledger\n' >"$SRC/_meta/enrich-ledger.json"
printf '{"name":"x"}\n' >"$SRC/package.json"
printf '{"lock":1}\n' >"$SRC/npm-shrinkwrap.json"
printf '{"lock":1}\n' >"$SRC/package-lock.json"
printf 'name: daily\n' >"$SRC/.github/workflows/alambic-sidekick-daily.yml"
printf 'readme\n' >"$SRC/README.md"
git -C "$SRC" init -q
commit_source one

mkdir -p "$VAULT/_meta/lib" "$VAULT/_meta/evals" "$VAULT/kb"
cp "$SRC/_meta/engine-sync.sh" "$VAULT/_meta/engine-sync.sh"
cp "$SRC/_meta/lib/engine-sync.mjs" "$VAULT/_meta/lib/engine-sync.mjs"
printf 'vault eval\n' >"$VAULT/_meta/evals/case.json"
printf 'vault ledger\n' >"$VAULT/_meta/enrich-ledger.json"
printf 'my note\n' >"$VAULT/kb/note.md"
printf 'local readme\n' >"$VAULT/README.md"

expect_status 1 "first sync needs the flag" sync --from "$SRC"
expect_err "first sync needs the flag" "first sync"
[ ! -e "$VAULT/_meta/a.txt" ] || fail "refused first sync must not copy"
[ ! -e "$VAULT/_meta/engine.lock.json" ] || fail "refused first sync must not write a lock"

expect_status 0 "first sync with flag" sync --from "$SRC" --overwrite-local
cmp -s "$SRC/_meta/a.txt" "$VAULT/_meta/a.txt" || fail "a.txt not copied"
[ "$(mode_of "$VAULT/_meta/sub/b.sh")" = 755 ] || fail "executable mode not copied"
[ "$(mode_of "$VAULT/_meta/a.txt")" = 644 ] || fail "regular mode not copied"
[ -f "$VAULT/package.json" ] && [ -f "$VAULT/npm-shrinkwrap.json" ] && [ -f "$VAULT/package-lock.json" ] && [ -f "$VAULT/.github/workflows/alambic-sidekick-daily.yml" ] || fail "extra files not copied"
[ "$(cat "$VAULT/_meta/evals/case.json")" = "vault eval" ] || fail "vault evals touched"
[ "$(cat "$VAULT/_meta/enrich-ledger.json")" = "vault ledger" ] || fail "enrich ledger touched"
[ "$(cat "$VAULT/kb/note.md")" = "my note" ] && [ "$(cat "$VAULT/README.md")" = "local readme" ] || fail "files outside the set touched"
[ "$(lock_field 'l.commit')" = "$(git -C "$SRC" rev-parse HEAD)" ] || fail "lock commit wrong"
[ "$(lock_field '"source" in l')" = false ] || fail "lock records a source for a remote-less checkout: $(lock_field 'l.source')"
if grep -qF -e "$TEMP" -e "$(cd "$SRC" && pwd -P)" "$VAULT/_meta/engine.lock.json"; then fail "lock leaks a local path"; fi
[ "$(lock_field 'l.files["_meta/sub/b.sh"].mode')" = 0755 ] || fail "lock mode wrong"
[ "$(lock_field 'l.files["_meta/a.txt"].sha256.length')" = 64 ] || fail "lock sha wrong"
[ "$(lock_field 'Object.keys(l.files).filter((f) => /evals|enrich-ledger|engine.lock/.test(f)).length')" = 0 ] || fail "vault data listed in lock"
[ "$(lock_field 'Object.keys(l.files).length')" = 8 ] || fail "lock should list 8 files, got $(lock_field 'Object.keys(l.files).join(",")')"

expect_status 0 "check after sync" sync --check
expect_status 0 "check --from after sync" sync --check --from "$SRC"
expect_status 0 "second sync, unchanged" sync --from "$SRC"

git -C "$SRC" update-index --assume-unchanged _meta/a.txt
printf 'hidden working edit\n' >>"$SRC/_meta/a.txt"
printf 'vault side\n' >"$VAULT/_meta/a.txt"
expect_status 0 "sync from a source with assume-unchanged edits" sync --from "$SRC" --overwrite-local
[ "$(cat "$VAULT/_meta/a.txt")" = alpha ] || fail "vault must get the HEAD bytes, got: $(cat "$VAULT/_meta/a.txt")"
expect_status 0 "check --from with assume-unchanged edits" sync --check --from "$SRC"
git -C "$SRC" update-index --no-assume-unchanged _meta/a.txt
git -C "$SRC" checkout -q -- _meta/a.txt

printf 'local edit\n' >>"$VAULT/_meta/a.txt"
expect_status 1 "check after edit" sync --check
expect_err "check after edit" "_meta/a.txt"
expect_status 1 "sync after edit" sync --from "$SRC"
expect_err "sync after edit" "_meta/a.txt"
grep -q 'local edit' "$VAULT/_meta/a.txt" || fail "refused sync must keep local edit"
expect_status 0 "sync overwrite-local" sync --from "$SRC" --overwrite-local
cmp -s "$SRC/_meta/a.txt" "$VAULT/_meta/a.txt" || fail "overwrite-local did not restore a.txt"
expect_status 0 "check after restore" sync --check

chmod 644 "$VAULT/_meta/sub/b.sh"
expect_status 1 "check after mode change" sync --check
expect_err "check after mode change" "_meta/sub/b.sh"
expect_status 1 "sync after mode change" sync --from "$SRC"
expect_status 0 "restore mode by overwrite" sync --from "$SRC" --overwrite-local
[ "$(mode_of "$VAULT/_meta/sub/b.sh")" = 755 ] || fail "overwrite did not restore mode"

rm "$VAULT/_meta/a.txt"
expect_status 1 "check after delete" sync --check
expect_status 0 "sync restores a deleted file" sync --from "$SRC"
[ -f "$VAULT/_meta/a.txt" ] || fail "deleted engine file not restored"

printf 'dirty\n' >>"$SRC/_meta/a.txt"
expect_status 1 "dirty source" sync --from "$SRC"
expect_err "dirty source" "uncommitted"
git -C "$SRC" checkout -q -- _meta/a.txt

printf 'untracked\n' >"$SRC/_meta/untracked.txt"
expect_status 0 "untracked source file is ignored" sync --from "$SRC"
[ ! -e "$VAULT/_meta/untracked.txt" ] || fail "untracked file copied"
rm "$SRC/_meta/untracked.txt"

printf 'two\n' >"$SRC/_meta/c.txt"
commit_source two
expect_status 1 "check --from, source head moved" sync --check --from "$SRC"
expect_err "check --from, source head moved" "locked commit"
expect_status 0 "check without --from ignores the source" sync --check
expect_status 0 "sync to new head" sync --from "$SRC"
expect_status 0 "check --from at new head" sync --check --from "$SRC"

printf 'tampered\n' >"$VAULT/_meta/c.txt"
node -e '
const file = process.argv[1]
const lock = JSON.parse(fs.readFileSync(file))
lock.files["_meta/c.txt"].sha256 = crypto.createHash("sha256").update("tampered\n").digest("hex")
fs.writeFileSync(file, JSON.stringify(lock))
' "$VAULT/_meta/engine.lock.json"
expect_status 0 "check matches the tampered lock" sync --check
expect_status 1 "check --from catches a lock not matching the source" sync --check --from "$SRC"
expect_err "check --from catches a lock not matching the source" "differs from source"
expect_status 0 "restore after tamper" sync --from "$SRC" --overwrite-local

git -C "$SRC" rm -q _meta/c.txt
commit_source three
expect_status 1 "check --from after an upstream removal, before the sync" sync --check --from "$SRC"
expect_err "check --from after an upstream removal, before the sync" "locked commit"
expect_status 0 "sync after upstream removal" sync --from "$SRC"
[ ! -e "$VAULT/_meta/c.txt" ] || fail "file removed upstream still present"
[ "$(lock_field '"_meta/c.txt" in l.files')" = false ] || fail "removed file still in lock"
[ "$(cat "$VAULT/kb/note.md")" = "my note" ] || fail "removal touched vault content"

printf 'phantom\n' >"$VAULT/_meta/phantom.txt"
node -e '
const file = process.argv[1]
const lock = JSON.parse(fs.readFileSync(file))
lock.files["_meta/phantom.txt"] = { sha256: crypto.createHash("sha256").update("phantom\n").digest("hex"), mode: "0644" }
fs.writeFileSync(file, JSON.stringify(lock))
' "$VAULT/_meta/engine.lock.json"
expect_status 0 "check matches a lock listing a phantom file" sync --check
expect_status 1 "check --from catches a file absent at the locked commit" sync --check --from "$SRC"
expect_err "check --from catches a file absent at the locked commit" "_meta/phantom.txt"
expect_status 0 "sync drops the phantom file" sync --from "$SRC"
[ ! -e "$VAULT/_meta/phantom.txt" ] || fail "phantom file not removed"

printf 'not engine\n' >"$VAULT/_meta/mine.txt"
git -C "$SRC" rm -q _meta/sub/b.sh
commit_source four
printf 'edited\n' >>"$VAULT/_meta/sub/b.sh"
expect_status 1 "removed upstream but edited locally" sync --from "$SRC"
expect_err "removed upstream but edited locally" "_meta/sub/b.sh"
expect_status 0 "forced removal keeps a locally edited file" sync --from "$SRC" --overwrite-local
expect_err "forced removal keeps a locally edited file" "kept _meta/sub/b.sh"
[ -f "$VAULT/_meta/sub/b.sh" ] || fail "locally edited file removed by the forced sync"
git -C "$SRC" show HEAD~1:_meta/sub/b.sh >"$VAULT/_meta/sub/b.sh"
chmod 755 "$VAULT/_meta/sub/b.sh"
node -e '
const file = process.argv[1]
const lock = JSON.parse(fs.readFileSync(file))
lock.files["_meta/sub/b.sh"] = { sha256: crypto.createHash("sha256").update(fs.readFileSync(process.argv[2])).digest("hex"), mode: "0755" }
fs.writeFileSync(file, JSON.stringify(lock))
' "$VAULT/_meta/engine.lock.json" "$VAULT/_meta/sub/b.sh"
expect_status 0 "removal of a pristine file" sync --from "$SRC"
[ ! -e "$VAULT/_meta/sub" ] || fail "empty directory left behind"
[ "$(cat "$VAULT/_meta/mine.txt")" = "not engine" ] || fail "unlisted vault file removed"

other="$TEMP/other/copy"
git clone -q "$SRC" "$other"
expect_status 0 "a different local path alone does not refuse" sync --from "$other"

node -e '
const file = process.argv[1]
const lock = JSON.parse(fs.readFileSync(file))
lock.source = process.argv[2]
fs.writeFileSync(file, JSON.stringify(lock))
' "$VAULT/_meta/engine.lock.json" "$(cd "$SRC" && pwd -P)"
expect_status 0 "check reads an old lock carrying a local path" sync --check
expect_status 0 "old lock carrying a local path still syncs" sync --from "$SRC"
[ "$(lock_field '"source" in l')" = false ] || fail "resync kept a local path: $(lock_field 'l.source')"

git -C "$SRC" remote add origin 'https://user:s3cr3t-token@example.invalid/org/x.git'
expect_status 0 "path lock then URL source proceeds" sync --from "$SRC"
[ "$(lock_field 'l.source')" = "https://example.invalid/org/x" ] || fail "lock source should be the normalized origin URL: $(lock_field 'l.source')"
if grep -q -e 's3cr3t' -e 'user:' "$VAULT/_meta/engine.lock.json"; then fail "lock leaks credentials"; fi

second="$TEMP/other/second"
git clone -q "$SRC" "$second"
git -C "$second" remote set-url origin 'https://other:tok@example.invalid/org/x'
expect_status 0 "same origin URL from another path" sync --from "$second"
[ "$(lock_field 'l.source')" = "https://example.invalid/org/x" ] || fail "lock source changed for the same origin"

third="$TEMP/other/third"
git clone -q "$SRC" "$third"
git -C "$third" remote set-url origin 'https://example.invalid/org/y.git'
expect_status 1 "different origin URL" sync --from "$third"
expect_err "different origin URL" "locked to https://example.invalid/org/x"
expect_status 0 "different origin URL with the flag" sync --from "$third" --overwrite-local
[ "$(lock_field 'l.source')" = "https://example.invalid/org/y" ] || fail "lock source should follow the flag"
if grep -q 'tok' "$VAULT/_meta/engine.lock.json"; then fail "lock leaks credentials"; fi

scp="$TEMP/other/scp"
git clone -q "$SRC" "$scp"
git -C "$scp" remote set-url origin 'user:tok@host.example:org/x.git'
expect_status 0 "scp-style origin with credentials" sync --from "$scp" --overwrite-local
[ "$(lock_field 'l.source')" = "host.example:org/x" ] || fail "scp source not normalized: $(lock_field 'l.source')"
if grep -q -e 'tok' -e 'user' "$VAULT/_meta/engine.lock.json"; then fail "lock leaks scp credentials"; fi

rm "$VAULT/_meta/a.txt"
mkdir "$VAULT/_meta/a.txt"
printf 'would change\n' >>"$VAULT/_meta/engine-sync.sh"
expect_status 1 "target path is a directory" sync --from "$SRC" --overwrite-local
expect_err "target path is a directory" "_meta/a.txt"
grep -q 'would change' "$VAULT/_meta/engine-sync.sh" || fail "a refused sync must not replace other files"
rmdir "$VAULT/_meta/a.txt"
expect_status 0 "sync once the directory is gone" sync --from "$SRC" --overwrite-local

cp "$VAULT/_meta/engine.lock.json" "$TEMP/lock.good"
node -e '
const file = process.argv[1]
const lock = JSON.parse(fs.readFileSync(file))
lock.commit = "--output=pwned"
fs.writeFileSync(file, JSON.stringify(lock))
' "$VAULT/_meta/engine.lock.json"
expect_status 1 "lock with a non-hex commit" sync --check --from "$SRC"
expect_err "lock with a non-hex commit" "unexpected shape"
[ ! -e pwned ] && [ ! -e "$SRC/pwned" ] || fail "commit reached git argv"
cp "$TEMP/lock.good" "$VAULT/_meta/engine.lock.json"
expect_status 0 "lock restored" sync --check

node -e '
const file = process.argv[1]
const lock = JSON.parse(fs.readFileSync(file))
lock.files["../escape.txt"] = { sha256: "0", mode: "0644" }
fs.writeFileSync(file, JSON.stringify(lock))
' "$VAULT/_meta/engine.lock.json"
printf 'outside\n' >"$TEMP/escape.txt"
expect_status 1 "lock with a path outside the set" sync --from "$SRC"
[ -f "$TEMP/escape.txt" ] || fail "escaping lock path deleted a file"
expect_status 0 "lock with a path outside the set, overwrite-local" sync --from "$SRC" --overwrite-local
expect_err "lock with a path outside the set, overwrite-local" "dropped lock entries"
[ -f "$TEMP/escape.txt" ] || fail "dropped lock path deleted a file"
[ "$(lock_field '"../escape.txt" in l.files')" = false ] || fail "dropped entry still in lock"

printf 'alpha v2\n' >"$SRC/_meta/a.txt"
if "$case_insensitive"; then
  # The working tree cannot hold both names, but a commit can, and the sync reads the commit.
  # The ledger variant keeps the bytes of its twin, or every later clone of the source would be dirty.
  left_out 'case variants of vault data beside the originals in the working tree of the source (one name, one file); they are committed through the git index instead'
  git -C "$SRC" update-index --add --cacheinfo "100644,$(printf 'upstream\n' | git -C "$SRC" hash-object -w --stdin),_meta/Evals/x.json"
  git -C "$SRC" update-index --add --cacheinfo "100644,$(git -C "$SRC" rev-parse HEAD:_meta/enrich-ledger.json),_meta/Enrich-Ledger.json"
  git -C "$SRC" update-index --skip-worktree _meta/Evals/x.json _meta/Enrich-Ledger.json
else
  mkdir -p "$SRC/_meta/Evals"
  printf 'upstream\n' >"$SRC/_meta/Evals/x.json"
  printf 'upstream\n' >"$SRC/_meta/Enrich-Ledger.json"
fi
commit_source five
[ "$(git -C "$SRC" ls-tree -r --name-only HEAD | grep -cx -e '_meta/Evals/x.json' -e '_meta/Enrich-Ledger.json')" = 2 ] || fail "setup: the source commit should hold the case variants"
cp "$SRC/_meta/a.txt" "$VAULT/_meta/a.txt"
expect_status 0 "plain sync after a half-done sync" sync --from "$SRC"
[ "$(lock_field 'Object.keys(l.files).filter((f) => /evals|enrich-ledger/i.test(f)).length')" = 0 ] || fail "case variants of vault data entered the lock"
if "$case_insensitive"; then
  left_out "no path _meta/Evals or _meta/Enrich-Ledger.json in the vault (each resolves to the vault's own file); directory listings and contents are checked instead"
  if ls -A "$VAULT/_meta" | grep -qx -e Evals -e Enrich-Ledger.json; then fail "case variants of vault data were copied"; fi
  [ "$(ls -A "$VAULT/_meta/evals")" = case.json ] || fail "case variants of vault data were copied into evals"
  [ "$(cat "$VAULT/_meta/enrich-ledger.json")" = "vault ledger" ] || fail "enrich ledger touched by a case variant"
else
  [ ! -e "$VAULT/_meta/Evals" ] && [ ! -e "$VAULT/_meta/Enrich-Ledger.json" ] || fail "case variants of vault data were copied"
fi
[ "$(cat "$VAULT/_meta/evals/case.json")" = "vault eval" ] || fail "vault evals touched by a case variant"

printf 'one\n' >"$VAULT/_meta/stray.txt"
node -e '
const file = process.argv[1]
const lock = JSON.parse(fs.readFileSync(file))
lock.files["_meta/stray.txt"] = { sha256: crypto.createHash("sha256").update("other\n").digest("hex"), mode: "0644" }
fs.writeFileSync(file, JSON.stringify(lock))
' "$VAULT/_meta/engine.lock.json"
expect_status 1 "lock entry with local content, not upstream" sync --from "$SRC"
expect_err "lock entry with local content, not upstream" "_meta/stray.txt"
expect_status 0 "forced sync keeps a locked file whose bytes differ" sync --from "$SRC" --overwrite-local
expect_err "forced sync keeps a locked file whose bytes differ" "kept _meta/stray.txt"
[ "$(cat "$VAULT/_meta/stray.txt")" = one ] || fail "file with differing bytes was deleted"
[ "$(lock_field '"_meta/stray.txt" in l.files')" = false ] || fail "kept file still in lock"

printf '%s\n' "$(node -e 'const l=JSON.parse(fs.readFileSync(process.argv[1]));l.source=null;process.stdout.write(JSON.stringify(l))' "$VAULT/_meta/engine.lock.json")" >"$TEMP/null-lock.json"
cp "$VAULT/_meta/engine.lock.json" "$TEMP/good-lock.json"
cp "$TEMP/null-lock.json" "$VAULT/_meta/engine.lock.json"
expect_status 1 "lock with a null source" sync --check
expect_err "lock with a null source" "unexpected shape"
cp "$TEMP/good-lock.json" "$VAULT/_meta/engine.lock.json"

noremote="$TEMP/other/noremote"
git clone -q "$SRC" "$noremote"
git -C "$noremote" remote remove origin
[ "$(lock_field 'l.source')" = "https://example.invalid/org/x" ] || fail "setup: lock should hold a URL"
expect_status 0 "URL lock then a remote-less source" sync --from "$noremote"
[ "$(lock_field '"source" in l')" = false ] || fail "remote-less sync should drop the URL: $(lock_field 'l.source')"
expect_status 0 "sourceless lock then a URL source" sync --from "$SRC"
[ "$(lock_field 'l.source')" = "https://example.invalid/org/x" ] || fail "URL source not recorded after a sourceless lock: $(lock_field 'l.source')"

printf 'Foo\n' >"$SRC/_meta/lib/Foo.mjs"
commit_source six
expect_status 0 "sync adds Foo.mjs" sync --from "$SRC"
git -C "$SRC" mv _meta/lib/Foo.mjs _meta/lib/foo.mjs
commit_source seven
expect_status 0 "case-only rename on a case-insensitive filesystem" env ALAMBIC_ENGINE_SYNC_CASE=insensitive "$VAULT/_meta/engine-sync.sh" --from "$SRC"
if "$case_insensitive"; then
  left_out 'Foo.mjs and foo.mjs both kept after a case-only rename (one name, one file); that single file is checked instead'
  [ "$(ls -A "$VAULT/_meta/lib" | grep -icx 'foo.mjs')" = 1 ] && [ "$(cat "$VAULT/_meta/lib/foo.mjs")" = Foo ] || fail "case-only rename removed the file"
else
  [ -f "$VAULT/_meta/lib/foo.mjs" ] && [ -f "$VAULT/_meta/lib/Foo.mjs" ] || fail "case-only rename removed a file"
fi
[ "$(lock_field '"_meta/lib/foo.mjs" in l.files && !("_meta/lib/Foo.mjs" in l.files)')" = true ] || fail "lock not truthful after a case-only rename: $(lock_field 'Object.keys(l.files).join(",")')"
expect_status 0 "check after the case-only rename" sync --check --from "$SRC"

printf 'upstream wrapper\n' >"$SRC/_meta/own-wrapper.sh"
printf 'same bytes\n' >"$SRC/_meta/own-same.txt"
printf 'alpha v3\n' >"$SRC/_meta/a.txt"
commit_source eight
printf 'vault wrapper\n' >"$VAULT/_meta/own-wrapper.sh"
printf 'same bytes\n' >"$VAULT/_meta/own-same.txt"
a_before="$(cat "$VAULT/_meta/a.txt")"
commit_before="$(lock_field 'l.commit')"
assert_untouched() {
  [ "$(cat "$VAULT/_meta/a.txt")" = "$a_before" ] || fail "$1: an owned file was written"
  [ "$(lock_field 'l.commit')" = "$commit_before" ] || fail "$1: the lock moved"
  [ -z "$(find "$VAULT" -name '*.sync-*' -not -path '*/node_modules/*')" ] || fail "$1: temp files left behind"
  [ "$(cat "$VAULT/_meta/own-wrapper.sh")" = "vault wrapper" ] || fail "$1: unowned meta file was overwritten"
  [ "$(lock_field '"_meta/own-wrapper.sh" in l.files || "_meta/own-same.txt" in l.files')" = false ] || fail "$1: unowned file recorded in the lock"
}
expect_status 1 "unowned meta file with different bytes" sync --from "$SRC"
expect_err "unowned meta file with different bytes" "_meta/own-wrapper.sh"
assert_untouched "plain sync"
expect_status 1 "unowned meta file with different bytes, overwrite-local" sync --from "$SRC" --overwrite-local
expect_err "unowned meta file with different bytes, overwrite-local" "_meta/own-wrapper.sh"
expect_err "unowned meta file with different bytes, overwrite-local" "does not apply"
assert_untouched "overwrite-local sync"
rm "$VAULT/_meta/own-wrapper.sh"
expect_status 0 "sync once the collision is gone" sync --from "$SRC"
[ "$(cat "$VAULT/_meta/own-wrapper.sh")" = "upstream wrapper" ] || fail "file not copied once free"
[ "$(lock_field '"_meta/own-same.txt" in l.files')" = true ] || fail "unowned file with equal bytes not adopted"

cp "$VAULT/_meta/engine.lock.json" "$TEMP/lock-before-extra.json"
cp "$VAULT/package.json" "$TEMP/package-before.json"
node -e 'const f=process.argv[1];const l=JSON.parse(fs.readFileSync(f));delete l.files["package.json"];fs.writeFileSync(f,JSON.stringify(l))' "$VAULT/_meta/engine.lock.json"
printf '{"name":"vault-own"}\n' >"$VAULT/package.json"
printf '{"name":"x2"}\n' >"$SRC/package.json"
commit_source nine
expect_status 1 "unowned package.json with different bytes" sync --from "$SRC" --overwrite-local
expect_err "unowned package.json with different bytes" "package.json"
[ "$(cat "$VAULT/package.json")" = '{"name":"vault-own"}' ] || fail "unowned package.json was overwritten"
cp "$TEMP/lock-before-extra.json" "$VAULT/_meta/engine.lock.json"
cp "$TEMP/package-before.json" "$VAULT/package.json"

expect_status 2 "unknown option" sync --bogus
expect_status 1 "check without lock" "$TEMP/source/_meta/engine-sync.sh" --check

if [ "$failures" -gt 0 ]; then exit 1; fi
printf 'engine-sync tests: ok\n'
