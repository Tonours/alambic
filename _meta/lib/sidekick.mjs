import crypto from 'node:crypto'
import fs from 'node:fs'
import { alambicStateDir } from './state-dir.mjs'
import path from 'node:path'
import { buildGraph } from './graph-builder.mjs'
import { checkGraphLint } from './graph-linter.mjs'
import { runLivingLoopPulse } from './loop-pulse.mjs'
import {
  applyFreeformPromote,
  applyIndexEntry,
  applyStructuralWikilink,
  archiveExpired,
  consumeFreeformBudget,
  freeformDailyBudget,
  judgeFreeformContent,
  judgeFreeformNote,
  judgeFreshStamp,
  judgeIndexEntry,
  judgeStaleSuccessor,
  judgeStructuralLink,
  archiveNoop,
  isSessionOrigin,
  isSessionText,
  postApplyHealth,
  readInboxReceipt,
  readRaw,
  reviewGate,
  sha256,
  oneLine,
} from './promotion-judge.mjs'
import { bumpMetrics } from './harvest.mjs'
import { askJev, noul } from './typesafe-judge.mjs'
import { buildManifest, createdDate, invalidateManifest, listStagedMarkdown, queryVault, validateVault } from './vault.mjs'
import { writeChecked, writeTrace } from './write-journal.mjs'
import { parseMarkdownText } from './frontmatter.mjs'

function stateDir() {
  return alambicStateDir()
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
}

function atomicJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temporary, file)
}

const SNAPSHOT_DIRS = ['kb', 'ref', 'docs/inbox/ai/processed']
const GUARD_TTL_MS = 7 * 24 * 60 * 60 * 1000

function snapshotVault(root, drafts = []) {
  const files = new Map()
  for (const draft of drafts) {
    const file = path.join(root, draft)
    try {
      const stat = fs.statSync(file)
      if (stat.isFile()) files.set(file, { bytes: fs.readFileSync(file), mode: stat.mode & 0o777 })
    } catch {}
  }
  for (const dir of SNAPSHOT_DIRS) {
    let names = []
    try { names = fs.readdirSync(path.join(root, dir), { recursive: true }) } catch { continue }
    for (const name of names) {
      const file = path.join(root, dir, name)
      try {
        const stat = fs.statSync(file)
        if (stat.isFile()) files.set(file, { bytes: fs.readFileSync(file), mode: stat.mode & 0o777 })
      } catch {}
    }
  }
  return files
}

const sameBytes = (a, b) => a !== undefined && b !== undefined && a.bytes.equals(b.bytes)

/** The vault files an action wrote, as snapshot keys. A path outside the vault never matches. */
function ownPaths(root, written) {
  const own = new Set()
  let real = root
  try { real = fs.realpathSync(root) } catch {}
  for (const file of written) {
    for (const base of [root, real]) {
      const relative = path.relative(base, file)
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) own.add(path.join(root, relative))
    }
  }
  return own
}

function restoreVault(root, before, after, drafts, written) {
  const current = snapshotVault(root, drafts)
  const relative = (file) => path.relative(root, file)
  const own = ownPaths(root, written)
  const created = [...after.keys()].filter((file) => !before.has(file) && own.has(file))
  const rewritten = [...before.keys()].filter((file) => !sameBytes(before.get(file), after.get(file)) && own.has(file))
  for (const file of created) {
    if (current.has(file) && !sameBytes(current.get(file), after.get(file))) throw new Error(`restore conflict: ${relative(file)} changed after the action`)
  }
  for (const file of rewritten) {
    const now = current.get(file)
    if (after.has(file) ? !sameBytes(now, after.get(file)) : now !== undefined) throw new Error(`restore conflict: ${relative(file)} changed after the action`)
  }
  for (const file of created) fs.rmSync(file, { force: true })
  for (const file of rewritten) {
    const original = before.get(file)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (!writeChecked(file, after.has(file) ? after.get(file).bytes : null, original.bytes)) throw new Error(`restore conflict: ${relative(file)} changed during the restore`)
    fs.chmodSync(file, original.mode)
  }
  invalidateManifest(root)
}

