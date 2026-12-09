import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const LOCK_FILE = '_meta/engine.lock.json'
const EXTRA_FILES = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.github/workflows/alambic-sidekick-daily.yml']
const VAULT_DATA = [
  '_meta/enrich-ledger.json',
  '_meta/technical-attention-policy.json',
  '_meta/youtube-knowledge-sources.tsv',
  LOCK_FILE,
]
const VAULT_DATA_DIRS = ['_meta/evals/']
const USAGE = 'usage: _meta/engine-sync.sh [--from DIR] [--check] [--overwrite-local]'

class Refusal extends Error {}

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')
const modeText = (mode) => `0${(mode & 0o777).toString(8)}`

export const samePath = (a, b, caseInsensitive) => (caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b)

const detectCaseInsensitive = (root) => {
  const forced = process.env.ALAMBIC_ENGINE_SYNC_CASE
  if (forced === 'insensitive') return true
  if (forced === 'sensitive') return false
  return fs.existsSync(path.join(root, '_META'))
}

export const inSet = (relative) => {
  const folded = relative.toLowerCase()
  if (VAULT_DATA.some((entry) => entry.toLowerCase() === folded) || VAULT_DATA_DIRS.some((dir) => folded.startsWith(dir))) return false
  return relative.startsWith('_meta/') || EXTRA_FILES.includes(relative)
}

const safeRelative = (relative) => {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.includes('\\') || relative.includes('\0')) return false
  return path.posix.normalize(relative) === relative && !relative.split('/').includes('..') && relative !== '.'
}

