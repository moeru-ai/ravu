import type { Journal } from '@ravu/journal'

import type { Clock } from '../host/clock'
import type { PluginModule } from '../host/host'
import type { Manifests } from '../host/keys'
import type { Plugin, Ravu } from '../loop/types'
import type { McpHandle } from '../mcp'

import { optional } from 'injeca'

import { mcpHandleKey } from '../mcp'
import { ensureWorkspace } from '../workspace'
import { catalog } from './catalog'
import { foldReads } from './curation'
import { installSkills } from './install'

const skillsPlugin = ({ clock, configHome, disabledSkills, journal, manifests, mcp, workspace }: {
  clock: Clock
  configHome: string | undefined
  disabledSkills: readonly string[]
  journal: Pick<Journal, 'query'>
  manifests: Manifests
  mcp: McpHandle | undefined
  workspace: string | undefined
}): Plugin => {
  const reads = new Map<string, number>()
  return {
    context: () => catalog({
      clock,
      disabledSkills,
      mcpSkills: mcp?.skills() ?? [],
      reads,
      workspace,
    }),
    name: 'ravu/skills',
    setup: async (ravu: Ravu) => {
      installSkills(manifests, workspace, configHome)
      if (workspace === undefined)
        return
      ensureWorkspace(workspace)
      for (const entry of await journal.query({
        kinds: ['message'],
      }))
        foldReads(reads, entry)
      return ravu.on('message', (entry) => {
        foldReads(reads, entry)
      })
    },
  }
}

const skills: PluginModule = ({ keys, provide }) => {
  provide('@ravu/core/skills', {
    build: ({ dependsOn }) => skillsPlugin({
      clock: dependsOn.clock,
      configHome: dependsOn.settings.configHome,
      disabledSkills: dependsOn.settings.disabledSkills ?? [],
      journal: dependsOn.journal,
      manifests: dependsOn.manifests,
      mcp: dependsOn.mcp?.value,
      workspace: dependsOn.settings.workspace,
    }),
    dependsOn: {
      clock: keys.clock,
      journal: keys.journal,
      manifests: keys.manifests,
      mcp: optional(mcpHandleKey),
      settings: keys.settings,
    },
  })
}

export default skills
