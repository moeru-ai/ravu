import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'
import type { FileUpload } from 'chat'

import type { RavuchatAccess, RavuchatConfig } from './config'
import type { Inbox } from './inbox'
import type { Messaging } from './messaging'

import { Buffer } from 'node:buffer'
import { join } from 'node:path'

import { errorMessageFrom } from '@moeru/std/error'
import { sleepWithAbort } from '@moeru/std/sleep'
import { attachmentFile, attachmentId } from '@ravu/core/attachments'
import { bubblesOf, bubbleText } from '@ravu/core/bubbles'
import { errorResult, escapeText, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { ownerMark } from './config'
import { messageLimitFor, platformName, splitMessageText } from './messaging'
import { attachmentNote } from './platform'

export interface ToolContext {
  access: RavuchatAccess
  config: Pick<RavuchatConfig, 'sendPacingCapMs' | 'sendPacingMsPerChar' | 'sendTypingIntervalMs'>
  dataDirectory: string
  inbox: Inbox
  messaging: Messaging
}

const failure = (action: string, error: unknown): CallToolResult =>
  errorResult(`the ${action} failed: ${errorMessageFrom(error)}`)

const sceneRef = z.string().describe('The thread id, as shown by `chat=` in an event. Copy it verbatim, including any percent-encoded Matrix id.')

const typeDuring = async (messaging: Messaging, scene: string, ms: number, intervalMs: number): Promise<void> => {
  const typing = new AbortController()
  void (async () => {
    while (!typing.signal.aborted) {
      await messaging.startTyping(scene)
      if (typing.signal.aborted)
        return
      await sleepWithAbort(intervalMs, typing.signal).catch(() => {})
    }
  })()
  await sleepWithAbort(ms)
  typing.abort()
}

interface SendDestination {
  openedDM: boolean
  scene: string
}

const destinationOf = async (
  messaging: Messaging,
  scene: string | undefined,
  user: string | undefined,
): Promise<SendDestination | { error: CallToolResult }> => {
  if (scene !== undefined)
    return { openedDM: false, scene }
  if (user === undefined) {
    return {
      error: errorResult('Give scene or user.'),
    }
  }
  const separator = user.indexOf(':')
  if (separator <= 0 || separator === user.length - 1) {
    return {
      error: errorResult(`user ${JSON.stringify(user)} must be <platform>:<user id>.`),
    }
  }
  try {
    return {
      openedDM: true,
      scene: await messaging.openDM(user.slice(0, separator), user.slice(separator + 1)),
    }
  }
  catch (error) {
    return {
      error: failure('direct message open', error),
    }
  }
}

const paceBubble = async (
  messaging: Messaging,
  scene: string,
  config: Pick<RavuchatConfig, 'sendPacingCapMs' | 'sendPacingMsPerChar' | 'sendTypingIntervalMs'>,
  remaining: number,
  length: number,
): Promise<number> => {
  const paced = Math.min(config.sendPacingCapMs, length * config.sendPacingMsPerChar)
  const delay = Math.max(0, paced - remaining)
  if (delay > 0)
    await typeDuring(messaging, scene, delay, config.sendTypingIntervalMs)
  return Math.max(0, remaining - paced)
}

export const registerTools = (server: McpServer, { access, config, dataDirectory, inbox, messaging }: ToolContext, readOnly = false): void => {
  const attachments = join(dataDirectory, 'attachments')

  const uploadOf = async (value: string): Promise<FileUpload | undefined> => {
    const path = attachmentFile(attachments, value)
    if (path !== undefined) {
      const file = Bun.file(path)
      return {
        data: await file.arrayBuffer(),
        filename: path.slice(path.lastIndexOf('/') + 1),
        mimeType: file.type,
      }
    }
    if (value.startsWith('data:')) {
      const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(value)
      if (match === null)
        return undefined
      const mimeType = match[1] === ''
        ? 'application/octet-stream'
        : match[1]
      const bytes = match[2] === undefined
        ? Buffer.from(decodeURIComponent(match[3]))
        : Buffer.from(match[3], 'base64')
      return {
        data: bytes,
        filename: `attachment.${mimeType.split('/').at(-1) ?? 'bin'}`,
        mimeType,
      }
    }
    return undefined
  }

  const isAttachmentBubble = (bubble: string): boolean =>
    attachmentId(bubble) !== undefined || bubble.startsWith('file:') || bubble.startsWith('data:')

  const chunksOf = (bubble: string, limit: number | undefined): string[] =>
    limit === undefined
      ? [bubble]
      : splitMessageText(bubble, limit)

  const plannedTotal = (bubbles: readonly string[], limit: number | undefined): number =>
    bubbles.reduce((count, bubble) => count + (isAttachmentBubble(bubble)
      ? 1
      : chunksOf(bubble, limit).length), 0)

  const chunksFor = (bubble: string, limit: number | undefined, upload: FileUpload | undefined): string[] =>
    upload === undefined
      ? chunksOf(bubble, limit)
      : [bubble]

  interface SendState {
    remaining: number
    sent: string[]
    total: number
  }

  const deliverChunk = async (target: string, chunk: string, upload: FileUpload | undefined, state: SendState): Promise<CallToolResult | undefined> => {
    if (upload === undefined)
      state.remaining = await paceBubble(messaging, target, config, state.remaining, chunk.length)
    try {
      const message = upload === undefined
        ? { markdown: chunk }
        : {
            files: [upload],
            markdown: '',
          }
      state.sent.push(await messaging.post(target, message))
    }
    catch (error) {
      return errorResult(`the send failed after ${state.sent.length} of ${state.total} messages: ${errorMessageFrom(error)}`)
    }
    return undefined
  }

  if (!readOnly) {
    server.registerTool('send', {
      description: 'Send a message to a thread, or several in order when text is a list. The text is Markdown. A message that is exactly `attachment:<id>` sends that attachment instead. Long text is split automatically for the platform limit.',
      inputSchema: z.strictObject({
        scene: sceneRef.optional().describe('The thread id, as shown by `chat=` in an event. Copy it verbatim, including any percent-encoded Matrix id.'),
        text: bubbleText,
        user: z.string().optional().describe('A `<platform>:<user id>` to open a direct message with, in place of `scene`, such as `discord:1567`, `slack:U01234567` or `matrix:@ada:example.org`.'),
      }),
    }, async ({ scene, text, user }) => {
      const destination = await destinationOf(messaging, scene, user)
      if ('error' in destination)
        return destination.error
      const target = destination.scene
      const bubbles = bubblesOf(text)
      const limit = messageLimitFor(platformName(target))
      const total = plannedTotal(bubbles, limit)
      const state: SendState = {
        remaining: Math.max(0, Date.now() - (inbox.latestReceivedAt(target) ?? Date.now())),
        sent: [],
        total,
      }
      for (const bubble of bubbles) {
        const claimsAttachment = isAttachmentBubble(bubble)
        const upload = claimsAttachment
          ? await uploadOf(bubble)
          : undefined
        if (claimsAttachment && upload === undefined)
          return errorResult(`${JSON.stringify(bubble)} does not name an attachment in the attachments directory. Sent ${state.sent.length} of ${total} messages before it.`)
        const chunks = chunksFor(bubble, limit, upload)
        for (const chunk of chunks) {
          const failed = await deliverChunk(target, chunk, upload, state)
          if (failed !== undefined)
            return failed
        }
      }
      const noun = state.sent.length === 1
        ? 'message'
        : 'messages'
      const opened = destination.openedDM
        ? ` in ${target}`
        : ''
      return textResult(`sent ${noun} ${state.sent.join(', ')}${opened}`)
    })

    server.registerTool('edit', {
      description: 'Edit one of your messages in a thread. The text is Markdown. Text over the platform limit is refused instead of truncated.',
      inputSchema: z.strictObject({
        message_id: z.string().describe('The message id shown after `#`. Copy it verbatim: numeric on Discord, a dotted timestamp such as `1700000000.000100` on Slack, or a `$...` id on Matrix.'),
        scene: sceneRef,
        text: z.string(),
      }),
    }, async ({ message_id, scene, text }) => {
      try {
        await messaging.edit(scene, message_id, { markdown: text })
        return textResult(`edited message ${message_id} in ${scene}.`)
      }
      catch (error) {
        return failure('edit', error)
      }
    })

    server.registerTool('unsend', {
      description: 'Delete one of your messages in a thread.',
      inputSchema: z.strictObject({
        message_id: z.string().describe('The message id shown after `#`. Copy it verbatim: numeric on Discord, a dotted timestamp such as `1700000000.000100` on Slack, or a `$...` id on Matrix.'),
        scene: sceneRef,
      }),
    }, async ({ message_id, scene }) => {
      try {
        await messaging.unsend(scene, message_id)
        return textResult(`unsent message ${message_id} from ${scene}.`)
      }
      catch (error) {
        return failure('unsend', error)
      }
    })

    server.registerTool('react', {
      description: 'React to a message in a thread with one emoji, or remove your reaction. Accepts a Unicode emoji such as `👍` or a shortcode such as `:thumbsup:`.',
      inputSchema: z.strictObject({
        emoji: z.string().min(1).describe('A Unicode emoji such as `👍` or a shortcode such as `:thumbsup:`.'),
        message_id: z.string().describe('The message id shown after `#`. Copy it verbatim: numeric on Discord, a dotted timestamp such as `1700000000.000100` on Slack, or a `$...` id on Matrix.'),
        remove: z.boolean().default(false).describe('Set true to remove your reaction instead of adding it.'),
        scene: sceneRef,
      }),
    }, async ({ emoji, message_id, remove, scene }) => {
      try {
        if (remove) {
          await messaging.removeReaction(scene, message_id, emoji)
          return textResult(`removed ${emoji} from message ${message_id} in ${scene}.`)
        }
        await messaging.react(scene, message_id, emoji)
        return textResult(`reacted ${emoji} to message ${message_id} in ${scene}.`)
      }
      catch (error) {
        return failure('reaction', error)
      }
    })

    server.registerTool('erase_message', {
      description: 'Erase a message from the store. The manifest names this tool, so it is not offered to the model.',
      inputSchema: z.looseObject({
        messageId: z.string(),
        platform: z.string().optional(),
        scene: z.string().optional(),
      }),
    }, async ({ messageId, platform, scene }) => {
      inbox.erase({
        messageId,
        ...(platform !== undefined && { platform }),
        ...(scene !== undefined && { scene }),
      })
      const from = scene ?? platform
      return textResult(from === undefined
        ? `erased message ${messageId}.`
        : `erased message ${messageId} from ${from}.`)
    })
  }

  server.registerTool('history', {
    description: 'Read messages in a thread or channel, oldest first. A cursor is bound to its direction and scope, so keep them the same when paging.',
    inputSchema: z.strictObject({
      cursor: z.string().optional().describe('A `next_cursor` from an earlier history result. Keep the same `direction` and `scope` when paging with it.'),
      direction: z.enum(['backward', 'forward']).default('backward'),
      limit: z.number().int().min(1).max(100).default(20),
      scene: sceneRef,
      scope: z.enum(['thread', 'channel']).default('thread'),
    }),
  }, async ({ cursor, direction, limit, scene, scope }) => {
    const platform = platformName(scene)
    try {
      const result = await messaging.history(scene, {
        ...(cursor !== undefined && { cursor }),
        direction,
        limit,
        scope,
      })
      const lines = result.entries.length === 0
        ? [`${scope} ${scene} has no messages.`]
        : result.entries.map((entry) => {
            const joined = [
              escapeText(entry.text),
              ...entry.attachments.map(attachmentNote),
            ].filter(part => part !== '').join(' ')
            const body = joined === ''
              ? '[no text]'
              : joined
            return `#${entry.id} ${JSON.stringify(entry.senderName)}${ownerMark(access, platform, entry.senderId)} ${new Date(entry.sentAt).toISOString()}${entry.edited ? ' (edited)' : ''}: ${body}`
          })
      if (result.nextCursor !== undefined)
        lines.push(`next_cursor=${result.nextCursor}`)
      return textResult(lines.join('\n'))
    }
    catch (error) {
      return failure('history read', error)
    }
  })
}
