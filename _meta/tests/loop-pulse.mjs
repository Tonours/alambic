#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { recordEvalFeedback, runLivingLoopPulse, seedShadowProposalsFromGraphLint } from '../lib/loop-pulse.mjs'
import { buildGraph } from '../lib/graph-builder.mjs'
import { checkGraphLint } from '../lib/graph-linter.mjs'

const ROOT = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function assert(condition, message) {
  if (!condition) {
    process.stderr.write(`loop-pulse tests: ${message}\n`)
    process.exitCode = 1
  }
}

const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-loop-xdg-'))
process.env.XDG_STATE_HOME = xdg

const liveInbox = path.join(ROOT, 'docs/inbox/ai')
const readIfFile = (file) => (fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null)
const liveSnapshot = () => JSON.stringify({
  inbox: fs.existsSync(liveInbox) ? fs.readdirSync(liveInbox).sort().map((name) => [name, readIfFile(path.join(liveInbox, name))]) : null,
  pulse: readIfFile(path.join(ROOT, '_meta/loop-pulse.latest.json')),
})
const liveBefore = liveSnapshot()

const liveRoot = path.resolve(ROOT)
const vaultCopy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-loop-vault-')), 'vault')
const skippedTopLevel = new Set(['node_modules', '.git', '.workflow', '.pi'].map((name) => path.join(liveRoot, name)))
fs.cpSync(liveRoot, vaultCopy, { recursive: true, filter: (source) => !skippedTopLevel.has(source) })

const pulse = runLivingLoopPulse(vaultCopy, {
  seedProposals: true,
  runEvals: false,
  writeInbox: true,
  writePulseFile: true,
  maxProposals: 3,
})

assert(pulse.version === 1, 'pulse version')
assert(pulse.checklist.apply_still_disabled === true, 'Class B distill --apply must stay disabled')
assert(pulse.checklist.class_a === 'local-nightly', 'Class A labeled as the local nightly writer')
assert(pulse.checklist.class_b === 'disabled', 'Class B labeled disabled')
assert(pulse.living_loop.apply_class_a === 'local-nightly', 'living_loop Class A is the local nightly writer')
assert(pulse.living_loop.apply_class_b === 'disabled', 'living_loop Class B is disabled')
assert(pulse.living_loop.apply_mode === 'class-a-local-nightly-class-b-off', 'apply_mode names both classes')
assert(pulse.next_actions.some((action) => /local nightly/.test(action)), 'pulse next actions name the local nightly writer')
const cliEnv = { ...process.env, ALAMBIC_ROOT: vaultCopy, XDG_STATE_HOME: xdg }
for (const command of ['status', 'loop']) {
  const run = spawnSync(process.execPath, [path.join(liveRoot, '_meta/alambic.mjs'), command, '--json'], { env: cliEnv, encoding: 'utf8' })
  let report = null
  try { report = JSON.parse(run.stdout) } catch { report = null }
  assert(report?.living_loop?.apply_class_a === 'local-nightly' && report?.living_loop?.apply_mode === 'class-a-local-nightly-class-b-off', `${command} --json labels Class A as the local nightly writer`)
  assert(report?.next_actions?.some((action) => /local nightly/.test(action)), `${command} --json next actions name the local nightly writer`)
  if (command === 'loop') assert(report?.checklist?.class_a === 'local-nightly', 'loop --json checklist labels Class A as the local nightly writer')
}
assert(typeof pulse.checklist.hygiene_ready === 'boolean', 'hygiene_ready required')
assert(pulse.checklist.supervision_ready === false || pulse.checklist.supervision_ready === true, 'supervision flag')
assert(Array.isArray(pulse.next_actions) && pulse.next_actions.length > 0, 'next actions')
assert(fs.existsSync(path.join(vaultCopy, '_meta/loop-pulse.latest.json')), 'repo pulse file')
assert(pulse.inbox_queue && fs.existsSync(pulse.inbox_queue), 'inbox queue card')

// Idempotent seed: second run should skip already-seeded
const graph = buildGraph(vaultCopy, { force: true, writeCache: false })
const lint = checkGraphLint(vaultCopy, { graph })
const second = seedShadowProposalsFromGraphLint(vaultCopy, lint, { maxProposals: 3 })
assert(second.created.length === 0 || second.skipped.length > 0, 'second seed should skip or create remaining only')

