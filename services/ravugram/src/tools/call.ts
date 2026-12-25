import type { McpServer } from '@modelcontextprotocol/server'

import type { ToolContext } from './context'

import { errorResult, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { OWN_SENDER_ID, reactionToken } from '../render'
import { chatScene, sceneRef } from '../scene'

const blockedCallMethods = new Set([
  'close',
  'deleteWebhook',
  'getUpdates',
  'logOut',
  'setWebhook',
])

const reactionCall = z.strictObject({
  chat_id: sceneRef,
  message_id: z.number().int(),
  reaction: z.array(z.looseObject({
    emoji: z.string(),
  })).optional(),
})

export const registerCall = (server: McpServer, { api, speech, store }: ToolContext): void => {
  const rememberOwnReaction = (params: Record<string, unknown> | undefined): void => {
    const parsed = reactionCall.safeParse(params)
    if (!parsed.success)
      return
    store.reactions.setReactions(chatScene(parsed.data.chat_id), parsed.data.message_id, {
      id: OWN_SENDER_ID,
      name: '',
    }, parsed.data.reaction?.map(reaction => reaction.emoji) ?? [])
  }

  const allowedReactionsNote = async (params: Record<string, unknown> | undefined): Promise<string> => {
    const parsed = reactionCall.safeParse(params)
    if (!parsed.success)
      return ''
    try {
      const chat = await api.getChat(parsed.data.chat_id.chatId)
      if (chat.available_reactions === undefined)
        return 'The chat allows any standard reaction.'
      return chat.available_reactions.length === 0
        ? 'The chat allows no reaction.'
        : `The chat allows only ${chat.available_reactions.map(reaction => reactionToken(reaction)).join(' ')}.`
    }
    catch {
      return ''
    }
  }

  server.registerTool('call', {
    description: 'Call a Bot API method and return its result as JSON. It has no pacing or typing, so talk with `send` and keep `call` for what `send` cannot do, such as reactions.',
    inputSchema: z.strictObject({
      method: z.string(),
      params: z.record(z.string(), z.unknown()).optional(),
    }),
  }, async ({ method, params }) => {
    if (blockedCallMethods.has(method))
      return errorResult(`call refuses ${method}, because ravugram runs its own update loop.`)
    const action = await speech.callApi(method, params)
    if (!action.ok) {
      const note = method === 'setMessageReaction'
        ? await allowedReactionsNote(params)
        : ''
      return errorResult(note === ''
        ? action.message
        : `${action.message}. ${note}`)
    }
    if (method === 'setMessageReaction')
      rememberOwnReaction(params)
    return textResult(JSON.stringify(action.value) ?? 'null')
  })
}
