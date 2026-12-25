import type { Plugin } from './types'

const LIMIT = 20_000
const KEEP = 10_000
const REPLACEMENT = '[redacted]'

export const largeResults = (): Plugin => ({
  name: 'ravu/large-results',
  postToolCall: (result) => {
    if (typeof result.output !== 'string' || result.output.length <= LIMIT)
      return result
    return {
      ...result,
      output: `${result.output.slice(0, KEEP)}\n…${result.output.length - LIMIT} characters truncated…\n${result.output.slice(-KEEP)}`.toWellFormed(),
    }
  },
})

const redactText = (text: string, secrets: readonly string[]): string => {
  let redacted = text
  for (const secret of secrets) {
    if (secret !== '')
      redacted = redacted.replaceAll(secret, REPLACEMENT)
  }
  return redacted
}

export const redact = (secrets: readonly string[]): Plugin => ({
  name: 'ravu/redact',
  postToolCall: result => ({
    ...result,
    output: typeof result.output === 'string'
      ? redactText(result.output, secrets)
      : result.output.map((part) => {
          if (part.type !== 'text')
            return part
          return {
            ...part,
            text: redactText(part.text, secrets),
          }
        }),
  }),
})
