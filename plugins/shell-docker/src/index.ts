import type { PluginModule } from '@ravu/core'
import type { McpHandle, McpServerConfig } from '@ravu/core/mcp'
import type { ShellBackend } from '@ravu/plugin-shell'

import { mcpHandleKey } from '@ravu/core'
import { computerUse, shellBackendKey } from '@ravu/plugin-shell'
import { z } from 'zod'

import { containerName, containerRuntime, dockerEnvironment, startDockerShell, stopDockerShell } from './docker'

export { buildImages, containerName, containerRuntime, createArgs, desktopImage, dockerEnvironment, execArgs, hasImage, IMAGE, imageOf, shellImage, startDockerShell, stopDockerShell } from './docker'

const optionsSchema = z.strictObject({
  cua: z.boolean().default(true),
  display: z.boolean().default(false),
  env: z.record(z.string(), z.string()).default({}),
})

export interface DockerOptions {
  cua?: boolean
  dataHome: string
  display?: boolean
  env: Record<string, string>
  mcp?: McpHandle
  workspace: string
}

export const cuaDriverServer = (runtime: string, dataHome: string): McpServerConfig => ({
  args: [
    'exec',
    '--interactive',
    containerName(dataHome),
    'env',
    'DISPLAY=:1',
    'DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session',
    'cua-driver',
    'mcp',
  ],
  command: runtime,
})

export const dockerBackend = (options: DockerOptions): ShellBackend => {
  let exec: ReturnType<typeof startDockerShell> | undefined
  let runtime: string | undefined
  const cua = computerUse(options.display === true && options.cua !== false
    ? options.mcp
    : undefined)

  return {
    beforeCommand: async () => {
      if (exec !== undefined)
        return
      runtime = containerRuntime()
      if (runtime === undefined)
        throw new Error('her shell is set to docker, but none of docker, podman or nerdctl is installed')
      exec = startDockerShell({ ...options, runtime })
      await cua.connect(cuaDriverServer(runtime, options.dataHome))
    },
    cleanup: async () => {
      if (exec === undefined || runtime === undefined)
        return
      await cua.disconnect()
      exec = undefined
      stopDockerShell({ dataHome: options.dataHome, runtime })
    },
    contained: true,
    spawn: (command, cwd, tty) => {
      if (exec === undefined)
        throw new Error('her docker shell has no container; send nothing before a command has opened one')
      return {
        argv: exec(command, cwd, tty),
        env: dockerEnvironment(),
      }
    },
  }
}

const shellDockerModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = optionsSchema.parse(options ?? {})
  provide(shellBackendKey('docker'), {
    build: ({ dependsOn }) => {
      const { workspace } = dependsOn.settings
      if (workspace === undefined)
        throw new Error('Her docker shell needs a workspace.')
      return dockerBackend({
        cua: parsed.cua,
        dataHome: dependsOn.settings.home,
        display: parsed.display,
        env: parsed.env,
        mcp: dependsOn.mcp,
        workspace,
      })
    },
    dependsOn: {
      mcp: mcpHandleKey,
      settings: keys.settings,
    },
  })
}

export default shellDockerModule
