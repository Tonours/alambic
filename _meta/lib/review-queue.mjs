import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { parseMarkdownText } from './frontmatter.mjs'
import { isSessionOrigin, planInboxText, readInboxReceipt, reviewInbox, reviewReasonError, sha256 } from './promotion-judge.mjs'

const INBOX = 'docs/inbox/ai'

/**
 * Line prompter over any readable. `ask` resolves to the next line, or to null
 * once the input has ended, so end of input can never read as an answer.
 * `discard` drops lines typed ahead, so they cannot answer a later prompt.
 */
export function createPrompter(input, output) {
  const rl = readline.createInterface({ input, output, terminal: Boolean(input.isTTY) })
  const queue = []
  let waiter = null
  let ended = false
  rl.on('line', (line) => {
    if (waiter) { const resolve = waiter; waiter = null; resolve(line) } else queue.push(line)
  })
  rl.on('close', () => {
    ended = true
    if (waiter) { const resolve = waiter; waiter = null; resolve(null) }
  })
  return {
    ask(prompt) {
      output.write(prompt)
      if (queue.length) return Promise.resolve(queue.shift())
      if (ended) return Promise.resolve(null)
      return new Promise((resolve) => { waiter = resolve })
    },
    discard() { queue.length = 0 },
    close() { rl.close() },
  }
}

const HIDDEN = new RegExp(`[\\p{Cc}\\p{Cf}\\p{Default_Ignorable_Code_Point}\\p{Zl}\\p{Zp}${String.fromCodePoint(0xfffd)}]`, 'gu')

/** Show control, format, bidi, invisible and replacement characters as visible escapes so a draft cannot repaint the terminal. */
export function displayText(text) {
  return String(text).replace(HIDDEN, (char) => (char === '\n' || char === '\t' ? char : `\\u{${char.codePointAt(0).toString(16)}}`))
}

function draftNames(root) {
  const dir = path.join(root, INBOX)
  let names = []
  try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  return names.filter((entry) => entry.isFile() && !entry.name.startsWith('.') && entry.name.endsWith('.md')).map((entry) => `${INBOX}/${entry.name}`).sort()
}

/** One read: the displayed bytes, their digest and their plan all come from `text`. */
function pendingView(root, relative, stateHome) {
  let text
  try { text = fs.readFileSync(path.join(root, relative), 'utf8') } catch { return null }
  if (!isSessionOrigin(parseMarkdownText(text).data, relative)) return null
  if (readInboxReceipt(stateHome, text)) return null
  return { text, sha256: sha256(text), plan: planInboxText(root, relative, text, { stateHome }) }
}

const planText = (plan) => displayText(`plan: ${plan.action}${plan.target ? ` ${plan.target}` : ''}\nreason: ${plan.reason}\ndiff: ${plan.diff_bytes} bytes`)
const MAX_CHANGES = 3
const ANSWERS = { a: 'a', accept: 'a', r: 'r', reject: 'r', s: 's', skip: 's', q: 'q', quit: 'q' }

/**
 * Walk session drafts that hold no valid receipt for their current bytes.
 * Every decision binds to the digest shown with the draft. Needs a human
 * terminal; end of input quits and writes nothing further. Everything derived
 * from a draft is escaped before it is printed.
 */
export async function runReviewQueue(root, { input, output, tty = false, stateHome } = {}) {
  if (!tty) throw new Error('review --queue needs a human terminal')
  const summary = { accepted: 0, rejected: 0, skipped: 0, quit: false }
  const prompter = createPrompter(input, output)
  const say = (text) => output.write(`${text}\n`)
  try {
    for (const relative of draftNames(root)) {
      const shown = displayText(relative)
      let changes = 0
      for (;;) {
        let view
        try {
          view = pendingView(root, relative, stateHome)
        } catch (error) {
          say(`skipped ${shown}: ${displayText(error.message)}`)
          break
        }
        if (!view) break
        say(`\n== ${shown}\nsha256: ${view.sha256}\n--- draft ---\n${displayText(view.text)}\n--- end of draft ${shown} sha256 ${view.sha256} ---\n${planText(view.plan)}`)
        await new Promise((resolve) => setImmediate(resolve))
        prompter.discard()
        const answer = await prompter.ask('[a]ccept, [r]eject, [s]kip or [q]uit? ')
        const choice = answer === null ? 'q' : ANSWERS[answer.trim().toLowerCase()]
        if (choice === 'q') { summary.quit = true; return summary }
        if (choice === 's') { summary.skipped += 1; break }
        if (choice !== 'a' && choice !== 'r') { say('answer accept, reject, skip or quit'); continue }
        const decision = choice === 'a' ? 'accept' : 'reject'
        let reason = null
        for (;;) {
          const line = await prompter.ask(`reason for ${decision}: `)
          if (line === null) { summary.quit = true; return summary }
          const problem = line.trim() ? reviewReasonError(line) : 'a reason is required'
          if (!problem) { reason = line; break }
          say(problem)
        }
        let archiveError = null
        try {
          reviewInbox(root, relative, { decision, reason, tty, stateHome, expectedSha256: view.sha256 })
        } catch (error) {
          if (error.code === 'draft-changed') {
            changes += 1
            if (changes >= MAX_CHANGES) { say(`skipped ${shown}: changed during review ${MAX_CHANGES} times`); break }
            say('the draft changed after it was shown; no receipt written, showing it again')
            continue
          }
          if (readInboxReceipt(stateHome, view.text)?.decision !== decision) {
            say(`not recorded: ${displayText(error.message)}`)
            break
          }
          archiveError = error
        }
        summary[decision === 'accept' ? 'accepted' : 'rejected'] += 1
        say(archiveError ? `recorded, archive failed: ${displayText(archiveError.message)}` : `${decision}ed ${shown}`)
        break
      }
    }
    return summary
  } finally {
    prompter.close()
  }
}
