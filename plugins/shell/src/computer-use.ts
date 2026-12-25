import type { McpHandle, McpServerConfig } from '@ravu/core/mcp'

import { errorMessageFrom } from '@moeru/std/error'

const NAMESPACE = 'cua'

export const computerUse = (mcp: Pick<McpHandle, 'connectServer' | 'disconnectServer'> | undefined): {
  connect: (config: McpServerConfig) => Promise<void>
  disconnect: () => Promise<void>
} => {
  let connected = false
  let tried = false
  return {
    connect: async (config) => {
      if (mcp === undefined || tried)
        return
      tried = true
      try {
        await mcp.connectServer(NAMESPACE, config)
        connected = true
      }
      catch (error) {
        console.warn('[ravu/shell] cua-driver did not start:', errorMessageFrom(error))
      }
    },
    disconnect: async () => {
      tried = false
      if (!connected || mcp === undefined)
        return
      connected = false
      await mcp.disconnectServer(NAMESPACE).catch((error: unknown) => {
        console.warn('[ravu/shell] cua-driver did not stop:', errorMessageFrom(error))
      })
    },
  }
}
