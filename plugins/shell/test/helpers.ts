import type { Plugin, Ravu } from '@ravu/core'
import type { NewEntry } from '@ravu/journal'
import type { ExecutableTool } from '@xsai/text'

import type { ShellBackend } from '../src'

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'

import { shell } from '../src'

const cleanups: (() => void)[] = []

export const cleanupAll = (): void => {
  for (const cleanup of cleanups.splice(0))
    cleanup()
}

export const bashBackend = (extraEnv: Record<string, string> = {}): ShellBackend => ({
  contained: false,
  spawn: (command, _cwd, tty) => ({
    argv: ['bash', '-c', command],
    env: {
      ...extraEnv,
      LANG: 'C.UTF-8',
      PATH: env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      TERM: tty
        ? 'xterm-256color'
        : 'dumb',
      TMPDIR: tmpdir(),
    },
  }),
})

export interface ShellHarness {
  attachments: string
  call: (name: string, args: Record<string, unknown>) => Promise<string | unknown[]>
  directory: string
  entries: NewEntry[]
  plugin: Plugin
  stop: () => Promise<void>
  workspace: string
}

export const startShell = async (options: { backend?: ShellBackend, env?: Record<string, string>, secrets?: string[], workspace?: string } = {}): Promise<ShellHarness> => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-shell-'))
  const workspace = options.workspace ?? join(directory, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const attachments = join(directory, 'attachments')
  mkdirSync(attachments, { recursive: true })
  const entries: NewEntry[] = []
  const plugin = shell({
    attachments,
    backend: options.backend ?? bashBackend(options.env),
    secrets: options.secrets ?? [],
    workspace,
  })
  const ravu: Ravu = {
    commit: async (batch: NewEntry[]) => {
      entries.push(...batch)
      return []
    },
    journal: {
      query: async () => [],
    },
    on: () => () => {},
  }
  const cleanup = (await plugin.setup?.(ravu)) ?? (() => {})
  cleanups.push(() => {
    void cleanup()
    rmSync(directory, { force: true, recursive: true })
  })
  const tools = (plugin.tools?.() ?? []) as ExecutableTool[]
  return {
    attachments,
    call: async (name, args) => {
      const found = tools.find(candidate => candidate.name === name)
      if (found?.execute === undefined)
        throw new Error(`no tool ${name}`)
      const validation = await found.inputSchema.validate?.(args)
      if (validation?.issues !== undefined)
        throw new Error(validation.issues.map(issue => issue.message).join('; '))
      return found.execute(validation?.value ?? args, {
        callId: crypto.randomUUID(),
      })
    },
    directory,
    entries,
    plugin,
    stop: async () => {
      await cleanup()
    },
    workspace,
  }
}

export const removeDirectory = (directory: string): void => {
  rmSync(directory, { force: true, recursive: true })
}

export const eventTexts = (entries: readonly NewEntry[]): string[] =>
  entries.flatMap(entry => entry.kind === 'event'
    ? [entry.data.text]
    : [])

export const sessionId = (text: string): string => {
  const match = /\[running; session id: ([^\]]+)\]/.exec(text)
  if (match === null)
    throw new Error(`no session id in ${JSON.stringify(text)}`)
  return match[1]
}
