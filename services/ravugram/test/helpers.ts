import type { Buffer } from 'node:buffer'

import type { PollResult } from '@ravu/mcp-events'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client, fromJsonSchema } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { parsePollResult } from '@ravu/mcp-events'
import { stringify } from 'smol-toml'

export interface FakeMessage {
  animation?: { fileId: string, fileUniqueId: string, mimeType?: string, thumbnailFileId?: string }
  audio?: { duration: number, fileId: string, fileSize?: number, mimeType?: string }
  caption?: string
  chatId: number
  chatType?: string
  date?: number
  document?: { fileId: string, fileName: string, fileSize: number, mimeType: string }
  fields?: Record<string, unknown>
  forwardFrom?: { id?: number, name: string, type?: 'chat' | 'hidden_user' | 'user' }
  isBot?: boolean
  mediaGroupId?: string
  messageId: number
  photo?: boolean | { fileIds: string[], sizes?: number[] }
  replyToMessageId?: number
  replyToSenderId?: number
  senderId: number
  senderName: string
  sticker?: FakeSticker
  text?: string
  threadId?: number
  voice?: { duration: number, fileId: string, fileSize?: number, mimeType?: string }
}

export interface FakeSticker {
  emoji?: string
  fileId: string
  fileUniqueId: string
  isAnimated?: boolean
  isVideo?: boolean
  setName?: string
  thumbnailFileId?: string
}

export const FAKE_BOT_ID = 777
export const FAKE_BOT_USERNAME = 'ravu_test_bot'

export interface FakeSentMessage {
  [key: string]: unknown
  chat_id: number
  text: string
}

interface FakeBotApiOptions {
  badGatewayOnGetUpdatesOnce?: boolean
  badGatewayOnSend?: boolean
  botUsername?: string
  conflictOnce?: boolean
  firstUpdateId?: number
  groupMembers?: number[]
  rateLimitOnce?: number
  sendDelayMs?: number
}

const entry = join(import.meta.dirname, '../src/index.ts')
const anyObject = fromJsonSchema({ type: 'object' })

const readBody = async (request: Request): Promise<Record<string, unknown>> => {
  if (request.method === 'GET')
    return {}
  if (request.headers.get('content-type')?.includes('application/json') === true)
    return await request.json() as Record<string, unknown>
  return Object.fromEntries(await request.formData())
}

export const makeDirectory = (): string => mkdtempSync(join(tmpdir(), 'ravugram-test-'))

export const removeDirectory = (dir: string): void => {
  rmSync(dir, { force: true, recursive: true })
}

const photoSizes = ({ fileIds, sizes }: { fileIds: string[], sizes?: number[] }) => fileIds.map((fileId, index) => ({
  file_id: fileId,
  ...(sizes !== undefined && { height: sizes[index], width: sizes[index] }),
}))