const git = (cwd, args, options = {}) => execFileSync('git', args, { cwd, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'], ...options })

const parseTree = (output) => {
  const entries = new Map()
  for (const record of output.toString('utf8').split('\0')) {
    if (!record) continue
    const match = /^(\d+) (\w+) [0-9a-f]+\t(.*)$/s.exec(record)
    if (!match) throw new Refusal(`unreadable git entry: ${record}`)
    const [, mode, type, relative] = match
    if (!inSet(relative)) continue
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) throw new Refusal(`unsupported tracked entry (symlink or submodule): ${relative}`)
    if (!safeRelative(relative)) throw new Refusal(`unsafe tracked path: ${relative}`)
    entries.set(relative, mode === '100755' ? '0755' : '0644')
  }
  return entries
}

export const readLock = (root, { dropOutsideSet = false } = {}) => {
  const file = path.join(root, LOCK_FILE)
  if (!fs.existsSync(file)) return null
  const text = fs.readFileSync(file, 'utf8')
  let lock
  try {
    lock = JSON.parse(text)
  } catch {
    throw new Refusal(`${LOCK_FILE} is not valid JSON`)
  }
  if (!lock || lock.version !== 1 || (lock.source !== undefined && typeof lock.source !== 'string') || typeof lock.commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(lock.commit) || !lock.files || typeof lock.files !== 'object' || Array.isArray(lock.files)) {
    throw new Refusal(`${LOCK_FILE} has an unexpected shape`)
  }
  const dropped = []
  for (const [relative, entry] of Object.entries(lock.files)) {
    if (!safeRelative(relative) || !inSet(relative)) {
      if (!dropOutsideSet) throw new Refusal(`${LOCK_FILE} lists a path outside the engine set: ${relative}`)
      dropped.push(relative)
      delete lock.files[relative]
      continue
    }
    if (!entry || typeof entry.sha256 !== 'string' || !/^0[0-7]{3}$/.test(entry.mode)) throw new Refusal(`${LOCK_FILE} has a malformed entry: ${relative}`)
  }
  Object.defineProperty(lock, 'dropped', { value: dropped, enumerable: false })
  return lock
}

const lstat = (file) => {
  try {
    return fs.lstatSync(file)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

const describeFile = (root, relative) => {
  const stat = lstat(path.join(root, relative))
  if (!stat) return { missing: true }
  if (!stat.isFile()) return { notFile: true }
  return { sha256: sha256(fs.readFileSync(path.join(root, relative))), mode: modeText(stat.mode) }
}

export const lockDrift = (root, lock) => {
  const drifted = []
  for (const [relative, entry] of Object.entries(lock.files)) {
    const actual = describeFile(root, relative)
    if (actual.missing) drifted.push(`${relative} (missing)`)
    else if (actual.notFile) drifted.push(`${relative} (not a regular file)`)
    else {
      const reasons = []
      if (actual.sha256 !== entry.sha256) reasons.push('content differs')
      if (actual.mode !== entry.mode) reasons.push(`mode ${actual.mode}, locked ${entry.mode}`)
      if (reasons.length) drifted.push(`${relative} (${reasons.join(', ')})`)
    }
  }
  return drifted
}

export const engineStatus = (root) => {
  try {
    const lock = readLock(root)
    if (!lock) return { locked: false, files: 0, drifted: [] }
    return { locked: true, commit: lock.commit, files: Object.keys(lock.files).length, drifted: lockDrift(root, lock) }
  } catch (error) {
    return { locked: true, files: 0, drifted: [error instanceof Refusal ? error.message : `engine lock unreadable: ${error.code || error.message}`] }
  }
}

const resolveSource = (from) => {
  const candidate = from || process.env.ALAMBIC_ENGINE_SOURCE || path.join(os.homedir(), 'work', 'alambic')
  let resolved
  try {
    resolved = fs.realpathSync(candidate)
  } catch {
    throw new Refusal(`engine source not found: ${candidate}`)
  }
  let top
  try {
    top = fs.realpathSync(git(resolved, ['rev-parse', '--show-toplevel']).toString('utf8').trim())
  } catch {
    throw new Refusal(`engine source is not a git checkout: ${resolved}`)
  }
  if (top !== resolved) throw new Refusal(`engine source must be the root of its git checkout: ${resolved}`)
  return resolved
}

export const normalizeRemote = (value) => {
  const text = value.trim()
  let normalized
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      const url = new URL(text)
      normalized = `${url.protocol}//${url.host}${url.pathname}`
    } catch {
      return ''
    }
  } else if (/^[^/@\s]+@[^/:\s]+:/.test(text) || /^[^/@\s]+:[^/\s]/.test(text)) {
    const slash = text.indexOf('/')
    const at = (slash < 0 ? text : text.slice(0, slash)).lastIndexOf('@')
    normalized = text.slice(at + 1)
  } else {
    return ''
  }
  return normalized.replace(/\/+$/, '').replace(/\.git$/, '')
}

const REDACT_LIMIT = 64 * 1024
const SCHEME = /^[a-z][a-z0-9+.-]*$/i

const stripUrlUserinfo = (token) => {
  const at = token.lastIndexOf('@')
  if (at < 0) return token
  let from = token.indexOf('://')
  while (from >= 0 && from < at) {
    let start = from
    while (start > 0 && /[a-z0-9+.-]/i.test(token[start - 1])) start -= 1
    const colon = token.indexOf(':', from + 3)
    const slash = token.indexOf('/', from + 3)
    const slashed = slash >= 0 && slash < at
    if (SCHEME.test(token.slice(start, from)) && (!slashed || (colon >= 0 && colon < slash))) return `${token.slice(0, from + 3)}${token.slice(at + 1)}`
    from = token.indexOf('://', from + 3)
  }
  return token
}

const stripScpUserinfo = (token) => {
  const lead = token.startsWith('(') ? 1 : 0
  const colon = token.indexOf(':', lead)
  const at = token.lastIndexOf('@')
  if (colon <= lead || at < colon + 2) return token
  const user = token.slice(lead, colon)
  const secret = token.slice(colon + 1, at)
  if (user.includes('/') || user.includes('@') || secret.includes('/')) return token
  const rest = token.slice(at + 1)
  const hostEnd = rest.indexOf(':')
  if (hostEnd < 1 || /[/@]/.test(rest.slice(0, hostEnd))) return token
  return token.slice(0, lead) + rest
}

/**
 * Strips URL userinfo and scp-style `user:secret@` credentials from free text such as a git error.
 * Linear in the input: only the last 64 KB is kept, whitespace and quotes split tokens, and each token is scanned a fixed number of times.
 */
export const redactCredentials = (text) => {
  let value = String(text)
  let prefix = ''
  if (value.length > REDACT_LIMIT) {
    value = value.slice(-REDACT_LIMIT)
    const boundary = value.search(/[\s'"]/)
    value = boundary < 0 ? '' : value.slice(boundary)
    prefix = '[truncated] '
  }
  return prefix + value.split(/(\s+|['"])/).map((token, index) => {
    if (index % 2 === 1 || !token.includes('@')) return token
    const stripped = stripUrlUserinfo(token)
    return stripped === token && !token.includes('://') ? stripScpUserinfo(token) : stripped
  }).join('')
}

/** Redacts every string in a JSON-like value. */
export const redactDeep = (value) => {
  if (typeof value === 'string') return redactCredentials(value)
  if (Array.isArray(value)) return value.map(redactDeep)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item)]))
  return value
}

