import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { harvestDistill, harvestScan, resolveDistiller, stateInsideVault, withHarvestLock } from './harvest.mjs'
import { archiveInboxSource, consumeFreeformBudget, freeformDailyBudget } from './promotion-judge.mjs'
import { alambicStateDir } from './state-dir.mjs'
import { readLock, redactCredentials, redactDeep } from './engine-sync.mjs'
import { nextRecord, writeNightlyLast, readNightlyLast } from './loop-health.mjs'
import { digest, displacedEdits, journalRecord, readJournal, writeAll } from './write-journal.mjs'

const ENGINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENGINE_ROOT = path.resolve(ENGINE, '..')
const COMMIT_PATHS = ['kb', 'ref', '_meta/enrich-ledger.json']
const COMMIT_MESSAGE = 'chore(sidekick): nightly heals'
const STEP_TIMEOUT_MS = 20 * 60 * 1000
const CLONE_GUARDED = ['kb', 'ref', 'docs', '_meta']

const allowedChange = ({ status, file }) => /^(kb|ref)\/[^/]+$/.test(file) || file === '_meta/enrich-ledger.json' || (status === 'D' && file.startsWith('docs/inbox/'))
const safeMessage = (error) => redactCredentials(error?.message).slice(0, 200)
const tail = (text) => String(text || '').trim().split('\n').slice(-3).join('\n').slice(-300)

function git(root, argv, env, timeout = 120_000) {
  const result = spawnSync('git', argv, { cwd: root, env, encoding: 'utf8', timeout })
  return { ok: result.status === 0, out: String(result.stdout || '').trim(), err: tail(redactCredentials(result.stderr || '')) }
}

function changes(root, env, argv) {
  const result = git(root, [...argv, '-z'], env)
  if (!result.ok) return null
  const fields = result.out.split('\0').filter(Boolean)
  const list = []
  for (let index = 0; index < fields.length; index += 2) list.push({ status: fields[index][0], file: fields[index + 1] })
  return list
}

const recordPath = (env) => path.join(env.ALAMBIC_STATE_DIR || alambicStateDir(), 'harvest', 'nightly-commit.json')

function recordedCommit(root, env) {
  try {
    const record = JSON.parse(fs.readFileSync(recordPath(env), 'utf8'))
    return record.root === fs.realpathSync.native(root) ? record.commit : null
  } catch { return null }
}

function recordCommit(root, env, commit) {
  const file = recordPath(env)
  if (commit === null) return fs.rmSync(file, { force: true })
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ root: fs.realpathSync.native(root), commit }), { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
}

function gitPath(root, env, name) {
  const located = git(root, ['rev-parse', '--git-path', name], env)
  return located.ok ? path.resolve(root, located.out) : null
}

function defaultBranch(root, env) {
  const head = git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], env)
  return head.ok && head.out.startsWith('origin/') ? head.out.slice('origin/'.length) : 'main'
}

export function nightlyPreflight(root, { push = false, commit = push, env = process.env } = {}) {
  const inside = git(root, ['rev-parse', '--show-toplevel'], env)
  if (!inside.ok) return { ok: false, reason: 'not a git work tree' }
  if (stateInsideVault(root)) return { ok: false, reason: 'alambic state dir is inside the vault' }
  const worktree = changes(root, env, ['diff', 'HEAD', '--name-status'])
  const index = changes(root, env, ['diff', '--cached', '--name-status'])
  if (worktree === null || index === null) return { ok: false, reason: 'git diff failed' }
  const dirty = [...index, ...worktree]
  if (dirty.length) return { ok: false, reason: 'tracked tree or index is dirty', paths: [...new Set(dirty.map((item) => item.file))].slice(0, 20) }
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '--', ...COMMIT_PATHS], env)
  if (!untracked.ok) return { ok: false, reason: 'git ls-files failed' }
  if (untracked.out) return { ok: false, reason: 'untracked files in publishable paths', paths: untracked.out.split('\n').slice(0, 20) }
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], env).out
  if (!commit) return { ok: true, branch }
  const target = defaultBranch(root, env)
  if (branch !== target) return { ok: false, reason: `not on the default branch (${target})`, branch }
  const head = git(root, ['rev-parse', 'HEAD'], env).out
  if (!head) return { ok: false, reason: 'git rev-parse HEAD failed', branch }
  if (!push) return { ok: true, branch, target, head }
  const fetched = git(root, ['fetch', '--quiet', 'origin'], env)
  if (!fetched.ok) return { ok: false, reason: `git fetch failed: ${fetched.err}` }
  const upstream = git(root, ['rev-parse', `origin/${target}`], env).out
  if (head && head !== upstream && head === recordedCommit(root, env) && git(root, ['rev-parse', 'HEAD^'], env).out === upstream) {
    const own = changes(root, env, ['diff-tree', '--no-commit-id', '--name-status', '-r', '--no-renames', 'HEAD'])
    if (own && own.every(allowedChange)) {
      const reset = resetToUpstream(root, env, head, upstream, branch)
      return reset.ok ? { ok: true, branch, target, head: upstream, resumed: head } : reset
    }
  }
  if (head !== upstream) return { ok: false, reason: `HEAD differs from origin/${target}`, branch }
  return { ok: true, branch, target, head }
}