export const createFakeBotApi = (options: FakeBotApiOptions = {}) => {
  const updates: { callback_query?: Record<string, unknown>, edited_message?: Record<string, unknown>, message?: Record<string, unknown>, message_reaction?: Record<string, unknown>, my_chat_member?: Record<string, unknown>, poll?: Record<string, unknown>, update_id: number }[] = []
  const offsets: (number | undefined)[] = []
  const allowedUpdates: unknown[] = []
  const sent: FakeSentMessage[] = []
  const files = new Map<string, { bytes: Uint8Array, mimeType: string }>()
  const chatActions: { action: string, chat_id: number }[] = []
  const deletions: Record<string, unknown>[] = []
  const edits: Record<string, unknown>[] = []
  const leftChats: number[] = []
  const methods: string[] = []
  const attemptTimes: number[] = []
  const texts = new Map<string, string>()
  const reactionCalls: Record<string, unknown>[] = []
  const voiceFiles: { bytes: Uint8Array, name: string }[] = []
  const chatReactions = new Map<number, string[]>()
  const stickerSets = new Map<string, FakeSticker[]>()
  let attempts = 0
  let conflict = options.conflictOnce === true
  let badGateway = options.badGatewayOnGetUpdatesOnce === true
  let nextMessageId = 1
  let nextUpdateId = options.firstUpdateId ?? 1
  let rateLimit = options.rateLimitOnce
  let wake: (() => void) | undefined

  const messageResponse = (chatId: unknown, messageId: number, text: unknown): Response => Response.json({
    ok: true,
    result: {
      chat: { id: chatId, type: 'private' },
      date: Math.floor(Date.now() / 1000),
      message_id: messageId,
      text,
    },
  })

  const getUpdates = async (body: Record<string, unknown>): Promise<Response> => {
    if (badGateway) {
      badGateway = false
      return new Response('bad gateway', { status: 502 })
    }
    if (conflict) {
      conflict = false
      return Response.json({
        description: 'Conflict: terminated by other getUpdates request',
        error_code: 409,
        ok: false,
      }, { status: 409 })
    }
    const offset = typeof body.offset === 'number'
      ? body.offset
      : undefined
    offsets.push(offset)
    allowedUpdates.push(body.allowed_updates)
    if (!updates.some(update => update.update_id >= (offset ?? 0))) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    }
    return Response.json({
      ok: true,
      result: updates.filter(update => update.update_id >= (offset ?? 0)),
    })
  }

  const sendMessage = async (body: Record<string, unknown>): Promise<Response> => {
    attempts += 1
    attemptTimes.push(Date.now())
    if (rateLimit !== undefined) {
      const retryAfter = rateLimit
      rateLimit = undefined
      return Response.json({
        description: `Too Many Requests: retry after ${retryAfter}`,
        error_code: 429,
        ok: false,
        parameters: { retry_after: retryAfter },
      }, { status: 429 })
    }
    const reply = body.reply_parameters as undefined | { message_id?: number, quote?: string }
    if (reply?.quote !== undefined) {
      const source = texts.get(`${String(body.chat_id)}:${String(reply.message_id)}`)
      if (source === undefined || !source.includes(reply.quote)) {
        return Response.json({
          description: 'Bad Request: QUOTE_NOT_FOUND',
          error_code: 400,
          ok: false,
        }, { status: 400 })
      }
    }
    sent.push(body as FakeSentMessage)
    if (options.badGatewayOnSend === true)
      return new Response('bad gateway', { status: 502 })
    if (options.sendDelayMs !== undefined)
      await Bun.sleep(options.sendDelayMs)
    const messageId = nextMessageId
    nextMessageId += 1
    texts.set(`${String(body.chat_id)}:${messageId}`, String(body.text))
    return messageResponse(body.chat_id, messageId, body.text)
  }

  const download = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const fileId = decodeURIComponent(url.pathname.split('/').at(-1)!)
    const file = files.get(fileId)
    if (file === undefined)
      return new Response('not found', { status: 404 })
    return new Response(file.bytes.buffer as ArrayBuffer, {
      headers: { 'content-type': file.mimeType },
    })
  }

  const getFile = (body: Record<string, unknown>): Response => {
    const fileId = String(body.file_id)
    if (!files.has(fileId))
      return Response.json({ description: 'Bad Request: file not found', error_code: 400, ok: false }, { status: 400 })
    return Response.json({
      ok: true,
      result: { file_id: fileId, file_path: fileId },
    })
  }

  const sendMedia = async (body: Record<string, unknown>): Promise<Response> => {
    const voice = Object.values(body).find(value => value instanceof File)
    if (voice instanceof File) {
      voiceFiles.push({
        bytes: new Uint8Array(await voice.arrayBuffer()),
        name: voice.name,
      })
    }
    sent.push({
      ...body,
      chat_id: body.chat_id as number,
      text: String(body.caption ?? '[media]'),
    })
    const messageId = nextMessageId
    nextMessageId += 1
    texts.set(`${String(body.chat_id)}:${messageId}`, String(body.caption ?? '[media]'))
    return messageResponse(body.chat_id, messageId, body.caption)
  }

  const setMessageReaction = (body: Record<string, unknown>): Response => {
    reactionCalls.push(body)
    const allowed = chatReactions.get(Number.parseInt(String(body.chat_id), 10))
    const requested = Array.isArray(body.reaction)
      ? body.reaction as { emoji?: string }[]
      : []
    if (allowed !== undefined && requested.some(reaction => !allowed.includes(reaction.emoji ?? ''))) {
      return Response.json({
        description: 'Bad Request: REACTION_INVALID',
        error_code: 400,
        ok: false,
      }, { status: 400 })
    }
    return Response.json({ ok: true, result: true })
  }

  const stickerBody = (sticker: FakeSticker): Record<string, unknown> => ({
    emoji: sticker.emoji,
    file_id: sticker.fileId,
    file_unique_id: sticker.fileUniqueId,
    height: 512,
    is_animated: sticker.isAnimated === true,
    is_video: sticker.isVideo === true,
    set_name: sticker.setName,
    type: 'regular',
    width: 512,
    ...(sticker.thumbnailFileId !== undefined && {
      thumbnail: {
        file_id: sticker.thumbnailFileId,
        file_unique_id: `${sticker.fileUniqueId}-thumbnail`,
        height: 128,
        width: 128,
      },
    }),
  })

  const animationBody = (animation: NonNullable<FakeMessage['animation']>): Record<string, unknown> => ({
    duration: 1,
    file_id: animation.fileId,
    file_name: 'animation.mp4',
    file_unique_id: animation.fileUniqueId,
    height: 100,
    mime_type: animation.mimeType ?? 'video/mp4',
    width: 100,
    ...(animation.thumbnailFileId !== undefined && {
      thumbnail: {
        file_id: animation.thumbnailFileId,
        file_unique_id: `${animation.fileUniqueId}-thumbnail`,
        height: 100,
        width: 100,
      },
    }),
  })

  const extraMethod = (method: string, body: Record<string, unknown>): Response | undefined => {
    if (method === 'getMe') {
      return Response.json({
        ok: true,
        result: {
          first_name: 'ravu',
          id: FAKE_BOT_ID,
          is_bot: true,
          username: options.botUsername ?? FAKE_BOT_USERNAME,
        },
      })
    }
    if (method === 'getChatMember') {
      const member = options.groupMembers?.includes(Number.parseInt(String(body.user_id), 10)) === true
      return Response.json({
        ok: true,
        result: {
          status: member ? 'member' : 'left',
          user: { first_name: 'x', id: body.user_id, is_bot: false },
        },
      })
    }
    if (method === 'leaveChat') {
      leftChats.push(Number.parseInt(String(body.chat_id), 10))
      return Response.json({ ok: true, result: true })
    }
    if (method === 'getStickerSet') {
      const set = stickerSets.get(String(body.name))
      if (set === undefined)
        return Response.json({ description: 'Bad Request: STICKERSET_INVALID', error_code: 400, ok: false }, { status: 400 })
      return Response.json({
        ok: true,
        result: {
          name: body.name,
          sticker_type: 'regular',
          stickers: set.map(stickerBody),
          title: String(body.name),
        },
      })
    }
    if (method === 'setMessageReaction')
      return setMessageReaction(body)
    if (method === 'answerCallbackQuery')
      return Response.json({ ok: true, result: true })
    if (method === 'sendPoll') {
      const messageId = nextMessageId
      nextMessageId += 1
      const options = body.options as { text: string }[]
      return Response.json({
        ok: true,
        result: {
          chat: { id: body.chat_id, type: 'private' },
          date: Math.floor(Date.now() / 1000),
          message_id: messageId,
          poll: {
            id: `poll-${messageId}`,
            is_anonymous: true,
            is_closed: false,
            options: options.map(option => ({ text: option.text, voter_count: 0 })),
            question: body.question,
            total_voter_count: 0,
            type: 'regular',
          },
        },
      })
    }
    if (method === 'getChat') {
      const allowed = chatReactions.get(Number.parseInt(String(body.chat_id), 10))
      return Response.json({
        ok: true,
        result: {
          id: body.chat_id,
          type: 'private',
          ...(allowed !== undefined && {
            available_reactions: allowed.map(emoji => ({ emoji, type: 'emoji' })),
          }),
        },
      })
    }
    return undefined
  }

  const server = Bun.serve({
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.pathname.startsWith('/file/'))
        return download(request)
      const method = url.pathname.split('/').at(-1)!
      const body = await readBody(request)
      methods.push(method)
      if (method === 'getUpdates')
        return getUpdates(body)
      if (method === 'sendMessage')
        return sendMessage(body)
      if (method === 'sendPhoto' || method === 'sendDocument' || method === 'sendSticker' || method === 'sendAnimation' || method === 'sendVoice')
        return sendMedia(body)
      if (method === 'sendChatAction') {
        chatActions.push(body as { action: string, chat_id: number })
        return Response.json({ ok: true, result: true })
      }
      if (method === 'editMessageText') {
        const key = `${String(body.chat_id)}:${String(body.message_id)}`
        if (!texts.has(key))
          return Response.json({ description: 'Bad Request: message to edit not found', error_code: 400, ok: false }, { status: 400 })
        edits.push(body)
        texts.set(key, String(body.text))
        return messageResponse(body.chat_id, body.message_id as number, body.text)
      }
      if (method === 'deleteMessage') {
        const key = `${String(body.chat_id)}:${String(body.message_id)}`
        if (!texts.has(key))
          return Response.json({ description: 'Bad Request: message to delete not found', error_code: 400, ok: false }, { status: 400 })
        deletions.push(body)
        texts.delete(key)
        return Response.json({ ok: true, result: true })
      }
      if (method === 'getFile')
        return getFile(body)
      const extra = extraMethod(method, body)
      if (extra !== undefined)
        return extra
      return new Response('not found', { status: 404 })
    },
    port: 0,
  })

  const entitiesOf = (text: string | undefined, type: 'caption_entities' | 'entities'): Record<string, unknown> =>
    text === undefined
      ? {}
      : {
          [type]: [
            ...text.matchAll(/@\w+/g),
          ].map(match => ({
            length: match[0].length,
            offset: match.index,
            type: 'mention',
          })),
        }

  const forwardOriginOf = (forward: NonNullable<FakeMessage['forwardFrom']>): Record<string, unknown> => {
    const date = Math.floor(Date.now() / 1000)
    if (forward.type === 'hidden_user')
      return { date, sender_user_name: forward.name, type: 'hidden_user' }
    if (forward.type === 'chat') {
      return {
        date,
        sender_chat: { id: forward.id, title: forward.name, type: 'channel' },
        type: 'chat',
      }
    }
    return {
      date,
      sender_user: { first_name: forward.name, id: forward.id ?? 0 },
      type: 'user',
    }
  }

  const audioBody = (kind: 'audio' | 'voice', audio: NonNullable<FakeMessage['voice']>): Record<string, unknown> => ({
    duration: audio.duration,
    file_id: audio.fileId,
    file_unique_id: `${audio.fileId}-unique`,
    mime_type: audio.mimeType ?? (kind === 'voice'
      ? 'audio/ogg'
      : 'audio/mpeg'),
    ...(audio.fileSize !== undefined && { file_size: audio.fileSize }),
  })

  const messageBody = (message: FakeMessage): Record<string, unknown> => ({
    chat: { id: message.chatId, type: message.chatType ?? 'private' },
    date: message.date ?? Math.floor(Date.now() / 1000),
    from: {
      first_name: message.senderName,
      id: message.senderId,
      ...(message.isBot === true && { is_bot: true }),
    },
    message_id: message.messageId,
    text: message.text,
    ...(message.caption !== undefined && { caption: message.caption }),
    ...entitiesOf(message.text, 'entities'),
    ...entitiesOf(message.caption, 'caption_entities'),
    ...(message.mediaGroupId !== undefined && { media_group_id: message.mediaGroupId }),
    ...(message.threadId !== undefined && {
      is_topic_message: true,
      message_thread_id: message.threadId,
    }),
    ...(message.forwardFrom !== undefined && {
      forward_origin: forwardOriginOf(message.forwardFrom),
    }),
    ...(message.replyToMessageId !== undefined && {
      reply_to_message: {
        chat: { id: message.chatId, type: message.chatType ?? 'private' },
        date: Math.floor(Date.now() / 1000),
        from: { first_name: 'quoted', id: message.replyToSenderId ?? message.senderId },
        message_id: message.replyToMessageId,
        text: texts.get(`${message.chatId}:${message.replyToMessageId}`) ?? '',
      },
    }),
    ...(message.photo !== undefined && {
      photo: typeof message.photo === 'object'
        ? photoSizes(message.photo)
        : [{}],
    }),
    ...(message.document !== undefined && {
      document: {
        file_id: message.document.fileId,
        file_name: message.document.fileName,
        file_size: message.document.fileSize,
        mime_type: message.document.mimeType,
      },
    }),
    ...(message.sticker !== undefined && {
      sticker: stickerBody(message.sticker),
    }),
    ...(message.animation !== undefined && {
      animation: animationBody(message.animation),
    }),
    ...(message.voice !== undefined && {
      voice: audioBody('voice', message.voice),
    }),
    ...(message.audio !== undefined && {
      audio: audioBody('audio', message.audio),
    }),
    ...message.fields,
  })

  return {
    addFile: (fileId: string, bytes: Uint8Array, mimeType: string): void => {
      files.set(fileId, { bytes, mimeType })
    },
    addStickerSet: (name: string, stickers: FakeSticker[]): void => {
      stickerSets.set(name, stickers)
    },
    allowedUpdates,
    apiRoot: server.url.origin,
    attempts: () => attempts,
    attemptTimes,
    chatActions,
    deletions,
    edits,
    leftChats,
    methods,
    offsets,
    push: (message: FakeMessage): number => {
      const updateId = nextUpdateId
      nextUpdateId += 1
      texts.set(`${message.chatId}:${message.messageId}`, message.text ?? '')
      updates.push({
        message: messageBody(message),
        update_id: updateId,
      })
      wake?.()
      wake = undefined
      return updateId
    },
    pushCallback: ({ buttons, chatId, chatType, data, messageId, senderId, senderName }: {
      buttons: { data: string, text: string }[]
      chatId: number
      chatType?: string
      data: string
      messageId: number
      senderId: number
      senderName: string
    }): number => {
      const updateId = nextUpdateId
      nextUpdateId += 1
      updates.push({
        callback_query: {
          chat_instance: String(chatId),
          data,
          from: { first_name: senderName, id: senderId },
          id: `query-${updateId}`,
          message: {
            chat: { id: chatId, type: chatType ?? 'private' },
            date: Math.floor(Date.now() / 1000),
            from: { first_name: 'ravu', id: FAKE_BOT_ID, is_bot: true },
            message_id: messageId,
            reply_markup: {
              inline_keyboard: [
                buttons.map(button => ({ callback_data: button.data, text: button.text })),
              ],
            },
            text: texts.get(`${chatId}:${messageId}`) ?? '',
          },
        },
        update_id: updateId,
      })
      wake?.()
      wake = undefined
      return updateId
    },
    pushEdit: (message: FakeMessage): number => {
      const updateId = nextUpdateId
      nextUpdateId += 1
      texts.set(`${message.chatId}:${message.messageId}`, message.text ?? '')
      updates.push({
        edited_message: {
          ...messageBody(message),
          edit_date: Math.floor(Date.now() / 1000),
        },
        update_id: updateId,
      })
      wake?.()
      wake = undefined
      return updateId
    },
    pushMembership: ({ chatId, chatType, status }: { chatId: number, chatType: string, status: string }): number => {
      const updateId = nextUpdateId
      nextUpdateId += 1
      updates.push({
        my_chat_member: {
          chat: { id: chatId, type: chatType },
          date: Math.floor(Date.now() / 1000),
          from: { first_name: 'someone', id: 1 },
          new_chat_member: { status },
          old_chat_member: { status: 'left' },
        },
        update_id: updateId,
      })
      wake?.()
      wake = undefined
      return updateId
    },
    pushPoll: (poll: Record<string, unknown>): number => {
      const updateId = nextUpdateId
      nextUpdateId += 1
      updates.push({ poll, update_id: updateId })
      wake?.()
      wake = undefined
      return updateId
    },
    pushReaction: ({ chatId, chatType, emoji, messageId, senderId, senderName }: {
      chatId: number
      chatType?: string
      emoji: string
      messageId: number
      senderId: number
      senderName: string
    }): number => {
      const updateId = nextUpdateId
      nextUpdateId += 1
      updates.push({
        message_reaction: {
          chat: { id: chatId, type: chatType ?? 'private' },
          date: Math.floor(Date.now() / 1000),
          message_id: messageId,
          new_reaction: [
            { emoji, type: 'emoji' },
          ],
          old_reaction: [],
          user: { first_name: senderName, id: senderId },
        },
        update_id: updateId,
      })
      wake?.()
      wake = undefined
      return updateId
    },
    reactionCalls,
    removeFile: (fileId: string): void => {
      files.delete(fileId)
    },
    sent,
    setChatReactions: (chatId: number, reactions: string[]): void => {
      chatReactions.set(chatId, reactions)
    },
    stop: async (): Promise<void> => {
      await server.stop(true)
    },
    voiceFiles,
  }
}

