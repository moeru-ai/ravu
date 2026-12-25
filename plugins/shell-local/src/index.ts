import type { PluginModule } from '@ravu/core'
import type { ShellBackend } from '@ravu/plugin-shell'

import { attachmentsDirectory } from '@ravu/core'
import { shellBackendKey } from '@ravu/plugin-shell'
import { z } from 'zod'

const optionsSchema = z.strictObject({
  env: z.record(z.string(), z.string()).default({}),
})

export interface LocalOptions {
  attachments: string
  env: Record<string, string>
}

export const localBackend = ({ attachments, env }: LocalOptions): ShellBackend => ({
  contained: false,
  spawn: (command, _cwd, tty) => ({
    argv: [
      'bash',
      '-c',
      command,
    ],
    env: {
      ...env,
      ATTACHMENTS: attachments,
      TERM: tty
        ? 'xterm-256color'
        : 'dumb',
    },
  }),
})

const shellLocalModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = optionsSchema.parse(options ?? {})
  provide(shellBackendKey('local'), {
    build: ({ dependsOn }) => localBackend({
      attachments: attachmentsDirectory(dependsOn.settings.home),
      env: parsed.env,
    }),
    dependsOn: {
      settings: keys.settings,
    },
  })
}

export default shellLocalModule
