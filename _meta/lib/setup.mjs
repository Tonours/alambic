import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const HARNESSES = ['claude', 'codex', 'pi', 'opencode', 'cursor', 'muse']
export const COMPONENTS = ['skill', 'mcp', 'shim', 'hook', 'harvest', 'schedule']
const BINARIES = { claude: 'claude', codex: 'codex', pi: 'pi', opencode: 'opencode', cursor: 'cursor-agent', muse: 'muse' }
const MCP_HARNESSES = ['claude', 'codex', 'opencode', 'cursor']
const HOOK_SCRIPT = '_meta/hooks/prompt-context.mjs'
const HOOK_MARKER = 'prompt-context.mjs'
const HARVEST_SCRIPT = '_meta/hooks/harvest-hook.mjs'
const DEFAULT_SCHEDULE = '05:15'
const SCHEDULE_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)$/
const SESSION_DIR_VARS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR', 'MUSE_HOME', 'OPENCODE_DATA_DIR']
const TEMPLATES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../harness')
export const USAGE = 'usage: alambic setup [--name <slug> [--vault <path>]] [--yes] [--dry-run] [--json] [--harness claude,codex,pi,opencode,cursor,muse|all|detected] [--mcp [--mcp-scope local|project|user] [--mcp-project <dir>]] [--prompt-hook] [--harvest-hook] [--schedule [HH:MM] [--nightly-clone]] [--no-skill] [--no-mcp] [--no-shim] | --status | --uninstall [--only-mcp [--harness claude,codex,opencode,cursor,muse]] [--yes]'
const MCP_SCOPES = ['local', 'project', 'user']
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}$/
const NAMED_MANIFEST = /^setup-([a-z0-9][a-z0-9-]{0,30})\.json$/
export const handleFor = (name) => (name ? `alambic-${name}` : 'alambic')

class Refusal extends Error {}
const failureReason = (error) => (error instanceof Refusal ? error.message : `${error.code || error.name}`)

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}
const fingerprint = (value) => sha256(canonical(value))
export function shq(value) { return `'${String(value).replace(/'/g, `'\\''`)}'` }

export function resolvePaths(env, name = null) {
  const home = env.HOME
  if (!home || !path.isAbsolute(home)) throw new Error('setup needs an absolute HOME')
  const abs = (value, fallback) => (value && path.isAbsolute(value) ? value : fallback)
  const xdgConfig = abs(env.XDG_CONFIG_HOME, path.join(home, '.config'))
  const xdgState = abs(env.XDG_STATE_HOME, path.join(home, '.local/state'))
  const xdgData = abs(env.XDG_DATA_HOME, path.join(home, '.local/share'))
  const customClaude = abs(env.CLAUDE_CONFIG_DIR, null)
  const claudeDir = customClaude || path.join(home, '.claude')
  return {
    home,
    claudeDir,
    claudeJson: customClaude ? path.join(customClaude, '.claude.json') : path.join(home, '.claude.json'),
    codexDir: abs(env.CODEX_HOME, path.join(home, '.codex')),
    piDir: abs(env.PI_CODING_AGENT_DIR, path.join(home, '.pi/agent')),
    opencodeDir: path.join(xdgConfig, 'opencode'),
    cursorDir: path.join(home, '.cursor'),
    museDir: abs(env.MUSE_HOME, path.join(xdgData, 'muse')),
    agentsSkills: path.join(home, '.agents/skills'),
    binDir: path.join(home, '.local/bin'),
    launchAgents: path.join(home, 'Library/LaunchAgents'),
    systemdUser: path.join(xdgConfig, 'systemd/user'),
    logs: path.join(home, 'Library/Logs'),
    xdgState,
    manifest: path.join(xdgState, 'alambic', name ? `setup-${name}.json` : 'setup.json'),
  }
}

export function findBinary(name, env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue
    const file = path.join(dir, name)
    try {
      fs.accessSync(file, fs.constants.X_OK)
      if (fs.statSync(file).isFile()) return file
    } catch {}
  }
  return null
}

export function detectHarnesses(env, paths = resolvePaths(env)) {
  const dirs = { claude: paths.claudeDir, codex: paths.codexDir, pi: paths.piDir, opencode: paths.opencodeDir, cursor: paths.cursorDir, muse: paths.museDir }
  return Object.fromEntries(HARNESSES.map((harness) => {
    const binary = findBinary(BINARIES[harness], env)
    return [harness, { detected: Boolean(binary || fs.existsSync(dirs[harness])), binary }]
  }))
}

export function parseSetupArgs(argv) {
  const options = { mode: 'install', yes: false, dryRun: false, json: false, harness: null, name: null, vault: null, mcpScope: null, mcpProject: null, onlyMcp: false, noMcp: false, schedule: DEFAULT_SCHEDULE, nightlyClone: false, components: { skill: true, mcp: false, shim: true, hook: false, harvest: false, schedule: false } }
  const rest = [...argv]
  while (rest.length) {
    const arg = rest.shift()
    if (arg === '--yes') options.yes = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--json') options.json = true
    else if (arg === '--prompt-hook') options.components.hook = true
    else if (arg === '--harvest-hook') options.components.harvest = true
    else if (arg === '--schedule' || arg.startsWith('--schedule=')) {
      options.components.schedule = true
      const value = arg === '--schedule' ? (/^\d/.test(rest[0] || '') ? rest.shift() : DEFAULT_SCHEDULE) : arg.slice('--schedule='.length)
      if (!SCHEDULE_PATTERN.test(value)) throw new Error(`--schedule expects HH:MM (24h)\n${USAGE}`)
      options.schedule = value
    }
    else if (arg === '--nightly-clone') options.nightlyClone = true
    else if (arg === '--no-skill') options.components.skill = false
    else if (arg === '--mcp') options.components.mcp = true
    else if (arg === '--no-mcp') {
      options.components.mcp = false
      options.noMcp = true
    }
    else if (arg === '--only-mcp') options.onlyMcp = true
    else if (arg === '--mcp-scope' || arg === '--mcp-project' || arg.startsWith('--mcp-scope=') || arg.startsWith('--mcp-project=')) {
      const flag = arg.split('=')[0]
      const value = arg.includes('=') ? arg.slice(flag.length + 1) : rest.shift()
      if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value\n${USAGE}`)
      options[flag === '--mcp-scope' ? 'mcpScope' : 'mcpProject'] = value
      options.components.mcp = true
    }
    else if (arg === '--no-shim') options.components.shim = false
    else if (arg === '--status') options.mode = 'status'
    else if (arg === '--uninstall') options.mode = 'uninstall'
    else if (arg === '--name' || arg === '--vault') {
      const value = rest.shift()
      if (!value) throw new Error(`${arg} needs a value\n${USAGE}`)
      options[arg.slice(2)] = value
    } else if (arg === '--harness' || arg.startsWith('--harness=')) {
      const value = arg === '--harness' ? rest.shift() : arg.slice('--harness='.length)
      if (!value) throw new Error(`--harness needs a value\n${USAGE}`)
      options.harness = value
    } else throw new Error(`unknown setup argument: ${arg}\n${USAGE}`)
  }
  if (options.nightlyClone && !options.components.schedule) throw new Error(`--nightly-clone needs --schedule (it only changes the scheduled nightly command)\n${USAGE}`)
  if (options.name !== null && !NAME_PATTERN.test(options.name)) throw new Error(`--name must match ${NAME_PATTERN.source}\n${USAGE}`)
  if (options.vault !== null && options.name === null) throw new Error(`--vault needs --name (one named setup per vault)\n${USAGE}`)
  if (options.name !== null && options.components.hook) throw new Error('--prompt-hook is single-owner and stays with the default setup; drop --name or --prompt-hook')
  if (options.mcpScope !== null && !MCP_SCOPES.includes(options.mcpScope)) throw new Error('--mcp-scope expects local, project, or user')
  if (argv.includes('--no-mcp') && (argv.includes('--mcp') || options.mcpScope !== null || options.mcpProject !== null)) throw new Error('--no-mcp cannot be combined with --mcp, --mcp-scope, or --mcp-project')
  if (options.onlyMcp && options.mode !== 'uninstall') throw new Error('--only-mcp needs --uninstall')
  if (options.mode === 'uninstall' && options.harness && !options.onlyMcp) throw new Error('--uninstall --harness needs --only-mcp; omit --harness to uninstall all components')
  if (options.mode !== 'install' && (options.mcpScope !== null || options.mcpProject !== null)) throw new Error('--mcp-scope and --mcp-project apply to installation only; status/uninstall use the journal')
  if (options.mcpProject !== null && options.mcpScope === 'user') throw new Error('--mcp-project cannot be combined with user scope')
  return options
}

