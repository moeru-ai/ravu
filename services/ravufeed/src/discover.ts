import type { FeedItem } from './feed'

import { decodeHTML } from 'entities'

import { parseFeedWithMeta } from './feed'

export const REQUEST_TIMEOUT_MS = 10_000

export const requestHeaders = (): Headers => new Headers({
  'Accept': 'application/atom+xml, application/rss+xml, application/feed+json, application/xml;q=0.9, */*;q=0.8',
  'User-Agent': 'ravufeed/0.0.0 (+https://github.com/moeru-ai/ravu)',
})

interface TagCursor {
  index: number
  tag: string
}

const skipSpaces = (cursor: TagCursor): void => {
  while (cursor.index < cursor.tag.length && /\s/.test(cursor.tag[cursor.index]))
    cursor.index += 1
}

const takeUntil = (cursor: TagCursor, stops: (char: string) => boolean): string => {
  const start = cursor.index
  while (cursor.index < cursor.tag.length && !stops(cursor.tag[cursor.index]))
    cursor.index += 1
  return cursor.tag.slice(start, cursor.index)
}

const readValue = (cursor: TagCursor): string => {
  const quote = cursor.tag[cursor.index]
  if (quote === '"' || quote === '\'') {
    cursor.index += 1
    const value = takeUntil(cursor, char => char === quote)
    cursor.index += 1
    return value
  }
  return takeUntil(cursor, char => /[\s>]/.test(char))
}

const attributesOf = (tag: string): Map<string, string> => {
  const attributes = new Map<string, string>()
  const cursor: TagCursor = { index: tag.toLowerCase().indexOf('link') + 4, tag }
  while (cursor.index < tag.length) {
    skipSpaces(cursor)
    const char = tag[cursor.index]
    if (cursor.index >= tag.length || char === '>')
      break
    if (char === '/') {
      cursor.index += 1
      continue
    }
    const name = takeUntil(cursor, char => /[\s=>/]/.test(char)).toLowerCase()
    skipSpaces(cursor)
    let value = ''
    if (tag[cursor.index] === '=') {
      cursor.index += 1
      skipSpaces(cursor)
      value = decodeHTML(readValue(cursor))
    }
    if (name !== '')
      attributes.set(name, value)
  }
  return attributes
}

const FEED_TYPES = new Map([
  ['application/atom+xml', 0],
  ['application/feed+json', 2],
  ['application/json', 3],
  ['application/rss+xml', 1],
])

const discoveredCandidates = (body: string, base: string): string[] => {
  const candidates: { priority: number, url: string }[] = []
  const seen = new Set<string>()
  for (const match of body.matchAll(/<link\b[^>]*>/gi)) {
    const attributes = attributesOf(match[0])
    const rel = attributes.get('rel')?.toLowerCase() ?? ''
    if (!rel.split(/\s+/).includes('alternate'))
      continue
    const type = attributes.get('type')?.toLowerCase().split(';')[0]?.trim() ?? ''
    const priority = FEED_TYPES.get(type)
    if (priority === undefined)
      continue
    const href = attributes.get('href')?.trim()
    if (href === undefined || href === '')
      continue
    let resolved: URL
    try {
      resolved = new URL(href, base)
    }
    catch {
      continue
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:')
      continue
    if (seen.has(resolved.href))
      continue
    seen.add(resolved.href)
    candidates.push({ priority, url: resolved.href })
  }
  return candidates
    .map((candidate, index) => ({ ...candidate, index }))
    .sort((left, right) => left.priority - right.priority || left.index - right.index)
    .map(candidate => candidate.url)
}

export interface DiscoveredFeed {
  etag?: string
  items: FeedItem[]
  lastModified?: string
  title?: string
  url: string
}

export const discoverFeed = async (url: string, fetcher: typeof fetch = fetch): Promise<DiscoveredFeed> => {
  let parsed: URL
  try {
    parsed = new URL(url)
  }
  catch {
    throw new Error(`Feed URL '${url}' is not a valid URL.`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new Error(`Feed URL '${url}' must use http or https.`)
  const fetchFeed = async (target: string): Promise<{ body: string, etag?: string, lastModified?: string, resolvedUrl: string }> => {
    const response = await fetcher(target, {
      headers: requestHeaders(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok)
      throw new Error(`feed returned HTTP ${response.status}`)
    return {
      body: await response.text(),
      etag: response.headers.get('ETag') ?? undefined,
      lastModified: response.headers.get('Last-Modified') ?? undefined,
      resolvedUrl: response.url || target,
    }
  }
  const first = await fetchFeed(url)
  try {
    const meta = parseFeedWithMeta(first.body)
    return {
      etag: first.etag,
      items: meta.items,
      lastModified: first.lastModified,
      title: meta.title,
      url: first.resolvedUrl,
    }
  }
  catch {
    const candidates = discoveredCandidates(first.body, first.resolvedUrl).slice(0, 5)
    for (const candidate of candidates) {
      try {
        const found = await fetchFeed(candidate)
        const meta = parseFeedWithMeta(found.body)
        return {
          etag: found.etag,
          items: meta.items,
          lastModified: found.lastModified,
          title: meta.title,
          url: found.resolvedUrl,
        }
      }
      catch {
        continue
      }
    }
    throw new Error(`No valid feed was found at '${url}'. Pass a direct feed URL, or a webpage that links to a feed with rel="alternate".`)
  }
}