/** Test seam: `afterApply` runs between the post-apply snapshot and the health check. */
export const hooks = { afterApply: null, duringApply: null }

function applyGuarded(root, apply, drafts = []) {
  const before = snapshotVault(root, drafts)
  let result
  let thrown = null
  const written = new Set()
  writeTrace.sink = written
  try { result = apply() } catch (error) { thrown = error } finally { writeTrace.sink = null }
  hooks.duringApply?.()
  const after = snapshotVault(root, drafts)
  hooks.afterApply?.()
  const health = thrown ? null : postApplyHealth(root)
  if (health?.ok) return { result, health, rolledBack: false }
  const error = oneLine(thrown ? thrown.message : health.first_error)
  try {
    restoreVault(root, before, after, drafts, written)
  } catch (failure) {
    return { result, health, error, rolledBack: true, restoreError: oneLine(failure.message) }
  }
  return { result, health, error, rolledBack: true, restored: postApplyHealth(root) }
}

function rolledBackAction(action, guarded) {
  const { health, restored, error, restoreError } = guarded
  return { ...action, applied: false, rolled_back: true, error, health, ...(restoreError ? { restore_error: restoreError } : { restored_health: restored }) }
}

function rollbackFile() {
  return path.join(stateDir(), 'sidekick', 'rolled-back.json')
}

