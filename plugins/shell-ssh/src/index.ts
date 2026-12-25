import type { PluginModule } from '@ravu/core'
import type { McpHandle } from '@ravu/core/mcp'
import type { ShellBackend } from '@ravu/plugin-shell'

import { homedir } from 'node:os'
import { join } from 'node:path'

import { attachmentsDirectory, mcpHandleKey } from '@ravu/core'
import { computerUse, shellBackendKey } from '@ravu/plugin-shell'
import { z } from 'zod'

import { cuaDriverServer, sshBackend } from './ssh'

export { cuaDriverServer, sshArgs, sshBackend } from './ssh'

export const sshOptionsSchema = z.strictObject({
  cua: z.string().min(1).optional(),
  host: z.string().min(1),
  identity_file: z.string().min(1).transform(path => path.startsWith('~/')
    ? join(homedir(), path.slice(2))
    : path).optional(),
  port: z.number().int().min(1).max(65_535).default(22),
  user: z.string().min(1),
})

export interface ShellSshOptions {
  attachments: string
  cua?: string
  host: string
  identityFile?: string
  mcp?: McpHandle
  port: number
  user: string
  workspace: string
}

export const shellSshBackend = ({ attachments, cua, host, identityFile, mcp, port, user, workspace }: ShellSshOptions): ShellBackend => {
  const config = {
    host,
    ...(identityFile === undefined
      ? {}
      : { identityFile }),
    port,
    user,
  }
  const backend = sshBackend({ attachments, config, workspace })
  const computer = computerUse(cua === undefined
    ? undefined
    : mcp)
  return {
    contained: false,
    ...backend,
    beforeCommand: async () => {
      await backend.beforeCommand()
      if (cua !== undefined)
        await computer.connect(cuaDriverServer(config, cua))
    },
    cleanup: async () => {
      await computer.disconnect()
      await backend.cleanup()
    },
  }
}

const shellSshModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = sshOptionsSchema.parse(options ?? {})
  provide(shellBackendKey('ssh'), {
    build: ({ dependsOn }) => {
      const { workspace } = dependsOn.settings
      if (workspace === undefined)
        throw new Error('Her shell over ssh needs a workspace.')
      return shellSshBackend({
        attachments: attachmentsDirectory(dependsOn.settings.home),
        ...(parsed.cua === undefined
          ? {}
          : { cua: parsed.cua }),
        host: parsed.host,
        ...(parsed.identity_file === undefined
          ? {}
          : { identityFile: parsed.identity_file }),
        mcp: dependsOn.mcp,
        port: parsed.port,
        user: parsed.user,
        workspace,
      })
    },
    dependsOn: {
      mcp: mcpHandleKey,
      settings: keys.settings,
    },
  })
}

export default shellSshModule
