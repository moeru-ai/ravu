import type { Bot } from 'grammy'
import type { Message, MessageEntity, ReplyParameters } from 'grammy/types'

import type { RavugramConfig } from './config'
import type { FormattedText } from './format'
import type { Scene } from './scene'
import type { RavugramStore } from './store'

import { Buffer } from 'node:buffer'
import { realpathSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { errorMessageFrom } from '@moeru/std/error'
import { sleepWithAbort } from '@moeru/std/sleep'
import { GrammyError, InputFile } from 'grammy'

import { formatTelegramText, splitFormattedText } from './format'
import { messageText } from './message-text'
import { messageScene, sceneId } from './scene'

export interface SpeechResult {
  failed: boolean
  messageIds: number[]
  stoppedBecause?: string
  total: number
}

type BotSignal = Parameters<Bot['api']['sendMessage']>[3]

type Bubble
  = | (FormattedText & { type: 'text' })
    | { bytes: Uint8Array, mimeType: string, name: string, type: 'media' }
    | { message: string, type: 'error' }

type Delivery<T> = { message: string, ok: false } | { ok: true, value: T }

interface Sent {
  messageId: number
  sentAt: number
}

interface SpeechOptions {
  api: Bot['api']
  config: Pick<RavugramConfig, 'sendPacingCapMs' | 'sendPacingMsPerChar' | 'sendTimeoutMs' | 'sendTypingIntervalMs'>
  fileRoot: string | undefined
  store: RavugramStore
}

const TELEGRAM_SEND_LIMIT = 50 * 1024 * 1024

const isMessage = (value: unknown): value is Message => {
  const message = value as null | Partial<Message>
  return typeof message?.message_id === 'number'
    && typeof message.date === 'number'
    && typeof message.chat?.id === 'number'
}

const tooBig = (bytes: number): Bubble => ({
  message: `the file is ${Math.ceil(bytes / 1024 / 1024)} MB, over Telegram's limit of 50 MB`,
  type: 'error',
})

const dataBubble = (value: string): Bubble => {
  const match = /^data:([^,]*),(.*)$/s.exec(value)
  if (match === null)
    return { message: 'the data URL is malformed', type: 'error' }
  const parts = match[1].split(';')
  const mimeType = parts[0] === ''
    ? 'application/octet-stream'
    : parts[0].toLowerCase()
  let bytes: Uint8Array
  try {
    bytes = parts.at(-1)?.toLowerCase() === 'base64'
      ? Buffer.from(match[2], 'base64')
      : Buffer.from(decodeURIComponent(match[2]))
  }
  catch (error) {
    return { message: `the data URL cannot be decoded: ${errorMessageFrom(error)}`, type: 'error' }
  }
  if (bytes.byteLength > TELEGRAM_SEND_LIMIT)
    return tooBig(bytes.byteLength)
  return {
    bytes,
    mimeType,
    name: `file.${mimeType.split('/').at(-1)?.split('+')[0] ?? 'bin'}`,
    type: 'media',
  }
}

const fileBubble = async (value: string, fileRoot: string | undefined): Promise<Bubble> => {
  const path = URL.canParse(value) && new URL(value).hostname === ''
    ? fileURLToPath(value)
    : undefined
  if (path === undefined || fileRoot === undefined)
    return { message: `the file ${value} cannot be sent`, type: 'error' }
  let realPath: string
  let realRoot: string
  try {
    realPath = realpathSync(path)
    realRoot = realpathSync(fileRoot)
  }
  catch {
    return { message: `the file ${value} cannot be sent`, type: 'error' }
  }
  if (dirname(realPath) !== realRoot)
    return { message: `the file ${value} cannot be sent`, type: 'error' }
  const source = Bun.file(realPath)
  if (source.size > TELEGRAM_SEND_LIMIT)
    return tooBig(source.size)
  try {
    return {
      bytes: new Uint8Array(await source.arrayBuffer()),
      mimeType: source.type,
      name: basename(path),
      type: 'media',
    }
  }
  catch (error) {
    return { message: `the file ${path} cannot be read: ${errorMessageFrom(error)}`, type: 'error' }
  }
}

const bubblesOf = async (value: string, fileRoot: string | undefined): Promise<Bubble[]> => {
  if (value.startsWith('data:')) {
    return [
      dataBubble(value),
    ]
  }
  if (value.startsWith('file://'))
    return [await fileBubble(value, fileRoot)]
  return splitFormattedText(formatTelegramText(value)).map(chunk => ({ ...chunk, type: 'text' }))
}

const mediaLabel = (mimeType: string, name: string): string =>
  mimeType.startsWith('audio/')
    ? '[voice]'
    : mimeType.startsWith('image/')
      ? '[photo]'
      : `[file: ${name}]`

export const createSpeech = ({ api, config, fileRoot, store }: SpeechOptions) => {
  const describeError = (label: string, result: { error: unknown, timedOut: boolean }): string => {
    if (result.timedOut)
      return `${label} timed out after ${config.sendTimeoutMs} ms, so its outcome is unknown and it was not retried`
    if (result.error instanceof GrammyError && result.error.error_code < 500)
      return `${label} failed: ${result.error.description}`
    return `${label} outcome is unknown and it was not retried: ${errorMessageFrom(result.error)}`
  }

  const deliver = async <T>(operation: (signal: BotSignal) => Promise<T>, label: string, retry = false): Promise<Delivery<T>> => {
    for (;;) {
      const timeout = AbortSignal.timeout(config.sendTimeoutMs)
      const attempt = await operation(timeout as BotSignal)
        .then(value => ({ ok: true as const, value }))
        .catch((error: unknown) => ({ error, ok: false as const }))
      if (attempt.ok)
        return attempt
      const retryAfter = attempt.error instanceof GrammyError && attempt.error.error_code === 429
        ? attempt.error.parameters?.retry_after
        : undefined
      if (retryAfter === undefined || !retry) {
        return {
          message: describeError(label, { error: attempt.error, timedOut: timeout.aborted }),
          ok: false,
        }
      }
      await sleepWithAbort(retryAfter * 1000)
    }
  }

  const sendOne = async (
    target: Scene,
    text: string,
    entities: MessageEntity[],
    reply: ReplyParameters | undefined,
    forwarded: Record<string, unknown>,
  ): Promise<Delivery<Sent>> => deliver(async (signal) => {
    const message = await api.sendMessage(target.chatId, text, {
      ...forwarded,
      entities,
      ...(target.threadId !== undefined && { message_thread_id: target.threadId }),
      ...(reply !== undefined && { reply_parameters: reply }),
    }, signal)
    return { messageId: message.message_id, sentAt: message.date * 1000 }
  }, 'the next send', true)

  const deliverMedia = async (
    target: Scene,
    bytes: Uint8Array,
    mimeType: string,
    name: string,
    reply: ReplyParameters | undefined,
  ): Promise<Delivery<Sent>> => {
    const audio = mimeType.startsWith('audio/')
    const file = new InputFile(bytes, name)
    const options = {
      ...(target.threadId !== undefined && { message_thread_id: target.threadId }),
      ...(reply !== undefined && { reply_parameters: reply }),
    }
    if (audio)
      await api.sendChatAction(target.chatId, 'record_voice', undefined, AbortSignal.timeout(config.sendTimeoutMs) as BotSignal).catch(() => {})
    const sendFile = async (signal: BotSignal): Promise<Message> => audio
      ? api.sendVoice(target.chatId, file, options, signal)
      : mimeType.startsWith('image/')
        ? api.sendPhoto(target.chatId, file, options, signal)
        : api.sendDocument(target.chatId, file, options, signal)
    return deliver(async (signal) => {
      const message = await sendFile(signal)
      return { messageId: message.message_id, sentAt: message.date * 1000 }
    }, 'the attachment send', true)
  }

  const typeDuring = async (chatId: number, ms: number): Promise<void> => {
    const typing = new AbortController()
    const loop = (async () => {
      while (!typing.signal.aborted) {
        await api.sendChatAction(chatId, 'typing', undefined, typing.signal as BotSignal).catch(() => {})
        if (typing.signal.aborted)
          return
        await sleepWithAbort(config.sendTypingIntervalMs, typing.signal).catch(() => {})
      }
    })()
    await sleepWithAbort(ms)
    typing.abort()
    await loop
  }

  const send = async (
    target: Scene,
    texts: readonly string[],
    reply: ReplyParameters | undefined,
    forwarded: Record<string, unknown>,
  ): Promise<SpeechResult> => {
    const scene = sceneId(target)
    const bubbles = (await Promise.all(texts.map(async text => bubblesOf(text, fileRoot)))).flat()
    const messageIds: number[] = []
    const failed = (message: string): SpeechResult => ({
      failed: true,
      messageIds,
      stoppedBecause: message,
      total: bubbles.length,
    })
    const record = (sent: Sent, text: string): void => {
      messageIds.push(sent.messageId)
      store.messages.recordSent({
        messageId: sent.messageId,
        scene,
        sentAt: sent.sentAt,
        text,
      })
    }
    let remaining = Math.max(0, Date.now() - (store.events.getLatestDeliveryAt(scene) ?? Date.now()))
    const sendTextBubble = async ({ entities, text }: FormattedText, first: boolean): Promise<SpeechResult | undefined> => {
      const paced = Math.min(config.sendPacingCapMs, text.length * config.sendPacingMsPerChar)
      const delay = Math.max(0, paced - remaining)
      remaining = Math.max(0, remaining - paced)
      if (delay > 0)
        await typeDuring(target.chatId, delay)
      const outcome = await sendOne(target, text, entities, first
        ? reply
        : undefined, forwarded)
      if (!outcome.ok)
        return failed(outcome.message)
      record(outcome.value, text)
      return undefined
    }

    const sendMediaOutcome = (delivery: Delivery<Sent>, label: string): SpeechResult | undefined => {
      if (!delivery.ok)
        return failed(delivery.message)
      record(delivery.value, label)
      return undefined
    }

    for (const [index, bubble] of bubbles.entries()) {
      const firstReply = index === 0
        ? reply
        : undefined
      if (bubble.type === 'error')
        return failed(bubble.message)
      const handled = bubble.type === 'text'
        ? await sendTextBubble(bubble, index === 0)
        : sendMediaOutcome(await deliverMedia(target, bubble.bytes, bubble.mimeType, bubble.name, firstReply), mediaLabel(bubble.mimeType, bubble.name))
      if (handled !== undefined)
        return handled
    }
    return { failed: false, messageIds, total: bubbles.length }
  }

  const edit = async (target: Scene, messageId: number, text: string): Promise<Delivery<undefined>> => {
    const formatted = formatTelegramText(text)
    const result = await deliver(async signal => api.editMessageText(target.chatId, messageId, formatted.text, {
      entities: formatted.entities,
    }, signal), 'the edit')
    if (!result.ok)
      return result
    store.messages.editSent({
      messageId,
      scene: sceneId(target),
      text: formatted.text,
    })
    return { ok: true, value: undefined }
  }

  const unsend = async (target: Scene, messageId: number): Promise<Delivery<undefined>> => {
    const result = await deliver(async signal => api.deleteMessage(target.chatId, messageId, signal), 'the unsend')
    if (!result.ok)
      return result
    store.messages.deleteSent({
      messageId,
      scene: sceneId(target),
    })
    return { ok: true, value: undefined }
  }

  const callApi = async (method: string, params: Record<string, unknown> | undefined): Promise<Delivery<unknown>> => {
    const rawCall = api.raw[method as keyof typeof api.raw] as unknown as (
      params: Record<string, unknown>,
      signal: BotSignal,
    ) => Promise<unknown>
    const result = await deliver(async signal => rawCall(params ?? {}, signal), `the call to ${method}`)
    if (!result.ok)
      return result
    const messages = (Array.isArray(result.value)
      ? result.value
      : [result.value]).filter(isMessage)
    for (const message of messages) {
      const text = messageText(message)
      const scene = sceneId(messageScene(message))
      if (message.poll !== undefined)
        store.messages.recordPoll(message.poll.id, scene, message.message_id)
      if (store.chats.hasMessage(scene, message.message_id)) {
        store.messages.editSent({ messageId: message.message_id, scene, text })
      }
      else {
        store.messages.recordSent({
          messageId: message.message_id,
          scene,
          sentAt: message.date * 1000,
          text,
        })
      }
    }
    return result
  }

  return {
    callApi,
    edit,
    send,
    unsend,
  }
}

export type Speech = ReturnType<typeof createSpeech>