function readRolledBack() {
  try {
    const parsed = JSON.parse(fs.readFileSync(rollbackFile(), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch { return {} }
}

function writeRolledBack(root, entries) {
  const kept = Object.fromEntries(Object.entries(entries).filter(([draft]) => fs.existsSync(path.join(root, draft))))
  ensureDir(path.dirname(rollbackFile()))
  atomicJson(rollbackFile(), kept)
}

function guardActive(entry, digest) {
  const age = Date.now() - Date.parse(entry?.at)
  return Boolean(entry) && typeof entry === 'object' && entry.sha256 === digest && Number.isFinite(age) && age < GUARD_TTL_MS
}

/**
 * Autonomous shadow sidekick run (v2).
 *
 * - structural: wikilink co-occurrence + index entries + stale→successor
 * - freeform: oracle-gated promote from docs/inbox (update-first, daily budget)
 */
const NOOP_ORACLE_FAILURES = {
  structural_link: new Set(['both_active']),
  stale_successor: new Set(['missing_successor_link']),
}
const DEDUPE_COVERAGE_MIN = 0.7
const DEDUPE_REQUEST_CAP = 30
const DEDUPE_NO_REQUEST = new Set(['no_candidates', 'disabled', 'credential_missing', 'invalid_configuration', 'invalid_request', 'unsafe_input', 'sdk_missing'])
const EXPIRY_DAYS = 30
const EXPIRY_CAP = 20
const DAY_MS = 24 * 60 * 60 * 1000
const DRAFT_BYTE_CHECKS = ['parse_ok', 'no_secrets', 'has_type', 'has_summary', 'has_sources', 'sources_not_placeholder', 'has_tags', 'body_min', 'refuse_patterns', 'inbox_lane']
const HOST_DEPENDENT_CHECKS = ['sources_inspectable', 'budget_ok', 'update_or_unique']

export function isNoop(judgment) {
  const allowed = NOOP_ORACLE_FAILURES[judgment.class]
  const failed = Object.entries(judgment.oracles || {}).filter(([, value]) => !value).map(([key]) => key)
  return Boolean(allowed && failed.length && failed.every((key) => allowed.has(key)))
}

export function dedupeCanChange(judgment) {
  if (judgment.decision === 'review_required' || judgment.decision === 'noop') return false
  const failed = Object.entries(judgment.oracles || {}).filter(([, value]) => !value).map(([key]) => key)
  if (failed.length === 1 && failed[0] === 'update_or_unique') return true
  return failed.length === 0 && judgment.mode === 'create'
}

const AI_LANE = 'docs/inbox/ai/'
const MANUAL_LANE = 'docs/inbox/manual/'

/**
 * The sidekick promotes from the ai lane only. A manual note is a candidate
 * solely once a human accepted its current bytes with `review --inbox`.
 * A symlinked file or directory on the way never counts as in the lane.
 */
function inAutonomousLane(root, file) {
  const relative = path.relative(root, file).split(path.sep).join('/')
  if (!relative.startsWith(AI_LANE) && !relative.startsWith(MANUAL_LANE)) return false
  try {
    let current = root
    for (const part of relative.split('/')) {
      current = path.join(current, part)
      if (fs.lstatSync(current).isSymbolicLink()) return false
    }
    if (relative.startsWith(AI_LANE)) return true
    return readInboxReceipt(undefined, fs.readFileSync(file, 'utf8'))?.decision === 'accept'
  } catch {
    return false
  }
}

function awaitsReview(root, file) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    const { data } = parseMarkdownText(text)
    return isSessionOrigin(data, path.relative(root, file)) && readInboxReceipt(undefined, text)?.decision !== 'accept'
  } catch {
    return false
  }
}

function failedChecks(judgment) {
  return Object.entries(judgment.oracles || {}).filter(([, value]) => !value).map(([key]) => key)
}

/**
 * Decides whether a judged draft that stays in the inbox may be archived as dead.
 * Only a draft read and judged in this run, with a valid `created` older than the
 * expiry age, expires, and only on a failure that depends on its own bytes.
 * Returns { expire: true } or { keep: [reason, ...] }.
 */
function expiryVerdict(candidate, judgment, now) {
  if (candidate.text === null) return { keep: ['unreadable'] }
  if (!candidate.created) return { keep: ['no_valid_created'] }
  if (judgment.path.startsWith('docs/inbox/manual/')) return { keep: ['manual_inbox'] }
  if (judgment.session_origin || path.basename(judgment.path).startsWith('harvest-') || isSessionText(candidate.text)) return { keep: ['session_draft'] }
  if (Math.floor((now - candidate.created.getTime()) / DAY_MS) <= EXPIRY_DAYS) return { keep: ['too_recent'] }
  const failed = failedChecks(judgment)
  if (judgment.oracles?.parse_ok === false) return { expire: true }
  if (judgment.decision !== 'quarantine_ready') return { keep: ['not_quarantine_ready'] }
  if (failed.some((key) => DRAFT_BYTE_CHECKS.includes(key))) return { expire: true }
  const host = failed.filter((key) => HOST_DEPENDENT_CHECKS.includes(key))
  return { keep: host.length ? host : ['not_quarantine_ready'] }
}

function byCreated(a, b) {
  if (a.created && b.created) return a.created - b.created || a.order - b.order
  if (a.created || b.created) return a.created ? -1 : 1
  return a.order - b.order
}

export async function semanticDedupe(root, judgment, options = {}) {
  const summary = String(judgment.data?.summary || '')
  const hits = queryVault(root, summary, { limit: 5, manifest: buildManifest(root, false, { fresh: true }) })
    .filter((hit) => hit.path.startsWith('kb/') && hit.path !== 'kb/_index.md' && ['verified', 'accepted', 'draft'].includes(hit.status))
  if (!hits.length) return { ...judgment, semantic: { available: false, reason: 'no_candidates' } }
  const judged = await askJev({
    state: { candidate: { title: judgment.title, summary }, existing: hits.map((hit) => ({ path: hit.path, title: hit.title, summary: hit.summary })) },
    questions: Object.fromEntries(hits.map((_, index) => [`covers_${index}`, noul(`Does \`existing[${index}]\` already cover the main claim of \`candidate\`?`, {
      true: 'The existing note states the same durable claim, so the candidate should update it instead of creating a new note.',
      false: 'The candidate adds a distinct durable claim that deserves its own note.',
    })])),
  }, options)
  if (!judged.available) return { ...judgment, semantic: judged }
  const best = hits.map((hit, index) => ({ hit, probability: judged.answers[`covers_${index}`].noul })).sort((a, b) => b.probability - a.probability)[0]
  const update = best.probability >= DEDUPE_COVERAGE_MIN
  return {
    ...judgment,
    oracles: { ...judgment.oracles, update_or_unique: true },
    decision: 'auto_apply',
    mode: update ? 'update' : 'create',
    update_target: update ? best.hit.path : null,
    suggested_action: update ? `update ${best.hit.path}` : `create kb/${judgment.create_basename}.md`,
    reason: `oracle:freeform-v2+jev ${update ? `update ${best.hit.path}` : `create ${judgment.create_basename}`}`,
    semantic: { available: true, coverage: Math.round(best.probability * 1000) / 1000, latency_ms: judged.latency_ms },
  }
}

export async function runSidekick(root, {
  dryRun = true,
  applyStructural = false,
  applyFreeform = false,
  maxActions = 8,
  maxFreeform = 3,
  seedProposals = true,
  writePulse = true,
  semanticOptions = {},
} = {}) {
  const started = new Date().toISOString()
  const actions = []
  const noops = []
  const rejected = []
  const quarantined = []
  const reviewRequired = []
  let restoreFailure = null
  const applyAny = applyStructural || applyFreeform

  const preValidate = validateVault(root, { strict: true })
  if (!preValidate.ok) {
    return {
      version: 2,
      kind: 'sidekick-run',
      started,
      dry_run: dryRun || !applyAny,
      apply_structural: applyStructural,
      apply_freeform: applyFreeform,
      ok: false,
      aborted: 'pre-validate-failed',
      autonomy: autonomyModel(),
      validation: { ok: false, errors: preValidate.errors?.length || 0 },
      actions: [],
      message: 'Refuse to auto-edit while vault validation is red',
    }
  }

  buildGraph(root, { force: true, writeCache: true })
  const graphLint = checkGraphLint(root)
  const budget = freeformDailyBudget()

  // 1) Structural co-occurrence gaps
  for (const gap of graphLint.co_occurrence_gaps || []) {
    if (actions.length >= maxActions || restoreFailure) break
    const judgment = judgeStructuralLink(root, {
      sourcePath: gap.source,
      targetPath: gap.target,
      sharedTags: gap.shared_tags || [],
    })
    if (judgment.decision !== 'auto_apply') {
      (isNoop(judgment) ? noops : rejected).push(judgment)
      continue
    }
    const sourceBase = path.basename(gap.source, '.md')
    const targetBase = path.basename(gap.target, '.md')
    const planned = {
      type: 'structural_link',
      judgment,
      edits: [
        { path: gap.source, link: targetBase },
        { path: gap.target, link: sourceBase },
      ],
    }
    if (dryRun || !applyStructural) {
      actions.push({ ...planned, applied: false })
      continue
    }
    const guarded = applyGuarded(root, () => planned.edits.map((edit) => applyStructuralWikilink(root, edit.path, edit.link)))
    if (guarded.rolledBack) {
      actions.push(rolledBackAction(planned, guarded))
      if (guarded.restoreError) restoreFailure = guarded.restoreError
      if (guarded.restoreError || !guarded.restored.ok) break
      continue
    }
    writeOracleAudit(judgment.reason, { kind: 'structural_link', source: gap.source, target: gap.target })
    actions.push({ ...planned, applied: true, results: guarded.result, health: guarded.health })
  }

  // 2) Stale dependency → successor wikilink
  for (const item of graphLint.stale_invalidations || []) {
    if (actions.length >= maxActions || restoreFailure) break
    const judgment = judgeStaleSuccessor(root, {
      verifiedPath: item.verified_note,
      stalePath: item.stale_dependency,
    })
    if (judgment.decision !== 'auto_apply') {
      (isNoop(judgment) ? noops : rejected).push(judgment)
      continue
    }
    if (dryRun || !applyStructural) {
      actions.push({ type: 'stale_successor', judgment, applied: false })
      continue
    }
    const guarded = applyGuarded(root, () => applyStructuralWikilink(root, judgment.source, judgment.successor))
    if (guarded.rolledBack) {
      actions.push(rolledBackAction({ type: 'stale_successor', judgment }, guarded))
      if (guarded.restoreError) restoreFailure = guarded.restoreError
      if (guarded.restoreError || !guarded.restored.ok) break
      continue
    }
    writeOracleAudit(judgment.reason, { kind: 'stale_successor', source: judgment.source, target: judgment.successor })
    actions.push({ type: 'stale_successor', judgment, applied: true, result: guarded.result, health: guarded.health })
  }

  // 3) Missing index entries for active notes
  let indexRaw = fs.readFileSync(path.join(root, 'kb/_index.md'), 'utf8')
  for (const note of buildManifest(root, false, { fresh: true })) {
    if (actions.length >= maxActions || restoreFailure) break
    if (!note.path.startsWith('kb/') || note.path === 'kb/_index.md') continue
    if (!['verified', 'accepted'].includes(note.status)) continue
    if (indexRaw.includes(`[[${note.basename}]]`)) continue
    const judgment = judgeIndexEntry(root, note.path)
    if (judgment.decision !== 'auto_apply') {
      rejected.push(judgment)
      continue
    }
    if (dryRun || !applyStructural) {
      actions.push({ type: 'index_entry', judgment, applied: false })
      continue
    }
    const guarded = applyGuarded(root, () => applyIndexEntry(root, note.basename))
    if (guarded.rolledBack) {
      actions.push(rolledBackAction({ type: 'index_entry', judgment }, guarded))
      if (guarded.restoreError) restoreFailure = guarded.restoreError
      if (guarded.restoreError || !guarded.restored.ok) break
      continue
    }
    if (guarded.result.changed) indexRaw += `[[${note.basename}]]`
    writeOracleAudit(judgment.reason, { kind: 'index_entry', path: note.path })
    actions.push({ type: 'index_entry', judgment, applied: true, result: guarded.result, health: guarded.health })
  }

  // 4) Freeform inbox promote (oracle + daily budget)
  let freeformApplied = 0
  const rolledBackDrafts = readRolledBack()
  let remaining = budget.remaining
  const drafts = { judged: 0, promoted: 0, would_promote: 0, expired: 0, would_expire: 0, kept: 0, unreached: 0, noop: 0, kept_by_reason: {} }
  let retryGuardError = null
  const persistGuard = () => {
    try { writeRolledBack(root, rolledBackDrafts) } catch (error) { retryGuardError = oneLine(error instanceof Error ? error.message : error) }
  }
  const expired = []
  const wouldExpire = []
  let candidates = []
  let walking = false
  try {
    const staged = listStagedMarkdown(root)
      .filter((file) => !file.includes(`${path.sep}processed${path.sep}`))
      .filter((file) => inAutonomousLane(root, file))
    const recordNoop = (judgment) => {
      const result = dryRun || !applyFreeform ? null : archiveNoop(root, judgment)
      if (result?.ok && judgment.session_origin) bumpMetrics(null, { noop: 1 })
      noops.push({ ...judgment, applied: Boolean(result?.ok) })
    }
    const pending = staged.filter((file) => awaitsReview(root, file))
    for (const file of restoreFailure ? [] : pending) {
      const judgment = judgeFreeformNote(root, file, { freeformBudgetRemaining: remaining })
      if (judgment.decision === 'noop') recordNoop(judgment)
      else reviewRequired.push({ path: judgment.path, decision: 'review_required', suggested_action: `alambic review --inbox ${judgment.path} --decision accept|reject --reason TEXT` })
    }
    candidates = staged.filter((file) => !pending.includes(file)).map((file, order) => {
      let text = null
      try {
        text = fs.readFileSync(file, 'utf8')
      } catch {
        text = null
      }
      return { file, text, order, created: text === null ? null : createdDate(text) }
    }).sort(byCreated)
    walking = true
    const freeformWrites = !dryRun && applyFreeform
    const now = Date.now()
    let walkRemaining = remaining
    let promotions = 0
    let requests = 0
    let expiries = 0
    const keep = (reasons) => {
      drafts.kept += 1
      for (const reason of reasons) drafts.kept_by_reason[reason] = (drafts.kept_by_reason[reason] || 0) + 1
    }
    const settle = (candidate, judgment) => {
      const verdict = expiryVerdict(candidate, judgment, now)
      if (verdict.keep) return keep(verdict.keep)
      if (expiries >= EXPIRY_CAP) return keep(['expiry_cap'])
      expiries += 1
      if (!freeformWrites) {
        drafts.would_expire += 1
        wouldExpire.push(judgment.path)
        return undefined
      }
      let archived = null
      try {
        archived = archiveExpired(root, judgment.path, sha256(candidate.text))
      } catch {
        return keep(['archive_failed'])
      }
      if (!archived) return keep(['changed_since_judged'])
      drafts.expired += 1
      expired.push(judgment.path)
      return undefined
    }

    for (const candidate of candidates) {
      if (restoreFailure || promotions >= maxFreeform || walkRemaining <= 0) break
      const { file } = candidate
      const lexicalJudgment = candidate.text === null
        ? judgeFreeformNote(root, file, { freeformBudgetRemaining: walkRemaining })
        : judgeFreeformContent(root, file, candidate.text, { freeformBudgetRemaining: walkRemaining })
      let deduped = lexicalJudgment
      if (freeformWrites && dedupeCanChange(lexicalJudgment)) {
        if (requests >= DEDUPE_REQUEST_CAP) continue
        deduped = await semanticDedupe(root, lexicalJudgment, semanticOptions)
        if (!DEDUPE_NO_REQUEST.has(deduped.semantic?.reason)) requests += 1
      }
      drafts.judged += 1
      const judgment = reviewGate(deduped, candidate.text ?? '', undefined)
      if (judgment.decision === 'noop') {
        drafts.noop += 1
        recordNoop(judgment)
        continue
      }
      if (judgment.decision === 'review_required') {
        reviewRequired.push(judgment)
        keep(['awaiting_review'])
        continue
      }
      if (judgment.decision === 'reject') {
        rejected.push(judgment)
        settle(candidate, judgment)
        continue
      }
      if (judgment.decision === 'quarantine_ready') {
        quarantined.push(judgment)
        settle(candidate, judgment)
        continue
      }
      // auto_apply
      let draftSha
      try { draftSha = sha256(readRaw(root, judgment.path)) } catch {
        keep(['unreadable'])
        continue
      }
      if (guardActive(rolledBackDrafts[judgment.path], draftSha)) {
        reviewRequired.push({ path: judgment.path, decision: 'review_required', suggested_action: oneLine(`rolled back earlier (${rolledBackDrafts[judgment.path].error}); edit the draft, it is skipped until its content changes or 7 days pass`, 400) })
        keep(['rolled_back'])
        continue
      }
      if (!freeformWrites) {
        actions.push({ type: 'freeform_promote', judgment, applied: false })
        drafts.would_promote += 1
        promotions += 1
        walkRemaining -= 1
        continue
      }
      const guarded = applyGuarded(root, () => applyFreeformPromote(root, judgment), [judgment.path])
      const result = guarded.result
      if (guarded.rolledBack) {
        if (guarded.restored?.ok) {
          rolledBackDrafts[judgment.path] = { sha256: draftSha, error: guarded.error, at: new Date().toISOString() }
          persistGuard()
        }
        actions.push(rolledBackAction({ type: 'freeform_promote', judgment }, guarded))
        keep(['rolled_back'])
        if (guarded.restoreError) restoreFailure = guarded.restoreError
        if (guarded.restoreError || !guarded.restored.ok) break
        continue
      }
      if (!result.ok) {
        rejected.push({ ...judgment, apply_error: result.error })
        keep(['apply_failed'])
        continue
      }
      consumeFreeformBudget()
      remaining -= 1
      walkRemaining -= 1
      promotions += 1
      freeformApplied += 1
      drafts.promoted += 1
      if (judgment.session_origin) bumpMetrics(null, { promoted: 1 })
      writeOracleAudit(judgment.reason, { kind: 'freeform_promote', path: result.path })
      actions.push({ type: 'freeform_promote', judgment, applied: true, result, health: guarded.health })
      if (rolledBackDrafts[judgment.path]) {
        delete rolledBackDrafts[judgment.path]
        persistGuard()
      }
    }
    drafts.unreached = candidates.length - drafts.judged
  } catch (error) {
    if (walking) {
      drafts.unreached = candidates.length - drafts.judged
      drafts.error = error instanceof Error ? error.message : String(error)
    }
  }

  // 5) FRESH-2 aged stamps → pending noop proposals (advisory only: the
  // oracle flags, a human re-observes; nothing here ever auto-applies)
  try {
    const today = new Date().toISOString().slice(0, 10)
    const findings = []
    for (const note of buildManifest(root, false)) {
      if (!['verified', 'accepted'].includes(note.status)) continue
      if (!note.path.endsWith('.md')) continue
      let lines
      try {
        lines = fs.readFileSync(path.join(root, note.path), 'utf8').split('\n')
      } catch {
        rejected.push({ class: 'fresh_stamp', decision: 'reject', path: note.path, reason: 'oracle:fresh-stamp-v1 unreadable note, skipped' })
        continue
      }
      lines.forEach((text, index) => {
        for (const match of text.matchAll(/\(as of (\d{4}-\d{2}-\d{2})\)/g)) {
          // Skip doc examples inside code spans (odd backtick count before match).
          const before = text.slice(0, match.index)
          if ((before.match(/`/g) || []).length % 2 === 1) continue
          const judgment = judgeFreshStamp(root, { notePath: note.path, line: index + 1, stamp: match[1], today })
          if (judgment.decision === 'review') findings.push(judgment)
        }
      })
    }
    findings.sort((a, b) => a.stamp.localeCompare(b.stamp))
    for (const judgment of findings.slice(0, 3)) {
      if (actions.length >= maxActions) break
      let seeded = false
      try {
        seeded = seedProposals && !restoreFailure ? seedFreshProposal(judgment) : false
      } catch {
        rejected.push({ class: 'fresh_stamp', decision: 'reject', path: judgment.path, reason: 'oracle:fresh-stamp-v1 seed failed, skipped' })
        continue
      }
      actions.push({ type: 'fresh_review', judgment, applied: false, seeded })
    }
  } catch {
    // manifest unreadable: skip advisory scan, never fail the run
  }

  // 6) Hygiene pulse
  let pulse = null
  if (writePulse) {
    pulse = runLivingLoopPulse(root, {
      seedProposals: seedProposals && !restoreFailure && actions.some((a) => a.type === 'structural_link' && !a.applied),
      runEvals: false,
      aborted: restoreFailure ? 'restore-failed' : null,
      writeInbox: true,
      writePulseFile: true,
      maxProposals: 3,
    })
  }

  const postValidate = validateVault(root, { strict: true })
  const report = {
    version: 2,
    kind: 'sidekick-run',
    started,
    finished: new Date().toISOString(),
    dry_run: dryRun || !applyAny,
    apply_structural: applyStructural,
    apply_freeform: applyFreeform,
    ok: postValidate.ok && !restoreFailure,
    ...(restoreFailure ? { aborted: 'restore-failed', restore_failure: restoreFailure } : {}),
    ...(retryGuardError ? { retry_guard_error: retryGuardError } : {}),
    autonomy: autonomyModel(),
    freeform_budget: freeformDailyBudget(),
    counts: {
      actions: actions.length,
      applied: actions.filter((item) => item.applied).length,
      rolled_back: actions.filter((item) => item.rolled_back).length,
      noop: noops.length,
      rejected: rejected.length,
      quarantined: quarantined.length,
      review_required: reviewRequired.length,
      freeform_applied: freeformApplied,
    },
    freeform: drafts,
    expired,
    would_expire: wouldExpire,
    actions,
    rejected: rejected.slice(0, 25),
    quarantined: quarantined.slice(0, 20),
    review_required: reviewRequired.slice(0, 20).map(({ path: file, suggested_action: action }) => ({ path: file, suggested_action: action })),
    validation: { ok: postValidate.ok, notes: postValidate.notes, errors: postValidate.errors?.length || 0 },
    pulse: pulse ? {
      hygiene_ready: pulse.checklist?.hygiene_ready,
      pending_reviews: pulse.living_loop?.pending_reviews,
      generated_at: pulse.generated_at,
    } : null,
    next: buildSidekickNext(actions, quarantined, postValidate.ok, applyFreeform, restoreFailure),
  }

  try {
    const dir = path.join(stateDir(), 'sidekick')
    ensureDir(dir)
    const id = sha256(`${started}:${report.counts.applied}:${report.counts.actions}`).slice(0, 12)
    atomicJson(path.join(dir, `run-${started.slice(0, 10)}-${id}.json`), report)
  } catch {
    // ignore
  }

  return report
}

function autonomyModel() {
  return {
    model: 'oracle-gated-sidekick-v2',
    human_required_for: ['secret_exceptions', 'remote_push', 'unbounded_freeform'],
    auto_classes: [
      'structural_link',
      'stale_successor',
      'index_entry',
      'freeform_promote_budgeted',
      'fresh_review_pending',
      'oracle_audit',
      'hygiene_pulse',
    ],
  }
}

// Seed a pending (receipt-less) noop proposal for a FRESH finding. Same
// content hashes to the same file, so reruns dedupe naturally and reviewed
// proposals are never resurrected. Returns true only when newly written.
function seedFreshProposal(judgment) {
  ensureDir(path.join(stateDir(), 'proposals'))
  const proposal = {
    version: 1,
    action: 'noop',
    target: '',
    source_refs: [`${judgment.path}:${judgment.line}`, 'ref/knowledge-lifecycle-policy.md'],
    trust: 'trusted-local',
    // Stable across days (no age): same stamp rehashes to the same file.
    rationale: `oracle:fresh-stamp-v1 ${judgment.path}:${judgment.line} stamp ${judgment.stamp} — re-observe, convert to pointer, or retire`,
    preimage_sha256: '',
    patch: '',
  }
  const proposalSha256 = crypto.createHash('sha256').update(JSON.stringify(proposal)).digest('hex')
  const proposalFile = path.join(stateDir(), 'proposals', `${proposalSha256}.json`)
  if (fs.existsSync(proposalFile)) return false
  atomicJson(proposalFile, { ...proposal, mode: 'shadow', proposal_sha256: proposalSha256 })
  return true
}

// Audit log for an apply that already landed. This is not a human review
// receipt: it never writes proposals/ or reviews/, and the digest is computed
// with crypto before the file is created.
function writeOracleAudit(reason, meta) {
  const dir = path.join(stateDir(), 'sidekick', 'audits')
  ensureDir(dir)
  const payload = {
    version: 1,
    kind: 'oracle-audit',
    decision: 'auto_apply',
    reason: String(reason || '').slice(0, 500),
    applied_at: new Date().toISOString(),
    meta,
  }
  const id = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)
  const file = path.join(dir, `${payload.applied_at.slice(0, 10)}-${id}.json`)
  if (!fs.existsSync(file)) atomicJson(file, payload)
}

function buildSidekickNext(actions, quarantined, validationOk, applyFreeform, restoreFailure) {
  const next = []
  if (restoreFailure) next.push(`Undo failed, vault left as is: ${restoreFailure} — resolve by hand before the next apply`)
  if (!validationOk) next.push('Validation red after run — inspect errors before next apply')
  const applied = actions.filter((item) => item.applied).length
  if (applied) next.push(`Applied ${applied} action(s); retrieval/graph will refresh on next query`)
  for (const item of actions.filter((entry) => entry.rolled_back)) {
    const subject = oneLine(item.judgment?.path || item.judgment?.source || item.judgment?.class || item.type)
    next.push(`Rolled back ${item.type} ${subject}: ${item.error} — fix the source before the next apply`)
  }
  if (quarantined.length) {
    next.push(`${quarantined.length} inbox candidate(s) partial-ready (missing oracle) — leave staged`)
  }
  if (!applyFreeform) {
    next.push('Freeform promote available: sidekick run --apply-freeform (or --apply-all), budget ≤3/day')
  }
  next.push('Writer: local alambic nightly job per machine (setup --schedule --nightly-clone)')
  return next
}