// Proposal shape must be reviewable (no unknown fields)
const proposalDir = path.join(xdg, 'alambic/proposals')
if (fs.existsSync(proposalDir)) {
  const files = fs.readdirSync(proposalDir).filter((name) => name.endsWith('.json'))
  assert(files.length >= 1 || pulse.seeded_proposals.created.length === 0, 'expected at least one seeded proposal when gaps exist, or zero if no gaps')
  for (const name of files) {
    const stored = JSON.parse(fs.readFileSync(path.join(proposalDir, name), 'utf8'))
    assert(stored.mode === 'shadow', 'shadow mode')
    assert(stored.action === 'noop', 'seeded proposals are noop')
    assert(!Object.hasOwn(stored, 'seed'), 'no extra seed field (breaks review hash)')
    const { mode, proposal_sha256: _p, ...proposal } = stored
    const fields = ['version', 'action', 'target', 'source_refs', 'trust', 'rationale', 'preimage_sha256', 'patch']
    for (const key of Object.keys(proposal)) {
      assert(fields.includes(key), `unknown proposal field ${key}`)
    }
  }
}

// Must not claim human supervision without receipts
assert(pulse.living_loop.reviews === 0 || typeof pulse.living_loop.reviews === 'number', 'reviews numeric')
assert(pulse.checklist.supervision_ready === false || pulse.living_loop.reviews >= 20, 'supervision_ready only if enough reviews')

