import type { Plugin } from '@ravu/core'

import { defineKey } from 'injeca'

export const BACKENDS = [
  'local',
  'docker',
  'ssh',
] as const

export type Backend = typeof BACKENDS[number]

export interface Shell extends Plugin {
  run: (command: string) => Promise<string>
}

export interface ShellBackend {
  /** Sends what changed on this machine to the one her commands run on, before a command. */
  beforeCommand?: () => Promise<void> | void
  /** Brings back what changed there, after 300 seconds without a command and when RAVU stops. */
  cleanup?: () => Promise<void> | void
  contained: boolean
  /** Reads a file on the machine her commands run on, when that is not this machine. */
  readFile?: (path: string) => Promise<Uint8Array>
  spawn: (command: string, cwd: string, tty: boolean) => { argv: string[], env: Record<string, string> }
}

export const backendOf = (options: Record<string, unknown>): Backend | undefined =>
  BACKENDS.find(name => name === options.backend)

export const shellKey = defineKey<Shell>('@ravu/plugin-shell')

export const shellBackendKey = (name: string) => defineKey<ShellBackend>(`@ravu/plugin-shell/shell-backend:${name}`)
