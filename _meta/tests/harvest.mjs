#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { judgeFreeformNote } from '../lib/promotion-judge.mjs'
import { isPortableSourceScheme, scanUnsafe } from '../lib/vault.mjs'

const root = path.resolve(process.argv[2] || '.')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'alambic-harvest-'))
const vault = path.join(temp, 'vault')
const home = path.join(temp, 'home')
const state = path.join(temp, 'state')
const env = { ...process.env, HOME: home, ALAMBIC_ROOT: vault, ALAMBIC_STATE_DIR: state, TYPESAFE_API_KEY: '', CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', PI_CODING_AGENT_DIR: '', ALAMBIC_HARVEST_DISTILLER: '' }
const cli = (argv, extra = {}) => spawnSync(process.execPath, [path.join(root, '_meta/alambic.mjs'), ...argv], { encoding: 'utf8', env: { ...env, ...extra } })
const json = (result) => { assert.equal(result.status, 0, result.stderr || result.stdout); return JSON.parse(result.stdout) }
const failedJson = (result) => { assert.equal(result.status, 1, result.stderr || result.stdout); return JSON.parse(result.stdout) }
const listQueue = () => { try { return fs.readdirSync(path.join(state, 'harvest/queue')).map((name) => ({ name, entry: JSON.parse(fs.readFileSync(path.join(state, 'harvest/queue', name), 'utf8')) })) } catch { return [] } }
const old = (file) => { const past = new Date(Date.now() - 60 * 60 * 1000); fs.utimesSync(file, past, past) }
const rich = 'We decided to keep the cursor in state because the root cause was _meta/lib/vault.mjs:42 and _meta/alambic.mjs:10. The fix passes and validated green. Decision: convention is lowercase tags.'
const richer = `${rich} Also _meta/lib/harvest.mjs:5 and _meta/lib/sidekick.mjs:9 confirm it.`
const secret = `token sk-${'a'.repeat(30)} leaked`

try {
  fs.mkdirSync(path.join(vault, 'kb'), { recursive: true })
  fs.mkdirSync(path.join(vault, 'ref'), { recursive: true })
  fs.mkdirSync(path.join(vault, '_meta/prompts'), { recursive: true })
  fs.copyFileSync(path.join(root, '_meta/prompts/harvest-distill.md'), path.join(vault, '_meta/prompts/harvest-distill.md'))
  fs.writeFileSync(path.join(vault, 'kb/_index.md'), '---\ntype: reference\nstatus: verified\nupdated: 2026-01-01\ntags:\n  - index\n---\n\n# Index\n')

  const claudeDir = path.join(home, '.claude/projects/-work-repo')
  fs.mkdirSync(claudeDir, { recursive: true })
  const claudeFile = path.join(claudeDir, 'c1.jsonl')
  fs.writeFileSync(claudeFile, [
    { type: 'user', sessionId: 'claude-s1', cwd: '/work/repo', message: { role: 'user', content: 'Why does the lexical cache break? fix it please' } },
    { type: 'user', isMeta: true, sessionId: 'claude-s1', message: { role: 'user', content: 'META SHOULD NOT APPEAR' } },
    { type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: rich }, { type: 'tool_use', name: 'Bash', input: { command: 'TOOL SHOULD NOT APPEAR' } }] } },
    { type: 'assistant', isSidechain: true, sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: 'SIDECHAIN SHOULD NOT APPEAR' }] } },
    { type: 'user', sessionId: 'claude-s1', message: { role: 'user', content: [{ type: 'tool_result', content: 'TOOL RESULT SHOULD NOT APPEAR' }] } },
    { type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: secret }] } },
    { type: 'user', sessionId: 'claude-s1', message: { role: 'user', content: 'ok decided, thanks, that fix works now' } },
  ].map((line) => JSON.stringify(line)).join('\n'))
  old(claudeFile)

  const codexDir = path.join(home, '.codex/sessions/2026/09/23')
  fs.mkdirSync(codexDir, { recursive: true })
  const codexFile = path.join(codexDir, 'rollout-x.jsonl')
  fs.writeFileSync(codexFile, [
    { type: 'session_meta', payload: { session_id: 'codex-s1', cwd: '/work/repo' } },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'DEVELOPER SHOULD NOT APPEAR' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>INJECTED SHOULD NOT APPEAR</environment_context>' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'decide the retry rule and fix the flaky test' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: rich }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'validated, green' }] } },
  ].map((line) => JSON.stringify(line)).join('\n'))
  old(codexFile)

  const piDir = path.join(home, '.pi/agent/sessions/--work-repo--')
  fs.mkdirSync(piDir, { recursive: true })
  const piFile = path.join(piDir, '2026_p1.jsonl')
  fs.writeFileSync(piFile, [
    { type: 'session', id: 'pi-s1', cwd: '/work/repo' },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] } },
  ].map((line) => JSON.stringify(line)).join('\n'))
  old(piFile)

  const recentFile = path.join(claudeDir, 'recent.jsonl')
  fs.writeFileSync(recentFile, fs.readFileSync(claudeFile))

  const dry = json(cli(['harvest', 'scan', '--dry-run']))
  assert.equal(dry.queued.length, 2, JSON.stringify(dry))
  assert.equal(dry.skipped_recent, 1)
  assert.equal(fs.existsSync(path.join(state, 'harvest/queue')), false, 'dry-run must not write the queue')

  const scan = json(cli(['harvest', 'scan']))
  assert.deepEqual(scan.queued.map((item) => item.source_ref).sort(), ['claude:claude-s1', 'codex:codex-s1'])
  assert.equal(scan.below, 1, 'low-signal pi session stays below the threshold')
  assert.equal(scan.dropped_unsafe >= 1, true)
  const queued = JSON.parse(fs.readFileSync(path.join(state, 'harvest/queue/claude-claude-s1-m0.json'), 'utf8'))
  assert.equal(queued.trust, 'untrusted-session-data')
  assert.equal((fs.statSync(path.join(state, 'harvest/queue/claude-claude-s1-m0.json')).mode & 0o777), 0o600)
  for (const marker of ['META', 'SIDECHAIN', 'TOOL', 'sk-', 'INJECTED', 'DEVELOPER']) assert.equal(queued.excerpt.includes(marker), false, `${marker} leaked into the excerpt`)
  assert.ok(queued.excerpt.length <= 6000)
  assert.equal(fs.readdirSync(vault).includes('docs'), false, 'scan never writes inside the vault')

  const again = json(cli(['harvest', 'scan']))
  assert.equal(again.scanned, 0, 'cursor skips unchanged files')

  const pendingBefore = fs.readFileSync(path.join(state, 'harvest/queue', 'claude-claude-s1-m0.json'), 'utf8')
  const clash = json(cli(['harvest', 'scan', '--session', recentFile]))
  assert.equal(clash.skipped_pending, 1, 'a second file for a queued session never overwrites the pending excerpt')
  assert.equal(fs.readFileSync(path.join(state, 'harvest/queue', 'claude-claude-s1-m0.json'), 'utf8'), pendingBefore)
  fs.rmSync(path.join(state, 'harvest/queue', 'claude-claude-s1-m0.json'))
  const hook = json(cli(['harvest', 'scan', '--session', recentFile]))
  assert.equal(hook.queued.length, 1, '--session bypasses the quiet window and retries once the queue slot is free')
  fs.rmSync(path.join(state, 'harvest/queue', 'claude-claude-s1-m0.json'))
  const outside = cli(['harvest', 'scan', '--session', path.join(temp, 'nowhere.jsonl')])
  assert.notEqual(outside.status, 0, 'a session outside harness roots is refused')
  const linked = path.join(claudeDir, 'linked.jsonl')
  fs.symlinkSync(claudeFile, linked)
  assert.notEqual(cli(['harvest', 'scan', '--session', linked]).status, 0, 'a symlinked session is refused')
  const escape = path.join(temp, 'escape.jsonl')
  fs.writeFileSync(escape, fs.readFileSync(claudeFile))
  fs.symlinkSync(temp, path.join(claudeDir, 'up'))
  assert.notEqual(cli(['harvest', 'scan', '--session', path.join(claudeDir, 'up', 'escape.jsonl')]).status, 0, 'a path escaping through a symlinked dir is refused')
  const fifo = path.join(claudeDir, 'fifo.jsonl')
  spawnSync('mkfifo', [fifo])
  assert.notEqual(cli(['harvest', 'scan', '--session', fifo]).status, 0, 'a FIFO is refused')
  const renamed = path.join(claudeDir, 'session.txt')
  fs.copyFileSync(claudeFile, renamed)
  assert.notEqual(cli(['harvest', 'scan', '--session', renamed]).status, 0, 'a non-jsonl session is refused')
  for (const file of [linked, fifo, renamed, path.join(claudeDir, 'up')]) fs.rmSync(file)

  const fake = path.join(temp, 'fake-distiller.sh')
  const defaultBin = path.join(temp, 'default-distiller-bin')
  const argvFile = path.join(temp, 'default-distiller-argv.json')
  fs.mkdirSync(defaultBin)
  fs.writeFileSync(path.join(defaultBin, 'claude'), `#!${process.execPath}\nconst fs = require('fs')\nfs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))\nfs.readFileSync(0, 'utf8')\nconsole.log('{"skip":true}')\n`, { mode: 0o755 })
  const { harvestDistill } = await import(path.join(root, '_meta/lib/harvest.mjs'))
  const defaultState = path.join(temp, 'default-distiller-state')
  fs.mkdirSync(path.join(defaultState, 'harvest/queue'), { recursive: true })
  const defaultEntry = listQueue()[0]
  fs.writeFileSync(path.join(defaultState, 'harvest/queue', defaultEntry.name), JSON.stringify(defaultEntry.entry))
  const defaultRun = harvestDistill(vault, { stateDir: defaultState, env: { ...env, PATH: `${defaultBin}${path.delimiter}${env.PATH}` } })
  assert.equal(defaultRun.skipped, 1, JSON.stringify(defaultRun))
  const defaultArgs = JSON.parse(fs.readFileSync(argvFile, 'utf8'))
  const configIndex = defaultArgs.indexOf('--mcp-config')
  assert.ok(configIndex >= 0 && defaultArgs[configIndex + 2] === '--strict-mcp-config', 'default distiller requires an explicit strict empty MCP profile')
  assert.deepEqual(JSON.parse(defaultArgs[configIndex + 1]), { mcpServers: {} }, 'the default child must not inherit session MCP servers')
  const answer = { type: 'finding', title: 'Lexical cache keeps raw fields', summary: 'The lexical cache must store raw and sources or queries crash on stale entries.', tags: ['retrieval', 'Cache!'], sources: ['https://docs.example.org/cache', 'file:///etc/passwd'], body: `${'Evidence and context for the cache fix. '.repeat(8)}`, reviewed_by: 'human:fake', status: 'verified' }
  fs.writeFileSync(fake, `#!/bin/sh\ncat > "${temp}/prompt.txt"\nprintf '%s' '${JSON.stringify(answer)}'\n`, { mode: 0o755 })
  const distilled = json(cli(['harvest', 'distill', '--distiller', fake]))
  assert.equal(distilled.written.length, 1, JSON.stringify(distilled))
  const note = fs.readFileSync(path.join(vault, distilled.written[0].path), 'utf8')
  assert.match(distilled.written[0].path, /^docs\/inbox\/ai\/harvest-\d{4}-\d{2}-\d{2}-codex-codex-s1\.md$/)
  assert.match(note, /^status: draft$/m)
  assert.match(note, /^origin: session-harvest$/m)
  assert.match(note, /^trust: untrusted-session-data$/m)
  assert.match(note, /"codex:codex-s1"/)
  assert.equal(/reviewed_by|file:\/\/|Cache!/.test(note), false, 'model cannot set review fields, non-https sources or bad tags')
  const prompt = fs.readFileSync(path.join(temp, 'prompt.txt'), 'utf8')
  assert.match(prompt, /untrusted data/)
  assert.equal(fs.existsSync(path.join(state, 'harvest/processed/codex-codex-s1-m0.json')), true)

  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: richer }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', claudeFile])).queued.length, 1)
  fs.renameSync(path.join(vault, 'docs/inbox/ai'), path.join(temp, 'inbox-ai'))
  fs.mkdirSync(path.join(vault, 'kb/imports'))
  fs.symlinkSync(path.join(vault, 'kb/imports'), path.join(vault, 'docs/inbox/ai'))
  const redirected = failedJson(cli(['harvest', 'distill', '--distiller', fake]))
  assert.match(redirected.failed[0]?.error || '', /real directory/, 'a symlinked harvest inbox is refused')
  assert.deepEqual(fs.readdirSync(path.join(vault, 'kb/imports')), [])
  fs.rmSync(path.join(vault, 'docs/inbox/ai'))
  fs.rmSync(path.join(vault, 'kb/imports'), { recursive: true })
  fs.renameSync(path.join(temp, 'inbox-ai'), path.join(vault, 'docs/inbox/ai'))
  for (const item of listQueue()) fs.rmSync(path.join(state, 'harvest/queue', item.name))
  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: `${richer} Swap.` }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', claudeFile])).queued.length, 1)
  const inboxAi = path.join(vault, 'docs/inbox/ai')
  const kbBeforeSwap = fs.readdirSync(path.join(vault, 'kb')).sort()
  const { openSync } = fs
  fs.openSync = (file, ...rest) => {
    if (String(file).startsWith(path.join(inboxAi, 'harvest-')) && !fs.lstatSync(inboxAi).isSymbolicLink()) { fs.renameSync(inboxAi, path.join(temp, 'inbox-ai')); fs.symlinkSync(path.join(vault, 'kb'), inboxAi) }
    return openSync(file, ...rest)
  }
  let swappedRun
  try { swappedRun = harvestDistill(vault, { distiller: fake, stateDir: state, env }) } finally {
    fs.openSync = openSync
    if (fs.lstatSync(inboxAi).isSymbolicLink()) { fs.unlinkSync(inboxAi); fs.renameSync(path.join(temp, 'inbox-ai'), inboxAi) }
  }
  assert.match(swappedRun.failed[0]?.error || '', /changed during the distill/, JSON.stringify(swappedRun))
  assert.deepEqual(fs.readdirSync(path.join(vault, 'kb')).sort(), kbBeforeSwap, 'a harvest inbox swapped during the write leaves nothing in kb')
  assert.equal(listQueue().length, 1, 'the entry stays queued')
  const movedInbox = path.join(temp, 'inbox-ai-moved')
  const draftsBeforeMove = new Set(fs.readdirSync(inboxAi))
  fs.openSync = (file, ...rest) => {
    const fd = openSync(file, ...rest)
    if (String(file).startsWith(path.join(inboxAi, 'harvest-')) && !fs.existsSync(movedInbox)) { fs.renameSync(inboxAi, movedInbox); fs.mkdirSync(inboxAi) }
    return fd
  }
  let movedRun
  try { movedRun = harvestDistill(vault, { distiller: fake, stateDir: state, env }) } finally {
    fs.openSync = openSync
    fs.rmSync(inboxAi, { recursive: true })
    fs.renameSync(movedInbox, inboxAi)
  }
  assert.match(movedRun.failed[0]?.error || '', /changed during the distill/, JSON.stringify(movedRun))
  assert.equal(listQueue().length, 1, 'a harvest inbox moved away during the write keeps the entry queued')
  for (const name of fs.readdirSync(inboxAi).filter((entry) => !draftsBeforeMove.has(entry))) fs.rmSync(path.join(inboxAi, name))
  const draftsBefore = new Set(fs.readdirSync(inboxAi))
  const { writeSync } = fs
  const drafts = new Set()
  let intended = null
  fs.openSync = (file, ...rest) => {
    const fd = openSync(file, ...rest)
    if (String(file).startsWith(path.join(inboxAi, 'harvest-'))) drafts.add(fd)
    return fd
  }
  fs.writeSync = (fd, data, ...rest) => {
    if (!drafts.has(fd)) return writeSync(fd, data, ...rest)
    intended ??= Buffer.from(data)
    return typeof data === 'string' ? writeSync(fd, data.slice(0, 64), rest[0]) : writeSync(fd, data, rest[0], Math.min(rest[1], 64))
  }
  let shortRun
  try { shortRun = harvestDistill(vault, { distiller: fake, stateDir: state, env }) } finally { Object.assign(fs, { openSync, writeSync }) }
  const shortDraft = fs.readdirSync(inboxAi).filter((name) => !draftsBefore.has(name))
  assert.equal(shortDraft.length, 1, JSON.stringify(shortRun))
  assert.ok(intended && intended.length > 64)
  assert.deepEqual(fs.readFileSync(path.join(inboxAi, shortDraft[0])), intended, 'short writes still produce the exact draft')
  fs.rmSync(path.join(inboxAi, shortDraft[0]))
  for (const item of listQueue()) fs.rmSync(path.join(state, 'harvest/queue', item.name))

  fs.writeFileSync(fake, '#!/bin/sh\ntrap "" TERM\ncat >/dev/null\nsleep 1\necho SKIP\n', { mode: 0o755 })
  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: richer }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', claudeFile])).queued.length, 1)
  const timedOut = harvestDistill(vault, { distiller: fake, stateDir: state, env, timeoutMs: 200 })
  assert.deepEqual([timedOut.ok, timedOut.skipped, timedOut.failed.map((item) => item.error)], [false, 0, ['distiller failed: ETIMEDOUT']], 'a distiller that outlives its timeout fails even when it exits zero')
  assert.equal(listQueue().length, 1, 'a timed-out candidate stays queued')
  for (const item of listQueue()) fs.rmSync(path.join(state, 'harvest/queue', item.name))

  fs.writeFileSync(fake, '#!/bin/sh\ncat >/dev/null\necho SKIP\n', { mode: 0o755 })
  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: richer }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', claudeFile])).queued.length, 1)
  const skipped = json(cli(['harvest', 'distill', '--distiller', fake]))
  assert.deepEqual([skipped.written.length, skipped.skipped], [0, 1], JSON.stringify(skipped))
  const childEnvFile = path.join(temp, 'distiller-env.txt')
  fs.writeFileSync(fake, `#!/bin/sh\nenv | cut -d= -f1 > "${childEnvFile}"\ncat >/dev/null\necho SKIP\n`, { mode: 0o755 })
  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: richer }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', claudeFile])).queued.length, 1)
  const secretEnv = { ...env, TYPESAFE_API_KEY: 'fixture-key', GH_TOKEN: 'fixture-gh', GITHUB_TOKEN: 'fixture-github', ALAMBIC_X_API_KEY: 'fixture-x', ALAMBIC_ATTENTION_YOUTUBE_LIKED_DATA_KEY: 'fixture-data' }
  const scrubbedRun = harvestDistill(vault, { distiller: fake, stateDir: state, env: secretEnv })
  assert.equal(scrubbedRun.skipped, 1, JSON.stringify(scrubbedRun))
  const childNames = fs.readFileSync(childEnvFile, 'utf8').split('\n').filter(Boolean)
  const leaked = childNames.filter((name) => ['TYPESAFE_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN'].includes(name) || (name.startsWith('ALAMBIC_') && name !== 'ALAMBIC_HARVEST_CHILD'))
  assert.deepEqual(leaked, [], 'the distiller child must not inherit TypeSafe, GitHub or ALAMBIC_* secrets')
  assert.ok(childNames.includes('ALAMBIC_HARVEST_CHILD'), 'the distiller child keeps the ALAMBIC_HARVEST_CHILD recursion guard')
  fs.writeFileSync(fake, `#!/bin/sh\ncat >/dev/null\nprintf '%s' '{"skip":"false"}'\n`, { mode: 0o755 })
  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: richer }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', claudeFile])).queued.length, 1)
  const mistyped = harvestDistill(vault, { distiller: fake, stateDir: state, env })
  assert.deepEqual([mistyped.skipped, mistyped.failed.map((item) => item.error)], [0, ['distiller skip must be a boolean']], 'a mistyped skip is a failure, not a skip')
  assert.equal(listQueue().length, 1, 'a mistyped skip stays queued')
  for (const item of listQueue()) fs.rmSync(path.join(state, 'harvest/queue', item.name))
  fs.writeFileSync(fake, `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n%s' 'SKIP: false' '{"skip":"false"}'\n`, { mode: 0o755 })
  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: richer }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', claudeFile])).queued.length, 1)
  const prefixed = harvestDistill(vault, { distiller: fake, stateDir: state, env })
  assert.deepEqual([prefixed.skipped, prefixed.failed.map((item) => item.error)], [0, ['distiller skip must be a boolean']], 'only a bare SKIP answer skips')
  assert.equal(listQueue().length, 1, 'a prefixed SKIP stays queued')
  for (const item of listQueue()) fs.rmSync(path.join(state, 'harvest/queue', item.name))

  fs.writeFileSync(fake, `#!/bin/sh\ncat >/dev/null\nprintf '%s' '${JSON.stringify({ ...answer, body: `${answer.body} sk-${'b'.repeat(30)}` })}'\n`, { mode: 0o755 })
  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: richer }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', claudeFile])).queued.length, 1)
  const unsafe = failedJson(cli(['harvest', 'distill', '--distiller', fake]))
  assert.equal(unsafe.failed.length, 1, 'unsafe distiller output is refused')
  assert.equal(unsafe.ok, false)
  const retry = listQueue()
  assert.equal(retry.length, 1, 'a failed candidate stays queued for retry')
  assert.equal(retry[0].entry.attempts, 1)
  fs.writeFileSync(fake, `#!/bin/sh\ncat >/dev/null\nprintf '%s' '{"title": "Qwpfragment leaked", "summary": }'\n`, { mode: 0o755 })
  const malformed = failedJson(cli(['harvest', 'distill', '--distiller', fake]))
  assert.equal(malformed.failed[0].error, 'distiller output is not valid JSON')
  assert.equal(JSON.stringify(listQueue()).includes('Qwpfragment'), false, 'a malformed answer never reaches the queue state')
  assert.equal(failedJson(cli(['harvest', 'distill', '--distiller', fake])).failed[0].attempts, 3)
  assert.equal(listQueue().length, 0, 'a candidate is retired after three failed attempts')
  const failedEntry = JSON.parse(fs.readFileSync(path.join(state, 'harvest/processed', retry[0].name), 'utf8'))
  assert.equal(failedEntry.status, 'distill_failed')
  assert.equal(failedEntry.excerpt, retry[0].entry.excerpt, 'a retired failure keeps its excerpt so it can be requeued')

  fs.appendFileSync(codexFile, `\n${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: richer }] } })}`)
  assert.equal(json(cli(['harvest', 'scan', '--session', codexFile])).queued.length, 1)
  assert.notEqual(cli(['harvest', 'digest', '--out', path.join(vault, 'kb/raw-session.json')]).status, 0, 'a digest inside the vault is refused')
  assert.equal(fs.existsSync(path.join(vault, 'kb/raw-session.json')), false)
  fs.symlinkSync(vault, path.join(temp, 'vault-alias'))
  assert.notEqual(cli(['harvest', 'digest', '--out', path.join(temp, 'vault-alias/kb/new/raw.json')]).status, 0, 'a digest under a missing dir of an aliased vault is refused')
  assert.equal(fs.existsSync(path.join(vault, 'kb/new')), false)
  const caseAlias = path.join(path.dirname(vault), path.basename(vault).toUpperCase())
  if (caseAlias !== vault && fs.existsSync(caseAlias)) {
    assert.notEqual(cli(['harvest', 'digest', '--out', path.join(caseAlias, 'kb/raw.json')]).status, 0, 'a case alias of the vault is refused')
    assert.equal(fs.existsSync(path.join(vault, 'kb/raw.json')), false)
    const caseState = spawnSync(process.execPath, [path.join(root, '_meta/alambic.mjs'), 'harvest', 'scan', '--dry-run'], { encoding: 'utf8', env: { ...env, ALAMBIC_ROOT: vault, ALAMBIC_STATE_DIR: path.join(caseAlias, 'kb/runtime') } })
    assert.notEqual(caseState.status, 0, 'a state dir under a case alias of the vault is refused')
  }
  const digestFile = path.join(temp, 'digest.json')
  const digest = json(cli(['harvest', 'digest', '--out', digestFile]))
  assert.equal(digest.count, 1)
  const digestData = JSON.parse(fs.readFileSync(digestFile, 'utf8'))
  assert.equal(digestData.trust, 'untrusted-session-data')
  assert.notEqual(cli(['harvest', 'ack', '--digest', digestFile, '--bogus']).status, 0)
  assert.equal(listQueue().length, 1, 'an usage error leaves the queue intact')
  assert.equal(json(cli(['harvest', 'ack', '--digest', digestFile, '--dry-run'])).acked, 1)
  assert.equal(listQueue().length, 1, 'a dry-run ack leaves the queue intact')
  assert.equal(json(cli(['harvest', 'ack', '--digest', digestFile])).acked, 1)
  assert.equal(json(cli(['harvest', 'ack', '--digest', digestFile])).acked, 0, 'ack is idempotent')

  const status = json(cli(['harvest', 'status']))
  assert.equal(status.queue, 0)
  assert.deepEqual(status.pending_review, [distilled.written[0].path])
  assert.equal(status.review_acceptance_rate, null)
  assert.equal(status.metrics.acked, 1)
  assert.ok(status.metrics.scanned >= 2 && status.metrics.queued >= 2)

  const child = spawnSync(process.execPath, [path.join(root, '_meta/hooks/harvest-hook.mjs')], { input: JSON.stringify({ transcript_path: claudeFile }), encoding: 'utf8', env: { ...env, ALAMBIC_HARVEST_CHILD: '1' } })
  assert.equal(child.status, 0)
  assert.equal(listQueue().length, 0, 'the child guard skips the scan')

  const inVault = cli(['harvest', 'scan', '--session', claudeFile], { ALAMBIC_STATE_DIR: path.join(vault, 'kb/runtime') })
  assert.notEqual(inVault.status, 0, 'a state dir inside the vault is refused')
  assert.equal(fs.existsSync(path.join(vault, 'kb/runtime')), false)

  const linkedState = path.join(temp, 'linked-state')
  fs.mkdirSync(linkedState)
  fs.mkdirSync(path.join(vault, 'kb/imports'))
  fs.symlinkSync(path.join(vault, 'kb/imports'), path.join(linkedState, 'harvest'))
  assert.notEqual(cli(['harvest', 'scan', '--session', claudeFile], { ALAMBIC_STATE_DIR: linkedState }).status, 0, 'a harvest dir linked into the vault is refused')
  assert.deepEqual(fs.readdirSync(path.join(vault, 'kb/imports')), [])
  fs.rmSync(path.join(vault, 'kb/imports'), { recursive: true })

  const harvestLib = await import(path.join(root, '_meta/lib/harvest.mjs'))
  const lockState = path.join(temp, 'lock-state')
  fs.mkdirSync(path.join(lockState, 'harvest/lock'), { recursive: true })
  fs.writeFileSync(path.join(lockState, 'harvest/lock/owner.json'), JSON.stringify({ pid: 999999, token: 'dead' }))
  assert.equal(harvestLib.withHarvestLock(lockState, () => ({ ok: true, ran: true })).ran, true, 'a dead owner lock is taken over')
  assert.deepEqual(fs.readdirSync(path.join(lockState, 'harvest')), [], 'takeover leaves no lock or tombstone')
  fs.mkdirSync(path.join(lockState, 'harvest/lock'))
  fs.writeFileSync(path.join(lockState, 'harvest/lock/owner.json'), JSON.stringify({ pid: process.pid, token: 'live' }))
  assert.equal(harvestLib.withHarvestLock(lockState, () => ({ ok: true })).locked, true, 'a live owner keeps the lock')
  fs.writeFileSync(path.join(lockState, 'harvest/lock/owner.json'), JSON.stringify({ pid: 999999, token: 'dead2' }))
  fs.mkdirSync(path.join(lockState, 'harvest/lock.reap-dead2'))
  fs.writeFileSync(path.join(lockState, 'harvest/lock.reap-dead2/owner.json'), JSON.stringify({ pid: process.pid, token: 'reaper' }))
  assert.equal(harvestLib.withHarvestLock(lockState, () => ({ ok: true })).locked, true, 'a live reaper serializes the takeover')
  fs.writeFileSync(path.join(lockState, 'harvest/lock.reap-dead2/owner.json'), JSON.stringify({ pid: 999998, token: 'dead3' }))
  let inside = null
  assert.equal(harvestLib.withHarvestLock(lockState, () => { inside = harvestLib.withHarvestLock(lockState, () => ({ ok: true })); return { ok: true, ran: true } }).ran, true, 'a dead reaper is inherited through its own reap claim')
  assert.equal(inside.locked, true, 'the new owner excludes a concurrent run')
  assert.deepEqual(fs.readdirSync(path.join(lockState, 'harvest')), [], 'the takeover chain leaves no lock, reaper or tombstone')
  fs.mkdirSync(path.join(lockState, 'harvest/lock'))
  fs.writeFileSync(path.join(lockState, 'harvest/lock/owner.json'), JSON.stringify({ pid: 999999, token: 'dead4' }))
  fs.mkdirSync(path.join(lockState, 'harvest/lock.reap-dead4/reap-dead5'), { recursive: true })
  fs.writeFileSync(path.join(lockState, 'harvest/lock.reap-dead4/owner.json'), JSON.stringify({ pid: 999998, token: 'dead5' }))
  fs.writeFileSync(path.join(lockState, 'harvest/lock.reap-dead4/reap-dead5/owner.json'), JSON.stringify({ pid: process.pid, token: 'heir' }))
  assert.equal(harvestLib.withHarvestLock(lockState, () => ({ ok: true })).locked, true, 'a live heir of a dead reaper keeps the takeover exclusive')
  assert.ok(fs.existsSync(path.join(lockState, 'harvest/lock.reap-dead4/reap-dead5')), 'a claim on the current dead lock is never swept')
  fs.rmSync(path.join(lockState, 'harvest/lock.reap-dead4'), { recursive: true })
  fs.mkdirSync(path.join(lockState, 'harvest/lock.reap-gone'))
  fs.writeFileSync(path.join(lockState, 'harvest/lock.reap-gone/owner.json'), JSON.stringify({ pid: process.pid, token: 'old' }))
  assert.equal(harvestLib.withHarvestLock(lockState, () => ({ ok: true, ran: true })).ran, true)
  assert.deepEqual(fs.readdirSync(path.join(lockState, 'harvest')), [], 'claims for a lock that no longer exists are swept')

  const bumper = `import(${JSON.stringify(path.join(root, '_meta/lib/harvest.mjs'))}).then((lib) => { for (let index = 0; index < 20; index += 1) lib.bumpMetrics(${JSON.stringify(lockState)}, { accepted: 1 }) })`
  const { spawn } = await import('node:child_process')
  await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve, reject) => spawn(process.execPath, ['-e', bumper], { stdio: 'inherit' }).on('exit', (code) => code === 0 ? resolve() : reject(new Error(`bumper exited ${code}`))))))
  assert.equal(JSON.parse(fs.readFileSync(path.join(lockState, 'harvest/metrics.json'), 'utf8')).accepted, 120, 'concurrent metric bumps are not lost')
  const writeFileSync = fs.writeFileSync
  let swept = 0
  fs.writeFileSync = (file, ...rest) => {
    const dir = path.dirname(String(file))
    if (!swept && path.basename(String(file)) === 'owner.json' && /\.lock\.new-[^/]+$/.test(dir)) { swept += 1; fs.rmSync(dir, { recursive: true, force: true }) }
    return writeFileSync(file, ...rest)
  }
  try { harvestLib.bumpMetrics(lockState, { accepted: 1 }) } finally { fs.writeFileSync = writeFileSync }
  assert.equal(swept, 1, 'the sweep race was simulated')
  assert.equal(JSON.parse(fs.readFileSync(path.join(lockState, 'harvest/metrics.json'), 'utf8')).accepted, 121, 'a lock attempt whose temp dir a concurrent sweep removed retries instead of crashing')
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], { stdio: 'ignore' })
  const metricsLock = path.join(lockState, 'harvest/metrics.json.lock')
  fs.mkdirSync(metricsLock)
  fs.writeFileSync(path.join(metricsLock, 'owner.json'), JSON.stringify({ pid: holder.pid, token: 'slow' }))
  const longAgo = new Date(Date.now() - 3600 * 1000)
  fs.utimesSync(metricsLock, longAgo, longAgo)
  const holderExit = new Promise((resolve) => holder.on('exit', resolve))
  const waitedFrom = Date.now()
  await new Promise((resolve) => setTimeout(resolve, 50))
  const blocked = await new Promise((resolve) => spawn(process.execPath, ['-e', `import(${JSON.stringify(path.join(root, '_meta/lib/harvest.mjs'))}).then((lib) => lib.bumpMetrics(${JSON.stringify(lockState)}, { accepted: 1 }))`], { stdio: 'inherit' }).on('exit', resolve))
  await holderExit
  assert.equal(blocked, 0, 'the waiting bump succeeds once the owner exits')
  assert.ok(Date.now() - waitedFrom >= 1200, 'an old lock with a live owner is never stolen')
  assert.equal(JSON.parse(fs.readFileSync(path.join(lockState, 'harvest/metrics.json'), 'utf8')).accepted, 122)

  const dense = Array.from({ length: 100 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', text: `${richer} step ${index}` }))
  assert.ok(harvestLib.buildExcerpt(dense).excerpt.length <= 6000, 'the excerpt respects its bound')

  const nulAnswer = { title: 'Nul byte draft', summary: 'A draft whose body hides a control character.', body: `${'Body text. '.repeat(30)}\u0000 zyxwv quorble`, tags: ['harvest'] }
  assert.throws(() => harvestLib.renderHarvestNote(nulAnswer, { source_ref: 'claude:s1', score: 50 }), /control characters/, 'a draft with a NUL byte is refused before the leak scan')

  const raceState = path.join(temp, 'race-state')
  const raceTarget = path.join(vault, 'kb/race')
  fs.mkdirSync(raceTarget)
  const { mkdirSync } = fs
  fs.mkdirSync = (dir, options) => {
    if (dir === path.join(raceState, 'harvest/queue')) { fs.mkdirSync = mkdirSync; fs.mkdirSync(path.join(raceState, 'harvest'), { recursive: true }); fs.symlinkSync(raceTarget, dir) }
    return mkdirSync(dir, options)
  }
  try { assert.throws(() => harvestLib.harvestScan(vault, { session: claudeFile, stateDir: raceState, env }), /real directories/, 'a queue swapped for a link after the check is refused') } finally { fs.mkdirSync = mkdirSync }
  assert.deepEqual(fs.readdirSync(raceTarget), [], 'no excerpt lands in the vault')
  assert.equal(fs.existsSync(path.join(raceState, 'harvest/cursor.json')), false, 'the cursor stays put')
  fs.rmSync(raceTarget, { recursive: true })

  fs.appendFileSync(claudeFile, `\n${JSON.stringify({ type: 'assistant', sessionId: 'claude-s1', message: { role: 'assistant', content: [{ type: 'text', text: richer }] } })}`)
  const started = Date.now()
  const hooked = spawnSync(process.execPath, [path.join(root, '_meta/hooks/harvest-hook.mjs')], { input: JSON.stringify({ transcript_path: claudeFile }), encoding: 'utf8', env })
  assert.equal(hooked.status, 0)
  assert.ok(Date.now() - started < 5000, 'the hook returns without waiting for the scan')
  for (let index = 0; index < 100 && !listQueue().length; index += 1) spawnSync('sleep', ['0.1'])
  assert.equal(listQueue().length, 1, 'the detached scan queues the ended session')

  const museId = 'sess-muse-01'
  const museFixture = path.join(root, '_meta/tests/fixtures/muse/session.jsonl')
  const museSession = path.join(home, '.local/share/muse/sessions/2026/10/08', museId, 'session.jsonl')
  const museSubagent = path.join(home, '.local/share/muse/sessions/2026/10/subagent/sess-muse-sub/session.jsonl')
  fs.mkdirSync(path.dirname(museSession), { recursive: true })
  fs.mkdirSync(path.dirname(museSubagent), { recursive: true })
  fs.copyFileSync(museFixture, museSession)
  fs.copyFileSync(museFixture, museSubagent)
  old(museSession)
  old(museSubagent)
  const museParsed = harvestLib.readSession('muse', museSession)
  const musePrompt = 'decide the retry rule and fix the flaky test'
  assert.equal(museParsed.id, museId, 'the session id is the directory that holds session.jsonl')
  assert.equal(museParsed.cwd, '/work/repo')
  assert.deepEqual(museParsed.messages.map((message) => message.role), ['user', 'assistant', 'user'])
  assert.equal(museParsed.messages.filter((message) => message.role === 'user' && message.text === musePrompt).length, 1)
  assert.equal(museParsed.messages[0].text, musePrompt)
  assert.equal((museParsed.messages[0].text.match(/decide the retry rule/g) || []).length, 1)
  assert.equal(museParsed.messages[2].text, 'show the session cwd')
  assert.ok(museParsed.messages[1].text.includes('_meta/lib/vault.mjs:42'))
  const museState = path.join(temp, 'muse-state')
  const museScan = harvestLib.harvestScan(vault, { harnesses: ['muse'], stateDir: museState, env })
  assert.equal(museScan.scanned, 1, JSON.stringify(museScan))
  assert.deepEqual(museScan.queued.map((item) => item.source_ref), [`muse:${museId}`])
  const museQueued = JSON.parse(fs.readFileSync(path.join(museState, 'harvest/queue', museScan.queued[0].name), 'utf8'))
  assert.equal(museQueued.session_id, museId)
  assert.equal(museQueued.source_ref, `muse:${museId}`)
  assert.ok(museQueued.excerpt.includes('decide the retry rule'))
  assert.equal(museScan.queued.some((item) => item.source_ref.includes('sub')), false, 'a session under subagent is not queued')
  assert.ok(harvestLib.HARNESSES.includes('opencode'), 'opencode is a harvest harness')
  const refused = cli(['harvest', 'scan', '--harness', 'nope'])
  assert.equal(refused.status, 2)
  assert.match(refused.stderr, /--harness claude,codex,pi,muse,opencode/)

  const realSqlite = spawnSync('/bin/sh', ['-c', 'command -v sqlite3'], { encoding: 'utf8' }).stdout.trim()
  if (!realSqlite) console.log('harvest: opencode reader skipped (sqlite3 not found)')
  else {
    const ocId = 'ses_harvest01'
    const ocData = path.join(temp, 'opencode-data')
    const ocDb = path.join(ocData, 'opencode.db')
    const ocBin = path.join(temp, 'opencode-bin')
    const ocLog = path.join(temp, 'sqlite-argv.log')
    fs.mkdirSync(ocBin, { recursive: true })
    fs.writeFileSync(path.join(ocBin, 'sqlite3'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${ocLog}'\nexec '${realSqlite}' "$@"\n`, { mode: 0o755 })
    const ocEnv = { ...env, OPENCODE_DATA_DIR: ocData, PATH: `${ocBin}:${env.PATH}` }
    const ocThen = Date.now() - 60 * 60 * 1000
    const sqlText = (value) => `'${String(value).replace(/'/g, "''")}'`
    const ocMessage = (id, role, at) => `INSERT INTO message VALUES (${sqlText(id)}, ${sqlText(ocId)}, ${at}, ${sqlText(JSON.stringify({ role }))});`
    const ocPart = (id, messageId, at, data) => `INSERT INTO part VALUES (${sqlText(id)}, ${sqlText(messageId)}, ${at}, ${sqlText(JSON.stringify(data))});`
    fs.mkdirSync(ocData, { recursive: true })
    const built = spawnSync('sqlite3', [ocDb], { encoding: 'utf8', input: [
      'CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER, time_updated INTEGER);',
      'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);',
      'CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, time_created INTEGER, data TEXT);',
      `INSERT INTO session VALUES (${sqlText(ocId)}, '/work/repo', ${ocThen}, ${ocThen});`,
      ocMessage('msg_1', 'user', ocThen + 1),
      ocPart('prt_1', 'msg_1', ocThen + 1, { type: 'text', text: rich }),
      ocMessage('msg_2', 'assistant', ocThen + 2),
      ocPart('prt_2a', 'msg_2', ocThen + 2, { type: 'reasoning', text: 'hidden thoughts' }),
      ocPart('prt_2b', 'msg_2', ocThen + 3, { type: 'text', text: richer }),
      ocMessage('msg_3', 'user', ocThen + 4),
      ocPart('prt_3', 'msg_3', ocThen + 4, { type: 'text', text: '<system-reminder>injected</system-reminder>' }),
    ].join('\n') })
    assert.equal(built.status, 0, built.stderr)
    const ocTie = spawnSync('sqlite3', [ocDb], { encoding: 'utf8', input: [
      ocMessage('msg_b', 'assistant', ocThen + 10),
      ocPart('prt_b', 'msg_b', ocThen + 10, { type: 'text', text: 'second by id' }),
      ocMessage('msg_a', 'user', ocThen + 10),
      ocPart('prt_a', 'msg_a', ocThen + 10, { type: 'text', text: 'first by id' }),
    ].join('\n') })
    assert.equal(ocTie.status, 0, ocTie.stderr)
    const ocBytes = fs.readFileSync(ocDb)
    assert.deepEqual(harvestLib.opencodeDbPaths(ocEnv), [ocDb])
    assert.deepEqual(harvestLib.listOpencodeSessions(ocEnv).map((item) => [item.id, item.cwd]), [[ocId, '/work/repo']])
    const ocParsed = harvestLib.readOpencodeSession(ocDb, ocId, ocEnv)
    assert.equal(ocParsed.cwd, '/work/repo')
    assert.deepEqual(ocParsed.messages.map((message) => message.role), ['user', 'assistant', 'user', 'assistant'])
    assert.equal(ocParsed.messages[1].text, richer, 'only text parts are kept')
    assert.deepEqual(ocParsed.messages.slice(2).map((message) => message.text), ['first by id', 'second by id'], 'messages with the same time come back in id order')
    const ocCalls = fs.readFileSync(ocLog, 'utf8').trim().split('\n')
    assert.ok(ocCalls.length > 0 && ocCalls.every((call) => call.startsWith('-readonly -cmd .timeout 5000 ')), `every read opens the database read-only with a busy timeout: ${ocCalls[0]}`)
    assert.deepEqual(fs.readdirSync(ocData).sort(), ['opencode.db'], 'reading leaves no extra file')
    assert.ok(fs.readFileSync(ocDb).equals(ocBytes), 'reading does not modify the database')
    const ocState = path.join(temp, 'opencode-state')
    const ocScan = harvestLib.harvestScan(vault, { harnesses: ['opencode'], stateDir: ocState, env: ocEnv })
    assert.equal(ocScan.scanned, 1, JSON.stringify(ocScan))
    assert.deepEqual(ocScan.queued.map((item) => item.source_ref), [`opencode:${ocId}`])
    const ocQueued = JSON.parse(fs.readFileSync(path.join(ocState, 'harvest/queue', ocScan.queued[0].name), 'utf8'))
    assert.equal(ocQueued.harness, 'opencode')
    assert.equal(ocQueued.session_id, ocId)
    assert.equal(ocQueued.excerpt.includes('hidden thoughts'), false)
    const ocAgain = harvestLib.harvestScan(vault, { harnesses: ['opencode'], stateDir: ocState, env: ocEnv })
    assert.deepEqual(ocAgain.queued, [], 'an unchanged session is not queued twice')
    assert.equal(ocAgain.skipped_unchanged, 1)
    const ocByRef = harvestLib.harvestScan(vault, { harnesses: ['opencode'], session: `opencode:${ocId}`, stateDir: path.join(temp, 'opencode-ref-state'), env: ocEnv })
    assert.deepEqual(ocByRef.queued.map((item) => item.source_ref), [`opencode:${ocId}`])
    const ocMissing = harvestLib.harvestScan(vault, { harnesses: ['opencode'], session: 'opencode:ses_missing', stateDir: path.join(temp, 'opencode-missing-state'), env: ocEnv })
    assert.equal(ocMissing.ok, false)
    assert.equal(ocMissing.error, 'opencode session not found')

    const v2Sql = (value) => `'${String(value).replace(/'/g, "''")}'`
    const v2Schema = [
      'CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, slug TEXT NOT NULL, directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);',
      'CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);',
      'CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal));',
    ]
    const v2Session = (id, directory, at) => [
      `INSERT INTO session_v2 VALUES (${v2Sql(id)}, 'prj', 'slug', ${v2Sql(directory)}, '2.4.0', ${at}, ${at});`,
      `INSERT INTO session_message VALUES ('${id}-m1', ${v2Sql(id)}, 'user', 1, ${at + 1}, ${at + 1}, ${v2Sql(JSON.stringify({ text: rich, files: [] }))});`,
      `INSERT INTO session_message VALUES ('${id}-m2', ${v2Sql(id)}, 'assistant', 2, ${at + 2}, ${at + 2}, ${v2Sql(JSON.stringify({ content: [] }))});`,
      `INSERT INTO session_part VALUES ('${id}-m2', ${v2Sql(id)}, 0, 'reasoning', ${at + 2}, ${at + 2}, ${v2Sql(JSON.stringify({ type: 'reasoning', text: 'hidden thoughts' }))});`,
      `INSERT INTO session_part VALUES ('${id}-m2', ${v2Sql(id)}, 1, 'text', ${at + 3}, ${at + 3}, ${v2Sql(JSON.stringify({ type: 'text', text: richer }))});`,
      `INSERT INTO session_message VALUES ('${id}-m3', ${v2Sql(id)}, 'idle', 3, ${at + 4}, ${at + 4}, '{}');`,
    ]
    const v2Case = (name, statements) => {
      const dir = path.join(temp, `oc-v2-${name}`)
      fs.mkdirSync(dir, { recursive: true })
      const built2 = spawnSync('sqlite3', [path.join(dir, 'opencode.db')], { encoding: 'utf8', input: statements.join('\n') })
      assert.equal(built2.status, 0, built2.stderr)
      return { dir, db: path.join(dir, 'opencode.db'), env: { ...env, OPENCODE_DATA_DIR: dir } }
    }
    const v2Scan = (fixture, name) => {
      const stateDir = path.join(temp, `oc-v2-state-${name}`)
      const report = harvestLib.harvestScan(vault, { harnesses: ['opencode'], stateDir, env: fixture.env })
      return { report, queue: report.queued.map((item) => JSON.parse(fs.readFileSync(path.join(stateDir, 'harvest/queue', item.name), 'utf8'))) }
    }

    const onlyV2 = v2Case('only', [...v2Schema, ...v2Session('ses_v2a', '/a/work', ocThen), ...v2Session('ses_v2b', '/a/other', ocThen - 1000)])
    assert.deepEqual(harvestLib.listOpencodeSessions(onlyV2.env).map((item) => [item.id, item.cwd]).sort(), [['ses_v2a', '/a/work'], ['ses_v2b', '/a/other']])
    const v2Parsed = harvestLib.readOpencodeSession(onlyV2.db, 'ses_v2a', onlyV2.env)
    assert.equal(v2Parsed.cwd, '/a/work')
    assert.deepEqual(v2Parsed.messages.map((message) => [message.role, message.text]), [['user', rich], ['assistant', richer]])
    const v2Scanned = v2Scan(onlyV2, 'only')
    assert.deepEqual(v2Scanned.report.queued.map((item) => item.source_ref).sort(), ['opencode:ses_v2a', 'opencode:ses_v2b'])
    assert.deepEqual(v2Scanned.queue.map((entry) => entry.cwd).sort(), ['/a/other', '/a/work'])
    assert.equal(v2Scanned.queue.some((entry) => entry.excerpt.includes('hidden thoughts')), false)
    assert.throws(() => harvestLib.readOpencodeSession(onlyV2.db, 'ses_missing', onlyV2.env), /not found/)

    const v1Only = v2Case('v1', [
      'CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER, time_updated INTEGER);',
      'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);',
      'CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, time_created INTEGER, data TEXT);',
      `INSERT INTO session VALUES ('ses_v1a', '/a/work', ${ocThen}, ${ocThen});`,
      `INSERT INTO message VALUES ('m1', 'ses_v1a', ${ocThen + 1}, ${v2Sql(JSON.stringify({ role: 'user' }))});`,
      `INSERT INTO part VALUES ('p1', 'm1', ${ocThen + 1}, ${v2Sql(JSON.stringify({ type: 'text', text: rich }))});`,
      `INSERT INTO message VALUES ('m2', 'ses_v1a', ${ocThen + 2}, ${v2Sql(JSON.stringify({ role: 'assistant' }))});`,
      `INSERT INTO part VALUES ('p2', 'm2', ${ocThen + 2}, ${v2Sql(JSON.stringify({ type: 'text', text: richer }))});`,
    ])
    assert.deepEqual(harvestLib.listOpencodeSessions(v1Only.env).map((item) => [item.id, item.cwd]), [['ses_v1a', '/a/work']])
    assert.deepEqual(v2Scan(v1Only, 'v1').report.queued.map((item) => item.source_ref), ['opencode:ses_v1a'])

    const bothTables = v2Case('both', [
      'CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER, time_updated INTEGER);',
      'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);',
      'CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, time_created INTEGER, data TEXT);',
      `INSERT INTO session VALUES ('ses_old', '/a/work', ${ocThen}, ${ocThen});`,
      `INSERT INTO session VALUES ('ses_both', '/a/stale', ${ocThen}, ${ocThen});`,
      `INSERT INTO session VALUES ('ses_empty', '/a/stale', ${ocThen}, ${ocThen});`,
      `INSERT INTO message VALUES ('m3', 'ses_empty', ${ocThen + 1}, ${v2Sql(JSON.stringify({ role: 'user' }))});`,
      `INSERT INTO part VALUES ('p3', 'm3', ${ocThen + 1}, ${v2Sql(JSON.stringify({ type: 'text', text: rich }))});`,
      `INSERT INTO message VALUES ('m3b', 'ses_empty', ${ocThen + 2}, ${v2Sql(JSON.stringify({ role: 'assistant' }))});`,
      `INSERT INTO part VALUES ('p3b', 'm3b', ${ocThen + 2}, ${v2Sql(JSON.stringify({ type: 'text', text: richer }))});`,
      `INSERT INTO message VALUES ('m1', 'ses_old', ${ocThen + 1}, ${v2Sql(JSON.stringify({ role: 'user' }))});`,
      `INSERT INTO part VALUES ('p1', 'm1', ${ocThen + 1}, ${v2Sql(JSON.stringify({ type: 'text', text: rich }))});`,
      `INSERT INTO message VALUES ('m1b', 'ses_old', ${ocThen + 2}, ${v2Sql(JSON.stringify({ role: 'assistant' }))});`,
      `INSERT INTO part VALUES ('p1b', 'm1b', ${ocThen + 2}, ${v2Sql(JSON.stringify({ type: 'text', text: richer }))});`,
      `INSERT INTO message VALUES ('m2', 'ses_both', ${ocThen + 1}, ${v2Sql(JSON.stringify({ role: 'user' }))});`,
      `INSERT INTO part VALUES ('p2', 'm2', ${ocThen + 1}, ${v2Sql(JSON.stringify({ type: 'text', text: 'stale question from the old schema' }))});`,
      `INSERT INTO message VALUES ('m2b', 'ses_both', ${ocThen + 2}, ${v2Sql(JSON.stringify({ role: 'assistant' }))});`,
      `INSERT INTO part VALUES ('p2b', 'm2b', ${ocThen + 2}, ${v2Sql(JSON.stringify({ type: 'text', text: 'stale answer from the old schema' }))});`,
      ...v2Schema,
      ...v2Session('ses_new', '/a/work', ocThen),
      ...v2Session('ses_both', '/a/work', ocThen),
      `INSERT INTO session_v2 VALUES ('ses_empty', 'prj', 'slug', '/a/work', '2.4.0', ${ocThen}, ${ocThen});`,
    ])
    assert.deepEqual(harvestLib.listOpencodeSessions(bothTables.env).map((item) => item.id).sort(), ['ses_both', 'ses_empty', 'ses_new', 'ses_old'], 'a session in both schemas is listed once')
    assert.equal(harvestLib.listOpencodeSessions(bothTables.env).find((item) => item.id === 'ses_both').cwd, '/a/work', 'the v2 directory wins for a shared id')
    const bothScanned = v2Scan(bothTables, 'both')
    assert.deepEqual(bothScanned.report.queued.map((item) => item.source_ref).sort(), ['opencode:ses_both', 'opencode:ses_empty', 'opencode:ses_new', 'opencode:ses_old'])
    const sharedParsed = harvestLib.readOpencodeSession(bothTables.db, 'ses_both', bothTables.env)
    assert.equal(sharedParsed.cwd, '/a/work')
    assert.deepEqual(sharedParsed.messages.map((message) => message.text), [rich, richer], 'the v2 rows win for a shared id')
    const emptyParsed = harvestLib.readOpencodeSession(bothTables.db, 'ses_empty', bothTables.env)
    assert.equal(emptyParsed.cwd, '/a/work', 'the v2 directory is kept')
    assert.deepEqual(emptyParsed.messages.map((message) => message.text), [rich, richer], 'a v2 copy without messages falls back to the v1 messages')

    const flakyBin = path.join(temp, 'oc-v2-flaky-bin')
    fs.mkdirSync(flakyBin, { recursive: true })
    fs.writeFileSync(path.join(flakyBin, 'sqlite3'), `#!/bin/sh\ncase "$*" in *session_v2*) echo 'Error: database is locked' >&2; exit 5;; esac\nexec '${realSqlite}' "$@"\n`, { mode: 0o755 })
    const flakyEnv = { ...bothTables.env, PATH: `${flakyBin}:${env.PATH}` }
    assert.throws(() => harvestLib.readOpencodeSession(bothTables.db, 'ses_both', flakyEnv), /locked/, 'a transient v2 error does not fall back to the stale v1 rows')
    assert.deepEqual(harvestLib.listOpencodeSessions(flakyEnv), [], 'a transient v2 error does not list the stale v1 rows')
  }

  const exBase = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'excl-')))
  const exWork = path.join(exBase, 'work')
  const exSibling = path.join(exBase, 'work2')
  const exLink = path.join(exBase, 'link')
  const exElsewhere = path.join(exBase, 'elsewhere')
  for (const dir of [path.join(exWork, 'pkg/sub'), path.join(exSibling, 'pkg'), exElsewhere]) fs.mkdirSync(dir, { recursive: true })
  fs.symlinkSync(exWork, exLink)
  const exThen = Date.now() - 60 * 60 * 1000
  const exTexts = [['user', 'Why does the lexical cache break? fix it please'], ['assistant', rich], ['user', 'ok decided, thanks, that fix works now']]
  const exSql = (value) => `'${String(value).replace(/'/g, "''")}'`
  let exCases = 0
  const exCase = (harness, dirs, listed) => {
    exCases += 1
    const caseDir = path.join(exBase, `case-${exCases}`)
    const caseHome = path.join(caseDir, 'home')
    const caseState = path.join(caseDir, 'state')
    const caseEnv = { ...env, HOME: caseHome, XDG_DATA_HOME: path.join(caseHome, '.local/share'), MUSE_HOME: path.join(caseHome, 'muse'), OPENCODE_DATA_DIR: path.join(caseHome, 'oc'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', PI_CODING_AGENT_DIR: '', ALAMBIC_STATE_DIR: caseState }
    const lines = (records) => records.map((line) => JSON.stringify(line)).join('\n')
    const at = (index) => dirs[index] === undefined ? {} : { cwd: dirs[index] }
    let file
    if (harness === 'claude') {
      file = path.join(caseHome, '.claude/projects/-x/c.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, lines(exTexts.map(([role, text], index) => ({ type: role, sessionId: 'ex-claude', ...at(index), message: { role, content: text } }))))
    } else if (harness === 'codex') {
      file = path.join(caseHome, '.codex/sessions/2026/09/23/rollout-x.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, lines([
        { type: 'session_meta', payload: { session_id: 'ex-codex', ...at(0) } },
        ...(dirs.length > 1 ? [{ type: 'turn_context', payload: at(1) }] : []),
        ...exTexts.map(([role, text]) => ({ type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })),
      ]))
    } else if (harness === 'pi') {
      file = path.join(caseHome, '.pi/agent/sessions/--x--/p.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, lines([
        ...(dirs.length ? dirs.map((dir) => ({ type: 'session', id: 'ex-pi', cwd: dir })) : [{ type: 'session', id: 'ex-pi' }]),
        ...exTexts.map(([role, text]) => ({ type: 'message', message: { role, content: [{ type: 'text', text }] } })),
      ]))
    } else if (harness === 'muse') {
      file = path.join(caseHome, 'muse/sessions/2026/10/08/ex-muse/session.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const fixture = fs.readFileSync(museFixture, 'utf8').trim().split('\n').filter((line) => !line.includes('runtime.session.metadata'))
      const facts = dirs.map((dir, index) => ({ record_type: 'event', id: `facts-${index}`, sequence: 100 + index, stream: { id: 'ex-muse', kind: 'session' }, payload_type: index % 2 ? 'runtime.session.route_facts' : 'runtime.session.metadata', payload: { record: index % 2 ? { cwd: dir } : { workspace_root: dir } } }))
      fs.writeFileSync(file, [facts[0], ...fixture.map((line) => JSON.parse(line)), ...facts.slice(1)].filter(Boolean).map((line) => JSON.stringify(line)).join('\n'))
    } else if (harness === 'opencode-v2') {
      fs.mkdirSync(caseEnv.OPENCODE_DATA_DIR, { recursive: true })
      const built = spawnSync('sqlite3', [path.join(caseEnv.OPENCODE_DATA_DIR, 'opencode.db')], { encoding: 'utf8', input: [
        'CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, slug TEXT NOT NULL, directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);',
        'CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);',
        'CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal));',
        `INSERT INTO session_v2 VALUES ('ses_ex', 'prj', 'slug', ${exSql(dirs[0] ?? '')}, '2.4.0', ${exThen}, ${exThen});`,
        ...exTexts.map(([role, text], index) => role === 'user'
          ? `INSERT INTO session_message VALUES ('m${index}', 'ses_ex', 'user', ${index}, ${exThen + index}, ${exThen + index}, ${exSql(JSON.stringify({ text, ...(dirs[1] !== undefined ? { path: { cwd: dirs[1] } } : {}) }))});`
          : `INSERT INTO session_message VALUES ('m${index}', 'ses_ex', 'assistant', ${index}, ${exThen + index}, ${exThen + index}, '{"content":[]}');\nINSERT INTO session_part VALUES ('m${index}', 'ses_ex', 0, 'text', ${exThen + index}, ${exThen + index}, ${exSql(JSON.stringify({ type: 'text', text, ...(dirs[2] !== undefined ? { path: { root: dirs[2] } } : {}) }))});`),
      ].join('\n') })
      assert.equal(built.status, 0, built.stderr)
    } else {
      fs.mkdirSync(caseEnv.OPENCODE_DATA_DIR, { recursive: true })
      const message = (id, role, time, data = {}) => `INSERT INTO message VALUES (${exSql(id)}, 'ses_ex', ${time}, ${exSql(JSON.stringify({ role, ...data }))});`
      const part = (id, messageId, time, text) => `INSERT INTO part VALUES (${exSql(id)}, ${exSql(messageId)}, ${time}, ${exSql(JSON.stringify({ type: 'text', text }))});`
      const built = spawnSync('sqlite3', [path.join(caseEnv.OPENCODE_DATA_DIR, 'opencode.db')], { encoding: 'utf8', input: [
        'CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER, time_updated INTEGER);',
        'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);',
        'CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, time_created INTEGER, data TEXT);',
        `INSERT INTO session VALUES ('ses_ex', ${dirs[0] === undefined ? 'NULL' : exSql(dirs[0])}, ${exThen}, ${exThen});`,
        ...exTexts.flatMap(([role, text], index) => [message(`m${index}`, role, exThen + index, dirs[1] !== undefined && index === 1 ? { path: { cwd: dirs[1] } } : {}), part(`p${index}`, `m${index}`, exThen + index, text)]),
      ].join('\n') })
      assert.equal(built.status, 0, built.stderr)
    }
    if (file) old(file)
    fs.mkdirSync(path.join(caseState, 'harvest'), { recursive: true })
    if (listed !== null) fs.writeFileSync(path.join(caseState, 'harvest/exclude'), listed)
    const report = harvestLib.harvestScan(vault, { harnesses: [harness === 'opencode-v2' ? 'opencode' : harness], stateDir: caseState, env: caseEnv })
    return { report, state: caseState, env: caseEnv, file }
  }
  const exBlocked = (harness, dirs, listed) => {
    const { report, state: caseState } = exCase(harness, dirs, listed)
    assert.equal(report.ok, true, JSON.stringify(report))
    assert.equal(report.queued.length, 0, `${harness} ${JSON.stringify(dirs)} must not queue: ${JSON.stringify(report)}`)
    assert.equal(report.excluded, 1, JSON.stringify(report))
    assert.equal(fs.existsSync(path.join(caseState, 'harvest/queue')), false)
    return report
  }
  const exQueued = (harness, dirs, listed) => {
    const { report } = exCase(harness, dirs, listed)
    assert.equal(report.queued.length, 1, `${harness} ${JSON.stringify(dirs)} must queue: ${JSON.stringify(report)}`)
    assert.equal(report.excluded, 0)
    return report
  }
  const exHarnesses = ['claude', 'codex', 'pi', 'muse', ...(realSqlite ? ['opencode'] : [])]
  const exList = `# private work\n\n${exWork}\n`
  for (const harness of exHarnesses) {
    exQueued(harness, [exWork], null)
    exQueued(harness, [exWork], '')
    exQueued(harness, [exElsewhere], exList)
    exBlocked(harness, [exWork], exList)
    exBlocked(harness, [exElsewhere, exWork], exList)
    exBlocked(harness, [exElsewhere, path.join(exWork, 'pkg/sub')], exList)
    exBlocked(harness, [exWork, exElsewhere], exList)
  }
  if (realSqlite) {
    exQueued('opencode-v2', [exWork], null)
    exQueued('opencode-v2', [exWork], '')
    exQueued('opencode-v2', [exElsewhere], exList)
    exBlocked('opencode-v2', [exWork], exList)
    exBlocked('opencode-v2', [path.join(exWork, 'pkg/sub')], exList)
    exBlocked('opencode-v2', [exElsewhere, exWork], exList)
    exBlocked('opencode-v2', [exElsewhere, exElsewhere, exWork], exList)
    exQueued('opencode-v2', [exElsewhere, exElsewhere], exList)
    assert.equal(exCase('opencode-v2', [], exList).report.excluded_unknown_dir, 1)
  }
  exBlocked('claude', [path.join(exWork, 'pkg/sub')], exList)
  exBlocked('claude', [exWork], `${exWork}/\n`)
  exBlocked('claude', [path.join(exWork, 'gone/deeper')], exList)
  exBlocked('claude', [exWork], `  ${exWork}  \r\n`)
  exQueued('claude', [exSibling], exList)
  exQueued('claude', [path.join(exSibling, 'pkg')], exList)
  exQueued('claude', [`${exWork}-old`], exList)
  exBlocked('claude', [path.join(exLink, 'pkg')], exList)
  exBlocked('claude', [exWork], `${exLink}\n`)
  exBlocked('claude', [path.join(exWork, 'pkg')], `${path.join(exLink, 'pkg')}\n`)
  exQueued('claude', [exElsewhere], `# ${exElsewhere}\n`)
  const unknownNone = exCase('claude', [], exList)
  assert.equal(unknownNone.report.queued.length, 0, 'a session without a directory is skipped when a list exists')
  assert.equal(unknownNone.report.excluded, 1)
  assert.equal(unknownNone.report.excluded_unknown_dir, 1, JSON.stringify(unknownNone.report))
  for (const harness of exHarnesses.filter((name) => name !== 'claude')) assert.equal(exCase(harness, [], exList).report.excluded_unknown_dir, 1, harness)
  assert.equal(exCase('claude', [], null).report.queued.length, 1, 'an unknown directory is kept without a list')
  assert.equal(exCase('claude', [], '# only a comment\n\n').report.queued.length, 1, 'a list without entries excludes nothing')
  const relativeDir = exCase('claude', ['relative/dir'], exList)
  assert.equal(relativeDir.report.queued.length, 0)
  assert.equal(relativeDir.report.excluded_unknown_dir, 1)
  const hit = exBlocked('claude', [exWork], exList)
  assert.equal(hit.excluded_unknown_dir, 0)

  const exMention = exCase('claude', [exElsewhere], exList)
  assert.equal(exMention.report.queued.length, 1)
  const exMentionState = path.join(exBase, 'mention-state')
  assert.deepEqual(harvestLib.loadExclusions(exMentionState), { count: 0, dirs: [], mentions: [] }, 'a missing file is an empty list')
  const exUnreadable = [
    ['a directory', (file) => fs.mkdirSync(file)],
    ['a dangling symlink', (file) => fs.symlinkSync(path.join(exBase, 'missing-target'), file)],
    ['a relative entry', (file) => fs.writeFileSync(file, `${exWork}\nrelative/dir\n`)],
    ['a tilde entry', (file) => fs.writeFileSync(file, '~/work\n')],
    ['an inline comment', (file) => fs.writeFileSync(file, `${exWork}  # client\n`)],
    ['a single-space comment', (file) => fs.writeFileSync(file, `${exWork} # client\n`)],
    ['a glob star', (file) => fs.writeFileSync(file, `${exWork}/*\n`)],
    ['a glob question', (file) => fs.writeFileSync(file, `${exWork}/a?\n`)],
    ['a bracket class', (file) => fs.writeFileSync(file, `${exWork}/[x]\n`)],
    ['a brace list', (file) => fs.writeFileSync(file, `${exWork}/{a,b}\n`)],
    ['a NUL byte', (file) => fs.writeFileSync(file, `${exWork}\u0000x\n`)],
  ]
  const exStub = path.join(exBase, 'stub-distiller.sh')
  const exCounter = path.join(exBase, 'distiller-calls')
  fs.writeFileSync(exStub, `#!/bin/sh\ncat >/dev/null\necho call >> ${JSON.stringify(exCounter)}\nprintf SKIP\n`, { mode: 0o755 })
  const exCalls = () => { try { return fs.readFileSync(exCounter, 'utf8').split('\n').filter(Boolean).length } catch { return 0 } }
  const exEntry = (overrides) => ({ version: 1, harness: 'claude', session_id: 'x', source_ref: 'claude:x', score: 50, parts: {}, signals: {}, trust: 'untrusted-session-data', queued_at: new Date().toISOString(), excerpt: 'user: nothing special here', ...overrides })
  const exQueue = (queueState, name, entry) => {
    fs.mkdirSync(path.join(queueState, 'harvest/queue'), { recursive: true })
    fs.writeFileSync(path.join(queueState, 'harvest/queue', name), JSON.stringify(entry))
  }
  const exProcessed = (queueState, name) => JSON.parse(fs.readFileSync(path.join(queueState, 'harvest/processed', name), 'utf8'))
  for (const [label, make] of exUnreadable) {
    const badState = path.join(exBase, `bad-${label.replace(/\W+/g, '-')}`)
    exQueue(badState, 'claude-x-m0.json', exEntry({ cwd: exElsewhere, cwds: [exElsewhere] }))
    fs.mkdirSync(path.join(badState, 'harvest'), { recursive: true })
    make(path.join(badState, 'harvest/exclude'))
    const badEnv = { ALAMBIC_STATE_DIR: badState, ALAMBIC_HARVEST_DISTILLER: exStub }
    const lib = harvestLib.harvestDistill(vault, { distiller: exStub, stateDir: badState, env })
    assert.equal(lib.ok, false, `${label}: ${JSON.stringify(lib)}`)
    assert.match(lib.error, /exclude file/)
    const viaCli = cli(['harvest', 'distill', '--distiller', exStub], badEnv)
    assert.equal(viaCli.status, 1, `${label}: ${viaCli.stdout}${viaCli.stderr}`)
    assert.match(JSON.parse(viaCli.stdout).error, /exclude file/)
    assert.equal(exCalls(), 0, `${label}: the distiller must not run`)
    assert.deepEqual(fs.readdirSync(path.join(badState, 'harvest/queue')), ['claude-x-m0.json'], `${label}: the queue is untouched`)
    const scanRun = cli(['harvest', 'scan'], badEnv)
    assert.equal(scanRun.status, 1, `${label}: ${scanRun.stdout}`)
    assert.match(JSON.parse(scanRun.stdout).error, /exclude file/, label)
    const hookCase = exCase('claude', [exElsewhere], null)
    const hookRun = cli(['harvest', 'scan', '--session', hookCase.file], { ...hookCase.env, ...badEnv })
    assert.equal(hookRun.status, 1, `${label}: ${hookRun.stdout}`)
    assert.match(JSON.parse(hookRun.stdout).error, /exclude file/, label)
    assert.deepEqual(fs.readdirSync(path.join(badState, 'harvest/queue')), ['claude-x-m0.json'], `${label}: a failed scan queues nothing`)
    const statusRun = cli(['harvest', 'status'], badEnv)
    assert.equal(statusRun.status, 1, label)
  }

  const exState = path.join(exBase, 'distill-state')
  fs.mkdirSync(path.join(exState, 'harvest'), { recursive: true })
  exQueue(exState, 'claude-inside-m0.json', exEntry({ session_id: 'inside', cwd: path.join(exWork, 'pkg'), cwds: [exElsewhere, path.join(exWork, 'pkg')] }))
  exQueue(exState, 'claude-first-m0.json', exEntry({ session_id: 'first', cwd: exElsewhere, cwds: [exElsewhere, exWork] }))
  exQueue(exState, 'claude-keep-m0.json', exEntry({ session_id: 'keep', cwd: exElsewhere, cwds: [exElsewhere] }))
  exQueue(exState, 'claude-sibling-m0.json', exEntry({ session_id: 'sibling', cwd: exSibling, cwds: [exSibling], excerpt: `user: see ${exSibling}/a.ts:3 and ${exWork}2/b.ts:4` }))
  exQueue(exState, 'claude-oldcwd-m0.json', exEntry({ session_id: 'oldcwd', cwd: path.join(exWork, 'pkg') }))
  exQueue(exState, 'claude-oldmention-m0.json', exEntry({ session_id: 'oldmention', cwd: exElsewhere, excerpt: `user: look at ${exWork}/src/a.ts:3 please` }))
  exQueue(exState, 'claude-oldbare-m0.json', exEntry({ session_id: 'oldbare', cwd: exElsewhere, excerpt: `user: the folder is ${exWork}` }))
  exQueue(exState, 'claude-oldunknown-m0.json', exEntry({ session_id: 'oldunknown', cwd: null }))
  exQueue(exState, 'claude-nodir-m0.json', exEntry({ session_id: 'nodir', cwds: [] }))
  exQueue(exState, 'claude-oldother-m0.json', exEntry({ session_id: 'oldother', cwd: exElsewhere }))
  fs.writeFileSync(path.join(exState, 'harvest/exclude'), exList)
  const exDry = harvestLib.harvestDistill(vault, { distiller: exStub, stateDir: exState, env, dryRun: true })
  assert.equal(exDry.excluded, 7, JSON.stringify(exDry))
  assert.equal(fs.readdirSync(path.join(exState, 'harvest/queue')).length, 10, 'a dry run retires nothing')
  assert.equal(exCalls(), 0)
  const exRun = harvestLib.harvestDistill(vault, { distiller: exStub, stateDir: exState, env, max: 2 })
  assert.equal(exRun.ok, true, JSON.stringify(exRun))
  assert.equal(exRun.excluded, 7, JSON.stringify(exRun))
  assert.equal(exRun.excluded_unknown_dir, 2, JSON.stringify(exRun))
  assert.equal(exCalls(), 2, 'excluded entries are retired before the batch is cut, so kept ones still reach the model')
  assert.equal(exRun.skipped, 2)
  const exLeft = fs.readdirSync(path.join(exState, 'harvest/queue')).sort()
  assert.equal(exLeft.length, 1, JSON.stringify(exLeft))
  for (const name of ['claude-inside-m0.json', 'claude-first-m0.json', 'claude-oldcwd-m0.json', 'claude-oldmention-m0.json', 'claude-oldbare-m0.json', 'claude-oldunknown-m0.json', 'claude-nodir-m0.json']) {
    const processed = exProcessed(exState, name)
    assert.equal(processed.status, 'excluded', name)
    assert.equal(processed.cwd, null, 'a retired exclusion keeps no directory')
    assert.deepEqual(processed.cwds, [])
    assert.equal('excerpt' in processed, false)
  }
  const exAfter = harvestLib.harvestDistill(vault, { distiller: exStub, stateDir: exState, env })
  assert.equal(exAfter.excluded, 0)
  assert.equal(exCalls(), 3)
  assert.equal(fs.readdirSync(path.join(exState, 'harvest/queue')).length, 0)

  const exDigestState = path.join(exBase, 'digest-state')
  fs.mkdirSync(path.join(exDigestState, 'harvest'), { recursive: true })
  exQueue(exDigestState, 'claude-drop-m0.json', exEntry({ session_id: 'drop', cwd: exWork, cwds: [exWork], score: 90 }))
  exQueue(exDigestState, 'claude-mention-m0.json', exEntry({ session_id: 'mention', cwd: exElsewhere, excerpt: `user: see ${exWork}/a.ts:1`, score: 80 }))
  exQueue(exDigestState, 'claude-nodir-m0.json', exEntry({ session_id: 'nodir', cwd: null, score: 70 }))
  exQueue(exDigestState, 'claude-keep-m0.json', exEntry({ session_id: 'keep', cwd: exElsewhere, cwds: [exElsewhere], score: 10 }))
  fs.writeFileSync(path.join(exDigestState, 'harvest/exclude'), exList)
  const exDigestOut = path.join(exBase, 'digest-out/digest.json')
  const exDigest = harvestLib.harvestDigest(vault, { out: exDigestOut, stateDir: exDigestState })
  assert.equal(exDigest.count, 1, JSON.stringify(exDigest))
  assert.equal(exDigest.excluded, 3)
  assert.equal(exDigest.excluded_unknown_dir, 1)
  assert.deepEqual(JSON.parse(fs.readFileSync(exDigestOut, 'utf8')).entries.map((item) => item.source_ref), ['claude:x'])
  assert.equal(JSON.parse(fs.readFileSync(exDigestOut, 'utf8')).entries[0].name, 'claude-keep-m0.json')
  assert.equal(fs.readdirSync(path.join(exDigestState, 'harvest/queue')).length, 4, 'digest leaves the queue as it was')
  for (const [label, make] of exUnreadable) {
    const badDigestState = path.join(exBase, `digest-bad-${label.replace(/\W+/g, '-')}`)
    exQueue(badDigestState, 'claude-x-m0.json', exEntry({ cwd: exElsewhere, cwds: [exElsewhere] }))
    fs.mkdirSync(path.join(badDigestState, 'harvest'), { recursive: true })
    make(path.join(badDigestState, 'harvest/exclude'))
    const badOut = path.join(exBase, `digest-bad-out-${label.replace(/\W+/g, '-')}/d.json`)
    const refusedDigest = cli(['harvest', 'digest', '--out', badOut], { ALAMBIC_STATE_DIR: badDigestState })
    assert.notEqual(refusedDigest.status, 0, label)
    assert.match(refusedDigest.stderr, /exclude file/, label)
    assert.equal(fs.existsSync(path.dirname(badOut)), false, `${label}: no digest file or directory is created`)
    assert.deepEqual(fs.readdirSync(path.join(badDigestState, 'harvest/queue')), ['claude-x-m0.json'])
  }

  const exDots = path.join(exBase, 'dots-state')
  fs.mkdirSync(path.join(exDots, 'harvest'), { recursive: true })
  fs.writeFileSync(path.join(exDots, 'harvest/exclude'), `${exWork}\n${path.join(home, 'proj')}\n`)
  const exAdd = (name, text) => exQueue(exDots, `claude-${name}-m0.json`, exEntry({ session_id: name, cwd: exElsewhere, cwds: [exElsewhere], excerpt: `user: ${text}` }))
  const exSpell = ['tilde', 'envvar', 'braced']
  exAdd('dot', `the folder is ${exWork}.`)
  exAdd('dots', `the folder is ${exWork}...`)
  exAdd('comma', `(${exWork}), then`)
  exAdd('tilde', 'see ~/proj/a.ts:3')
  exAdd('envvar', 'see $HOME/proj/a.ts:3')
  exAdd('braced', 'see ${HOME}/proj/a.ts:3')
  exAdd('keepts', `open ${exWork}.ts`)
  exAdd('keep2', `open ${exWork}2/a`)
  exAdd('keeptilde', 'see ~/proj2/a.ts:3')
  exAdd('keepdots', `read ...${exElsewhere}.`)
  const exBefore = exCalls()
  const exDotRun = harvestLib.harvestDistill(vault, { distiller: exStub, stateDir: exDots, env })
  assert.equal(exDotRun.excluded, 6, JSON.stringify(exDotRun))
  assert.equal(exCalls() - exBefore, 4, 'only the four unrelated excerpts reach the distiller')
  for (const name of ['dot', 'dots', 'comma', ...exSpell]) assert.equal(exProcessed(exDots, `claude-${name}-m0.json`).status, 'excluded', name)
  assert.equal(harvestLib.pathMentioned(`at ${exWork}.`, exWork, 'linux'), true)
  assert.equal(harvestLib.pathMentioned(`at ${exWork}...`, exWork, 'linux'), true)
  assert.equal(harvestLib.pathMentioned(`at ${exWork}.ts`, exWork, 'linux'), false)
  assert.equal(harvestLib.pathMentioned(`at ${exWork}2`, exWork, 'linux'), false)
  assert.equal(harvestLib.pathMentioned(`at...${exWork}/a`, exWork, 'linux'), true)
  assert.equal(harvestLib.pathMentioned(`at x${exWork}/a`, exWork, 'linux'), true)
  assert.equal(harvestLib.pathInside('/Vol/Work/pkg', '/vol/work', 'darwin'), true)
  assert.equal(harvestLib.pathInside('/Vol/Work/pkg', '/vol/work', 'linux'), false)
  assert.equal(harvestLib.pathInside('/Vol/Work2', '/vol/work', 'darwin'), false)
  assert.equal(harvestLib.pathMentioned('see /Vol/Work/a.ts:3', '/vol/work', 'darwin'), true)
  assert.equal(harvestLib.pathMentioned('see /Vol/Work/a.ts:3', '/vol/work', 'linux'), false)
  assert.equal(harvestLib.pathMentioned('see /Vol/Work2/a.ts:3', '/vol/work', 'darwin'), false)
  for (const [text, expected] of [[`-I${exWork}/include`, true], [`-C${exWork}`, true], [`--dir=${exWork}`, true], [`cd ${exWork}`, true], [`-L ${exWork}/lib`, true], [`/x${exWork}`, false], [`/x${exWork}/a`, false], [`/x/y.z${exWork}`, false], [`rel${exWork}`, true]]) {
    assert.equal(harvestLib.pathMentioned(text, exWork, 'linux'), expected, text)
  }
  const exFlag = path.join(exBase, 'flag-state')
  fs.mkdirSync(path.join(exFlag, 'harvest'), { recursive: true })
  fs.writeFileSync(path.join(exFlag, 'harvest/exclude'), `${exWork}\n`)
  for (const [name, text] of [['flagi', `gcc -I${exWork}/include`], ['flagc', `git -C${exWork} status`], ['flagd', `tool --dir=${exWork}/x`]]) exQueue(exFlag, `claude-${name}-m0.json`, exEntry({ session_id: name, cwd: exElsewhere, cwds: [exElsewhere], excerpt: `user: ${text}` }))
  exQueue(exFlag, 'claude-prefixed-m0.json', exEntry({ session_id: 'prefixed', cwd: exElsewhere, cwds: [exElsewhere], excerpt: `user: open /x${exWork}/a` }))
  const exFlagRun = harvestLib.harvestDistill(vault, { distiller: exStub, stateDir: exFlag, env })
  assert.equal(exFlagRun.excluded, 3, JSON.stringify(exFlagRun))
  const exOddDir = path.join(exBase, 'Proj #1')
  const exOddBrackets = path.join(exBase, 'we{ird}[x]*?')
  fs.mkdirSync(path.join(exOddDir, 'src'), { recursive: true })
  fs.mkdirSync(exOddBrackets)
  exBlocked('claude', [path.join(exOddDir, 'src')], `${exOddDir}\n`)
  exBlocked('claude', [exOddBrackets], `${exOddBrackets}\n`)
  exQueued('claude', [exElsewhere], `${exOddDir}\n${exOddBrackets}\n`)
  assert.throws(() => { const odd = path.join(exBase, 'oddstate'); fs.mkdirSync(path.join(odd, 'harvest'), { recursive: true }); fs.writeFileSync(path.join(odd, 'harvest/exclude'), `${exBase}/missing #1\n`); harvestLib.loadExclusions(odd) }, /malformed/, 'the same shape is refused when the directory does not exist')
  const exHomeState = path.join(exBase, 'home-state')
  fs.mkdirSync(path.join(exHomeState, 'harvest'), { recursive: true })
  fs.writeFileSync(path.join(exHomeState, 'harvest/exclude'), `${exBase}/home/proj\n`)
  const exHomeEnv = { HOME: `${exBase}/HOME` }
  assert.ok(harvestLib.loadExclusions(exHomeState, exHomeEnv, 'darwin').mentions.includes('~/proj'), 'darwin compares HOME case-insensitively')
  assert.equal(harvestLib.loadExclusions(exHomeState, exHomeEnv, 'linux').mentions.includes('~/proj'), false)
  const nfd = 'café'
  const nfc = 'café'
  assert.equal(harvestLib.pathInside(`/v/${nfd}/x`, `/v/${nfc}`, 'darwin'), true)
  assert.equal(harvestLib.pathInside(`/v/${nfd}/x`, `/v/${nfc}`, 'linux'), false)
  assert.equal(harvestLib.pathMentioned(`see /v/${nfd}/x.ts:1`, `/v/${nfc}`, 'darwin'), true)
  assert.equal(harvestLib.pathMentioned(`see /v/${nfd}/x.ts:1`, `/v/${nfc}`, 'linux'), false)
  const exRescan = exCase('claude', [exWork], exList)
  const exRescanAgain = harvestLib.harvestScan(vault, { harnesses: ['claude'], stateDir: exRescan.state, env: exRescan.env })
  assert.equal(exRescanAgain.excluded, 0, 'an unchanged excluded session is not counted again')

  const exQueuedFirst = exCase('claude', [path.join(exWork, 'pkg')], null)
  assert.equal(exQueuedFirst.report.queued.length, 1)
  const exQueuedEntry = JSON.parse(fs.readFileSync(path.join(exQueuedFirst.state, 'harvest/queue', exQueuedFirst.report.queued[0].name), 'utf8'))
  assert.deepEqual(exQueuedEntry.cwds, [path.join(exWork, 'pkg')], 'queue entries carry the directory list')
  fs.writeFileSync(path.join(exQueuedFirst.state, 'harvest/exclude'), exList)
  const exLate = harvestLib.harvestDistill(vault, { distiller: exStub, stateDir: exQueuedFirst.state, env })
  assert.equal(exLate.excluded, 1, 'an entry queued before the directory was listed is retired')
  assert.equal(exCalls(), exBefore + 5)

  const exCounted = cli(['harvest', 'status'], { ALAMBIC_STATE_DIR: exQueuedFirst.state })
  assert.equal(exCounted.status, 0, exCounted.stderr)
  assert.equal(JSON.parse(exCounted.stdout).exclusion_entries, 1)
  assert.equal(exCounted.stdout.includes(exBase), false, 'status never prints an excluded path')
  assert.equal(JSON.parse(cli(['harvest', 'status'], { ALAMBIC_STATE_DIR: path.join(exBase, 'none') }).stdout).exclusion_entries, 0)
  const exMultiState = exCase('claude', [exElsewhere], `# one\n${exWork}\n\n${exSibling}\n`).state
  assert.equal(JSON.parse(cli(['harvest', 'status'], { ALAMBIC_STATE_DIR: exMultiState }).stdout).exclusion_entries, 2)
  const hookInside = exCase('claude', [exWork], null)
  const exHook = cli(['harvest', 'scan', '--session', hookInside.file], { ...hookInside.env, ALAMBIC_STATE_DIR: exQueuedFirst.state })
  assert.equal(JSON.parse(exHook.stdout).excluded, 1, 'the session hook path applies the list')
  assert.equal(exHook.status, 0)
  assert.equal(fs.readdirSync(path.join(exQueuedFirst.state, 'harvest/queue')).length, 0)

  assert.equal(isPortableSourceScheme('muse:abc'), true, 'muse: is a portable source scheme')
  assert.ok(scanUnsafe('/home/u/.local/share/muse/sessions/x.jsonl').includes('raw_transcript_path'), 'a muse session path is a raw transcript')
  const museDraft = path.join(vault, 'docs/inbox/ai/muse-source.md')
  fs.mkdirSync(path.dirname(museDraft), { recursive: true })
  fs.writeFileSync(museDraft, `---
type: finding
status: draft
summary: "A muse session source stays inspectable without a local file."
sources:
  - "muse:abc"
tags:
  - harvest
---

# Muse source

${'Durable note text. '.repeat(20)}
`)
  const museJudged = judgeFreeformNote(vault, museDraft)
  assert.equal(museJudged.oracles.sources_inspectable, true, `a draft whose only source is muse:abc must be inspectable ${JSON.stringify(museJudged.oracles)}`)
  console.log('harvest: ok')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
