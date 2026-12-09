#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HARNESSES, applySetup, desiredItems, doctorSetup, makeContext, parseSetupArgs, planSetup, runSetup, selectHarnesses, detectHarnesses, setupStatus, stableNode } from '../lib/setup.mjs'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}
const NODE = stableNode(process.execPath)
const FLAG = '--max-semi-space-size=1'
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-setup-')))
const CANARY = `canary-${crypto.randomBytes(8).toString('hex')}`
const stubBin = path.join(temp, 'bin')
const log = path.join(temp, 'argv.jsonl')

const CLAUDE_STUB = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const argv = process.argv.slice(2)
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ bin: 'claude', argv, cwd: process.cwd() }) + '\\n')
const scope = argv[3]
const file = scope === 'project' ? path.join(process.cwd(), '.mcp.json') : process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(process.env.HOME, '.claude.json')
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} } }
const write = (json) => fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\\n')
const named = (value) => /^alambic(-[a-z0-9-]+)?$/.test(value || '')
if (argv[0] === 'mcp' && argv[1] === 'add' && argv[2] === '-s' && ['user','local','project'].includes(scope) && named(argv[4])) {
  const name = argv[4]
  if (process.env.STUB_FAIL === 'claude:add' || process.env.STUB_FAIL === 'claude:add:' + argv[argv.indexOf('--') + 1]) { process.stderr.write('boom ' + process.env.STUB_CANARY); process.exit(5) }
  const sep = argv.indexOf('--')
  const env = {}
  for (let i = 5; i < sep; i += 2) { if (argv[i] !== '-e') process.exit(98); const [k, ...v] = argv[i + 1].split('='); env[k] = v.join('=') }
  const json = read()
  let parent = json
  if (scope === 'local') { json.projects ||= {}; parent = json.projects[process.cwd()] ||= {} }
  if (parent.mcpServers?.[name]) { process.stderr.write('already exists'); process.exit(1) }
  parent.mcpServers = { ...parent.mcpServers, [name]: { type: 'stdio', command: argv[sep + 1], args: argv.slice(sep + 2), env } }
  write(json)
} else if (argv.length === 5 && argv.slice(0, 3).join(' ') === 'mcp remove -s' && ['user','local','project'].includes(scope) && named(argv[4])) {
  const json = read(); const parent = scope === 'local' ? json.projects?.[process.cwd()] : json; if (parent?.mcpServers) delete parent.mcpServers[argv[4]]; write(json)
} else process.exit(97)
`
const CODEX_STUB = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const argv = process.argv.slice(2)
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ bin: 'codex', argv }) + '\\n')
const file = path.join(process.env.CODEX_HOME || path.join(process.env.HOME, '.codex'), 'stub-mcp.json')
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} } }
const write = (json) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(json)) }
const cmd = argv.join(' ')
const named = (value) => /^alambic(-[a-z0-9-]+)?$/.test(value || '')
if (cmd === 'features list') process.stdout.write('apply_patch  stable  true\\nhooks  stable  ' + (process.env.STUB_CODEX_HOOKS || 'true') + '\\n')
else if (argv.length === 4 && argv[0] === 'mcp' && argv[1] === 'get' && named(argv[2]) && argv[3] === '--json') {
  const entry = read()[argv[2]]
  if (!entry) { process.stderr.write("Error: No MCP server named '" + argv[2] + "' found."); process.exit(1) }
  process.stdout.write(JSON.stringify({ name: argv[2], enabled: true, transport: { type: 'stdio', ...entry } }))
} else if (argv[0] === 'mcp' && argv[1] === 'add' && named(argv[2])) {
  const sep = argv.indexOf('--')
  const env = {}
  for (let i = 3; i < sep; i += 2) { if (argv[i] !== '--env') process.exit(98); const [k, ...v] = argv[i + 1].split('='); env[k] = v.join('=') }
  write({ ...read(), [argv[2]]: { command: argv[sep + 1], args: argv.slice(sep + 2), env } })
} else if (argv.length === 3 && argv[0] === 'mcp' && argv[1] === 'remove' && named(argv[2])) {
  const json = read(); delete json[argv[2]]; write(json)
} else process.exit(97)
`

const LAUNCHCTL_STUB = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const argv = process.argv.slice(2)
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ bin: 'launchctl', argv }) + '\\n')
const file = path.join(process.env.HOME, '.launchd-loaded.json')
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} } }
const write = (json) => fs.writeFileSync(file, JSON.stringify(json))
const label = (target) => target.split('/').pop()
if (argv[0] === 'bootstrap' && argv.length === 3) {
  const text = fs.readFileSync(argv[2], 'utf8')
  if (process.env.STUB_LAUNCHCTL_FAIL && text.includes(process.env.STUB_LAUNCHCTL_FAIL)) process.exit(5)
  write({ ...read(), [/<key>Label<\\/key><string>([^<]+)</.exec(text)[1]]: text })
} else if (argv[0] === 'bootout' && argv.length === 2) {
  if (process.env.STUB_LAUNCHCTL_BOOTOUT_FAIL) process.exit(5)
  const json = read(); if (!json[label(argv[1])]) process.exit(3); delete json[label(argv[1])]; write(json)
} else if (argv[0] === 'enable' && argv.length === 2) process.exit(0)
else if (argv[0] === 'print' && argv.length === 2) process.exit(read()[label(argv[1])] ? 0 : 113)
else process.exit(97)
`

const SYSTEMCTL_STUB = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const argv = process.argv.slice(2)
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ bin: 'systemctl', argv }) + '\\n')
const file = path.join(process.env.HOME, '.systemd-state.json')
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return { enabled: {}, cleaned: {} } } }
const write = (json) => fs.writeFileSync(file, JSON.stringify(json))
const unit = argv[argv.length - 1]
if (argv[0] !== '--user') process.exit(98)
if (process.env.STUB_SYSTEMCTL_UNREACHABLE) process.exit(1)
if (argv[1] === 'show' && argv[2] === '--property=Version' && argv.length === 3) process.exit(0)
if (argv[1] === 'daemon-reload' && argv.length === 2) process.exit(process.env.STUB_SYSTEMCTL_RELOAD_FAIL ? 5 : 0)
else if (argv[1] === 'enable' && argv[2] === '--now' && argv.length === 4) {
  const unitFile = path.join(process.env.HOME, '.config/systemd/user', unit)
  if (process.env.STUB_SYSTEMCTL_ENABLE_FAIL && fs.readFileSync(unitFile, 'utf8').includes(process.env.STUB_SYSTEMCTL_ENABLE_FAIL)) process.exit(5)
  const json = read(); json.enabled[unit] = true; json.active = { ...json.active, [unit]: true }; write(json)
} else if (argv[1] === 'disable' && argv[2] === '--now' && argv.length === 4) {
  if (process.env.STUB_SYSTEMCTL_DISABLE_FAIL) process.exit(5)
  const json = read(); delete json.enabled[unit]; json.active = { ...json.active, [unit]: false }; write(json)
} else if (argv[1] === 'restart' && argv.length === 3) process.exit(process.env.STUB_SYSTEMCTL_RESTART_FAIL ? 5 : 0)
else if (argv[1] === 'is-enabled' && argv.length === 3) process.exit(read().enabled[unit] ? 0 : 1)
else if (argv[1] === 'is-active' && argv.length === 3) process.exit(read().active?.[unit] ? 0 : 1)
else if (argv[1] === 'clean' && argv[2] === '--what=state' && argv.length === 4) {
  if (process.env.STUB_SYSTEMCTL_CLEAN_FAIL) process.exit(5)
  const json = read(); json.cleaned[unit] = true; write(json)
} else process.exit(97)
`
const LOGINCTL_STUB = `#!${process.execPath}
const fs = require('fs')
const argv = process.argv.slice(2)
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ bin: 'loginctl', argv }) + '\\n')
if (argv[0] === 'show-user' && argv[2] === '--property=Linger' && argv[3] === '--value') process.stdout.write((process.env.STUB_LINGER || 'yes') + '\\n')
else process.exit(97)
`

function writeExec(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, { mode: 0o755 })
}
function freshHome(name) {
  const home = path.join(temp, name)
  fs.mkdirSync(home, { recursive: true })
  return home
}
function envFor(home, extra = {}) {
  return { HOME: home, PATH: `${stubBin}:/usr/bin:/bin`, STUB_LOG: log, STUB_CANARY: CANARY, ...extra }
}
function calls(bin) {
  if (!fs.existsSync(log)) return []
  return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => !bin || entry.bin === bin)
}
function resetLog() { fs.rmSync(log, { force: true }) }
async function setup(vault, args, env, node = NODE) {
  let out = ''
  const code = await runSetup({ vault, args, env, node, stdin: { isTTY: false }, stdout: { isTTY: false, write: (chunk) => { out += chunk } } })
  return { code, out, json: args.includes('--json') ? JSON.parse(out) : null }
}
function snapshot(dir) {
  const result = {}
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isSymbolicLink()) result[full] = `link:${fs.readlinkSync(full)}`
      else if (entry.isDirectory()) walk(full)
      else result[full] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  return result
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const mode = (file) => fs.statSync(file).mode & 0o777
const byId = (report) => Object.fromEntries(report.actions.map((action) => [action.id, action]))

