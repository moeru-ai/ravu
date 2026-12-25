import type { McpServer } from '@modelcontextprotocol/server'

import type { ToolContext } from './context'

import { textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { sceneId, sceneRef } from '../scene'

export const registerErase = (server: McpServer, { store }: ToolContext): void => {
  server.registerTool('erase_message', {
    description: 'Erase a message from the store. The manifest names this tool, so it is not offered to the model.',
    inputSchema: z.looseObject({
      chatId: sceneRef,
      messageId: z.number().int(),
    }),
  }, async ({ chatId, messageId }) => {
    store.messages.eraseMessage(chatId, messageId)
    return textResult(`erased message ${messageId} from chat ${sceneId(chatId)}.`)
  })
}
