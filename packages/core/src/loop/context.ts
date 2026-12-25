import type { Message } from '@xsai/text'

export interface ContextItem {
  message: Message
  seq?: number
}

const SUMMARY_OPEN = '<summary>'
const CARD_OPEN = '<card>'

const summaryMessage = (summary: string): Message => ({
  content: `${SUMMARY_OPEN}\n${summary}\n</summary>`,
  role: 'user',
})

export const cardMessage = (card: string): Message => ({
  content: `${CARD_OPEN}\n${card}\n</card>`,
  role: 'user',
})

export const isResultMessage = (message: Message): boolean =>
  typeof message.content !== 'string' && message.content.some(part => part.type === 'tool-result')

export const isErased = (message: Message): boolean => typeof message.content === 'string'
  ? message.content === ''
  : message.content.length === 0

export const messagesOf = (items: readonly ContextItem[]): Message[] => items.map(item => item.message)

const withoutThinking = (message: Message): Message | undefined => {
  if (message.role !== 'assistant' || typeof message.content === 'string')
    return message
  const content = message.content.filter(part => part.type !== 'reasoning')
  return content.length === 0
    ? undefined
    : { ...message, content }
}

export const boundaryItems = ({ boundary, card, messages, summary }: {
  boundary: number
  card?: string
  messages: readonly ContextItem[]
  summary: string
}): ContextItem[] => [
  ...(summary === ''
    ? []
    : [
        {
          message: summaryMessage(summary),
        },
      ]),
  ...(card === undefined || card === ''
    ? []
    : [
        {
          message: cardMessage(card),
        },
      ]),
  ...messages.flatMap((item) => {
    const message = item.seq !== undefined && item.seq > boundary
      ? item.message
      : withoutThinking(item.message)
    return message === undefined || isErased(message)
      ? []
      : [
          { ...item, message },
        ]
  }),
]
