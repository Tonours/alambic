#!/usr/bin/env node
/**
 * Task-level A/B bench. For each probe, an answerer command answers the
 * question twice (alone, then with the engine context pack); one grader call
 * scores both answers blind against the expected notes. Real runs spend model
 * calls (3 per probe, hard cap 40), so this is not part of npm test.
 */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_DISTILLER } from '../lib/harvest.mjs'

export const CALL_CAP = 40
export const CALLS_PER_PROBE = 3
const NOTE_MAX = 6000
const SCORE_MAX = 5
const CHILD_ENV_DENY = new Set(['TYPESAFE_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN'])
const ENGINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../alambic.mjs')
const USAGE = 'usage: node _meta/tests/ab-task.mjs <vault-root> [--probes FILE] [--n 12] [--answerer CMD] [--grader CMD] [--out FILE] [--seed S]'

function childEnv(extra = {}) {
  const kept = Object.entries(process.env).filter(([key]) => !CHILD_ENV_DENY.has(key) && !key.startsWith('ALAMBIC_'))
  return { ...Object.fromEntries(kept), ...extra }
}

function runCommand(command, input, extraEnv = {}) {
  const result = spawnSync('/bin/sh', ['-c', command], {
    input,
    encoding: 'utf8',
    timeout: 180000,
    killSignal: 'SIGKILL',
    maxBuffer: 4 * 1024 * 1024,
    cwd: os.tmpdir(),
    env: childEnv(extraEnv),
  })
  if (result.error) return { ok: false, error: result.error.code || result.error.message }
  if (result.status !== 0) return { ok: false, error: `exit ${result.status ?? result.signal}` }
  return { ok: true, text: result.stdout.trim() }
}

export function seededRandom(seed, id) {
  const digest = crypto.createHash('sha256').update(`${seed}:${id}`).digest()
  let state = digest.readUInt32LE(0)
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function contextFirst(seed, id) {
  return seededRandom(seed, id)() < 0.5
}

export function parseGrade(text) {
  const match = /\{[^{}]*\}/.exec(text || '')
  if (!match) return null
  let parsed
  try { parsed = JSON.parse(match[0]) } catch { return null }
  const valid = (value) => Number.isInteger(value) && value >= 0 && value <= SCORE_MAX
  return valid(parsed.A) && valid(parsed.B) ? { A: parsed.A, B: parsed.B } : null
}

const CITATION = /\b(?:kb|ref|docs)\/[\w./-]*\.md(?::L?\d+(?:-L?\d+)?)?/g

export function stripCitations(text) {
  return text.replace(CITATION, '').replace(/[ \t]+\n/g, '\n').trim()
}

export function answerPrompt(question, pack = null) {
  const base = `Answer the question concisely and accurately. Do not cite file paths or note names.\n\nQuestion: ${question}\n`
  return pack === null ? base : `${base}\nReference notes:\n${pack}\n`
}

export function gradePrompt(question, notes, answerA, answerB) {
  return [
    'You grade two answers to one question against reference notes that hold the correct answer.',
    `Score each answer from 0 (wrong or empty) to ${SCORE_MAX} (correct, complete and grounded in the notes).`,
    'Reply with JSON only, for example {"A": 3, "B": 1}.',
    '',
    `Question: ${question}`,
    '',
    'Reference notes:',
    notes,
    '',
    'Answer A:',
    answerA,
    '',
    'Answer B:',
    answerB,
    '',
  ].join('\n')
}

function readNotes(vault, expected) {
  return expected.map((rel) => {
    const file = path.resolve(vault, rel)
    if (path.relative(vault, file).startsWith('..')) return `## ${rel}\n(outside vault)`
    let text = ''
    try { text = fs.readFileSync(file, 'utf8').slice(0, NOTE_MAX) } catch { text = '(missing)' }
    return `## ${rel}\n${text}`
  }).join('\n\n')
}

function readProbes(file, n) {
  const list = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).slice(0, n).map((line) => JSON.parse(line))
  const seen = new Set()
  for (const probe of list) {
    if (typeof probe.id !== 'string' || !probe.id) throw new Error('probe without an id')
    if (seen.has(probe.id)) throw new Error(`duplicate probe id ${probe.id}`)
    seen.add(probe.id)
  }
  return list
}

