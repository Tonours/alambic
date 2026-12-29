const COMMANDS = {
  query: {
    flags: ['--json', '--explain', '--include-docs'],
    values: ['--limit'],
    usage: 'query [--json] [--explain] [--include-docs] [--limit N] [--] <terms>',
  },
  context: {
    flags: ['--json', '--explain', '--include-docs', '--l0'],
    values: ['--max-tokens'],
    usage: 'context [--json] [--explain] [--include-docs] [--max-tokens N] [--l0] [--] <terms>',
  },
  session: {
    flags: ['--json', '--l0', '--attention'],
    values: ['--max-tokens'],
    usage: 'session [--json] [--max-tokens N] [--l0] [--attention] [--] <question>',
  },
}

const HELP = ['--help', '-h']

export function optionArgs(args) {
  const end = args.indexOf('--')
  return end < 0 ? args : args.slice(0, end)
}

export function asksHelp(args) {
  return optionArgs(args).some((arg) => HELP.includes(arg))
}

/**
 * Options are read before the first `--`; everything after it is query text.
 * An unknown option is refused even next to `--help`, so a typo never exits 0.
 * `options` holds only what was given, so callers keep their own defaults.
 */
export function parseRetrievalArgs(command, args, cli = 'alambic') {
  const spec = COMMANDS[command]
  const usage = `usage: ${cli} ${spec.usage}`
  const head = optionArgs(args)
  const literal = args.slice(head.length + 1)

  const refuse = (arg) => { throw new Error(`unknown option '${arg}'\n${usage}`) }
  const options = {}
  // Flags go first: `--max-tokens --json 200` has always read 200 as the value.
  let rest = head.filter((arg) => {
    if (HELP.includes(arg)) return false
    if (!spec.flags.includes(arg)) return true
    options[arg] = true
    return false
  })
  for (const name of spec.values) {
    for (let index = rest.indexOf(name); index >= 0; index = rest.indexOf(name)) {
      const value = rest[index + 1]
      if (value === name) { // no value given here: the next occurrence carries it
        rest = rest.toSpliced(index, 1)
        continue
      }
      if (value?.startsWith('-') && !Number.isFinite(Number(value))) refuse(value)
      if (!(name in options)) options[name] = value
      rest = rest.toSpliced(index, 2)
    }
  }
  const unknown = rest.find((arg) => arg.startsWith('-'))
  if (unknown !== undefined) refuse(unknown)
  return { help: asksHelp(args), usage, options, query: [...rest, ...literal].join(' ') }
}
