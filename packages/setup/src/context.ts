import type { CANCEL_SYMBOL } from '@clack/prompts'

import type { SetupConfig, SetupContext, SetupFiles, SetupFlags, SetupHome, SetupTerminal } from './setup'

import process from 'node:process'

import { isCancel, isTTY, log, password, spinner } from '@clack/prompts'
import { errorMessageFrom } from '@moeru/std/error'

export class Cancelled extends Error {
  constructor() {
    super('Cancelled.')
  }
}

export const ask = async <T>(prompt: Promise<T | typeof CANCEL_SYMBOL>): Promise<T> => {
  const value = await prompt
  if (isCancel(value))
    throw new Cancelled()
  return value
}

export const withSpinner = async <T>(terminal: SetupTerminal, message: string, work: (update: (next: string) => void) => Promise<T>): Promise<T> => {
  const output = terminal.output ?? process.stdout
  const spin = isTTY(output)
    ? spinner({ output })
    : undefined
  spin?.start(message)
  try {
    return await work(next => spin === undefined
      ? log.info(next, { output })
      : spin.message(next))
  }
  finally {
    spin?.clear()
  }
}

export const askSecret = async (
  terminal: SetupTerminal,
  label: string,
  existing: string | undefined,
  noun: string,
  emptyHint: string,
  verify: (value: string) => Promise<string>,
  allowEmpty = false,
): Promise<string> => {
  for (;;) {
    const value = await ask(password({
      ...terminal,
      message: existing === undefined
        ? label
        : `${label}, or press Enter to keep the one there`,
    }))
    if (value === '' && existing !== undefined)
      return existing
    if (value === '' && !allowEmpty) {
      log.error(emptyHint, { output: terminal.output })
      continue
    }
    try {
      log.success(await withSpinner(terminal, `Checking the ${noun}`, async () => verify(value)), { output: terminal.output })
      return value
    }
    catch (error) {
      log.error(`That ${noun} did not work: ${errorMessageFrom(error) ?? String(error)}`, { output: terminal.output })
    }
  }
}

export interface SetupContextOptions<Config extends SetupFiles = SetupConfig> {
  config: Config
  connect?: (provider: string) => Promise<void>
  flags?: SetupFlags
  force?: boolean
  home?: SetupHome
  terminal?: SetupTerminal
}

export const createSetupContext = <Config extends SetupFiles>({ config, connect, flags, force, home, terminal = {} }: SetupContextOptions<Config>): SetupContext<Config> => ({
  ask,
  askSecret: async (label, existing, noun, emptyHint, verify) => askSecret(terminal, label, existing, noun, emptyHint, verify),
  config,
  connect: connect ?? (async () => {
    throw new Error('This setup asks for no model provider')
  }),
  flags: flags ?? {},
  force: force === true,
  home: home as SetupContext<Config>['home'],
  terminal,
  withSpinner: async (message, work) => withSpinner(terminal, message, work),
})