function contextPack(vault, query) {
  const result = spawnSync(process.execPath, [ENGINE, 'context', '--json', '--', query], {
    encoding: 'utf8',
    cwd: os.tmpdir(),
    env: { ...process.env, ALAMBIC_ROOT: vault },
    maxBuffer: 4 * 1024 * 1024,
  })
  if (result.status !== 0) return null
  let parsed
  try { parsed = JSON.parse(result.stdout) } catch { return null }
  const results = Array.isArray(parsed.results) ? parsed.results : []
  const text = results.map((item) => `## ${item.citation || item.path}\n${item.excerpt || ''}`).join('\n\n')
  const retrieval = { backend: parsed.retrieval?.backend ?? null, semantic: parsed.retrieval?.semantic?.available === true }
  return { text: text || '(no relevant notes found)', empty: results.length === 0, retrieval }
}

const mean = (values) => (values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(4)) : null)

export function runBench(vault, { probes, n = 12, answerer = DEFAULT_DISTILLER, grader = DEFAULT_DISTILLER, seed = '1' } = {}) {
  if (!Number.isInteger(n) || n < 1) throw new Error('n must be a positive integer')
  if (n * CALLS_PER_PROBE > CALL_CAP) throw new Error(`refusing to start: ${n * CALLS_PER_PROBE} calls exceed the cap of ${CALL_CAP}`)
  const list = readProbes(probes, n)
  let calls = 0
  const results = []
  for (const probe of list) {
    const entry = { id: probe.id, query: probe.query, expected: probe.expected }
    if (probe.abstain === true || !Array.isArray(probe.expected) || probe.expected.length === 0) {
      results.push({ ...entry, failed: true, error: 'probe has no expected notes to grade against' })
      continue
    }
    const pack = contextPack(vault, probe.query)
    if (!pack) {
      results.push({ ...entry, failed: true, error: 'context pack unavailable' })
      continue
    }
    entry.pack_empty = pack.empty
    entry.retrieval = pack.retrieval
    calls += 1
    const without = runCommand(answerer, answerPrompt(probe.query))
    if (!without.ok) {
      results.push({ ...entry, failed: true, error: `answerer failed: ${without.error}` })
      continue
    }
    calls += 1
    const withPack = runCommand(answerer, answerPrompt(probe.query, pack.text))
    if (!withPack.ok) {
      results.push({ ...entry, failed: true, error: `answerer failed: ${withPack.error}` })
      continue
    }
    const ctxFirst = contextFirst(seed, probe.id)
    const order = ctxFirst ? ['with_context', 'without_context'] : ['without_context', 'with_context']
    const [a, b] = (ctxFirst ? [withPack.text, without.text] : [without.text, withPack.text]).map(stripCitations)
    calls += 1
    const graded = runCommand(grader, gradePrompt(probe.query, readNotes(vault, probe.expected), a, b))
    const grade = graded.ok ? parseGrade(graded.text) : null
    if (!grade) {
      results.push({ ...entry, order, failed: true, error: graded.ok ? 'grader answer did not parse' : `grader failed: ${graded.error}` })
      continue
    }
    results.push({
      ...entry,
      order,
      failed: false,
      with_context: ctxFirst ? grade.A : grade.B,
      without_context: ctxFirst ? grade.B : grade.A,
    })
  }
  const scored = results.filter((item) => !item.failed)
  return {
    commands: { answerer, grader },
    typesafe_key_set: Boolean(process.env.TYPESAFE_API_KEY),
    backends: [...new Set(results.map((item) => item.retrieval?.backend).filter(Boolean))],
    semantic_probes: results.filter((item) => item.retrieval?.semantic).length,
    empty_packs: results.filter((item) => item.pack_empty).length,
    n,
    seed: String(seed),
    probes: results,
    scored: scored.length,
    failed: results.length - scored.length,
    mean_with_context: mean(scored.map((item) => item.with_context)),
    mean_without_context: mean(scored.map((item) => item.without_context)),
    calls,
  }
}

function parseArgs(argv) {
  const options = {}
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    const value = argv[i + 1]
    if (value === undefined) throw new Error(`missing value for ${arg}`)
    options[arg.slice(2)] = value
    i += 1
  }
  return { options, positional }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { options, positional } = parseArgs(process.argv.slice(2))
    if (positional.length !== 1) throw new Error(USAGE)
    const vault = path.resolve(positional[0])
    const report = runBench(vault, {
      probes: path.resolve(options.probes || path.join(vault, '_meta/evals/probes-v2.jsonl')),
      n: options.n === undefined ? 12 : Number(options.n),
      answerer: options.answerer || DEFAULT_DISTILLER,
      grader: options.grader || DEFAULT_DISTILLER,
      seed: options.seed ?? '1',
    })
    const text = `${JSON.stringify(report, null, 2)}\n`
    if (options.out) fs.writeFileSync(path.resolve(options.out), text)
    else process.stdout.write(text)
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exit(2)
  }
}
