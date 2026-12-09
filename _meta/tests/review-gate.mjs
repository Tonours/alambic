#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'

const root = path.resolve(process.argv[2] || '.')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-review-gate-'))
const vault = path.join(temp, 'vault')
const state = path.join(temp, 'state')
process.env.ALAMBIC_STATE_DIR = state
process.env.ALAMBIC_TYPESAFE_AUDIT_FILE = path.join(temp, 'typesafe-audit.jsonl')
delete process.env.XDG_STATE_HOME
delete process.env.TYPESAFE_API_KEY

const judge = await import(path.join(root, '_meta/lib/promotion-judge.mjs'))
const { dedupeCanChange, runSidekick, semanticDedupe } = await import(path.join(root, '_meta/lib/sidekick.mjs'))
const { harvestStatus } = await import(path.join(root, '_meta/lib/harvest.mjs'))
const { displacedEdits, moveChecked } = await import(path.join(root, '_meta/lib/write-journal.mjs'))
const cli = (argv) => spawnSync(process.execPath, [path.join(root, '_meta/alambic.mjs'), ...argv], { encoding: 'utf8', env: { ...process.env, ALAMBIC_ROOT: vault } })

const body = 'The lexical cache must keep raw fields and sources because stale entries crash queries after an upgrade. '.repeat(3)
const kbNote = (name, text) => fs.writeFileSync(path.join(vault, 'kb', name), `---\ntype: finding\nstatus: verified\nsummary: "${name} durable note for the review gate tests"\nsources:\n  - "https://docs.example.org/${name}"\ncreated: 2026-09-01\nupdated: 2026-09-01\ntags:\n  - retrieval\n---\n\n# ${name}\n\n${text}\n`)
const inbox = (name, { summary, text = body, origin = true, sources = ['codex:s1', 'https://docs.example.org/cache'] }) => {
  const file = path.join(vault, 'docs/inbox/ai', name)
  fs.writeFileSync(file, `---\ntype: finding\nstatus: draft\nsummary: "${summary}"\nsources:\n${sources.map((source) => `  - "${source}"`).join('\n')}\n${origin ? 'origin: session-harvest\ntrust: untrusted-session-data\n' : ''}created: 2026-09-24\nupdated: 2026-09-24\ntags:\n  - retrieval\n---\n\n# ${summary.slice(0, 40)}\n\n${text}\n`)
  return file
}
const rel = (file) => path.relative(vault, file)