export interface RavugramConfigInput {
  allowGroupIds?: number[]
  allowGroupMembers?: boolean
  allowUserIds?: number[]
  blockUserIds?: number[]
  chatIdleCloseMs?: number
  groupPingNames?: string[]
  ownerUserId: number
  pollIntervalMs?: number
  quietWindowCapMs: number
  quietWindowMs: number
  sendPacingCapMs?: number
  sendPacingMsPerChar?: number
  sendTimeoutMs: number
  sendTypingIntervalMs?: number
  stickerSets?: string[]
  strangerPingsPerMinute?: number
}

export interface RavugramProcess {
  client: Client
  close: () => Promise<void>
  stderrText: () => string
}

export const startRavugram = async (options: {
  apiRoot: string
  config: RavugramConfigInput
  dir: string
}): Promise<RavugramProcess> => {
  writeFileSync(join(options.dir, 'config.toml'), stringify({
    allow_group_ids: options.config.allowGroupIds,
    allow_group_members: options.config.allowGroupMembers,
    allow_user_ids: options.config.allowUserIds,
    api_root: options.apiRoot,
    block_user_ids: options.config.blockUserIds,
    chat_idle_close_ms: options.config.chatIdleCloseMs,
    group_ping_names: options.config.groupPingNames,
    owner_user_id: options.config.ownerUserId,
    poll_interval_ms: options.config.pollIntervalMs,
    quiet_window_cap_ms: options.config.quietWindowCapMs,
    quiet_window_ms: options.config.quietWindowMs,
    send_pacing_cap_ms: options.config.sendPacingCapMs,
    send_pacing_ms_per_char: options.config.sendPacingMsPerChar,
    send_timeout_ms: options.config.sendTimeoutMs,
    send_typing_interval_ms: options.config.sendTypingIntervalMs,
    sticker_sets: options.config.stickerSets,
    stranger_pings_per_minute: options.config.strangerPingsPerMinute,
  }))
  const transport = new StdioClientTransport({
    args: [entry],
    command: 'bun',
    env: {
      ...getDefaultEnvironment(),
      RAVUGRAM_HOME: options.dir,
      TELEGRAM_BOT_TOKEN: 'test-token',
    },
    stderr: 'pipe',
  })
  const stderrChunks: string[] = []
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk.toString())
  })
  const client = new Client({ name: 'ravugram-test', version: '0.0.0' })
  await client.connect(transport)
  return {
    client,
    close: async () => client.close(),
    stderrText: () => stderrChunks.join(''),
  }
}

export const callTool = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ arguments: args, name })

export const resultText = (result: { content: { text?: string, type: string }[] }): string =>
  result.content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('\n')

export const pollEvents = async (client: Client, cursor: null | string, name = 'message'): Promise<PollResult> => {
  const raw = await client.request({
    method: 'events/poll',
    params: { cursor, name },
  }, anyObject, { timeout: 10_000 })
  const parsed = parsePollResult(raw)
  if (parsed === null)
    throw new Error('ravugram returned a malformed poll result')
  return parsed
}
