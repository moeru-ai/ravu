import type { McpServer } from '@modelcontextprotocol/server'

import type { Boundary } from '../store'
import type { ToolContext } from './context'

import { errorResult, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { sceneRef } from '../scene'

const person = (target: Boundary): string => target.name === ''
  ? `user=${target.id}`
  : `${JSON.stringify(target.name)} user=${target.id}`

export const registerBoundaries = (server: McpServer, { config, store }: ToolContext, readOnly = false): void => {
  server.registerTool('boundaries', {
    description: readOnly
      ? 'List the muted chats, followed groups and blocked accounts.'
      : 'Mute or unmute a private chat or group, block or unblock an account, or list all lists.',
    inputSchema: z.strictObject({
      action: readOnly
        ? z.literal('list')
        : z.enum([
            'block',
            'list',
            'mute',
            'unblock',
            'unmute',
          ]),
      chat_id: sceneRef.optional().describe('The chat id: a person\'s user id, or a group\'s chat id (for mute and unmute). Needed for every action but list.'),
    }),
  }, async ({ action, chat_id }) => {
    if (action === 'list') {
      const muted = store.boundaries.listMuted()
      const followed = store.boundaries.listFollowed()
      const blocked = store.boundaries.listBlocked()
      return textResult(muted.length === 0 && followed.length === 0 && blocked.length === 0
        ? 'No chat is muted and no one is blocked.'
        : [
            ...muted.map(target => `muted ${person(target)}`),
            ...followed.map(target => `followed chat=${target.id}`),
            ...blocked.map(target => `blocked ${person(target)}`),
          ].join('\n'))
    }
    if (chat_id === undefined)
      return errorResult(`Give chat_id with action ${action}.`)
    if (chat_id.chatId < 0 && (action === 'mute' || action === 'unmute')) {
      if (action === 'mute') {
        store.boundaries.unfollow(chat_id.chatId)
        return textResult(`muted chat=${chat_id.chatId}: it now raises only its unread count unless it pings you.`)
      }
      store.boundaries.follow(chat_id.chatId)
      return textResult(`followed chat=${chat_id.chatId}: non-pings now arrive as previews while the chat is closed.`)
    }
    if (chat_id.threadId !== undefined || chat_id.chatId <= 0)
      return errorResult(`Action ${action} works on one person: give the private chat id, which is their user id.`)
    const target = {
      id: chat_id.chatId,
      name: store.messages.senderName(chat_id.chatId),
    }
    if (action === 'mute') {
      store.boundaries.mute(target.id, target.name)
      return textResult(`muted ${person(target)}: it now raises only its unread count.`)
    }
    if (action === 'unmute') {
      store.boundaries.unmute(target.id)
      return textResult(`unmuted ${person(target)}: a new message reaches you again.`)
    }
    if (target.id === config.ownerUserId)
      return errorResult(`You cannot block the owner, ${person(target)}.`)
    if (action === 'block') {
      store.boundaries.block(target.id, target.name)
      return textResult(`blocked ${person(target)}: their updates are no longer stored or pushed.`)
    }
    store.boundaries.unblock(target.id)
    return textResult(`unblocked ${person(target)}: their updates reach you again.`)
  })
}
