#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { contextFirst, parseGrade, runBench } from './ab-task.mjs'

const root = path.resolve(process.argv[2] || '.')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-ab-'))
const vault = path.join(temp, 'vault')

try {
  fs.mkdirSync(path.join(vault, 'kb'), { recursive: true })
  const probes = []
  for (let i = 1; i <= 6; i += 1) {
    const topic = `zebra${i}fish`
    fs.writeFileSync(path.join(vault, `kb/${topic}.md`), `---\ntype: finding\nstatus: verified\nsummary: "The ${topic} rule"\nsources:\n  - "repo/a.ts:1-2"\ncreated: 2026-01-01\nupdated: 2026-01-01\ntags:\n  - ${topic}\n---\n\n# ${topic}\n\nThe ${topic} rule says keep ${topic} stable.\n`)
    probes.push({ id: `p-${i}`, query: `what is the ${topic} rule`, expected: [`kb/${topic}.md`], abstain: false })
  }
  const probesFile = path.join(temp, 'probes.jsonl')
  fs.writeFileSync(probesFile, probes.map((probe) => JSON.stringify(probe)).join('\n') + '\n')

  const log = path.join(temp, 'calls.log')
  const answerer = path.join(temp, 'answerer.sh')
  fs.writeFileSync(answerer, `#!/bin/sh\ninput=$(cat)\necho answerer >> '${log}'\ncase "$input" in\n  *"Reference notes:"*) printf 'PACKED answer see kb/x.md:L1-L2 and ref/y.md' ;;\n  *) printf 'BARE answer docs/z.md' ;;\nesac\n`, { mode: 0o755 })
  const graderInputs = path.join(temp, 'grader-inputs')
  fs.mkdirSync(graderInputs)
  const grader = path.join(temp, 'grader.sh')
  const graderBody = (reply) => `#!/bin/sh\ninput=$(cat)\necho grader >> '${log}'\nprintf '%s' "$input" > '${graderInputs}'/$(ls '${graderInputs}' | wc -l)\n${reply}\n`
  fs.writeFileSync(grader, graderBody(`a=$(printf '%s' "$input" | awk '/^Answer A:/{getline; print; exit}')\ncase "$a" in\n  PACKED*) printf '{"A": 5, "B": 2}' ;;\n  *) printf '{"A": 2, "B": 5}' ;;\nesac`), { mode: 0o755 })

  const run = (extra = {}) => {
    fs.rmSync(log, { force: true })
    for (const name of fs.readdirSync(graderInputs)) fs.rmSync(path.join(graderInputs, name))
    return runBench(vault, { probes: probesFile, n: 6, answerer, grader, seed: 'abc', ...extra })
  }
  const logged = (name) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((line) => line === name).length : 0)

  const report = run()
  assert.equal(report.calls, 18)
  assert.equal(logged('answerer'), 12)
  assert.equal(logged('grader'), 6)
  assert.equal(report.probes.length, 6)
  assert.equal(report.failed, 0)
  for (const item of report.probes) {
    assert.equal(item.with_context, 5, 'with-context arm keeps its own score after unblinding')
    assert.equal(item.without_context, 2)
    assert.deepEqual([...item.order].sort(), ['with_context', 'without_context'])
  }
  assert.equal(typeof report.typesafe_key_set, 'boolean')
  assert.ok(report.backends.length >= 1)
  assert.equal(report.empty_packs, 0)
  assert.equal(report.mean_with_context, 5)
  assert.equal(report.mean_without_context, 2)

  const inputs = fs.readdirSync(graderInputs).map((name) => fs.readFileSync(path.join(graderInputs, name), 'utf8'))
  assert.equal(inputs.length, 6)
  for (const input of inputs) {
    assert.doesNotMatch(input, /context|with_context|without_context/i)
    assert.doesNotMatch(input.slice(input.indexOf('Answer A:')), /(?:kb|ref|docs)\/\w+\.md/)
    assert.match(input, /(?:PACKED|BARE) answer/)
    assert.match(input, /Answer A:/)
    assert.match(input, /Answer B:/)
  }
  const orders = report.probes.map((item) => item.order[0])
  assert.ok(orders.includes('with_context') && orders.includes('without_context'), 'blind order varies across probes')

  const again = run()
  assert.deepEqual(again.probes.map((item) => item.order), report.probes.map((item) => item.order))
  const other = run({ seed: 'different-seed-value' })
  assert.notDeepEqual(other.probes.map((item) => item.order), report.probes.map((item) => item.order))
  assert.equal(contextFirst('s', 'x'), contextFirst('s', 'x'))

  fs.writeFileSync(grader, graderBody(`printf 'I cannot decide'`), { mode: 0o755 })
  const bad = run()
  assert.equal(bad.failed, 6)
  assert.equal(bad.scored, 0)
  assert.equal(bad.mean_with_context, null)
  for (const item of bad.probes) {
    assert.equal(item.failed, true)
    assert.equal(item.with_context, undefined)
  }
  assert.equal(parseGrade('{"A": 9, "B": 1}'), null)
  assert.equal(parseGrade('{"A": "x", "B": 1}'), null)
  assert.deepEqual(parseGrade('ok {"A": 1, "B": 0}'), { A: 1, B: 0 })

  fs.writeFileSync(grader, graderBody(`printf '{"A": 5, "B": 2}'`), { mode: 0o755 })
  const edge = path.join(temp, 'edge.jsonl')
  const write = (lines) => fs.writeFileSync(edge, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
  write([{ id: 'e1', query: 'qqqxxxnomatchzzz', expected: ['kb/zebra1fish.md'] }])
  const empty = run({ probes: edge, n: 1 })
  assert.equal(empty.probes[0].pack_empty, true)
  assert.equal(empty.probes[0].failed, false)
  assert.equal(empty.scored, 1)
  assert.equal(empty.empty_packs, 1)
  write([{ id: 'a1', query: 'x', expected: ['kb/zebra1fish.md'], abstain: true }, { id: 'a2', query: 'y', expected: [] }])
  const skipped = run({ probes: edge, n: 2 })
  assert.equal(skipped.failed, 2)
  assert.match(skipped.probes[0].error, /expected notes/)
  assert.equal(skipped.calls, 0)
  write([{ id: 'd', query: 'x', expected: ['kb/zebra1fish.md'] }, { id: 'd', query: 'y', expected: ['kb/zebra1fish.md'] }])
  assert.throws(() => run({ probes: edge, n: 2 }), /duplicate/)
  write([{ query: 'x', expected: ['kb/zebra1fish.md'] }])
  assert.throws(() => run({ probes: edge, n: 1 }), /without an id/)
  write([{ id: 'f1', query: 'what is the zebra1fish rule', expected: ['kb/zebra1fish.md'] }])
  const failing = run({ probes: edge, n: 1, answerer: 'exit 3' })
  assert.equal(failing.failed, 1)
  assert.equal(failing.calls, 1)
  assert.equal(logged('grader'), 0)

  fs.rmSync(log, { force: true })
  assert.throws(() => runBench(vault, { probes: probesFile, n: 14, answerer, grader }), /cap/)
  const cli = spawnSync(process.execPath, [path.join(root, '_meta/tests/ab-task.mjs'), vault, '--probes', probesFile, '--n', '14', '--answerer', answerer, '--grader', grader], { encoding: 'utf8' })
  assert.notEqual(cli.status, 0)
  assert.match(cli.stderr, /cap/)
  assert.equal(fs.existsSync(log), false, 'no model call before the cap refusal')
  assert.doesNotThrow(() => runBench(vault, { probes: probesFile, n: 13, answerer: 'true', grader: 'true' }))

  const outFile = path.join(temp, 'out.json')
  const ok = spawnSync(process.execPath, [path.join(root, '_meta/tests/ab-task.mjs'), vault, '--probes', probesFile, '--n', '2', '--answerer', answerer, '--grader', grader, '--out', outFile, '--seed', '7'], { encoding: 'utf8' })
  assert.equal(ok.status, 0, ok.stderr)
  const written = JSON.parse(fs.readFileSync(outFile, 'utf8'))
  assert.equal(written.n, 2)
  assert.equal(written.seed, '7')
  assert.equal(written.calls, 6)

  process.stdout.write('ab-task: ok\n')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
