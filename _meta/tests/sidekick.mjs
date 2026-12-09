#!/usr/bin/env node
import strict from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  applyFreeformPromote,
  applyStructuralWikilink,
  extractSupersessionTarget,
  judgeFreeformNote,
  judgeStaleSuccessor,
  judgeStructuralLink,
  writeInboxReceipt,
  oneLine,
} from '../lib/promotion-judge.mjs'
import { alambicStateDir } from '../lib/state-dir.mjs'
import { digest, moveChecked, writeTrace } from '../lib/write-journal.mjs'
import { buildOracleReadyDraft } from '../lib/attention/compile.mjs'
import { dedupeCanChange, hooks, isNoop, runSidekick, semanticDedupe } from '../lib/sidekick.mjs'

function assert(condition, message) {
  if (!condition) {
    process.stderr.write(`sidekick tests: ${message}\n`)
    process.exitCode = 1
  }
}

function writeNote(dir, name, { title, status = 'verified', tags = [], body = 'x'.repeat(80), links = [] }) {
  const related = links.map((l) => `- [[${l}]]`).join('\n')
  fs.writeFileSync(path.join(dir, name), `---
type: finding
status: ${status}
summary: "${title} summary for oracle testing purposes here"
sources:
  - "https://example.com/sidekick-test"
created: 2026-07-28
updated: 2026-07-28
tags:
${tags.map((t) => `  - ${t}`).join('\n')}
---

# ${title}

${body}

## Related

${related}
`)
}

const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-sidekick-xdg-'))
process.env.XDG_STATE_HOME = xdg
delete process.env.TYPESAFE_API_KEY
process.env.ALAMBIC_TYPESAFE_AUDIT_FILE = path.join(xdg, 'typesafe-audit.jsonl')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-sidekick-'))
const kb = path.join(tmp, 'kb')
const ref = path.join(tmp, 'ref')
const meta = path.join(tmp, '_meta')
fs.mkdirSync(kb)
fs.mkdirSync(ref)
fs.mkdirSync(meta)
fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), '# t\n')
fs.writeFileSync(path.join(tmp, 'AGENTS.md'), '# t\n')
fs.writeFileSync(path.join(tmp, 'README.md'), '# t\n')
fs.writeFileSync(path.join(tmp, 'package.json'), '{}\n')
fs.mkdirSync(path.join(tmp, 'docs'))
fs.writeFileSync(path.join(kb, '_index.md'), `---
type: reference
status: verified
updated: 2026-07-28
tags:
  - index
---

# Index

## Active durable notes

`)

// Two active notes sharing 3 tags, no link → auto_apply
writeNote(kb, 'alpha-side.md', {
  title: 'Alpha side',
  tags: ['css', 'frontend', 'tokens', 'design-tokens'],
  body: 'Alpha side content about design tokens and progressive CSS systems for components.',
})
writeNote(kb, 'beta-side.md', {
  title: 'Beta side',
  tags: ['css', 'frontend', 'tokens', 'design-tokens'],
  body: 'Beta side content about design tokens and progressive CSS systems for components.',
})

const judgment = judgeStructuralLink(tmp, {
  sourcePath: 'kb/alpha-side.md',
  targetPath: 'kb/beta-side.md',
  sharedTags: ['css', 'frontend', 'tokens', 'design-tokens'],
})
assert(judgment.decision === 'auto_apply', `expected auto_apply got ${judgment.decision} ${JSON.stringify(judgment.oracles)}`)

