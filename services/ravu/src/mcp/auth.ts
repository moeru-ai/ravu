import type { SetupTerminal } from '@ravu/setup'

import type { RavuHome } from '../config'
import type { ServerEntry } from './servers'

import { log, select, text } from '@clack/prompts'
import { signIn } from '@ravu/core/mcp'
import { ask } from '@ravu/setup'

import { isWebAddress } from '../config'
import { connectorStore, serverEntries, warnRunning } from './servers'

export interface AuthOptions {
  name?: string
  terminal?: SetupTerminal
}

const pickServer = async (terminal: SetupTerminal, entries: (ServerEntry & { url: string })[]): Promise<ServerEntry & { url: string }> => ask(select({
  ...terminal,
  message: 'Server to sign in to',
  options: entries.map(entry => ({ label: entry.name, value: entry })),
}))

const signInTo = async (home: RavuHome, terminal: SetupTerminal, entry: ServerEntry & { url: string }): Promise<void> => {
  const signedIn = await signIn(connectorStore(home), entry.name, entry.url, {
    ask: async signal => ask(text({
      ...terminal,
      message: 'Paste the address the browser landed on, or press Enter to wait here',
      signal,
      validate: value => value === undefined || value.trim() === '' || isWebAddress(value.trim())
        ? undefined
        : 'Paste the full address the browser landed on.',
    })),
    show: url => log.info(`Log in to '${entry.name}' at ${url.href}`, { output: terminal.output }),
  })
  if (signedIn) {
    log.success(`Signed in to '${entry.name}'.`, { output: terminal.output })
    warnRunning(home, terminal, 'Restart her to apply the sign-in.')
  }
  else {
    log.success(`'${entry.name}' connected without a sign-in.`, { output: terminal.output })
  }
}

export const authCommand = async (home: RavuHome, options: AuthOptions = {}): Promise<void> => {
  const terminal = options.terminal ?? {}
  const remote = serverEntries(home)
    .filter((entry): entry is ServerEntry & { url: string } => entry.remote && entry.url !== undefined && !entry.disabled)
  if (options.name !== undefined) {
    const named = remote.find(entry => entry.name === options.name)
    if (named === undefined)
      throw new Error(`'${options.name}' is not a remote MCP server.`)
    await signInTo(home, terminal, named)
    return
  }
  const needing = remote.filter(entry => !entry.signedIn)
  if (needing.length === 0) {
    log.info('No remote MCP server needs a sign-in.', { output: terminal.output })
    return
  }
  await signInTo(home, terminal, needing.length === 1
    ? needing[0]
    : await pickServer(terminal, needing))
}
