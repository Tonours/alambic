#!/usr/bin/env node
// `alambic help` must list every command the dispatcher routes, and `init`
// must end with first steps. The command list is parsed from the dispatcher.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
function assert(condition, message) {
  if (!condition) throw new Error(message)
}
const root = path.resolve(process.argv[2] || '.')
const cli = path.join(root, '_meta/alambic.mjs')
const source = fs.readFileSync(cli, 'utf8')
const retrieval = /const RETRIEVAL_COMMANDS = new Set\(\[([^\]]*)\]\)/.exec(source)
assert(retrieval, 'dispatcher RETRIEVAL_COMMANDS not found')
const names = new Set([...retrieval[1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1]))
for (const m of source.matchAll(/command === '([a-z][a-z-]*)'/g)) names.add(m[1])
assert(names.size > 20, `parsed too few dispatcher commands: ${names.size}`)
const run = (...argv) => spawnSync(process.execPath, [cli, ...argv], { encoding: 'utf8' })
for (const flag of ['help', '--help', '-h']) {
  const help = run(flag)
  assert(help.status === 0, `alambic ${flag} must exit 0: ${help.stderr}`)
  const listed = new Set(help.stdout.split('\n').map((line) => /^ {2}([a-z-]+)\s/.exec(line)?.[1]).filter(Boolean))
  const missing = [...names].filter((name) => !listed.has(name))
  assert(!missing.length, `alambic ${flag} omits commands: ${missing.join(', ')}`)
  const extra = [...listed].filter((name) => !names.has(name))
  assert(!extra.length, `alambic ${flag} lists unknown commands: ${extra.join(', ')}`)
}
const unknown = run('no-such-command')
assert(unknown.status !== 0, 'an unknown command must exit non-zero')
assert(/alambic help/.test(unknown.stderr), `an unknown command must point to help: ${unknown.stderr}`)
const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-help-')), 'vault')
try {
  const init = run('init', dest)
  assert(init.status === 0, `init failed: ${init.stderr}`)
  const checkSteps = (label, stdout) => {
    const steps = stdout.split('\n').filter((line) => /^\s*[123]\. /.test(line))
    assert(steps.length === 3, `${label} must print three first steps: ${stdout}`)
    assert(/alambic session\b/.test(steps[0]), `${label}: first step must be a session query: ${steps[0]}`)
    assert(/alambic capture\b/.test(steps[1]), `${label}: second step must be a capture: ${steps[1]}`)
    assert(/alambic review\b/.test(steps[2]), `${label}: third step must be a review: ${steps[2]}`)
    assert(/alambic help\b/.test(stdout), `${label} must point to help`)
  }
  checkSteps('init', init.stdout)
  const home = path.join(path.dirname(dest), 'home')
  const stubs = path.join(path.dirname(dest), 'stubs')
  fs.mkdirSync(stubs)
  fs.writeFileSync(path.join(stubs, 'npm'), `#!/bin/sh\nmkdir node_modules && ln -s '${path.join(root, 'node_modules')}'/* '${path.join(root, 'node_modules')}'/.bin node_modules/\n`, { mode: 0o755 })
  const env = { PATH: `${stubs}${path.delimiter}${process.env.PATH}`, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_STATE_HOME: path.join(home, '.local/state') }
  const installed = spawnSync(process.execPath, [cli, 'init', `${dest}-installed`, '--install', '--harness', 'pi', '--no-shim'], { encoding: 'utf8', env })
  assert(installed.status === 0, `init --install failed: ${installed.stdout}${installed.stderr}`)
  checkSteps('init --install', installed.stdout)
  console.log('help: ok')
} finally {
  fs.rmSync(path.dirname(dest), { recursive: true, force: true })
}
