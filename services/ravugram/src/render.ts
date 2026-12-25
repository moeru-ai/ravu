import type { ReactionType } from 'grammy/types'

import { escapeText } from '@ravu/mcp-events'

export const OWN_SENDER_ID = 0

export const time = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  hourCycle: 'h23',
  minute: '2-digit',
})

export interface RenderedMessage extends MessageBody {
  edited: boolean
}

export interface RenderedReaction {
  reaction: string
  reactorId: number
  reactorName: string
}

interface MessageBody {
  messageId: number
  scene: string
  senderId: number
  senderName: string
  sentAt: number
  text: string
}

const renderPerson = (senderId: number, senderName: string, ownerUserId: number): string => {
  if (senderId === OWN_SENDER_ID)
    return 'me'
  const owner = senderId === ownerUserId
    ? ' owner'
    : ''
  const name = JSON.stringify(senderName)
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
  return `${name} user=${senderId}${owner}`
}

const renderSender = (message: MessageBody, ownerUserId: number): string =>
  renderPerson(message.senderId, message.senderName, ownerUserId)

export const renderEventLine = (message: MessageBody, ownerUserId: number, note?: string): string => {
  const edit = note === undefined
    ? ''
    : ` ${note}`
  return `chat=${message.scene} #${message.messageId} ${renderSender(message, ownerUserId)}${edit}: ${escapeText(message.text)}`
}

const edited = (message: RenderedMessage): string => message.edited
  ? ' (edited)'
  : ''

export const renderViewLine = (message: RenderedMessage, ownerUserId: number): string =>
  `#${message.messageId} ${renderSender(message, ownerUserId)} ${time.format(message.sentAt)}${edited(message)}: ${escapeText(message.text)}`

export const renderMessageLines = (
  message: RenderedMessage,
  ownerUserId: number,
  reactions: readonly RenderedReaction[],
): string[] => [
  renderViewLine(message, ownerUserId),
  ...(reactions.length === 0
    ? []
    : [`  reactions: ${reactions.map(reaction => `${reaction.reaction} ${renderPerson(reaction.reactorId, reaction.reactorName, ownerUserId)}`).join(', ')}`]),
]

export const reactionToken = (reaction: ReactionType): string => reaction.type === 'emoji'
  ? reaction.emoji
  : reaction.type === 'custom_emoji'
    ? '[custom emoji]'
    : '[paid reaction]'

const date = new Intl.DateTimeFormat('en-CA', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
})

export const renderSearchLine = (message: RenderedMessage, ownerUserId: number): string =>
  `chat=${message.scene} #${message.messageId} ${renderSender(message, ownerUserId)} ${date.format(message.sentAt)} ${time.format(message.sentAt)}${edited(message)}: ${escapeText(message.text)}`
