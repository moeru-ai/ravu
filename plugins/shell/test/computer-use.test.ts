import { checkServerName } from '@ravu/core/mcp'
import { expect, it } from 'vitest'

import { computerUse } from '../src/computer-use'

it('connects her computer under a name the MCP host accepts', async () => {
  const names: string[] = []
  const handle = {
    connectServer: async (name: string) => {
      checkServerName(name)
      names.push(name)
    },
    disconnectServer: async () => {},
  }

  await computerUse(handle).connect({ command: 'cua-driver' })

  expect(names).toHaveLength(1)
})
