import type { McpServer } from '@modelcontextprotocol/server'

import type { ToolContext } from './context'

import { errorMessageFrom } from '@moeru/std/error'
import { errorResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { sceneId, sceneRef } from '../scene'

export const registerView = (server: McpServer, { media, store }: ToolContext): void => {
  server.registerTool('view', {
    description: 'Return a message\'s full photo or file, or a sticker, as content.',
    inputSchema: z.strictObject({
      chat_id: sceneRef.optional().describe('The Telegram chat id, or a forum topic as `<chat id>:<topic id>`. Defaults to the open chat.'),
      message_id: z.number().int().optional(),
      sticker: z.number().int().optional().describe('A sticker id from `stickers`, instead of a message.'),
    }),
  }, async ({ chat_id, message_id, sticker }) => {
    if (sticker !== undefined) {
      const stored = store.stickers.getSticker(sticker)
      if (stored === undefined)
        return errorResult(`There is no sticker ${sticker}. Call stickers to see the ones you know.`)
      try {
        return {
          content: [
            await media.stickerContent(stored.imageFileId, stored.imageMimeType),
          ],
        }
      }
      catch (error) {
        return errorResult(`Cannot view sticker ${sticker}: ${errorMessageFrom(error)}`)
      }
    }
    if (message_id === undefined)
      return errorResult('Give message_id or sticker.')
    const target = chat_id ?? store.chats.getOpenScene()
    if (target === undefined)
      return errorResult('No chat is open. Call open before view, or give chat_id.')
    const stored = store.messages.getMedia(sceneId(target), message_id)
    if (stored === undefined)
      return errorResult(`Message ${message_id} has no photo or file.`)
    try {
      return {
        content: [
          await media.fileContent(stored.fileId, stored.mimeType, stored.name),
        ],
      }
    }
    catch (error) {
      return errorResult(`Cannot view message ${message_id}: ${errorMessageFrom(error)}`)
    }
  })
}
