#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  applyFreeformPromote,
  applyStructuralWikilink,
  extractSupersessionTarget,
  judgeFreeformNote,
  judgeStaleSuccessor,
  judgeStructuralLink,
} from '../lib/promotion-judge.mjs'
import { buildOracleReadyDraft } from '../lib/attention/compile.mjs'
import { dedupeCanChange, isNoop, runSidekick, semanticDedupe } from '../lib/sidekick.mjs'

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

fs.rmSync(tmp, { recursive: true, force: true })
if (!process.exitCode) process.stdout.write('sidekick tests: ok\n')