const applied = applyStructuralWikilink(tmp, 'kb/alpha-side.md', 'beta-side')
assert(applied.ok && applied.changed, 'link should apply')
const raw = fs.readFileSync(path.join(kb, 'alpha-side.md'), 'utf8')
assert(raw.includes('[[beta-side]]'), 'wikilink missing after apply')
assert(applyStructuralWikilink(tmp, 'kb/alpha-side.md', 'gamma-side').changed, 'second link should apply')
const relinked = fs.readFileSync(path.join(kb, 'alpha-side.md'), 'utf8')
assert(/## Related\n\n- \[\[gamma-side\]\]\n- \[\[beta-side\]\]\n/.test(relinked) && !relinked.includes('\n\n\n'), 'each related link adds no blank line')
writeNote(kb, 'crlf-side.md', { title: 'Crlf side' })
const crlfFile = path.join(kb, 'crlf-side.md')
const crlfText = fs.readFileSync(crlfFile, 'utf8')
const crlfHead = crlfText.indexOf('\n# ')
fs.writeFileSync(crlfFile, crlfText.slice(0, crlfHead) + crlfText.slice(crlfHead).replace(/\n/g, '\r\n'))
assert(applyStructuralWikilink(tmp, 'kb/crlf-side.md', 'beta-side').changed, 'crlf related link should apply')
assert(fs.readFileSync(crlfFile, 'utf8').includes('## Related\r\n\r\n- [[beta-side]]\r\n'), 'a crlf related section receives the link')
writeNote(kb, 'eof-side.md', { title: 'Eof side' })
const eofFile = path.join(kb, 'eof-side.md')
fs.writeFileSync(eofFile, fs.readFileSync(eofFile, 'utf8').replace(/## Related\s*$/, '## Related'))
assert(applyStructuralWikilink(tmp, 'kb/eof-side.md', 'beta-side').changed, 'eof related link should apply')
assert(fs.readFileSync(eofFile, 'utf8').endsWith('## Related\n\n- [[beta-side]]\n'), 'a trailing related heading receives the link')

// Secret freeform reject
const bad = path.join(tmp, 'docs', 'bad.md')
fs.mkdirSync(path.join(tmp, 'docs', 'inbox', 'ai'), { recursive: true })
fs.writeFileSync(path.join(tmp, 'docs', 'inbox', 'ai', 'bad.md'), `---
type: finding
status: verified
summary: "this looks like a durable note but embeds a secret token"
sources:
  - "https://example.com"
created: 2026-07-28
updated: 2026-07-28
tags:
  - security
---

# Bad

sk-${'a'.repeat(30)}

More body text here to pass length checks if secrets were not scanned properly.
`)
const free = judgeFreeformNote(tmp, path.join(tmp, 'docs', 'inbox', 'ai', 'bad.md'))
assert(free.decision === 'reject', 'secret freeform must reject')
assert(free.oracles.no_secrets === false, 'no_secrets oracle must fail')

// Good freeform candidate → auto_apply create (unique summary)
const goodPath = path.join(tmp, 'docs', 'inbox', 'ai', 'good-promote.md')
const uniqueSummary = `Unique freeform promote signal ${Date.now()} for sidekick oracle testing path`
fs.writeFileSync(goodPath, `---
type: finding
status: draft
summary: "${uniqueSummary}"
sources:
  - "https://docs.example.org/sidekick-freeform-promote"
created: 2026-07-28
updated: 2026-07-28
tags:
  - automation
  - sidekick
---

# Unique Freeform Promote Signal

${'Durable reusable finding body for freeform oracle promote. '.repeat(12)}

## Practical Implication

Agents should promote only when oracles pass.

## Related

- [[capture-quarantine-before-kb]]
`)
// Fix source to non-placeholder domain - example.org might fail PLACEHOLDER? only example.com
// already using docs.example.org - PLACEHOLDER is example.com and example.invalid
const good = judgeFreeformNote(tmp, goodPath, { freeformBudgetRemaining: 3 })
// sources_inspectable requires https OK
assert(good.decision === 'auto_apply', `good freeform should auto_apply got ${good.decision} ${JSON.stringify(good.oracles)}`)
assert(good.mode === 'create', 'unique note should create')

const stamp = Date.now()
const ready = buildOracleReadyDraft({
  digest: `digest${stamp}`,
  source: 'chrome-history',
  canonical_url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/using_css_custom_properties',
  claim: `Portable attention source ${stamp} stays inspectable for promotion`,
  topics: ['css'],
  signal_weight: 3,
  confidence: 'high',
}, { generatedAt: '2026-10-07T00:00:00.000Z' })
const readyPath = path.join(tmp, 'docs', 'inbox', 'ai', 'promote-ready-attention.md')
fs.mkdirSync(path.dirname(readyPath), { recursive: true })
fs.writeFileSync(readyPath, ready.markdown)
const attentionJudged = judgeFreeformNote(tmp, readyPath, { freeformBudgetRemaining: 3 })
assert(attentionJudged.oracles.sources_inspectable === true, `attention: source must be inspectable ${JSON.stringify(attentionJudged.oracles)}`)
assert(attentionJudged.data.sources.some((source) => source.startsWith('attention:')), 'fixture must carry an attention: source')
assert(attentionJudged.decision === 'auto_apply', `https plus attention: draft should auto_apply, got ${attentionJudged.decision} ${attentionJudged.reason}`)
const grokPath = path.join(tmp, 'docs', 'inbox', 'ai', 'promote-ready-grok.md')
fs.writeFileSync(grokPath, ready.markdown.replace(
  /  - "attention:[^"]+"/,
  `  - "grok:session/${stamp}"`,
))
const grokJudged = judgeFreeformNote(tmp, grokPath, { freeformBudgetRemaining: 3 })
assert(grokJudged.oracles.sources_inspectable === true && grokJudged.decision === 'auto_apply', `grok: source should auto_apply, got ${grokJudged.decision} ${grokJudged.reason}`)
assert(grokJudged.data.sources.some((source) => source.startsWith('grok:')), 'fixture must carry a grok: source')

assert(isNoop({ class: 'stale_successor', oracles: { verified_active: true, missing_successor_link: false } }), 'successor link already present is a no-op')
assert(isNoop({ class: 'structural_link', oracles: { both_active: false, shared_tags: true } }), 'inactive endpoint is a no-op')
assert(!isNoop({ class: 'freeform_note', oracles: { sources_inspectable: false } }), 'freeform failures stay actionable rejections')
assert(!isNoop({ class: 'stale_successor', oracles: { has_successor: false, missing_successor_link: false } }), 'mixed failures stay actionable')

assert(!dedupeCanChange({ mode: 'update', oracles: { parse_ok: true, update_or_unique: true } }), 'a lexical update is never re-decided by Jev')
assert(dedupeCanChange({ mode: 'create', oracles: { parse_ok: true, update_or_unique: true } }), 'a lexical create may be upgraded to update by Jev')
assert(dedupeCanChange({ mode: 'create', oracles: { parse_ok: true, update_or_unique: false } }), 'an undecided dedupe goes to Jev')
assert(!dedupeCanChange({ mode: 'create', oracles: { sources_inspectable: false, update_or_unique: true } }), 'other hard failures skip Jev')

// Jev dedupe: coverage decides update vs create; outage keeps the lexical judgment
const coverClient = (probability) => ({
  calls: 0,
  async systemOne(request) {
    this.calls += 1
    return {
      model: 'jev-1.13.0',
      usage: { input_tokens: 50, output_tokens: 5 },
      answers: Object.fromEntries(Object.keys(request.questions).map((id, index) => [id, { type: 'noul', noul: index === 0 ? probability : 0.1 }])),
    }
  },
})
writeNote(kb, 'dedupe-neighbor.md', { title: 'Dedupe neighbor', tags: ['dedupe'], body: `${uniqueSummary} Existing durable coverage of the same claim.` })
const covered = await semanticDedupe(tmp, good, { enabled: true, env: {}, client: coverClient(0.92) })
assert(covered.mode === 'update' && covered.update_target?.startsWith('kb/'), `high coverage must update, got ${covered.mode} ${JSON.stringify(covered.semantic)}`)
const distinct = await semanticDedupe(tmp, good, { enabled: true, env: {}, client: coverClient(0.2) })
assert(distinct.mode === 'create' && distinct.decision === 'auto_apply', `low coverage must create, got ${distinct.mode}`)
const outage = await semanticDedupe(tmp, good, { enabled: true, env: {}, client: { async systemOne() { throw new Error('connection reset') } } })
const undecided = { ...good, data: { ...good.data, summary: 'zzqxv qqwrtk plooff' }, oracles: { ...good.oracles, update_or_unique: false }, decision: 'quarantine_ready' }
const keptLexical = await semanticDedupe(tmp, undecided, { enabled: true, env: {}, client: coverClient(0.99) })
assert(keptLexical.decision === 'quarantine_ready' && keptLexical.oracles.update_or_unique === false, 'no active dedupe candidate keeps the lexical decision')
assert(outage.mode === good.mode && outage.semantic?.available === false, 'provider outage keeps the lexical dedupe decision')

// Stale successor extraction
writeNote(kb, 'old-stub.md', {
  title: 'Old stub',
  status: 'superseded',
  tags: ['memory'],
  body: '**Superseded** by [[beta-side]].\n\nThin stub body for supersession testing content here.',
  links: ['beta-side'],
})
writeNote(kb, 'still-verified.md', {
  title: 'Still verified',
  tags: ['memory', 'retrieval', 'graph'],
  body: 'Verified note that still points at a superseded stub for stale successor heal tests.',
  links: ['old-stub'],
})
const successor = extractSupersessionTarget(tmp, 'kb/old-stub.md')
assert(successor === 'beta-side', `successor extract got ${successor}`)
const staleJ = judgeStaleSuccessor(tmp, { verifiedPath: 'kb/still-verified.md', stalePath: 'kb/old-stub.md' })
assert(staleJ.decision === 'auto_apply', `stale successor auto_apply ${JSON.stringify(staleJ.oracles)}`)

// Live vault dry-run must not throw
const ROOT = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const live = await runSidekick(ROOT, {
  dryRun: true,
  applyStructural: false,
  applyFreeform: false,
  maxActions: 3,
  seedProposals: false,
  writePulse: false,
})
assert(live.kind === 'sidekick-run', 'live dry-run kind')
assert(live.autonomy?.model?.includes('oracle'), 'autonomy model labeled')
assert(String(live.autonomy?.model || '').includes('v2'), 'model is v2')
assert(Number.isInteger(live.counts?.noop) && Number.isInteger(live.counts?.rejected), 'sidekick separates no-op judgments from actionable rejections')
assert(!fs.existsSync(process.env.ALAMBIC_TYPESAFE_AUDIT_FILE), 'without a credential the sidekick must degrade before any provider call')
assert(Array.isArray(live.actions), 'actions array')
assert((live.next || []).some((line) => line.includes('alambic nightly')), 'next names the local nightly writer')
assert(!(live.next || []).some((line) => /GitHub Actions/.test(line)), 'next no longer names GitHub Actions as the writer')
const autonomous = fs.readFileSync(path.join(ROOT, '_meta/bin/sidekick-autonomous.sh'), 'utf8')
assert(/^#!\/usr\/bin\/env bash\b/.test(autonomous), 'autonomous helper uses bash shebang')
assert(!/^#!\/bin\/zsh\b/.test(autonomous), 'autonomous helper is not zsh')
assert(/obv_attention\(\)/.test(autonomous), 'materialize uses distinct attention wrapper')
assert(!/obv\(\)\s*\{[^}]*attention/.test(autonomous), 'obv is not redefined as attention')
assert(/obv sidekick /.test(autonomous), 'post-materialize sidekick still uses obv')
assert(/obv validate /.test(autonomous), 'post-materialize validate still uses obv')
assert(/obv lint /.test(autonomous), 'post-materialize lint still uses obv')
assert(/obv graph /.test(autonomous), 'post-materialize graph still uses obv')
assert(/ALAMBIC_SIDEKICK_APPLY:-0/.test(autonomous), 'laptop APPLY defaults to dry-run')
assert(!/ALAMBIC_SIDEKICK_APPLY:-1/.test(autonomous), 'APPLY must not default to write')
const materialize = autonomous.split('== "materialize"')[1]?.split('\n# 3)')[0] || ''
assert(/\[\[ "\$\{APPLY\}" == "1" \]\]/.test(materialize), 'materialize confirms only when APPLY=1')
const materializeDry = materialize.split('else')[1] || ''
const materializeDryCommands = materializeDry.split('\n').filter((line) => /promote-suggest --json/.test(line))
assert(materializeDryCommands.length === 1 && !/--confirm/.test(materializeDryCommands[0]), 'APPLY=0 materialize must not pass --confirm')
const attentionArm = autonomous.split('ALAMBIC_SIDEKICK_ATTENTION:-0}" == "1"')[1]?.split('elif')[0] || ''
assert(/ALAMBIC_ATTENTION_PROMOTE_CONFIRM=0/.test(attentionArm), 'sidekick dry-run clears promote confirm for the attention helper')
assert(!/ALAMBIC_ATTENTION_PROMOTE_CONFIRM=0/.test(attentionArm.split('else')[0] || ''), 'APPLY=1 attention helper keeps the default confirm')
const attentionDaily = fs.readFileSync(path.join(ROOT, '_meta/bin/attention-daily-grok.sh'), 'utf8')
assert(/ALAMBIC_ATTENTION_SIDEKICK:-0/.test(attentionDaily), 'attention chain defaults off kb apply')
assert(!/ALAMBIC_ATTENTION_SIDEKICK:-1/.test(attentionDaily), 'attention must not default to apply-all')
assert(/ALAMBIC_ATTENTION_PROMOTE_CONFIRM:-1/.test(attentionDaily), 'standalone attention helper still confirms promote-suggest')
assert(/promote-suggest --json/.test(attentionDaily), 'attention helper can run promote-suggest without --confirm')
assert(!/\/(?:Users|home)\/[^/\s$]+\//.test(attentionDaily), 'attention helper has no absolute home path')
assert(!/\/Volumes\//.test(attentionDaily), 'attention helper has no mounted-volume path')
assert(!/LaunchAgent/i.test(attentionDaily), 'attention helper does not prescribe LaunchAgent')

const attentionSkill = fs.readFileSync(path.join(ROOT, '_meta/skills/alambic-attention-review.md'), 'utf8')
const attentionPrompt = fs.readFileSync(path.join(ROOT, '_meta/prompts/attention-daily-grok.md'), 'utf8')
const attentionLib = fs.readFileSync(path.join(ROOT, '_meta/lib/attention/index.mjs'), 'utf8')
for (const [rel, text] of [
  ['_meta/skills/alambic-attention-review.md', attentionSkill],
  ['_meta/prompts/attention-daily-grok.md', attentionPrompt],
  ['_meta/lib/attention/index.mjs', attentionLib],
]) {
  assert(!/\/Volumes\//.test(text), `${rel} has no mounted-volume path`)
  assert(!/LaunchAgent/i.test(text), `${rel} does not prescribe LaunchAgent`)
}
assert(/ALAMBIC_ROOT/.test(attentionSkill), 'attention skill uses portable ALAMBIC_ROOT')
assert(/ALAMBIC_ROOT/.test(attentionPrompt), 'attention prompt uses portable ALAMBIC_ROOT')
assert(/05:15/.test(attentionPrompt), 'attention prompt hour matches GHA 05:15 UTC')
assert(!/scheduled 06:00/.test(attentionPrompt), 'attention prompt does not use stale 06:00 hour')

const dailyWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/alambic-sidekick-daily.yml'), 'utf8')
const dailyGitAdd = dailyWorkflow.split('\n').filter((line) => /^\s*git add\b/.test(line)).join('\n')
assert(/git add -u -- docs\/inbox\/ai\/promote-ready/.test(dailyGitAdd), 'daily writer stages promote-ready deletions with git add -u')
assert(!/git add -A docs\/inbox\//.test(dailyGitAdd), 'daily writer must not git add -A docs/inbox/')
assert(!/docs\/inbox\/ai\/processed/.test(dailyGitAdd), 'daily writer must not force-track processed/')

const contract = JSON.parse(fs.readFileSync(path.join(ROOT, '_meta/automation-contract.json'), 'utf8'))
assert(contract.writer?.kind === 'local-launchd', 'contract writer is the local LaunchAgent')
assert(contract.writer?.id === 'alambic-nightly' && contract.writer?.command === 'alambic nightly --push', 'contract writer runs nightly --push')
assert(contract.writer?.manual_fallback === '.github/workflows/alambic-sidekick-daily.yml', 'contract keeps the manual workflow')
assert(!/^\s*schedule:/m.test(dailyWorkflow), 'the GitHub workflow has no schedule trigger')
assert(contract.writer?.laptop_default === 'dry-run', 'contract laptop default is dry-run')
assert(!(contract.legacy_writers || []).some((row) => row.expected_active), 'legacy writers stay inactive')

const liveWriterDocs = [
  'ref/current-work.md',
  'kb/alambic-self-improvement-loop.md',
  'ref/technical-attention-intake.md',
].map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n')
assert(!/sidekick:all/.test(liveWriterDocs), 'live refs do not prescribe sidekick:all')
assert(!/Library\/LaunchAgents/.test(liveWriterDocs), 'live refs have no LaunchAgent machine path')

assert(fs.readFileSync(path.join(kb, 'alpha-side.md'), 'utf8').includes('[[beta-side]]'), 'link persists')

// Apply must audit under sidekick/audits and must not mint a human review receipt.
{
  const { spawnSync } = await import('node:child_process')
  const crypto = await import('node:crypto')
  const { readReviewLedger } = await import('../lib/review-ledger.mjs')
  const { runLivingLoopPulse } = await import('../lib/loop-pulse.mjs')
  const priorState = process.env.ALAMBIC_STATE_DIR
  const applyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-sidekick-audit-'))
  const applyState = path.join(applyRoot, 'state')
  const applyVault = path.join(applyRoot, 'vault')
  process.env.ALAMBIC_STATE_DIR = applyState
  const note = (name, title) => `---
type: finding
status: verified
summary: "${title} durable token note for the sidekick audit fixture"
sources:
  - "https://example.org/${name}"
created: 2026-10-07
updated: 2026-10-07
tags:
  - css
  - tokens
  - design-tokens
---

# ${title}

${'Shared design-token guidance for the sidekick structural apply fixture. '.repeat(4)}
`
  try {
    fs.mkdirSync(path.join(applyVault, 'kb'), { recursive: true })
    fs.mkdirSync(path.join(applyVault, 'ref'), { recursive: true })
    fs.mkdirSync(path.join(applyVault, 'docs/inbox'), { recursive: true })
    fs.mkdirSync(path.join(applyVault, '_meta'), { recursive: true })
    fs.copyFileSync(path.join(ROOT, '_meta/note.schema.json'), path.join(applyVault, '_meta/note.schema.json'))
    fs.copyFileSync(path.join(ROOT, 'ref/knowledge-health.base'), path.join(applyVault, 'ref/knowledge-health.base'))
    for (const file of ['CLAUDE.md', 'AGENTS.md', 'README.md']) fs.writeFileSync(path.join(applyVault, file), '# t\n')
    fs.writeFileSync(path.join(applyVault, 'package.json'), '{}\n')
    fs.writeFileSync(path.join(applyVault, 'kb/palette-side.md'), note('palette-side', 'Palette side'))
    fs.writeFileSync(path.join(applyVault, 'kb/token-side.md'), note('token-side', 'Token side'))
    fs.writeFileSync(path.join(applyVault, 'kb/_index.md'), `---
type: reference
status: verified
summary: "Index for the sidekick audit fixture"
created: 2026-10-07
updated: 2026-10-07
tags:
  - index
---

# Index

## Active durable notes

- [[palette-side]]
- [[token-side]]
`)
    const applied = await runSidekick(applyVault, {
      dryRun: false,
      applyStructural: true,
      applyFreeform: false,
      maxActions: 4,
      seedProposals: false,
      writePulse: false,
    })
    assert(applied.ok === true && !applied.aborted, `structural apply should succeed: ${applied.aborted || applied.message || ''} ${JSON.stringify(applied.validation || {})}`)
    const structural = (applied.actions || []).filter((item) => item.type === 'structural_link' && item.applied)
    assert(structural.length === 1, `expected one structural apply, got ${structural.length}`)
    const palette = fs.readFileSync(path.join(applyVault, 'kb/palette-side.md'), 'utf8')
    const tokens = fs.readFileSync(path.join(applyVault, 'kb/token-side.md'), 'utf8')
    assert(palette.includes('[[token-side]]') && tokens.includes('[[palette-side]]'), 'structural apply must edit both notes before the audit is written')
    const reviewDir = path.join(applyState, 'reviews')
    const reviewFiles = fs.existsSync(reviewDir) ? fs.readdirSync(reviewDir).filter((name) => name.endsWith('.json')) : []
    assert(reviewFiles.length === 0, `apply must not write human review receipts, got ${reviewFiles.join(',')}`)
    const proposalDir = path.join(applyState, 'proposals')
    const proposalFiles = fs.existsSync(proposalDir) ? fs.readdirSync(proposalDir).filter((name) => name.endsWith('.json')) : []
    assert(proposalFiles.length === 0, 'apply must not mint a dummy proposal for the audit')
    const proposal = {
      version: 1,
      action: 'noop',
      target: '',
      source_refs: ['kb/_index.md'],
      trust: 'trusted-local',
      rationale: 'noop proposal for the oracle-prefix review refusal',
      preimage_sha256: '',
      patch: '',
    }
    const proposalSha = crypto.createHash('sha256').update(JSON.stringify(proposal)).digest('hex')
    fs.mkdirSync(path.join(applyState, 'proposals'), { recursive: true })
    const proposalPath = path.join(applyState, 'proposals', `${proposalSha}.json`)
    fs.writeFileSync(proposalPath, `${JSON.stringify({ ...proposal, mode: 'shadow', proposal_sha256: proposalSha })}\n`)
    const refusedReview = spawnSync(process.execPath, [
      path.join(ROOT, '_meta/alambic.mjs'),
      'review', '--proposal', proposalPath, '--decision', 'accept', '--reason', 'oracle: ok',
    ], {
      encoding: 'utf8',
      env: { ...process.env, ALAMBIC_ROOT: applyVault, ALAMBIC_STATE_DIR: applyState },
    })
    const reviewsAfterRefusal = fs.existsSync(reviewDir) ? fs.readdirSync(reviewDir).filter((name) => name.endsWith('.json')) : []
    assert(refusedReview.status !== 0 && /must not start with oracle:/.test(refusedReview.stderr), `oracle-prefixed reason must be refused: ${refusedReview.status} ${refusedReview.stderr}`)
    assert(reviewsAfterRefusal.length === 0, `refused review must not write a receipt, got ${reviewsAfterRefusal.join(',')}`)
    fs.rmSync(proposalPath)
    const auditDir = path.join(applyState, 'sidekick', 'audits')
    const auditFiles = fs.readdirSync(auditDir).filter((name) => name.endsWith('.json'))
    assert(auditFiles.length === 1 && /^\d{4}-\d{2}-\d{2}-[a-f0-9]{16}\.json$/.test(auditFiles[0]), `expected one hashed audit file, got ${auditFiles.join(',')}`)
    const audit = JSON.parse(fs.readFileSync(path.join(auditDir, auditFiles[0]), 'utf8'))
    const auditId = crypto.createHash('sha256').update(JSON.stringify({
      version: audit.version,
      kind: audit.kind,
      decision: audit.decision,
      reason: audit.reason,
      applied_at: audit.applied_at,
      meta: audit.meta,
    })).digest('hex').slice(0, 16)
    assert(audit.kind === 'oracle-audit' && audit.decision === 'auto_apply' && auditFiles[0].includes(auditId), 'audit digest must come from crypto.createHash')
    const auditFn = fs.readFileSync(path.join(ROOT, '_meta/lib/sidekick.mjs'), 'utf8').split('function writeOracleAudit')[1]
    assert(auditFn.includes("crypto.createHash('sha256')") && !/\bsha256\(/.test(auditFn), 'writeOracleAudit must not call an unbound sha256')

    fs.mkdirSync(reviewDir, { recursive: true })
    for (let index = 0; index < 20; index += 1) {
      fs.writeFileSync(path.join(reviewDir, `oracle-${index}.json`), `${JSON.stringify({
        version: 1,
        proposal_sha256: 'a'.repeat(64),
        decision: 'accept',
        reason: `oracle:structural leftover ${index}`,
        reviewed_at: '2026-10-07T00:00:00.000Z',
        receipt_sha256: 'b'.repeat(64),
      })}\n`)
    }
    const leftovers = readReviewLedger(applyState)
    assert(leftovers.human_count === 0 && leftovers.oracle_count === 20, 'oracle-labeled reviews are leftovers, not human receipts')
    const blocked = runLivingLoopPulse(applyVault, { seedProposals: false, runEvals: false, writeInbox: false, writePulseFile: false })
    assert(blocked.living_loop.reviews === 0 && blocked.living_loop.oracle_review_leftovers === 20, 'pulse review count ignores oracle leftovers')
    assert(blocked.checklist.reviews_ge_20 === false && blocked.checklist.supervision_ready === false, 'twenty oracle leftovers must not open the supervision gate')

    for (let index = 0; index < 20; index += 1) {
      const payload = {
        version: 1,
        proposal_sha256: crypto.createHash('sha256').update(`human-${index}`).digest('hex'),
        decision: 'accept',
        reason: `human review ${index}`,
        reviewed_at: '2026-10-07T00:00:00.000Z',
      }
      const receipt = { ...payload, receipt_sha256: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex') }
      fs.writeFileSync(path.join(reviewDir, `${payload.proposal_sha256}.json`), `${JSON.stringify(receipt)}\n`)
    }
    fs.mkdirSync(path.join(applyState, 'feedback'), { recursive: true })
    fs.writeFileSync(path.join(applyState, 'feedback', 'counts.json'), `${JSON.stringify({ version: 1, hit: 10, miss: 0, stale: 0, wrong: 0 })}\n`)
    const opened = runLivingLoopPulse(applyVault, { seedProposals: false, runEvals: false, writeInbox: false, writePulseFile: false })
    assert(opened.living_loop.reviews === 20 && opened.checklist.reviews_ge_20 === true && opened.checklist.supervision_ready === true, 'twenty human receipts with feedback open the supervision gate')
    const status = spawnSync(process.execPath, [path.join(ROOT, '_meta/alambic.mjs'), 'loop', '--json'], {
      encoding: 'utf8',
      env: { ...process.env, ALAMBIC_ROOT: applyVault, ALAMBIC_STATE_DIR: applyState },
    })
    assert(status.status === 0, status.stderr)
    const statusReport = JSON.parse(status.stdout)
    assert(statusReport.living_loop.reviews === 20 && statusReport.living_loop.oracle_review_leftovers === 20, 'loop counts human receipts and reports oracle leftovers separately')
    assert(statusReport.checklist.reviews_ge_20 === true && statusReport.checklist.supervision_ready === true, 'loop checklist must open on human receipts, not oracle leftovers')
  } finally {
    if (priorState === undefined) delete process.env.ALAMBIC_STATE_DIR
    else process.env.ALAMBIC_STATE_DIR = priorState
    fs.rmSync(applyRoot, { recursive: true, force: true })
  }
}

// Autonomous lane: the sidekick promotes from docs/inbox/ai only; manual notes wait for review --inbox.
{
  const { applyFreeformPromote, reviewInbox, writeInboxReceipt } = await import('../lib/promotion-judge.mjs')
  const priorState = process.env.ALAMBIC_STATE_DIR
  const laneRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-sidekick-lane-'))
  const laneVault = path.join(laneRoot, 'vault')
  process.env.ALAMBIC_STATE_DIR = path.join(laneRoot, 'state')
  const covered = 'The retry budget and the backoff jitter keep the sync worker stable when the network flaps during a long import. '.repeat(2).trim()
  const kbNote = (title, summary, text) => `---
type: finding
status: verified
summary: "${summary}"
sources:
  - "https://docs.example.org/${title}"
created: 2026-10-07
updated: 2026-10-07
tags:
  - sync
---

# ${title}

${text}
`
  const draft = (title, summary, text) => `---
type: finding
status: draft
summary: "${summary}"
sources:
  - "https://docs.example.org/${title}"
created: 2026-10-07
updated: 2026-10-07
tags:
  - sync
---

# ${title}

${text}
`
  const promotable = (word) => `${word} stage uses a bounded queue and explicit acknowledgements. `.repeat(5)
  const options = { dryRun: false, applyStructural: false, applyFreeform: true, seedProposals: false, writePulse: false }
  try {
    for (const dir of ['kb', 'ref', 'docs/inbox/ai', 'docs/inbox/manual', 'docs/inbox/other', '_meta']) fs.mkdirSync(path.join(laneVault, dir), { recursive: true })
    fs.copyFileSync(path.join(ROOT, '_meta/note.schema.json'), path.join(laneVault, '_meta/note.schema.json'))
    fs.copyFileSync(path.join(ROOT, 'ref/knowledge-health.base'), path.join(laneVault, 'ref/knowledge-health.base'))
    for (const file of ['CLAUDE.md', 'AGENTS.md', 'README.md']) fs.writeFileSync(path.join(laneVault, file), '# t\n')
    fs.writeFileSync(path.join(laneVault, 'package.json'), '{}\n')
    fs.writeFileSync(path.join(laneVault, 'kb/_index.md'), '---\ntype: reference\nstatus: verified\nsummary: "Index for the lane fixture"\ncreated: 2026-10-07\nupdated: 2026-10-07\ntags:\n  - index\n---\n\n# Index\n\n## Active durable notes\n\n- [[sync-worker]]\n')
    fs.writeFileSync(path.join(laneVault, 'kb/sync-worker.md'), kbNote('sync-worker', 'Sync worker retry budget and backoff jitter keep imports stable', covered))
    const files = {
      aiNote: ['docs/inbox/ai/queue-stage.md', draft('queue-stage', 'Quasar ingest queue stage uses bounded queues and acknowledgements', promotable('quasar'))],
      manualNote: ['docs/inbox/manual/pulsar-stage.md', draft('pulsar-stage', 'Pulsar export stage uses bounded queues and acknowledgements', promotable('pulsar'))],
      otherNote: ['docs/inbox/other/nebula-stage.md', draft('nebula-stage', 'Nebula relay stage uses bounded queues and acknowledgements', promotable('nebula'))],
      manualNoop: ['docs/inbox/manual/covered.md', draft('sync-worker', 'Sync worker retry budget and backoff jitter keep imports stable', covered)],
      aiNoop: ['docs/inbox/ai/covered-ai.md', draft('sync-worker', 'Sync worker retry budget and backoff jitter keep imports stable', covered)],
    }
    for (const [rel, text] of Object.values(files)) fs.writeFileSync(path.join(laneVault, rel), text)
    const bytes = (rel) => fs.readFileSync(path.join(laneVault, rel))
    const manualNoopJudged = judgeFreeformNote(laneVault, path.join(laneVault, files.manualNoop[0]))
    assert(manualNoopJudged.decision === 'noop', `fixture manual note must judge noop on its own, got ${manualNoopJudged.decision}`)
    assert(judgeFreeformNote(laneVault, path.join(laneVault, files.manualNote[0])).decision === 'auto_apply', 'the judge itself must still accept manual notes for human review')

    const outsideNote = path.join(laneRoot, 'outside.md')
    const outsideText = draft('zenith-stage', 'Zenith sink stage uses bounded queues and acknowledgements', promotable('zenith'))
    fs.writeFileSync(outsideNote, outsideText)
    fs.symlinkSync('../manual/pulsar-stage.md', path.join(laneVault, 'docs/inbox/ai/link-manual.md'))
    fs.symlinkSync(outsideNote, path.join(laneVault, 'docs/inbox/ai/link-outside.md'))
    fs.symlinkSync('../other', path.join(laneVault, 'docs/inbox/ai/linkdir'))
    const dry = await runSidekick(laneVault, { ...options, dryRun: true })
    assert(!JSON.stringify(dry).includes('docs/inbox/ai/link'), 'symlinked files and folders are never judged')
    const listed = JSON.stringify(dry)
    assert(!listed.includes('docs/inbox/manual/') && !listed.includes('docs/inbox/other/'), 'dry-run must not list manual or other lane files')
    assert(listed.includes('docs/inbox/ai/queue-stage.md'), 'dry-run still lists the ai lane')

    const run = await runSidekick(laneVault, options)
    assert(run.ok === true && !run.aborted, `lane run should succeed: ${run.aborted || run.message || ''}`)
    assert(!fs.existsSync(path.join(laneVault, files.aiNote[0])), 'the ai note is promoted and removed')
    assert(!fs.existsSync(path.join(laneVault, files.aiNoop[0])) && fs.existsSync(path.join(laneVault, 'docs/inbox/ai/processed/noop-covered-ai.md')), 'an ai noop is still archived')
    for (const key of ['manualNote', 'otherNote', 'manualNoop']) {
      assert(bytes(files[key][0]).equals(Buffer.from(files[key][1])), `${files[key][0]} must stay in place, byte-identical`)
    }
    assert(!fs.existsSync(path.join(laneVault, 'docs/inbox/manual/processed')), 'nothing is archived from the manual lane')
    const kbText = () => fs.readdirSync(path.join(laneVault, 'kb')).map((name) => fs.readFileSync(path.join(laneVault, 'kb', name), 'utf8')).join('\n')
    assert(kbText().includes('quasar stage'), 'the ai note reaches kb')
    assert(!kbText().includes('pulsar stage') && !kbText().includes('nebula stage'), 'manual and other-lane notes never reach kb')

    assert(!kbText().includes('zenith stage'), 'a link to a file outside the vault is never promoted')
    assert(fs.lstatSync(path.join(laneVault, 'docs/inbox/ai/link-outside.md')).isSymbolicLink() && fs.readFileSync(outsideNote, 'utf8') === outsideText, 'linked targets stay in place and untouched')

    const forged = judgeFreeformNote(laneVault, path.join(laneVault, files.manualNote[0]))
    assert(applyFreeformPromote(laneVault, forged).error === 'review-required', 'apply refuses a manual note without an accept receipt for its bytes')
    assert(bytes(files.manualNote[0]).equals(Buffer.from(files.manualNote[1])), 'the refused apply leaves the note in place')

    const staleManual = ['docs/inbox/manual/stale.md', draft('stale-stage', 'Stale relay stage uses bounded queues and acknowledgements', promotable('stale'))]
    fs.writeFileSync(path.join(laneVault, staleManual[0]), staleManual[1])
    reviewInbox(laneVault, staleManual[0], { decision: 'accept', reason: 'checked by hand', tty: true })
    const editedManual = staleManual[1].replace('updated: 2026-10-07', 'updated: 2026-10-08')
    fs.writeFileSync(path.join(laneVault, staleManual[0]), editedManual)
    const rejectManual = ['docs/inbox/manual/rejected-receipt.md', draft('rejected-stage', 'Rejected relay stage uses bounded queues and acknowledgements', promotable('rejected'))]
    fs.writeFileSync(path.join(laneVault, rejectManual[0]), rejectManual[1])
    writeInboxReceipt(undefined, { inboxPath: rejectManual[0], text: rejectManual[1], decision: 'reject', reason: 'not wanted' })
    const externalRoot = path.join(laneRoot, 'external')
    fs.mkdirSync(path.join(externalRoot, 'ai'), { recursive: true })
    const externalFile = path.join(externalRoot, 'ai/stage.md')
    const externalText = draft('external-stage', 'External relay stage uses bounded queues and acknowledgements', promotable('external'))
    fs.writeFileSync(externalFile, externalText)
    const priorStaged = process.env.ALAMBIC_STAGED
    process.env.ALAMBIC_STAGED = externalRoot
    try {
      const external = await runSidekick(laneVault, options)
      assert(external.ok === true, 'run with an external staged root should succeed')
    } finally {
      if (priorStaged === undefined) delete process.env.ALAMBIC_STAGED
      else process.env.ALAMBIC_STAGED = priorStaged
    }
    assert(fs.readFileSync(externalFile, 'utf8') === externalText && !kbText().includes('external stage'), 'a staged root outside the vault is neither judged nor moved')
    await runSidekick(laneVault, options)
    assert(bytes(staleManual[0]).equals(Buffer.from(editedManual)) && !kbText().includes('stale stage'), 'a receipt for older bytes is not a candidate')
    assert(bytes(rejectManual[0]).equals(Buffer.from(rejectManual[1])) && !kbText().includes('rejected stage'), 'a reject receipt is not a candidate')

    fs.rmSync(path.join(laneVault, 'docs/inbox/ai/link-manual.md'))
    const accepted = reviewInbox(laneVault, files.manualNote[0], { decision: 'accept', reason: 'checked by hand', tty: true })
    assert(['create', 'update'].includes(accepted.plan.action), `review --inbox still plans a manual note: ${JSON.stringify(accepted.plan)}`)
    const afterAccept = await runSidekick(laneVault, options)
    assert(afterAccept.ok === true, `run after accept should succeed: ${afterAccept.aborted || afterAccept.message || ''} ${JSON.stringify(afterAccept.validation || {}).slice(0, 600)}`)
    assert(!fs.existsSync(path.join(laneVault, files.manualNote[0])), 'a human-accepted manual note is promoted')
    assert(kbText().includes('pulsar stage'), 'the accepted manual note reaches kb')
    assert(bytes(files.otherNote[0]).equals(Buffer.from(files.otherNote[1])), 'an unreviewed other-lane note stays untouched')
    const rejected = reviewInbox(laneVault, files.manualNoop[0], { decision: 'reject', reason: 'not needed', tty: true })
    assert(rejected.decision === 'reject' && !fs.existsSync(path.join(laneVault, files.manualNoop[0])), 'a human reject still archives a manual note')
  } finally {
    if (priorState === undefined) delete process.env.ALAMBIC_STATE_DIR
    else process.env.ALAMBIC_STATE_DIR = priorState
    fs.rmSync(laneRoot, { recursive: true, force: true })
  }
}

{
  const { freeformDailyBudget } = await import('../lib/promotion-judge.mjs')
  const priorState = process.env.ALAMBIC_STATE_DIR
  const priorBudget = process.env.ALAMBIC_FREEFORM_BUDGET_FILE
  const undoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-sidekick-undo-'))
  const undoVault = path.join(undoRoot, 'vault')
  process.env.ALAMBIC_STATE_DIR = path.join(undoRoot, 'state')
  delete process.env.ALAMBIC_FREEFORM_BUDGET_FILE
  const inbox = path.join(undoVault, 'docs/inbox/ai')
  const draft = (title, summary, link, words) => `---
type: finding
status: draft
summary: "${summary}"
sources:
  - "https://docs.example.org/${title.toLowerCase().replace(/\W+/g, '-')}"
created: 2026-10-07
updated: 2026-10-07
tags:
  - automation
---

# ${title}

${`${words} `.repeat(30)}

## Related

- [[${link}]]
`
  const anchor = `---
type: finding
status: verified
summary: "Anchor note about glacier moraine sediment dating methods and field sampling"
sources:
  - "https://docs.example.org/anchor"
created: 2026-10-07
updated: 2026-10-07
tags:
  - geology
---

# Anchor note

${'Glacier moraine sediment dating relies on cosmogenic nuclides and careful field sampling. '.repeat(4)}

## Related

`
  const run = () => runSidekick(undoVault, { dryRun: false, applyStructural: true, applyFreeform: true, maxActions: 12, maxFreeform: 3, seedProposals: false, writePulse: false })
  try {
    fs.mkdirSync(path.join(undoVault, 'kb'), { recursive: true })
    fs.mkdirSync(path.join(undoVault, 'ref'), { recursive: true })
    fs.mkdirSync(inbox, { recursive: true })
    fs.mkdirSync(path.join(undoVault, '_meta'), { recursive: true })
    fs.copyFileSync(path.join(ROOT, '_meta/note.schema.json'), path.join(undoVault, '_meta/note.schema.json'))
    fs.copyFileSync(path.join(ROOT, 'ref/knowledge-health.base'), path.join(undoVault, 'ref/knowledge-health.base'))
    for (const file of ['CLAUDE.md', 'AGENTS.md', 'README.md']) fs.writeFileSync(path.join(undoVault, file), '# t\n')
    fs.writeFileSync(path.join(undoVault, 'package.json'), '{}\n')
    fs.writeFileSync(path.join(undoVault, 'kb/anchor-note.md'), anchor)
    const indexText = `---
type: reference
status: verified
summary: "Index for the sidekick undo fixture"
created: 2026-10-07
updated: 2026-10-07
tags:
  - index
---

# Index

## Active durable notes

- [[anchor-note]]
`
    fs.writeFileSync(path.join(undoVault, 'kb/_index.md'), indexText)
    const badFile = path.join(inbox, 'a-bad-draft.md')
    const goodFile = path.join(inbox, 'z-good-draft.md')
    const badText = draft('Basalt column cooling', 'Basalt column cooling joints form hexagonal prisms during slow contraction', 'vanished-note', 'Hexagonal basalt columns record cooling front contraction and joint spacing.')
    const goodText = draft('Tidal resonance harbour', 'Harbour seiche resonance amplifies tidal oscillation inside narrow basins', 'anchor-note', 'Harbour basins resonate with tidal forcing when basin length matches wave period.')
    fs.writeFileSync(badFile, badText)
    fs.writeFileSync(goodFile, goodText)
    const snapshotDir = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort().map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]))

    const first = await run()
    const rolled = first.actions.filter((item) => item.rolled_back)
    assert(first.ok === true, `undo run 1 must end ok after the rollback: ${JSON.stringify(first.validation)}`)
    assert(rolled.length === 1 && rolled[0].type === 'freeform_promote' && rolled[0].applied === false && /vanished-note/.test(rolled[0].error), `run 1 must report one rolled back promotion with the error: ${JSON.stringify(rolled.map((a) => a.error))}`)
    assert(!fs.existsSync(path.join(undoVault, 'kb/basalt-column-cooling.md')), 'rolled back promotion must not leave its kb note')
    assert(fs.readFileSync(path.join(undoVault, 'kb/_index.md'), 'utf8').includes('[[tidal-resonance-harbour]]') && !fs.readFileSync(path.join(undoVault, 'kb/_index.md'), 'utf8').includes('basalt'), 'index keeps only the good entry')
    assert(fs.existsSync(badFile) && fs.readFileSync(badFile, 'utf8') === badText, 'rolled back draft must be restored byte for byte')
    assert(!fs.existsSync(path.join(inbox, 'processed')) || !fs.readdirSync(path.join(inbox, 'processed')).some((name) => name.includes('basalt') || name.includes('bad')), 'no archived copy of the bad draft remains')
    assert(fs.existsSync(path.join(undoVault, 'kb/tidal-resonance-harbour.md')) && !fs.existsSync(goodFile), 'good draft is promoted and archived')
    assert(first.counts.freeform_applied === 1 && first.counts.rolled_back === 1 && freeformDailyBudget().count === 1, `budget charges only the kept promotion: ${JSON.stringify(first.counts)} ${freeformDailyBudget().count}`)
    assert(first.next.some((line) => line.includes('a-bad-draft.md') && line.includes('vanished-note')), `next must name the draft and the error: ${JSON.stringify(first.next)}`)
    assert(first.freeform.promoted === 1 && first.freeform.kept_by_reason.rolled_back === 1 && first.freeform.expired === 0, `a rolled back promotion is kept with reason rolled_back, not promoted: ${JSON.stringify(first.freeform)}`)
    const keptTree = snapshotDir(path.join(undoVault, 'kb'))

    const second = await run()
    assert(second.ok === true, 'undo run 2 ok')
    assert(!second.actions.some((item) => item.judgment?.path === 'docs/inbox/ai/a-bad-draft.md'), 'unchanged bad draft must not be applied again')
    assert(second.review_required.some((item) => item.path === 'docs/inbox/ai/a-bad-draft.md'), 'unchanged bad draft is surfaced for review')
    assert(second.freeform.kept_by_reason.rolled_back === 1 && second.freeform.promoted === 0, 'a guarded draft is kept with reason rolled_back')
    assert(freeformDailyBudget().count === 1, 'skipped draft spends no budget')
    assert(JSON.stringify(snapshotDir(path.join(undoVault, 'kb'))) === JSON.stringify(keptTree), 'run 2 leaves kb untouched')

    fs.writeFileSync(badFile, badText.replace('[[vanished-note]]', '[[anchor-note]]'))
    const third = await run()
    assert(third.ok === true && fs.existsSync(path.join(undoVault, 'kb/basalt-column-cooling.md')), `edited draft is promoted: ${JSON.stringify(third.counts)} ${JSON.stringify(third.review_required)}`)
    assert(freeformDailyBudget().count === 2, 'kept promotion spends budget')

    const treeBefore = { kb: snapshotDir(path.join(undoVault, 'kb')), inbox: snapshotDir(path.join(undoVault, 'docs/inbox')) }
    const updateDraft = path.join(inbox, 'm-update-draft.md')
    fs.writeFileSync(updateDraft, `---
type: finding
status: draft
summary: "Anchor note about glacier moraine sediment dating methods and field sampling"
sources:
  - "https://docs.example.org/anchor"
created: 2026-10-07
updated: 2026-10-07
tags:
  - geology
---

# Moraine dating update

${'Moraine boulders accumulate cosmogenic nuclides so exposure ages follow from sampling. '.repeat(4)}

## Related

- [[vanished-note]]
`)
    treeBefore.inbox = snapshotDir(path.join(undoVault, 'docs/inbox'))
    const fourth = await run()
    const edited = fourth.actions.filter((item) => item.judgment?.path === 'docs/inbox/ai/m-update-draft.md')
    assert(edited.length === 1 && edited[0].judgment.mode === 'update' && edited[0].rolled_back === true, `update promotion that breaks validation is rolled back: ${JSON.stringify(edited.map((a) => [a.judgment.mode, a.applied, a.rolled_back, a.error]))}`)
    assert(JSON.stringify(snapshotDir(path.join(undoVault, 'kb'))) === JSON.stringify(treeBefore.kb), 'rolled back update restores the edited note and the index')
    assert(JSON.stringify(snapshotDir(path.join(undoVault, 'docs/inbox'))) === JSON.stringify(treeBefore.inbox), 'rolled back update restores the inbox')
    assert(fourth.ok === true, 'undo run 4 ok')
    const recordFile = path.join(process.env.ALAMBIC_STATE_DIR, 'sidekick', 'rolled-back.json')
    assert(fs.existsSync(recordFile) && JSON.parse(fs.readFileSync(recordFile, 'utf8'))['docs/inbox/ai/m-update-draft.md']?.sha256, 'a restored vault records the draft')
    assert(!/[\n\u0000-\u001f]/.test(edited[0].error) && edited[0].error.length <= 200, 'rollback error is one capped line')
    const dirty = oneLine(`bad\n\u0007line\u0001${'x'.repeat(400)}`)
    assert(!/[\u0000-\u001f\u007f-\u009f]/.test(dirty) && dirty.length === 200 && dirty.startsWith('bad line x'), 'oneLine strips control characters and caps the text')

    for (const malformed of ['null', '[1,2]', '"text"']) {
      fs.writeFileSync(recordFile, malformed)
      const mal = await run()
      assert(mal.ok === true && mal.actions.some((item) => item.judgment?.path === 'docs/inbox/ai/m-update-draft.md' && item.rolled_back), `malformed record ${malformed} reads as empty without aborting the run`)
    }

    const throwBase = 'y-throw-draft'
    fs.writeFileSync(path.join(inbox, `${throwBase}.md`), draft('Quartz vein deposition', 'Quartz vein deposition proceeds from silica rich hydrothermal fluid cooling slowly', 'anchor-note', 'Hydrothermal silica precipitates along fracture walls as the fluid cools.'))
    fs.mkdirSync(path.join(inbox, 'processed'), { recursive: true })
    for (let attempt = 0; attempt < 20; attempt += 1) fs.writeFileSync(path.join(inbox, 'processed', `created-${throwBase}${attempt ? `-${attempt}` : ''}.md`), 'taken\n')
    const kbBeforeThrow = snapshotDir(path.join(undoVault, 'kb'))
    const thrown = await run()
    const thrownAction = thrown.actions.find((item) => item.judgment?.path === `docs/inbox/ai/${throwBase}.md`)
    assert(thrown.ok === true && thrownAction?.rolled_back === true && /no free archive name/.test(thrownAction.error), `an apply that throws after writing is undone: ${JSON.stringify(thrownAction?.error)}`)
    assert(JSON.stringify(snapshotDir(path.join(undoVault, 'kb'))) === JSON.stringify(kbBeforeThrow), 'throwing apply leaves no kb note and no index entry')
    assert(fs.existsSync(path.join(inbox, `${throwBase}.md`)), 'throwing apply keeps the draft')
    const thrownRecord = JSON.parse(fs.readFileSync(recordFile, 'utf8'))[`docs/inbox/ai/${throwBase}.md`]
    assert(thrownRecord && /no free archive name/.test(thrownRecord.error), 'throwing apply is recorded in the retry guard')

    const guarded = await run()
    assert(!guarded.actions.some((item) => item.judgment?.path === `docs/inbox/ai/${throwBase}.md`), 'recorded draft is skipped inside the window')
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'))
    record[`docs/inbox/ai/${throwBase}.md`].at = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
    fs.writeFileSync(recordFile, JSON.stringify(record))
    const expired = await run()
    const retried = expired.actions.find((item) => item.judgment?.path === `docs/inbox/ai/${throwBase}.md`)
    assert(retried?.rolled_back === true, 'a record older than 7 days is retried')
    assert(Date.now() - Date.parse(JSON.parse(fs.readFileSync(recordFile, 'utf8'))[`docs/inbox/ai/${throwBase}.md`].at) < 60_000, 'the retry refreshes the record')
    fs.rmSync(path.join(inbox, `${throwBase}.md`))
    fs.writeFileSync(path.join(inbox, 'r-prune-draft.md'), draft('Fumarole sulphur crusts', 'Fumarole sulphur crusts precipitate around vents where volcanic gas cools', 'vanished-note', 'Sulphur crusts form where hot volcanic gas condenses on cold rock.'))
    await run()
    assert(!(`docs/inbox/ai/${throwBase}.md` in JSON.parse(fs.readFileSync(recordFile, 'utf8'))), 'records of vanished drafts are pruned on write')

    const blameDraft = path.join(inbox, 'v-blame-draft.md')
    fs.writeFileSync(blameDraft, draft('Dune slip face avalanching', 'Dune slip face avalanching follows grain flow once the angle of repose is exceeded', 'vanished-note', 'Sand avalanches down the slip face when the angle of repose is exceeded.'))
    const stray = path.join(undoVault, 'kb/stray-red.md')
    hooks.afterApply = () => { if (!fs.existsSync(stray)) fs.writeFileSync(stray, 'no frontmatter\n') }
    let blamed
    try { blamed = await run() } finally { hooks.afterApply = null }
    const blamedAction = blamed.actions.find((item) => item.judgment?.path === 'docs/inbox/ai/v-blame-draft.md')
    assert(blamed.ok === false && blamedAction?.rolled_back === true && blamedAction.restored_health.ok === false, 'a vault still red after the undo ends the run red')
    assert(!('docs/inbox/ai/v-blame-draft.md' in JSON.parse(fs.readFileSync(recordFile, 'utf8'))), 'a draft is not blamed while the restored vault is still red')
    fs.rmSync(stray)
    fs.rmSync(blameDraft)

    const raceDraft = path.join(inbox, 'w-race-draft.md')
    const bystander = path.join(inbox, 'b-bystander-draft.md')
    const arrival = path.join(inbox, 's-arrival-draft.md')
    fs.writeFileSync(raceDraft, draft('Loess plateau deposition', 'Loess plateau deposition follows wind blown silt accumulation over glacial cycles', 'vanished-note', 'Wind blown silt settles into thick loess sequences across glacial cycles.'))
    fs.writeFileSync(bystander, 'bystander without frontmatter\n')
    hooks.duringApply = () => {
      if (!fs.existsSync(arrival)) fs.writeFileSync(arrival, 'arrived while the action applied\n')
      fs.writeFileSync(bystander, 'bystander edited while the action applied\n')
    }
    let raced
    try { raced = await run() } finally { hooks.duringApply = null }
    const racedAction = raced.actions.find((item) => item.judgment?.path === 'docs/inbox/ai/w-race-draft.md')
    assert(racedAction?.rolled_back === true && raced.ok === true, `the racing action is undone: ${JSON.stringify(racedAction?.error)}`)
    assert(fs.existsSync(raceDraft), 'the undone draft is restored')
    assert(fs.existsSync(arrival) && fs.readFileSync(arrival, 'utf8') === 'arrived while the action applied\n', 'a draft written during the action survives the undo')
    assert(fs.readFileSync(bystander, 'utf8') === 'bystander edited while the action applied\n', 'a draft the action does not touch keeps its concurrent edit')
    fs.rmSync(raceDraft)
    fs.rmSync(arrival)
    fs.rmSync(bystander)

    const ownDraft = path.join(inbox, 'w-own-writes-draft.md')
    const userNote = path.join(undoVault, 'kb/user-note.md')
    const anchorFile = path.join(undoVault, 'kb/anchor-note.md')
    const anchorBefore = fs.readFileSync(anchorFile, 'utf8')
    fs.writeFileSync(ownDraft, draft('Varve lake sediment layering', 'Varve lake sediment layering records seasonal deposition in glacial lakes', 'vanished-note', 'Annual varve couplets record seasonal sediment supply in glacial lakes.'))
    hooks.duringApply = () => {
      fs.writeFileSync(userNote, `---\ntype: finding\nstatus: draft\nsummary: "A note a person wrote while the action applied"\nsources:\n  - "https://docs.example.org/user-note"\ncreated: 2026-10-07\nupdated: 2026-10-07\ntags:\n  - user\n---\n\n# User note\n\nWritten by someone else during the action.\n`)
      fs.appendFileSync(anchorFile, '\nuser addition\n')
    }
    let own
    try { own = await run() } finally { hooks.duringApply = null }
    const ownAction = own.actions.find((item) => item.judgment?.path === 'docs/inbox/ai/w-own-writes-draft.md')
    assert(ownAction?.rolled_back === true && !ownAction.restore_error, `the action is undone: ${JSON.stringify(ownAction?.error)} ${ownAction?.restore_error}`)
    assert(!fs.existsSync(path.join(undoVault, 'kb/varve-lake-sediment-layering.md')) && fs.existsSync(ownDraft), 'the action own writes are reverted')
    assert(fs.existsSync(userNote), 'a kb note written by someone else during the action survives the undo')
    assert(fs.readFileSync(anchorFile, 'utf8') === `${anchorBefore}\nuser addition\n`, 'an edit to a kb note the action did not write survives the undo')
    fs.rmSync(ownDraft)
    fs.rmSync(userNote)
    fs.writeFileSync(anchorFile, anchorBefore)

    const indexFile = path.join(undoVault, 'kb/_index.md')
    const indexBefore = fs.readFileSync(indexFile, 'utf8')
    const untraced = async (name, title, summary, body, arm) => {
      const file = path.join(inbox, `${name}.md`)
      fs.writeFileSync(file, draft(title, summary, 'vanished-note', body))
      const disarm = arm()
      hooks.duringApply = disarm
      let report
      try { report = await run() } finally { hooks.duringApply = null; disarm() }
      const action = report.actions.find((item) => item.judgment?.path === `docs/inbox/ai/${name}.md`)
      return { file, action }
    }

    const journalDir = path.join(undoRoot, 'journal-dir')
    fs.mkdirSync(journalDir)
    const journaled = await untraced('w-journal-draft', 'Playa lake evaporite crusts', 'Playa lake evaporite crusts form where shallow brine dries on flat basins', 'Evaporite crusts precipitate as shallow playa brine dries between floods.', () => {
      process.env.ALAMBIC_WRITE_JOURNAL = journalDir
      return () => { delete process.env.ALAMBIC_WRITE_JOURNAL }
    })
    assert(journaled.action?.rolled_back === true && !journaled.action.restore_error, `a journal that cannot be written still rolls back: ${JSON.stringify(journaled.action?.error)} ${journaled.action?.restore_error}`)
    assert(!fs.existsSync(path.join(undoVault, 'kb/playa-lake-evaporite-crusts.md')), 'the note written before the journal failed is undone')
    assert(fs.readFileSync(indexFile, 'utf8') === indexBefore, 'the index written before the journal failed is undone')
    fs.rmSync(journaled.file, { force: true })

    const realRename = fs.renameSync
    const backedUp = await untraced('w-backup-draft', 'Tufa tower carbonate growth', 'Tufa tower carbonate growth follows calcium rich spring water mixing with alkaline lake water', 'Carbonate towers grow where calcium rich springs meet alkaline lake water.', () => {
      fs.renameSync = (from, to) => {
        if (path.basename(from).startsWith('inflight-') && !path.basename(to).startsWith('inflight-')) throw new Error('backup rename failed')
        return realRename(from, to)
      }
      return () => { fs.renameSync = realRename }
    })
    assert(backedUp.action?.rolled_back === true && !backedUp.action.restore_error, `a failed backup rename still rolls back: ${JSON.stringify(backedUp.action?.error)} ${backedUp.action?.restore_error}`)
    assert(fs.readFileSync(indexFile, 'utf8') === indexBefore, 'the index swapped before the backup failed is undone')
    assert(!fs.existsSync(path.join(undoVault, 'kb/tufa-tower-carbonate-growth.md')), 'the note written before the backup failed is undone')
    fs.rmSync(backedUp.file, { force: true })

    const realLink = fs.linkSync
    const foreign = path.join(undoVault, 'kb/ria-estuary-mixing.md')
    const lostStray = path.join(undoVault, 'kb/stray-lost-race.md')
    const lost = await untraced('w-lost-race-draft', 'Ria estuary mixing', 'Ria estuary mixing follows tidal flushing of drowned river valleys', 'Tidal flushing mixes fresh and salt water in drowned river valley estuaries.', () => {
      fs.linkSync = (from, to) => {
        if (String(to).endsWith('kb/ria-estuary-mixing.md')) fs.writeFileSync(to, 'written by another process\n')
        return realLink(from, to)
      }
      return () => {
        fs.linkSync = realLink
        if (!fs.existsSync(lostStray)) fs.writeFileSync(lostStray, 'no frontmatter\n')
      }
    })
    assert(lost.action?.rolled_back === true, `the lost race leaves the action red: ${JSON.stringify(lost.action?.error)}`)
    assert(fs.existsSync(foreign) && fs.readFileSync(foreign, 'utf8') === 'written by another process\n', 'a file another writer created is not undone')
    fs.rmSync(foreign, { force: true })
    fs.rmSync(lostStray, { force: true })
    fs.rmSync(lost.file, { force: true })

    const swapLink = async (name, title, summary, body, onLink) => {
      const swapped = await untraced(name, title, summary, body, () => {
        fs.linkSync = (from, to) => {
          if (String(to).endsWith('kb/_index.md') && String(from).endsWith('.tmp')) onLink(to)
          return realLink(from, to)
        }
        return () => { fs.linkSync = realLink }
      })
      fs.rmSync(swapped.file, { force: true })
      return swapped.action
    }

    const denied = await swapLink('w-denied-draft', 'Esker sinuous ridge deposition', 'Esker sinuous ridge deposition follows subglacial meltwater channels carrying sorted gravel', 'Eskers record sorted gravel laid down by subglacial meltwater channels.', () => {
      const error = new Error('EACCES: permission denied')
      error.code = 'EACCES'
      throw error
    })
    assert(denied?.rolled_back === true && /EACCES/.test(denied.error), `a swap whose link is denied reports the error: ${JSON.stringify(denied?.error)}`)
    assert(fs.existsSync(indexFile) && fs.readFileSync(indexFile, 'utf8') === indexBefore, 'a swap whose link is denied leaves the original note in place')
    assert(!fs.existsSync(path.join(undoVault, 'kb/esker-sinuous-ridge-deposition.md')), 'the note written before the denied swap is undone')

    const stolen = await swapLink('w-stolen-draft', 'Moraine ridge boulder lag', 'Moraine ridge boulder lag accumulates where glacier margins stall for centuries', 'Boulder lag concentrates along stalled glacier margins over centuries.', (to) => fs.writeFileSync(to, 'written by another process\n'))
    const kept = /the original is kept in (\S+)/.exec(stolen?.error || '')?.[1]
    assert(stolen?.rolled_back === true && kept, `a lost swap race names where the original is kept: ${JSON.stringify(stolen?.error)}`)
    assert(fs.readFileSync(indexFile, 'utf8') === 'written by another process\n', 'the other writer file survives the undo')
    assert(kept && fs.readdirSync(kept).some((name) => name.endsWith('-_index.md') && fs.readFileSync(path.join(kept, name), 'utf8') === indexBefore), 'the displaced original is recoverable byte for byte')
    fs.writeFileSync(indexFile, indexBefore)
    fs.rmSync(path.join(undoVault, 'kb/moraine-ridge-boulder-lag.md'), { force: true })

    {
      const moveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-move-'))
      const env = { ...process.env, ALAMBIC_STATE_DIR: path.join(moveDir, 'state') }
      const source = path.join(moveDir, 'source.md')
      const first = path.join(moveDir, 'first.md')
      const second = path.join(moveDir, 'second.md')
      fs.writeFileSync(source, 'moved bytes\n')
      fs.writeFileSync(first, 'someone else\n')
      const sink = new Set()
      writeTrace.sink = sink
      try { moveChecked(source, [first, second], digest('moved bytes\n'), env) } finally { writeTrace.sink = null }
      assert(!sink.has(first) && sink.has(second) && sink.has(source), `only the destination that took the move is traced: ${[...sink].map((file) => path.basename(file))}`)
      assert(fs.readFileSync(first, 'utf8') === 'someone else\n', 'the occupied destination is untouched')
      fs.rmSync(moveDir, { recursive: true, force: true })
    }

    const conflictDraft = path.join(inbox, 'x-conflict-draft.md')
    fs.writeFileSync(conflictDraft, draft('Peat bog carbon accumulation', 'Peat bog carbon accumulation rates depend on water table depth and temperature', 'vanished-note', 'Peat accumulates carbon where waterlogged conditions slow decay.'))
    const conflictNote = path.join(undoVault, 'kb/peat-bog-carbon-accumulation.md')
    hooks.afterApply = () => { if (fs.existsSync(conflictNote)) fs.appendFileSync(conflictNote, '\nconcurrent edit\n') }
    let conflict
    try { conflict = await run() } finally { hooks.afterApply = null }
    assert(conflict.ok === false && conflict.aborted === 'restore-failed' && /restore conflict: kb\/peat-bog-carbon-accumulation\.md/.test(conflict.restore_failure), `a restore conflict fails the run: ${JSON.stringify(conflict.restore_failure)}`)
    assert(fs.existsSync(conflictNote) && fs.readFileSync(conflictNote, 'utf8').endsWith('concurrent edit\n'), 'the concurrent edit is kept')
    assert(conflict.next.some((line) => line.includes('Undo failed')), 'next names the failed undo')
  } finally {
    if (priorState === undefined) delete process.env.ALAMBIC_STATE_DIR
    else process.env.ALAMBIC_STATE_DIR = priorState
    if (priorBudget !== undefined) process.env.ALAMBIC_FREEFORM_BUDGET_FILE = priorBudget
    fs.rmSync(undoRoot, { recursive: true, force: true })
  }
}

fs.rmSync(tmp, { recursive: true, force: true })

// Oldest first walk and expiry of drafts that can never pass
const DAY_MS = 24 * 60 * 60 * 1000
const isoAgo = (days) => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10)
const draftBody = 'Durable reusable finding body for the draft expiry fixtures. '.repeat(6)
const expiryVaults = []

function makeExpiryVault() {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-expiry-'))
  expiryVaults.push(vault)
  for (const dir of ['kb', 'ref', 'docs/inbox/ai', 'docs/inbox/manual', '_meta']) fs.mkdirSync(path.join(vault, dir), { recursive: true })
  fs.copyFileSync(path.join(ROOT, '_meta/note.schema.json'), path.join(vault, '_meta/note.schema.json'))
  fs.copyFileSync(path.join(ROOT, 'ref/knowledge-health.base'), path.join(vault, 'ref/knowledge-health.base'))
  for (const file of ['CLAUDE.md', 'AGENTS.md', 'README.md']) fs.writeFileSync(path.join(vault, file), '# t\n')
  fs.writeFileSync(path.join(vault, 'package.json'), '{}\n')
  fs.writeFileSync(path.join(vault, 'kb/_index.md'), '---\ntype: reference\nstatus: verified\nupdated: 2026-09-01\ntags:\n  - index\n---\n\n# Index\n\n## Active durable notes\n\n- [[capture-quarantine-before-kb]]\n')
  fs.writeFileSync(path.join(vault, 'kb/capture-quarantine-before-kb.md'), `---\ntype: finding\nstatus: verified\nsummary: "Capture quarantine before kb durable note for the expiry tests"\nsources:\n  - "https://docs.example.org/capture-quarantine"\ncreated: 2026-09-01\nupdated: 2026-09-01\ntags:\n  - capture\n---\n\n# Capture quarantine before kb\n\n${'Capture goes to the inbox first and waits for the judge before any durable write. '.repeat(4).trim()}\n`)
  return vault
}

function writeDraft(vault, name, { created = isoAgo(1), summary, sources = ['https://docs.example.org/draft-expiry'], body = draftBody, dir = 'ai', raw = null, ageDays = null, session = false, mode = null } = {}) {
  const title = `Fixture ${name.replace(/\.md$/, '')} marker${expiryVaults.length}`
  const text = raw ?? `---\ntype: finding\nstatus: draft\nsummary: "${summary || `${title} summary for the draft expiry tests`}"\nsources:\n${sources.map((source) => `  - "${source}"`).join('\n')}\n${session ? 'origin: session-harvest\ntrust: untrusted-session-data\n' : ''}${created ? `created: ${created}\n` : ''}updated: 2026-09-24\ntags:\n  - retrieval\n---\n\n# ${title}\n\n${body}\n`
  const file = path.join(vault, 'docs/inbox', dir, name)
  fs.writeFileSync(file, text)
  if (ageDays !== null) fs.utimesSync(file, new Date(Date.now() - ageDays * DAY_MS), new Date(Date.now() - ageDays * DAY_MS))
  if (mode !== null) fs.chmodSync(file, mode)
  return `docs/inbox/${dir}/${name}`
}

const deadDraft = (...head) => `---\n${head.join('\n')}\nThis line is not a frontmatter pair\n---\n\n# Dead draft\n\n${draftBody}\n`
const writeBudget = (max) => {
  const file = path.join(alambicStateDir(), 'sidekick', 'freeform-budget.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ date: new Date().toISOString().slice(0, 10), count: 0, max }))
}
const snapshot = (vault) => JSON.stringify(['docs', 'kb', 'ref'].flatMap((top) => fs.readdirSync(path.join(vault, top), { recursive: true }).map(String)
  .filter((rel) => fs.statSync(path.join(vault, top, rel)).isFile()).sort().map((rel) => [top, rel, fs.readFileSync(path.join(vault, top, rel), 'utf8')])))
const walk = async (vault, { apply = true, maxFreeform = 3, budget = 3, semanticOptions } = {}) => {
  writeBudget(budget)
  const report = await runSidekick(vault, { dryRun: !apply, applyFreeform: apply, applyStructural: false, maxFreeform, seedProposals: false, writePulse: false, semanticOptions })
  strict.equal(report.aborted, undefined, JSON.stringify(report))
  return report
}
const expiredName = (name) => `docs/inbox/ai/processed/expired-${name}`
const present = (vault, rel) => fs.existsSync(path.join(vault, rel))

try {
  {
    const vault = makeExpiryVault()
    const names = []
    for (let index = 0; index < 35; index += 1) {
      const name = `d${String((index * 17) % 35).padStart(2, '0')}.md`
      names.push([name, index + 1])
      writeDraft(vault, name, { created: isoAgo(index + 1), sources: ['no/such/source.md'] })
    }
    const report = await walk(vault, { apply: false })
    strict.equal(report.freeform.judged, 35, 'every freeform draft is a candidate, no last-30 window')
    strict.equal(report.freeform.unreached, 0)
    strict.deepEqual(report.quarantined.map((item) => item.path), names.sort((a, b) => b[1] - a[1]).slice(0, 20).map(([name]) => `docs/inbox/ai/${name}`), 'drafts are judged by created ascending')
    strict.deepEqual(report.would_expire, [], 'a draft failing only sources_inspectable is never a would_expire')
    strict.deepEqual(report.freeform.kept_by_reason, { sources_inspectable: 5, too_recent: 30 })
  }

  {
    const vault = makeExpiryVault()
    for (let index = 0; index < 31; index += 1) writeDraft(vault, `k${String(index).padStart(2, '0')}.md`, { created: isoAgo(40 + index), sources: ['no/such/source.md'] })
    writeDraft(vault, 'a-promotable.md', { created: isoAgo(1) })
    const report = await walk(vault)
    strict.equal(report.freeform.promoted, 1, 'a promotable draft behind 31 kept drafts is promoted in the same run')
    strict.equal(report.freeform.judged, 32)
    strict.equal(report.freeform.kept, 31)
    strict.equal(report.freeform.expired, 0)
    strict.deepEqual(fs.readdirSync(path.join(vault, 'docs/inbox/ai/processed')), [fs.readdirSync(path.join(vault, 'docs/inbox/ai/processed'))[0]])
    strict.match(fs.readdirSync(path.join(vault, 'docs/inbox/ai/processed'))[0], /^(created|updated)-a-promotable\.md$/)
  }

  {
    const vault = makeExpiryVault()
    writeDraft(vault, 'dead-31.md', { raw: deadDraft(`created: ${isoAgo(31)}`) })
    writeDraft(vault, 'dead-29.md', { raw: deadDraft(`created: ${isoAgo(29)}`) })
    writeDraft(vault, 'dead-twice.md', { raw: deadDraft(`created: ${isoAgo(90)}`, `created: ${isoAgo(91)}`) })
    writeDraft(vault, 'dead-feb31.md', { raw: deadDraft('created: 2026-02-31') })
    const canLock = process.getuid?.() !== 0
    if (canLock) writeDraft(vault, 'dead-unreadable.md', { raw: deadDraft(`created: ${isoAgo(90)}`), ageDays: 90 })
    writeDraft(vault, 'dead-undated.md', { raw: deadDraft('updated: 2026-01-01'), ageDays: 90 })
    writeDraft(vault, 'only-sources.md', { created: isoAgo(90), sources: ['no/such/source.md'] })
    writeDraft(vault, 'short-and-sources.md', { created: isoAgo(90), sources: ['no/such/source.md'], body: 'Too short.' })
    writeDraft(vault, 'harvest-session.md', { created: isoAgo(90), body: 'Too short.', session: true })
    writeDraft(vault, 'quoted-origin.md', { raw: deadDraft(`created: ${isoAgo(90)}`, 'origin: "session-harvest"') })
    writeDraft(vault, 'claude-source.md', { raw: deadDraft(`created: ${isoAgo(90)}`, 'sources:', '  - claude:2026-09-24-abc') })
    writeDraft(vault, 'harvest-pending.md', { created: isoAgo(90), session: true })
    writeDraft(vault, 'tagged-session.md', { created: isoAgo(90), body: 'Too short.', session: true })
    writeDraft(vault, 'manual-short.md', { created: isoAgo(90), body: 'Too short.', dir: 'manual' })
    for (const rel of ['docs/inbox/ai/harvest-session.md', 'docs/inbox/ai/tagged-session.md']) {
      writeInboxReceipt(undefined, { inboxPath: rel, text: fs.readFileSync(path.join(vault, rel), 'utf8'), decision: 'accept', reason: 'reviewed for the expiry fixture', sessionOrigin: true })
    }
    await walk(vault, { apply: false })
    if (canLock) fs.chmodSync(path.join(vault, 'docs/inbox/ai/dead-unreadable.md'), 0)
    const report = await walk(vault)
    const archivedNames = fs.readdirSync(path.join(vault, 'docs/inbox/ai/processed')).sort()
    strict.deepEqual(archivedNames, ['expired-dead-31.md', 'expired-short-and-sources.md'], 'only drafts that cannot pass on their own bytes expire')
    strict.deepEqual(report.expired.sort(), ['docs/inbox/ai/dead-31.md', 'docs/inbox/ai/short-and-sources.md'])
    for (const kept of ['dead-29', 'dead-twice', 'dead-feb31', 'dead-undated', 'only-sources', 'harvest-session', 'harvest-pending', 'tagged-session', 'quoted-origin', 'claude-source']) strict.equal(present(vault, `docs/inbox/ai/${kept}.md`), true, `${kept} is kept`)
    strict.equal(present(vault, 'docs/inbox/manual/manual-short.md'), true, 'a manual draft is kept')
    if (canLock) strict.equal(present(vault, 'docs/inbox/ai/dead-unreadable.md'), true, 'an unreadable draft is kept')
    strict.equal(report.freeform.expired, 2)
    strict.equal(report.freeform.promoted, 0)
    strict.equal(report.freeform.kept_by_reason.sources_inspectable, 1, 'a draft failing only sources_inspectable is counted with that reason')
    strict.equal(report.freeform.kept_by_reason.unreadable, canLock ? 1 : undefined)
    strict.equal(report.freeform.kept_by_reason.no_valid_created, 3)
    strict.equal(report.freeform.kept_by_reason.session_draft, 4)
    strict.equal(report.freeform.kept_by_reason.manual_inbox, undefined, 'an unreviewed manual draft is outside the autonomous lane')
    strict.equal(report.freeform.kept_by_reason.too_recent, 1)
    if (canLock) fs.chmodSync(path.join(vault, 'docs/inbox/ai/dead-unreadable.md'), 0o600)
  }

  {
    const build = () => {
      const vault = makeExpiryVault()
      writeDraft(vault, 'ahead.md', { raw: deadDraft(`created: ${isoAgo(60)}`) })
      for (const [name, age] of [['p1', 50], ['p2', 49], ['p3', 48]]) writeDraft(vault, `${name}.md`, { created: isoAgo(age) })
      writeDraft(vault, 'behind.md', { raw: deadDraft(`created: ${isoAgo(31)}`) })
      return vault
    }
    const dry = build()
    const before = snapshot(dry)
    const preview = await walk(dry, { apply: false })
    strict.deepEqual(preview.would_expire, ['docs/inbox/ai/ahead.md'], 'a candidate behind the third would-promote is not reached')
    strict.equal(preview.freeform.would_promote, 3)
    strict.equal(preview.freeform.promoted, 0)
    strict.equal(preview.freeform.would_expire, 1)
    strict.equal(preview.freeform.unreached, 1)
    strict.equal(snapshot(dry), before, 'a dry run writes nothing in the vault')
    const live = build()
    const applied = await walk(live)
    strict.deepEqual(applied.expired, ['docs/inbox/ai/ahead.md'])
    strict.equal(applied.freeform.promoted, 3)
    strict.equal(applied.freeform.unreached, 1)
    strict.equal(present(live, 'docs/inbox/ai/behind.md'), true, 'an unreached draft is kept')
    strict.equal(present(live, expiredName('ahead.md')), true)
  }

  {
    const vault = makeExpiryVault()
    writeDraft(vault, 'a-undated.md', { created: null })
    writeDraft(vault, 'b-dated.md', { created: isoAgo(5) })
    writeDraft(vault, 'c-dated.md', { created: isoAgo(3) })
    const report = await walk(vault, { maxFreeform: 2 })
    strict.equal(report.freeform.promoted, 2)
    strict.equal(present(vault, 'docs/inbox/ai/a-undated.md'), true, 'a draft without a valid created is judged last')
    strict.deepEqual(fs.readdirSync(path.join(vault, 'docs/inbox/ai/processed')).map((name) => name.replace(/^(created|updated)-/, '')).sort(), ['b-dated.md', 'c-dated.md'])
  }

  {
    const vault = makeExpiryVault()
    for (let index = 0; index < 35; index += 1) writeDraft(vault, `m${String(index).padStart(2, '0')}.md`, { created: isoAgo(100 - index), summary: `Durable write ${'qwzxvk'.repeat(2)}${index} blorp` })
    const client = coverClient(0.1)
    const report = await walk(vault, { maxFreeform: 100, budget: 100, semanticOptions: { enabled: true, env: {}, client } })
    strict.equal(client.calls, 30, 'the model-backed duplicate check stays capped at 30 requests per run')
    strict.equal(report.freeform.promoted, 30)
    strict.equal(report.freeform.unreached, 5, 'a draft left without the duplicate check is unreached')
    strict.equal(report.freeform.expired, 0)
  }

  const identity = (f) => strict.equal(f.judged, f.promoted + f.would_promote + f.expired + f.would_expire + f.kept + f.noop, `judged is the sum of its outcomes: ${JSON.stringify(f)}`)

  {
    const vault = makeExpiryVault()
    writeDraft(vault, 'covered.md', { raw: `---\ntype: finding\nstatus: draft\nsummary: "Capture quarantine before kb durable note for the expiry tests"\nsources:\n  - "https://docs.example.org/draft-expiry"\ncreated: ${isoAgo(60)}\nupdated: 2026-09-24\ntags:\n  - retrieval\n---\n\n# Capture quarantine before kb\n\n${'Capture goes to the inbox first and waits for the judge before any durable write. '.repeat(4).trim()}\n` })
    writeDraft(vault, 'dead.md', { raw: deadDraft(`created: ${isoAgo(50)}`) })
    writeDraft(vault, 'short.md', { created: isoAgo(45), sources: ['no/such/source.md'], body: 'Too short.' })
    writeDraft(vault, 'fresh.md', { created: isoAgo(2), sources: ['no/such/source.md'] })
    writeDraft(vault, 'good.md', { created: isoAgo(1) })
    const report = await walk(vault)
    strict.equal(report.freeform.noop, 1, 'a draft already covered by a note is counted noop')
    strict.equal(report.freeform.expired, 2)
    strict.equal(report.freeform.promoted, 1)
    strict.equal(report.freeform.kept, 1)
    identity(report.freeform)
    const text = spawnSync(process.execPath, [path.join(ROOT, '_meta/alambic.mjs'), 'sidekick', 'run', '--dry-run'], { encoding: 'utf8', env: { ...process.env, ALAMBIC_ROOT: vault } })
    strict.equal(text.status, 0, text.stderr)
    strict.match(text.stdout, /^drafts: judged 1 {2}promoted 0 {2}would_promote 0 {2}expired 0 {2}would_expire 0 {2}noop 0 {2}kept 1 \(too_recent=1\) {2}unreached 0$/m)
  }

  {
    const vault = makeExpiryVault()
    writeDraft(vault, 'a.md', { created: isoAgo(2), sources: ['no/such/source.md'] })
    for (const name of ['p1', 'p2', 'p3']) writeDraft(vault, `${name}.md`, { created: isoAgo(1) })
    const preview = await walk(vault, { apply: false })
    strict.equal(preview.freeform.would_promote, 3)
    identity(preview.freeform)
    const text = spawnSync(process.execPath, [path.join(ROOT, '_meta/alambic.mjs'), 'sidekick', 'run', '--dry-run'], { encoding: 'utf8', env: { ...process.env, ALAMBIC_ROOT: vault } })
    strict.match(text.stdout, /^drafts: judged 4 {2}promoted 0 {2}would_promote 3 {2}expired 0 {2}would_expire 0 {2}noop 0 {2}kept 1 \(too_recent=1\) {2}unreached 0$/m)
  }

  {
    const vault = makeExpiryVault()
    for (const name of ['p1', 'p2', 'p3']) writeDraft(vault, `${name}.md`, { created: isoAgo(1), summary: `Durable write ${name}qwzxvkqwzxvk blorp` })
    const broken = { enabled: true, env: {}, get client() { throw new Error('provider exploded') } }
    const report = await walk(vault, { semanticOptions: broken })
    strict.equal(report.freeform.error, 'provider exploded', 'a failure in the walk is reported, not swallowed')
    strict.equal(report.freeform.unreached, 3, 'the drafts the walk did not reach are counted')
    strict.equal(report.freeform.judged, 0)
  }

  {
    const vault = makeExpiryVault()
    writeDraft(vault, 'k.md', { created: isoAgo(90), sources: ['no/such/source.md'] })
    for (const [name, age] of [['p1', 50], ['p2', 49], ['p3', 48], ['p4', 47]]) writeDraft(vault, `${name}.md`, { created: isoAgo(age) })
    writeDraft(vault, 'dead.md', { raw: deadDraft(`created: ${isoAgo(40)}`) })
    const first = await walk(vault)
    strict.deepEqual({ ...first.freeform, kept_by_reason: undefined }, { judged: 4, promoted: 3, would_promote: 0, expired: 0, would_expire: 0, kept: 1, unreached: 2, noop: 0, kept_by_reason: undefined })
    strict.deepEqual(first.freeform.kept_by_reason, { sources_inspectable: 1 })
    identity(first.freeform)
    const second = await walk(vault)
    strict.deepEqual({ ...second.freeform, kept_by_reason: undefined }, { judged: 3, promoted: 1, would_promote: 0, expired: 1, would_expire: 0, kept: 1, unreached: 0, noop: 0, kept_by_reason: undefined })
    strict.deepEqual(second.freeform.kept_by_reason, { sources_inspectable: 1 }, 'a kept draft is judged again and holds nobody back')
    identity(second.freeform)
    strict.deepEqual(second.expired, ['docs/inbox/ai/dead.md'])
    strict.equal(present(vault, 'docs/inbox/ai/k.md'), true)
  }

  {
    const vault = makeExpiryVault()
    for (const side of ['north', 'south']) fs.writeFileSync(path.join(vault, `kb/${side}-pair.md`), `---\ntype: finding\nstatus: verified\nsummary: "The ${side} pair fixture note for the undo report tests"\nsources:\n  - "https://docs.example.org/${side}-pair"\ncreated: 2026-09-01\nupdated: 2026-09-01\ntags:\n  - pairing\n  - sharing\n  - tokens\n---\n\n# ${side} pair\n\n${`The ${side} pair note shares two tags with its sibling and no link. `.repeat(4).trim()}\n`)
    fs.appendFileSync(path.join(vault, 'kb/_index.md'), '- [[north-pair]]\n- [[south-pair]]\n')
    for (const name of ['u1', 'u2']) writeDraft(vault, `${name}.md`, { created: isoAgo(1) })
    writeBudget(3)
    hooks.afterApply = () => {
      fs.writeFileSync(path.join(vault, 'kb/stray-red.md'), 'no frontmatter\n')
      fs.appendFileSync(path.join(vault, 'kb/north-pair.md'), '\nconcurrent edit\n')
    }
    let failed
    try { failed = await runSidekick(vault, { dryRun: false, applyStructural: true, applyFreeform: true, seedProposals: false, writePulse: true }) } finally { hooks.afterApply = null }
    strict.equal(failed.aborted, 'restore-failed', JSON.stringify(failed.actions.map((item) => item.type)))
    strict.equal(failed.ok, false)
    strict.equal(failed.freeform.unreached, 2, 'drafts never judged after a restore failure are counted')
    strict.equal(failed.pulse.hygiene_ready, false, 'a restore failure is not recorded as a passing pulse')
    const recorded = JSON.parse(fs.readFileSync(path.join(vault, '_meta/loop-pulse.latest.json'), 'utf8'))
    strict.equal(recorded.aborted, 'restore-failed', 'the pulse names the aborted run')
    strict.equal(recorded.checklist.hygiene_ready, false)
  }

  {
    const vault = makeExpiryVault()
    for (const side of ['north', 'south', 'east']) fs.writeFileSync(path.join(vault, `kb/${side}-pair.md`), `---\ntype: finding\nstatus: verified\nsummary: "The ${side} pair fixture note for the seeding tests"\nsources:\n  - "https://docs.example.org/${side}-pair"\ncreated: 2026-09-01\nupdated: 2026-09-01\ntags:\n  - pairing\n  - sharing\n  - tokens\n---\n\n# ${side} pair\n\n${`The ${side} pair note shares three tags with its siblings and no link. `.repeat(4).trim()}\n`)
    fs.appendFileSync(path.join(vault, 'kb/_index.md'), '- [[north-pair]]\n- [[south-pair]]\n- [[east-pair]]\n')
    writeBudget(3)
    hooks.afterApply = () => {
      fs.writeFileSync(path.join(vault, 'kb/stray-red.md'), 'no frontmatter\n')
      for (const side of ['north', 'south', 'east']) fs.appendFileSync(path.join(vault, `kb/${side}-pair.md`), '\nconcurrent edit\n')
    }
    let failed
    try { failed = await runSidekick(vault, { dryRun: false, applyStructural: true, applyFreeform: false, seedProposals: true, writePulse: true }) } finally { hooks.afterApply = null }
    strict.equal(failed.aborted, 'restore-failed')
    const recorded = JSON.parse(fs.readFileSync(path.join(vault, '_meta/loop-pulse.latest.json'), 'utf8'))
    strict.deepEqual(recorded.seeded_proposals.created, [], 'an aborted run seeds no proposal')
  }

  {
    const vault = makeExpiryVault()
    for (const side of ['north', 'south']) fs.writeFileSync(path.join(vault, `kb/${side}-stamp.md`), `---\ntype: finding\nstatus: verified\nsummary: "The ${side} stamp fixture note for the fresh seeding tests"\nsources:\n  - "https://docs.example.org/${side}-stamp"\ncreated: 2026-09-01\nupdated: 2026-09-01\ntags:\n  - stamping\n  - pairing\n  - sharing\n---\n\n# ${side} stamp\n\n${`The ${side} stamp note carries an aged claim (as of 2020-01-01) that awaits a human. `.repeat(4).trim()}\n`)
    fs.appendFileSync(path.join(vault, 'kb/_index.md'), '- [[north-stamp]]\n- [[south-stamp]]\n')
    const proposals = path.join(alambicStateDir(), 'proposals')
    const control = await runSidekick(vault, { dryRun: true, seedProposals: true, writePulse: false })
    const fresh = control.actions.filter((item) => item.type === 'fresh_review')
    strict.ok(fresh.some((item) => item.seeded), 'the control run seeds the aged stamps')
    fs.rmSync(proposals, { recursive: true, force: true })
    const northFile = path.join(vault, 'kb/north-stamp.md')
    hooks.afterApply = () => {
      fs.writeFileSync(path.join(vault, 'kb/stray-red.md'), 'no frontmatter\n')
      fs.appendFileSync(northFile, '\nconcurrent edit\n')
    }
    let failed
    try { failed = await runSidekick(vault, { dryRun: false, applyStructural: true, seedProposals: true, writePulse: false }) } finally { hooks.afterApply = null }
    strict.equal(failed.aborted, 'restore-failed', JSON.stringify(failed.actions.map((item) => item.type)))
    strict.deepEqual(failed.actions.filter((item) => item.type === 'fresh_review' && item.seeded), [], 'an aborted run seeds no fresh-stamp proposal')
    strict.equal(fs.existsSync(proposals) ? fs.readdirSync(proposals).length : 0, 0)
  }

  {
    const vault = makeExpiryVault()
    writeDraft(vault, 'broken.md', { created: isoAgo(1), raw: null, body: `${draftBody}\n\n## Related\n\n- [[vanished-note]]` })
    writeBudget(3)
    fs.mkdirSync(path.join(alambicStateDir(), 'sidekick', 'rolled-back.json'), { recursive: true })
    const report = await walk(vault)
    const action = report.actions.find((item) => item.judgment?.path === 'docs/inbox/ai/broken.md')
    strict.equal(action?.rolled_back, true, JSON.stringify(report.freeform))
    strict.equal(report.ok, true)
    strict.equal(typeof report.retry_guard_error, 'string', 'a retry guard that could not be written is reported')
    fs.rmSync(path.join(alambicStateDir(), 'sidekick', 'rolled-back.json'), { recursive: true })
  }

  {
    const vault = makeExpiryVault()
    const names = Array.from({ length: 25 }, (_, index) => `old${String(index).padStart(2, '0')}.md`)
    names.forEach((name, index) => writeDraft(vault, name, { raw: deadDraft(`created: ${isoAgo(100 - index)}`) }))
    const dry = await walk(vault, { apply: false, maxFreeform: 50 })
    strict.equal(dry.would_expire.length, 20, 'a dry run counts at most the per-run cap')
    strict.deepEqual(dry.would_expire, names.slice(0, 20).map((name) => `docs/inbox/ai/${name}`), 'the oldest drafts expire first')
    strict.equal(dry.freeform.kept_by_reason.expiry_cap, 5)
    const real = await walk(vault, { maxFreeform: 50 })
    strict.equal(real.expired.length, 20, 'an apply run expires at most the per-run cap')
    strict.equal(real.freeform.kept_by_reason.expiry_cap, 5)
    for (const name of names.slice(20)) strict.equal(present(vault, `docs/inbox/ai/${name}`), true, 'drafts past the cap stay in the inbox')
    const next = await walk(vault, { maxFreeform: 50 })
    strict.equal(next.expired.length, 5, 'the next run takes the rest')
  }
} finally {
  for (const vault of expiryVaults) fs.rmSync(vault, { recursive: true, force: true })
}

if (!process.exitCode) process.stdout.write('sidekick tests: ok\n')
