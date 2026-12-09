#!/usr/bin/env node
// package-lock.json must stay byte-identical to npm-shrinkwrap.json: npm 12 `ci` reads only the former, `npm pack` ships only the latter.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] || '.')
const read = (name) => {
  const file = path.join(root, name)
  assert(fs.existsSync(file), `${name} is missing`)
  return fs.readFileSync(file)
}
assert(read('package-lock.json').equals(read('npm-shrinkwrap.json')), 'package-lock.json differs from npm-shrinkwrap.json, copy one over the other')
const lock = JSON.parse(read('package-lock.json'))
for (const [name, entry] of Object.entries(lock.packages || {})) {
  if (entry.resolved) assert(entry.resolved.startsWith('https://registry.npmjs.org/'), `${name} resolves outside registry.npmjs.org: ${entry.resolved}`)
}
process.stdout.write('lockfile-identical: ok\n')
