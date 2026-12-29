#!/usr/bin/env node
// `session`, `context` and `query` answer --help, refuse an option they do not
// know before any search, and read everything after `--` as query text.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(process.argv[2] || '.')
const cli = path.join(root, '_meta/alambic.mjs')
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-options-'))

function run(argv, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...argv], { env: { ...process.env, TYPESAFE_API_KEY: '', ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

async function ok(argv) {
  const result = await run(argv)
  assert.equal(result.status, 0, `${argv.join(' ')}: ${result.stderr}`)
  return result.stdout
}

async function helps(argv) {
  // No kb/ under this root: only a command that never reaches the vault passes.
  const result = await run(argv, { ALAMBIC_ROOT: empty })
  assert.equal(result.status, 0, `${argv.join(' ')}: ${result.stderr}`)
  assert.equal(result.stderr, '', argv.join(' '))
  assert.match(result.stdout, new RegExp(`^usage: alambic ${argv[0]} [^\\n]+\\n$`), argv.join(' '))
}

async function refuses(argv, name) {
  const result = await run(argv)
  assert.notEqual(result.status, 0, `${argv.join(' ')} must be refused`)
  assert.equal(result.stdout, '', `${argv.join(' ')} must not search`)
  assert.ok(result.stderr.includes(`unknown option '${name}'`), `${argv.join(' ')}: ${result.stderr}`)
  assert.ok(result.stderr.includes(`usage: alambic ${argv[0]} `), `${argv.join(' ')}: ${result.stderr}`)
}

async function sameOutput(left, right) {
  const [a, b] = await Promise.all([ok(left), ok(right)])
  assert.equal(a, b, `${left.join(' ')} must equal ${right.join(' ')}`)
}

const reportedQuery = async (argv) => JSON.parse(await ok(argv)).query

const groups = [
  () => Promise.all([
    helps(['session', '--help']), helps(['session', '-h']), helps(['session', '--attention', '--help']),
    helps(['context', '--help']), helps(['context', '-h']), helps(['context', '--json', 'retrieval', '--help']),
    helps(['query', '--help']), helps(['query', '-h']),
  ]),
  () => Promise.all([
    refuses(['context', '--max-token', '200', 'retrieval'], '--max-token'),
    refuses(['context', 'retrieval', '--limit', '2'], '--limit'),
    refuses(['context', '--max-tokens', '--bogus', 'retrieval'], '--bogus'),
    refuses(['session', '--explain', 'retrieval'], '--explain'),
    refuses(['session', '--attention', '--max-token', '900'], '--max-token'),
    refuses(['query', '--max-tokens', '900', 'retrieval'], '--max-tokens'),
    refuses(['query', '--limit=2', 'retrieval'], '--limit=2'),
    refuses(['query', '-x', 'retrieval'], '-x'),
  ]),
  async () => {
    assert.equal(await reportedQuery(['query', '--json', '--explain', '--', '--max-token', 'retrieval']), '--max-token retrieval')
    assert.equal(await reportedQuery(['session', '--json', '--', '--help']), '--help')
    assert.equal(await reportedQuery(['session', '--json', '--', '--attention', 'digest']), '--attention digest')
    assert.equal(await reportedQuery(['query', '--json', '--explain', 'retrieval', '--', '--', '-x']), 'retrieval -- -x')
  },
  () => Promise.all([
    sameOutput(['query', '--json', '--limit', '2', 'retrieval'], ['query', 'retrieval', '--limit', '2', '--json', '--json']),
    sameOutput(['context', '--json', '--max-tokens', '600', 'retrieval'], ['context', 'retrieval', '--max-tokens', '--json', '600']),
    (async () => assert.equal(JSON.parse(await ok(['query', '--json', '--limit', '1', 'retrieval'])).length, 1))(),
    (async () => assert.equal(await reportedQuery(['session', '--json', 'multi-harness', 'access']), 'multi-harness access'))(),
    (async () => assert.equal(JSON.parse(await ok(['session', '--attention', '--json', '--max-tokens', '900'])).max_tokens, 900))(),
  ]),
]

try {
  for (const group of groups) await group()
  console.log('retrieval-options: ok')
} finally {
  fs.rmSync(empty, { recursive: true, force: true })
}