export function selectHarnesses(spec, detection) {
  if (!spec || spec === 'detected') return HARNESSES.filter((harness) => detection[harness].detected)
  if (spec === 'all') return [...HARNESSES]
  const list = spec.split(',').map((item) => item.trim()).filter(Boolean)
  const unknown = list.filter((item) => !HARNESSES.includes(item))
  if (!list.length || unknown.length) throw new Error(`unknown harness: ${unknown.join(', ') || spec} (use ${HARNESSES.join(',')}, all, or detected)`)
  return HARNESSES.filter((harness) => list.includes(harness))
}

function realTarget(file) {
  let dir = path.dirname(file)
  const tail = [path.basename(file)]
  while (!fs.existsSync(dir)) {
    const parent = path.dirname(dir)
    if (parent === dir) break
    tail.unshift(path.basename(dir))
    dir = parent
  }
  return path.join(fs.realpathSync(dir), ...tail)
}

function readTarget(file) {
  let link
  try {
    link = fs.lstatSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, real: realTarget(file), hash: 'absent' }
    throw new Refusal(`cannot stat (${error.code})`)
  }
  let real
  try {
    real = fs.realpathSync(file)
  } catch {
    throw new Refusal('broken symlink')
  }
  const stat = fs.statSync(real)
  if (!stat.isFile()) throw new Refusal('not a regular file')
  const bytes = fs.readFileSync(real)
  return { exists: true, symlink: link.isSymbolicLink(), real, bytes, hash: sha256(bytes), mode: stat.mode & 0o7777 }
}

function parseStrictJson(bytes) {
  let value
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Refusal('not strict JSON (JSONC or unknown format)')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Refusal('JSON root is not an object')
  return value
}

function indentOf(bytes) {
  const match = /^[{[]\r?\n([ \t]+)\S/.exec(bytes.toString('utf8'))
  return match ? match[1] : 2
}

function walk(object, keys) {
  let node = object
  for (const key of keys) {
    if (node === undefined) return undefined
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Refusal(`${keys.join('.')} crosses a non-object`)
    node = node[key]
  }
  return node
}

function atomicWrite(real, data, mode) {
  fs.mkdirSync(path.dirname(real), { recursive: true })
  const temporary = path.join(path.dirname(real), `.${path.basename(real)}.alambic-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`)
  const fd = fs.openSync(temporary, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, data)
    fs.fchmodSync(fd, mode)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  try {
    fs.renameSync(temporary, real)
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    throw error
  }
}

function backupOnce(run, real) {
  if (run.backedUp.has(real)) return
  let file = `${real}.bak.${run.stamp}`
  for (let n = 1; ; n += 1) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600)
      try {
        fs.fchmodSync(fd, 0o600)
        fs.writeFileSync(fd, fs.readFileSync(real))
      } finally {
        fs.closeSync(fd)
      }
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      file = `${real}.bak.${run.stamp}.${n}`
    }
  }
  run.backedUp.add(real)
  run.backups.push(file)
}

export function readManifest(file) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(`setup manifest unreadable (${error.code})`)
  }
  try {
    const manifest = JSON.parse(raw)
    if (manifest?.version === 1 && Array.isArray(manifest.items)) return manifest
  } catch {}
  throw new Error(`setup manifest is corrupt: ${file}`)
}

function writeManifest(file, manifest) {
  if (!manifest.items.length) {
    fs.rmSync(file, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  atomicWrite(file, `${JSON.stringify({ ...manifest, updated_at: new Date().toISOString() }, null, 2)}\n`, 0o600)
}

function recordItem(run, action, preState) {
  const items = run.manifest.items.filter((item) => item.id !== action.id)
  const previous = run.manifest.items.find((item) => item.id === action.id)
  items.push({
    id: action.id,
    harnesses: action.harnesses,
    kind: action.kind,
    type: action.type,
    target: action.target,
    ...(action.entryPath ? { entryPath: action.entryPath, container: action.container } : {}),
    ...(action.launchd ? { launchd: action.launchd, schedule: action.schedule } : {}),
    ...(action.systemd ? { systemd: action.systemd, unit: action.unit, schedule: action.schedule } : {}),
    ...(action.clone ? { clone: true } : {}),
    ...(action.mcpScope ? { mcpScope: action.mcpScope, ...(action.mcpProject ? { mcpProject: action.mcpProject } : {}) } : {}),
    fingerprint: action.fingerprint,
    preState: previous && sameMcpLocation(previous, action) ? previous.preState : preState,
    installed_at: new Date().toISOString(),
  })
  run.manifest = { ...run.manifest, ...(run.context.name ? { name: run.context.name, engine: run.context.engine } : {}), vault: run.context.vault, node: run.context.node, items }
  writeManifest(run.context.paths.manifest, run.manifest)
}

function dropItem(run, id) {
  run.manifest = { ...run.manifest, items: run.manifest.items.filter((item) => item.id !== id) }
  writeManifest(run.context.paths.manifest, run.manifest)
}

function runCli(context, name, argv, { allowFail = false, cwd } = {}) {
  const binary = findBinary(name, context.env)
  if (!binary) throw new Refusal(`${name} not found on PATH`)
  const result = spawnSync(binary, argv, { cwd, env: context.env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] })
  if (!allowFail && result.status !== 0) throw new Refusal(`${name} ${argv.slice(0, 2).join(' ')} failed (exit ${result.status ?? result.signal})`)
  return result
}

function normalizeMcp(entry) {
  if (!entry || typeof entry !== 'object') return entry
  const env = entry.env && typeof entry.env === 'object' ? entry.env : {}
  return { command: entry.command, args: Array.isArray(entry.args) ? entry.args : [], env: Object.fromEntries(Object.entries(env).sort()) }
}

function sameMcpLocation(a, b) {
  return (a.mcpScope || 'user') === (b.mcpScope || 'user') && a.mcpProject === b.mcpProject
}

function requireMcpProject(project) {
  try {
    if (fs.statSync(project).isDirectory() && fs.realpathSync(project) === project) return
  } catch {}
  throw new Refusal('project unavailable; restore its directory before status/uninstall')
}

function resolveMcpProject(project, scope, env) {
  let real
  try {
    real = fs.realpathSync(path.resolve(project))
    if (!fs.statSync(real).isDirectory()) throw new Error('not a directory')
  } catch { throw new Error('--mcp-project must name an existing directory') }
  if (scope !== 'local') return real
  const git = findBinary('git', env)
  if (!git) return real
  const top = spawnSync(git, ['rev-parse', '--show-toplevel'], { cwd: real, env, encoding: 'utf8', timeout: 10_000 })
  if (top.error || top.signal) throw new Error('cannot resolve Claude project; git rev-parse failed')
  if (top.status !== 0) return real
  const list = spawnSync(git, ['worktree', 'list', '--porcelain', '-z'], { cwd: real, env, encoding: 'utf8', timeout: 10_000 })
  const primary = list.stdout?.split('\0')[0]
  if (list.status !== 0 || !primary?.startsWith('worktree ')) throw new Error('cannot resolve Claude project; check Git (2.36+) or use --mcp-scope project or user')
  return fs.realpathSync(primary.slice('worktree '.length))
}

function claudeMcpLocation(context, selection) {
  const recorded = context.manifest.items.find((item) => item.id === 'claude:mcp')
  const mcpScope = selection.mcpScope || recorded?.mcpScope || (recorded ? 'user' : 'local')
  if (mcpScope === 'user') {
    if (selection.mcpProject) throw new Error('--mcp-project cannot be combined with user scope')
    return { mcpScope }
  }
  const project = selection.mcpProject || recorded?.mcpProject || context.vault
  return { mcpScope, mcpProject: selection.mcpProject || !recorded?.mcpProject ? resolveMcpProject(project, mcpScope, context.env) : project }
}

function mcpAdapter(context, harness, item = {}) {
  if (harness === 'claude') {
    const scope = item.mcpScope || 'user'
    const project = item.mcpProject
    const file = scope === 'project' ? path.join(project, '.mcp.json') : context.paths.claudeJson
    const entryPath = scope === 'local' ? ['projects', project, 'mcpServers', context.handle] : ['mcpServers', context.handle]
    return {
      read() {
        if (scope !== 'user') requireMcpProject(project)
        const state = readTarget(file)
        if (!state.exists) return undefined
        const entry = walk(parseStrictJson(state.bytes), entryPath)
        return entry === undefined ? undefined : normalizeMcp(entry)
      },
      add(value) {
        const envArgs = Object.entries(value.env).flatMap(([key, item]) => ['-e', `${key}=${item}`])
        runCli(context, 'claude', ['mcp', 'add', '-s', scope, context.handle, ...envArgs, '--', value.command, ...value.args], { cwd: project })
      },
      remove() { runCli(context, 'claude', ['mcp', 'remove', '-s', scope, context.handle], { cwd: project }) },
    }
  }
  return {
    read() {
      const result = runCli(context, 'codex', ['mcp', 'get', context.handle, '--json'], { allowFail: true })
      if (result.status !== 0) {
        if (/No MCP server named/.test(result.stderr || '')) return undefined
        throw new Refusal(`codex mcp get failed (exit ${result.status ?? result.signal})`)
      }
      let parsed
      try {
        parsed = JSON.parse(result.stdout)
      } catch {
        throw new Refusal('codex mcp get returned non-JSON output')
      }
      const transport = parsed?.transport || parsed
      const custom = Object.fromEntries(['enabled_tools', 'disabled_tools', 'startup_timeout_sec', 'tool_timeout_sec'].filter((key) => parsed?.[key] != null).map((key) => [key, parsed[key]]))
      if (parsed?.enabled === false) custom.enabled = false
      if (transport?.cwd != null) custom.cwd = transport.cwd
      if (transport?.env_vars?.length) custom.env_vars = transport.env_vars
      const value = normalizeMcp(transport)
      return Object.keys(custom).length ? { ...value, custom } : value
    },
    add(value) {
      const envArgs = Object.entries(value.env).flatMap(([key, item]) => ['--env', `${key}=${item}`])
      runCli(context, 'codex', ['mcp', 'add', context.handle, ...envArgs, '--', value.command, ...value.args])
    },
    remove() { runCli(context, 'codex', ['mcp', 'remove', context.handle]) },
  }
}

function renderTemplate(relative, values) {
  let text = fs.readFileSync(path.join(TEMPLATES, relative), 'utf8')
  for (const [key, value] of Object.entries(values)) text = text.replaceAll(`{{${key}}}`, () => value)
  return text
}
const jsString = (value) => JSON.stringify(String(value)).slice(1, -1)
const xml = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const launchdLabel = (handle) => `dev.alambic.${handle}.nightly`
export const systemdUnit = (handle) => `${handle}-nightly`
const scheduler = (env) => (env.ALAMBIC_LAUNCHCTL ? 'launchd' : env.ALAMBIC_SYSTEMCTL ? 'systemd' : process.platform === 'linux' ? 'systemd' : 'launchd')

function unitQuote(value, { exec = false } = {}) {
  let text = String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/%/g, '%%')
  if (exec) text = text.replace(/\$/g, () => '$$')
  return `"${text}"`
}

