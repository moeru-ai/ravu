import type { Journal } from '@ravu/journal'

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { systemNoteLine } from '@ravu/core'
import { escapeText } from 'entities'

const WIKI_LIMIT = 4_000

const CITATION = /#(\d+)/g

export const isEnoent = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

export const readWikiPages = async (directory: string): Promise<Map<string, string>> => {
  const pages = new Map<string, string>()
  const names = await readdir(directory).catch((error: unknown) => {
    if (isEnoent(error))
      return []
    throw error
  })
  for (const name of names) {
    if (!name.endsWith('.md') || name === '_index.md')
      continue
    const text = await readFile(join(directory, name), 'utf8').catch((error: unknown) => {
      if (isEnoent(error))
        return undefined
      throw error
    })
    if (text !== undefined)
      pages.set(name.slice(0, -'.md'.length), text)
  }
  return pages
}

export const citedSourceIds = async (journal: Pick<Journal, 'query'>, text: string): Promise<string[]> => {
  const seqs = new Set([
    ...text.matchAll(CITATION),
  ].map(match => Number.parseInt(match[1], 10)))
  const entries = await Promise.all([...seqs].map(async seq => journal.query({ afterSeq: seq - 1, beforeSeq: seq + 1, limit: 1 })))
  return entries.flat().map(entry => entry.id)
}

const indexText = (index: string): string => index.length > WIKI_LIMIT
  ? `wiki/_index.md is ${index.length} characters, over the ${WIKI_LIMIT} limit. Tidy it so the next version fits.`
  : index

export const wikiIndexBlock = (index: string): string => systemNoteLine('wiki', escapeText(indexText(index)))