const feedbackDir = path.join(xdg, 'alambic/feedback')
const readCounts = (name) => (fs.existsSync(path.join(feedbackDir, name)) ? JSON.parse(fs.readFileSync(path.join(feedbackDir, name), 'utf8')) : null)
const quietPulse = () => runLivingLoopPulse(vaultCopy, { seedProposals: false, runEvals: false, writeInbox: false, writePulseFile: false })
const settled = quietPulse()
const abortedPulse = runLivingLoopPulse(vaultCopy, { seedProposals: false, runEvals: false, writeInbox: false, writePulseFile: false, aborted: 'restore-failed' })
assert(settled.checklist.hygiene_ready === true && abortedPulse.checklist.validation_green === true, 'the control pulse is hygienic and the aborted pulse sees a green vault')
assert(abortedPulse.aborted === 'restore-failed' && abortedPulse.checklist.hygiene_ready === false, 'an aborted run is never hygiene_ready, even on a green vault')
for (let index = 0; index < 10; index += 1) {
  const piped = spawnSync(process.execPath, [path.join(liveRoot, '_meta/alambic.mjs'), 'feedback', '--status', 'hit'], { env: cliEnv, encoding: 'utf8' })
  assert(piped.status === 0 && /agent/.test(piped.stdout), `non-interactive feedback names the agent counter: ${piped.status} ${piped.stdout}${piped.stderr}`)
}
assert(readCounts('agent-counts.json')?.hit === 10, 'non-interactive feedback lands in agent-counts.json')
assert(readCounts('counts.json') === null, 'non-interactive feedback must not write counts.json')
const agentPulse = quietPulse()
assert(agentPulse.living_loop.human_feedback_total === 0 && agentPulse.checklist.human_feedback_ge_10 === false, 'agent feedback must not move human_feedback_total or human_feedback_ge_10')
assert(agentPulse.living_loop.agent_feedback_total === 10 && agentPulse.living_loop.agent_feedback?.hit === 10, 'pulse reports agent feedback separately')
for (const command of ['status', 'loop']) {
  const run = spawnSync(process.execPath, [path.join(liveRoot, '_meta/alambic.mjs'), command, '--json'], { env: cliEnv, encoding: 'utf8' })
  let report = null
  try { report = JSON.parse(run.stdout) } catch { report = null }
  assert(report?.living_loop?.agent_feedback_total === 10 && report?.living_loop?.agent_feedback?.hit === 10 && report?.living_loop?.feedback_total === 0, `${command} --json reports agent feedback apart from human feedback`)
}
const spoof = path.join(xdg, 'spoof-tty.mjs')
fs.writeFileSync(spoof, 'process.stdin.isTTY = true\nprocess.stdout.isTTY = true\n')
const spoofed = spawnSync(process.execPath, [path.join(liveRoot, '_meta/alambic.mjs'), 'feedback', '--status', 'hit'], { env: { ...cliEnv, NODE_OPTIONS: `--import ${pathToFileURL(spoof).href}` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
assert(spoofed.status === 0 && readCounts('agent-counts.json')?.hit === 11 && readCounts('counts.json') === null, `a preload that sets isTTY must stay agent feedback: ${spoofed.stdout}${spoofed.stderr}`)
const terminal = spawnSync('python3', ['-c', 'import pty, sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)', process.execPath, path.join(liveRoot, '_meta/alambic.mjs'), 'feedback', '--status', 'miss'], { env: cliEnv, encoding: 'utf8', input: '' })
assert(terminal.status === 0, `terminal feedback: ${terminal.stdout}${terminal.stderr}`)
assert(readCounts('counts.json')?.miss === 1 && readCounts('agent-counts.json')?.miss === 0, 'terminal feedback lands in counts.json')
assert(quietPulse().living_loop.human_feedback_total === 1, 'terminal feedback counts as human')
const feedbackLog = path.join(xdg, 'feedback.log')
const redirected = spawnSync('python3', ['-c', 'import pty, sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)', 'bash', '-c', '"$0" "$@" > "$FEEDBACK_LOG"', process.execPath, path.join(liveRoot, '_meta/alambic.mjs'), 'feedback', '--status', 'hit'], { env: { ...cliEnv, FEEDBACK_LOG: feedbackLog }, encoding: 'utf8', input: '' })
assert(redirected.status === 0 && readCounts('counts.json')?.hit === 1, `terminal feedback with stdout redirected counts as human: ${redirected.stdout}${redirected.stderr}`)
assert(/human counter/.test(fs.readFileSync(feedbackLog, 'utf8')), 'redirected feedback output names the human counter')
fs.writeFileSync(path.join(feedbackDir, 'counts.json'), `${JSON.stringify({ version: 1, hit: 10, miss: 0, stale: 0, wrong: 0 })}\n`)
const legacyPulse = quietPulse()
assert(legacyPulse.living_loop.human_feedback_total === 10 && legacyPulse.checklist.human_feedback_ge_10 === true, 'a legacy counts.json still counts as human')
fs.writeFileSync(path.join(feedbackDir, 'counts.json'), '{"version":1,"hit":"1","miss":"x","stale":null}\n')
const stringPulse = quietPulse()
assert(stringPulse.living_loop.human_feedback_total === 1 && stringPulse.checklist.human_feedback_ge_10 === false, `string counts must not open human_feedback_ge_10: ${JSON.stringify(stringPulse.living_loop.human_feedback_total)}`)
const stringLoop = spawnSync(process.execPath, [path.join(liveRoot, '_meta/alambic.mjs'), 'loop', '--json'], { env: cliEnv, encoding: 'utf8' })
let stringReport = null
try { stringReport = JSON.parse(stringLoop.stdout) } catch { stringReport = null }
assert(stringReport?.living_loop?.feedback_total === 1 && stringReport?.checklist?.human_feedback_ge_10 === false && stringReport?.checklist?.supervision_ready === false, `loop --json string counts must not open human_feedback_ge_10: ${JSON.stringify(stringReport?.living_loop?.feedback_total)}`)
fs.writeFileSync(path.join(feedbackDir, 'agent-counts.json'), '{not json\n')
const malformed = spawnSync(process.execPath, [path.join(liveRoot, '_meta/alambic.mjs'), 'status', '--json'], { env: cliEnv, encoding: 'utf8' })
let malformedReport = null
try { malformedReport = JSON.parse(malformed.stdout) } catch { malformedReport = null }
assert(malformedReport?.living_loop?.agent_feedback_total === 0, `a malformed agent-counts.json must read as zeros in status --json: ${malformed.stderr.trim()}`)

const pulseTrap = path.join(path.dirname(vaultCopy), 'pulse-trap')
fs.writeFileSync(path.join(vaultCopy, '_meta/alambic'), `#!/bin/sh\necho hit >> '${pulseTrap}'\nexit 0\n`, { mode: 0o755 })
const evalCounts = path.join(feedbackDir, 'eval-counts.json')
fs.rmSync(evalCounts, { force: true })
recordEvalFeedback({ ok: true })
assert(JSON.parse(fs.readFileSync(evalCounts, 'utf8')).since === new Date().toISOString().slice(0, 10), 'a new eval count file gets since')
fs.writeFileSync(evalCounts, `${JSON.stringify({ version: 1, hit: 5, miss: 1, stale: 0, wrong: 0 })}\n`)
recordEvalFeedback({ ok: true })
const oldEval = JSON.parse(fs.readFileSync(evalCounts, 'utf8'))
assert(oldEval.hit === 6 && !('since' in oldEval), `an older eval count file keeps since unknown: ${JSON.stringify(oldEval)}`)
fs.rmSync(evalCounts, { force: true })
const evalPulse = runLivingLoopPulse(vaultCopy, { seedProposals: false, runEvals: true, writeInbox: false, writePulseFile: false })
assert(!fs.existsSync(pulseTrap), 'the eval pulse never starts a script found in the content root')
assert(evalPulse.eval?.ok === true, `the eval pulse runs the engine suites: ${JSON.stringify(evalPulse.eval)}`)

assert(liveSnapshot() === liveBefore, 'the pulse test must not write into the live vault (docs/inbox/ai, _meta/loop-pulse.latest.json)')
fs.rmSync(path.dirname(vaultCopy), { recursive: true, force: true })

if (!process.exitCode) process.stdout.write('loop-pulse tests: ok\n')