const nightlyCommand = (context, clone) => `exec ${shq(context.node)} ${shq(path.join(context.engine, '_meta/alambic.mjs'))} nightly --push${clone ? ' --clone' : ''} --json`

function scheduleService(context, stateDir, clone) {
  const { vault, handle, env } = context
  const variables = { ALAMBIC_ROOT: vault, ALAMBIC_STATE_DIR: stateDir, PATH: env.PATH || '/usr/bin:/bin', ...Object.fromEntries(SESSION_DIR_VARS.filter((key) => env[key] && path.isAbsolute(env[key])).map((key) => [key, env[key]])) }
  const shell = path.isAbsolute(env.SHELL || '') ? env.SHELL : '/bin/sh'
  const command = nightlyCommand(context, clone)
  return [
    '[Unit]',
    `Description=${handle} nightly`,
    '',
    '[Service]',
    'Type=oneshot',
    ...Object.entries(variables).map(([key, value]) => `Environment=${unitQuote(`${key}=${value}`)}`),
    `ExecStart=${unitQuote(shell, { exec: true })} ${unitQuote('-lc', { exec: true })} ${unitQuote(command, { exec: true })}`,
    '',
  ].join('\n')
}

function scheduleTimer(context, schedule) {
  const [hour, minute] = schedule.split(':')
  return [
    '[Unit]',
    `Description=${context.handle} nightly timer`,
    '',
    '[Timer]',
    `OnCalendar=*-*-* ${hour.padStart(2, '0')}:${minute}:00`,
    'Persistent=true',
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
  ].join('\n')
}