function step(root, name, command, argv, env, summarize = null) {
  const result = spawnSync(command, argv, { cwd: root, env: { ...env, ALAMBIC_ROOT: root }, encoding: 'utf8', timeout: STEP_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })
  return { name, ok: result.status === 0, status: result.status ?? result.signal, ...(summarize?.(result.stdout) ?? {}), ...(result.status === 0 ? {} : { error: tail(redactCredentials(result.stderr || result.stdout || '')) }) }
}
const cliStep = (root, name, argv, env, summarize = null) => step(root, name, process.execPath, [path.join(ENGINE, 'alambic.mjs'), ...argv], env, summarize)
const sidekickCounts = (stdout) => {
  try {
    const { freeform } = JSON.parse(stdout)
    return freeform ? { freeform } : null
  } catch {
    return null
  }
}

function stagePublishable(root, env) {
  const targets = COMMIT_PATHS.filter((item) => fs.existsSync(path.join(root, item)) || git(root, ['ls-files', '--error-unmatch', '--', item], env).ok)
  const staged = git(root, ['add', '-A', '--', ...targets], env)
  if (!staged.ok) return `git add failed: ${staged.err}`
  const deletions = git(root, ['add', '-u', '--', 'docs/inbox'], env)
  return deletions.ok ? null : `git add failed: ${deletions.err}`
}

function withTempIndex(root, env, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-index-'))
  const indexEnv = { ...env, GIT_INDEX_FILE: path.join(dir, 'index') }
  try {
    if (!git(root, ['read-tree', 'HEAD'], indexEnv).ok) return { ok: false, reason: 'git read-tree failed' }
    return fn(indexEnv)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function exportTree(root, env, tree, work) {
  const listed = spawnSync('git', ['ls-tree', '-r', '-z', tree], { cwd: root, env, maxBuffer: 1 << 30 })
  if (listed.status !== 0) return false
  const entries = listed.stdout.toString('utf8').split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t')
    const [mode, type, sha] = line.slice(0, tab).split(' ')
    return { mode, type, sha, file: line.slice(tab + 1) }
  }).filter((entry) => entry.type === 'blob')
  const batch = spawnSync('git', ['cat-file', '--batch'], { cwd: root, env, input: entries.map((entry) => `${entry.sha}\n`).join(''), maxBuffer: 1 << 30 })
  if (batch.status !== 0) return false
  let offset = 0
  for (const entry of entries) {
    const newline = batch.stdout.indexOf(10, offset)
    const [sha, type, size] = batch.stdout.subarray(offset, newline).toString('utf8').split(' ')
    if (sha !== entry.sha || type !== 'blob') return false
    const bytes = batch.stdout.subarray(newline + 1, newline + 1 + Number(size))
    offset = newline + 2 + Number(size)
    const dest = path.join(work, entry.file)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    if (entry.mode === '120000') fs.symlinkSync(bytes.toString('utf8'), dest)
    else fs.writeFileSync(dest, bytes, { mode: entry.mode === '100755' ? 0o755 : 0o644 })
  }
  return true
}

