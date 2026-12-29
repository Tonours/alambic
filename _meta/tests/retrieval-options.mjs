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

function spawned(file, argv, env = {}, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(file, argv, { env: { ...process.env, TYPESAFE_API_KEY: '', ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(input)
  })
}

const run = (argv, env) => spawned(process.execPath, [cli, ...argv], env)

async function ok(argv, env) {
  const result = await run(argv, env)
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

async function refuses(argv, name, env) {
  const result = await run(argv, env)
  assert.equal(result.status, 2, `${argv.join(' ')} must be refused`)
  assert.equal(result.stdout, '', `${argv.join(' ')} must not search`)
  assert.ok(result.stderr.includes(`unknown option '${name}'`), `${argv.join(' ')}: ${result.stderr}`)
  assert.ok(result.stderr.includes(`usage: alambic ${argv[0]} `), `${argv.join(' ')}: ${result.stderr}`)
}

async function sameOutput(left, right) {
  const [a, b] = await Promise.all([ok(left), ok(right)])
  assert.equal(a, b, `${left.join(' ')} must equal ${right.join(' ')}`)
}

const reportedQuery = async (argv) => JSON.parse(await ok(argv)).query

function fixtureVault(name) {
  const vault = path.join(empty, name)
  fs.mkdirSync(path.join(vault, 'kb'), { recursive: true })
  fs.writeFileSync(path.join(vault, 'kb', `${name}.md`), `---\ntype: reference\nstatus: verified\nsummary: "Fixture marker of ${name}"\ncreated: 2026-01-01\nupdated: 2026-01-01\ntags:\n  - fixture\n---\n\n# Fixture marker\n\nThe fixture marker of ${name}.\n`)
  return vault
}

const groups = [
  () => Promise.all([
    helps(['session', '--help']), helps(['session', '-h']), helps(['session', '--attention', '--help']), helps(['session', '--attention', '-h']),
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
    refuses(['query', '--limit', '--bogus', 'retrieval'], '--bogus'),
    refuses(['query', '--limit', '-Infinity', 'retrieval'], '-Infinity'),
    refuses(['context', '--max-tokens', '-1e999', 'retrieval'], '-1e999'),
    refuses(['session', '--attention', '--bogus', 'retrieval'], '--bogus'),
  ]),
  // Help never hides an unknown option, on either side of it. No kb/ here: a refusal comes before the vault.
  () => Promise.all([
    refuses(['context', '--max-token', '200', 'retrieval', '--help'], '--max-token', { ALAMBIC_ROOT: empty }),
    refuses(['query', '-h', '--bogus'], '--bogus', { ALAMBIC_ROOT: empty }),
    refuses(['session', '--help', '--explain'], '--explain', { ALAMBIC_ROOT: empty }),
    refuses(['session', '--attention', '--help', '--bogus'], '--bogus', { ALAMBIC_ROOT: empty }),
    refuses(['session', '--attention', '-h', '--bogus'], '--bogus', { ALAMBIC_ROOT: empty }),
    helps(['query', '--limit', '--help']),
    helps(['query', '--limit', '--limit', '2', 'retrieval', '--help']),
  ]),
  async () => {
    const clash = await run(['session', '--attention', '--l0', 'retrieval'])
    assert.equal(clash.status, 2)
    assert.equal(clash.stdout, '')
    assert.match(clash.stderr, /--l0 cannot be combined with --attention/)
  },
  async () => {
    assert.equal(await reportedQuery(['query', '--json', '--explain', '--', '--max-token', 'retrieval']), '--max-token retrieval')
    assert.equal(await reportedQuery(['session', '--json', '--', '--help']), '--help')
    assert.equal(await reportedQuery(['session', '--json', '--', '--attention', 'digest']), '--attention digest')
    assert.equal(await reportedQuery(['query', '--json', '--explain', 'retrieval', '--', '--', '-x']), 'retrieval -- -x')
    assert.equal(await reportedQuery(['session', '--json', '--', '--attention', '--help', '-x']), '--attention --help -x')
  },
  // The command the SessionStart hook prints must work for a task that starts with a dash.
  async () => {
    const hook = await spawned(process.execPath, [path.join(root, '_meta/hooks/prompt-context.mjs'), '--format', 'text'], {}, JSON.stringify({ hook_event_name: 'SessionStart' }))
    const pointer = hook.stdout.match(/^For task context run: (.+)$/m)?.[1]
    assert.ok(pointer?.includes('"<task>"'), hook.stdout)
    const result = await spawned('sh', ['-c', pointer.replace('<task>', '-x means what?')])
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.stdout.includes('query: -x means what?\n'), result.stdout)
  },
  // The benchmark counts a refused probe as a miss, so its probes must reach the search.
  async () => {
    const probes = path.join(empty, 'probes.jsonl')
    fs.writeFileSync(probes, `${JSON.stringify({ id: 'dash', query: '-fixture marker', expected: ['kb/none.md'], category: 'dash' })}\n`)
    const bench = await spawned(process.execPath, [path.join(root, '_meta/tests/bench.mjs'), '--vault', root, '--probes', probes, '--no-key', '--cold-runs', '0'])
    assert.equal(bench.status, 0, bench.stderr)
    for (const [name, { failures }] of Object.entries(JSON.parse(bench.stdout).commands)) assert.equal(failures, 0, `bench ${name}`)

    // An engine without the option parser searches `--` as text: it must get the probe verbatim.
    const older = path.join(empty, 'older')
    const calls = path.join(older, 'calls.jsonl')
    fs.mkdirSync(path.join(older, '_meta'), { recursive: true })
    fs.writeFileSync(path.join(older, '_meta/alambic.mjs'), `import fs from 'node:fs'\nfs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n')\nconsole.log('[]')\n`)
    const legacy = await spawned(process.execPath, [path.join(root, '_meta/tests/bench.mjs'), '--vault', older, '--probes', probes, '--no-key', '--cold-runs', '0'])
    assert.equal(legacy.status, 0, legacy.stderr)
    const received = fs.readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(received.length, 5)
    for (const argv of received) {
      assert.equal(argv.at(-1), '-fixture marker')
      assert.ok(!argv.includes('--'), argv.join(' '))
    }
  },
  async () => {
    const [a, b] = ['fixture-a', 'fixture-b'].map(fixtureVault)
    const paths = async (vault) => JSON.parse(await ok(['query', '--json', 'fixture marker'], { ALAMBIC_ROOT: vault })).map((row) => row.path)
    assert.deepEqual(await paths(a), ['kb/fixture-a.md'])
    assert.deepEqual(await paths(b), ['kb/fixture-b.md'])
  },
  () => Promise.all([
    sameOutput(['query', '--json', '--limit', '2', 'retrieval'], ['query', 'retrieval', '--limit', '2', '--json', '--json']),
    sameOutput(['query', '--json', '--limit', '2', 'retrieval'], ['query', '--json', '--limit', '--limit', '2', 'retrieval']),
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