const sourceId = (source) => {
  let remote = ''
  try {
    remote = normalizeRemote(git(source, ['config', '--get', 'remote.origin.url']).toString('utf8'))
  } catch {
    remote = ''
  }
  return remote
}

const isRemote = (id) => typeof id === 'string' && id !== '' && !path.isAbsolute(id)

const head = (source) => git(source, ['rev-parse', 'HEAD']).toString('utf8').trim()

const trackedSet = (source, treeish) => parseTree(git(source, ['ls-tree', '-r', '-z', treeish]))

const check = (root, from) => {
  const lock = readLock(root)
  if (!lock) throw new Refusal(`no ${LOCK_FILE}: run _meta/engine-sync.sh first`)
  const problems = lockDrift(root, lock).map((entry) => `drifted from lock: ${entry}`)
  if (from) {
    const source = resolveSource(from)
    const current = head(source)
    if (current !== lock.commit) problems.push(`source head ${current} is not the locked commit ${lock.commit}`)
    let tree
    try {
      tree = trackedSet(source, lock.commit)
    } catch (error) {
      if (error instanceof Refusal) throw error
      throw new Refusal(`locked commit ${lock.commit} is not in the source`)
    }
    for (const relative of tree.keys()) if (!lock.files[relative]) problems.push(`in source at locked commit, not in lock: ${relative}`)
    for (const [relative, entry] of Object.entries(lock.files)) {
      if (!tree.has(relative)) {
        problems.push(`locked but absent from source at locked commit: ${relative}`)
        continue
      }
      if (tree.get(relative) !== entry.mode) problems.push(`mode differs from source at locked commit: ${relative}`)
      const blob = git(source, ['show', `${lock.commit}:${relative}`])
      if (sha256(blob) !== entry.sha256) problems.push(`content differs from source at locked commit: ${relative}`)
    }
  }
  return problems
}

const guardedTarget = (root, relative) => {
  const target = path.join(root, relative)
  let current = root
  const parts = relative.split('/')
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part)
    const stat = lstat(current)
    if (!stat) return target
    if (!stat.isDirectory()) throw new Refusal(`refusing to write through a non-directory or symlink: ${path.relative(root, current)}`)
  }
  return target
}

