#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { createdDate, inboxHygiene } from '../lib/vault.mjs'

const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'))
const failures = []
const check = (condition, message) => {
  if (!condition) failures.push(message)
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-doctor-'))
const vault = path.join(temp, 'vault')
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ALAMBIC_') && key !== 'TYPESAFE_API_KEY')), HOME: path.join(temp, 'home'), XDG_STATE_HOME: path.join(temp, 'state') }
const cli = (...args) => spawnSync(process.execPath, [path.join(vault, '_meta/alambic.mjs'), ...args], { cwd: temp, env, encoding: 'utf8' })
const day = 24 * 60 * 60 * 1000
const draft = (relative, ageDays, head = '') => {
  const file = path.join(vault, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${head}# ${path.basename(relative, '.md')}\n\ncapture\n`)
  const when = new Date(Date.now() - ageDays * day)
  fs.utimesSync(file, when, when)
}

try {
  const init = spawnSync(process.execPath, [path.join(root, '_meta/alambic.mjs'), 'init', vault], { env, encoding: 'utf8' })
  if (init.status !== 0) throw new Error(`init failed: ${init.stderr}`)
  fs.cpSync(path.join(vault, '_meta/obsidian/defaults'), path.join(vault, '.obsidian'), { recursive: true })
  const absentVault = fs.mkdtempSync(path.join(temp, 'absent-'))
  fs.cpSync(vault, absentVault, { recursive: true })
  fs.rmSync(path.join(absentVault, '.obsidian'), { recursive: true })
  const absent = spawnSync(process.execPath, [path.join(absentVault, '_meta/alambic.mjs'), 'doctor', '--json'], { cwd: temp, env, encoding: 'utf8' })
  const absentReport = JSON.parse(absent.stdout || '{}')
  check(absent.status === 0 && absentReport.ok === true && absentReport.obsidian?.state === 'absent' && absentReport.obsidian?.installed === false, `a missing .obsidian/ must be optional (exit ${absent.status}): ${absent.stdout}${absent.stderr}`)
  check(absentReport.obsidian?.warnings?.some((w) => /not installed \(optional/.test(w)), `a missing .obsidian/ must warn: ${JSON.stringify(absentReport.obsidian)}`)
  const absentText = spawnSync(process.execPath, [path.join(absentVault, '_meta/alambic.mjs'), 'doctor'], { cwd: temp, env, encoding: 'utf8' })
  check(absentText.status === 0 && /^ {2}- warning: \.obsidian\/ is not installed \(optional/m.test(absentText.stdout), `doctor text must warn on a missing .obsidian/: ${absentText.stdout}`)
  fs.cpSync(path.join(absentVault, '_meta/obsidian/defaults'), path.join(absentVault, '.obsidian'), { recursive: true })
  fs.writeFileSync(path.join(absentVault, '.obsidian/community-plugins.json'), JSON.stringify(['some-plugin']))
  const bad = spawnSync(process.execPath, [path.join(absentVault, '_meta/alambic.mjs'), 'doctor', '--json'], { cwd: temp, env, encoding: 'utf8' })
  const badReport = JSON.parse(bad.stdout || '{}')
  check(bad.status === 1 && badReport.ok === false && badReport.obsidian?.state === 'failed' && badReport.obsidian?.issues?.some((i) => /community plugins/.test(i)), `a misconfigured .obsidian/ must still fail (exit ${bad.status}): ${bad.stdout}`)
  draft('docs/inbox/manual/fresh-capture.md', 0)
  draft('docs/inbox/manual/stale-capture.md', 20)
  draft('docs/inbox/ai/processed/rejected-old.md', 40)

  const json = cli('doctor', '--json')
  let report = {}
  try { report = JSON.parse(json.stdout) } catch { report = {} }
  check(json.status === 0 && report.ok === true, `doctor must stay green with a stale inbox (exit ${json.status}): ${json.stderr.trim()}`)
  const inbox = report.inbox || {}
  check(inbox.count === 2 && inbox.oldest_days === 20 && inbox.older_than_14_days === 1, `doctor --json inbox fields wrong: ${JSON.stringify(inbox)}`)
  check(Array.isArray(inbox.warnings) && inbox.warnings.length === 1 && /older than 14 days/.test(inbox.warnings[0]), `a stale inbox note must be a warning: ${JSON.stringify(inbox.warnings)}`)

  const text = cli('doctor')
  check(text.status === 0 && /^inbox: 2 staged, oldest 20 days, 1 older than 14 days$/m.test(text.stdout) && /^ {2}- warning: .*older than 14 days/m.test(text.stdout), `doctor text must show the inbox line and warning: ${text.stdout}`)

  fs.rmSync(path.join(vault, 'docs/inbox/manual/stale-capture.md'))
  const clean = JSON.parse(cli('doctor', '--json').stdout || '{}').inbox || {}
  check(clean.count === 1 && clean.older_than_14_days === 0 && clean.warnings?.length === 0, `a fresh inbox must report no warning: ${JSON.stringify(clean)}`)

  const isoDay = (ageDays) => new Date(Date.now() - ageDays * day).toISOString().slice(0, 10)
  const created = (...lines) => `---\n${lines.join('\n')}\n---\n`
  draft('docs/inbox/ai/dated-capture.md', 0, created(`created: ${isoDay(60)}`, 'type: finding'))
  const dated = JSON.parse(cli('doctor', '--json').stdout || '{}').inbox || {}
  check(dated.count === 2 && dated.oldest_days === 60 && dated.older_than_14_days === 1, `a fresh-mtime draft created 60 days ago must age 60 days: ${JSON.stringify(dated)}`)
  fs.rmSync(path.join(vault, 'docs/inbox/ai/dated-capture.md'))
  draft('docs/inbox/ai/quoted-capture.md', 0, created(`created: "${isoDay(30)}"`))
  const quoted = JSON.parse(cli('doctor', '--json').stdout || '{}').inbox || {}
  check(quoted.oldest_days === 30, `a quoted created date must be honoured: ${JSON.stringify(quoted)}`)
  fs.rmSync(path.join(vault, 'docs/inbox/ai/quoted-capture.md'))
  draft('docs/inbox/ai/no-frontmatter.md', 0)
  draft('docs/inbox/ai/impossible-day.md', 0, created('created: 2026-02-31'))
  draft('docs/inbox/ai/twice.md', 0, created('created: 2026-01-01', 'created: 2026-01-02'))
  draft('docs/inbox/ai/soon.md', 0, created('created: soon'))
  draft('docs/inbox/ai/late-block.md', 0, `# title\n\n${created('created: 2026-01-01')}`)
  const fallback = JSON.parse(cli('doctor', '--json').stdout || '{}').inbox || {}
  check(fallback.count === 6 && fallback.oldest_days === 0 && fallback.older_than_14_days === 0 && fallback.warnings?.length === 0, `absent or invalid created must fall back to mtime: ${JSON.stringify(fallback)}`)

  const scratch = path.join(temp, 'scratch')
  const put = (name, text) => {
    const file = path.join(scratch, 'docs/inbox/ai', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    return file
  }
  const midnight = Date.UTC(2026, 5, 10)
  put('today.md', created('created: 2026-06-10'))
  const early = inboxHygiene(scratch, { now: midnight - 60 * 60 * 1000 })
  check(early.count === 1 && early.oldest_days === 0 && early.warnings.length === 0, `a created date ahead of now must clamp to 0: ${JSON.stringify(early)}`)
  put('tomorrow.md', created('created: 2026-06-11'))
  const future = inboxHygiene(scratch, { now: midnight })
  check(future.count === 2 && future.oldest_days === 0 && future.older_than_14_days === 0, `a future created date must give age 0: ${JSON.stringify(future)}`)
  fs.rmSync(path.join(scratch, 'docs/inbox/ai/tomorrow.md'))
  const big = put('big.md', `${created('created: 2026-06-01')}${'x'.repeat(200 * 1024)}`)
  check(inboxHygiene(scratch, { now: midnight }).oldest_days === 9, 'a large note with a created date must still be aged from it')
  fs.rmSync(big)
  if (process.getuid?.() !== 0) {
    const locked = put('locked.md', created('created: 2026-01-01'))
    fs.utimesSync(locked, new Date(midnight - 2 * day), new Date(midnight - 2 * day))
    fs.chmodSync(locked, 0o000)
    const unreadableNote = inboxHygiene(scratch, { now: midnight })
    fs.chmodSync(locked, 0o600)
    check(unreadableNote.count === 2 && unreadableNote.oldest_days === 2 && !unreadableNote.warnings.some((w) => /scan failed/.test(w)), `an unreadable note must fall back to mtime: ${JSON.stringify(unreadableNote)}`)
  }

  const day0 = Date.UTC(2024, 1, 29)
  const withBlock = (...lines) => `---\n${lines.join('\n')}\n---\nbody\n`
  check(createdDate(withBlock('created: 2024-02-29'))?.getTime() === day0, 'leap day 2024-02-29 must be valid')
  check(createdDate('---\r\ncreated: 2024-02-29\r\n---\r\n')?.getTime() === day0, 'CRLF frontmatter must be valid')
  check(createdDate(withBlock('created: "2024-02-29"'))?.getTime() === day0, 'matching double quotes must be valid')
  check(createdDate(withBlock("created: '2024-02-29'"))?.getTime() === day0, 'matching single quotes must be valid')
  const invalid = {
    'non-leap 2026-02-29': withBlock('created: 2026-02-29'),
    'impossible 2026-02-31': withBlock('created: 2026-02-31'),
    'unpadded date': withBlock('created: 2026-2-3'),
    'trailing text': withBlock('created: 2026-01-01 x'),
    'missing closing fence': '---\ncreated: 2026-01-01\nbody\n',
    'indented key': withBlock('  created: 2026-01-01'),
    'body only': `---\ntype: x\n---\ncreated: 2026-01-01\n`,
    'BOM first line': `\uFEFF${withBlock('created: 2026-01-01')}`,
    'mismatched quotes': withBlock('created: "2026-01-01\''),
    'two lines': withBlock('created: 2026-01-01', 'created: 2026-01-02'),
    'space before colon': withBlock('created : 2026-01-01'),
  }
  for (const [name, text] of Object.entries(invalid)) check(createdDate(text) === null, `createdDate must reject ${name}`)

  check(/^engine: not locked$/m.test(text.stdout) && JSON.parse(json.stdout).engine?.locked === false, 'doctor must report an unlocked engine without a warning')
  const engineFile = '_meta/validate-kb.sh'
  const engineBytes = fs.readFileSync(path.join(vault, engineFile))
  const engineMode = (fs.statSync(path.join(vault, engineFile)).mode & 0o777).toString(8).padStart(4, '0')
  fs.writeFileSync(path.join(vault, '_meta/engine.lock.json'), JSON.stringify({
    version: 1,
    source: temp,
    commit: 'a'.repeat(40),
    files: { [engineFile]: { sha256: crypto.createHash('sha256').update(engineBytes).digest('hex'), mode: engineMode } },
  }))
  const locked = cli('doctor')
  check(locked.status === 0 && /^engine: locked, 1 files$/m.test(locked.stdout) && !/engine file drifted/.test(locked.stdout), `doctor must accept a matching lock: ${locked.stdout}`)
  fs.appendFileSync(path.join(vault, engineFile), '# local edit\n')
  const drifted = cli('doctor', '--json')
  const engine = JSON.parse(drifted.stdout || '{}').engine || {}
  check(drifted.status === 0 && engine.drifted?.length === 1 && engine.drifted[0].startsWith(engineFile), `doctor --json must list the drifted file without failing: ${JSON.stringify(engine)}`)
  const driftText = cli('doctor')
  check(driftText.status === 0 && new RegExp(`^ {2}- warning: engine file drifted from lock: ${engineFile}`, 'm').test(driftText.stdout), `doctor text must warn on a drifted file: ${driftText.stdout}`)
  fs.rmSync(path.join(vault, '_meta/engine.lock.json'))
  fs.mkdirSync(path.join(vault, '_meta/engine.lock.json'))
  const unreadable = cli('doctor')
  check(unreadable.status === 0 && /^ {2}- warning: engine file drifted from lock: engine lock unreadable/m.test(unreadable.stdout), `doctor must warn, not crash, on an unreadable lock (exit ${unreadable.status}): ${unreadable.stdout}${unreadable.stderr}`)

  fs.rmSync(path.join(vault, '_meta/engine.lock.json'), { recursive: true, force: true })
  const hour = 60 * 60 * 1000
  const stateRoot = path.join(temp, 'state', 'alambic')
  const lastFile = path.join(stateRoot, 'harvest', 'nightly-last.json')
  const manifestFile = path.join(stateRoot, 'setup.json')
  const iso = (ageHours) => new Date(Date.now() - ageHours * hour).toISOString()
  const record = (extra = {}) => ({ version: 1, started_at: iso(1), result: 'ok', reason: null, commit: null, pushed: false, last_success_at: iso(1), engine_lock_commit: null, vault_lock_commit: null, ...extra })
  const seed = (value) => {
    fs.mkdirSync(path.dirname(lastFile), { recursive: true })
    fs.writeFileSync(lastFile, JSON.stringify(value))
  }
  const schedule = (installed) => {
    fs.mkdirSync(stateRoot, { recursive: true })
    if (installed) fs.writeFileSync(manifestFile, JSON.stringify({ version: 1, vault, items: [{ id: 'launchd:schedule', harnesses: ['launchd'], kind: 'schedule', type: 'file', target: path.join(temp, 'no-such-plist') }] }))
    else fs.rmSync(manifestFile, { force: true })
  }
  const surfaces = () => ({
    status: cli('status'),
    doctor: cli('doctor'),
    session: cli('session', '--json', 'strict second brain'),
  })
  const mentions = (out, pattern) => Object.entries(out).filter(([, result]) => pattern.test(result.stdout)).map(([name]) => name).sort()
  const all = ['doctor', 'session', 'status']

  schedule(true)
  seed(record({ result: 'red', reason: 'red gates: validate' }))
  let seen = surfaces()
  check(JSON.stringify(mentions(seen, /nightly health: .*red gates: validate/)) === JSON.stringify(all), `a red last run must show its reason on status, doctor and session: ${JSON.stringify(mentions(seen, /nightly health/))}`)
  check(seen.doctor.status === 0, `a nightly warning must not change the doctor exit code: ${seen.doctor.status}`)
  check(/^ {2}- warning: .*nightly health: .*red gates: validate/m.test(seen.doctor.stdout), `doctor must print the nightly warning as a warning line: ${seen.doctor.stdout}`)
  check(JSON.parse(cli('doctor', '--json').stdout || '{}').nightly?.warnings?.length === 1, 'doctor --json must carry the nightly warnings')

  seed(record({ last_success_at: iso(37) }))
  seen = surfaces()
  check(JSON.stringify(mentions(seen, /nightly health: .*older than 36 h/)) === JSON.stringify(all), `a success older than 36 h must be reported on all surfaces: ${JSON.stringify(mentions(seen, /nightly health/))}`)
  seed(record({ last_success_at: iso(35) }))
  check(mentions(surfaces(), /nightly health/).length === 0, 'a success within 36 h must stay silent')
  seed(record())
  check(mentions(surfaces(), /nightly health/).length === 0, 'a fresh success must stay silent')

  schedule(false)
  seed(record({ result: 'red', reason: 'red gates: validate', last_success_at: iso(100) }))
  check(mentions(surfaces(), /nightly health/).length === 0, 'without an installed schedule nothing is reported')

  const behind = { engine_lock_commit: 'a'.repeat(40), vault_lock_commit: 'b'.repeat(40) }
  seed(record(behind))
  seen = surfaces()
  check(JSON.stringify(mentions(seen, /behind the vault's lock.*Engine directory/)) === JSON.stringify(['doctor', 'status']), `differing lock commits must be reported by status and doctor: ${JSON.stringify(mentions(seen, /behind/))}`)
  check(seen.doctor.status === 0, 'engine drift against the lock must stay a warning')
  seed(record({ engine_lock_commit: 'a'.repeat(40), vault_lock_commit: 'a'.repeat(40) }))
  check(mentions(surfaces(), /behind the vault/).length === 0, 'equal lock commits must stay silent')
  seed(record({ engine_lock_commit: 'a'.repeat(40) }))
  check(mentions(surfaces(), /behind the vault/).length === 0, 'a record without both lock commits must stay silent')

  schedule(true)
  fs.rmSync(lastFile, { force: true })
  const installedAgo = (hours) => { const when = new Date(Date.now() - hours * hour); fs.utimesSync(manifestFile, when, when) }
  installedAgo(37)
  seen = surfaces()
  check(JSON.stringify(mentions(seen, /nightly health: scheduled but no run recorded since \d{4}-\d{2}-\d{2}/)) === JSON.stringify(all), `a schedule that never ran must be reported after 36 h: ${JSON.stringify(mentions(seen, /nightly health/))}`)
  check(seen.doctor.status === 0, 'a missing record must stay a doctor warning')
  installedAgo(1)
  check(mentions(surfaces(), /nightly health/).length === 0, 'a schedule installed 1 h ago with no record is quiet')
  installedAgo(37)
  fs.writeFileSync(manifestFile, JSON.stringify({ version: 1, vault: path.join(temp, 'another-vault'), items: [{ id: 'launchd:schedule', harnesses: ['launchd'], kind: 'schedule', type: 'file', target: path.join(temp, 'no-such-plist') }] }))
  installedAgo(37)
  check(mentions(surfaces(), /nightly health/).length === 0, 'a schedule recorded for another vault is quiet')
  schedule(false)

  const feedbackFile = path.join(stateRoot, 'feedback', 'agent-counts.json')
  fs.mkdirSync(path.dirname(feedbackFile), { recursive: true })
  fs.writeFileSync(feedbackFile, JSON.stringify({ version: 1, hit: 3, miss: 0, stale: 0, wrong: 0 }))
  check(cli('feedback', '--status', 'hit').status === 0, 'feedback on an older count file must succeed')
  const oldCounts = JSON.parse(fs.readFileSync(feedbackFile, 'utf8'))
  check(oldCounts.hit === 4 && !('since' in oldCounts), `an older count file with counts keeps since unknown: ${JSON.stringify(oldCounts)}`)
  const oldStatus = cli('status').stdout
  check(/agent feedback: total=4 .* since unknown on this machine/.test(oldStatus), `status must render a missing since as unknown: ${oldStatus}`)
  fs.writeFileSync(feedbackFile, JSON.stringify({ version: 1, hit: 0, miss: 0, stale: 0, wrong: 0 }))
  check(cli('feedback', '--status', 'hit').status === 0, 'feedback on an empty count file must succeed')
  check(JSON.parse(fs.readFileSync(feedbackFile, 'utf8')).since === new Date().toISOString().slice(0, 10), 'an empty count file gets since on its first write')
  fs.writeFileSync(feedbackFile, JSON.stringify({ version: 1, hit: 3, miss: 0, stale: 0, wrong: 0 }))
  fs.rmSync(feedbackFile)
  check(cli('feedback', '--status', 'hit').status === 0, 'feedback must succeed')
  const firstCounts = JSON.parse(fs.readFileSync(feedbackFile, 'utf8'))
  check(firstCounts.since === new Date().toISOString().slice(0, 10), `the first write sets since: ${JSON.stringify(firstCounts)}`)
  fs.writeFileSync(feedbackFile, JSON.stringify({ ...firstCounts, since: '2020-01-02' }))
  check(cli('feedback', '--status', 'miss').status === 0, 'second feedback must succeed')
  check(JSON.parse(fs.readFileSync(feedbackFile, 'utf8')).since === '2020-01-02', 'a later write keeps since')
  check(/agent feedback: .* since 2020-01-02 on this machine/.test(cli('status').stdout), `status must print since with "on this machine": ${cli('status').stdout}`)
  const humanFile = path.join(stateRoot, 'feedback', 'counts.json')
  const evalFile = path.join(stateRoot, 'feedback', 'eval-counts.json')
  fs.writeFileSync(humanFile, JSON.stringify({ version: 1, hit: 2, miss: 0, stale: 0, wrong: 0 }))
  fs.writeFileSync(evalFile, JSON.stringify({ version: 1, hit: 1, miss: 0, stale: 0, wrong: 0, since: '2021-03-04' }))
  fs.writeFileSync(feedbackFile, JSON.stringify({ version: 1, hit: 0, miss: 0, stale: 0, wrong: 0 }))
  const mixed = cli('status').stdout
  check(/^human feedback: total=2 .* since unknown on this machine$/m.test(mixed), `the human line must render an old file as unknown: ${mixed}`)
  check(/^eval feedback: total=1 .* since 2021-03-04 on this machine$/m.test(mixed), `the eval line must print its since: ${mixed}`)
  check(/^agent feedback: total=0 \(does not count toward apply gate\)$/m.test(mixed), `a zero-sum file without since shows nothing: ${mixed}`)
  fs.writeFileSync(feedbackFile, JSON.stringify({ version: 1, hit: 3, miss: 0, stale: 0, wrong: 0, since: '2020-05-06' }))
  check(cli('feedback', '--status', 'hit').status === 0, 'feedback on a file with since and counts must succeed')
  const keptSince = JSON.parse(fs.readFileSync(feedbackFile, 'utf8'))
  check(keptSince.since === '2020-05-06' && keptSince.hit === 4, `since is kept next to counts: ${JSON.stringify(keptSince)}`)
  fs.rmSync(humanFile)
  fs.rmSync(evalFile)

  const dueNote = (name, reviewAfter, status = 'verified') => fs.writeFileSync(path.join(vault, 'kb', `${name}.md`), `---\ntype: finding\nstatus: ${status}\nsummary: "Review due fixture ${name}"\nsources:\n  - "https://docs.example.org/${name}"\ncreated: 2020-01-01\nupdated: 2020-01-01\nreview_after: ${reviewAfter}\ntags:\n  - fixture\n---\n\n# ${name}\n\nBody for ${name}.\n`)
  for (const [index, name] of ['due-a', 'due-b', 'due-c', 'due-d', 'due-e', 'due-f', 'due-g'].entries()) dueNote(name, `2021-0${7 - index}-01`)
  dueNote('due-stale', '2019-01-01', 'stale')
  dueNote('due-later', '2999-01-01')
  const dueOut = cli('status').stdout
  const listed = [...dueOut.matchAll(/^ {2}- (kb\/due-[a-z]+\.md) \(review_after (\d{4}-\d{2}-\d{2})\)$/gm)].map((match) => match[1])
  check(JSON.stringify(listed) === JSON.stringify(['kb/due-g.md', 'kb/due-f.md', 'kb/due-e.md', 'kb/due-d.md', 'kb/due-c.md']), `status must list five review-due notes, oldest review_after first: ${JSON.stringify(listed)}`)
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}

if (failures.length) {
  for (const failure of failures) process.stderr.write(`doctor tests: ${failure}\n`)
  process.exit(1)
}
process.stdout.write('doctor tests: ok\n')
