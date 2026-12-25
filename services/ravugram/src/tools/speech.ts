import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'
import type { ReplyParameters } from 'grammy/types'

import type { Scene } from '../scene'
import type { SpeechResult } from '../send'
import type { ToolContext } from './context'

import { errorResult, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { sceneId, sceneRef } from '../scene'

const bubbleText = z.union([
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
])

const jsonBubbles = z.string()
  .startsWith('[')
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown
    }
    catch {
      context.addIssue({ code: 'custom', message: 'not JSON' })
      return z.NEVER
    }
  })
  .pipe(z.array(z.string().min(1)).min(1))

const bubblesOf = (text: z.infer<typeof bubbleText>): string[] => {
  if (typeof text !== 'string')
    return text
  const parsed = jsonBubbles.safeParse(text.trim())
  return parsed.success
    ? parsed.data
    : [text]
}

const speechResult = (result: SpeechResult, scene: string): CallToolResult => {
  const bubbles = result.total === 1
    ? 'bubble'
    : 'bubbles'
  const ids = result.messageIds.length === 1
    ? `message ${result.messageIds[0]}`
    : `messages ${result.messageIds.join(', ')}`
  const idText = result.messageIds.length === 0
    ? ''
    : `: ${ids}`
  if (result.stoppedBecause === undefined)
    return textResult(`sent ${ids}`)
  const text = `sent ${result.messageIds.length} of ${result.total} ${bubbles} to chat ${scene}${idText}; stopped because ${result.stoppedBecause}`
  return result.failed
    ? errorResult(text)
    : textResult(text)
}

const actionResult = (action: { message: string, ok: false } | { ok: true }, success: string): CallToolResult =>
  action.ok
    ? textResult(success)
    : errorResult(action.message)

const isGif = (mimeType: string): boolean => mimeType === 'image/gif' || mimeType.startsWith('video/')

const addressed = (target: Scene, reply: ReplyParameters | undefined): Record<string, unknown> => ({
  chat_id: target.chatId,
  ...(target.threadId !== undefined && { message_thread_id: target.threadId }),
  ...(reply !== undefined && { reply_parameters: reply }),
})

export const registerSpeech = (server: McpServer, { speech, store }: ToolContext): void => {
  const sendSticker = async (target: Scene, sticker: number, reply: ReplyParameters | undefined): Promise<CallToolResult> => {
    const stored = store.stickers.getSticker(sticker)
    if (stored === undefined)
      return errorResult(`There is no sticker ${sticker}. Call stickers to see the ones you know.`)
    const action = await speech.callApi('sendSticker', {
      ...addressed(target, reply),
      sticker: stored.fileId,
    })
    return actionResult(action, 'sent')
  }

  const sendGif = async (target: Scene, gif: { chat_id: Scene, message_id: number }, reply: ReplyParameters | undefined): Promise<CallToolResult> => {
    const stored = store.messages.getMedia(sceneId(gif.chat_id), gif.message_id)
    if (stored === undefined || !isGif(stored.mimeType))
      return errorResult(`Message ${gif.message_id} in chat ${sceneId(gif.chat_id)} has no GIF.`)
    const action = await speech.callApi('sendAnimation', {
      ...addressed(target, reply),
      animation: stored.fileId,
    })
    return actionResult(action, 'sent')
  }

  server.registerTool('send', {
    description: 'How you talk: send text, a sticker, a GIF you received or a file (a `file://` URL or `data:` URL as its own bubble) to the open chat, or to the chat given by chat_id. It splits bubbles, paces them and shows typing. Text is Markdown. An audio file becomes a voice message.',
    inputSchema: z.looseObject({
      chat_id: sceneRef.optional().describe('The Telegram chat id, or a forum topic as `<chat id>:<topic id>`. Defaults to the open chat.'),
      gif: z.strictObject({
        chat_id: sceneRef,
        message_id: z.number().int(),
      }).optional().describe('A GIF you received, named by the chat and message it arrived in.'),
      reply_parameters: z.looseObject({
        message_id: z.number().int(),
      }).optional().describe('Telegram reply_parameters, applied to the first bubble. The reply goes to the forum topic of the message it answers.'),
      sticker: z.number().int().optional().describe('A sticker id from `stickers`.'),
      text: bubbleText.optional(),
    }),
  }, async ({ chat_id, entities: _entities, gif, parse_mode: _parseMode, reply_parameters, sticker, text, ...forwarded }) => {
    if (text !== undefined && (sticker !== undefined || gif !== undefined))
      return errorResult('A sticker or a GIF replaces text, so give one or the other.')
    if (sticker !== undefined && gif !== undefined)
      return errorResult('Give a sticker or a GIF, not both.')
    const chosen = chat_id ?? store.chats.getOpenScene()
    if (chosen === undefined)
      return errorResult('No chat is open. Call open before send, or give chat_id.')
    const target = reply_parameters === undefined
      ? chosen
      : store.chats.findScene(chosen.chatId, reply_parameters.message_id) ?? chosen
    store.chats.openChat(target)
    if (sticker !== undefined)
      return sendSticker(target, sticker, reply_parameters)
    if (gif !== undefined)
      return sendGif(target, gif, reply_parameters)
    if (text === undefined)
      return errorResult('Give text, a sticker or a GIF.')
    return speechResult(await speech.send(target, bubblesOf(text), reply_parameters, forwarded), sceneId(target))
  })

  server.registerTool('edit', {
    description: 'Edit one of your messages in the open chat, or in the chat given by chat_id.',
    inputSchema: z.strictObject({
      chat_id: sceneRef.optional().describe('The Telegram chat id, or a forum topic as `<chat id>:<topic id>`. Defaults to the open chat.'),
      message_id: z.number().int(),
      text: z.string(),
    }),
  }, async ({ chat_id, message_id, text }) => {
    const target = chat_id ?? store.chats.getOpenScene()
    if (target === undefined)
      return errorResult('No chat is open. Call open before edit, or give chat_id.')
    store.chats.openChat(target)
    return actionResult(await speech.edit(target, message_id, text), `edited message ${message_id} in chat ${sceneId(target)}.`)
  })

  server.registerTool('unsend', {
    description: 'Delete one of your messages in the open chat, or in the chat given by chat_id.',
    inputSchema: z.strictObject({
      chat_id: sceneRef.optional().describe('The Telegram chat id, or a forum topic as `<chat id>:<topic id>`. Defaults to the open chat.'),
      message_id: z.number().int(),
    }),
  }, async ({ chat_id, message_id }) => {
    const target = chat_id ?? store.chats.getOpenScene()
    if (target === undefined)
      return errorResult('No chat is open. Call open before unsend, or give chat_id.')
    store.chats.openChat(target)
    return actionResult(await speech.unsend(target, message_id), `unsent message ${message_id} from chat ${sceneId(target)}.`)
  })
}
