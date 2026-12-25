import type { Message } from 'grammy/types'

import { z } from 'zod'

export interface Scene {
  chatId: number
  threadId?: number
}

export const sceneId = (scene: Scene): string =>
  scene.threadId === undefined
    ? String(scene.chatId)
    : `${scene.chatId}:${scene.threadId}`

export const parseScene = (value: number | string): Scene | undefined => {
  const text = String(value)
  const topic = /^(-?\d+):(\d+)$/.exec(text)
  if (topic !== null) {
    return {
      chatId: Number.parseInt(topic[1], 10),
      threadId: Number.parseInt(topic[2], 10),
    }
  }
  return /^-?\d+$/.test(text)
    ? {
        chatId: Number.parseInt(text, 10),
      }
    : undefined
}

const MESSAGE_LINK = /^https?:\/\/t\.me\/c\/(\d+)\/(?:(\d+)\/)?(\d+)\/?(?:\?.*)?$/
const GENERAL_TOPIC = 1

/** Reads a private group link such as `https://t.me/c/1234567890/1/42`; topic 1 is a forum's General topic, which has no thread of its own. */
export const parseMessageLink = (link: string): undefined | { messageId: number, scene: Scene } => {
  const match = MESSAGE_LINK.exec(link.trim())
  if (match === null)
    return undefined
  const chatId = Number.parseInt(`-100${match[1]}`, 10)
  const topic = match[2] === undefined
    ? undefined
    : Number.parseInt(match[2], 10)
  return {
    messageId: Number.parseInt(match[3], 10),
    scene: topic === undefined || topic === GENERAL_TOPIC
      ? { chatId }
      : { chatId, threadId: topic },
  }
}

export const chatScene = (scene: Scene): string => String(scene.chatId)

export const sceneRef = z.union([
  z.number().int(),
  z.string().regex(/^-?\d+(?::\d+)?$/),
]).transform((value): Scene => {
  const parsed = parseScene(value)
  if (parsed === undefined)
    throw new Error(`${JSON.stringify(value)} is not a chat id`)
  return parsed
})

export const messageScene = (message: Message): Scene => ({
  chatId: message.chat.id,
  ...(message.is_topic_message === true
    && message.message_thread_id !== undefined
    && { threadId: message.message_thread_id }),
})
