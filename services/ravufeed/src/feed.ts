import type { AnyFeed, AtomFeed, JsonFeed, RdfFeed, RssFeed } from 'feedsmith'

import type { Feed } from './config'

import { createHash } from 'node:crypto'

import { decodeHTML } from 'entities'
import { parseFeed as parseFeedDocument } from 'feedsmith'

export interface FeedItem {
  author: null | string
  content: string
  id: string
  link: string
  summary: string
  time: null | string
  title: string
}

const MAX_CONTENT_CHARS = 16_000
const SUMMARY_CHARS = 280

const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g
const HTML_TAG_PATTERN = /<\/?[a-z][\w:-]*(?:\s[^<>]*)?\/?>/gi

const cleanText = (value: string | undefined): string => {
  if (value === undefined || value === '')
    return ''
  const stripped = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(HTML_COMMENT_PATTERN, '')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|pre|section|article)\s*>/gi, '\n')
    .replace(HTML_TAG_PATTERN, '')
  return decodeHTML(stripped)
    .replace(/\xA0/g, ' ')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, index, lines) => line !== '' || (index > 0 && lines[index - 1] !== ''))
    .join('\n')
    .trim()
}

const flattenText = (value: string): string => value.replace(/\s+/g, ' ').trim()

const truncateSummary = (value: string): string => {
  const characters = Array.from(value)
  return characters.length <= SUMMARY_CHARS
    ? value
    : `${characters.slice(0, SUMMARY_CHARS - 1).join('')}…`
}

const truncateContent = (value: string): string => {
  const characters = Array.from(value)
  return characters.length <= MAX_CONTENT_CHARS
    ? value
    : characters.slice(0, MAX_CONTENT_CHARS).join('')
}

interface RawItem {
  author?: string
  content?: string
  id?: string
  link?: string
  summary?: string
  time?: Date | string
  title?: string
}

const timeOf = (value: Date | string | undefined): null | string => {
  if (value === undefined || value === '')
    return null
  const time = value instanceof Date
    ? value
    : new Date(value)
  return Number.isNaN(time.getTime())
    ? null
    : time.toISOString()
}

const textValue = (value: string | undefined): string | undefined => {
  const text = value?.trim()
  return text === undefined || text === ''
    ? undefined
    : text
}

const toFeedItem = (raw: RawItem): FeedItem | null => {
  const title = flattenText(cleanText(raw.title))
  const contentText = cleanText(raw.content ?? raw.summary)
  const summaryText = flattenText(cleanText(raw.summary ?? raw.content))
  if (title === '' && contentText === '' && summaryText === '')
    return null
  const time = timeOf(raw.time)
  const link = textValue(raw.link) ?? ''
  const fallbackId = createHash('sha256')
    .update([
      title,
      time ?? '',
      link,
      summaryText || contentText,
    ].join('\n'))
    .digest('hex')
  const id = textValue(raw.id) ?? (link === ''
    ? fallbackId
    : link)
  return {
    author: textValue(raw.author) ?? null,
    content: truncateContent(contentText),
    id,
    link: link === ''
      ? id
      : link,
    summary: truncateSummary(summaryText),
    time,
    title: title === ''
      ? '(untitled)'
      : title,
  }
}

const rssItemOf = (item: RssFeed.Item<string>): FeedItem | null => toFeedItem({
  author: item.authors?.[0]?.name ?? item.authors?.[0]?.email ?? item.dc?.creators?.[0] ?? item.dcterms?.creators?.[0],
  content: item.content?.encoded ?? item.description,
  id: item.guid?.value,
  link: item.link,
  summary: item.description,
  time: item.pubDate ?? item.dc?.dates?.[0] ?? item.dcterms?.dates?.[0] ?? item.dcterms?.issued?.[0],
  title: item.title,
})

const hasHref = (candidate: { href?: string }): boolean =>
  typeof candidate.href === 'string' && candidate.href.trim() !== ''

