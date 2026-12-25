import type { Message } from '@xsai/text'

import type { ContextItem } from './context'
import type { Plugin } from './types'

import { messagesOf } from './context'

const OPEN = '<context source="'
const CLOSE = '">'
const END = '\n</context>'
const REMOVED = ' removed="true" />'

const contextMessage = (name: string, text: string): Message => ({
  content: `${OPEN}${name}${CLOSE}\n${text}${END}`,
  role: 'user',
})

const removedContextMessage = (name: string): Message => ({
  content: `${OPEN}${name}"${REMOVED}`,
  role: 'user',
})

export const isContextMessage = (message: Message): boolean =>
  message.role === 'user' && typeof message.content === 'string' && message.content.startsWith(OPEN)

const scanContext = (messages: readonly Message[]): Map<string, string> => {
  const shown = new Map<string, string>()
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content !== 'string' || !message.content.startsWith(OPEN))
      continue
    const quote = message.content.indexOf('"', OPEN.length)
    if (quote === -1)
      continue
    const name = message.content.slice(OPEN.length, quote)
    const rest = message.content.slice(quote + 1)
    if (rest === REMOVED) {
      shown.delete(name)
      continue
    }
    if (rest.startsWith('>\n') && rest.endsWith(END))
      shown.set(name, rest.slice(2, -END.length))
  }
  return shown
}

export const syncPluginContext = async ({ add, context, plugins }: {
  add: (...messages: Message[]) => Promise<void>
  context: readonly ContextItem[]
  plugins: readonly Plugin[]
}): Promise<void> => {
  const shown = scanContext(messagesOf(context))
  const active = new Set(plugins.map(plugin => plugin.name))
  for (const name of [
    ...shown.keys(),
  ].filter(name => !active.has(name)).toSorted((left, right) => left.localeCompare(right))) {
    await add(removedContextMessage(name))
    shown.delete(name)
  }
  for (const plugin of plugins) {
    const text = await plugin.context?.(messagesOf(context))
    if (text === undefined) {
      if (shown.has(plugin.name)) {
        await add(removedContextMessage(plugin.name))
        shown.delete(plugin.name)
      }
      continue
    }
    if (shown.get(plugin.name) === text)
      continue
    await add(contextMessage(plugin.name, text))
    shown.set(plugin.name, text)
  }
}