function schedulePlist(context, schedule, stateDir, clone) {
  const { paths, vault, handle, env } = context
  const [hour, minute] = schedule.split(':').map(Number)
  const variables = { ALAMBIC_ROOT: vault, ALAMBIC_STATE_DIR: stateDir, PATH: env.PATH || '/usr/bin:/bin', ...Object.fromEntries(SESSION_DIR_VARS.filter((key) => env[key] && path.isAbsolute(env[key])).map((key) => [key, env[key]])) }
  const log = path.join(paths.logs, `${handle}.nightly.log`)
  const command = nightlyCommand(context, clone)
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${xml(launchdLabel(handle))}</string>`,
    `  <key>ProgramArguments</key><array><string>/bin/zsh</string><string>-lc</string><string>${xml(command)}</string></array>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...Object.entries(variables).map(([key, value]) => `    <key>${xml(key)}</key><string>${xml(value)}</string>`),
    '  </dict>',
    `  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>`,
    `  <key>StandardOutPath</key><string>${xml(log)}</string>`,
    `  <key>StandardErrorPath</key><string>${xml(log)}</string>`,
    '  <key>RunAtLoad</key><false/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

function launchctl(context, argv) {
  const binary = context.env.ALAMBIC_LAUNCHCTL || '/bin/launchctl'
  const result = spawnSync(binary, argv, { env: context.env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })
  return { ok: result.status === 0, status: result.status ?? result.signal }
}
const launchDomain = () => `gui/${process.getuid()}`

function systemctl(context, argv) {
  const binary = context.env.ALAMBIC_SYSTEMCTL || 'systemctl'
  const result = spawnSync(binary, ['--user', ...argv], { env: context.env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })
  return { ok: result.status === 0, status: result.status ?? result.signal }
}

function managerReachable(context) {
  context.managerReachable ??= systemctl(context, ['show', '--property=Version']).ok
  return context.managerReachable
}

function timerLoaded(context, unit) {
  return systemctl(context, ['is-enabled', unit]).ok && systemctl(context, ['is-active', unit]).ok
}

function lingerEnabled(context) {
  const binary = context.env.ALAMBIC_LOGINCTL || 'loginctl'
  const result = spawnSync(binary, ['show-user', String(process.getuid()), '--property=Linger', '--value'], { env: context.env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })
  return result.status === 0 && result.stdout.trim() === 'yes'
}
const LINGER_WARNING = 'systemd user timers stop at logout unless lingering is on; run: loginctl enable-linger'

function hookCommand(context, format) {
  return `${shq(context.node)} ${shq(path.join(context.vault, HOOK_SCRIPT))} --format ${format}`
}

/** A one-megabyte young generation keeps the server about 15% smaller after a session of tool calls, with equal latency. */
export const MCP_NODE_ARGS = ['--max-semi-space-size=1']

export function desiredItems(context, selection) {
  const { paths, vault, engine, node, name, handle } = context
  const { harnesses, components } = selection
  const items = []
  const server = path.join(engine, '_meta/mcp/server.mjs')
  const stateDir = name || !path.isAbsolute(context.env.ALAMBIC_STATE_DIR || '') ? path.join(paths.xdgState, handle) : path.resolve(context.env.ALAMBIC_STATE_DIR)
  const runtimeEnv = { ALAMBIC_ROOT: vault, ALAMBIC_STATE_DIR: stateDir }
  const envPrefix = name ? `${Object.entries(runtimeEnv).map(([key, value]) => `${key}=${shq(value)}`).join(' ')} ` : ''
  const mcpValue = { command: node, args: [...MCP_NODE_ARGS, server], env: runtimeEnv }
  if (components.skill) {
    const content = renderTemplate('skill/SKILL.md', { NAME: handle, LABEL: name ? `${name} vault` : 'alambic vault', VAULT: vault, CLI: `${envPrefix}${shq(path.join(engine, '_meta/alambic'))}`, VAULT_DOCS: path.join(vault, 'docs/inbox') + path.sep })
    if (harnesses.includes('claude')) items.push({ id: 'claude:skill', harnesses: ['claude'], kind: 'skill', type: 'file', target: path.join(paths.claudeDir, `skills/${handle}/SKILL.md`), content, mode: 0o644 })
    const shared = harnesses.filter((harness) => harness !== 'claude')
    if (shared.length) items.push({ id: 'agents:skill', harnesses: shared, kind: 'skill', type: 'file', target: path.join(paths.agentsSkills, `${handle}/SKILL.md`), content, mode: 0o644 })
  }
  if (components.mcp || selection.recordedMcpOnly) {
    for (const harness of harnesses.filter((item) => MCP_HARNESSES.includes(item))) {
      if (selection.recordedMcpOnly && !context.manifest.items.some((item) => item.id === `${harness}:mcp`)) continue
      if (harness === 'claude' || harness === 'codex') {
        const location = harness === 'claude' ? claudeMcpLocation(context, selection) : {}
        items.push({ id: `${harness}:mcp`, harnesses: [harness], kind: 'mcp', type: 'mcp-cli', target: `${harness} mcp (${location.mcpScope || 'user'}) ${handle}${location.mcpProject ? ` @ ${location.mcpProject}` : ''}`, ...location, value: normalizeMcp(mcpValue) })
      } else if (harness === 'opencode') {
        items.push({ id: 'opencode:mcp', harnesses: ['opencode'], kind: 'mcp', type: 'entry', container: 'object', target: path.join(paths.opencodeDir, 'opencode.json'), jsoncSibling: path.join(paths.opencodeDir, 'opencode.jsonc'), entryPath: ['mcp', handle], value: { type: 'local', command: [node, ...MCP_NODE_ARGS, server], environment: runtimeEnv, enabled: true }, base: { $schema: 'https://opencode.ai/config.json' } })
      } else {
        items.push({ id: 'cursor:mcp', harnesses: ['cursor'], kind: 'mcp', type: 'entry', container: 'object', target: path.join(paths.cursorDir, 'mcp.json'), entryPath: ['mcpServers', handle], value: mcpValue, base: {} })
      }
    }
  }
  if (components.shim) {
    const content = `#!/bin/sh\nexec ${name ? `env ${envPrefix}` : ''}${shq(node)} ${shq(path.join(engine, '_meta/alambic.mjs'))} "$@"\n`
    items.push({ id: 'cli:shim', harnesses: ['cli'], kind: 'shim', type: 'file', target: path.join(paths.binDir, handle), content, mode: 0o755 })
  }
  if (components.harvest && harnesses.includes('claude')) {
    const command = `${Object.entries({ ...runtimeEnv, ALAMBIC_STATE_DIR: stateDir }).map(([key, value]) => `${key}=${shq(value)}`).join(' ')} ${shq(node)} ${shq(path.join(engine, HARVEST_SCRIPT))}`
    items.push({ id: 'claude:harvest', harnesses: ['claude'], kind: 'harvest', type: 'entry', container: 'array', target: path.join(paths.claudeDir, 'settings.json'), entryPath: ['hooks', 'SessionEnd'], value: { hooks: [{ type: 'command', command, timeout: 10 }] }, base: {} })
  }
  if (components.schedule && scheduler(context.env) === 'systemd') {
    const schedule = selection.schedule || DEFAULT_SCHEDULE
    const unit = systemdUnit(handle)
    const clone = Boolean(selection.clone)
    const common = { harnesses: ['systemd'], kind: 'schedule', type: 'file', mode: 0o644, unit: `${unit}.timer`, schedule, ...(clone ? { clone } : {}) }
    items.push({ ...common, id: 'systemd:service', systemd: 'service', target: path.join(paths.systemdUser, `${unit}.service`), content: scheduleService(context, stateDir, clone) })
    items.push({ ...common, id: 'systemd:timer', systemd: 'timer', target: path.join(paths.systemdUser, `${unit}.timer`), content: scheduleTimer(context, schedule) })
  } else if (components.schedule) {
    const schedule = selection.schedule || DEFAULT_SCHEDULE
    const clone = Boolean(selection.clone)
    items.push({ id: 'launchd:schedule', harnesses: ['launchd'], kind: 'schedule', type: 'file', target: path.join(paths.launchAgents, `${launchdLabel(handle)}.plist`), content: schedulePlist(context, schedule, stateDir, clone), mode: 0o644, launchd: launchdLabel(handle), schedule, ...(clone ? { clone } : {}) })
  }
  if (components.hook) {
    const values = { NODE: jsString(node), HOOK: jsString(path.join(vault, HOOK_SCRIPT)) }
    for (const harness of harnesses) {
      if (harness === 'claude' || harness === 'codex') {
        const target = harness === 'claude' ? path.join(paths.claudeDir, 'settings.json') : path.join(paths.codexDir, 'hooks.json')
        items.push({ id: `${harness}:hook`, harnesses: [harness], kind: 'hook', type: 'entry', container: 'array', target, entryPath: ['hooks', 'UserPromptSubmit'], value: { hooks: [{ type: 'command', command: hookCommand(context, harness), timeout: 5 }] }, base: {} })
        if (harness === 'claude') items.push({ id: 'claude:session', harnesses: ['claude'], kind: 'hook', type: 'entry', container: 'array', target, entryPath: ['hooks', 'SessionStart'], value: { matcher: 'compact', hooks: [{ type: 'command', command: hookCommand(context, harness), timeout: 5 }] }, base: {} })
      } else if (harness === 'cursor') {
        items.push({ id: 'cursor:session', harnesses: ['cursor'], kind: 'hook', type: 'entry', container: 'array', target: path.join(paths.cursorDir, 'hooks.json'), entryPath: ['hooks', 'sessionStart'], value: { command: hookCommand(context, 'cursor'), timeout: 5 }, base: { version: 1 } })
      } else if (harness === 'pi') {
        items.push({ id: 'pi:hook', harnesses: ['pi'], kind: 'hook', type: 'file', target: path.join(paths.piDir, 'extensions/alambic-context.ts'), content: renderTemplate('pi/alambic-context.ts', values), mode: 0o644 })
      } else if (harness === 'opencode') {
        items.push({ id: 'opencode:hook', harnesses: ['opencode'], kind: 'hook', type: 'file', target: path.join(paths.opencodeDir, 'plugins/alambic-context.js'), content: renderTemplate('opencode/alambic-context.js', values), mode: 0o644 })
      }
    }
  }
  if (!components.mcp) for (const item of items) if (item.kind === 'mcp') item.implicit = true
  for (const item of items) item.fingerprint = item.type === 'file' ? sha256(item.content) : fingerprint(item.value)
  return items
}

const claimsHook = (entry) => JSON.stringify(entry ?? null).includes(HOOK_MARKER)
const classify = (found, item, recorded) => (found === item.fingerprint ? 'match' : found === recorded?.fingerprint ? 'owned' : 'foreign')

function inspect(context, item, recorded) {
  if (item.type === 'mcp-cli') {
    if (!findBinary(BINARIES[item.harnesses[0]], context.env)) throw new Refusal(`${BINARIES[item.harnesses[0]]} not found on PATH`)
    if (recorded && !sameMcpLocation(recorded, item)) throw new Refusal('MCP location changed; run setup --uninstall --only-mcp --harness claude with the same --name first, then reinstall')
    const current = mcpAdapter(context, item.harnesses[0], item).read()
    if (current === undefined) return { preimage: 'absent', state: 'absent' }
    const found = fingerprint(current)
    return { preimage: found, state: classify(found, item, recorded) }
  }
  if (item.launchd && process.platform !== 'darwin' && !context.env.ALAMBIC_LAUNCHCTL) throw new Refusal('LaunchAgent schedules need macOS')
  if (item.systemd && !managerReachable(context)) throw new Refusal('systemd user manager unreachable')
  const file = readTarget(item.target)
  if (item.type === 'file') {
    if (!file.exists) return { preimage: 'absent', state: 'absent', file }
    return { preimage: file.hash, file, state: classify(file.hash, item, recorded) }
  }
  if (!file.exists) {
    if (item.jsoncSibling && fs.existsSync(item.jsoncSibling)) throw new Refusal('config is JSONC (opencode.jsonc)')
    return { preimage: 'absent', state: 'absent', file }
  }
  const json = parseStrictJson(file.bytes)
  const node = walk(json, item.entryPath)
  if (node === undefined) return { preimage: file.hash, state: 'absent', file, json }
  if (item.container === 'object') {
    return { preimage: file.hash, file, json, state: classify(fingerprint(node), item, recorded) }
  }
  if (!Array.isArray(node)) throw new Refusal(`${item.entryPath.join('.')} is not an array`)
  const fingerprints = node.map(fingerprint)
  if (fingerprints.includes(item.fingerprint)) return { preimage: file.hash, file, json, state: 'match' }
  if (recorded && fingerprints.includes(recorded.fingerprint)) return { preimage: file.hash, file, json, state: 'owned' }
  if (item.kind === 'hook' && node.some(claimsHook)) return { preimage: file.hash, file, json, state: 'foreign', reason: 'another alambic hook entry exists' }
  return { preimage: file.hash, file, json, state: 'absent' }
}

function planItem(context, item, recorded) {
  const action = { ...item }
  try {
    const found = inspect(context, item, recorded)
    action.preimage = found.preimage
    action.status = { absent: 'create', match: 'unchanged', owned: 'update', foreign: 'collision' }[found.state]
    if (found.state === 'foreign') action.reason = found.reason || (recorded ? 'changed since setup wrote it' : 'exists and is not owned by setup')
    if (item.systemd === 'timer' && action.status === 'unchanged' && !timerLoaded(context, item.unit)) Object.assign(action, { status: 'update', reason: 'timer not loaded', matched: true })
    if (item.launchd && action.status === 'unchanged' && !launchctl(context, ['print', `${launchDomain()}/${item.launchd}`]).ok) Object.assign(action, { status: 'update', reason: 'LaunchAgent not loaded', matched: true })
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    action.status = 'refuse'
    action.reason = error.message
  }
  if (action.status === 'refuse' && item.type === 'entry') action.snippet = { file: item.target, key: item.entryPath.join('.'), value: item.value }
  return action
}

export function stableNode(node) {
  const cellar = node.match(/^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/)
  if (!cellar) return node
  const linked = path.join(cellar[1], 'opt', cellar[2], 'bin', 'node')
  try { return fs.realpathSync(linked) === fs.realpathSync(node) ? linked : node } catch { return node }
}

export function makeContext({ vault, env, node = stableNode(process.execPath), name = null, engine = vault }) {
  if (!path.isAbsolute(vault) || !path.isAbsolute(engine)) throw new Error('vault path must be absolute')
  try {
    fs.accessSync(node, fs.constants.X_OK)
  } catch {
    throw new Error(`node binary is not executable: ${node}`)
  }
  const paths = resolvePaths(env, name)
  return { vault, engine, env, node, name, handle: handleFor(name), paths, manifest: readManifest(paths.manifest) || { version: 1, items: [] } }
}

const RETIRED_ITEMS = new Set(['cursor:hook'])

export function planSetup(context, selection) {
  const recorded = new Map(context.manifest.items.map((item) => [item.id, item]))
  const actions = desiredItems(context, selection).map((item) => planItem(context, item, recorded.get(item.id)))
  for (const item of context.manifest.items) if (RETIRED_ITEMS.has(item.id)) actions.push({ ...item, status: 'retire' })
  const warnings = actions.filter((action) => action.implicit && ['collision', 'refuse'].includes(action.status)).map((action) => `${action.id}: ${action.status === 'refuse' ? 'refused' : 'collision'} (${action.reason}); recorded entry left as is`)
  if (selection.components.shim && !String(context.env.PATH || '').split(path.delimiter).includes(context.paths.binDir)) warnings.push(`${context.paths.binDir} is not on PATH; add it to use the \`${context.handle}\` command`)
  if (selection.components.hook && selection.harnesses.includes('codex')) {
    const codex = findBinary('codex', context.env)
    const features = codex ? spawnSync(codex, ['features', 'list'], { env: context.env, encoding: 'utf8', timeout: 30_000 }) : null
    if (features?.status === 0 && /^hooks\s+\S+\s+false\b/m.test(features.stdout)) warnings.push('codex hooks are disabled; enable with: codex features enable hooks')
    warnings.push('codex hook stays pending-trust until you approve it in codex /hooks')
  }
  if (selection.components.schedule && scheduler(context.env) === 'systemd' && !lingerEnabled(context)) warnings.push(LINGER_WARNING)
  const scheduleItem = actions.find((action) => action.kind === 'schedule' && recorded.has(action.id))
  const wasClone = Boolean(scheduleItem && recorded.get(scheduleItem.id).clone)
  if (scheduleItem && wasClone !== Boolean(scheduleItem.clone)) warnings.push(wasClone ? 'schedule switches from nightly --clone to nightly --push; pass --nightly-clone to keep clone mode' : 'schedule switches from nightly --push to nightly --clone')
  if (selection.components.harvest && !selection.harnesses.includes('claude')) warnings.push('the harvest hook is Claude-only; select the claude harness (Codex, Pi, Muse and Opencode sessions are picked up by nightly)')
  if (selection.components.mcp && selection.harnesses.includes('pi')) warnings.push('pi has no MCP support; pi gets the skill (and the hook when selected)')
  if (selection.components.mcp && selection.harnesses.includes('muse')) warnings.push('muse has no MCP support; muse gets the skill')
  return { vault: context.vault, node: context.node, selection, actions, warnings }
}

function applyAction(run, action) {
  const context = run.context
  const recorded = run.manifest.items.find((item) => item.id === action.id)
  const found = inspect(context, action, recorded)
  if (found.preimage !== action.preimage) return 'changed-during-setup'
  if (action.type === 'mcp-cli') {
    const adapter = mcpAdapter(context, action.harnesses[0], action)
    const previous = action.status === 'update' ? adapter.read() : null
    if (previous) adapter.remove()
    try {
      adapter.add(action.value)
    } catch (error) {
      if (previous) try { adapter.add(previous) } catch {}
      throw error
    }
    const after = adapter.read()
    if (!after || fingerprint(after) !== action.fingerprint) throw new Refusal('registered entry does not match after add')
    return 'applied'
  }
  const file = found.file
  if (file.exists) backupOnce(run, file.real)
  if (action.type === 'file') {
    atomicWrite(file.real, action.content, action.mode)
    if (action.launchd) loadAgent(context, action, file)
    else if (action.systemd === 'service') run.reload = true
    else if (action.systemd === 'timer') loadTimer(run, action, file)
    return 'applied'
  }
  const json = found.json || structuredClone(action.base)
  let parent = json
  for (const key of action.entryPath.slice(0, -1)) {
    if (parent[key] === undefined) parent[key] = {}
    parent = parent[key]
  }
  const key = action.entryPath.at(-1)
  if (action.container === 'object') parent[key] = action.value
  else {
    const list = Array.isArray(parent[key]) ? parent[key] : []
    const index = recorded ? list.findIndex((entry) => fingerprint(entry) === recorded.fingerprint) : -1
    if (index >= 0) list[index] = action.value
    else list.push(action.value)
    parent[key] = list
  }
  const indent = file.exists ? indentOf(file.bytes) : 2
  atomicWrite(file.real, `${JSON.stringify(json, null, indent)}\n`, file.exists ? file.mode : 0o600)
  return 'applied'
}

function loadAgent(context, action, previous) {
  fs.mkdirSync(context.paths.logs, { recursive: true })
  launchctl(context, ['bootout', `${launchDomain()}/${action.launchd}`])
  launchctl(context, ['enable', `${launchDomain()}/${action.launchd}`])
  const loaded = launchctl(context, ['bootstrap', launchDomain(), previous.real])
  if (loaded.ok) return
  if (!previous.exists) {
    fs.rmSync(previous.real, { force: true })
    throw new Refusal(`launchctl bootstrap failed (exit ${loaded.status}); LaunchAgent not installed`)
  }
  atomicWrite(previous.real, previous.bytes, previous.mode)
  const restored = launchctl(context, ['bootstrap', launchDomain(), previous.real])
  throw new Refusal(`launchctl bootstrap failed (exit ${loaded.status}); ${restored.ok ? 'previous LaunchAgent restored' : 'previous plist restored but not loaded'}`)
}

function loadTimer(run, action, previous) {
  const context = run.context
  const failure = (step, status) => {
    if (!previous.exists) {
      systemctl(context, ['disable', '--now', action.unit])
      fs.rmSync(previous.real, { force: true })
    } else atomicWrite(previous.real, previous.bytes, previous.mode)
    run.reload = true
    systemctl(context, ['daemon-reload'])
    if (previous.exists) systemctl(context, ['enable', '--now', action.unit])
    return new Refusal(`systemctl ${step} failed (exit ${status}); ${previous.exists ? 'previous timer restored' : 'timer not installed'}`)
  }
  const reloaded = systemctl(context, ['daemon-reload'])
  if (!reloaded.ok) throw failure('daemon-reload', reloaded.status)
  run.reload = false
  const enabled = systemctl(context, ['enable', '--now', action.unit])
  if (!enabled.ok) throw failure('enable', enabled.status)
  if (previous.exists) {
    const restarted = systemctl(context, ['restart', action.unit])
    if (!restarted.ok) throw failure('restart', restarted.status)
  }
}

function newRun(context) {
  return { reload: false, context, manifest: context.manifest, stamp: new Date().toISOString().replace(/[:.]/g, '-'), backedUp: new Set(), backups: [] }
}

export function applySetup(context, plan) {
  const run = newRun(context)
  for (const action of plan.actions) {
    if (action.status === 'collision' || action.status === 'refuse') {
      action.result = 'skipped'
      continue
    }
    if (action.status === 'retire') {
      const recorded = run.manifest.items.find((item) => item.id === action.id)
      try {
        Object.assign(action, recorded ? removeAction(run, recorded) : { result: 'already-absent' })
      } catch (error) {
        action.result = 'failed'
        action.reason = failureReason(error)
      }
      continue
    }
    if (action.systemd === 'timer' && ['skipped', 'failed'].includes(plan.actions.find((other) => other.id === 'systemd:service')?.result)) {
      action.result = 'skipped'
      action.reason = 'the service unit was not written'
      continue
    }
    const known = run.manifest.items.some((item) => item.id === action.id)
    const preState = action.status === 'create' ? 'absent' : (action.status === 'unchanged' || action.matched) && !known ? 'preexisting' : 'existing-owned'
    const journaled = run.manifest.items.some((item) => item.id === action.id && item.fingerprint === action.fingerprint)
    try {
      action.result = action.status === 'unchanged' ? 'unchanged' : applyAction(run, action)
      if (action.result === 'applied' || (action.result === 'unchanged' && !journaled)) recordItem(run, action, preState)
      if (action.result === 'applied' && action.type !== 'mcp-cli') {
        const written = readTarget(action.target).hash
        for (const next of plan.actions) if (next !== action && next.target === action.target && next.preimage === action.preimage) next.preimage = written
      }
    } catch (error) {
      action.result = 'failed'
      action.reason = failureReason(error)
    }
  }
  if (run.reload) systemctl(context, ['daemon-reload'])
  context.manifest = run.manifest
  return { ...plan, applied: true, backups: run.backups }
}

function codexTrusted(context, recorded) {
  try {
    const target = readTarget(recorded.target)
    if (!target.exists) return false
    const list = walk(parseStrictJson(target.bytes), recorded.entryPath) || []
    const index = list.findIndex((entry) => fingerprint(entry) === recorded.fingerprint)
    const toml = fs.readFileSync(path.join(context.paths.codexDir, 'config.toml'), 'utf8')
    for (const match of toml.matchAll(/^\[hooks\.state\."(.+):user_prompt_submit:(\d+):0"\]\s*\n\s*trusted_hash\s*=/gm)) {
      let real = match[1]
      try { real = fs.realpathSync(match[1]) } catch {}
      if (real === target.real && Number(match[2]) === index) return true
    }
  } catch {}
  return false
}

function itemState(context, recorded) {
  try {
    const found = inspect(context, recorded, null)
    if (found.state === 'match') {
      if (recorded.id === 'codex:hook' && !codexTrusted(context, recorded)) return { state: 'pending-trust', found }
      if (recorded.launchd && !launchctl(context, ['print', `${launchDomain()}/${recorded.launchd}`]).ok) return { state: 'not-loaded', found }
      if (recorded.systemd === 'timer' && !timerLoaded(context, recorded.unit)) return { state: 'not-loaded', found }
      return { state: 'installed', found }
    }
    if (found.state === 'absent') return { state: 'missing', found }
    return { state: 'drifted', found }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    return { state: 'drifted', reason: error.message }
  }
}

export function setupStatus(context, selection = null) {
  const recorded = context.manifest.items
  const items = recorded.map((entry) => {
    const { state, reason } = itemState(context, entry)
    return { id: entry.id, kind: entry.kind, target: entry.target, ...(entry.entryPath ? { entryPath: entry.entryPath } : {}), ...(entry.clone ? { clone: true } : {}), state, ...(reason ? { reason } : {}) }
  })
  const wanted = selection ? {
    ...selection,
    recordedMcpOnly: !selection.components.mcp,
    components: Object.fromEntries(COMPONENTS.map((component) => [component, selection.components[component] || recorded.some((item) => item.kind === component && item.harnesses.some((harness) => selection.harnesses.includes(harness)))])),
  } : {
    harnesses: HARNESSES.filter((harness) => recorded.some((item) => item.harnesses.includes(harness))),
    recordedMcpOnly: true,
    components: Object.fromEntries(COMPONENTS.map((component) => [component, recorded.some((item) => item.kind === component)])),
    schedule: recorded.find((item) => item.launchd || item.systemd)?.schedule,
    clone: recorded.some((item) => (item.launchd || item.systemd) && item.clone),
  }
  for (const item of desiredItems(context, wanted)) {
    const known = items.find((entry) => entry.id === item.id)
    if (known) {
      if (['installed', 'pending-trust', 'not-loaded'].includes(known.state) && recorded.find((entry) => entry.id === item.id).fingerprint !== item.fingerprint) known.state = 'outdated'
      continue
    }
    if (!selection) continue
    const action = planItem(context, item, null)
    if (action.status === 'collision' || action.status === 'refuse') items.push({ id: item.id, kind: item.kind, target: item.target, state: 'collision', reason: action.reason })
  }
  const manifestVault = context.manifest.vault
  const warnings = recorded.some((item) => item.systemd === 'timer') && !lingerEnabled(context) ? [LINGER_WARNING] : []
  return {
    installed: context.manifest.items.length > 0,
    ...(warnings.length ? { warnings } : {}),
    manifest: context.paths.manifest,
    ...(manifestVault && manifestVault !== context.vault ? { otherVault: manifestVault } : {}),
    items,
  }
}

function samePath(a, b) {
  const real = (value) => {
    try {
      return fs.realpathSync(value)
    } catch {
      return path.resolve(value)
    }
  }
  return Boolean(a && b) && real(a) === real(b)
}

function namedManifestsFor(vault, env) {
  const dir = path.dirname(resolvePaths(env).manifest)
  let files
  try {
    files = fs.readdirSync(dir)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const found = []
  for (const name of files.map((file) => NAMED_MANIFEST.exec(file)?.[1]).filter(Boolean).sort()) {
    try {
      const manifest = readManifest(resolvePaths(env, name).manifest)
      if (manifest && samePath(manifest.vault, vault)) found.push({ name, manifest })
    } catch (error) {
      found.push({ name, error })
    }
  }
  return found
}

/**
 * Install time (ms since epoch) of the earliest schedule recorded for this vault, or null when none is.
 * Reads manifests only; it never asks the scheduler. Without a recorded install time the manifest file's mtime stands in.
 */
export function scheduleRecorded(vault, env = process.env) {
  try {
    const baseFile = resolvePaths(env).manifest
    const base = readManifest(baseFile)
    const found = [...(base && samePath(base.vault, vault) ? [{ manifest: base, file: baseFile }] : []), ...namedManifestsFor(vault, env).filter((entry) => entry.manifest).map((entry) => ({ manifest: entry.manifest, file: resolvePaths(env, entry.name).manifest }))]
    const times = found.flatMap(({ manifest, file }) => {
      const item = manifest.items.find((entry) => entry.kind === 'schedule')
      if (!item) return []
      const recorded = Date.parse(item.installed_at || manifest.installed_at)
      return [Number.isFinite(recorded) ? recorded : fs.statSync(file).mtimeMs]
    })
    return times.length ? Math.min(...times) : null
  } catch {
    return null
  }
}

function doctorOne(build, handle = null) {
  try {
    const context = build()
    const status = setupStatus(context)
    const prefix = context.name ? `${context.handle}: ` : ''
    const warnings = status.items.filter((item) => item.state !== 'installed').map((item) => `${prefix}${item.id}: ${item.state}${item.reason ? ` (${item.reason})` : ''}`)
    if (status.otherVault) warnings.unshift(`${prefix}manifest points to another vault: ${status.otherVault}`)
    return { warnings: [...warnings, ...(status.warnings || []).map((warning) => `${prefix}${warning}`)], items: status.items }
  } catch (error) {
    return { warnings: [`${handle ? `${handle}: ` : ''}setup check failed: ${error.message}`], items: [] }
  }
}

export function doctorSetup(vault, env = process.env) {
  let base
  let named
  try {
    base = makeContext({ vault, env })
    named = namedManifestsFor(vault, env)
  } catch (error) {
    return { installed: false, warnings: [`setup check failed: ${error.message}`] }
  }
  const reports = []
  if (base.manifest.items.length && (samePath(base.manifest.vault, vault) || !named.length)) reports.push(doctorOne(() => base))
  for (const { name, manifest, error } of named) {
    if (manifest && !manifest.items.length) continue
    reports.push(doctorOne(() => {
      if (error) throw error
      return makeContext({ vault: manifest.vault, env, name, engine: manifest.engine || vault, node: manifest.node || process.execPath })
    }, handleFor(name)))
  }
  if (!reports.length) return { installed: false, warnings: [] }
  return { installed: true, warnings: reports.flatMap((report) => report.warnings), items: reports.flatMap((report) => report.items) }
}

function removeAction(run, recorded) {
  const context = run.context
  const { state, found, reason } = itemState(context, recorded)
  let note = null
  const unload = () => {
    if (recorded.systemd !== 'timer') return !recorded.launchd || launchctl(context, ['bootout', `${launchDomain()}/${recorded.launchd}`]).ok || !launchctl(context, ['print', `${launchDomain()}/${recorded.launchd}`]).ok
    const stopped = systemctl(context, ['disable', '--now', recorded.unit]).ok || !systemctl(context, ['is-enabled', recorded.unit]).ok
    if (stopped && !systemctl(context, ['clean', '--what=state', recorded.unit]).ok) note = 'timer stamp not cleaned'
    return stopped
  }
  const unloadFailure = recorded.systemd ? 'systemctl disable failed' : 'launchctl bootout failed'
  if (state === 'missing') {
    if (!unload()) return { result: 'kept', reason: unloadFailure }
    dropItem(run, recorded.id)
    return { result: 'already-absent', ...(note ? { reason: note } : {}) }
  }
  if (state === 'drifted') return { result: 'kept', reason: reason || 'changed since setup wrote it' }
  if (recorded.preState === 'preexisting') {
    dropItem(run, recorded.id)
    return { result: 'left', reason: 'existed before setup' }
  }
  if (recorded.type === 'file' && fs.lstatSync(recorded.target).isSymbolicLink()) return { result: 'kept', reason: 'now a symlink' }
  if (recorded.type === 'mcp-cli') {
    mcpAdapter(context, recorded.harnesses[0], recorded).remove()
  } else if (recorded.type === 'file') {
    if (readTarget(recorded.target).hash !== found.preimage) return { result: 'changed-during-setup' }
    if (!unload()) return { result: 'kept', reason: unloadFailure }
    fs.rmSync(found.file.real)
    if (recorded.systemd) run.reload = true
    const dir = path.dirname(found.file.real)
    if (recorded.kind === 'skill' && path.basename(dir) === context.handle && !fs.readdirSync(dir).length) fs.rmdirSync(dir)
  } else {
    const current = readTarget(recorded.target)
    if (current.hash !== found.preimage) return { result: 'changed-during-setup' }
    backupOnce(run, current.real)
    const json = parseStrictJson(current.bytes)
    const parents = [json]
    for (const key of recorded.entryPath.slice(0, -1)) parents.push(parents.at(-1)[key])
    const key = recorded.entryPath.at(-1)
    const parent = parents.at(-1)
    if (Array.isArray(parent[key])) {
      parent[key] = parent[key].filter((entry) => fingerprint(entry) !== recorded.fingerprint)
      if (!parent[key].length) delete parent[key]
    } else delete parent[key]
    for (let depth = recorded.entryPath.length - 1; depth >= 1; depth -= 1) {
      const holder = parents[depth - 1]
      const name = recorded.entryPath[depth - 1]
      if (Object.keys(holder[name]).length) break
      delete holder[name]
    }
    atomicWrite(current.real, `${JSON.stringify(json, null, indentOf(current.bytes))}\n`, current.mode)
  }
  dropItem(run, recorded.id)
  return { result: 'removed', ...(note ? { reason: note } : {}) }
}

export function uninstallSetup(context, { dryRun = false, onlyMcp = false, harnesses = null } = {}) {
  const run = newRun(context)
  const results = []
  for (const recorded of [...context.manifest.items].reverse()) {
    if (onlyMcp && (recorded.kind !== 'mcp' || (harnesses && !recorded.harnesses.some((harness) => harnesses.includes(harness))))) continue
    const base = { id: recorded.id, kind: recorded.kind, target: recorded.target, ...(recorded.entryPath ? { entryPath: recorded.entryPath } : {}) }
    const timer = recorded.systemd === 'service' ? results.find((entry) => entry.id === 'systemd:timer') : null
    if (timer && recorded.preState !== 'preexisting' && ['would-leave', 'left'].includes(timer.result)) {
      results.push({ ...base, result: 'kept', reason: 'timer was adopted' })
      continue
    }
    if (dryRun) {
      const { state } = itemState(context, recorded)
      const leave = recorded.preState === 'preexisting' && state !== 'missing' && state !== 'drifted'
      results.push({ ...base, result: leave ? 'would-leave' : { installed: 'would-remove', 'pending-trust': 'would-remove', 'not-loaded': 'would-remove', missing: 'already-absent', drifted: 'kept' }[state] })
      continue
    }
    if (recorded.systemd === 'service' && results.some((entry) => entry.id === 'systemd:timer' && ['kept', 'failed', 'changed-during-setup'].includes(entry.result))) {
      results.push({ ...base, result: 'kept', reason: 'the timer is still installed' })
      continue
    }
    try {
      results.push({ ...base, ...removeAction(run, recorded) })
    } catch (error) {
      results.push({ ...base, result: 'failed', reason: failureReason(error) })
    }
  }
  if (run.reload) systemctl(context, ['daemon-reload'])
  context.manifest = run.manifest
  return { dryRun, items: results, backups: run.backups }
}

const where = (item) => `${item.target}${item.entryPath ? ` #${item.entryPath.join('.')}` : ''}${item.reason ? ` (${item.reason})` : ''}`

function actionLine(action) {
  const status = action.result && action.result !== action.status ? `${action.status} -> ${action.result}` : action.status
  return `  ${status.padEnd(12)} ${action.harnesses.join(',').padEnd(18)} ${action.kind.padEnd(6)} ${where(action)}`
}

const publicAction = ({ content, value, base, jsoncSibling, fingerprint: _fp, preimage, mode, container, ...rest }) => rest

function pickerRows(detection, options, handle) {
  return [
    ...HARNESSES.map((harness) => ({ id: harness, group: 'Harnesses', label: harness, hint: detection[harness].detected ? 'detected' : 'not found', checked: options.harness ? selectHarnesses(options.harness, detection).includes(harness) : detection[harness].detected })),
    { id: 'skill', group: 'Components', label: 'skill', hint: `${handle} skill in each harness`, checked: options.components.skill },
    { id: 'mcp', group: 'Components', label: 'MCP server', hint: 'opt-in: launches a server per session (not pi or muse)', checked: options.components.mcp },
    { id: 'shim', group: 'Components', label: 'CLI shim', hint: `~/.local/bin/${handle}`, checked: options.components.shim },
    ...(options.name ? [] : [{ id: 'hook', group: 'Components', label: 'per-prompt context', hint: 'opt-in: inject matching vault notes on every prompt', checked: options.components.hook }]),
    { id: 'harvest', group: 'Components', label: 'session harvest hook', hint: 'opt-in: Claude SessionEnd queues the ended transcript', checked: options.components.harvest },
    ...(process.platform === 'darwin' || process.platform === 'linux' ? [{ id: 'schedule', group: 'Components', label: process.platform === 'darwin' ? 'nightly LaunchAgent' : 'nightly systemd timer', hint: `opt-in: nightly --push daily at ${options.schedule}`, checked: options.components.schedule }] : []),
  ]
}

function resolveVault(engine, options, env) {
  if (!options.name) return engine
  if (options.vault === null) return readManifest(resolvePaths(env, options.name).manifest)?.vault || engine
  let vault
  try {
    vault = fs.realpathSync(path.resolve(options.vault))
  } catch {
    throw new Error(`--vault ${options.vault}: not found`)
  }
  if (!fs.statSync(vault).isDirectory() || !fs.existsSync(path.join(vault, 'kb'))) throw new Error(`--vault ${options.vault}: not an alambic vault (no kb/)`)
  return vault
}

export async function runSetup({ vault, args, env = process.env, stdin = process.stdin, stdout = process.stdout, node = stableNode(process.execPath) }) {
  const options = parseSetupArgs(args)
  const context = makeContext({ vault: resolveVault(vault, options, env), engine: vault, env, node, name: options.name })
  const print = (value) => stdout.write(options.json ? `${JSON.stringify(value, null, 2)}\n` : `${value}\n`)
  const tty = Boolean(stdin.isTTY && stdout.isTTY)
  const detection = detectHarnesses(env, context.paths)
  if (options.mcpProject !== null) options.mcpProject = resolveMcpProject(options.mcpProject, 'project', env)

  if (options.mode === 'status') {
    const status = setupStatus(context, options.harness || !context.manifest.items.length ? { harnesses: selectHarnesses(options.harness, detection), components: options.components } : null)
    if (options.json) print(status)
    else {
      const lines = [`${context.handle} setup status: ${status.installed ? 'installed' : 'not installed'}`, `manifest: ${status.manifest}`]
      if (status.otherVault) lines.push(`warning: manifest points to another vault: ${status.otherVault}`)
      for (const item of status.items) lines.push(`  ${item.state.padEnd(13)} ${item.id.padEnd(14)} ${where(item)}${item.clone ? ' [nightly --clone]' : ''}`)
      for (const warning of status.warnings || []) lines.push(`warning: ${warning}`)
      print(lines.join('\n'))
    }
    return status.items.some((item) => item.state !== 'installed') || status.otherVault ? 1 : 0
  }

  if (options.mode === 'uninstall') {
    const dryRun = options.dryRun || !options.yes
    const report = uninstallSetup(context, { dryRun, onlyMcp: options.onlyMcp, harnesses: options.harness ? selectHarnesses(options.harness, detection) : null })
    if (options.json) print(report)
    else {
      const lines = [`${context.handle} setup uninstall${dryRun ? ' (dry-run; add --yes to apply)' : ''}: ${report.items.length} item(s)`]
      for (const item of report.items) lines.push(`  ${item.result.padEnd(15)} ${item.id.padEnd(14)} ${where(item)}`)
      print(lines.join('\n'))
    }
    return report.items.some((item) => ['kept', 'failed', 'changed-during-setup'].includes(item.result)) ? 1 : 0
  }

  let selection = { harnesses: selectHarnesses(options.harness, detection), components: { ...options.components }, schedule: options.schedule, clone: options.nightlyClone, mcpScope: options.mcpScope, mcpProject: options.mcpProject, recordedMcpOnly: !options.components.mcp && !options.noMcp }
  const interactive = tty && !options.yes && !options.dryRun && !options.json
  if (interactive) {
    const { runPicker } = await import('./checkbox.mjs')
    const rows = await runPicker(pickerRows(detection, options, context.handle), { input: stdin, output: stdout, title: `${context.handle} setup: ${context.vault}` })
    if (!rows) {
      print(`${context.handle} setup: aborted, nothing written`)
      return 130
    }
    const checked = new Set(rows.filter((row) => row.checked).map((row) => row.id))
    selection = { harnesses: HARNESSES.filter((harness) => checked.has(harness)), components: Object.fromEntries(COMPONENTS.map((component) => [component, checked.has(component)])), schedule: options.schedule, clone: options.nightlyClone, mcpScope: options.mcpScope, mcpProject: options.mcpProject }
  }
  if ((options.mcpScope || options.mcpProject) && (!selection.harnesses.includes('claude') || !selection.components.mcp)) throw new Error('--mcp-scope and --mcp-project need the Claude MCP component selected')
  const dryRun = options.dryRun || (!interactive && !options.yes)
  const plan = planSetup(context, selection)
  if (selection.recordedMcpOnly && !options.harness) {
    for (const item of context.manifest.items) if (item.kind === 'mcp' && !item.harnesses.some((harness) => selection.harnesses.includes(harness))) plan.warnings.push(`${item.id}: harness not detected; recorded MCP entry not refreshed (pass --harness ${item.harnesses.join(',')} to include it)`)
  }
  const report = dryRun ? plan : applySetup(context, plan)
  if (!dryRun) for (const action of report.actions) if (action.implicit && ['failed', 'changed-during-setup'].includes(action.result)) report.warnings.push(`${action.id}: ${action.result}${action.reason ? ` (${action.reason})` : ''}; recorded entry left as is`)
  if (options.json) print({ mode: dryRun ? 'dry-run' : 'apply', vault: context.vault, ...(context.name ? { name: context.name, engine: context.engine } : {}), node: context.node, selection, warnings: report.warnings, actions: report.actions.map(publicAction), ...(report.backups ? { backups: report.backups } : {}) })
  else {
    const lines = [`${context.handle} setup: ${dryRun ? 'dry-run' : 'applied'}`, `vault: ${context.vault}`, ...(context.name ? [`engine: ${context.engine}`] : []), `node: ${context.node}`, `harnesses: ${selection.harnesses.join(', ') || 'none'}`]
    if (!report.actions.length) lines.push('  nothing selected')
    lines.push(...report.actions.map(actionLine))
    for (const action of report.actions.filter((item) => item.snippet)) lines.push(`  add manually to ${action.snippet.file} at ${action.snippet.key}:`, `    ${JSON.stringify(action.snippet.value)}`)
    for (const warning of report.warnings) lines.push(`warning: ${warning}`)
    if (report.backups?.length) lines.push(`backups: ${report.backups.join(', ')}`)
    if (dryRun && !options.dryRun) lines.push(tty ? 'next: rerun with --yes to apply' : 'not a TTY: dry-run only; rerun with --yes to apply')
    print(lines.join('\n'))
  }
  const bad = report.actions.some((action) => !action.implicit && (['collision', 'refuse'].includes(action.status) || ['failed', 'changed-during-setup'].includes(action.result)))
  return bad ? 1 : 0
}