try {
  writeExec(path.join(stubBin, 'claude'), CLAUDE_STUB)
  writeExec(path.join(stubBin, 'codex'), CODEX_STUB)
  for (const name of ['pi', 'opencode', 'cursor-agent', 'muse']) writeExec(path.join(stubBin, name), '#!/bin/sh\nexit 97\n')

  const vault = path.join(temp, "my va'ult")
  writeExec(path.join(vault, '_meta/alambic.mjs'), "console.log('cli:' + process.argv.slice(2).join('|'))\n")
  writeExec(path.join(vault, '_meta/hooks/prompt-context.mjs'), "console.log('hook:' + process.argv.slice(2).join('|'))\n")

  const minimalHome = freshHome('home-default-no-mcp')
  resetLog()
  const minimal = await setup(vault, ['--yes', '--harness', 'all', '--json'], envFor(minimalHome))
  assert(minimal.code === 0 && !minimal.json.actions.some((item) => item.kind === 'mcp'), 'MCP must require opt-in; default setup must not register global servers')
  assert(!calls().some((entry) => entry.argv[0] === 'mcp'), 'default setup must not start or configure MCP servers')
  assert(fs.existsSync(path.join(minimalHome, '.local/bin/alambic')) && fs.existsSync(path.join(minimalHome, '.claude/skills/alambic/SKILL.md')), 'default setup keeps CLI and skill access')
  resetLog()


  for (const scope of ['local', 'project', 'user']) {
    const scopeHome = freshHome('scope-home-' + scope)
    const scopeProject = freshHome("scope-project-" + scope + "-quote'")
    const scopeEnv = envFor(scopeHome, { CLAUDE_CONFIG_DIR: path.join(scopeHome, 'custom-claude') })
    fs.mkdirSync(scopeEnv.CLAUDE_CONFIG_DIR)
    const config = path.join(scopeEnv.CLAUDE_CONFIG_DIR, '.claude.json')
    const projectConfig = path.join(scopeProject, '.mcp.json')
    const foreign = { command: 'foreign-server', args: [], env: { KEY: CANARY } }
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { foreign }, theme: 'keep' }))
    fs.writeFileSync(projectConfig, JSON.stringify({ mcpServers: { foreign }, extra: 'keep' }))
    const flags = ['--mcp-scope', scope, ...(scope === 'user' ? [] : ['--mcp-project', scopeProject])]
    resetLog()
    const scoped = await setup(vault, ['--yes', '--harness', 'claude', '--prompt-hook', '--json', ...flags], scopeEnv)
    assert(scoped.code === 0, scoped.out)
    const scopedFile = scope === 'project' ? projectConfig : config
    const parent = () => scope === 'local' ? readJson(scopedFile).projects[scopeProject] : readJson(scopedFile)
    assert(parent().mcpServers.alambic.env.ALAMBIC_ROOT === vault, scope + ' must register the correct vault')
    assert(readJson(config).theme === 'keep' && readJson(projectConfig).extra === 'keep', 'foreign config fields survive')
    assert(!scoped.out.includes(CANARY), 'scope report must not expose foreign secrets')
    const manifestPath = path.join(scopeHome, '.local/state/alambic/setup.json')
    const record = readJson(manifestPath).items.find((item) => item.id === 'claude:mcp')
    assert(record.mcpScope === scope && record.mcpProject === (scope === 'user' ? undefined : scopeProject), 'journal pins the address')
    const otherCwd = process.cwd()
    let scopedStatus
    try {
      process.chdir(temp)
      scopedStatus = await setup(vault, ['--status', '--json'], scopeEnv)
    } finally { process.chdir(otherCwd) }
    assert(scopedStatus.code === 0 && doctorSetup(vault, scopeEnv).warnings.length === 0, 'status/doctor use the recorded address')
    assert(!calls('claude').some((entry) => ['get', 'list'].includes(entry.argv[1])), 'inspection must not start MCPs')
    if (scope === 'user') {
      const legacy = readJson(manifestPath)
      delete legacy.items.find((item) => item.id === 'claude:mcp').mcpScope
      fs.writeFileSync(manifestPath, JSON.stringify(legacy))
    }
    resetLog()
    const beforeSkip = fs.readFileSync(scopedFile, 'utf8')
    await setup(vault, ['--yes', '--harness', 'claude', '--json'], scopeEnv)
    assert(fs.readFileSync(scopedFile, 'utf8') === beforeSkip && calls('claude').length === 0, 'default rerun skips existing MCP without removing it')
    if (scope !== 'user') {
      const projectAgain = await setup(vault, ['--yes', '--harness', 'claude', '--mcp-project', scopeProject, '--json'], scopeEnv)
      assert(projectAgain.code === 0 && byId(projectAgain.json)['claude:mcp'].status === 'unchanged', 'explicit same project without scope must retain recorded scope')
    }
    const scopedAgain = await setup(vault, ['--yes', '--harness', 'claude', '--mcp', '--prompt-hook', '--json'], scopeEnv)
    assert(scopedAgain.code === 0 && byId(scopedAgain.json)['claude:mcp'].status === 'unchanged', 'opted-in rerun retains legacy/current address')
    const switchScope = scope === 'local' ? 'project' : 'local'
    const blockedMove = await setup(vault, ['--yes', '--harness', 'claude', '--mcp-scope', switchScope, '--mcp-project', scopeProject, '--json'], scopeEnv)
    assert(blockedMove.code === 1 && byId(blockedMove.json)['claude:mcp'].status === 'refuse', 'location change must require targeted uninstall')
    const shim = path.join(scopeHome, '.local/bin/alambic')
    const hooks = path.join(scopeEnv.CLAUDE_CONFIG_DIR, 'settings.json')
    const nonMcp = [path.join(scopeEnv.CLAUDE_CONFIG_DIR, 'skills/alambic/SKILL.md'), shim, hooks]
    const nonMcpHashes = nonMcp.map((file) => fs.readFileSync(file, 'utf8'))
    const dryHome = snapshot(scopeHome)
    const dryProject = snapshot(scopeProject)
    const preview = await setup(vault, ['--uninstall', '--only-mcp', '--harness', 'claude', '--json'], scopeEnv)
    assert(preview.json.dryRun && JSON.stringify(snapshot(scopeHome)) === JSON.stringify(dryHome) && JSON.stringify(snapshot(scopeProject)) === JSON.stringify(dryProject), 'targeted uninstall previews without changes')
    if (scope !== 'user') {
      fs.renameSync(scopeProject, scopeProject + '.away')
      const unavailable = await setup(vault, ['--status', '--json'], scopeEnv)
      const kept = await setup(vault, ['--uninstall', '--only-mcp', '--harness', 'claude', '--yes', '--json'], scopeEnv)
      assert(unavailable.code === 1 && unavailable.json.items.find((item) => item.id === 'claude:mcp').reason.includes('project unavailable'), 'unavailable project is drifted')
      assert(kept.code === 1 && readJson(manifestPath).items.some((item) => item.id === 'claude:mcp'), 'unavailable project retains ownership')
      fs.renameSync(scopeProject + '.away', scopeProject)
    }
    resetLog()
    let scopeRemoved
    try {
      process.chdir(temp)
      scopeRemoved = await setup(vault, ['--uninstall', '--only-mcp', '--harness', 'claude', '--yes', '--json'], scopeEnv)
    } finally { process.chdir(otherCwd) }
    assert(scopeRemoved.code === 0 && scopeRemoved.json.items.length === 1 && scopeRemoved.json.items[0].result === 'removed', 'targeted uninstall only removes selected MCP')
    assert(!parent().mcpServers.alambic && readJson(manifestPath).items.every((item) => item.kind !== 'mcp'), 'MCP removed from config and journal')
    assert(nonMcp.every((file, index) => fs.readFileSync(file, 'utf8') === nonMcpHashes[index]), 'targeted uninstall preserves skill/shim/hooks')
    assert(calls('claude')[0].argv[3] === scope && (scope === 'user' || calls('claude')[0].cwd === scopeProject), 'uninstall invokes the recorded scope/cwd')
    const migrated = await setup(vault, ['--yes', '--harness', 'claude', '--mcp-scope', switchScope, '--mcp-project', scopeProject, '--json'], scopeEnv)
    assert(migrated.code === 0 && readJson(manifestPath).items.find((item) => item.id === 'claude:mcp').preState === 'absent', 'migration creates fresh ownership at the new address')
  }


  const optInHome = freshHome('scope-default-local')
  const optIn = await setup(vault, ['--yes', '--harness', 'claude', '--mcp', '--no-skill', '--no-shim', '--json'], envFor(optInHome))
  assert(optIn.code === 0 && byId(optIn.json)['claude:mcp'].mcpScope === 'local' && byId(optIn.json)['claude:mcp'].mcpProject === vault, 'new Claude MCP defaults to this vault locally')
  assert(!readJson(path.join(optInHome, '.claude.json')).mcpServers?.alambic, 'opt-in must not silently use user scope')

  for (const state of ['missing', 'preexisting', 'drifted']) {
    const migrationHome = freshHome('migration-' + state)
    const migrationEnv = envFor(migrationHome)
    const initial = ['--yes', '--harness', 'claude,codex', '--mcp-scope', 'user', '--json']
    await setup(vault, initial, migrationEnv)
    const config = path.join(migrationHome, '.claude.json')
    const manifest = path.join(migrationHome, '.local/state/alambic/setup.json')
    if (state === 'preexisting') {
      fs.rmSync(manifest)
      await setup(vault, initial, migrationEnv)
    } else {
      const data = readJson(config)
      if (state === 'missing') delete data.mcpServers.alambic
      else data.mcpServers.alambic.command = '/foreign/edited-node'
      fs.writeFileSync(config, JSON.stringify(data))
    }
    const blocked = await setup(vault, ['--yes', '--harness', 'claude', '--mcp-scope', 'local', '--json'], migrationEnv)
    assert(blocked.code === 1, 'journal prevents relocation even after a manual deletion')
    const codex = path.join(migrationHome, '.codex/stub-mcp.json')
    const codexBefore = fs.readFileSync(codex, 'utf8')
    const removed = await setup(vault, ['--uninstall', '--only-mcp', '--harness', 'claude', '--yes', '--json'], migrationEnv)
    assert(removed.json.items.length === 1 && removed.json.items[0].result === { missing: 'already-absent', preexisting: 'left', drifted: 'kept' }[state], 'targeted uninstall respects previous ownership')
    assert(fs.readFileSync(codex, 'utf8') === codexBefore && readJson(manifest).items.some((item) => item.id === 'codex:mcp'), 'unselected harness MCP is preserved')
    if (state !== 'drifted') {
      const migrated = await setup(vault, ['--yes', '--harness', 'claude', '--mcp', '--json'], migrationEnv)
      assert(migrated.code === 0 && readJson(manifest).items.find((item) => item.id === 'claude:mcp').preState === 'absent', 'new location must not inherit preexisting ownership')
      const freshRemoved = await setup(vault, ['--uninstall', '--only-mcp', '--harness', 'claude', '--yes', '--json'], migrationEnv)
      assert(freshRemoved.json.items[0].result === 'removed', 'setup-created local MCP is removed')
      if (state === 'preexisting') assert(readJson(config).mcpServers.alambic, 'preexisting global MCP stays outside setup ownership')
    }
  }

  const gitProject = freshHome('scope-git-project')
  const gitSub = path.join(gitProject, 'sub')
  fs.mkdirSync(gitSub)
  fs.writeFileSync(path.join(gitProject, 'fixture'), 'git fixture\n')
  const gitRun = (args) => {
    const result = spawnSync('git', ['-C', gitProject, ...args], { encoding: 'utf8' })
    assert(result.status === 0, 'git fixture: ' + result.stderr)
  }
  gitRun(['init', '-q'])
  gitRun(['add', 'fixture'])
  gitRun(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture'])
  const worktree = path.join(temp, 'scope-worktree')
  gitRun(['worktree', 'add', '-q', '--detach', worktree])
  const gitAlias = path.join(temp, 'scope-git-alias')
  fs.symlinkSync(gitSub, gitAlias)
  for (const scope of ['local', 'project']) {
    for (const project of [gitSub, worktree, gitAlias]) {
      const gitHome = freshHome('scope-git-home-' + scope + '-' + path.basename(project))
      const report = await setup(vault, ['--yes', '--harness', 'claude', '--mcp-scope', scope, '--mcp-project', project, '--no-skill', '--no-shim', '--json'], envFor(gitHome))
      const expected = scope === 'local' ? gitProject : fs.realpathSync(project)
      assert(report.code === 0 && byId(report.json)['claude:mcp'].mcpProject === expected, 'scope resolver must match native CLI worktree/subdirectory semantics')
      await setup(vault, ['--uninstall', '--only-mcp', '--yes', '--json'], envFor(gitHome))
    }
  }

  const statusGitBin = path.join(temp, 'status-only-git-bin')
  writeExec(path.join(statusGitBin, 'git'), `#!${process.execPath}
const fs = require('fs'), argv = process.argv.slice(2)
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ bin: 'git', argv }) + '\\n')
if (argv[0] === 'rev-parse') process.stdout.write(process.cwd() + '\\n')
else { process.stderr.write('error: unknown switch z'); process.exit(129) }
`)
  const mixedEnv = envFor(freshHome('scope-mixed-after-migration'), { PATH: `${statusGitBin}:${stubBin}:/usr/bin:/bin` })
  const mixed = await setup(gitProject, ['--yes', '--harness', 'claude,codex', '--mcp-scope', 'user', '--json'], mixedEnv)
  assert(mixed.code === 0, mixed.out)
  await setup(gitProject, ['--uninstall', '--only-mcp', '--harness', 'claude', '--yes', '--json'], mixedEnv)
  for (const harness of [null, 'claude', 'codex', 'claude,codex', 'all']) {
    resetLog()
    const flags = harness ? ['--harness', harness] : []
    const mixedStatus = await setup(gitProject, ['--status', '--json', ...flags], mixedEnv)
    assert(mixedStatus.code === 0 && !calls('git').length, `implicit MCP status (${harness || 'recorded'}) must filter absent journal entries before resolving their addresses`)
  }
  assert(doctorSetup(gitProject, mixedEnv).warnings.length === 0 && !calls('git').length, 'doctor must inspect recorded MCP addresses without resolving an absent Claude MCP')
  const foreignCursorFile = path.join(mixedEnv.HOME, '.cursor/mcp.json')
  fs.mkdirSync(path.dirname(foreignCursorFile), { recursive: true })
  fs.writeFileSync(foreignCursorFile, JSON.stringify({ mcpServers: { alambic: { command: 'foreign' } } }))
  const implicitStatus = await setup(gitProject, ['--status', '--json', '--harness', 'codex,cursor'], mixedEnv)
  assert(implicitStatus.code === 0 && !implicitStatus.json.items.some((item) => item.id === 'cursor:mcp'), 'implicit MCP status must keep unrecorded foreign MCPs outside its selection')
  const explicitStatus = await setup(gitProject, ['--status', '--json', '--harness', 'codex,cursor', '--mcp'], mixedEnv)
  assert(explicitStatus.code === 1 && explicitStatus.json.items.some((item) => item.id === 'cursor:mcp' && item.state === 'collision'), 'explicit --mcp status must report unrecorded foreign collisions; do not apply the recorded-only filter')
  assert(readJson(foreignCursorFile).mcpServers.alambic.command === 'foreign', 'status must preserve the foreign MCP entry')
  resetLog()

  const invalidHome = freshHome('scope-invalid-options')
  const invalidBefore = snapshot(invalidHome)
  for (const flags of [
    ['--only-mcp'], ['--uninstall', '--harness', 'claude'], ['--mcp', '--no-mcp'],
    ['--no-mcp', '--mcp-scope', 'local'], ['--mcp-scope', 'bad'],
    ['--mcp-scope', 'user', '--mcp-project', vault], ['--status', '--mcp-scope', 'local'],
    ['--uninstall', '--mcp-project', vault], ['--harness', 'codex', '--mcp-scope', 'local'],
    ['--mcp-project', path.join(temp, 'absent')], ['--mcp-project', log],
  ]) {
    let refused = false
    try { await setup(vault, ['--yes', ...flags], envFor(invalidHome)) } catch { refused = true }
    assert(refused && JSON.stringify(snapshot(invalidHome)) === JSON.stringify(invalidBefore), 'invalid options fail before writes: ' + flags.join(' '))
  }

  resetLog()
  assert(parseSetupArgs(['--yes']).harness === null && parseSetupArgs(['--harness=pi,codex']).harness === 'pi,codex', 'arg parsing')
  let threw = false
  try { parseSetupArgs(['--bogus']) } catch { threw = true }
  assert(threw, 'unknown argument must throw')
  threw = false
  try { selectHarnesses('claude,nope', {}) } catch { threw = true }
  assert(threw, 'unknown harness must throw')

  const home = freshHome('home')
  const env = envFor(home)
  const detection = detectHarnesses(env)
  assert(Object.values(detection).every((entry) => entry.detected && entry.binary.startsWith(stubBin)), 'stubs must be detected, from the stub dir only')
  const before = snapshot(home)
  const dry = await setup(vault, ['--mcp-scope', 'user', '--harness', 'all', '--prompt-hook', '--json'], env)
  assert(dry.json.mode === 'dry-run' && JSON.stringify(snapshot(home)) === JSON.stringify(before), 'dry-run must write nothing')
  assert(calls().every((entry) => /^(mcp get alambic --json|features list)$/.test(entry.argv.join(' '))), 'dry-run may only read')
  assert(!calls('claude').some((entry) => ['get', 'list'].includes(entry.argv[1])), 'Claude dry-run must not health-check and spawn servers')
  assert(!fs.existsSync(path.join(home, '.claude.json')), 'dry-run touched .claude.json')
  for (const action of dry.json.actions) assert(action.type === 'mcp-cli' || action.target.startsWith(temp), `target escapes the temp root: ${action.target}`)
  assert(dry.json.actions.every((action) => !('content' in action) && !('value' in action)), 'json output leaks internals')

  resetLog()
  const installed = await setup(vault, ['--mcp-scope', 'user', '--yes', '--harness', 'all', '--prompt-hook', '--json'], env)
  assert(installed.code === 0 && installed.json.actions.every((action) => action.result === 'applied'), `install failed: ${JSON.stringify(installed.json.actions.filter((a) => a.result !== 'applied'))}`)
  const claudeSkill = fs.readFileSync(path.join(home, '.claude/skills/alambic/SKILL.md'), 'utf8')
  assert(claudeSkill.includes(vault) && claudeSkill.startsWith('---\nname: alambic'), 'claude skill wrong')
  assert(fs.readFileSync(path.join(home, '.agents/skills/alambic/SKILL.md'), 'utf8') === claudeSkill, 'shared skill wrong')
  const server = path.join(vault, '_meta/mcp/server.mjs')
  const claudeAdd = calls('claude').find((entry) => entry.argv[1] === 'add').argv
  assert(JSON.stringify(claudeAdd) === JSON.stringify(['mcp', 'add', '-s', 'user', 'alambic', '-e', `ALAMBIC_ROOT=${vault}`, '-e', `ALAMBIC_STATE_DIR=${path.join(home, '.local/state/alambic')}`, '--', NODE, FLAG, server]), `claude argv wrong: ${claudeAdd}`)
  assert(readJson(path.join(home, '.claude.json')).mcpServers.alambic.env.ALAMBIC_ROOT === vault, 'claude mcp missing')
  assert(readJson(path.join(home, '.codex/stub-mcp.json')).alambic.command === NODE, 'codex mcp missing')
  const opencode = readJson(path.join(home, '.config/opencode/opencode.json'))
  assert(opencode.$schema && opencode.mcp.alambic.command[0] === NODE && opencode.mcp.alambic.environment.ALAMBIC_ROOT === vault, 'opencode mcp wrong')
  assert(readJson(path.join(home, '.cursor/mcp.json')).mcpServers.alambic.args.join(' ') === `${FLAG} ${server}`, 'cursor mcp wrong')
  const shim = path.join(home, '.local/bin/alambic')
  assert(mode(shim) === 0o755, 'shim must be 0755')
  assert(spawnSync(shim, ['a b', "c'd"], { encoding: 'utf8' }).stdout.trim() === "cli:a b|c'd", 'shim quoting broken')
  const claudeHook = readJson(path.join(home, '.claude/settings.json')).hooks.UserPromptSubmit[0].hooks[0]
  assert(claudeHook.timeout === 5 && spawnSync('/bin/sh', ['-c', claudeHook.command], { encoding: 'utf8' }).stdout.trim() === 'hook:--format|claude', 'claude hook command broken')
  assert(readJson(path.join(home, '.codex/hooks.json')).hooks.UserPromptSubmit[0].hooks[0].command.endsWith('--format codex'), 'codex hook wrong')
  const cursorHooks = readJson(path.join(home, '.cursor/hooks.json'))
  assert(cursorHooks.version === 1 && !cursorHooks.hooks.beforeSubmitPrompt && cursorHooks.hooks.sessionStart[0].command.endsWith('--format cursor') && cursorHooks.hooks.sessionStart[0].timeout === 5, 'cursor hook must use sessionStart, never beforeSubmitPrompt')
  const claudeSession = readJson(path.join(home, '.claude/settings.json')).hooks.SessionStart[0]
  assert(claudeSession.matcher === 'compact' && claudeSession.hooks[0].timeout === 5 && claudeSession.hooks[0].command === claudeHook.command, 'claude SessionStart compact hook wrong')
  assert(fs.readFileSync(path.join(home, '.pi/agent/extensions/alambic-context.ts'), 'utf8').includes(JSON.stringify(path.join(vault, '_meta/hooks/prompt-context.mjs'))), 'pi extension wrong')
  assert(fs.existsSync(path.join(home, '.config/opencode/plugins/alambic-context.js')), 'opencode plugin missing')
  assert(mode(path.join(home, '.claude/settings.json')) === 0o600, 'new config files must be 0600')
  const manifestFile = path.join(home, '.local/state/alambic/setup.json')
  assert(mode(manifestFile) === 0o600 && mode(path.dirname(manifestFile)) === 0o700, 'manifest modes wrong')
  const manifest = readJson(manifestFile)
  assert(manifest.vault === vault && manifest.items.length === installed.json.actions.length, 'manifest incomplete')
  assert(installed.json.warnings.some((warning) => warning.includes('pending-trust')) && installed.json.warnings.some((warning) => warning.includes('not on PATH')), 'expected warnings missing')

  resetLog()
  const stable = snapshot(home)
  const again = await setup(vault, ['--mcp-scope', 'user', '--yes', '--harness', 'all', '--prompt-hook', '--json'], env)
  assert(again.code === 0 && again.json.actions.every((action) => action.status === 'unchanged'), 'second run must be unchanged')
  assert(JSON.stringify(snapshot(home)) === JSON.stringify(stable), 'second run changed bytes')
  assert(!calls().some((entry) => /add|remove/.test(entry.argv[1])), 'second run called a mutating CLI')

  let status = setupStatus(makeContext({ vault, env }))
  assert(status.items.find((item) => item.id === 'codex:hook').state === 'pending-trust', 'codex hook should be pending-trust')
  assert(status.items.filter((item) => item.id !== 'codex:hook').every((item) => item.state === 'installed'), 'items should be installed')
  fs.symlinkSync(path.join(home, '.codex/hooks.json'), path.join(temp, 'hooks-link.json'))
  fs.writeFileSync(path.join(home, '.codex/config.toml'), `[hooks.state."${path.join(temp, 'hooks-link.json')}:user_prompt_submit:0:0"]\ntrusted_hash = "sha256:x"\n`)
  status = setupStatus(makeContext({ vault, env }))
  assert(status.items.find((item) => item.id === 'codex:hook').state === 'installed', 'trusted codex hook (symlinked key) should be installed')
  fs.appendFileSync(path.join(home, '.agents/skills/alambic/SKILL.md'), '\nuser edit\n')
  status = setupStatus(makeContext({ vault, env }))
  assert(status.items.find((item) => item.id === 'agents:skill').state === 'drifted', 'edited skill should be drifted')
  const codexMcp = path.join(home, '.codex/stub-mcp.json')
  const codexBefore = fs.readFileSync(codexMcp, 'utf8')
  fs.writeFileSync(codexMcp, JSON.stringify({ alambic: { ...readJson(codexMcp).alambic, cwd: '/somewhere' } }))
  status = setupStatus(makeContext({ vault, env }))
  fs.writeFileSync(codexMcp, codexBefore)
  assert(status.items.find((item) => item.id === 'codex:mcp').state === 'drifted', 'customised codex mcp should be drifted')
  const statusRun = await setup(vault, ['--status'], env)
  assert(statusRun.code === 1 && statusRun.out.includes('drifted'), 'status must fail on drift')
  fs.renameSync(shim, `${shim}.away`)
  const missingRun = await setup(vault, ['--status', '--json'], env)
  fs.renameSync(`${shim}.away`, shim)
  assert(missingRun.code === 1 && missingRun.json.items.find((item) => item.id === 'cli:shim').state === 'missing', 'status must report a deleted target as missing')

  const node3 = path.join(temp, 'node-bad/node')
  fs.mkdirSync(path.dirname(node3))
  fs.symlinkSync(process.execPath, node3)
  const failedUpdate = await setup(vault, ['--mcp-scope', 'user', '--yes', '--harness', 'claude', '--no-skill', '--no-shim', '--json'], envFor(home, { STUB_FAIL: `claude:add:${node3}` }), node3)
  assert(failedUpdate.code === 1 && byId(failedUpdate.json)['claude:mcp'].result === 'failed' && readJson(path.join(home, '.claude.json')).mcpServers.alambic.command === NODE, 'a failed update must restore the previous MCP entry')
  resetLog()
  const node2 = path.join(temp, 'node-bin/node')
  fs.mkdirSync(path.dirname(node2))
  fs.symlinkSync(process.execPath, node2)
  const nodeDriftEnv = envFor(freshHome('home-selected-status-node-drift'))
  const nodeInstall = await setup(vault, ['--yes', '--harness', 'claude', '--mcp', '--no-skill', '--no-shim', '--json'], nodeDriftEnv, node2)
  assert(nodeInstall.code === 0, nodeInstall.out)
  for (const harness of [[], ['--harness', 'claude']]) {
    const nodeStatus = await setup(vault, ['--status', '--json', ...harness], nodeDriftEnv)
    assert(nodeStatus.code === 1 && nodeStatus.json.items.find((item) => item.id === 'claude:mcp').state === 'outdated', 'status must detect an installed MCP with obsolete Node even though MCP defaults off')
  }
  assert(doctorSetup(vault, nodeDriftEnv).warnings.includes('claude:mcp: outdated'), 'doctor and selected status must agree on MCP Node drift')
  resetLog()
  const moved = await setup(vault, ['--mcp-scope', 'user', '--yes', '--harness', 'claude,codex', '--no-skill', '--json'], env, node2)
  const movedActions = byId(moved.json)
  assert(movedActions['claude:mcp'].status === 'update' && movedActions['codex:mcp'].status === 'update' && movedActions['cli:shim'].status === 'update', 'owned items should update')
  for (const bin of ['claude', 'codex']) {
    const ops = calls(bin).map((entry) => entry.argv[1]).filter((op) => op === 'add' || op === 'remove')
    assert(ops.join() === 'remove,add', `${bin} update must remove then add (${ops})`)
  }
  assert(fs.readFileSync(shim, 'utf8').includes(node2) && moved.json.backups.some((file) => file.startsWith(`${shim}.bak.`)), 'shim should update with a backup')
  for (const file of moved.json.backups) assert(mode(file) === 0o600, 'backups must be 0600')

  const settingsFile = path.join(home, '.claude/settings.json')
  const settings = readJson(settingsFile)
  settings.theme = 'dark'
  settings.hooks.Stop = [{ hooks: [{ type: 'command', command: 'echo stop' }] }]
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2))
  const piExtension = path.join(home, '.pi/agent/extensions/alambic-context.ts')
  const piCopy = path.join(temp, 'pi-copy.ts')
  fs.copyFileSync(piExtension, piCopy)
  fs.rmSync(piExtension)
  fs.symlinkSync(piCopy, piExtension)
  const preview = snapshot(home)
  const unDry = await setup(vault, ['--uninstall'], env)
  assert(unDry.out.includes('dry-run') && JSON.stringify(snapshot(home)) === JSON.stringify(preview), 'uninstall without --yes must be a dry-run')
  resetLog()
  const removed = await setup(vault, ['--uninstall', '--yes', '--json'], env)
  const removedById = Object.fromEntries(removed.json.items.map((item) => [item.id, item]))
  assert(removedById['agents:skill'].result === 'kept' && fs.existsSync(path.join(home, '.agents/skills/alambic/SKILL.md')), 'drifted skill must be kept')
  assert(removedById['claude:skill'].result === 'removed' && !fs.existsSync(path.join(home, '.claude/skills/alambic')), 'owned skill and its dir must be removed')
  const afterSettings = readJson(settingsFile)
  assert(afterSettings.theme === 'dark' && afterSettings.hooks.Stop && !afterSettings.hooks.UserPromptSubmit && !afterSettings.hooks.SessionStart, 'uninstall must keep foreign settings and remove both hooks')
  assert(!readJson(path.join(home, '.cursor/hooks.json')).hooks, 'emptied hook container on our path should be pruned')
  assert(!('alambic' in readJson(path.join(home, '.claude.json')).mcpServers) && calls('claude').some((entry) => entry.argv[1] === 'remove'), 'claude mcp must be removed')
  assert(removed.code === 1, 'uninstall with a kept item exits 1')
  assert(removedById['pi:hook'].result === 'kept' && fs.existsSync(piCopy), 'a symlinked file must be kept, its target untouched')
  assert(readJson(manifestFile).items.map((item) => item.id).join() === 'agents:skill,pi:hook', 'manifest keeps only the kept items')

  const home2 = freshHome('home2')
  const env2 = envFor(home2)
  const dotfiles = path.join(temp, 'dotfiles')
  fs.mkdirSync(path.join(dotfiles, 'skills'), { recursive: true })
  fs.mkdirSync(path.join(home2, '.claude'), { recursive: true })
  const foreignSettings = { env: { TOKEN: CANARY }, hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'other-tool' }] }] } }
  fs.writeFileSync(path.join(dotfiles, 'settings.json'), JSON.stringify(foreignSettings, null, 4), { mode: 0o640 })
  fs.symlinkSync(path.join(dotfiles, 'settings.json'), path.join(home2, '.claude/settings.json'))
  fs.mkdirSync(path.join(home2, '.agents'), { recursive: true })
  fs.symlinkSync(path.join(dotfiles, 'skills'), path.join(home2, '.agents/skills'))
  fs.mkdirSync(path.join(home2, '.claude/skills/alambic'), { recursive: true })
  fs.writeFileSync(path.join(home2, '.claude/skills/alambic/SKILL.md'), 'my own skill\n')
  fs.writeFileSync(path.join(home2, '.claude.json'), JSON.stringify({ mcpServers: { other: { command: 'x', env: { KEY: CANARY } } } }))
  fs.mkdirSync(path.join(home2, '.codex'), { recursive: true })
  fs.writeFileSync(path.join(home2, '.codex/stub-mcp.json'), JSON.stringify({ alambic: { command: '/elsewhere/node', args: [], env: { K: CANARY } } }))
  fs.mkdirSync(path.join(home2, '.config/opencode'), { recursive: true })
  fs.writeFileSync(path.join(home2, '.config/opencode/opencode.jsonc'), `{ // ${CANARY}\n}`)
  fs.mkdirSync(path.join(home2, '.cursor'), { recursive: true })
  fs.writeFileSync(path.join(home2, '.cursor/mcp.json'), `{ "mcpServers": { "x": { "env": { "T": "${CANARY}" } }, }`)
  resetLog()
  const foreign = await setup(vault, ['--mcp-scope', 'user', '--yes', '--harness', 'all', '--prompt-hook', '--json'], env2)
  const foreignActions = byId(foreign.json)
  assert(foreign.code === 1, 'collisions must exit 1')
  assert(foreignActions['claude:skill'].status === 'collision' && fs.readFileSync(path.join(home2, '.claude/skills/alambic/SKILL.md'), 'utf8') === 'my own skill\n', 'foreign skill must not be overwritten')
  assert(foreignActions['codex:mcp'].status === 'collision' && !calls('codex').some((entry) => entry.argv[1] === 'add'), 'foreign codex mcp must not be replaced')
  assert(foreignActions['opencode:mcp'].status === 'refuse' && foreignActions['cursor:mcp'].status === 'refuse', 'JSONC configs must be refused')
  assert(foreignActions['claude:hook'].result === 'applied', 'claude hook should merge beside the foreign hook')
  assert(fs.lstatSync(path.join(home2, '.claude/settings.json')).isSymbolicLink(), 'symlinked settings must stay a symlink')
  const merged = readJson(path.join(dotfiles, 'settings.json'))
  assert(merged.env.TOKEN === CANARY && merged.hooks.UserPromptSubmit.length === 2 && merged.hooks.UserPromptSubmit[0].hooks[0].command === 'other-tool', 'foreign hook must be preserved')
  assert(fs.readFileSync(path.join(dotfiles, 'settings.json'), 'utf8').startsWith('{\n    "env"') && mode(path.join(dotfiles, 'settings.json')) === 0o640, 'indent and mode must be kept')
  assert(fs.lstatSync(path.join(home2, '.agents/skills')).isSymbolicLink() && fs.existsSync(path.join(dotfiles, 'skills/alambic/SKILL.md')), 'skill must land through the symlinked dir')
  const settingsBackup = foreign.json.backups.find((file) => file.startsWith(path.join(dotfiles, 'settings.json.bak.')))
  assert(settingsBackup && mode(settingsBackup) === 0o600 && readJson(settingsBackup).hooks.UserPromptSubmit.length === 1, 'settings backup must be the 0600 preimage')
  const foreignManifest = fs.readFileSync(path.join(home2, '.local/state/alambic/setup.json'), 'utf8')
  assert(!foreign.out.includes(CANARY) && !foreignManifest.includes(CANARY), 'foreign secret leaked to output or manifest')
  const textRun = await setup(vault, ['--mcp-scope', 'user', '--harness', 'all', '--prompt-hook'], env2)
  assert(!textRun.out.includes(CANARY) && textRun.out.includes('add manually to'), 'text dry-run must print snippets, never secrets')
  const foreignStatus = await setup(vault, ['--status', '--json', '--harness', 'claude'], env2)
  const foreignSkill = foreignStatus.json.items.find((item) => item.id === 'claude:skill')
  assert(foreignStatus.code === 1 && foreignSkill?.state === 'collision' && !foreignStatus.out.includes(CANARY), `status must report the foreign skill as a collision: ${JSON.stringify(foreignSkill)}`)

  const partialBin = path.join(temp, 'bin-partial')
  for (const name of ['pi', 'opencode']) writeExec(path.join(partialBin, name), '#!/bin/sh\nexit 97\n')
  const bareHome = freshHome('home-bare')
  const bare = await setup(vault, ['--yes', '--json'], { ...envFor(bareHome), PATH: `${partialBin}:/usr/bin:/bin` })
  assert(bare.code === 0 && bare.json.mode === 'apply' && bare.json.selection.harnesses.join() === 'pi,opencode', `bare --yes must select the detected harnesses: ${JSON.stringify(bare.json.selection)}`)
  assert(!bare.json.selection.components.hook && !bare.json.actions.some((action) => action.id.endsWith(':hook')), 'bare --yes must leave the prompt hook off')

  const adoptHome = freshHome('home-adopt')
  const adoptEnv = envFor(adoptHome)
  await setup(vault, ['--mcp', '--yes', '--harness', 'cursor', '--no-skill', '--no-shim', '--json'], adoptEnv)
  fs.rmSync(path.join(adoptHome, '.local/state/alambic/setup.json'))
  const adopted = await setup(vault, ['--mcp', '--yes', '--harness', 'cursor', '--no-skill', '--no-shim', '--json'], adoptEnv)
  assert(byId(adopted.json)['cursor:mcp'].status === 'unchanged', 'identical foreign entry should plan as unchanged')
  const unAdoptDry = await setup(vault, ['--uninstall', '--json'], adoptEnv)
  const unAdopt = await setup(vault, ['--uninstall', '--yes', '--json'], adoptEnv)
  assert(unAdoptDry.json.items[0].result === 'would-leave' && unAdopt.code === 0 && unAdopt.json.items[0].result === 'left', `preexisting entry must be left: ${JSON.stringify(unAdopt.json.items)}`)
  assert(readJson(path.join(adoptHome, '.cursor/mcp.json')).mcpServers.alambic, 'preexisting entry must survive uninstall')

  const home3 = freshHome('home3')
  const env3 = envFor(home3, { STUB_FAIL: 'claude:add' })
  const partial = await setup(vault, ['--mcp-scope', 'user', '--yes', '--harness', 'claude,codex', '--json'], env3)
  const partialActions = byId(partial.json)
  assert(partial.code === 1 && partialActions['claude:mcp'].result === 'failed' && /exit 5/.test(partialActions['claude:mcp'].reason), 'claude add failure should be reported by exit code')
  assert(!partial.out.includes(CANARY), 'CLI stderr leaked')
  const journal = readJson(path.join(home3, '.local/state/alambic/setup.json')).items.map((item) => item.id).sort()
  assert(journal.join() === ['agents:skill', 'claude:skill', 'cli:shim', 'codex:mcp'].sort().join(), `journal mismatch: ${journal}`)

  const home4 = freshHome('home4')
  const env4 = envFor(home4)
  fs.mkdirSync(path.join(home4, '.cursor'), { recursive: true })
  fs.writeFileSync(path.join(home4, '.cursor/mcp.json'), '{"mcpServers":{}}')
  const context4 = makeContext({ vault, env: env4 })
  const plan = planSetup(context4, { harnesses: ['cursor'], components: { skill: false, mcp: true, shim: false, hook: false } })
  fs.writeFileSync(path.join(home4, '.cursor/mcp.json'), '{"mcpServers":{"late":{}}}')
  const raced = applySetup(context4, plan)
  assert(raced.actions[0].result === 'changed-during-setup' && fs.readFileSync(path.join(home4, '.cursor/mcp.json'), 'utf8') === '{"mcpServers":{"late":{}}}', 'concurrent edit must win')

  fs.mkdirSync(path.join(home4, '.codex'), { recursive: true })
  const otherHook = JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: "node '/other/vault/_meta/hooks/prompt-context.mjs' --format codex" }] }] } })
  fs.writeFileSync(path.join(home4, '.codex/hooks.json'), otherHook)
  const twin = await setup(vault, ['--yes', '--harness', 'codex', '--prompt-hook', '--no-mcp', '--no-skill', '--no-shim', '--json'], env4)
  assert(twin.code === 1 && byId(twin.json)['codex:hook'].status === 'collision' && /another alambic hook/.test(byId(twin.json)['codex:hook'].reason), 'second alambic hook must collide')
  assert(fs.readFileSync(path.join(home4, '.codex/hooks.json'), 'utf8') === otherHook, 'colliding hooks.json must be untouched')

  const home5 = freshHome('home5')
  const env5 = envFor(home5, { CLAUDE_CONFIG_DIR: path.join(temp, 'claude-cfg'), CODEX_HOME: path.join(temp, 'codex-cfg'), STUB_CODEX_HOOKS: 'false' })
  const custom = await setup(vault, ['--mcp-scope', 'user', '--yes', '--harness', 'claude,codex', '--prompt-hook', '--no-shim', '--json'], env5)
  assert(fs.existsSync(path.join(temp, 'claude-cfg/skills/alambic/SKILL.md')) && fs.existsSync(path.join(temp, 'claude-cfg/.claude.json')) && fs.existsSync(path.join(temp, 'codex-cfg/hooks.json')), 'custom config dirs ignored')
  assert(custom.json.warnings.some((warning) => warning.includes('codex hooks are disabled')), 'disabled codex hooks must be reported')

  const pi = await setup(vault, ['--mcp', '--harness', 'pi', '--json'], envFor(freshHome('home6')))
  assert(pi.json.actions.every((action) => action.kind !== 'mcp') && pi.json.warnings.some((warning) => warning.includes('pi has no MCP')), 'pi must not get MCP')
  const museMcp = await setup(vault, ['--mcp', '--harness', 'muse', '--json'], envFor(freshHome('muse-mcp')))
  assert(museMcp.json.actions.every((action) => action.kind !== 'mcp') && museMcp.json.warnings.some((warning) => warning.includes('muse has no MCP')), 'muse must not get MCP')

  assert(JSON.stringify(doctorSetup(vault, envFor(freshHome('home7')))) === JSON.stringify({ installed: false, warnings: [] }), 'fresh home: not installed, no warning')
  const drift = doctorSetup(vault, env)
  assert(drift.installed && drift.warnings.some((warning) => warning.startsWith('agents:skill: drifted')), 'doctor must warn on drift')
  assert(doctorSetup(path.join(temp, 'other-vault'), env).warnings[0].startsWith('manifest points to another vault'), 'doctor must warn on another vault')
  const home8 = freshHome('home8')
  await setup(vault, ['--yes', '--harness', 'codex', '--prompt-hook', '--no-mcp', '--json'], envFor(home8), node2)
  const stale = doctorSetup(vault, envFor(home8)).warnings
  assert(stale.includes('cli:shim: outdated') && stale.includes('codex:hook: outdated') && !stale.some((warning) => warning.startsWith('agents:skill')), `doctor must flag Node-path drift: ${stale}`)
  const staleStatus = await setup(vault, ['--status', '--json'], envFor(home8))
  const staleState = Object.fromEntries(staleStatus.json.items.map((item) => [item.id, item.state]))
  assert(staleStatus.code === 1 && staleState['cli:shim'] === 'outdated' && staleState['codex:hook'] === 'outdated' && staleState['agents:skill'] === 'installed', `status must flag Node-path drift: ${JSON.stringify(staleState)}`)
  const home9 = freshHome('home9')
  await setup(vault, ['--yes', '--harness', 'codex', '--prompt-hook', '--no-mcp', '--json'], envFor(home9))
  assert(doctorSetup(vault, envFor(home9)).warnings.join() === 'codex:hook: pending-trust', 'doctor must report pending-trust only')

  const home10 = freshHome('home10')
  const optOut = await setup(vault, ['--yes', '--harness', 'claude,cursor', '--no-mcp', '--no-shim', '--json'], envFor(home10))
  assert(optOut.code === 0 && !fs.existsSync(path.join(home10, '.claude/settings.json')) && !fs.existsSync(path.join(home10, '.cursor/hooks.json')), 'session hooks must stay off without --prompt-hook')
  const seedLegacyCursor = (legacyHome) => {
    const context = makeContext({ vault, env: envFor(legacyHome) })
    const session = desiredItems(context, { harnesses: ['cursor'], components: { hook: true } }).find((item) => item.id === 'cursor:session')
    assert(session?.entryPath.join('.') === 'hooks.sessionStart', 'cursor must get the sessionStart hook')
    const legacy = { command: session.value.command, timeout: 5 }
    const user = { command: 'user-tool --check', timeout: 3 }
    const hooksFile = path.join(legacyHome, '.cursor/hooks.json')
    fs.mkdirSync(path.dirname(hooksFile), { recursive: true })
    fs.writeFileSync(hooksFile, `${JSON.stringify({ version: 1, hooks: { beforeSubmitPrompt: [user, legacy] } }, null, 2)}\n`)
    const manifestFile = path.join(legacyHome, '.local/state/alambic/setup.json')
    fs.mkdirSync(path.dirname(manifestFile), { recursive: true, mode: 0o700 })
    const record = { id: 'cursor:hook', harnesses: ['cursor'], kind: 'hook', type: 'entry', target: hooksFile, entryPath: ['hooks', 'beforeSubmitPrompt'], container: 'array', fingerprint: crypto.createHash('sha256').update(JSON.stringify(legacy)).digest('hex'), preState: 'absent', installed_at: '2026-09-01T00:00:00.000Z' }
    fs.writeFileSync(manifestFile, `${JSON.stringify({ version: 1, vault, node: NODE, items: [record] }, null, 2)}\n`, { mode: 0o600 })
    return { hooksFile, manifestFile, legacy, user }
  }
  const home11 = freshHome('home11')
  const legacy11 = seedLegacyCursor(home11)
  const cursorOnly = ['--harness', 'cursor', '--prompt-hook', '--no-mcp', '--no-skill', '--no-shim', '--json']
  const retireDry = await setup(vault, cursorOnly, envFor(home11))
  assert(byId(retireDry.json)['cursor:hook']?.status === 'retire' && readJson(legacy11.hooksFile).hooks.beforeSubmitPrompt.length === 2, 'dry-run must list the retired cursor:hook and write nothing')
  const retired = await setup(vault, ['--yes', ...cursorOnly], envFor(home11))
  const migrated = readJson(legacy11.hooksFile)
  assert(retired.code === 0 && byId(retired.json)['cursor:hook']?.result === 'removed', `rerun must retire the old cursor hook: ${retired.out}`)
  assert(JSON.stringify(migrated.hooks.beforeSubmitPrompt) === JSON.stringify([legacy11.user]) && migrated.hooks.sessionStart?.[0]?.command === legacy11.legacy.command, 'retire must keep user entries and install sessionStart')
  assert(!readJson(legacy11.manifestFile).items.some((item) => item.id === 'cursor:hook'), 'the retired id must leave the manifest')
  const home12 = freshHome('home12')
  const legacy12 = seedLegacyCursor(home12)
  const unretired = await setup(vault, ['--uninstall', '--yes', '--json'], envFor(home12))
  assert(unretired.json.items.find((item) => item.id === 'cursor:hook')?.result === 'removed' && JSON.stringify(readJson(legacy12.hooksFile).hooks.beforeSubmitPrompt) === JSON.stringify([legacy12.user]), 'uninstall must remove a recorded cursor:hook and keep user entries')

  const DEFAULT_ITEMS_SHA = 'b972671d7e1d5d69af051b624c4adf374df3a55672902edfd35a98e1bd166e19'
  const goldenItems = desiredItems(makeContext({ vault: '/fixed/vault', node: NODE, env: { HOME: '/fixed/home', PATH: '/usr/bin' } }), { harnesses: HARNESSES, components: { skill: true, mcp: true, shim: true, hook: true }, mcpScope: 'user' }).map(({ fingerprint, mcpScope, ...item }) => item)
  assert(crypto.createHash('sha256').update(JSON.stringify(goldenItems).replaceAll(NODE, '<node>')).digest('hex') === DEFAULT_ITEMS_SHA, 'explicit legacy user-scope setup items drifted from their frozen fingerprint')
  assert(claudeSkill.includes('\n# alambic vault\n') && claudeSkill.includes('description: Query the alambic vault (a compiled'), 'default skill must keep its alambic identity')
  const skillDescription = claudeSkill.match(/^description: (.*)$/m)?.[1] || ''
  const whenToUse = skillDescription.match(/Use when ([^.]+)\./)?.[1] || ''
  const triggers = ['decid', 'convention', 'runbook', 'incident', 'research', 'repository'].filter((word) => whenToUse.includes(word))
  assert(skillDescription.length > 0 && skillDescription.length <= 1024, `skill description must fit 1024 characters (got ${skillDescription.length})`)
  assert(triggers.length >= 3, `the skill when-to-use clause must name concrete triggers: "${whenToUse}"`)
  for (const args of [['--vault', vault], ['--name', 'Bad'], ['--name', 'x'.repeat(40)], ['--name', 'brain', '--prompt-hook'], ['--name']]) {
    threw = false
    try { parseSetupArgs(args) } catch { threw = true }
    assert(threw, `setup must refuse ${args.join(' ')}`)
  }
  const engine = path.join(temp, 'engine')
  writeExec(path.join(engine, '_meta/alambic.mjs'), "console.log([process.env.ALAMBIC_ROOT, process.env.ALAMBIC_STATE_DIR, ...process.argv.slice(2)].join('|'))\n")
  writeExec(path.join(engine, '_meta/alambic'), `#!/bin/sh\nexec '${process.execPath}' "$(dirname "$0")/alambic.mjs" "$@"\n`)
  const brain = path.join(temp, "br'ain")
  fs.mkdirSync(path.join(brain, 'kb'), { recursive: true })
  const homeN = freshHome('home-named')
  const envN = envFor(homeN)
  for (const bad of [path.join(temp, 'missing'), engine]) {
    threw = false
    try { await setup(engine, ['--mcp', '--yes', '--name', 'brain', '--vault', bad], envN) } catch { threw = true }
    assert(threw, `--vault must refuse ${bad}`)
  }
  resetLog()
  const namedRun = await setup(engine, ['--mcp-scope', 'user', '--yes', '--harness', 'claude,codex,opencode,cursor', '--name', 'brain', '--vault', brain, '--json'], envN)
  assert(namedRun.code === 0 && namedRun.json.vault === brain && namedRun.json.engine === engine && namedRun.json.name === 'brain', `named install failed: ${namedRun.out}`)
  const pinned = { ALAMBIC_ROOT: brain, ALAMBIC_STATE_DIR: path.join(homeN, '.local/state/alambic-brain') }
  const namedServer = path.join(engine, '_meta/mcp/server.mjs')
  const namedAdd = calls('claude').find((entry) => entry.argv[1] === 'add').argv
  assert(JSON.stringify(namedAdd) === JSON.stringify(['mcp', 'add', '-s', 'user', 'alambic-brain', '-e', `ALAMBIC_ROOT=${brain}`, '-e', `ALAMBIC_STATE_DIR=${pinned.ALAMBIC_STATE_DIR}`, '--', NODE, FLAG, namedServer]), `named claude argv wrong: ${namedAdd}`)
  assert(!readJson(path.join(homeN, '.claude.json')).mcpServers.alambic, 'named setup must not register the default MCP')
  assert(JSON.stringify(readJson(path.join(homeN, '.codex/stub-mcp.json'))['alambic-brain'].env) === JSON.stringify(pinned), 'named codex env wrong')
  const namedOpencode = readJson(path.join(homeN, '.config/opencode/opencode.json')).mcp['alambic-brain']
  assert(namedOpencode.command.slice(1).join(' ') === `${FLAG} ${namedServer}` && JSON.stringify(namedOpencode.environment) === JSON.stringify(pinned), 'named opencode entry wrong')
  assert(JSON.stringify(readJson(path.join(homeN, '.cursor/mcp.json')).mcpServers['alambic-brain'].env) === JSON.stringify(pinned), 'named cursor entry wrong')
  const namedSkill = fs.readFileSync(path.join(homeN, '.claude/skills/alambic-brain/SKILL.md'), 'utf8')
  assert(namedSkill.startsWith('---\nname: alambic-brain\n') && namedSkill.includes('\n# brain vault\n') && namedSkill.includes(`Vault: \`${brain}\``), 'named skill identity wrong')
  const namedCli = /^(.*) session --json/m.exec(namedSkill)?.[1]
  assert(namedCli && spawnSync('/bin/sh', ['-c', `${namedCli} q`], { encoding: 'utf8' }).stdout.trim() === `${brain}|${pinned.ALAMBIC_STATE_DIR}|q`, `named skill CLI must pin root and state: ${namedCli}`)
  assert(fs.readFileSync(path.join(homeN, '.agents/skills/alambic-brain/SKILL.md'), 'utf8') === namedSkill, 'named shared skill wrong')
  const namedShim = path.join(homeN, '.local/bin/alambic-brain')
  assert(mode(namedShim) === 0o755 && spawnSync(namedShim, ['a b'], { encoding: 'utf8' }).stdout.trim() === `${brain}|${pinned.ALAMBIC_STATE_DIR}|a b`, 'named shim must pin root and state')
  assert(!fs.existsSync(path.join(homeN, '.local/bin/alambic')) && !fs.existsSync(path.join(homeN, '.local/state/alambic/setup.json')), 'named setup must not touch the default shim or manifest')
  const namedManifest = readJson(path.join(homeN, '.local/state/alambic/setup-brain.json'))
  assert(namedManifest.name === 'brain' && namedManifest.vault === brain && namedManifest.engine === engine, 'named manifest wrong')
  const namedStatus = await setup(engine, ['--status', '--name', 'brain', '--json'], envN)
  assert(namedStatus.code === 0 && namedStatus.json.installed && !namedStatus.json.otherVault, `named status must resolve the vault from its manifest: ${namedStatus.out}`)
  assert(JSON.stringify(doctorSetup(brain, envN)) === JSON.stringify({ installed: true, warnings: [], items: namedStatus.json.items }), 'doctor must find the named manifest for its vault')
  assert(JSON.stringify(doctorSetup(engine, envN)) === JSON.stringify({ installed: false, warnings: [] }), 'doctor must ignore named manifests of other vaults')

  const defaultRun = await setup(engine, ['--mcp-scope', 'user', '--yes', '--harness', 'claude', '--no-shim', '--json'], envN)
  const selfRun = await setup(engine, ['--mcp-scope', 'user', '--yes', '--harness', 'claude', '--no-shim', '--name', 'self', '--json'], envN)
  assert(defaultRun.code === 0 && selfRun.code === 0 && selfRun.json.vault === engine, 'default and self-named setups must coexist')
  assert(Object.keys(readJson(path.join(homeN, '.claude.json')).mcpServers).sort().join() === 'alambic,alambic-brain,alambic-self', 'handles must stay separate')
  assert(doctorSetup(brain, envN).warnings.length === 0, 'default manifest of another vault must not warn when a named one matches')
  const both = doctorSetup(engine, envN)
  assert(both.installed && both.warnings.length === 0 && both.items.length === 4, `doctor must aggregate default and named setups: ${JSON.stringify(both)}`)
  const namedSkillFile = path.join(homeN, '.claude/skills/alambic-brain/SKILL.md')
  fs.writeFileSync(namedSkillFile, 'edited\n')
  assert(doctorSetup(brain, envN).warnings.includes('alambic-brain: claude:skill: drifted'), 'doctor must prefix named warnings with the handle')
  fs.writeFileSync(namedSkillFile, namedSkill)
  const brokenManifest = path.join(homeN, '.local/state/alambic/setup-broken.json')
  fs.writeFileSync(brokenManifest, '{')
  const poisoned = doctorSetup(engine, envN)
  assert(poisoned.installed && poisoned.items.length === 4 && poisoned.warnings.length === 1 && poisoned.warnings[0].startsWith('alambic-broken: setup check failed'), `a corrupt named manifest must not hide healthy setups: ${JSON.stringify(poisoned.warnings)}`)
  fs.rmSync(brokenManifest)
  const selfManifest = path.join(homeN, '.local/state/alambic/setup-self.json')
  const selfBytes = fs.readFileSync(selfManifest)
  fs.writeFileSync(selfManifest, JSON.stringify({ ...readJson(selfManifest), node: path.join(temp, 'gone/node') }))
  const goneNode = doctorSetup(engine, envN)
  assert(goneNode.installed && goneNode.items.length === 2 && goneNode.warnings.length === 1 && goneNode.warnings[0].startsWith('alambic-self: setup check failed'), `a named setup with a vanished node must not hide the default one: ${JSON.stringify(goneNode.warnings)}`)
  fs.writeFileSync(selfManifest, selfBytes)
  const brainLink = path.join(temp, 'brain-link')
  fs.symlinkSync(brain, brainLink)
  const viaLink = doctorSetup(brainLink, envN)
  assert(viaLink.installed && viaLink.warnings.length === 0 && viaLink.items.length === namedStatus.json.items.length, 'doctor must match a named vault reached through a symlink')

  const namedGone = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], envN)
  assert(namedGone.code === 0, `named uninstall failed: ${namedGone.out}`)
  assert(!fs.existsSync(path.join(homeN, '.claude/skills/alambic-brain')) && !fs.existsSync(path.join(homeN, '.agents/skills/alambic-brain')) && !fs.existsSync(namedShim), 'named uninstall must remove its skill dirs and shim')
  assert(Object.keys(readJson(path.join(homeN, '.claude.json')).mcpServers).sort().join() === 'alambic,alambic-self' && !readJson(path.join(homeN, '.codex/stub-mcp.json'))['alambic-brain'], 'named uninstall must remove only its MCP entries')
  assert(fs.existsSync(path.join(homeN, '.claude/skills/alambic/SKILL.md')) && fs.existsSync(path.join(homeN, '.claude/skills/alambic-self/SKILL.md')), 'named uninstall must keep sibling setups')

  assert(parseSetupArgs(['--schedule']).schedule === '05:15' && parseSetupArgs(['--schedule', '06:30', '--yes']).schedule === '06:30' && parseSetupArgs(['--schedule=7:05']).schedule === '7:05', 'schedule parsing')
  assert(parseSetupArgs(['--name', 'brain', '--harvest-hook']).components.harvest, '--harvest-hook is allowed with --name')
  assert(parseSetupArgs(['--schedule', '--nightly-clone']).nightlyClone && !parseSetupArgs(['--schedule']).nightlyClone, '--nightly-clone parsing')
  for (const args of [['--schedule', '25:00'], ['--schedule=6'], ['--nightly-clone'], ['--status', '--nightly-clone']]) {
    threw = false
    try { parseSetupArgs(args) } catch { threw = true }
    assert(threw, `setup must refuse ${args.join(' ')}`)
  }
  writeExec(path.join(engine, '_meta/hooks/harvest-hook.mjs'), "console.log([process.env.ALAMBIC_ROOT, process.env.ALAMBIC_STATE_DIR].join('|'))\n")
  const launchctlStub = path.join(stubBin, 'launchctl-stub')
  writeExec(launchctlStub, LAUNCHCTL_STUB)
  const homeS = freshHome('home-schedule')
  const envS = envFor(homeS, { ALAMBIC_LAUNCHCTL: launchctlStub, CODEX_HOME: path.join(homeS, 'codex-home'), OPENCODE_DATA_DIR: path.join(homeS, 'opencode-data'), TYPESAFE_API_KEY: CANARY })
  const settingsS = path.join(homeS, '.claude/settings.json')
  fs.mkdirSync(path.dirname(settingsS), { recursive: true })
  fs.writeFileSync(settingsS, JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] } }, null, 2))
  const label = 'dev.alambic.alambic-brain.nightly'
  const plist = path.join(homeS, `Library/LaunchAgents/${label}.plist`)
  const scheduleArgs = ['--yes', '--harness', 'claude', '--no-skill', '--no-mcp', '--no-shim', '--name', 'brain', '--vault', brain, '--harvest-hook']
  const stateS = path.join(homeS, '.local/state/alambic-brain')
  const loaded = () => readJson(path.join(homeS, '.launchd-loaded.json'))
  resetLog()
  const scheduled = await setup(engine, [...scheduleArgs, '--schedule', '06:30', '--json'], envS)
  assert(scheduled.code === 0 && byId(scheduled.json)['launchd:schedule'].result === 'applied' && byId(scheduled.json)['claude:harvest'].result === 'applied', `schedule install failed: ${scheduled.out}`)
  const plistText = fs.readFileSync(plist, 'utf8')
  assert(mode(plist) === 0o644 && !plistText.includes(CANARY) && !plistText.includes('TYPESAFE'), 'plist must be 0644 and carry no secret')
  assert(plistText.includes('<string>/bin/zsh</string><string>-lc</string>') && plistText.includes('<key>Hour</key><integer>6</integer><key>Minute</key><integer>30</integer>'), 'plist program and calendar wrong')
  assert(plistText.includes(`<key>CODEX_HOME</key><string>${envS.CODEX_HOME}</string>`) && plistText.includes(`<key>OPENCODE_DATA_DIR</key><string>${envS.OPENCODE_DATA_DIR}</string>`) && !plistText.includes('CLAUDE_CONFIG_DIR'), 'plist must carry only the session-dir variables set at setup')
  assert(JSON.stringify(calls('launchctl').map((entry) => entry.argv[0])) === JSON.stringify(['bootout', 'enable', 'bootstrap']) && calls('launchctl')[1].argv[1] === `gui/${process.getuid()}/${label}` && calls('launchctl')[2].argv[1] === `gui/${process.getuid()}`, `launchctl sequence wrong: ${JSON.stringify(calls('launchctl'))}`)
  assert(loaded()[label] === plistText, 'agent must be bootstrapped')
  if (process.platform === 'darwin') {
    assert(spawnSync('/usr/bin/plutil', ['-lint', plist], { encoding: 'utf8' }).status === 0, 'plist must lint')
    const parsed = JSON.parse(spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }).stdout)
    assert(parsed.EnvironmentVariables.ALAMBIC_ROOT === brain && parsed.EnvironmentVariables.ALAMBIC_STATE_DIR === stateS, 'plist env must pin root and state')
    const ran = spawnSync('/bin/sh', ['-c', parsed.ProgramArguments[2]], { encoding: 'utf8', env: parsed.EnvironmentVariables })
    assert(ran.stdout.trim() === `${brain}|${stateS}|nightly|--push|--json`, `plist command must run nightly --push: ${ran.stdout}${ran.stderr}`)
  }
  const sessionEnd = readJson(settingsS).hooks.SessionEnd
  assert(sessionEnd.length === 2 && sessionEnd[0].hooks[0].command === 'echo bye' && sessionEnd[1].hooks[0].timeout === 10, 'harvest hook must merge beside foreign SessionEnd entries')
  const hookRun = spawnSync('/bin/sh', ['-c', sessionEnd[1].hooks[0].command], { encoding: 'utf8', input: '{}', env: { PATH: '/usr/bin:/bin' } })
  assert(hookRun.stdout.trim() === `${brain}|${stateS}`, `harvest hook must pin root and state: ${hookRun.stdout}${hookRun.stderr}`)
  const scheduledStatus = await setup(engine, ['--status', '--name', 'brain', '--json'], envS)
  assert(scheduledStatus.code === 0 && scheduledStatus.json.items.every((item) => item.state === 'installed'), `schedule status wrong: ${scheduledStatus.out}`)
  assert(!plistText.includes('--clone') && plistText.includes(`nightly --push --json</string>`), 'plist without --nightly-clone keeps the plain nightly command')
  const homeSC = freshHome('home-schedule-clone')
  const envSC = { ...envS, HOME: homeSC, CODEX_HOME: path.join(homeSC, 'codex-home'), OPENCODE_DATA_DIR: path.join(homeSC, 'opencode-data') }
  const plistClone = path.join(homeSC, `Library/LaunchAgents/${label}.plist`)
  const cloneInstall = await setup(engine, [...scheduleArgs, '--schedule', '06:30', '--nightly-clone', '--json'], envSC)
  assert(cloneInstall.code === 0 && byId(cloneInstall.json)['launchd:schedule'].result === 'applied', `clone schedule install failed: ${cloneInstall.out}`)
  const plistCloneText = fs.readFileSync(plistClone, 'utf8')
  assert(plistCloneText.includes('nightly --push --clone --json</string>') && plistCloneText.replace(' --clone', '').replaceAll(homeSC, homeS) === plistText, 'plist with --nightly-clone differs only by --clone')
  assert(readJson(path.join(homeSC, '.local/state/alambic/setup-brain.json')).items.find((item) => item.id === 'launchd:schedule').clone === true, 'manifest records the clone mode')
  const cloneStatus = await setup(engine, ['--status', '--name', 'brain', '--json'], envSC)
  assert(cloneStatus.code === 0 && cloneStatus.json.items.every((item) => item.state === 'installed') && cloneStatus.json.items.find((item) => item.id === 'launchd:schedule').clone === true && !cloneStatus.json.items.find((item) => item.id === 'claude:harvest').clone, `clone status wrong: ${cloneStatus.out}`)
  const cloneStatusText = await setup(engine, ['--status', '--name', 'brain'], envSC)
  assert(/launchd:schedule .*\[nightly --clone\]/.test(cloneStatusText.out), `status text must show the clone mode: ${cloneStatusText.out}`)
  const dropClone = await setup(engine, [...scheduleArgs, '--schedule', '06:30', '--json'], envSC)
  assert(dropClone.json.warnings.some((warning) => warning.includes('switches from nightly --clone to nightly --push; pass --nightly-clone')) && byId(dropClone.json)['launchd:schedule'].status === 'update', `dropping the flag must warn: ${dropClone.out}`)
  assert(fs.readFileSync(plistClone, 'utf8').includes('nightly --push --json</string>') && !readJson(path.join(homeSC, '.local/state/alambic/setup-brain.json')).items.find((item) => item.id === 'launchd:schedule').clone, 'the plain re-run reverts to plain nightly')
  const addClone = await setup(engine, [...scheduleArgs, '--schedule', '06:30', '--nightly-clone', '--json'], envSC)
  assert(addClone.json.warnings.some((warning) => warning.includes('switches from nightly --push to nightly --clone')) && fs.readFileSync(plistClone, 'utf8').includes('--push --clone --json'), `adding the flag must warn: ${addClone.out}`)
  const keepClone = await setup(engine, [...scheduleArgs, '--schedule', '06:30', '--nightly-clone', '--json'], envSC)
  assert(!keepClone.json.warnings.some((warning) => warning.includes('switches')), 'an unchanged clone mode does not warn')
  assert(!/\[nightly --clone\]/.test((await setup(engine, ['--status', '--name', 'brain'], envS)).out), 'status without the flag shows no clone mode')
  fs.writeFileSync(path.join(homeS, '.launchd-loaded.json'), '{}')
  const unloaded = await setup(engine, ['--status', '--name', 'brain', '--json'], envS)
  assert(unloaded.code === 1 && unloaded.json.items.find((item) => item.id === 'launchd:schedule').state === 'not-loaded', 'status must flag an unloaded agent')
  const reload = await setup(engine, [...scheduleArgs, '--schedule', '06:30', '--json'], envS)
  assert(byId(reload.json)['launchd:schedule'].status === 'update' && loaded()[label] === plistText && byId(reload.json)['claude:harvest'].status === 'unchanged', 'rerun must reload an unloaded agent')
  const failed = await setup(engine, [...scheduleArgs, '--schedule', '07:00', '--json'], { ...envS, STUB_LAUNCHCTL_FAIL: '<integer>7</integer>' })
  assert(failed.code === 1 && byId(failed.json)['launchd:schedule'].result === 'failed' && /bootstrap failed.*previous LaunchAgent restored/.test(byId(failed.json)['launchd:schedule'].reason), `failed bootstrap must fail the item: ${failed.out}`)
  assert(fs.readFileSync(plist, 'utf8') === plistText && loaded()[label] === plistText, 'failed bootstrap must restore and reload the previous plist')
  assert((await setup(engine, ['--status', '--name', 'brain', '--json'], envS)).code === 0, 'manifest keeps the working schedule after a failed bootstrap')
  const homeB = freshHome('home-both-hooks')
  const bothSetup = await setup(engine, ['--yes', '--harness', 'claude', '--no-skill', '--no-mcp', '--no-shim', '--prompt-hook', '--harvest-hook', '--json'], envFor(homeB))
  const bothHooks = readJson(path.join(homeB, '.claude/settings.json')).hooks
  assert(bothSetup.code === 0 && bothHooks.UserPromptSubmit?.length === 1 && bothHooks.SessionEnd?.length === 1, `prompt and harvest hooks install together: ${bothSetup.out}`)
  const customState = path.join(homeS, 'custom-state')
  const defaultHarvest = await setup(engine, ['--yes', '--harness', 'claude', '--no-skill', '--no-mcp', '--no-shim', '--harvest-hook', '--json'], { ...envS, ALAMBIC_STATE_DIR: customState })
  assert(defaultHarvest.code === 0 && readJson(settingsS).hooks.SessionEnd.length === 3, 'default and named harvest hooks coexist')
  assert(readJson(settingsS).hooks.SessionEnd[2].hooks[0].command.includes(`ALAMBIC_STATE_DIR='${customState}'`), 'the default hook follows ALAMBIC_STATE_DIR like the CLI')
  const stuck = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], { ...envS, STUB_LAUNCHCTL_BOOTOUT_FAIL: '1' })
  assert(stuck.code === 1 && stuck.json.items.find((item) => item.id === 'launchd:schedule').result === 'kept' && fs.existsSync(plist) && loaded()[label], `a failed bootout keeps the agent tracked: ${stuck.out}`)
  fs.rmSync(plist)
  const orphan = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], { ...envS, STUB_LAUNCHCTL_BOOTOUT_FAIL: '1' })
  assert(orphan.json.items.find((item) => item.id === 'launchd:schedule').result === 'kept' && loaded()[label], `a loaded agent without its plist stays tracked when bootout fails: ${orphan.out}`)
  const unscheduled = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], envS)
  assert(unscheduled.code === 0 && !fs.existsSync(plist) && !loaded()[label], `named uninstall must boot out and remove the agent: ${unscheduled.out}`)
  const leftHooks = readJson(settingsS).hooks.SessionEnd
  assert(leftHooks.length === 2 && leftHooks[0].hooks[0].command === 'echo bye' && !leftHooks[1].hooks[0].command.includes('alambic-brain'), 'uninstall removes only its own SessionEnd entry')

  const homeP = freshHome('home-preexisting-agent')
  const envP = envFor(homeP, { ALAMBIC_LAUNCHCTL: launchctlStub, CODEX_HOME: path.join(homeP, 'codex-home') })
  const plistP = path.join(homeP, `Library/LaunchAgents/${label}.plist`)
  const scheduleOnly = ['--yes', '--harness', 'claude', '--no-skill', '--no-mcp', '--no-shim', '--name', 'brain', '--vault', brain, '--schedule', '06:30', '--json']
  assert((await setup(engine, scheduleOnly, envP)).code === 0, 'seed schedule install')
  const manifestP = spawnSync('/usr/bin/find', [homeP, '-name', 'setup-brain.json'], { encoding: 'utf8' }).stdout.trim()
  assert(manifestP, 'the named manifest exists')
  fs.rmSync(manifestP)
  fs.writeFileSync(path.join(homeP, '.launchd-loaded.json'), '{}')
  const reloaded = await setup(engine, scheduleOnly, envP)
  assert(byId(reloaded.json)["launchd:schedule"].status === "update", `an unloaded preexisting agent is reloaded: ${reloaded.out}`)
  const leftAgent = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], envP)
  assert(leftAgent.json.items.find((item) => item.id === 'launchd:schedule').result === 'left' && fs.existsSync(plistP), `uninstall keeps a plist that existed before setup: ${leftAgent.out}`)

  const systemctlStub = path.join(stubBin, 'systemctl-stub')
  const loginctlStub = path.join(stubBin, 'loginctl-stub')
  writeExec(systemctlStub, SYSTEMCTL_STUB)
  writeExec(loginctlStub, LOGINCTL_STUB)
  const unitName = 'alambic-brain-nightly'
  const systemdEnv = (home, extra = {}) => envFor(home, { ALAMBIC_SYSTEMCTL: systemctlStub, ALAMBIC_LOGINCTL: loginctlStub, CODEX_HOME: path.join(home, 'codex-home'), SHELL: '/bin/bash', TYPESAFE_API_KEY: CANARY, ...extra })
  const homeD = freshHome('home-systemd')
  const envD = systemdEnv(homeD)
  const unitDir = path.join(homeD, '.config/systemd/user')
  const serviceFile = path.join(unitDir, `${unitName}.service`)
  const timerFile = path.join(unitDir, `${unitName}.timer`)
  const stateD = path.join(homeD, '.local/state/alambic-brain')
  const enabledD = () => readJson(path.join(homeD, '.systemd-state.json'))
  const systemctlCalls = () => calls('systemctl').map((entry) => entry.argv.join(' ')).filter((call) => call !== '--user show --property=Version')
  const systemdArgs = ['--yes', '--harness', 'claude', '--no-skill', '--no-mcp', '--no-shim', '--name', 'brain', '--vault', brain]
  resetLog()
  const dryD = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--dry-run', '--json'], envD)
  assert(dryD.code === 0 && byId(dryD.json)['systemd:service'].status === 'create' && byId(dryD.json)['systemd:timer'].status === 'create' && !fs.existsSync(unitDir) && calls('systemctl').every((entry) => entry.argv.join(' ') === '--user show --property=Version'), `systemd dry-run must write and call nothing: ${dryD.out}`)
  const installedD = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envD)
  assert(installedD.code === 0 && byId(installedD.json)['systemd:service'].result === 'applied' && byId(installedD.json)['systemd:timer'].result === 'applied' && !byId(installedD.json)['launchd:schedule'], `systemd install failed: ${installedD.out}`)
  assert(!installedD.json.warnings.some((warning) => warning.includes('enable-linger')), 'no linger warning when lingering is on')
  const serviceText = fs.readFileSync(serviceFile, 'utf8')
  const timerText = fs.readFileSync(timerFile, 'utf8')
  assert(mode(serviceFile) === 0o644 && mode(timerFile) === 0o644, 'units must be 0644')
  for (const text of [serviceText, timerText]) assert(!text.includes(CANARY) && !text.includes('TYPESAFE'), 'units must carry no secret')
  assert(serviceText.includes('Type=oneshot') && serviceText.includes(`Environment="ALAMBIC_ROOT=${brain}"`) && serviceText.includes(`Environment="ALAMBIC_STATE_DIR=${stateD}"`) && serviceText.includes(`Environment="CODEX_HOME=${envD.CODEX_HOME}"`) && !serviceText.includes('CLAUDE_CONFIG_DIR'), `service environment wrong: ${serviceText}`)
  assert(serviceText.includes(`ExecStart="/bin/bash" "-lc" "exec '${NODE}' '${path.join(engine, '_meta/alambic.mjs')}' nightly --push --json"`), `service command wrong: ${serviceText}`)
  assert(timerText.includes('OnCalendar=*-*-* 06:30:00\nPersistent=true\n') && timerText.includes('WantedBy=timers.target'), `timer wrong: ${timerText}`)
  assert(JSON.stringify(systemctlCalls()) === JSON.stringify(['--user daemon-reload', `--user enable --now ${unitName}.timer`]), `install systemctl sequence wrong: ${JSON.stringify(systemctlCalls())}`)
  assert(calls('loginctl').length > 0 && enabledD().enabled[`${unitName}.timer`], 'install checks lingering and enables the timer')
  const manifestD = readJson(path.join(homeD, '.local/state/alambic/setup-brain.json'))
  assert(manifestD.items.filter((item) => item.systemd).length === 2 && manifestD.items.find((item) => item.systemd === 'timer').schedule === '06:30', 'manifest records both units and the time')
  assert(!serviceText.includes('--clone') && !('clone' in manifestD.items.find((item) => item.systemd === 'service')), 'service without --nightly-clone keeps the plain nightly command')
  const homeDC = freshHome('home-systemd-clone')
  const envDC = systemdEnv(homeDC)
  const cloneD = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--nightly-clone', '--json'], envDC)
  assert(cloneD.code === 0 && byId(cloneD.json)['systemd:service'].result === 'applied', `systemd clone install failed: ${cloneD.out}`)
  const cloneService = fs.readFileSync(path.join(homeDC, '.config/systemd/user', `${unitName}.service`), 'utf8')
  assert(cloneService.includes(`nightly --push --clone --json"`) && cloneService.replace(' --clone', '').replaceAll(homeDC, homeD) === serviceText, `service with --nightly-clone differs only by --clone: ${cloneService}`)
  assert(fs.readFileSync(path.join(homeDC, '.config/systemd/user', `${unitName}.timer`), 'utf8').replaceAll(homeDC, homeD) === timerText, 'the timer is unchanged by --nightly-clone')
  assert(readJson(path.join(homeDC, '.local/state/alambic/setup-brain.json')).items.filter((item) => item.systemd).every((item) => item.clone === true), 'manifest records the clone mode on both units')
  const cloneStatusD = await setup(engine, ['--status', '--name', 'brain'], envDC)
  assert(cloneStatusD.code === 0 && /systemd:service .*\[nightly --clone\]/.test(cloneStatusD.out) && !/outdated/.test(cloneStatusD.out), `systemd status must show the clone mode: ${cloneStatusD.out}`)
  let refusal = ''
  await setup(engine, [...systemdArgs, '--nightly-clone', '--json'], envDC).catch((error) => { refusal = error.message })
  assert(/--nightly-clone needs --schedule/.test(refusal), `--nightly-clone without --schedule must be refused: ${refusal}`)
  assert(!fs.existsSync(path.join(homeD, 'Library')), 'the systemd backend must not write launchd files')
  const statusD = await setup(engine, ['--status', '--name', 'brain', '--json'], envD)
  assert(statusD.code === 0 && statusD.json.items.every((item) => item.state === 'installed') && !statusD.json.warnings, `systemd status wrong: ${statusD.out}`)
  const noLinger = await setup(engine, ['--status', '--name', 'brain', '--json'], { ...envD, STUB_LINGER: 'no' })
  assert(noLinger.json.warnings?.some((warning) => warning.includes('enable-linger')), `status must warn when lingering is off: ${noLinger.out}`)
  assert(doctorSetup(brain, { ...envD, STUB_LINGER: 'no' }).warnings.some((warning) => warning.includes('enable-linger')), 'doctor must surface the linger warning')
  const lingerPlan = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--dry-run', '--json'], { ...envD, STUB_LINGER: 'no' })
  assert(lingerPlan.json.warnings.some((warning) => warning.includes('enable-linger')), 'setup must warn when lingering is off')
  const idle = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envD)
  assert(idle.code === 0 && byId(idle.json)['systemd:timer'].status === 'unchanged' && byId(idle.json)['systemd:service'].status === 'unchanged', `an identical rerun changes nothing: ${idle.out}`)
  fs.writeFileSync(path.join(homeD, '.systemd-state.json'), JSON.stringify({ enabled: {}, cleaned: {} }))
  const disabledD = await setup(engine, ['--status', '--name', 'brain', '--json'], envD)
  assert(disabledD.code === 1 && disabledD.json.items.find((item) => item.id === 'systemd:timer').state === 'not-loaded' && disabledD.json.items.find((item) => item.id === 'systemd:service').state === 'installed', 'status must flag a timer that is not enabled')
  resetLog()
  const reenabled = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envD)
  assert(byId(reenabled.json)['systemd:timer'].status === 'update' && byId(reenabled.json)['systemd:service'].status === 'unchanged' && enabledD().enabled[`${unitName}.timer`] && systemctlCalls().at(-1) === `--user restart ${unitName}.timer` && systemctlCalls().at(-2) === `--user enable --now ${unitName}.timer`, `rerun must enable then restart a disabled timer: ${reenabled.out}`)
  resetLog()
  const rescheduledEarly = await setup(engine, [...systemdArgs, '--schedule', '06:45', '--json'], envD)
  assert(rescheduledEarly.code === 0 && JSON.stringify(systemctlCalls()) === JSON.stringify(['--user daemon-reload', `--user enable --now ${unitName}.timer`, `--user restart ${unitName}.timer`]), `an updated timer is reloaded, enabled and restarted: ${JSON.stringify(systemctlCalls())}`)
  assert((await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envD)).code === 0, 'back to 06:30')
  const failedRestart = await setup(engine, [...systemdArgs, '--schedule', '07:00', '--json'], { ...envD, STUB_SYSTEMCTL_RESTART_FAIL: '1' })
  assert(failedRestart.code === 1 && /restart failed.*previous timer restored/.test(byId(failedRestart.json)['systemd:timer'].reason) && fs.readFileSync(timerFile, 'utf8') === timerText, `a failed restart restores the previous timer: ${failedRestart.out}`)
  const failedD = await setup(engine, [...systemdArgs, '--schedule', '07:00', '--json'], { ...envD, STUB_SYSTEMCTL_ENABLE_FAIL: '07:00:00' })
  assert(failedD.code === 1 && byId(failedD.json)['systemd:timer'].result === 'failed' && /enable failed.*previous timer restored/.test(byId(failedD.json)['systemd:timer'].reason), `failed enable must fail the item: ${failedD.out}`)
  assert(fs.readFileSync(timerFile, 'utf8') === timerText && enabledD().enabled[`${unitName}.timer`], 'failed enable must restore and re-enable the previous timer')
  assert((await setup(engine, ['--status', '--name', 'brain', '--json'], envD)).code === 0, 'manifest keeps the working timer after a failed enable')
  const rescheduled = await setup(engine, [...systemdArgs, '--schedule', '07:05', '--json'], envD)
  assert(rescheduled.code === 0 && byId(rescheduled.json)['systemd:timer'].result === 'applied' && fs.readFileSync(timerFile, 'utf8').includes('OnCalendar=*-*-* 07:05:00') && byId(rescheduled.json)['systemd:service'].status === 'unchanged', `a new time rewrites only the timer: ${rescheduled.out}`)
  const stuckD = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], { ...envD, STUB_SYSTEMCTL_DISABLE_FAIL: '1' })
  assert(stuckD.code === 1 && stuckD.json.items.find((item) => item.id === 'systemd:timer').result === 'kept' && fs.existsSync(timerFile) && fs.existsSync(serviceFile), `a failed disable keeps the timer and its service tracked: ${stuckD.out}`)
  resetLog()
  const dryUninstallD = await setup(engine, ['--uninstall', '--name', 'brain', '--json'], envD)
  assert(dryUninstallD.json.dryRun && dryUninstallD.json.items.filter((item) => item.kind === 'schedule').every((item) => item.result === 'would-remove') && fs.existsSync(timerFile) && !systemctlCalls().some((call) => /disable|clean|daemon-reload/.test(call)), `uninstall without --yes stays a dry run: ${dryUninstallD.out}`)
  resetLog()
  const removedD = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], envD)
  assert(removedD.code === 0 && !fs.existsSync(timerFile) && !fs.existsSync(serviceFile) && !enabledD().enabled[`${unitName}.timer`], `uninstall must remove both units: ${removedD.out}`)
  assert(JSON.stringify(systemctlCalls().filter((call) => !/is-(enabled|active)/.test(call))) === JSON.stringify([`--user disable --now ${unitName}.timer`, `--user clean --what=state ${unitName}.timer`, '--user daemon-reload']) && enabledD().cleaned[`${unitName}.timer`], `uninstall systemctl sequence wrong: ${JSON.stringify(systemctlCalls())}`)

  const homeR = freshHome('home-systemd-reload-fail')
  const reloadFail = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], { ...systemdEnv(homeR), STUB_SYSTEMCTL_RELOAD_FAIL: '1' })
  assert(reloadFail.code === 1 && byId(reloadFail.json)['systemd:timer'].result === 'failed' && /daemon-reload failed.*timer not installed/.test(byId(reloadFail.json)['systemd:timer'].reason) && !fs.existsSync(path.join(homeR, '.config/systemd/user', `${unitName}.timer`)), `a failed reload must not leave the timer: ${reloadFail.out}`)

  const homeC = freshHome('home-systemd-clean-fail')
  const envC = systemdEnv(homeC)
  assert((await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envC)).code === 0, 'seed install for the clean failure')
  const cleanFail = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], { ...envC, STUB_SYSTEMCTL_CLEAN_FAIL: '1' })
  assert(cleanFail.code === 0 && cleanFail.json.items.filter((item) => item.kind === 'schedule').every((item) => item.result === 'removed') && cleanFail.json.items.find((item) => item.id === 'systemd:timer').reason === 'timer stamp not cleaned' && !fs.existsSync(path.join(homeC, '.config/systemd/user', `${unitName}.timer`)), `a failed clean is a note, not a blocker: ${cleanFail.out}`)

  const homeH = freshHome('home-systemd-adopted-timer')
  const envH = systemdEnv(homeH)
  assert((await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envH)).code === 0, 'seed install for the adopted timer')
  fs.rmSync(path.join(homeH, '.local/state/alambic/setup-brain.json'))
  fs.rmSync(path.join(homeH, '.config/systemd/user', `${unitName}.service`))
  const adoptedTimer = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envH)
  assert(adoptedTimer.code === 0 && byId(adoptedTimer.json)['systemd:service'].result === 'applied' && byId(adoptedTimer.json)['systemd:timer'].status === 'unchanged', `service created beside an adopted timer: ${adoptedTimer.out}`)
  const mixedDry = await setup(engine, ['--uninstall', '--name', 'brain', '--json'], envH)
  assert(mixedDry.json.items.find((item) => item.id === 'systemd:timer').result === 'would-leave' && mixedDry.json.items.find((item) => item.id === 'systemd:service').result === 'kept', `dry run keeps the service with an adopted timer: ${mixedDry.out}`)
  const mixedGone = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], envH)
  assert(mixedGone.code === 1 && mixedGone.json.items.find((item) => item.id === 'systemd:service').reason === 'timer was adopted' && fs.existsSync(path.join(homeH, '.config/systemd/user', `${unitName}.service`)) && fs.existsSync(path.join(homeH, '.config/systemd/user', `${unitName}.timer`)), `uninstall must not orphan an adopted timer: ${mixedGone.out}`)
  fs.rmSync(path.join(homeH, '.config/systemd/user', `${unitName}.timer`))
  const serviceGone = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], envH)
  assert(serviceGone.code === 0 && serviceGone.json.items.find((item) => item.id === 'systemd:service').result === 'removed' && !fs.existsSync(path.join(homeH, '.config/systemd/user', `${unitName}.service`)), `a kept service is removed once the timer is gone: ${serviceGone.out}`)

  const homeU = freshHome('home-systemd-unreachable')
  const envU = systemdEnv(homeU)
  const unitsU = path.join(homeU, '.config/systemd/user')
  const noManager = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], { ...envU, STUB_SYSTEMCTL_UNREACHABLE: '1' })
  assert(noManager.code === 1 && byId(noManager.json)['systemd:timer'].status === 'refuse' && byId(noManager.json)['systemd:service'].reason === 'systemd user manager unreachable' && !fs.existsSync(unitsU), `install must refuse without a user manager: ${noManager.out}`)
  assert((await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envU)).code === 0, 'seed install for the unreachable manager')
  resetLog()
  const noManagerStatus = await setup(engine, ['--status', '--name', 'brain', '--json'], { ...envU, STUB_SYSTEMCTL_UNREACHABLE: '1' })
  assert(noManagerStatus.code === 1 && noManagerStatus.json.items.filter((item) => item.kind === 'schedule').every((item) => item.reason === 'systemd user manager unreachable' && item.state !== 'not-loaded'), `status must name the unreachable manager: ${noManagerStatus.out}`)
  const noManagerRemove = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], { ...envU, STUB_SYSTEMCTL_UNREACHABLE: '1' })
  assert(noManagerRemove.code === 1 && noManagerRemove.json.items.every((item) => item.result === 'kept') && noManagerRemove.json.items.find((item) => item.id === 'systemd:timer').reason === 'systemd user manager unreachable' && fs.existsSync(path.join(unitsU, `${unitName}.timer`)) && fs.existsSync(path.join(unitsU, `${unitName}.service`)), `uninstall must keep everything without a user manager: ${noManagerRemove.out}`)
  assert(!systemctlCalls().some((call) => /disable|clean|daemon-reload/.test(call)), 'nothing is stopped or cleaned without a user manager')
  const stopped = JSON.parse(fs.readFileSync(path.join(homeU, '.systemd-state.json'), 'utf8'))
  stopped.active = {}
  fs.writeFileSync(path.join(homeU, '.systemd-state.json'), JSON.stringify(stopped))
  const stoppedStatus = await setup(engine, ['--status', '--name', 'brain', '--json'], envU)
  assert(stoppedStatus.code === 1 && stoppedStatus.json.items.find((item) => item.id === 'systemd:timer').state === 'not-loaded', `an enabled but stopped timer is not loaded: ${stoppedStatus.out}`)
  const restarted = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envU)
  assert(byId(restarted.json)['systemd:timer'].status === 'update' && JSON.parse(fs.readFileSync(path.join(homeU, '.systemd-state.json'), 'utf8')).active[`${unitName}.timer`] && (await setup(engine, ['--status', '--name', 'brain', '--json'], envU)).code === 0, `a rerun starts a stopped timer: ${restarted.out}`)

  const homeD2 = freshHome('home-systemd-default')
  const envD2 = systemdEnv(homeD2, { SHELL: '' })
  const defaulted = await setup(engine, [...systemdArgs, '--schedule', '--json'], envD2)
  const defaultTimer = fs.readFileSync(path.join(homeD2, '.config/systemd/user', `${unitName}.timer`), 'utf8')
  assert(defaulted.code === 0 && defaultTimer.includes('OnCalendar=*-*-* 05:15:00') && fs.readFileSync(path.join(homeD2, '.config/systemd/user', `${unitName}.service`), 'utf8').includes('ExecStart="/bin/sh" "-lc"'), 'the default time is 05:15 and the shell falls back to /bin/sh')
  const padded = await setup(engine, [...systemdArgs, '--schedule', '7:05', '--json'], envD2)
  assert(padded.code === 0 && fs.readFileSync(path.join(homeD2, '.config/systemd/user', `${unitName}.timer`), 'utf8').includes('OnCalendar=*-*-* 07:05:00'), 'a one-digit hour is padded')

  const homeD3 = freshHome('home-systemd-foreign')
  const envD3 = systemdEnv(homeD3)
  const foreignDir = path.join(homeD3, '.config/systemd/user')
  fs.mkdirSync(foreignDir, { recursive: true })
  fs.writeFileSync(path.join(foreignDir, `${unitName}.service`), '[Service]\nExecStart=/bin/true\n')
  fs.writeFileSync(path.join(foreignDir, `${unitName}.timer`), '[Timer]\nOnCalendar=daily\n')
  resetLog()
  const foreignUnits = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envD3)
  assert(foreignUnits.code === 1 && byId(foreignUnits.json)['systemd:service'].status === 'collision' && byId(foreignUnits.json)['systemd:timer'].status === 'collision', `units not written by setup must collide: ${foreignUnits.out}`)
  assert(fs.readFileSync(path.join(foreignDir, `${unitName}.service`), 'utf8') === '[Service]\nExecStart=/bin/true\n' && fs.readFileSync(path.join(foreignDir, `${unitName}.timer`), 'utf8') === '[Timer]\nOnCalendar=daily\n' && !systemctlCalls().length, 'a pre-existing unit stays untouched and nothing is enabled')
  fs.rmSync(path.join(foreignDir, `${unitName}.timer`))
  const orphanService = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envD3)
  assert(orphanService.code === 1 && byId(orphanService.json)['systemd:timer'].result === 'skipped' && !fs.existsSync(path.join(foreignDir, `${unitName}.timer`)) && !systemctlCalls().length, `a timer must not drive a service setup does not own: ${orphanService.out}`)
  fs.rmSync(foreignDir, { recursive: true })

  const homeD4 = freshHome('home-systemd-preexisting')
  const envD4 = systemdEnv(homeD4)
  const seededD = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envD4)
  assert(seededD.code === 0, 'seed systemd install')
  fs.rmSync(path.join(homeD4, '.local/state/alambic/setup-brain.json'))
  const adoptedUnits = await setup(engine, [...systemdArgs, '--schedule', '06:30', '--json'], envD4)
  assert(adoptedUnits.code === 0 && byId(adoptedUnits.json)['systemd:timer'].status === 'unchanged', `identical units are adoptedUnits: ${adoptedUnits.out}`)
  const leftD = await setup(engine, ['--uninstall', '--yes', '--name', 'brain', '--json'], envD4)
  assert(leftD.json.items.filter((item) => item.kind === 'schedule').every((item) => item.result === 'left') && fs.existsSync(path.join(homeD4, '.config/systemd/user', `${unitName}.timer`)), `uninstall keeps units that existed before setup: ${leftD.out}`)

  const brew = path.join(temp, 'brew')
  const versioned = path.join(brew, 'Cellar/node/26.8.2/bin/node')
  fs.mkdirSync(path.dirname(versioned), { recursive: true })
  fs.writeFileSync(versioned, '')
  fs.mkdirSync(path.join(brew, 'opt'))
  fs.symlinkSync('../Cellar/node/26.8.2', path.join(brew, 'opt/node'))
  assert(stableNode(versioned) === path.join(brew, 'opt/node/bin/node'), 'a Homebrew Cellar node is recorded through its opt link')
  fs.rmSync(path.join(brew, 'opt/node'))
  fs.symlinkSync('../Cellar/node/27.0.0', path.join(brew, 'opt/node'))
  assert(stableNode(versioned) === versioned, 'an opt link to another version keeps the running binary')
  assert(stableNode('/usr/local/bin/node') === '/usr/local/bin/node', 'a node outside a Cellar is kept')
  const stateOf = (env, name) => {
    const items = desiredItems(makeContext({ vault: '/srv/vault', node: NODE, name, env }), { harnesses: ['claude', 'codex', 'opencode', 'cursor'], components: { mcp: true, harvest: true, schedule: true }, mcpScope: 'user' })
    const byItem = Object.fromEntries(items.map((item) => [item.id, item]))
    const mcpStates = ['claude:mcp', 'codex:mcp', 'cursor:mcp'].map((id) => (byItem[id].value.env || byItem[id].value.environment).ALAMBIC_STATE_DIR).concat(byItem['opencode:mcp'].value.environment.ALAMBIC_STATE_DIR)
    return { mcpStates, service: /Environment="ALAMBIC_STATE_DIR=([^"]+)"/.exec(byItem['systemd:service'].content)?.[1], harvest: /ALAMBIC_STATE_DIR='([^']+)'/.exec(byItem['claude:harvest'].value.hooks[0].command)?.[1], items }
  }
  const unnamedEnv = { HOME: '/a/home', PATH: '/usr/bin', ALAMBIC_SYSTEMCTL: '/a/systemctl' }
  for (const env of [unnamedEnv, { ...unnamedEnv, ALAMBIC_STATE_DIR: '/a/custom-state' }]) {
    const seen = stateOf(env, null)
    assert(seen.service && seen.service === seen.harvest, `schedule and hook must share a state dir: ${seen.service} ${seen.harvest}`)
    assert(seen.mcpStates.every((state) => state === seen.service), `every unnamed mcp entry must carry the schedule state dir ${seen.service}: ${JSON.stringify(seen.mcpStates)}`)
  }
  const namedSeen = stateOf(unnamedEnv, 'brain')
  assert(namedSeen.mcpStates.every((state) => state === '/a/home/.local/state/alambic-brain') && namedSeen.service === namedSeen.harvest, 'named mcp entries keep their state dir')
  const pinnedEnv = { ALAMBIC_ROOT: '/srv/vault', ALAMBIC_STATE_DIR: '/a/home/.local/state/alambic-brain' }
  const namedById = Object.fromEntries(namedSeen.items.map((item) => [item.id, item]))
  assert(JSON.stringify(namedById['claude:mcp'].value.env) === JSON.stringify(pinnedEnv) && JSON.stringify(namedById['codex:mcp'].value.env) === JSON.stringify(pinnedEnv) && JSON.stringify(namedById['cursor:mcp'].value.env) === JSON.stringify(pinnedEnv) && JSON.stringify(namedById['opencode:mcp'].value.environment) === JSON.stringify(pinnedEnv), 'named mcp env is exactly the root and the state dir')
  assert(namedById['claude:harvest'].value.hooks[0].command.startsWith("ALAMBIC_ROOT='/srv/vault' ALAMBIC_STATE_DIR='/a/home/.local/state/alambic-brain' "), 'named harvest hook keeps its env prefix')
  const engineB = path.join(temp, 'engine-b')
  writeExec(path.join(engineB, '_meta/alambic.mjs'), fs.readFileSync(path.join(engine, '_meta/alambic.mjs'), 'utf8'))
  writeExec(path.join(engineB, '_meta/alambic'), fs.readFileSync(path.join(engine, '_meta/alambic'), 'utf8'))
  const homeW = freshHome('home-engine-switch')
  const envW = envFor(homeW)
  const switchArgs = ['--yes', '--harness', 'claude,codex,opencode,cursor', '--name', 'sw', '--vault', brain, '--json']
  const serverA = path.join(engine, '_meta/mcp/server.mjs')
  const serverB = path.join(engineB, '_meta/mcp/server.mjs')
  const mcpServers = () => ({
    claude: readJson(path.join(homeW, '.claude.json')).mcpServers['alambic-sw'].args.at(-1),
    codex: readJson(path.join(homeW, '.codex/stub-mcp.json'))['alambic-sw'].args.at(-1),
    opencode: readJson(path.join(homeW, '.config/opencode/opencode.json')).mcp['alambic-sw'].command.at(-1),
    cursor: readJson(path.join(homeW, '.cursor/mcp.json')).mcpServers['alambic-sw'].args.at(-1),
  })
  const everyServer = (server) => Object.values(mcpServers()).every((value) => value === server)
  assert((await setup(engine, ['--mcp-scope', 'user', ...switchArgs], envW)).code === 0 && everyServer(serverA), 'engine switch fixture: mcp installed from engine A')
  const switched = await setup(engineB, switchArgs, envW)
  assert(switched.code === 0 && fs.readFileSync(path.join(homeW, '.local/bin/alambic-sw'), 'utf8').includes(path.join(engineB, '_meta/alambic.mjs')), `rerun from engine B must refresh the shim: ${switched.out}`)
  assert(everyServer(serverB), `rerun without --mcp must refresh recorded mcp items to the running engine: ${JSON.stringify(mcpServers())}`)
  assert(readJson(path.join(homeW, '.local/state/alambic/setup-sw.json')).items.filter((item) => item.kind === 'mcp').length === 4, 'refreshed mcp items stay recorded')
  const optedOut = await setup(engine, ['--no-mcp', ...switchArgs], envW)
  assert(optedOut.code === 0 && everyServer(serverB) && !optedOut.json.actions.some((action) => action.kind === 'mcp'), `--no-mcp must leave recorded mcp items untouched: ${JSON.stringify(mcpServers())}`)
  const edited = readJson(path.join(homeW, '.cursor/mcp.json'))
  edited.mcpServers['alambic-sw'].command = '/user/edited-node'
  fs.writeFileSync(path.join(homeW, '.cursor/mcp.json'), JSON.stringify(edited))
  const drifted = await setup(engine, switchArgs, envW)
  const cursorEntry = () => readJson(path.join(homeW, '.cursor/mcp.json')).mcpServers['alambic-sw']
  assert(cursorEntry().command === '/user/edited-node' && cursorEntry().args.at(-1) === serverB, `a drifted mcp entry must never be overwritten: ${drifted.out}`)
  assert(drifted.code === 0 && byId(drifted.json)['cursor:mcp'].status === 'collision' && ['claude', 'codex', 'opencode'].every((harness) => mcpServers()[harness] === serverA), `a refresh nobody asked for must not fail the rerun, and healthy items still refresh: ${drifted.out}`)
  assert(drifted.json.warnings.some((warning) => warning.startsWith('cursor:mcp') && warning.includes('left as is')), `the skipped refresh must be a warning: ${JSON.stringify(drifted.json.warnings)}`)
  const explicit = await setup(engineB, ['--mcp', ...switchArgs], envW)
  assert(explicit.code === 1 && byId(explicit.json)['cursor:mcp'].status === 'collision' && cursorEntry().command === '/user/edited-node', `an explicit --mcp keeps the failing exit: ${explicit.out}`)
  const noBinaries = await setup(engine, switchArgs, { ...envW, PATH: '/usr/bin:/bin' })
  assert(noBinaries.code === 0 && noBinaries.json.warnings.some((warning) => warning.startsWith('claude:mcp') || warning.startsWith('codex:mcp')), `a refused read on a plain rerun is a warning: ${noBinaries.out}`)

  const scopeEnv = envFor(freshHome('home-scope-refresh'))
  for (const scope of ['project', 'local']) {
    const scoped = ['--yes', '--harness', 'claude', '--name', `s${scope}`, '--vault', brain, '--json']
    const file = scope === 'project' ? path.join(gitProject, '.mcp.json') : path.join(scopeEnv.HOME, '.claude.json')
    const entry = () => scope === 'project' ? readJson(file).mcpServers[`alambic-s${scope}`] : readJson(file).projects[gitProject].mcpServers[`alambic-s${scope}`]
    assert((await setup(engine, ['--mcp-scope', scope, '--mcp-project', gitProject, ...scoped], scopeEnv)).code === 0 && entry().args.at(-1) === serverA, `${scope} fixture installed`)
    const refreshed = await setup(engineB, scoped, scopeEnv)
    assert(refreshed.code === 0 && entry().args.at(-1) === serverB && byId(refreshed.json)['claude:mcp'].mcpScope === scope, `a recorded ${scope} scope is refreshed in place: ${refreshed.out}`)
  }

  const homePartial = freshHome('home-partial')
  const envPartial = envFor(homePartial)
  const partialArgs = ['--yes', '--harness', 'claude,codex,cursor', '--name', 'pa', '--vault', brain, '--json']
  assert((await setup(engine, ['--mcp-scope', 'user', '--yes', '--harness', 'claude', ...partialArgs.slice(3)], envPartial)).code === 0, 'partial fixture installed')
  const partialRun = await setup(engineB, partialArgs, envPartial)
  assert(partialRun.code === 0 && readJson(path.join(homePartial, '.claude.json')).mcpServers['alambic-pa'].args.at(-1) === serverB, `the recorded claude entry refreshes: ${partialRun.out}`)
  assert(!fs.existsSync(path.join(homePartial, '.codex/stub-mcp.json')) && !fs.existsSync(path.join(homePartial, '.cursor/mcp.json')) && !partialRun.json.actions.some((action) => action.kind === 'mcp' && action.harnesses[0] !== 'claude'), 'harnesses without a recorded mcp item get none')

  const homeOnly = freshHome('home-excluded')
  const envOnly = envFor(homeOnly)
  const onlyArgs = ['--yes', '--name', 'ex', '--vault', brain, '--json']
  assert((await setup(engine, ['--mcp-scope', 'user', '--harness', 'claude,codex', ...onlyArgs], envOnly)).code === 0, 'exclusion fixture installed')
  const onlyClaude = await setup(engineB, ['--harness', 'claude', ...onlyArgs], envOnly)
  assert(onlyClaude.code === 0 && readJson(path.join(homeOnly, '.claude.json')).mcpServers['alambic-ex'].args.at(-1) === serverB && readJson(path.join(homeOnly, '.codex/stub-mcp.json'))['alambic-ex'].args.at(-1) === serverA && !onlyClaude.json.warnings.some((warning) => warning.startsWith('codex:mcp')), `a recorded harness excluded by --harness is left alone: ${onlyClaude.out}`)

  const dryRefresh = await setup(engineB, ['--dry-run', '--harness', 'claude,codex', ...onlyArgs.slice(1)], envOnly)
  assert(byId(dryRefresh.json)['codex:mcp'].status === 'update' && readJson(path.join(homeOnly, '.codex/stub-mcp.json'))['alambic-ex'].args.at(-1) === serverA, `--dry-run plans the refresh without writing: ${dryRefresh.out}`)

  const homeGone = freshHome('home-undetected')
  const claudeOnlyBin = path.join(temp, 'claude-only-bin')
  fs.mkdirSync(claudeOnlyBin)
  fs.symlinkSync(path.join(stubBin, 'claude'), path.join(claudeOnlyBin, 'claude'))
  const envGone = envFor(homeGone, { PATH: `${claudeOnlyBin}:/bin` })
  assert((await setup(engine, ['--mcp-scope', 'user', '--harness', 'claude,cursor', '--yes', '--name', 'gone', '--vault', brain, '--json'], envGone)).code === 0, 'undetected fixture installed')
  fs.rmSync(path.join(homeGone, '.cursor'), { recursive: true })
  const undetected = await setup(engineB, ['--yes', '--name', 'gone', '--vault', brain, '--json'], envGone)
  assert(undetected.code === 0 && readJson(path.join(homeGone, '.claude.json')).mcpServers['alambic-gone'].args.at(-1) === serverB && undetected.json.warnings.some((warning) => warning.startsWith('cursor:mcp') && warning.includes('not detected')), `an undetected recorded harness is a warning, not a silent skip: ${undetected.out}`)
  const homeFail = freshHome('home-refresh-fails')
  const failArgs = ['--yes', '--harness', 'claude', '--name', 'fl', '--vault', brain, '--json']
  assert((await setup(engine, ['--mcp-scope', 'user', ...failArgs], envFor(homeFail))).code === 0, 'failing-add fixture installed')
  const failedPlain = await setup(engineB, failArgs, envFor(homeFail, { STUB_FAIL: 'claude:add' }))
  assert(failedPlain.code === 0 && byId(failedPlain.json)['claude:mcp'].result === 'failed' && failedPlain.json.warnings.some((warning) => warning.startsWith('claude:mcp') && warning.includes('failed')), `a failed implicit refresh is a warning, not an exit code: ${failedPlain.out}`)
  const failedExplicit = await setup(engineB, ['--mcp', ...failArgs], envFor(homeFail, { STUB_FAIL: 'claude:add' }))
  assert(failedExplicit.code === 1 && byId(failedExplicit.json)['claude:mcp'].result === 'failed', `an explicit --mcp keeps the failing exit: ${failedExplicit.out}`)

  const homeProject = freshHome('home-project-gone')
  const envProject = envFor(homeProject)
  const goneDir = path.join(temp, 'project-gone')
  fs.mkdirSync(goneDir)
  const goneArgs = ['--yes', '--harness', 'claude', '--name', 'pg', '--vault', brain, '--json']
  assert((await setup(engine, ['--mcp-scope', 'project', '--mcp-project', goneDir, ...goneArgs], envProject)).code === 0, 'project-gone fixture installed')
  fs.rmSync(goneDir, { recursive: true })
  const goneRun = await setup(engineB, goneArgs, envProject)
  assert(goneRun.code === 0 && goneRun.json.warnings.some((warning) => warning.startsWith('claude:mcp') && warning.includes('left as is')), `a recorded project that is gone warns and exits 0: ${goneRun.out}`)
  console.log('setup: ok')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
