/**
 * Nightly health record and the warnings every surface derives from it.
 * The record is written by a pushed nightly run that holds the harvest lock;
 * readers only compare it with the clock and the installed schedule.
 */
import fs from 'node:fs'
import path from 'node:path'
import { alambicStateDir } from './state-dir.mjs'
import { redactCredentials, redactDeep } from './engine-sync.mjs'

export const STALE_MS = 36 * 60 * 60 * 1000
export const ENGINE_DIRECTORY_HINT = 'see "Engine directory" in _meta/operations.md'

export const nightlyLastFile = (env = process.env) => path.join(alambicStateDir(null, env), 'harvest', 'nightly-last.json')

export function readNightlyLast(env = process.env) {
  try {
    const record = JSON.parse(fs.readFileSync(nightlyLastFile(env), 'utf8'))
    return record && typeof record === 'object' && !Array.isArray(record) ? redactDeep(record) : null
  } catch {
    return null
  }
}

export function writeNightlyLast(env, record) {
  const file = nightlyLastFile(env)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temporary, file)
}

/** Builds the next record. A run that never reached its clone keeps the earlier lock commits, and a red run keeps the last success time. */
export function nextRecord(previous, { startedAt, report, locks, now = new Date() }) {
  const ok = Boolean(report?.ok)
  return {
    version: 1,
    started_at: startedAt,
    result: ok ? 'ok' : 'red',
    reason: ok ? null : redactCredentials(report?.reason || 'failed').slice(0, 300),
    commit: report?.commit ?? null,
    pushed: Boolean(report?.pushed),
    last_success_at: ok ? now.toISOString() : previous?.last_success_at ?? null,
    engine_lock_commit: locks?.engine !== undefined && locks ? locks.engine : previous?.engine_lock_commit ?? null,
    vault_lock_commit: locks?.vault !== undefined && locks ? locks.vault : previous?.vault_lock_commit ?? null,
  }
}

const short = (commit) => String(commit).slice(0, 12)

/** Install time of the schedule recorded for this vault, or null. */
export async function scheduleInstalled(root, env = process.env) {
  const { scheduleRecorded } = await import('./setup.mjs')
  return scheduleRecorded(root, env)
}

export function nightlyWarnings(record, { now = Date.now(), installedAt = now } = {}) {
  if (!record) return now - installedAt > STALE_MS ? [`scheduled but no run recorded since ${new Date(installedAt).toISOString().slice(0, 10)}`] : []
  const warnings = []
  if (record.result === 'red') warnings.push(`the last nightly run was red${record.reason ? `: ${redactCredentials(record.reason)}` : ''} (started ${record.started_at})`)
  const success = Date.parse(record.last_success_at)
  if (!Number.isFinite(success)) warnings.push('no nightly success is recorded')
  else if (now - success > STALE_MS) warnings.push(`the last nightly success is older than 36 h (${record.last_success_at})`)
  return warnings
}

export function engineBehind(record) {
  if (!record?.engine_lock_commit || !record?.vault_lock_commit || record.engine_lock_commit === record.vault_lock_commit) return null
  return `the engine was behind the vault's lock at the last nightly run (engine ${short(record.engine_lock_commit)}, vault ${short(record.vault_lock_commit)}); ${ENGINE_DIRECTORY_HINT}`
}

/** Health lines for status, doctor, session and the MCP health tool. Quiet when no schedule is installed. */
export async function loopHealth(root, { env = process.env, now = Date.now() } = {}) {
  const record = readNightlyLast(env)
  const installedAt = await scheduleInstalled(root, env)
  const scheduled = installedAt !== null
  return { record, scheduled, warnings: scheduled ? nightlyWarnings(record, { now, installedAt }) : [], engine_behind: engineBehind(record) }
}
