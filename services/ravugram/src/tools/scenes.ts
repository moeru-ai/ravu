import type { McpServer } from '@modelcontextprotocol/server'

import type { RenderedMessage } from '../render'
import type { Scene } from '../scene'
import type { ChatSummary } from '../store'
import type { ToolContext } from './context'

import { errorResult, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { renderMessageLines, time } from '../render'
import { chatScene, parseMessageLink, sceneId, sceneRef } from '../scene'
import { RECENT_MESSAGES } from '../store'

const SCROLL_LIMIT = 20
const PREVIEW_LENGTH = 60

const chatLines = (chats: ChatSummary[], openScene: string | undefined): string[] => chats.map((chat) => {
  const senders = chat.scene.startsWith('-')
    ? ` from ${chat.unreadSenders.map(sender => JSON.stringify(sender)).join(', ')}`
    : ''
  const unread = chat.unread > 0
    ? ` unread=${chat.unread}${senders} latest=#${chat.latestMessageId} ${time.format(chat.latestSentAt)} ${JSON.stringify(Array.from(chat.latestText).slice(0, PREVIEW_LENGTH).join(''))}`
    : ''
  const open = chat.scene === openScene
    ? ' open'
    : ''
  return `chat=${chat.scene} ${JSON.stringify(chat.name)}${unread}${open}`
})

export const registerScenes = (server: McpServer, { config, media, store }: ToolContext): void => {
  const messageLines = (target: Scene, messages: RenderedMessage[]): string[] => messages.flatMap(message => renderMessageLines(
    message,
    config.ownerUserId,
    store.reactions.listReactions(chatScene(target), message.messageId),
  ))

  const recordOf = (scene: string): string => {
    const start = store.chats.getRecordStart(scene)
    return start === undefined
      ? `chat ${scene} has no message`
      : `the record of chat ${scene} begins at #${start}`
  }

  const windowLines = (target: Scene, messages: RenderedMessage[]): string[] => [
    ...messageLines(target, messages),
    recordOf(sceneId(target)),
  ]

  server.registerTool('snapshot', {
    description: 'List every chat, and the open chat\'s latest messages.',
    inputSchema: z.strictObject({}),
  }, async () => {
    const target = store.chats.getOpenScene()
    if (target !== undefined) {
      store.chats.markRead(sceneId(target))
      store.chats.openChat(target)
    }
    const chats = store.chats.listChats()
    if (chats.length === 0)
      return textResult('No chats.')
    const openScene = target === undefined
      ? undefined
      : sceneId(target)
    const lines = [
      'Chats',
      ...chatLines(chats, openScene),
    ]
    const openChat = openScene === undefined
      ? undefined
      : chats.find(chat => chat.scene === openScene)
    if (openChat === undefined || target === undefined)
      return textResult(lines.join('\n'))
    const messages = store.messages.listRecentMessages(openChat.scene)
    const text = [
      ...lines,
      '',
      `Open: chat=${openChat.scene} ${JSON.stringify(openChat.name)}`,
      ...messageLines(target, messages),
    ].join('\n')
    const parts = await media.viewParts(openChat.scene, messages)
    return parts.length === 0
      ? textResult(text)
      : {
          content: [
            { text, type: 'text' },
            ...parts,
          ],
        }
  })

  server.registerTool('open', {
    description: 'Open a chat and return its messages with references.',
    inputSchema: z.strictObject({
      chat_id: sceneRef.optional(),
      link: z.string().optional().describe('A message link such as `https://t.me/c/<chat>/<message>` or `https://t.me/c/<chat>/<topic>/<message>`, in place of chat_id and message_id.'),
      message_id: z.number().int().optional().describe('Return the messages up to this reference instead of the latest ones. It does not mark anything read.'),
    }),
  }, async (input) => {
    const linked = input.link === undefined
      ? undefined
      : parseMessageLink(input.link)
    if (input.link !== undefined && linked === undefined)
      return errorResult(`${JSON.stringify(input.link)} is not a t.me/c/ message link. A public t.me/<name>/<message> link cannot be opened.`)
    const chat_id = linked?.scene ?? input.chat_id
    const message_id = linked?.messageId ?? input.message_id
    if (chat_id === undefined)
      return errorResult('Give chat_id or link.')
    const scene = sceneId(chat_id)
    if (message_id !== undefined && !store.chats.hasMessage(scene, message_id))
      return errorResult(`There is no message #${message_id} in chat ${scene}. Only the messages this bot received are kept.`)
    const messages = message_id === undefined
      ? store.messages.listRecentMessages(scene)
      : store.messages.listMessagesEndingAt(scene, message_id, RECENT_MESSAGES)
    if (messages.length === 0)
      return errorResult(`There is no chat ${scene}. Use snapshot to see the chats you can open.`)
    store.chats.openChat(chat_id)
    if (message_id === undefined)
      store.chats.markRead(scene)
    const text = windowLines(chat_id, messages).join('\n')
    const parts = await media.viewParts(scene, messages)
    return parts.length === 0
      ? textResult(text)
      : {
          content: [
            { text, type: 'text' },
            ...parts,
          ],
        }
  })

  server.registerTool('scroll', {
    description: 'Scroll a chat towards older or newer messages from a reference.',
    inputSchema: z.strictObject({
      chat_id: sceneRef.optional().describe('The Telegram chat id, or a forum topic as `<chat id>:<topic id>`. Defaults to the open chat.'),
      direction: z.enum(['older', 'newer']),
      from: z.number().int().describe('The reference to scroll from. The result leaves it out.'),
      limit: z.number().int().min(1).max(50).optional().describe(`The most messages to return. Defaults to ${SCROLL_LIMIT}.`),
    }),
  }, async ({ chat_id, direction, from, limit }) => {
    const target = chat_id ?? store.chats.getOpenScene()
    if (target === undefined)
      return errorResult('No chat is open. Call open before scroll, or give chat_id.')
    const scene = sceneId(target)
    if (!store.chats.hasMessage(scene, from))
      return errorResult(`There is no message #${from} in chat ${scene}.`)
    const messages = direction === 'older'
      ? store.messages.listMessagesBefore(scene, from, limit ?? SCROLL_LIMIT)
      : store.messages.listMessagesAfter(scene, from, limit ?? SCROLL_LIMIT)
    if (messages.length === 0) {
      return textResult(direction === 'older'
        ? `#${from} is where the record of chat ${scene} begins.`
        : `#${from} is the newest message in chat ${scene}.`)
    }
    return textResult(windowLines(target, messages).join('\n'))
  })
}