try {
  fs.mkdirSync(path.join(vault, 'kb'), { recursive: true })
  fs.mkdirSync(path.join(vault, 'ref'), { recursive: true })
  fs.mkdirSync(path.join(vault, 'docs/inbox/ai'), { recursive: true })
  fs.mkdirSync(path.join(vault, '_meta'), { recursive: true })
  fs.copyFileSync(path.join(root, '_meta/note.schema.json'), path.join(vault, '_meta/note.schema.json'))
  for (const file of ['CLAUDE.md', 'AGENTS.md', 'README.md']) fs.writeFileSync(path.join(vault, file), '# t\n')
  fs.writeFileSync(path.join(vault, 'package.json'), '{}\n')
  fs.writeFileSync(path.join(vault, 'kb/_index.md'), '---\ntype: reference\nstatus: verified\nupdated: 2026-09-01\ntags:\n  - index\n---\n\n# Index\n\n## Active durable notes\n\n- [[unrelated-topic]]\n- [[capture-quarantine-before-kb]]\n- [[adr-alambic-autonomous-oracle-sidekick]]\n')
  fs.copyFileSync(path.join(root, 'ref/knowledge-health.base'), path.join(vault, 'ref/knowledge-health.base'))
  kbNote('capture-quarantine-before-kb.md', 'Capture goes to the inbox first and waits for the judge before any durable write. '.repeat(2))
  kbNote('adr-alambic-autonomous-oracle-sidekick.md', 'The sidekick applies only oracle-gated changes with a daily budget and receipts. '.repeat(2))
  kbNote('unrelated-topic.md', 'Gardening notes about tomatoes and watering schedules in summer. '.repeat(3))

  const session = inbox('harvest-2026-09-24-codex-s1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades' })
  const pending = judge.judgeFreeformNote(vault, session, { freeformBudgetRemaining: 3 })
  assert.equal(pending.decision, 'review_required', JSON.stringify(pending.oracles))
  assert.equal(pending.session_origin, true)
  assert.equal(dedupeCanChange(pending), false, 'Jev is never asked about a pending session note')
  const forced = await semanticDedupe(vault, { ...pending, decision: 'auto_apply', mode: 'create' }, { enabled: true, env: {}, client: { async systemOne(request) { return { model: 'jev', usage: {}, answers: Object.fromEntries(Object.keys(request.questions).map((id) => [id, { type: 'noul', noul: 0.1 }])) } } } })
  assert.equal(judge.reviewGate(forced, fs.readFileSync(session, 'utf8')).decision, 'review_required', 're-gate after Jev keeps review_required')
  assert.equal(judge.applyFreeformPromote(vault, { ...pending, decision: 'auto_apply', mode: 'create' }).error, 'review-required', 'apply refuses a forged auto_apply')

  const renamed = inbox('plain-name.md', { summary: 'Qwerty plonk rule for the zanzibar cache warmer path', sources: ['https://docs.example.org/x'], origin: false })
  assert.notEqual(judge.judgeFreeformNote(vault, renamed).decision, 'review_required', 'a note without session markers keeps the normal path')
  fs.rmSync(renamed)
  const sourceOnly = inbox('sourced.md', { summary: 'Blorp rule for the zanzibar cache warmer path again', origin: false })
  assert.equal(judge.judgeFreeformNote(vault, sourceOnly).decision, 'review_required', 'a claude:/codex:/pi: source alone marks session origin')
  assert.equal(judge.isSessionOrigin({}, 'docs/inbox/ai/harvest-x.md'), true, 'harvest- basename marks session origin')

  assert.throws(() => judge.reviewInbox(vault, rel(session), { decision: 'reject', reason: 'oracle: ok' }), /must not start with oracle:/)
  assert.throws(() => judge.reviewInbox(vault, rel(session), { decision: 'reject', reason: '  ORACLE: ok', tty: true }), /must not start with oracle:/)
  const inboxReviews = fs.existsSync(path.join(state, 'reviews')) ? fs.readdirSync(path.join(state, 'reviews')).filter((name) => name.endsWith('.json')) : []
  assert.equal(inboxReviews.length, 0, `an oracle-prefixed inbox reason must not write a receipt, got ${inboxReviews.join(',')}`)
  assert.throws(() => judge.reviewInbox(vault, rel(session), { decision: 'accept', reason: 'looks right' }), /interactive terminal/)
  const refused = cli(['review', '--inbox', rel(session), '--decision', 'accept', '--reason', 'ok', '--json'])
  assert.notEqual(refused.status, 0, 'CLI accept without a TTY is refused')
  assert.throws(() => judge.reviewInbox(vault, '../outside.md', { decision: 'reject', reason: 'x' }), /expects docs\/inbox/)

  const updateDraft = inbox('harvest-2026-09-24-codex-s2.md', { summary: 'capture-quarantine-before-kb.md durable note for the review gate tests' })
  const derived = (rel) => rel.startsWith('_meta/.cache') || rel === '_meta/derived-graph.json'
  const treeText = () => JSON.stringify([vault, state].flatMap((dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String) : [])
    .filter((relPath) => !derived(relPath) && fs.statSync(path.join(dir, relPath)).isFile()).sort()
    .map((relPath) => [dir, relPath, fs.readFileSync(path.join(dir, relPath), 'utf8')])))
  const beforePreview = treeText()
  const createPreview = cli(['review', '--inbox', rel(session), '--json'])
  assert.equal(createPreview.status, 0, createPreview.stderr)
  const createPlan = JSON.parse(createPreview.stdout).plan
  assert.equal(createPlan?.action, 'create', createPreview.stdout)
  assert.match(createPlan.target, /^kb\/[a-z0-9-]+\.md$/)
  assert.ok(createPlan.reason && createPlan.diff_bytes > 0, 'a create plan names its reason and diff size')
  const updatePreview = cli(['review', '--inbox', rel(updateDraft), '--json'])
  const updatePlan = JSON.parse(updatePreview.stdout).plan
  assert.deepEqual([updatePlan?.action, updatePlan?.target], ['update', 'kb/capture-quarantine-before-kb.md'], updatePreview.stdout)
  assert.ok(updatePlan.reason && updatePlan.diff_bytes > 0, 'an update plan names its reason and diff size')
  const textPreview = cli(['review', '--inbox', rel(updateDraft)])
  assert.equal(textPreview.status, 0, textPreview.stderr)
  for (const line of [/^plan: update kb\/capture-quarantine-before-kb\.md$/m, /^reason: oracle:freeform-v2 /m, /^diff: \d+ bytes$/m, /^decision: pending/m]) assert.match(textPreview.stdout, line)
  assert.match(cli(['review', '--inbox', rel(session)]).stdout, /^plan: create kb\/[a-z0-9-]+\.md$/m)
  assert.equal(treeText(), beforePreview, 'previewing the promotion plan must not change any file before the decision')
  fs.rmSync(updateDraft)

  const accepted = judge.reviewInbox(vault, rel(session), { decision: 'accept', reason: 'verified the retention rule', tty: true })
  assert.equal(accepted.receipt.reviewer, 'human:alambic-review')
  assert.equal(accepted.plan?.action, 'create', 'the decision report carries the promotion plan')
  assert.equal(judge.reviewInbox(vault, rel(session), { decision: 'accept', reason: 'again', tty: true }).idempotent, true)
  assert.throws(() => judge.reviewInbox(vault, rel(session), { decision: 'reject', reason: 'changed my mind' }), /immutable/)
  const receiptFile = path.join(state, 'reviews', `inbox-${accepted.receipt.inbox_sha256}.json`)
  assert.equal(fs.statSync(receiptFile).mode & 0o777, 0o400)

  const unlocked = judge.judgeFreeformNote(vault, session)
  assert.equal(unlocked.decision, 'auto_apply', JSON.stringify(unlocked))
  fs.appendFileSync(session, '\nEdited after review.\n')
  assert.equal(judge.judgeFreeformNote(vault, session).decision, 'review_required', 'an edit after accept needs a new receipt')
  assert.equal(judge.applyFreeformPromote(vault, { ...unlocked }).error, 'review-required', 'apply re-checks the bytes it reads')
  const original = fs.readFileSync(session, 'utf8').replace('\nEdited after review.\n', '')
  fs.writeFileSync(session, original)

  const applied = judge.applyFreeformPromote(vault, judge.judgeFreeformNote(vault, session))
  assert.equal(applied.ok, true, JSON.stringify(applied))
  const created = fs.readFileSync(path.join(vault, applied.path), 'utf8')
  assert.equal(Buffer.byteLength(created), createPlan.diff_bytes, 'the create plan must report the bytes the promotion writes')
  assert.match(created, /^reviewed_by: human:alambic-review$/m)
  assert.match(created, new RegExp(`^reviewed_at: ${accepted.receipt.reviewed_at.slice(0, 10)}$`, 'm'))
  assert.equal(fs.existsSync(session), false, 'promoted source leaves the inbox')

  const target = path.basename(applied.path)
  const dup = inbox('harvest-2026-09-24-codex-s2.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades' })
  const noop = judge.judgeFreeformNote(vault, dup)
  assert.equal(noop.decision, 'noop', `${noop.decision} ${noop.reason}`)
  assert.equal(noop.update_target, `kb/${target}`)
  const judgedDup = fs.readFileSync(dup, 'utf8')
  fs.writeFileSync(`${dup}.save`, `${judgedDup}\nCorrection saved after the judge ran.\n`)
  fs.renameSync(`${dup}.save`, dup)
  assert.equal(judge.archiveNoop(vault, noop).error, 'changed-since-judged', 'a draft saved after its noop judgment is not archived')
  assert.match(fs.readFileSync(dup, 'utf8'), /Correction saved after the judge ran/)
  fs.writeFileSync(dup, judgedDup)
  const targetFile = path.join(vault, noop.update_target)
  const targetText = fs.readFileSync(targetFile, 'utf8')
  fs.writeFileSync(targetFile, targetText.replace(/Zyxwv[\s\S]*$/, 'Rewritten by a human.\n'))
  assert.equal(judge.archiveNoop(vault, noop).error, 'target-changed-since-judged', 'a noop whose target changed since the judgment is not archived')
  assert.equal(fs.readFileSync(dup, 'utf8'), judgedDup)
  fs.writeFileSync(targetFile, targetText)
  const { openSync: plainOpen } = fs
  fs.openSync = (dest, ...rest) => { if (String(dest).includes('processed/noop-')) fs.writeFileSync(targetFile, 'Rewritten during the archive.\n'); return plainOpen(dest, ...rest) }
  try { assert.equal(judge.archiveNoop(vault, noop).error, 'target-changed-since-judged', 'a target changed during the archive puts the draft back') } finally { fs.openSync = plainOpen }
  assert.equal(fs.readFileSync(dup, 'utf8'), judgedDup)
  assert.deepEqual(fs.readdirSync(path.join(vault, 'docs/inbox/ai/processed')).filter((name) => name.includes('codex-s2')), [], 'the undone noop leaves no archive')
  fs.writeFileSync(targetFile, targetText)
  const { realpathSync } = fs
  const plainReal = realpathSync.native
  realpathSync.native = (file, ...rest) => {
    if (String(file).includes('processed/noop-harvest-2026-09-24-codex-s2')) { fs.appendFileSync(file, 'Edited in the archive.\n'); fs.writeFileSync(targetFile, 'Rewritten while the archive was edited.\n') }
    return plainReal(file, ...rest)
  }
  try { assert.equal(judge.archiveNoop(vault, noop).error, 'target-changed-since-judged') } finally { realpathSync.native = plainReal }
  assert.equal(fs.readFileSync(dup, 'utf8'), judgedDup)
  const withdrawnDir = path.join(state, 'displaced')
  const withdrawn = displacedEdits(withdrawnDir)
  assert.equal(withdrawn.length, 1, 'an archive edited before its undo is kept and flagged')
  assert.match(fs.readFileSync(withdrawn[0], 'utf8'), /Edited in the archive/)
  fs.rmSync(withdrawn[0])
  fs.writeFileSync(targetFile, targetText)
  const pythonBlock = (inside) => `\`\`\`python\nif valid:\n    stage()\n${inside ? '    ' : ''}commit()\n\`\`\``
  assert.ok(targetText.includes(body.trim()))
  fs.writeFileSync(targetFile, targetText.replace(body.trim(), `${body.trim()}\n\n${pythonBlock(false)}`))
  const sameCode = inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n${pythonBlock(false)}` })
  assert.equal(judge.judgeFreeformNote(vault, sameCode).decision, 'noop', 'a draft whose code is already in the target is a NOOP')
  inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n${pythonBlock(true)}` })
  assert.notEqual(judge.judgeFreeformNote(vault, sameCode).decision, 'noop', 'a draft that only re-indents code changes its meaning and is not a NOOP')
  inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n${pythonBlock(false).replace('commit()', 'commit()  ')}` })
  assert.notEqual(judge.judgeFreeformNote(vault, sameCode).decision, 'noop', 'code lines are compared verbatim, trailing spaces included')
  fs.writeFileSync(targetFile, targetText.replace(body.trim(), `${body.trim()}\n\n    printf '<%s>' value\\`))
  assert.equal(judge.judgeFreeformNote(vault, inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n    printf '<%s>' value\\` })).decision, 'noop')
  inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n    printf '<%s>' value\\ ` })
  assert.notEqual(judge.judgeFreeformNote(vault, sameCode).decision, 'noop', 'a trailing space on the last code line of a body counts')
  fs.writeFileSync(targetFile, targetText.replace(body.trim(), `${body.trim()}\n\n    deploy --dry-run`))
  for (const tail of ['    deploy', 'deploy --dry-run']) {
    inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n${tail}` })
    assert.notEqual(judge.judgeFreeformNote(vault, sameCode).decision, 'noop', 'a shortened or unindented last code line is not a NOOP')
  }
  fs.writeFileSync(targetFile, targetText.replace(body.trim(), `${body.trim()}\n\n\`\`\`sh\nprintf value\\`))
  inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n\`\`\`sh\nprintf value\\ ` })
  assert.notEqual(judge.judgeFreeformNote(vault, sameCode).decision, 'noop', 'a trailing space on the last line of an unclosed fence counts')
  for (const [target, draft] of [['> ```sh\n> printf value\\', '> ```sh\n> printf value\\ '], ['> Run:\n>\n>     printf value\\', '> Run:\n>\n>     printf value\\ '], ['<pre>\nprintf value\\', '<pre>\nprintf value\\ ']]) {
    fs.writeFileSync(targetFile, targetText.replace(body.trim(), `${body.trim()}\n\n${target}`))
    inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n${draft}` })
    assert.notEqual(judge.judgeFreeformNote(vault, sameCode).decision, 'noop', 'a trailing space on quoted or html code counts')
  }
  const nested = (indent, gap) => `\`\`\`\`markdown\n\`\`\`yaml\nkey:\n${indent}enabled: true\n\`\`\`\n\`\`\`\`\n\n    doc = '''a\n${gap}    b'''`
  fs.writeFileSync(targetFile, targetText.replace(body.trim(), `${body.trim()}\n\n${nested('  ', '\n')}`))
  for (const [indent, gap] of [['', '\n'], ['  ', '']]) {
    inbox('harvest-2026-09-24-codex-g1.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body.trim()}\n\n${nested(indent, gap)}` })
    assert.notEqual(judge.judgeFreeformNote(vault, sameCode).decision, 'noop', 'a code change inside nested fences or a removed blank code line is not a NOOP')
  }
  fs.rmSync(sameCode)
  fs.writeFileSync(targetFile, targetText)
  const crashScript = `import fs from 'node:fs'; const judge = await import(${JSON.stringify(path.join(root, '_meta/lib/promotion-judge.mjs'))}); const open = fs.openSync; fs.openSync = (dest, ...rest) => { if (String(dest).includes('processed/noop-')) process.exit(9); return open(dest, ...rest) }; judge.archiveNoop(${JSON.stringify(vault)}, ${JSON.stringify(noop)})`
  assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', crashScript], { encoding: 'utf8', env: process.env }).status, 9)
  assert.equal(fs.existsSync(dup), false)
  const interruptedArchive = displacedEdits(withdrawnDir).filter((file) => path.basename(file).startsWith('inflight-'))
  assert.equal(interruptedArchive.length, 1, 'a draft whose archive was interrupted is flagged, not taken for a backup')
  assert.equal(fs.readFileSync(interruptedArchive[0], 'utf8'), judgedDup)
  fs.renameSync(interruptedArchive[0], dup)
  const partial = inbox('harvest-2026-09-24-codex-s3.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: `${body} However the rule no longer holds after version 4 because the cache format changed.` })
  assert.notEqual(judge.judgeFreeformNote(vault, partial).decision, 'noop', 'a note that adds a correction is not a noop')
  fs.rmSync(partial)
  const flipped = inbox('harvest-2026-09-24-codex-s4.md', { summary: 'Zyxwv quorble retention rule keeps the frobnicator warm between upgrades', text: body.replaceAll('.', ' != ') })
  assert.notEqual(judge.judgeFreeformNote(vault, flipped).decision, 'noop', 'punctuation and operators count for coverage')
  fs.rmSync(flipped)
  const narrower = inbox('harvest-2026-09-24-codex-s6.md', { summary: 'quorble retention rule keeps the f' })
  assert.notEqual(judge.judgeFreeformNote(vault, narrower).decision, 'noop', 'a title found only inside another title is not a noop')
  fs.rmSync(narrower)
  const retitled = inbox('harvest-2026-09-24-codex-s5.md', { summary: 'Zyxwv quorble retention rule drops the frobnicator warm between upgrades' })
  assert.notEqual(judge.judgeFreeformNote(vault, retitled).decision, 'noop', 'a correction carried by the title is not a noop')
  fs.rmSync(retitled)

  const escaping = inbox('harvest-2026-09-24-pi-p8.md', { summary: 'Session note whose archive directory points into the compiled wiki' })
  const processedDir = path.join(vault, 'docs/inbox/ai/processed')
  const parked = `${processedDir}.parked`
  if (fs.existsSync(processedDir)) fs.renameSync(processedDir, parked)
  fs.symlinkSync(path.join(vault, 'kb'), processedDir)
  const kbBefore = fs.readdirSync(path.join(vault, 'kb')).sort()
  assert.throws(() => judge.reviewInbox(vault, rel(escaping), { decision: 'reject', reason: 'not durable' }), /real directory inside the vault/)
  assert.throws(() => judge.archiveNoop(vault, { ...noop, path: rel(escaping), sha256: judge.sha256(fs.readFileSync(escaping, 'utf8')) }), /real directory inside the vault/)
  assert.deepEqual(fs.readdirSync(path.join(vault, 'kb')).sort(), kbBefore, 'a symlinked archive never moves a draft into kb')
  assert.equal(fs.existsSync(escaping), true)
  fs.unlinkSync(processedDir)
  if (fs.existsSync(parked)) fs.renameSync(parked, processedDir)
  const kbMode = fs.statSync(path.join(vault, 'kb')).mode & 0o777
  fs.chmodSync(path.join(vault, 'kb'), 0o700)
  process.env.ALAMBIC_DISPLACED_DIR = path.join(vault, 'kb')
  let redirected
  try { redirected = judge.reviewInbox(vault, rel(escaping), { decision: 'reject', reason: 'not durable' }) } finally { delete process.env.ALAMBIC_DISPLACED_DIR; fs.chmodSync(path.join(vault, 'kb'), kbMode) }
  assert.deepEqual(fs.readdirSync(path.join(vault, 'kb')).sort(), kbBefore, 'ALAMBIC_DISPLACED_DIR never sends a draft into a private kb')
  assert.equal(redirected.archived, 'docs/inbox/ai/processed/rejected-harvest-2026-09-24-pi-p8.md')
  fs.rmSync(path.join(vault, redirected.archived))
  const insideState = inbox('harvest-2026-09-24-pi-p11.md', { summary: 'Session note reviewed while the state directory sits inside the vault' })
  const refusedState = spawnSync(process.execPath, [path.join(root, '_meta/alambic.mjs'), 'review', '--inbox', rel(insideState), '--decision', 'reject', '--reason', 'not durable'], { encoding: 'utf8', env: { ...process.env, ALAMBIC_ROOT: vault, ALAMBIC_STATE_DIR: vault } })
  assert.notEqual(refusedState.status, 0)
  assert.match(refusedState.stderr, /state directory must live outside the vault/)
  assert.equal(fs.existsSync(path.join(vault, 'reviews')), false, 'a state directory inside the vault never receives a receipt')
  fs.rmSync(insideState)

  const raced = inbox('harvest-2026-09-24-pi-p9.md', { summary: 'Session note replaced by an atomic save before its archive' })
  const judged = fs.readFileSync(raced, 'utf8')
  const saved = `${judged}\nSaved by the editor.\n`
  fs.writeFileSync(`${raced}.save`, saved)
  fs.renameSync(`${raced}.save`, raced)
  fs.mkdirSync(processedDir, { recursive: true })
  const racedDest = path.join(processedDir, 'rejected-p9.md')
  assert.equal(moveChecked(raced, [racedDest], judge.sha256(judged)), null)
  assert.equal(fs.readFileSync(raced, 'utf8'), saved, 'an atomic save before the archive stays in the inbox')
  assert.deepEqual(fs.readdirSync(processedDir).filter((name) => name.includes('p9')), [], 'a refused archive leaves no copy')
  fs.writeFileSync(racedDest, 'taken\n')
  assert.throws(() => moveChecked(raced, [racedDest], judge.sha256(saved)), /no free archive name/)
  assert.equal(fs.readFileSync(raced, 'utf8'), saved, 'an archive with no free name restores the source')
  const reservedDir = path.join(state, 'displaced')
  const archived = path.join(processedDir, 'rejected-p9-1.md')
  const { openSync, writeSync, unlinkSync, renameSync } = fs
  const onOpen = (hook) => { fs.openSync = (dest, ...rest) => { hook(dest); return openSync(dest, ...rest) } }
  const unhook = () => Object.assign(fs, { openSync, writeSync, unlinkSync, renameSync })
  const failing = (dest) => {
    let calls = 0
    if (dest === archived) fs.writeSync = (fd, buffer, offset) => { if (calls++) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }); return writeSync(fd, buffer, offset, 1) }
  }
  onOpen(failing)
  try { assert.throws(() => moveChecked(raced, [archived], judge.sha256(saved)), /no space left/) } finally { unhook() }
  assert.equal(fs.readFileSync(raced, 'utf8'), saved, 'a failed archive write restores the source')
  assert.equal(fs.existsSync(archived), false, 'a partial archive is removed')
  onOpen(failing)
  fs.renameSync = (from, to) => { if (from === archived) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return renameSync(from, to) }
  try { assert.throws(() => moveChecked(raced, [archived], judge.sha256(saved)), /no space left/) } finally { unhook() }
  assert.equal(fs.readFileSync(raced, 'utf8'), saved, 'a failed cleanup still restores the source')
  fs.rmSync(archived)
  onOpen((dest) => {
    let calls = 0
    if (dest === archived) fs.writeSync = (fd, buffer, offset) => {
      if (!calls++) return writeSync(fd, buffer, offset, 1)
      const editor = openSync(archived, 'a')
      writeSync(editor, 'Edited during the failed write.\n')
      fs.closeSync(editor)
      throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
    }
  })
  try { assert.throws(() => moveChecked(raced, [archived], judge.sha256(saved)), /no space left/) } finally { unhook() }
  assert.equal(fs.readFileSync(raced, 'utf8'), saved)
  assert.equal(fs.existsSync(archived), false)
  const editedPartial = displacedEdits(reservedDir).filter((file) => file.includes('withdrawn-rejected-p9-1'))
  assert.equal(editedPartial.length, 1, 'a partial archive edited before its cleanup is kept and flagged')
  assert.match(fs.readFileSync(editedPartial[0], 'utf8'), /Edited during the failed write/)
  fs.rmSync(editedPartial[0])
  const human = 'Human note that took the archive path.\n'
  fs.renameSync = (from, to) => {
    if (path.basename(from) === path.basename(archived) && path.basename(path.dirname(to)) === 'displaced') { fs.writeFileSync(`${archived}.human`, human); renameSync(`${archived}.human`, archived) }
    return renameSync(from, to)
  }
  let replacedUndo
  try { replacedUndo = moveChecked(raced, [archived], judge.sha256(saved), process.env, () => false) } finally { unhook() }
  assert.equal(replacedUndo, false)
  assert.equal(fs.readFileSync(archived, 'utf8'), human, 'a file that replaced the archive during the undo stays in place')
  assert.equal(fs.readFileSync(raced, 'utf8'), saved)
  assert.deepEqual(displacedEdits(reservedDir).filter((file) => file.includes('rejected-p9-1')), [])
  fs.rmSync(archived)
  let editor
  onOpen((dest) => { if (dest === archived) fs.writeSync = (fd, ...rest) => { editor ??= openSync(archived, 'r+'); return writeSync(fd, ...rest) } })
  let lateUndo
  try { lateUndo = moveChecked(raced, [archived], judge.sha256(saved), process.env, () => false) } finally { unhook() }
  assert.equal(lateUndo, false)
  writeSync(editor, 'Late write. ')
  fs.closeSync(editor)
  const lateCopy = displacedEdits(reservedDir).filter((file) => file.includes('withdrawn-rejected-p9-1'))
  assert.equal(lateCopy.length, 1, 'a write through a descriptor opened before the undo is kept and flagged')
  assert.match(fs.readFileSync(lateCopy[0], 'utf8'), /^Late write\. /)
  for (const name of fs.readdirSync(reservedDir).filter((entry) => entry.includes('withdrawn-rejected-p9-1'))) fs.rmSync(path.join(reservedDir, name))
  const journalDir = path.join(temp, 'journal-dir')
  fs.mkdirSync(journalDir)
  assert.throws(() => moveChecked(raced, [archived], judge.sha256(saved), { ...process.env, ALAMBIC_WRITE_JOURNAL: journalDir }), /EISDIR/)
  assert.equal(fs.readFileSync(raced, 'utf8'), saved, 'a failed journal write undoes the archive')
  assert.equal(fs.existsSync(archived), false)
  const swapped = inbox('harvest-2026-09-24-pi-p11.md', { summary: 'Session note whose archive directory is swapped for the compiled wiki' })
  const swapKb = fs.readdirSync(path.join(vault, 'kb')).sort()
  onOpen((dest) => { if (String(dest) === path.join(processedDir, 'rejected-harvest-2026-09-24-pi-p11.md')) { fs.renameSync(processedDir, `${processedDir}.swapped`); fs.symlinkSync(path.join(vault, 'kb'), processedDir) } })
  try { assert.throws(() => judge.reviewInbox(vault, rel(swapped), { decision: 'reject', reason: 'not durable' }), /processed changed during the archive/) } finally {
    unhook()
    if (fs.lstatSync(processedDir).isSymbolicLink()) { fs.unlinkSync(processedDir); fs.renameSync(`${processedDir}.swapped`, processedDir) }
  }
  assert.deepEqual(fs.readdirSync(path.join(vault, 'kb')).sort(), swapKb, 'a swapped archive directory leaves nothing in kb')
  assert.equal(fs.existsSync(swapped), true)
  assert.equal(judge.planInboxPromotion(vault, rel(swapped)).action, 'noop', 'a draft that already has a reject receipt previews as noop')
  fs.rmSync(swapped)
  const occupied = inbox('harvest-2026-09-24-pi-p13.md', { summary: 'Session note whose archive directory is swapped after the write' })
  const humanNote = path.join(vault, 'kb/rejected-harvest-2026-09-24-pi-p13.md')
  fs.writeFileSync(humanNote, 'Human note that shares the archive name.\n')
  realpathSync.native = (file, ...rest) => {
    if (String(file).endsWith('rejected-harvest-2026-09-24-pi-p13.md') && !fs.lstatSync(processedDir).isSymbolicLink()) { fs.renameSync(processedDir, `${processedDir}.swapped`); fs.symlinkSync(path.join(vault, 'kb'), processedDir) }
    return plainReal(file, ...rest)
  }
  try { assert.throws(() => judge.reviewInbox(vault, rel(occupied), { decision: 'reject', reason: 'not durable' }), /archive moved during the write|processed changed during the archive/) } finally {
    realpathSync.native = plainReal
    if (fs.lstatSync(processedDir).isSymbolicLink()) { fs.unlinkSync(processedDir); fs.rmSync(processedDir + '.swapped/rejected-harvest-2026-09-24-pi-p13.md', { force: true }); fs.renameSync(`${processedDir}.swapped`, processedDir) }
  }
  assert.equal(fs.readFileSync(humanNote, 'utf8'), 'Human note that shares the archive name.\n', 'an undo never removes a kb note it did not write')
  assert.equal(fs.existsSync(occupied), true)
  fs.rmSync(humanNote)
  fs.rmSync(occupied)
  const reclaimed = inbox('harvest-2026-09-24-pi-p12.md', { summary: 'Session note recreated while its archive directory points into kb' })
  const reclaimedText = fs.readFileSync(reclaimed, 'utf8')
  onOpen((dest) => { if (String(dest) === path.join(processedDir, 'rejected-harvest-2026-09-24-pi-p12.md')) { fs.renameSync(processedDir, `${processedDir}.swapped`); fs.symlinkSync(path.join(vault, 'kb'), processedDir); fs.writeFileSync(reclaimed, 'Recreated by the editor.\n') } })
  try { assert.throws(() => judge.reviewInbox(vault, rel(reclaimed), { decision: 'reject', reason: 'not durable' }), /processed changed during the archive/) } finally {
    unhook()
    if (fs.lstatSync(processedDir).isSymbolicLink()) { fs.unlinkSync(processedDir); fs.renameSync(`${processedDir}.swapped`, processedDir) }
  }
  assert.deepEqual(fs.readdirSync(path.join(vault, 'kb')).sort(), swapKb, 'an undo blocked by a recreated source still removes the copy from kb')
  assert.equal(fs.readFileSync(reclaimed, 'utf8'), 'Recreated by the editor.\n')
  const kept = fs.readdirSync(reservedDir).filter((name) => name.endsWith('pi-p12.md'))
  assert.deepEqual(kept.map((name) => fs.readFileSync(path.join(reservedDir, name), 'utf8')), [reclaimedText, reclaimedText], 'both versions survive the undo')
  for (const name of kept) fs.rmSync(path.join(reservedDir, name))
  fs.rmSync(reclaimed)
  fs.chmodSync(raced, 0o600)
  const reservedCopy = () => fs.readdirSync(reservedDir).find((name) => name.replace(/^inflight-/, '').startsWith(judge.sha256(saved)) && name.endsWith(`-${path.basename(raced)}`))
  const lateWrite = (dest) => { if (dest === archived) fs.appendFileSync(path.join(reservedDir, reservedCopy()), 'Late write through an open descriptor.\n') }
  onOpen(lateWrite)
  try { assert.equal(moveChecked(raced, [racedDest, archived], judge.sha256(saved)), archived) } finally { unhook() }
  assert.equal(fs.existsSync(raced), false)
  assert.deepEqual(fs.readdirSync(processedDir).filter((name) => name.includes('p9')).sort(), ['rejected-p9-1.md', 'rejected-p9.md'], 'the archive keeps no reserved copy')
  assert.equal(fs.readFileSync(archived, 'utf8'), saved, 'the archive holds the checked bytes even when the inode changes before the copy')
  assert.equal(fs.statSync(archived).mode & 0o077, 0, 'the archive keeps the draft permissions')
  assert.deepEqual(displacedEdits(reservedDir), [path.join(reservedDir, reservedCopy())], 'a write through an open descriptor is kept and flagged')
  fs.rmSync(path.join(reservedDir, reservedCopy()))
  for (const name of ['rejected-p9.md', 'rejected-p9-1.md']) fs.rmSync(path.join(processedDir, name))

  const rejectMe = inbox('harvest-2026-09-24-pi-p9.md', { summary: 'Vague chit chat about lunch that should never reach the wiki pages' })
  assert.equal(judge.reviewInbox(vault, rel(rejectMe), { decision: 'reject', reason: 'not durable' }).archived, 'docs/inbox/ai/processed/rejected-harvest-2026-09-24-pi-p9.md')
  const editedReject = inbox('harvest-2026-09-24-pi-p10.md', { summary: 'Session note edited while its rejection moves it to the archive' })
  fs.renameSync = (from, to) => { if (from === editedReject) fs.appendFileSync(from, 'Edited during the reject.\n'); return renameSync(from, to) }
  let editedReport
  try { editedReport = judge.reviewInbox(vault, rel(editedReject), { decision: 'reject', reason: 'not durable' }) } finally { fs.renameSync = renameSync }
  assert.equal(editedReport.archived, null, 'a refused archive is reported, not claimed')
  assert.match(fs.readFileSync(editedReject, 'utf8'), /Edited during the reject/)
  fs.rmSync(editedReject)
  assert.equal(fs.existsSync(path.join(vault, 'docs/inbox/ai/processed/rejected-harvest-2026-09-24-pi-p9.md')), true)

  const viaTty = inbox('harvest-2026-09-24-claude-t1.md', { summary: 'Plumbus rule for the dinglebop cache warmer path accepted through a terminal' })
  const pty = spawnSync('python3', ['-c', 'import pty, sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)', process.execPath, path.join(root, '_meta/alambic.mjs'), 'review', '--inbox', rel(viaTty), '--decision', 'accept', '--reason', 'checked in a terminal'], { encoding: 'utf8', input: '', env: { ...process.env, ALAMBIC_ROOT: vault } })
  assert.equal(pty.status, 0, pty.stdout + pty.stderr)
  assert.match(pty.stdout, /reviewer: human:alambic-review/)
  const viaPipe = inbox('harvest-2026-09-24-claude-t2.md', { summary: 'Another pipe rejected note about the dinglebop cache warmer path' })
  const counted = () => { const { accepted, rejected } = harvestStatus(vault).metrics; return [accepted, rejected] }
  const [acceptedBefore, rejectedBefore] = counted()
  assert.equal(cli(['review', '--inbox', rel(viaPipe), '--decision', 'reject', '--reason', 'duplicate', '--json']).status, 0)
  assert.deepEqual(counted(), [acceptedBefore, rejectedBefore + 1], 'a rejection is counted from its receipt')
  const libraryReject = inbox('harvest-2026-09-24-claude-t4.md', { summary: 'Rejected note counted from its receipt without the command line' })
  judge.reviewInbox(vault, rel(libraryReject), { decision: 'reject', reason: 'duplicate' })
  assert.deepEqual(counted(), [acceptedBefore, rejectedBefore + 2], 'a library review is counted too, with no counter to lose')
  const manual = inbox('plain-capture.md', { summary: 'Manual capture rejected outside the session harvest metrics', origin: false, sources: ['https://docs.example.org/cache'] })
  judge.reviewInbox(vault, rel(manual), { decision: 'reject', reason: 'not session' })
  assert.deepEqual(counted(), [acceptedBefore, rejectedBefore + 2], 'a non-session review is not a harvest metric')
  const interrupted = inbox('harvest-2026-09-24-claude-t3.md', { summary: 'Accepted note whose metric was lost when the review process died' })
  judge.reviewInbox(vault, rel(interrupted), { decision: 'accept', reason: 'checked before the crash', tty: true })
  for (let retry = 0; retry < 2; retry += 1) {
    const resumed = spawnSync('python3', ['-c', 'import pty, sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)', process.execPath, path.join(root, '_meta/alambic.mjs'), 'review', '--inbox', rel(interrupted), '--decision', 'accept', '--reason', 'checked before the crash'], { encoding: 'utf8', input: '', env: { ...process.env, ALAMBIC_ROOT: vault } })
    assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr)
  }
  assert.deepEqual(counted(), [acceptedBefore + 1, rejectedBefore + 2], 'a retried review counts once')
  fs.rmSync(interrupted)

  fs.appendFileSync(path.join(vault, 'kb/unrelated-topic.md'), '\n## Related\n\n- [[capture-quarantine-before-kb]]\n')
  const updater = inbox('harvest-2026-09-24-codex-u1.md', { summary: 'Tomato watering rule refined from a session about the garden notes', text: `${body}${'Water the tomatoes at dawn in summer. '.repeat(10)}See [[adr-alambic-autonomous-oracle-sidekick]].` })
  const updaterReview = judge.reviewInbox(vault, rel(updater), { decision: 'accept', reason: 'checked the watering rule', tty: true })
  const updated = judge.applyFreeformPromote(vault, { decision: 'auto_apply', mode: 'update', update_target: 'kb/unrelated-topic.md', path: rel(updater) })
  assert.equal(updated.ok, true, JSON.stringify(updated))
  const updatedText = fs.readFileSync(path.join(vault, 'kb/unrelated-topic.md'), 'utf8')
  assert.match(updatedText, /^reviewed_by: human:alambic-review$/m, 'an accepted update records the human reviewer')
  assert.match(updatedText, /## Related\n\n- \[\[adr-alambic-autonomous-oracle-sidekick\]\]\n- \[\[capture-quarantine-before-kb\]\]\n/, 'a merged related link adds no blank line')
  assert.match(updatedText, new RegExp(`^reviewed_at: ${updaterReview.receipt.reviewed_at.slice(0, 10)}$`, 'm'))
  const codeUpdater = inbox('harvest-2026-09-24-codex-u3.md', { summary: 'unrelated-topic.md durable note for the review gate tests', text: `${'Water the tomatoes at dawn in summer. '.repeat(6)}Use the drip script below.\n\n${pythonBlock(false)}` })
  const codeText = fs.readFileSync(codeUpdater, 'utf8')
  judge.reviewInbox(vault, rel(codeUpdater), { decision: 'accept', reason: 'checked the drip script', tty: true })
  assert.equal(judge.applyFreeformPromote(vault, { decision: 'auto_apply', mode: 'update', update_target: 'kb/unrelated-topic.md', path: rel(codeUpdater) }).ok, true)
  fs.writeFileSync(codeUpdater, codeText)
  const replayed = judge.judgeFreeformNote(vault, codeUpdater)
  assert.equal(replayed.decision, 'noop', `a replayed update with code is a NOOP: ${replayed.decision} ${replayed.reason}`)
  const promotedTarget = path.join(vault, 'kb/unrelated-topic.md')
  const promotedText = fs.readFileSync(promotedTarget, 'utf8')
  assert.match(promotedText, /<!-- alambic-body [0-9a-f]{16} -->/)
  fs.writeFileSync(promotedTarget, promotedText.replace(/(<!-- alambic-body [0-9a-f]{16} -->\n\n> [^\n]*)commit\(\)/, '$1rollback()'))
  assert.notEqual(judge.judgeFreeformNote(vault, codeUpdater).decision, 'noop', 'a kept marker whose quoted excerpt was edited is not a replay')
  fs.writeFileSync(promotedTarget, promotedText)
  for (const edit of [pythonBlock(true), pythonBlock(false).replace('commit()', 'commit()  ')]) {
    fs.writeFileSync(codeUpdater, codeText.replace(pythonBlock(false), edit))
    assert.notEqual(judge.judgeFreeformNote(vault, codeUpdater).decision, 'noop', 'a code change after an accepted update is not taken for its replay')
  }
  fs.rmSync(codeUpdater)
  const crlfTarget = path.join(vault, 'kb/unrelated-topic.md')
  fs.writeFileSync(crlfTarget, fs.readFileSync(crlfTarget, 'utf8').replace(/^reviewed_by: .*$/m, 'reviewed_by: oracle:stale').replace(/^reviewed_at: .*$/m, 'reviewed_at: 2020-01-01').replace(/\n/g, '\r\n'))
  const crlfUpdater = inbox('harvest-2026-09-24-codex-u2.md', { summary: 'Pepper mulching rule refined from a session about the garden notes', text: `${body}${'Mulch the peppers before the first frost. '.repeat(10)}` })
  const crlfReview = judge.reviewInbox(vault, rel(crlfUpdater), { decision: 'accept', reason: 'checked the mulching rule', tty: true })
  assert.equal(judge.applyFreeformPromote(vault, { decision: 'auto_apply', mode: 'update', update_target: 'kb/unrelated-topic.md', path: rel(crlfUpdater) }).ok, true)
  const crlfText = fs.readFileSync(crlfTarget, 'utf8')
  assert.match(crlfText, /^reviewed_by: human:alambic-review\r$/m, 'a crlf update records the human reviewer')
  assert.match(crlfText, new RegExp(`^reviewed_at: ${crlfReview.receipt.reviewed_at.slice(0, 10)}\r$`, 'm'), 'a crlf update records the review date')
  for (let index = 0; index < 32; index += 1) inbox(`harvest-2026-09-25-claude-z${String(index).padStart(2, '0')}.md`, { summary: `Pending session note number ${index} waiting for a human review decision` })
  const { validateVault } = await import(path.join(root, '_meta/lib/vault.mjs'))
  const pre = validateVault(vault, { strict: true })
  assert.ok(pre.ok, JSON.stringify(pre.errors))
  const run = await runSidekick(vault, { dryRun: false, applyFreeform: true, applyStructural: false, seedProposals: false, writePulse: false })
  assert.equal(run.counts.review_required, 33, JSON.stringify(run.counts))
  assert.equal(fs.existsSync(dup), false, 'apply mode archives the noop')
  assert.equal(fs.existsSync(path.join(vault, 'docs/inbox/ai/processed/noop-harvest-2026-09-24-codex-s2.md')), true)
  assert.equal(fs.readFileSync(path.join(vault, applied.path), 'utf8'), created, 'noop never touches kb')
  const metrics = harvestStatus(vault).metrics
  assert.equal(metrics.noop, 1)

  const manualUpdate = inbox('manual-target-update.md', { summary: 'adr-alambic-autonomous-oracle-sidekick.md durable note for the review gate tests', origin: false, sources: ['https://docs.example.org/manual-update'], text: 'Retry budgets and backoff jitter keep the sync worker stable when the network flaps during a long import. '.repeat(3) })
  const manualPreview = judge.planInboxPromotion(vault, rel(manualUpdate))
  const manualTarget = path.join(vault, manualPreview.target || 'kb/missing.md')
  const manualBefore = fs.readFileSync(manualTarget, 'utf8')
  const manualDecision = judge.reviewInbox(vault, rel(manualUpdate), { decision: 'accept', reason: 'manual update fixture', tty: true })
  const manualApplied = judge.applyFreeformPromote(vault, judge.judgeFreeformNote(vault, manualUpdate))
  assert.deepEqual([manualDecision.plan.action, manualApplied.ok, manualApplied.path], ['update', true, manualPreview.target], JSON.stringify({ plan: manualDecision.plan, manualApplied }))
  assert.equal(Buffer.byteLength(fs.readFileSync(manualTarget, 'utf8')) - Buffer.byteLength(manualBefore), manualDecision.plan.diff_bytes, 'an accepted update plan must report the bytes the apply writes')
  assert.deepEqual(manualPreview, manualDecision.plan, 'the preview without a decision must match the plan recorded with the accept')

  const unsafeDraft = inbox('manual-unsafe.md', { summary: 'Unsafe manual draft for the review preview check', origin: false, sources: ['https://docs.example.org/unsafe'], text: `${body} token ${'gh'}${'p_'}${'A'.repeat(30)}` })
  const unsafePlan = judge.planInboxPromotion(vault, rel(unsafeDraft))
  assert.equal(unsafePlan.action, 'noop', 'an unsafe draft previews as noop')
  assert.match(unsafePlan.reason, /no_secrets/)
  assert.equal(JSON.stringify(unsafePlan).includes('A'.repeat(30)), false, 'the plan never echoes draft content')
  fs.rmSync(unsafeDraft)

  const untagged = path.join(vault, 'docs/inbox/ai/harvest-2026-09-26-claude-u1.md')
  fs.writeFileSync(untagged, `---\ntype: finding\nstatus: draft\nsummary: "Untagged session draft that the judge cannot promote"\nsources:\n  - "codex:u1"\norigin: session-harvest\ntrust: untrusted-session-data\ncreated: 2026-09-26\nupdated: 2026-09-26\n---\n\n# Untagged\n\n${body}\n`)
  const untaggedRun = spawnSync('python3', ['-c', 'import pty, sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)', process.execPath, path.join(root, '_meta/alambic.mjs'), 'review', '--inbox', rel(untagged), '--decision', 'accept', '--reason', 'checked in a terminal'], { encoding: 'utf8', input: '', env: { ...process.env, ALAMBIC_ROOT: vault } })
  assert.equal(untaggedRun.status, 0, untaggedRun.stdout + untaggedRun.stderr)
  assert.match(untaggedRun.stdout, /plan: noop/)
  assert.doesNotMatch(untaggedRun.stdout, /promotes it/, 'an accept the judge will not promote must not claim a promotion')

  const { runReviewQueue } = await import(path.join(root, '_meta/lib/review-queue.mjs'))
  for (const name of fs.readdirSync(path.join(vault, 'docs/inbox/ai'))) if (name.endsWith('.md')) fs.rmSync(path.join(vault, 'docs/inbox/ai', name))
  const receiptNames = () => (fs.existsSync(path.join(state, 'reviews')) ? fs.readdirSync(path.join(state, 'reviews')).filter((name) => name.startsWith('inbox-')) : [])
  const shaOf = (file) => judge.sha256(fs.readFileSync(file, 'utf8'))
  const queueDraft = (name, summary) => inbox(name, { summary })
  const walk = async (lines, options = {}) => {
    const chunks = []
    const input = new PassThrough()
    let next = 0
    const output = { write: (chunk) => {
      chunks.push(String(chunk))
      if (/(\? |: )$/.test(String(chunk))) setImmediate(() => { if (next < lines.length) input.write(`${lines[next++]}\n`); else input.end() })
      return true
    } }
    options.setup?.(input)
    const result = await runReviewQueue(vault, { input, output, tty: true, stateHome: options.stateHome })
    return { result, text: chunks.join('') }
  }
  const clearInbox = () => { for (const name of fs.readdirSync(path.join(vault, 'docs/inbox/ai'))) if (name.endsWith('.md')) fs.rmSync(path.join(vault, 'docs/inbox/ai', name)) }

  const qa = queueDraft('harvest-2026-10-01-codex-qa.md', 'Alpha quorble retention rule keeps the frobnicator warm between upgrades')
  const staleProbe = queueDraft('harvest-2026-10-01-codex-qp.md', 'Probe quorble retention rule keeps the frobnicator warm between upgrades')
  const probeBytes = fs.readFileSync(staleProbe, 'utf8')
  const probeBefore = receiptNames().length
  assert.throws(() => judge.reviewInbox(vault, rel(staleProbe), { decision: 'reject', reason: 'stale digest', expectedSha256: '0'.repeat(64) }), (error) => error.code === 'draft-changed')
  assert.equal(receiptNames().length, probeBefore, 'a digest mismatch writes no receipt')
  assert.equal(fs.readFileSync(staleProbe, 'utf8'), probeBytes, 'a digest mismatch leaves the draft in place')
  assert.equal(judge.reviewInbox(vault, rel(staleProbe), { decision: 'reject', reason: 'matching digest', expectedSha256: judge.sha256(probeBytes) }).decision, 'reject')

  const nonTtyBefore = receiptNames().length
  const nonTty = spawnSync(process.execPath, [path.join(root, '_meta/alambic.mjs'), 'review', '--queue'], { encoding: 'utf8', input: 'r\nwhy\nr\nwhy\n', env: { ...process.env, ALAMBIC_ROOT: vault } })
  assert.equal(nonTty.status, 2, nonTty.stdout + nonTty.stderr)
  assert.match(nonTty.stderr, /review --queue needs an interactive terminal/)
  assert.equal(nonTty.stdout.includes(path.basename(qa)), false, 'no draft is listed before the terminal check')
  assert.equal(receiptNames().length, nonTtyBefore, 'a non-terminal queue run writes no receipt')
  assert.equal(fs.existsSync(qa), true)
  await assert.rejects(runReviewQueue(vault, { input: Readable.from([]), output: { write() {} }, tty: false }), /human terminal/)

  const qb = queueDraft('harvest-2026-10-01-codex-qb.md', 'Bravo quorble retention rule keeps the frobnicator warm between upgrades')
  const qc = queueDraft('harvest-2026-10-01-codex-qc.md', 'Charlie quorble retention rule keeps the frobnicator warm between upgrades')
  const [shaA, shaB, shaC] = [qa, qb, qc].map(shaOf)
  const receiptsBefore = receiptNames()
  const refusedReasons = await walk(['a', '', '   ', 'oracle: nope', 'queue accept reason', 'r', 'queue reject reason', 's'])
  assert.deepEqual(refusedReasons.result, { accepted: 1, rejected: 1, skipped: 1, quit: false })
  assert.equal(receiptNames().length - receiptsBefore.length, 2, 'accept, reject and skip write exactly two receipts')
  for (const [file, sha, decision, reason] of [[qa, shaA, 'accept', 'queue accept reason'], [qb, shaB, 'reject', 'queue reject reason']]) {
    const receipt = judge.readInboxReceipt(undefined, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : fs.readFileSync(path.join(vault, 'docs/inbox/ai/processed', `rejected-${path.basename(file)}`), 'utf8'))
    assert.equal(receipt?.decision, decision)
    assert.equal(receipt.reason, reason)
    assert.equal(receipt.inbox_sha256, sha)
  }
  assert.equal(judge.readInboxReceipt(undefined, fs.readFileSync(qc, 'utf8')), null, 'a skipped draft gets no receipt')
  for (const sha of [shaA, shaB, shaC]) assert.ok(refusedReasons.text.includes(sha), 'the sha256 of each draft is shown')
  assert.ok(refusedReasons.text.includes(fs.readFileSync(qc, 'utf8').split('\n')[3]), 'the draft text is shown')
  assert.match(refusedReasons.text, /plan: (create|update|noop)/)
  assert.ok((refusedReasons.text.match(/reason is required|reason must not/g) || []).length >= 3, 'empty and refused reasons ask again')

  const second = await walk([])
  assert.deepEqual(second.result, { accepted: 0, rejected: 0, skipped: 0, quit: true }, 'end of input quits')
  assert.ok(second.text.includes(shaC) && !second.text.includes(shaA) && !second.text.includes(shaB), 'drafts holding a valid receipt are not listed')
  assert.equal(receiptNames().length - receiptsBefore.length, 2, 'end of input writes nothing')
  const eofAtReason = await walk(['a'])
  assert.equal(eofAtReason.result.quit, true)
  assert.equal(receiptNames().length - receiptsBefore.length, 2, 'end of input at the reason prompt writes nothing')

  const qcOriginal = fs.readFileSync(qc, 'utf8')
  const qcRewritten = qcOriginal.replace('Charlie quorble retention rule keeps the frobnicator warm between upgrades', 'Charlie')
  const planOriginal = judge.planInboxPromotion(vault, rel(qc))
  fs.writeFileSync(qc, qcRewritten)
  const planRewritten = judge.planInboxPromotion(vault, rel(qc))
  fs.writeFileSync(qc, qcOriginal)
  assert.notDeepEqual(planOriginal, planRewritten, 'the fixture edit changes the plan')
  const qcPlanLine = (plan) => `plan: ${plan.action}${plan.target ? ` ${plan.target}` : ''}`
  const readFileOriginal = fs.readFileSync
  let qcSwapped = false
  fs.readFileSync = function (file, ...rest) {
    const out = readFileOriginal.call(this, file, ...rest)
    if (!qcSwapped && file === qc) { qcSwapped = true; fs.writeFileSync(qc, qcRewritten) }
    return out
  }
  let qcRaced
  try { qcRaced = await walk(['a', 'racing accept']) } finally { fs.readFileSync = readFileOriginal }
  assert.equal(qcSwapped, true)
  const qcFirstView = qcRaced.text.slice(0, qcRaced.text.indexOf(judge.sha256(qcRewritten)))
  assert.ok(qcFirstView.includes(shaC) && qcFirstView.includes(qcPlanLine(planOriginal)) && !qcFirstView.includes(qcPlanLine(planRewritten)), 'the plan comes from the displayed bytes')
  assert.match(qcRaced.text, /changed after it was shown/)
  assert.ok(qcRaced.text.includes(judge.sha256(qcRewritten)), 'the edited draft is shown again with its new bytes')
  assert.ok(qcRaced.text.slice(qcRaced.text.indexOf(judge.sha256(qcRewritten))).includes(qcPlanLine(planRewritten)))
  assert.equal(qcRaced.result.accepted, 0)
  assert.equal(receiptNames().length - receiptsBefore.length, 2, 'a draft edited after display gets no receipt')
  assert.equal(fs.readFileSync(qc, 'utf8'), qcRewritten)

  const escapeDraft = queueDraft('harvest-2026-10-01-codex-qe.md', 'Echo quorble retention rule keeps the frobnicator warm between upgrades')
  fs.appendFileSync(escapeDraft, '\n\u001b[2Jhidden\n')
  const escaped = await walk(['s', 'q'])
  assert.ok(escaped.text.includes('hidden'), 'the draft with control characters is shown')
  assert.equal(escaped.text.includes('\u001b'), false, 'control characters in a draft are not echoed to the terminal')
  assert.equal(escaped.result.quit, true)


  const { displayText } = await import(path.join(root, '_meta/lib/review-queue.mjs'))
  const cp = (...codes) => String.fromCodePoint(...codes)
  for (const [label, code] of [['tag', 0xe0041], ['word joiner', 0x2060], ['soft hyphen', 0xad], ['grapheme joiner', 0x34f], ['variation selector', 0xfe0f], ['hangul filler', 0x3164], ['rlo', 0x202e], ['line separator', 0x2028], ['escape', 0x1b], ['interlinear annotation', 0xfff9], ['arabic number sign', 0x600]]) {
    assert.equal(displayText(`x${cp(code)}y`), `x\\u{${code.toString(16)}}y`, `${label} is escaped`)
  }
  assert.equal(displayText('café 😀\n\tok'), 'café 😀\n\tok', 'accented text, emoji, newline and tab are unchanged')

  clearInbox()
  const escapedName = `harvest-2026-10-01-codex-${cp(0x1b)}]52;c;QQ==${cp(7)}${cp(0x202e)}-esc.md`
  queueDraft(escapedName, 'Foxtrot quorble retention rule keeps the frobnicator warm between upgrades')
  const brokenDraft = path.join(vault, 'docs/inbox/ai/harvest-2026-10-01-codex-broken.md')
  fs.writeFileSync(brokenDraft, `no frontmatter ${cp(0x1b)}[2J here\n`)
  const hiddenDraft = queueDraft('harvest-2026-10-01-codex-zz.md', 'Golf quorble retention rule keeps the frobnicator warm between upgrades')
  fs.appendFileSync(hiddenDraft, `\ntag${cp(0xe0041)}joiner${cp(0x2060)}end\n`)
  const hostile = await walk(['s', 's'])
  assert.equal(hostile.result.skipped, 2, 'a draft whose view cannot be built does not abort the walk')
  assert.match(hostile.text, /skipped docs\/inbox\/ai\/harvest-2026-10-01-codex-broken\.md: /)
  for (const raw of [cp(0x1b), cp(7), cp(0x202e), cp(0xe0041), cp(0x2060)]) assert.equal(hostile.text.includes(raw), false, `no raw U+${raw.codePointAt(0).toString(16)} reaches the terminal`)
  for (const code of ['1b', '202e', '7']) assert.ok(hostile.text.includes(`\\u{${code}}`), `escaped form of U+${code} is printed`)
  assert.match(hostile.text, /--- end of draft docs\/inbox\/ai\/harvest-2026-10-01-codex-\\u\{1b\}\]52;c;QQ==\\u\{7\}\\u\{202e\}-esc\.md sha256 [0-9a-f]{64} ---/, 'the footer repeats the escaped path and the sha256')
  assert.equal(receiptNames().length - receiptsBefore.length, 2)

  clearInbox()
  queueDraft('harvest-2026-10-01-codex-ha.md', 'Hotel quorble retention rule keeps the frobnicator warm between upgrades')
  const answers = await walk(['abort', 'stop', 'q'])
  assert.equal(answers.result.quit, true)
  assert.equal((answers.text.match(/answer accept, reject, skip or quit/g) || []).length, 2, 'abort and stop ask again')
  assert.equal(receiptNames().length - receiptsBefore.length, 2)
  assert.equal((await walk(['SKIP '])).result.skipped, 1, 'answers are trimmed and case-insensitive')

  clearInbox()
  const unsafe = inbox('harvest-2026-10-01-codex-ia.md', { summary: 'India quorble retention rule keeps the frobnicator warm between upgrades', text: `${body} token ${'gh'}${'p_'}${'A'.repeat(30)}` })
  const notRecorded = await walk(['r', 'unsafe draft'])
  assert.match(notRecorded.text, /not recorded: inbox note contains unsafe content/)
  assert.deepEqual(notRecorded.result, { accepted: 0, rejected: 0, skipped: 0, quit: false })
  assert.equal(receiptNames().length - receiptsBefore.length, 2, 'a refused draft writes no receipt')
  fs.rmSync(unsafe)

  if (process.getuid?.() !== 0) {
    const archiveDraft = queueDraft('harvest-2026-10-01-codex-ja.md', 'Juliet quorble retention rule keeps the frobnicator warm between upgrades')
    const processed = path.join(vault, 'docs/inbox/ai/processed')
    fs.mkdirSync(processed, { recursive: true })
    fs.chmodSync(processed, 0o500)
    let archiveFailed
    try { archiveFailed = await walk(['r', 'archive will fail']) } finally { fs.chmodSync(processed, 0o700) }
    assert.match(archiveFailed.text, /recorded, archive failed: /)
    assert.doesNotMatch(archiveFailed.text, /not recorded/)
    assert.equal(archiveFailed.result.rejected, 1, 'the decision is counted')
    assert.equal(receiptNames().length - receiptsBefore.length, 3, 'the receipt was written before the archive failed')
    assert.equal(fs.existsSync(archiveDraft), true)
    fs.rmSync(archiveDraft)
  }

  clearInbox()
  queueDraft('harvest-2026-10-01-codex-ka.md', 'Kilo quorble retention rule keeps the frobnicator warm between upgrades')
  queueDraft('harvest-2026-10-01-codex-kb.md', 'Lima quorble retention rule keeps the frobnicator warm between upgrades')
  const aheadBefore = receiptNames().length
  const aheadInput = new PassThrough()
  let aheadPrompts = 0
  const aheadOutput = { write: (chunk) => {
    if (/(\? |: )$/.test(String(chunk))) {
      aheadPrompts += 1
      if (aheadPrompts === 1) setImmediate(() => aheadInput.write('a\nwhy\na\nwhy\n'))
      if (aheadPrompts === 3) setImmediate(() => aheadInput.end())
    }
    return true
  } }
  const typedAhead = await runReviewQueue(vault, { input: aheadInput, output: aheadOutput, tty: true })
  assert.equal(typedAhead.accepted, 1, 'lines typed before a draft appeared never answer its prompt')
  assert.equal(typedAhead.quit, true)
  assert.equal(receiptNames().length - aheadBefore, 1)
  clearInbox()


  const hookRead = async (target, onRead, run) => {
    const original = fs.readFileSync
    fs.readFileSync = function (file, ...rest) {
      const out = original.call(this, file, ...rest)
      if (file === target) onRead()
      return out
    }
    try { return await run() } finally { fs.readFileSync = original }
  }

  const raceFirst = queueDraft('harvest-2026-10-02-codex-ma.md', 'Mike quorble retention rule keeps the frobnicator warm between upgrades')
  const raceSecond = queueDraft('harvest-2026-10-02-codex-mb.md', 'November quorble retention rule keeps the frobnicator warm between upgrades')
  const raceBefore = receiptNames().length
  let pushed = false
  let raceInput
  const raced2 = await hookRead(raceSecond, () => { if (!pushed) { pushed = true; setImmediate(() => raceInput.write('r\nwhy\n')) } }, () => walk(['a', 'why'], { setup: (input) => { raceInput = input } }))
  assert.equal(pushed, true)
  assert.deepEqual(raced2.result, { accepted: 1, rejected: 0, skipped: 0, quit: true }, 'input arriving while the next view is built never answers its prompt')
  assert.equal(receiptNames().length - raceBefore, 1)
  assert.equal(fs.existsSync(raceSecond), true)
  clearInbox()

  const churn = queueDraft('harvest-2026-10-02-codex-na.md', 'Oscar quorble retention rule keeps the frobnicator warm between upgrades')
  const churnBefore = receiptNames().length
  const churned = await hookRead(churn, () => fs.appendFileSync(churn, ' x'), () => walk(['a', 'why', 'a', 'why', 'a', 'why']))
  assert.match(churned.text, /skipped docs\/inbox\/ai\/harvest-2026-10-02-codex-na\.md: changed during review 3 times/)
  assert.equal(churned.result.accepted, 0)
  assert.equal(receiptNames().length, churnBefore, 'a draft that keeps changing gets no receipt')
  clearInbox()

  const badBytes = path.join(vault, 'docs/inbox/ai/harvest-2026-10-02-codex-pa.md')
  fs.writeFileSync(badBytes, Buffer.concat([Buffer.from(fs.readFileSync(queueDraft('harvest-2026-10-02-codex-pb.md', 'Papa quorble retention rule keeps the frobnicator warm between upgrades'), 'utf8')), Buffer.from([0xff, 0x0a])]))
  fs.rmSync(path.join(vault, 'docs/inbox/ai/harvest-2026-10-02-codex-pb.md'))
  const invalid = await walk(['s'])
  assert.ok(invalid.text.includes('\\u{fffd}') && !invalid.text.includes(String.fromCodePoint(0xfffd)), 'an invalid byte is marked')
  clearInbox()

  queueDraft('.harvest-2026-10-02-codex-dot.md', 'Quebec quorble retention rule keeps the frobnicator warm between upgrades')
  const dotted = await walk([])
  assert.equal(dotted.text.includes('.harvest-2026-10-02-codex-dot.md'), false, 'dot files are not listed')
  clearInbox()

  console.log('review-gate: ok')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
