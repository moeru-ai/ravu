import type { NewEntry } from '@ravu/journal'

import type { Ravu } from '../loop/types'
import type { McpHandle, McpOptions } from './types'

import { systemClock } from '../host/clock'
import { resourceTools } from './resources'
import { createServers, resolveServers } from './servers'

export { checkServerName } from './names'
export { enabledServers } from './servers'
export type { McpHandle, McpOptions, McpServerConfig, McpSkill } from './types'

export const mcp = async (options: McpOptions): Promise<McpHandle> => {
  const clock = options.clock ?? systemClock
  const connectorStore = options.connectorStore
  let commit: Ravu['commit'] | undefined
  const beforeSetup: NewEntry[] = []
  const record = async (entries: NewEntry[]): Promise<unknown> => {
    if (commit === undefined) {
      beforeSetup.push(...entries)
      return
    }
    return commit(entries)
  }
  const servers = createServers({
    clock,
    mcp: options,
    record,
  })

  const close = servers.close

  const wanted = resolveServers(options.mcpServers, connectorStore)
  const resources = resourceTools(servers.capabilities, options.callTimeoutMs)

  try {
    await servers.connectInitial(wanted)
  }
  catch (error) {
    await close()
    throw error
  }

  const plugin: McpHandle['plugin'] = {
    context: () => servers.instructions(),
    name: 'ravu/mcp',
    setup: async (ravu) => {
      commit = ravu.commit
      if (beforeSetup.length > 0)
        await commit(beforeSetup.splice(0))
      servers.startEvents()
      ravu.on('erase', servers.erase)
      return async () => {
        await close()
        commit = undefined
      }
    },
    tools: () => servers.capabilities().length === 0
      ? servers.tools()
      : [
          ...servers.tools(),
          ...resources,
        ],
  }

  return {
    close,
    connectServer: servers.connect,
    disconnectServer: servers.disconnect,
    plugin,
    skills: servers.skills,
  }
}
