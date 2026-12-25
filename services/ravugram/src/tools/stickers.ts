import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'

import type { StoredSticker } from '../store'
import type { ToolContext } from './context'

import { errorMessageFrom } from '@moeru/std/error'
import { errorResult, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { readSticker } from '../media'

const stickerLine = (sticker: StoredSticker): string => [
  `sticker=${sticker.id}`,
  sticker.emoji,
  sticker.setName === ''
    ? ''
    : `set=${JSON.stringify(sticker.setName)}`,
  sticker.description === ''
    ? ''
    : `words=${JSON.stringify(sticker.description)}`,
].filter(part => part !== '').join(' ')

const stickerList = (stickers: StoredSticker[], empty: string): CallToolResult => textResult(stickers.length === 0
  ? empty
  : stickers.map(stickerLine).join('\n'))

export const registerStickers = (server: McpServer, { api, config, store }: ToolContext, readOnly = false): void => {
  const knownStickerSetNames = (): string[] => [
    ...new Set([
      ...store.stickers.listStickerSetNames(),
      ...config.stickerSets,
    ]),
  ].toSorted((left, right) => left.localeCompare(right))

  const readStickerSet = async (name: string): Promise<CallToolResult | undefined> => {
    if (!config.stickerSets.includes(name) && store.stickers.listStickersInSet(name).length === 0) {
      const known = knownStickerSetNames()
      return errorResult(known.length === 0
        ? `There is no sticker set ${JSON.stringify(name)}, and no sticker set is known.`
        : `There is no sticker set ${JSON.stringify(name)}. The sets you know are ${known.map(set => JSON.stringify(set)).join(', ')}.`)
    }
    try {
      const set = await api.getStickerSet(name)
      store.stickers.saveStickerSet(set.stickers.map(sticker => readSticker(sticker)))
      return undefined
    }
    catch (error) {
      return store.stickers.listStickersInSet(name).length > 0
        ? undefined
        : errorResult(`The sticker set ${JSON.stringify(name)} could not be read: ${errorMessageFrom(error)}`)
    }
  }

  interface StickerInput {
    description?: string
    query?: string
    saved?: boolean
    set?: string
    sticker?: number
  }

  const fields = {
    query: z.string().min(1).optional().describe('An emoji, a set name or words you gave a sticker, to find it by.'),
    saved: z.boolean().optional().describe('List only the stickers you described.'),
    set: z.string().min(1).optional().describe('List one set by name, including a set the config names before any of its stickers arrives.'),
  }

  const run = async ({ description, query, saved, set, sticker }: StickerInput): Promise<CallToolResult> => {
    if (sticker !== undefined) {
      if (description === undefined)
        return errorResult('Give description with sticker to save your words for that sticker.')
      const stored = store.stickers.saveStickerDescription(sticker, description)
      return stored === undefined
        ? errorResult(`There is no sticker ${sticker}. Call stickers to see the ones you know.`)
        : textResult(stickerLine(stored))
    }
    if (set !== undefined) {
      const failure = await readStickerSet(set)
      return failure ?? stickerList(store.stickers.listStickersInSet(set), `There is no sticker in the set ${JSON.stringify(set)}.`)
    }
    if (saved === true)
      return stickerList(store.stickers.listSavedStickers(), 'You have not described a sticker yet.')
    if (query !== undefined)
      return stickerList(store.stickers.findStickers(query), `No sticker matches ${JSON.stringify(query)}.`)
    return stickerList(store.stickers.listRecentStickers(), 'No sticker has arrived yet.')
  }

  if (readOnly) {
    server.registerTool('stickers', {
      description: 'List the stickers you received, saved or know in a set.',
      inputSchema: z.strictObject(fields),
    }, run)
  }
  else {
    server.registerTool('stickers', {
      description: 'List the stickers you received, saved or know in a set, or save your own words for one.',
      inputSchema: z.strictObject({
        ...fields,
        description: z.string().min(1).optional().describe('Your own words for the sticker, saved together with `sticker`.'),
        sticker: z.number().int().optional().describe('The sticker to save `description` for.'),
      }),
    }, run)
  }
}