const atomItemOf = (entry: AtomFeed.Entry<string>): FeedItem | null => {
  const link = entry.links?.find(candidate => candidate.rel === 'alternate' && hasHref(candidate))
    ?? entry.links?.find(candidate => candidate.rel === undefined && hasHref(candidate))
    ?? entry.links?.find(hasHref)
  return toFeedItem({
    author: entry.authors?.[0]?.name ?? entry.contributors?.[0]?.name ?? entry.dc?.creators?.[0] ?? entry.dcterms?.creators?.[0],
    content: entry.content?.value ?? entry.summary?.value,
    id: entry.id,
    link: link?.href,
    summary: entry.summary?.value,
    time: entry.published ?? entry.updated ?? entry.dc?.dates?.[0] ?? entry.dcterms?.dates?.[0] ?? entry.dcterms?.issued?.[0],
    title: entry.title?.value,
  })
}

const rdfItemOf = (item: RdfFeed.Item<string>): FeedItem | null => toFeedItem({
  author: item.dc?.creators?.[0] ?? item.dcterms?.creators?.[0],
  content: item.content?.encoded ?? item.description,
  id: item.rdf?.about,
  link: item.link,
  summary: item.description,
  time: item.dc?.dates?.[0] ?? item.dcterms?.dates?.[0] ?? item.dcterms?.issued?.[0],
  title: item.title,
})

const jsonItemOf = (item: JsonFeed.Item<string>): FeedItem | null => toFeedItem({
  author: item.authors?.[0]?.name,
  content: item.content_text ?? item.content_html,
  id: item.id,
  link: item.url ?? item.external_url,
  summary: item.summary,
  time: item.date_published ?? item.date_modified,
  title: item.title,
})

export const matchesFeedFilters = (item: FeedItem, feed: Pick<Feed, 'exclude' | 'include'>): boolean => {
  const haystacks = [
    item.title,
    item.summary,
    item.content,
    item.author ?? '',
  ].map(value => value.toLowerCase())
  const matchesAny = (term: string): boolean => haystacks.some(value => value.includes(term.toLowerCase()))
  const include = feed.include.map(term => term.trim()).filter(term => term !== '')
  const exclude = feed.exclude.map(term => term.trim()).filter(term => term !== '')
  if (include.length > 0 && !include.some(matchesAny))
    return false
  if (exclude.some(matchesAny))
    return false
  return true
}

export const parseFeedWithMeta = (body: string): { items: FeedItem[], title: string | undefined } => {
  const text = body.charCodeAt(0) === 0xFEFF
    ? body.slice(1)
    : body
  let parsed: AnyFeed<string>
  try {
    parsed = parseFeedDocument<string>(text)
  }
  catch (error) {
    const message = error instanceof Error
      ? error.message
      : String(error)
    throw new Error(`feed document is not a valid feed: ${message}`)
  }
  const items = parsed.format === 'rss'
    ? (parsed.feed.items ?? []).map(rssItemOf)
    : parsed.format === 'atom'
      ? (parsed.feed.entries ?? []).map(atomItemOf)
      : parsed.format === 'rdf'
        ? (parsed.feed.items ?? []).map(rdfItemOf)
        : (parsed.feed.items ?? []).map(jsonItemOf)
  const rawTitle = parsed.format === 'atom'
    ? parsed.feed.title?.value
    : parsed.feed.title
  const title = flattenText(cleanText(rawTitle))
  return {
    items: items.filter((item): item is FeedItem => item !== null),
    title: title === ''
      ? undefined
      : title,
  }
}

export const parseFeed = (body: string): FeedItem[] => parseFeedWithMeta(body).items

export const newestItems = (items: FeedItem[], cap: number): FeedItem[] => [...items]
  .sort((left, right) => (right.time === null
    ? 0
    : Date.parse(right.time)) - (left.time === null
    ? 0
    : Date.parse(left.time)) || left.id.localeCompare(right.id))
  .slice(0, cap)
