import type { Content, Message } from '@xsai/text'

const IMAGE_TOKENS = 1_600

const textTokens = (text: string): number => {
  const characters = [...text]
  const wide = characters.filter(character => character.codePointAt(0)! > 0x7F).length
  return Math.ceil((characters.length - wide) / 4) + wide
}

const partTokens = (part: Content): number => {
  switch (part.type) {
    case 'audio':
    case 'file':
    case 'image':
      return IMAGE_TOKENS
    case 'provider':
      return textTokens(JSON.stringify(part.value))
    case 'reasoning':
      return part.content.reduce((total, item) => total + textTokens(item.text), 0)
    case 'refusal':
      return textTokens(part.refusal)
    case 'text':
      return textTokens(part.text)
    case 'tool-call':
      return textTokens(part.name + part.arguments)
    case 'tool-result':
      return typeof part.output === 'string'
        ? textTokens(part.output)
        : part.output.reduce((total, item) => total + partTokens(item), 0)
  }
}

export const estimateTokens = (messages: readonly Message[]): number =>
  messages.reduce((total, message) => total + (typeof message.content === 'string'
    ? textTokens(message.content)
    : message.content.reduce((sum, part) => sum + partTokens(part), 0)), 0)