function withExport(root, env, tree, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-gates-'))
  const work = path.join(dir, 'tree')
  try {
    fs.mkdirSync(work)
    if (!exportTree(root, env, tree, work)) return null
    return fn(work)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function publishableTree(root, env) {
  return withTempIndex(root, env, (indexEnv) => {
    const error = stagePublishable(root, indexEnv)
    if (error) return { ok: false, reason: error }
    const tree = git(root, ['write-tree'], indexEnv)
    return tree.ok ? { ok: true, tree: tree.out } : { ok: false, reason: 'git write-tree failed' }
  })
}

function blobSha(root, env, spec) {
  const result = spawnSync('git', ['cat-file', 'blob', spec], { cwd: root, env, timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })
  return result.status === 0 ? digest(result.stdout) : null
}

function foreignChanges(root, list, journal, env, indexEnv) {
  const chains = readJournal(journal)
  return list.filter(({ status, file }) => {
    const chain = chains.get(path.resolve(root, file))
    if (!chain) return true
    let expected = blobSha(root, env, `HEAD:${file}`)
    for (const entry of chain) {
      if (entry.before !== expected) return true
      expected = entry.after
    }
    return expected !== (status === 'D' ? null : blobSha(root, indexEnv, `:${file}`))
  }).map((item) => item.file)
}

export function seedJournal(root, env, journal, base, resumed) {
  const own = changes(root, env, ['diff-tree', '-r', '--no-renames', '--name-status', base, resumed])
  if (own === null) return false
  for (const { file } of own) journalRecord(path.resolve(root, file), blobSha(root, env, `${base}:${file}`), blobSha(root, env, `${resumed}:${file}`), { ALAMBIC_WRITE_JOURNAL: journal })
  return true
}

function withIndexLock(root, env, fn) {
  const index = gitPath(root, env, 'index')
  if (!index) return { ok: false, reason: 'git rev-parse failed' }
  const held = { index, lock: `${index}.lock`, fd: null, published: false }
  try { held.fd = fs.openSync(held.lock, 'wx', 0o644) } catch (error) {
    if (error.code === 'EEXIST') return { ok: false, reason: 'the git index is locked by another process' }
    throw error
  }
  try {
    return fn(held)
  } finally {
    fs.closeSync(held.fd)
    if (!held.published) fs.rmSync(held.lock, { force: true })
  }
}

function publishIndex(root, env, held, build) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-index-'))
  const next = path.join(dir, 'index')
  try {
    if (!build({ ...env, GIT_INDEX_FILE: next }, next)) return false
    writeAll(held.fd, fs.readFileSync(next))
    fs.fsyncSync(held.fd)
    fs.renameSync(held.lock, held.index)
    held.published = true
    return true
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function resetToUpstream(root, env, head, upstream, branch) {
  const readEnv = { ...env, GIT_OPTIONAL_LOCKS: '0' }
  return withIndexLock(root, env, (held) => {
    const indexed = changes(root, readEnv, ['diff', '--cached', '--name-status', '--no-renames'])
    if (indexed === null) return { ok: false, reason: 'git diff failed' }
    if (indexed.length) return { ok: false, reason: 'the index changed during preflight', paths: [...new Set(indexed.map((item) => item.file))].slice(0, 20) }
    const ref = `refs/heads/${branch}`
    if (git(root, ['symbolic-ref', '-q', 'HEAD'], readEnv).out !== ref) return { ok: false, reason: 'the branch changed during preflight' }
    if (!git(root, ['update-ref', '-m', 'reset: resume nightly', ref, upstream, head], readEnv).ok) return { ok: false, reason: 'HEAD moved during preflight' }
    if (!publishIndex(root, readEnv, held, (indexEnv) => git(root, ['read-tree', upstream], indexEnv).ok)) return { ok: false, reason: 'git index reset failed during preflight' }
    return { ok: true }
  })
}

export function nightlyCommit(root, { push, preflight, env, expectedTree = null, journal = null, record = true, beforePush = null }) {
  const readEnv = { ...env, GIT_OPTIONAL_LOCKS: '0' }
  const displaced = gitPath(root, readEnv, 'alambic-displaced')
  if (!displaced) return { ok: false, reason: 'git rev-parse failed' }
  const preserved = displacedEdits(displaced)
  if (preserved.length) return { ok: false, reason: 'concurrent edits were preserved during the run', paths: preserved.slice(0, 20) }
  const committed = withIndexLock(root, env, (held) => {
    const indexed = changes(root, readEnv, ['diff', '--cached', '--name-status', '--no-renames'])
    const tracked = changes(root, readEnv, ['diff', 'HEAD', '--name-status', '--no-renames'])
    if (indexed === null || tracked === null) return { ok: false, reason: 'git diff failed' }
    if (indexed.length) return { ok: false, reason: 'the index changed during the run', paths: [...new Set(indexed.map((item) => item.file))].slice(0, 20) }
    const outside = tracked.filter((item) => !allowedChange(item))
    if (outside.length) return { ok: false, reason: 'changes outside the commit allowlist', paths: [...new Set(outside.map((item) => item.file))].slice(0, 20) }
    const built = withTempIndex(root, readEnv, (indexEnv) => {
      const stageError = stagePublishable(root, indexEnv)
      if (stageError) return { ok: false, reason: stageError }
      const index = changes(root, indexEnv, ['diff', '--cached', '--name-status', '--no-renames'])
      if (index === null) return { ok: false, reason: 'git diff failed' }
      const refused = index.filter((item) => !allowedChange(item))
      if (refused.length) return { ok: false, reason: 'changes outside the commit allowlist', paths: [...new Set(refused.map((item) => item.file))].slice(0, 20) }
      if (journal) {
        const foreign = foreignChanges(root, index, journal, readEnv, indexEnv)
        if (foreign.length) return { ok: false, reason: 'changes not written by this run', paths: foreign.slice(0, 20) }
      }
      const tree = git(root, ['write-tree'], indexEnv)
      if (!tree.ok) return { ok: false, reason: 'git write-tree failed' }
      if (expectedTree && tree.out !== expectedTree) return { ok: false, reason: 'publishable paths changed after the gates ran' }
      return { ok: true, tree: tree.out, files: index.map((item) => item.file) }
    })
    if (!built.ok || !built.files.length) return built.ok ? { ok: true, commit: null, pushed: false } : built
    const ref = `refs/heads/${preflight.branch}`
    if (git(root, ['symbolic-ref', '-q', 'HEAD'], readEnv).out !== ref) return { ok: false, reason: 'the branch changed during the run' }
    const parent = preflight.head
    const made = git(root, ['commit-tree', built.tree, '-p', parent, '-m', COMMIT_MESSAGE], readEnv)
    if (!made.ok) return { ok: false, reason: `git commit failed: ${made.err}` }
    const commit = made.out
    if (!git(root, ['update-ref', '-m', `commit: ${COMMIT_MESSAGE}`, ref, commit, parent], readEnv).ok) return { ok: false, reason: 'HEAD moved during the run' }
    if (record) recordCommit(root, env, commit)
    const refresh = (indexEnv, next) => { fs.copyFileSync(held.index, next); return git(root, ['reset', '-q', '--', ...built.files], indexEnv).ok }
    if (!publishIndex(root, readEnv, held, refresh)) return { ok: false, commit, files: built.files, pushed: false, reason: 'git index update failed after commit' }
    return { ok: true, commit, files: built.files }
  })
  if (!committed.ok || !committed.commit || !push) return committed.ok && committed.commit ? { ...committed, pushed: false } : committed
  const { commit, files } = committed
  const outgoing = git(root, ['rev-list', '--count', `origin/${preflight.target}..${commit}`], env).out
  if (outgoing !== '1') return { ok: false, commit, files, pushed: false, reason: `expected one outgoing commit, found ${outgoing || 'none'}` }
  if (beforePush) {
    try { beforePush(commit) } catch (error) { return { ok: false, commit, files, pushed: false, reason: `settlement record failed: ${safeMessage(error)}` } }
  }
  const pushed = git(root, ['push', '--quiet', 'origin', `${commit}:refs/heads/${preflight.target}`], env)
  if (!pushed.ok) return { ok: false, commit, files, pushed: false, reason: `git push failed: ${pushed.err}` }
  if (record) recordCommit(root, env, null)
  return { ok: true, commit, files, pushed: true }
}

export function runNightly(root, { push = false, dryRun = false, clone = false, env: baseEnv = process.env, distiller = null, suites = null, afterPush = null, engineRoot = ENGINE_ROOT } = {}) {
  if (clone && !push && !dryRun) return { ok: false, dry_run: dryRun, push, leak_patterns: null, steps: [], reason: 'preflight: --clone needs --push or --dry-run' }
  if (stateInsideVault(root)) return { ok: false, dry_run: dryRun, push, ...(clone ? { leak_patterns: null } : {}), steps: [], reason: 'preflight: alambic state dir is inside the vault' }
  const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-journal-'))
  const journal = path.join(journalDir, 'writes.jsonl')
  const env = { ...baseEnv, ALAMBIC_WRITE_JOURNAL: journal }
  try {
    return recordedNightly(root, { push, dryRun, clone, env, distiller, journal, suites, afterPush, engineRoot })
  } finally {
    fs.rmSync(journalDir, { recursive: true, force: true })
  }
}

function lockCommit(dir) {
  try { return readLock(dir)?.commit ?? null } catch { return undefined }
}

/** Runs one nightly under the harvest lock. A pushed run that holds the lock leaves its health record before it releases the lock. */
function recordedNightly(root, options) {
  const { push, dryRun, env, engineRoot } = options
  const trace = { locks: null, engineRoot }
  const locked = withHarvestLock(null, () => {
    const startedAt = new Date().toISOString()
    const keep = push && !dryRun
    const record = (raw) => {
      const report = redactDeep(raw)
      if (!keep) return report
      try {
        writeNightlyLast(env, nextRecord(readNightlyLast(env), { startedAt, report, locks: trace.locks }))
        return report
      } catch (error) {
        return { ...report, health_record_failed: safeMessage(error) }
      }
    }
    let report
    try { report = nightlyLocked(root, options, trace) } catch (error) {
      record({ ok: false, reason: `error: ${safeMessage(error)}` })
      if (error instanceof Error) error.message = redactCredentials(error.message)
      throw error
    }
    return record(report)
  })
  return locked.locked ? { ok: false, locked: true, ...(options.clone ? { leak_patterns: null } : {}), reason: 'another harvest or nightly run holds the lock' } : locked
}

function nightlyLocked(root, { push, dryRun, clone, env, distiller, journal, suites, afterPush }, trace) {
  if (clone) return runClone(root, { push, dryRun, env, distiller, journal, suites, afterPush, trace })
  const report = { ok: false, dry_run: dryRun, push, steps: [] }
  const preflight = nightlyPreflight(root, { push: push && !dryRun, commit: !dryRun, env })
  report.preflight = preflight
  if (!preflight.ok) return { ...report, reason: `preflight: ${preflight.reason}` }
  const displaced = gitPath(root, env, 'alambic-displaced')
  if (!displaced) return { ...report, reason: 'preflight: git rev-parse failed' }
  const kept = displacedEdits(displaced)
  if (kept.length) return { ...report, reason: 'preflight: concurrent edits preserved by an earlier run, resolve and delete them', paths: kept.slice(0, 20) }
  if (preflight.resumed && !seedJournal(root, env, journal, preflight.head, preflight.resumed)) return { ...report, reason: 'preflight: git diff failed' }
  return runSteps(root, { push, dryRun, env, distiller, journal, report, preflight, suites })
}

/**
 * Reads the eval suite names an engine declares in its own tests/run.sh text.
 * Comment lines are skipped. Anything it cannot read exactly is an error, so a gate never runs a partial list.
 */
export function declaredSuites(text) {
  const listed = text.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n')
  const declared = listed.match(/--suite\b/g)?.length || 0
  const parsed = [...listed.matchAll(/\beval --suite (["']?)([\w-]+)\1(?=[\s;&|)]|$)/g)].map((match) => match[2])
  if (!declared || parsed.length !== declared) return { error: declared ? 'unparsed eval suite declarations in tests/run.sh' : 'no eval suites declared in tests/run.sh' }
  return { suites: [...new Set(parsed)] }
}

function evalGate(root, env, suiteNames) {
  let suites = suiteNames
  if (suites && !(Array.isArray(suites) && suites.length && suites.every((name) => typeof name === 'string' && name))) return { name: 'evals', ok: false, suites: 0, error: 'the suite list must be a non-empty array of suite names' }
  if (!suites) {
    let listed
    try { listed = fs.readFileSync(path.join(ENGINE, 'tests/run.sh'), 'utf8') } catch { return { name: 'evals', ok: false, suites: 0, error: 'cannot read the engine tests/run.sh' } }
    const declared = declaredSuites(listed)
    if (declared.error) return { name: 'evals', ok: false, suites: 0, error: declared.error }
    suites = declared.suites
  }
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-evals-'))
  const isolated = Object.fromEntries(Object.entries(env).filter(([key]) => key !== 'TYPESAFE_API_KEY' && !key.startsWith('ALAMBIC_')))
  try {
    const failed = suites.filter((suite) => !cliStep(root, `eval ${suite}`, ['eval', '--suite', suite], { ...isolated, XDG_STATE_HOME: state }).ok)
    return { name: 'evals', ok: !failed.length, suites: suites.length, ran: suites, ...(failed.length ? { error: `failed suites: ${failed.join(', ')}` } : {}) }
  } finally {
    fs.rmSync(state, { recursive: true, force: true })
  }
}

function leakPatterns(root, env, { skipDefault = false } = {}) {
  const file = path.resolve(root, env.ALAMBIC_LEAK_PATTERNS_FILE || '.leak-patterns')
  if (!env.ALAMBIC_LEAK_PATTERNS_FILE && (skipDefault || !fs.lstatSync(file, { throwIfNoEntry: false }))) return { ok: true, file: null }
  try { fs.accessSync(file, fs.constants.R_OK); if (fs.statSync(file).isFile()) return { ok: true, file } } catch {}
  return { ok: false }
}

function harvestSteps(root, { dryRun, env, distiller, report }) {
  const scan = harvestScan(root, { dryRun, env })
  report.steps.push({ name: 'harvest-scan', ok: scan.ok, queued: scan.queued.length, excluded: scan.excluded, excluded_unknown_dir: scan.excluded_unknown_dir, ...(scan.error ? { error: scan.error } : {}) })
  if (resolveDistiller(distiller, env)) {
    const distilled = harvestDistill(root, { distiller, dryRun, env })
    report.steps.push({ name: 'harvest-distill', ok: distilled.ok, written: distilled.written.length, skipped: distilled.skipped, failed: distilled.failed.length, excluded: distilled.excluded, excluded_unknown_dir: distilled.excluded_unknown_dir, ...(distilled.error ? { error: distilled.error } : distilled.failed.length ? { error: distilled.failed[0].error } : {}) })
  } else report.steps.push({ name: 'harvest-distill', ok: true, skipped_reason: 'no distiller' })
}

function runSteps(root, { push, dryRun, env, distiller, journal, report, preflight, suites }) {
  const patterns = leakPatterns(root, env)
  if (!patterns.ok) return { ...report, reason: 'the leak pattern file is configured or present but is not a readable file', commit: null, pushed: false }
  harvestSteps(root, { dryRun, env, distiller, report })
  const gateEnv = { ...env, ...(patterns.file ? { ALAMBIC_LEAK_PATTERNS_FILE: patterns.file } : {}) }
  return publishSteps(root, { push, dryRun, env, gateEnv, journal, report, preflight, suites, record: true })
}

function publishSteps(root, { push, dryRun, env, gateEnv, journal, report, preflight, suites, record, beforePush = null }) {
  if (env.TYPESAFE_API_KEY && !dryRun) report.steps.push(cliStep(root, 'enrich', ['enrich', '--apply', '--max', '40', '--json'], env))
  else report.steps.push({ name: 'enrich', ok: true, skipped_reason: dryRun ? 'dry-run' : 'no TYPESAFE_API_KEY' })
  report.steps.push(cliStep(root, 'sidekick', ['sidekick', 'run', ...(dryRun ? ['--dry-run'] : ['--apply-all', '--max-freeform', '3']), '--max', '12', '--json'], env, sidekickCounts))
  const snapshot = dryRun ? null : publishableTree(root, env)
  if (snapshot && !snapshot.ok) return { ...report, reason: snapshot.reason, commit: null, pushed: false }
  const gates = (gateRoot) => [
    cliStep(gateRoot, 'validate', ['validate', '--mode', 'strict'], gateEnv),
    cliStep(gateRoot, 'lint', ['lint', '--check'], gateEnv),
    step(gateRoot, 'leak-scan', '/bin/bash', [path.join(ENGINE, 'tests/leak-scan.sh'), gateRoot], gateEnv),
    evalGate(gateRoot, gateEnv, suites),
  ]
  const checked = snapshot ? withExport(root, env, snapshot.tree, gates) : gates(root)
  if (!checked) return { ...report, reason: 'could not export the snapshot for the gates', commit: null, pushed: false }
  report.steps.push(...checked)
  const red = report.steps.filter((step) => !step.ok).map((step) => step.name)
  if (red.length) return { ...report, reason: `red gates: ${red.join(', ')}`, commit: null, pushed: false }
  if (dryRun) return { ...report, ok: true, commit: null, pushed: false }
  const result = nightlyCommit(root, { push, preflight, env, expectedTree: snapshot.tree, journal, record, beforePush })
  return { ...report, ...result }
}

const cloneDir = (env) => path.join(alambicStateDir(null, env), 'harvest', 'nightly-clone')

function withoutGitLocals(env) {
  const bare = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('GIT_')))
  const listed = spawnSync('git', ['rev-parse', '--local-env-vars'], { cwd: os.tmpdir(), env: bare, encoding: 'utf8' })
  if (listed.status !== 0) return null
  const locals = new Set([...listed.stdout.split('\n').filter(Boolean), 'GIT_NAMESPACE'])
  return { ...Object.fromEntries(Object.entries(env).filter(([key]) => !locals.has(key))), GIT_TERMINAL_PROMPT: '0' }
}

function unsafeClone(dir, env) {
  const listed = git(dir, ['ls-files', '-s', '-z'], env)
  if (!listed.ok) return 'clone: git ls-files failed'
  const linked = listed.out.split('\0').filter(Boolean).map((line) => ({ mode: line.slice(0, 6), file: line.slice(line.indexOf('\t') + 1) })).filter(({ mode }) => mode === '120000')
  if (linked.length) return `clone: tracked symbolic link at ${linked[0].file}`
  const real = fs.realpathSync.native(dir)
  for (const name of CLONE_GUARDED) {
    let resolved
    try { resolved = fs.realpathSync.native(path.join(dir, name)) } catch { continue }
    if (resolved !== path.join(real, name)) return `clone: ${name} resolves outside the clone`
  }
  return null
}

function readRegular(file) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    return fs.fstatSync(fd).isFile() ? fs.readFileSync(fd) : null
  } catch { return null } finally { if (fd !== undefined) fs.closeSync(fd) }
}

function copySessionDrafts(root, dir) {
  const copied = []
  for (const part of ['docs', 'docs/inbox', 'docs/inbox/ai']) if (!fs.lstatSync(path.join(root, part), { throwIfNoEntry: false })?.isDirectory()) return copied
  const target = path.join(dir, 'docs/inbox/ai')
  for (const name of fs.readdirSync(path.join(root, 'docs/inbox/ai')).filter((item) => /^harvest-.+\.md$/.test(item)).sort()) {
    const bytes = readRegular(path.join(root, 'docs/inbox/ai', name))
    if (!bytes) continue
    fs.mkdirSync(target, { recursive: true })
    if (fs.realpathSync.native(target) !== path.join(fs.realpathSync.native(dir), 'docs/inbox/ai')) throw new Error('the clone inbox resolves outside the clone')
    try { fs.writeFileSync(path.join(target, name), bytes, { flag: 'wx', mode: 0o600 }) } catch (error) {
      if (error.code === 'EEXIST') continue
      throw error
    }
    copied.push({ name, sha: digest(bytes) })
  }
  return copied
}

function archivedInClone(dir, copied) {
  const processed = path.join(dir, 'docs/inbox/ai/processed')
  let names = []
  try { names = fs.readdirSync(processed) } catch {}
  const drafts = []
  for (const { name, sha } of copied) {
    if (fs.lstatSync(path.join(dir, 'docs/inbox/ai', name), { throwIfNoEntry: false })) continue
    const base = name.replace(/\.md$/, '')
    const found = ['created', 'updated', 'noop'].flatMap((mode) => names.filter((item) => item === `${mode}-${base}.md` || (item.startsWith(`${mode}-${base}-`) && /^\d+\.md$/.test(item.slice(mode.length + base.length + 2)))).map((item) => ({ mode, item })))
      .find(({ item }) => { const bytes = readRegular(path.join(processed, item)); return bytes && digest(bytes) === sha })
    if (found) drafts.push({ path: `docs/inbox/ai/${name}`, sha, mode: found.mode })
  }
  return drafts
}

function archiveInVault(root, drafts, env) {
  const archived = []
  const failed = []
  for (const { path: relative, sha, mode } of drafts) {
    const bytes = readRegular(path.join(root, relative))
    if (!bytes || digest(bytes) !== sha) continue
    try { if (archiveInboxSource(root, relative, mode, sha, () => true, env)) archived.push(path.basename(relative)) } catch { failed.push(path.basename(relative)) }
  }
  return { archived, failed }
}

const pendingFile = (env, root) => path.join(alambicStateDir(null, env), 'harvest', `nightly-clone-pending-${digest(fs.realpathSync.native(root)).slice(0, 12)}.json`)

function writePending(env, root, record) {
  const file = pendingFile(env, root)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
}

function readPending(env, root) {
  let record
  try { record = JSON.parse(fs.readFileSync(pendingFile(env, root), 'utf8')) } catch (error) { return error.code === 'ENOENT' ? null : { invalid: true } }
  const valid = record && typeof record.root === 'string' && /^[0-9a-f]{40,64}$/.test(record.commit) && Number.isInteger(record.spent) && record.spent >= 0 && record.spent <= 1000
    && Array.isArray(record.drafts) && record.drafts.every((draft) => /^docs\/inbox\/ai\/harvest-[^/]+\.md$/.test(draft.path) && /^[0-9a-f]{64}$/.test(draft.sha) && ['created', 'updated', 'noop'].includes(draft.mode))
  return valid ? record : { invalid: true }
}

const removePending = (env, root) => fs.rmSync(pendingFile(env, root), { force: true })

function chargeSpent(env, spent, done) {
  try { if (spent > 0) consumeFreeformBudget(undefined, env, spent) } catch (error) { done.charge_failed = safeMessage(error) }
}

function cloneRepo(dir, remotes, env) {
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
  const lfsOff = ['-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false']
  const cloned = git(path.dirname(dir), ['clone', '--quiet', '-c', 'core.symlinks=false', ...lfsOff, '--', remotes.url, dir], env, STEP_TIMEOUT_MS)
  if (cloned.ok) remotes.pushUrls.forEach((pushUrl, index) => git(dir, ['remote', 'set-url', ...(index ? ['--add'] : []), '--push', 'origin', pushUrl], env))
  return cloned
}

function settlePrevious(root, remotes, dir, env) {
  const record = readPending(env, root)
  if (!record) return null
  if (record.invalid) { removePending(env, root); return { discarded: true, reason: 'unreadable record' } }
  try {
    const cloned = cloneRepo(dir, remotes, env)
    if (!cloned.ok) return { commit: record.commit, kept: true, error: `clone failed: ${cloned.err}` }
    if (!git(dir, ['merge-base', '--is-ancestor', record.commit, 'HEAD'], env).ok) { removePending(env, root); return { commit: record.commit, discarded: true } }
    const { ALAMBIC_WRITE_JOURNAL: _journal, ...vaultEnv } = env
    const settled = { commit: record.commit, settled: true }
    const archive = archiveInVault(root, record.drafts, vaultEnv)
    settled.archived = archive.archived
    if (archive.failed.length) settled.archive_failed = archive.failed
    chargeSpent(env, record.spent, settled)
    removePending(env, root)
    return settled
  } catch (error) {
    return { commit: record.commit, kept: true, error: safeMessage(error) }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function hostLeakFiles(root, patterns, env) {
  if (env.ALAMBIC_LEAK_ALLOW_FILE) return { patterns: patterns.file, allow: path.resolve(root, env.ALAMBIC_LEAK_ALLOW_FILE) }
  const allow = path.join(root, '.leak-allow')
  let allowFile = null
  try { if (fs.statSync(allow).isFile() && !git(root, ['ls-files', '--error-unmatch', '--', '.leak-allow'], env).ok) allowFile = allow } catch {}
  return { patterns: patterns.file, allow: allowFile }
}

/**
 * Budget promotions an attempt spent. The copy's date can roll over midnight
 * during the run, in which case its whole count belongs to the new date.
 */
export function budgetSpent(before, after) {
  const spent = after.date === before.date ? after.count - before.count : String(after.date) > String(before.date) ? after.count : 0
  return spent > 0 ? spent : 0
}

function readBudgetCopy(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { date: data.date, count: Number(data.count) || 0 }
  } catch { return { date: null, count: 0 } }
}

function cloneAttempt(root, remotes, dir, { push, dryRun, env, journal, suites, harvested, host, afterPush, trace }) {
  const report = { ok: false, dry_run: dryRun, push, clone: true, leak_patterns: host.patterns ? 'host' : 'none', steps: [...harvested] }
  try {
    const cloned = cloneRepo(dir, remotes, env)
    if (!cloned.ok) return { report: { ...report, reason: `clone failed: ${cloned.err}` } }
    trace.locks = { engine: lockCommit(trace.engineRoot), vault: lockCommit(dir) }
    const unsafe = unsafeClone(dir, env)
    if (unsafe) return { report: { ...report, reason: unsafe } }
    const copied = copySessionDrafts(root, dir)
    const budget = path.join(dir, '.git', 'alambic-freeform-budget.json')
    const real = freeformDailyBudget(undefined, env).file
    if (fs.existsSync(real)) { fs.copyFileSync(real, budget); fs.chmodSync(budget, 0o600) }
    const empty = path.join(dir, '.git', 'alambic-empty')
    fs.writeFileSync(empty, '')
    fs.writeFileSync(journal, '')
    const cloneEnv = { ...env, ALAMBIC_FREEFORM_BUDGET_FILE: budget, ALAMBIC_SOURCE_SIBLING_DIR: path.dirname(root) }
    const { date, count } = freeformDailyBudget(undefined, cloneEnv)
    const preflight = nightlyPreflight(dir, { push: push && !dryRun, commit: !dryRun, env: cloneEnv })
    report.preflight = preflight
    if (!preflight.ok) return { report: { ...report, reason: `preflight: ${preflight.reason}` } }
    const gateEnv = { ...cloneEnv, ALAMBIC_LEAK_PATTERNS_FILE: host.patterns || empty, ALAMBIC_LEAK_ALLOW_FILE: host.allow || empty }
    const settlement = () => ({ drafts: archivedInClone(dir, copied), spent: budgetSpent({ date, count }, readBudgetCopy(budget)) })
    let pending = null
    const beforePush = (commit) => {
      pending = settlement()
      writePending(env, root, { root: fs.realpathSync.native(root), commit, ...pending })
    }
    let result = publishSteps(dir, { push, dryRun, env: cloneEnv, gateEnv, journal, report, preflight, suites, record: false, beforePush })
    if (!result.ok) {
      const listed = result.pushed === false && /^git push failed/.test(result.reason || '') ? git(dir, ['ls-remote', remotes.pushUrls[0] || 'origin', `refs/heads/${preflight.target}`], cloneEnv) : { ok: false, out: '' }
      const tip = listed.ok ? listed.out.split(/\s/)[0] : ''
      const source = remotes.pushUrls[0] || 'origin'
      const advanced = Boolean(tip) && tip !== result.commit && tip !== preflight.head
        && git(dir, ['fetch', '--quiet', source, `refs/heads/${preflight.target}`], cloneEnv).ok
        && git(dir, ['merge-base', '--is-ancestor', result.commit, 'FETCH_HEAD'], cloneEnv).ok
      if (tip && (tip === result.commit || advanced)) {
        const { reason: _reason, ...landed } = result
        result = { ...landed, ok: true, pushed: true, push: 'landed after error' }
      } else {
        const race = Boolean(tip) && tip !== preflight.head
        if (race && pending) removePending(env, root)
        return { report: result, race }
      }
    }
    if (afterPush) afterPush(result)
    const { ALAMBIC_WRITE_JOURNAL: _journal, ...vaultEnv } = env
    const done = { ...result }
    const plan = pending || settlement()
    try {
      const archive = archiveInVault(root, plan.drafts, vaultEnv)
      done.archived = archive.archived
      if (archive.failed.length) done.archive_failed = archive.failed
    } catch (error) { done.archive_failed = [safeMessage(error)] }
    chargeSpent(env, plan.spent, done)
    if (pending) removePending(env, root)
    return { report: done }
  } catch (error) {
    return { report: { ...report, reason: `clone: ${safeMessage(error)}` } }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function originRemotes(root, env) {
  const read = (key) => git(root, ['config', '--get-all', key], env).out.split('\n').filter(Boolean)
  const local = (value) => (!path.isAbsolute(value) && fs.existsSync(path.resolve(root, value)) ? path.resolve(root, value) : value)
  const [url] = read('remote.origin.url').map(local)
  return url ? { url, pushUrls: read('remote.origin.pushurl').map(local) } : null
}

function runClone(root, { push, dryRun, env: baseEnv, distiller, journal, suites, afterPush, trace }) {
  const report = { ok: false, dry_run: dryRun, push, clone: true, leak_patterns: null, steps: [] }
  const dir = cloneDir(baseEnv)
  fs.rmSync(dir, { recursive: true, force: true })
  const env = withoutGitLocals(baseEnv)
  if (!env) return { ...report, reason: 'preflight: git rev-parse --local-env-vars failed' }
  const remotes = originRemotes(root, env)
  if (!remotes) return { ...report, reason: 'preflight: the vault has no origin remote' }
  if (remotes.pushUrls.length > 1) return { ...report, reason: 'preflight: more than one remote.origin.pushurl, a partial push could not be settled' }
  const trackedPatterns = git(root, ['ls-files', '--error-unmatch', '--', '.leak-patterns'], env).ok
  const patterns = leakPatterns(root, env, { skipDefault: trackedPatterns })
  if (!patterns.ok) return { ...report, reason: 'the leak pattern file is configured or present but is not a readable file', commit: null, pushed: false }
  report.leak_patterns = patterns.file ? 'host' : 'none'
  const settledPrevious = dryRun ? null : settlePrevious(root, remotes, dir, env)
  if (settledPrevious?.kept) return { ...report, reason: 'pending publication not settled', settled_previous: settledPrevious }
  const withSettled = (out) => (settledPrevious ? { ...out, settled_previous: settledPrevious } : out)
  harvestSteps(root, { dryRun, env, distiller, report })
  const attempt = () => cloneAttempt(root, remotes, dir, { push, dryRun, env, journal, suites, harvested: report.steps, host: hostLeakFiles(root, patterns, env), afterPush, trace })
  const first = attempt()
  if (!first.race) return withSettled(first.report)
  const second = attempt()
  return withSettled(second.race ? { ...second.report, reason: 'push race' } : second.report)
}
