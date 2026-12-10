#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { queryVault } from '../lib/vault.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-retrieval-names-'))

function note(name, summary, body) {
  const raw = `---\ntype: reference\nstatus: verified\nsummary: "${summary}"\ncreated: 2026-01-01\nupdated: 2026-01-01\ntags:\n  - ops\n---\n\n# ${name}\n\n${body}\n`
  fs.writeFileSync(path.join(root, 'kb', `${name}.md`), raw)
}

try {
  for (const dir of ['kb', 'ref', '_meta']) fs.mkdirSync(path.join(root, dir))
  note('local-model-serving', 'Production serving map and benchmarks for a local model on a small server',
    'Production telemetry over many decode cycles. The exact version of the model and the pickup step of each request are recorded. Splash serves it.')
  for (let index = 0; index < 30; index += 1) note(`filler-${index}`, `Garden note ${index}`, `Watering schedule ${index} for tomatoes and basil.`)

  const unknownNames = 'which exact Zephyr model version did we pick for production Quasar API last Tuesday'
  assert.deepEqual(queryVault(root, unknownNames).map((hit) => hit.path), [],
    'a question about names the vault does not know abstains even when generic words overlap')

  const knownName = 'which exact model version did we pick for production Splash serving'
  assert.deepEqual(queryVault(root, knownName).map((hit) => hit.path), ['kb/local-model-serving.md'],
    'a question naming a term the note has still finds it')

  const oneName = 'which exact model version did we pick for production on Tuesday'
  assert.deepEqual(queryVault(root, oneName).map((hit) => hit.path), ['kb/local-model-serving.md'],
    'a single unknown name does not trigger the gate')

  process.stdout.write('retrieval-names: ok\n')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