const writeAtomic = (target, buffer, mode) => {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const temp = `${target}.sync-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  try {
    fs.writeFileSync(temp, buffer, { mode: 0o600, flag: 'wx' })
    fs.chmodSync(temp, parseInt(mode, 8))
    fs.renameSync(temp, target)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

const sync = (root, { from, overwriteLocal, caseInsensitive = detectCaseInsensitive(root) }) => {
  const source = resolveSource(from)
  if (git(source, ['status', '--porcelain', '--untracked-files=no']).toString('utf8').trim()) {
    throw new Refusal(`engine source has uncommitted tracked changes: ${source}`)
  }
  const commit = head(source)
  const sourceName = sourceId(source)
  const previous = readLock(root, { dropOutsideSet: overwriteLocal })
  if (previous?.dropped.length) {
    process.stderr.write(`engine-sync: warning: dropped lock entries outside the engine set: ${previous.dropped.join(', ')}\n`)
  }
  const incoming = new Map()
  for (const [relative, mode] of trackedSet(source, commit)) {
    incoming.set(relative, { mode, buffer: git(source, ['cat-file', 'blob', `${commit}:${relative}`]) })
  }
  const blocked = []
  for (const relative of new Set([...incoming.keys(), ...Object.keys(previous?.files || {})])) {
    if (describeFile(root, relative).notFile) blocked.push(relative)
  }
  if (blocked.length) {
    throw new Refusal([`refusing to sync, not a regular file in this vault:`, ...blocked.map((entry) => `  - ${entry}`)].join('\n'))
  }
  const lockedFor = (relative) => {
    if (!previous) return undefined
    if (previous.files[relative]) return previous.files[relative]
    const key = caseInsensitive ? Object.keys(previous.files).find((entry) => samePath(entry, relative, true)) : undefined
    return key ? previous.files[key] : undefined
  }
  if (previous) {
    const collisions = []
    for (const [relative, { buffer }] of incoming) {
      if (lockedFor(relative)) continue
      const actual = describeFile(root, relative)
      if (!actual.missing && actual.sha256 !== sha256(buffer)) collisions.push(relative)
    }
    if (collisions.length) {
      throw new Refusal([`refusing to sync, files not owned by the engine lock differ from the source (--overwrite-local does not apply; move or delete them):`, ...collisions.map((entry) => `  - ${entry}`)].join('\n'))
    }
  }
  const conflicts = []
  if (!overwriteLocal) {
    if (!previous) conflicts.push('first sync: no engine lock in this vault')
    else if (isRemote(previous.source) && isRemote(sourceName) && previous.source !== sourceName) {
      conflicts.push(`first sync from this source (locked to ${previous.source}, source is ${sourceName})`)
    }
    for (const [relative, { mode, buffer }] of incoming) {
      const actual = describeFile(root, relative)
      if (actual.missing) continue
      const locked = lockedFor(relative)
      if (actual.sha256 === sha256(buffer) && actual.mode === mode) continue
      if (locked ? actual.sha256 !== locked.sha256 || actual.mode !== locked.mode : actual.sha256 !== sha256(buffer) || actual.mode !== mode) {
        conflicts.push(`${relative} (local differs from ${locked ? 'lock' : 'source, not locked'})`)
      }
    }
    for (const relative of Object.keys(previous?.files || {})) {
      if (incoming.has(relative) || [...incoming.keys()].some((entry) => samePath(entry, relative, caseInsensitive))) continue
      const actual = describeFile(root, relative)
      const locked = previous.files[relative]
      if (!actual.missing && (actual.sha256 !== locked.sha256 || actual.mode !== locked.mode)) conflicts.push(`${relative} (local differs from lock, removed upstream)`)
    }
  }
  if (conflicts.length) {
    throw new Refusal([`refusing to sync, rerun with --overwrite-local to replace:`, ...conflicts.map((entry) => `  - ${entry}`)].join('\n'))
  }
  const removed = Object.keys(previous?.files || {}).filter((relative) => ![...incoming.keys()].some((entry) => samePath(entry, relative, caseInsensitive)))
  const targets = new Map([...incoming.keys()].map((relative) => [relative, guardedTarget(root, relative)]))
  for (const relative of removed) guardedTarget(root, relative)
  let written = 0
  let deleted = 0
  const files = {}
  for (const [relative, { mode, buffer }] of [...incoming].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const actual = describeFile(root, relative)
    const sha = sha256(buffer)
    if (actual.sha256 !== sha || actual.mode !== mode) {
      writeAtomic(targets.get(relative), buffer, mode)
      written += 1
    }
    files[relative] = { sha256: sha, mode }
  }
  const incomingReal = new Set([...targets.values()].map((target) => fs.realpathSync(target)))
  for (const relative of removed) {
    const target = path.join(root, relative)
    const actual = describeFile(root, relative)
    if (!actual.missing) {
      if (incomingReal.has(fs.realpathSync(target))) continue
      if (actual.sha256 !== previous.files[relative].sha256) {
        process.stderr.write(`engine-sync: warning: kept ${relative}, its content differs from the lock\n`)
        continue
      }
      fs.rmSync(target, { force: true })
      deleted += 1
    }
    for (let dir = path.dirname(target); dir !== root && dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
      try {
        fs.rmdirSync(dir)
      } catch {
        break
      }
    }
  }
  writeAtomic(path.join(root, LOCK_FILE), `${JSON.stringify({ version: 1, ...(sourceName ? { source: sourceName } : {}), commit, files }, null, 2)}\n`, '0644')
  return `engine-sync: ${commit.slice(0, 12)}: ${written} written, ${Object.keys(files).length - written} unchanged, ${deleted} removed`
}

export const main = (argv, root) => {
  const args = [...argv]
  let from = ''
  let checkOnly = false
  let overwriteLocal = false
  while (args.length) {
    const arg = args.shift()
    if (arg === '--check') checkOnly = true
    else if (arg === '--overwrite-local') overwriteLocal = true
    else if (arg === '--from') {
      from = args.shift() || ''
      if (!from) throw new Error(USAGE)
    } else throw new Error(USAGE)
  }
  if (checkOnly && overwriteLocal) throw new Error(USAGE)
  try {
    if (checkOnly) {
      const problems = check(root, from)
      if (problems.length) {
        process.stderr.write(`engine-sync: check failed\n${problems.map((entry) => `  - ${entry}`).join('\n')}\n`)
        return 1
      }
      process.stdout.write('engine-sync: check ok\n')
      return 0
    }
    process.stdout.write(`${sync(root, { from, overwriteLocal })}\n`)
    return 0
  } catch (error) {
    if (error instanceof Refusal) {
      process.stderr.write(`engine-sync: ${error.message}\n`)
      return 1
    }
    throw error
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'))
  try {
    process.exitCode = main(process.argv.slice(2), root)
  } catch (error) {
    process.stderr.write(`engine-sync: ${error.message}\n`)
    process.exitCode = 2
  }
}
