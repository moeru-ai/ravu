import type { Readable, Writable } from 'node:stream'

import type { CANCEL_SYMBOL } from '@clack/prompts'

export interface SetupCheck {
  detail: string
  fix?: string
  status: 'fail' | 'pass' | 'warn'
}

export interface SetupConfig extends SetupFiles {
  options: (plugin: string) => Record<string, unknown>
  setEnabled: (plugin: string, enabled: boolean) => void
  setOptions: (plugin: string, options: Record<string, unknown>) => void
}

export interface SetupContext<Config extends SetupFiles = SetupConfig> {
  ask: <T>(prompt: Promise<T | typeof CANCEL_SYMBOL>) => Promise<T>
  askSecret: (label: string, existing: string | undefined, noun: string, emptyHint: string, verify: (value: string) => Promise<string>) => Promise<string>
  config: Config
  connect: (provider: string) => Promise<void>
  flags: SetupFlags
  force: boolean
  home: Config extends SetupConfig ? SetupHome : SetupHome | undefined
  terminal: SetupTerminal
  withSpinner: <T>(message: string, work: (update: (next: string) => void) => Promise<T>) => Promise<T>
}

/** The setup files a service owns: its config keys and its secrets. */
export interface SetupFiles {
  environment: Record<string, string | undefined>
  set: (keys: Record<string, unknown>) => void
  setSecret: (name: string, value: string) => void
}

export interface SetupFlags {
  baseUrl?: string
  model?: string
  provider?: readonly string[]
}

export interface SetupHome {
  config: string
  data: string
  fromEnv: boolean
}

export interface SetupModule {
  check: (context: SetupContext) => Promise<SetupCheck>
  step: (context: SetupContext) => Promise<void>
}

export interface SetupTerminal {
  input?: Readable
  output?: Writable
}
