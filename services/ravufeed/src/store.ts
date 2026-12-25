import type { PollResult } from '@ravu/mcp-events'
import type { Database } from 'bun:sqlite'

import type { Feed } from './config'
import type { FeedItem } from './feed'

import { createHash } from 'node:crypto'

import { pollEventLog } from '@ravu/mcp-events'
import { Database as Sqlite } from 'bun:sqlite'

import { matchesFeedFilters, newestItems } from './feed'

export interface FeedStatus {
  cap: number
  error: null | string
  exclude: string[]
  failures: number
  include: string[]
  lastCheckedAt: null | string
  name: string
  pollIntervalMs: number
  url: string
}

export interface ListItemsOptions {
  feed?: string
  limit?: number
  query?: string
}

export interface UpdateFeedPatch {
  cap?: number
  exclude?: string[]
  include?: string[]
  pollIntervalMs?: number
}

interface EventRow {
  data: string
  eventId: string
  feedName: string
  seq: number
  timestamp: string
}

interface FeedItemRow {
  author: null | string
  content: string
  feed: string
  fetchedAt: string
  id: string
  link: string
  summary: string
  time: null | string
  title: string
}

interface FeedRow {
  cap: number
  exclude_patterns: string
  include_patterns: string
  name: string
  poll_interval_ms: number
  url: string
}

interface FeedState {
  etag: null | string
  initialized: number
  lastModified: null | string
}

const normalizePatterns = (patterns: readonly string[] | undefined): string[] => [
  ...new Set((patterns ?? []).map(pattern => pattern.trim()).filter(pattern => pattern !== '')),
]

const parsePatterns = (value: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed)
      ? normalizePatterns(parsed.filter((entry): entry is string => typeof entry === 'string'))
      : []
  }
  catch {
    return []
  }
}

const feedFromRow = (row: FeedRow): Feed => ({
  cap: row.cap,
  exclude: parsePatterns(row.exclude_patterns),
  include: parsePatterns(row.include_patterns),
  name: row.name,
  pollIntervalMs: row.poll_interval_ms,
  url: row.url,
})

const schema = `
  CREATE TABLE IF NOT EXISTS feeds (
    name TEXT PRIMARY KEY,
    url TEXT NOT NULL UNIQUE,
    poll_interval_ms INTEGER NOT NULL DEFAULT 300000,
    cap INTEGER NOT NULL DEFAULT 100,
    include_patterns TEXT NOT NULL DEFAULT '[]',
    exclude_patterns TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS feed_state (
    name TEXT PRIMARY KEY,
    initialized INTEGER NOT NULL DEFAULT 0,
    etag TEXT,
    last_modified TEXT,
    last_checked_at TEXT,
    error TEXT,
    failures INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS feed_seen (
    feed_name TEXT NOT NULL,
    item_id TEXT NOT NULL,
    PRIMARY KEY (feed_name, item_id)
  );
  CREATE TABLE IF NOT EXISTS feed_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    feed_name TEXT NOT NULL,
    event_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    data TEXT NOT NULL,
    UNIQUE (feed_name, event_id)
  );
  CREATE TABLE IF NOT EXISTS feed_items (
    feed_name TEXT NOT NULL,
    item_id TEXT NOT NULL,
    title TEXT NOT NULL,
    link TEXT NOT NULL,
    author TEXT,
    time TEXT,
    summary TEXT NOT NULL,
    content TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (feed_name, item_id)
  );
`

const openDatabase = (path: string): Database => {
  const db = new Sqlite(path)
  db.run('PRAGMA busy_timeout = 5000')
  db.run('PRAGMA journal_mode = WAL')
  db.run(schema)
  return db
}

export const createRavufeedStore = (path: string) => {
  const db = openDatabase(path)
  const stateOf = (name: string): FeedState | undefined => db.query<FeedState, [string]>(
    'SELECT initialized, etag, last_modified AS lastModified FROM feed_state WHERE name = ?',
  ).get(name) ?? undefined

  const ensureState = (name: string): void => {
    db.query('INSERT INTO feed_state (name) VALUES (?) ON CONFLICT (name) DO NOTHING').run(name)
  }

  const normalizeFeed = (feed: Feed): Feed => ({
    cap: feed.cap,
    exclude: normalizePatterns(feed.exclude),
    include: normalizePatterns(feed.include),
    name: feed.name.trim(),
    pollIntervalMs: feed.pollIntervalMs,
    url: feed.url.trim(),
  })

  const insertFeed = (feed: Feed, now: number): void => {
    const normalized = normalizeFeed(feed)
    db.query(`INSERT INTO feeds (name, url, poll_interval_ms, cap, include_patterns, exclude_patterns, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      normalized.name,
      normalized.url,
      normalized.pollIntervalMs,
      normalized.cap,
      JSON.stringify(normalized.include),
      JSON.stringify(normalized.exclude),
      new Date(now).toISOString(),
    )
  }

  const listFeeds = (): Feed[] => db.query<FeedRow, []>(
    'SELECT name, url, poll_interval_ms, cap, include_patterns, exclude_patterns FROM feeds ORDER BY name',
  ).all().map(feedFromRow)

  const getFeed = (name: string): Feed | undefined => {
    const row = db.query<FeedRow, [string]>(
      'SELECT name, url, poll_interval_ms, cap, include_patterns, exclude_patterns FROM feeds WHERE name = ?',
    ).get(name)
    return row
      ? feedFromRow(row)
      : undefined
  }

  const feedByUrl = (url: string): Feed | undefined => {
    const row = db.query<FeedRow, [string]>(
      'SELECT name, url, poll_interval_ms, cap, include_patterns, exclude_patterns FROM feeds WHERE url = ?',
    ).get(url)
    return row
      ? feedFromRow(row)
      : undefined
  }

  const addFeed = (feed: Feed, now = Date.now()): Feed => {
    const normalized = normalizeFeed(feed)
    return db.transaction(() => {
      if (getFeed(normalized.name) !== undefined)
        throw new Error(`A feed named '${normalized.name}' already exists.`)
      const existing = feedByUrl(normalized.url)
      if (existing !== undefined)
        throw new Error(`Feed URL '${normalized.url}' is already subscribed as '${existing.name}'.`)
      insertFeed(normalized, now)
      ensureState(normalized.name)
      return getFeed(normalized.name)!
    })()
  }

  const updateFeed = (name: string, patch: UpdateFeedPatch): Feed | undefined => {
    const existing = getFeed(name)
    if (existing === undefined)
      return undefined
    const updated: Feed = {
      cap: patch.cap ?? existing.cap,
      exclude: patch.exclude === undefined
        ? existing.exclude
        : normalizePatterns(patch.exclude),
      include: patch.include === undefined
        ? existing.include
        : normalizePatterns(patch.include),
      name: existing.name,
      pollIntervalMs: patch.pollIntervalMs ?? existing.pollIntervalMs,
      url: existing.url,
    }
    db.query('UPDATE feeds SET poll_interval_ms = ?, cap = ?, include_patterns = ?, exclude_patterns = ? WHERE name = ?')
      .run(updated.pollIntervalMs, updated.cap, JSON.stringify(updated.include), JSON.stringify(updated.exclude), updated.name)
    return getFeed(updated.name)
  }

  const removeFeed = (name: string): boolean => {
    if (getFeed(name) === undefined)
      return false
    db.transaction(() => {
      db.query('DELETE FROM feeds WHERE name = ?').run(name)
      db.query('DELETE FROM feed_state WHERE name = ?').run(name)
      db.query('DELETE FROM feed_seen WHERE feed_name = ?').run(name)
      db.query('DELETE FROM feed_items WHERE feed_name = ?').run(name)
    })()
    return true
  }

  const saveItems = (feed: Feed, items: FeedItem[], fetchedAt: string): void => {
    for (const item of items) {
      db.query('INSERT INTO feed_seen (feed_name, item_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(feed.name, item.id)
      db.query(`INSERT INTO feed_items (feed_name, item_id, title, link, author, time, summary, content, fetched_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (feed_name, item_id) DO UPDATE SET
          title = excluded.title, link = excluded.link, author = excluded.author,
          time = excluded.time, summary = excluded.summary, content = excluded.content,
          fetched_at = excluded.fetched_at`)
        .run(feed.name, item.id, item.title, item.link, item.author, item.time, item.summary, item.content, fetchedAt)
    }
    const keep = Math.max(feed.cap * 5, 500)
    db.query(`DELETE FROM feed_items WHERE feed_name = ? AND item_id IN (
      SELECT item_id FROM feed_items WHERE feed_name = ?
      ORDER BY COALESCE(time, fetched_at) DESC, rowid DESC LIMIT -1 OFFSET ?
    )`).run(feed.name, feed.name, keep)
  }

  const seedItems = (feed: Feed, items: FeedItem[], fetchedAt: string): void => {
    saveItems(feed, items, fetchedAt)
    db.query('UPDATE feed_state SET initialized = 1 WHERE name = ?').run(feed.name)
  }

  const unseenItems = (feed: Feed, items: FeedItem[]): FeedItem[] => {
    const newItems: FeedItem[] = []
    const freshIds = new Set<string>()
    for (const item of items) {
      const seen = db.query<{ seen: number }, [string, string]>(
        'SELECT EXISTS(SELECT 1 FROM feed_seen WHERE feed_name = ? AND item_id = ?) AS seen',
      ).get(feed.name, item.id)?.seen === 1
      if (!seen && !freshIds.has(item.id)) {
        newItems.push(item)
        freshIds.add(item.id)
      }
    }
    return newItems
  }

  const saveEvent = (feed: Feed, items: FeedItem[], now: number): void => {
    const selected = newestItems(items, feed.cap)
    const ids = selected.map(item => item.id).sort((left, right) => left.localeCompare(right, 'en'))
    const eventId = createHash('sha256')
      .update(JSON.stringify([feed.name, ids]))
      .digest('hex')
    const omitted = items.length - selected.length
    const itemLabel = items.length === 1
      ? 'item'
      : 'items'
    const omittedLabel = omitted > 0
      ? ` (${omitted} omitted)`
      : ''
    const shown = selected.slice(0, 10)
    const lines = shown.map((item) => {
      const meta = [
        item.author === null
          ? undefined
          : `by ${item.author}`,
        item.time === null
          ? undefined
          : item.time,
      ].filter(part => part !== undefined).join(' · ')
      const heading = meta === ''
        ? `- ${item.title}`
        : `- ${item.title} (${meta})`
      return [
        heading,
        item.link === ''
          ? undefined
          : `  ${item.link}`,
        item.summary === ''
          ? undefined
          : `  ${item.summary}`,
      ].filter(part => part !== undefined).join('\n')
    })
    const moreAvailable = items.length - shown.length
    const moreLabel = moreAvailable === 1
      ? 'item'
      : 'items'
    const moreLine = moreAvailable > 0
      ? `\n… and ${moreAvailable} more new ${moreLabel} — use list_items to browse them.`
      : ''
    const body = lines.length === 0
      ? ''
      : `\n${lines.join('\n')}`
    const text = `${feed.name}: ${items.length} new ${itemLabel}${omittedLabel}${body}${moreLine}`
    const data = {
      count: items.length,
      feed: feed.name,
      items: selected.map(item => ({
        author: item.author,
        id: item.id,
        link: item.link,
        summary: item.summary,
        time: item.time,
        title: item.title,
      })),
      omitted,
      text,
    }
    db.query('INSERT INTO feed_events (feed_name, event_id, timestamp, data) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(feed.name, eventId, new Date(now).toISOString(), JSON.stringify(data))
  }

  const checkEvents = (cursor: null | string): PollResult => pollEventLog<EventRow>({
    cursor,
    db,
    name: 'ravufeed',
    select: 'SELECT seq, feed_name AS feedName, event_id AS eventId, timestamp, data FROM feed_events WHERE seq > ? ORDER BY seq ASC',
    table: 'feed_events',
    toOccurrence: row => ({
      _meta: {
        'ravu/people': [],
        'ravu/scene': row.feedName,
      },
      cursor: String(row.seq),
      data: JSON.parse(row.data) as Record<string, unknown>,
      eventId: row.eventId,
      name: 'feed',
      timestamp: row.timestamp,
    }),
  })

  const applyItems = (feed: Feed, items: FeedItem[], headers: { etag?: string, lastModified?: string }, now: number) => {
    const fetchedAt = new Date(now).toISOString()
    return db.transaction(() => {
      const current = getFeed(feed.name)
      if (current === undefined || current.url !== feed.url)
        return 0
      ensureState(current.name)
      const before = stateOf(current.name)!
      const firstPoll = before.initialized === 0
      const matchingItems = items.filter(item => matchesFeedFilters(item, current))
      const newItems = firstPoll
        ? []
        : unseenItems(current, matchingItems)
      const storedIds = firstPoll
        ? new Set<string>()
        : new Set(db.query<{ item_id: string }, [string]>(
            'SELECT item_id FROM feed_items WHERE feed_name = ?',
          ).all(current.name).map(row => row.item_id))
      const newIds = new Set(newItems.map(item => item.id))
      const itemsToSave = firstPoll
        ? matchingItems
        : matchingItems.filter(item => newIds.has(item.id) || storedIds.has(item.id))
      for (const item of items)
        db.query('INSERT INTO feed_seen (feed_name, item_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(current.name, item.id)
      if (firstPoll) {
        seedItems(current, matchingItems, fetchedAt)
      }
      else {
        saveItems(current, itemsToSave, fetchedAt)
        if (newItems.length > 0)
          saveEvent(current, newItems, now)
      }
      db.query('UPDATE feed_state SET etag = COALESCE(?, etag), last_modified = COALESCE(?, last_modified), last_checked_at = ?, error = NULL, failures = 0 WHERE name = ?')
        .run(headers.etag ?? null, headers.lastModified ?? null, fetchedAt, current.name)
      return newItems.length
    })()
  }

  const recordNotModified = (feed: Feed, now: number): void => {
    db.transaction(() => {
      const current = getFeed(feed.name)
      if (current === undefined || current.url !== feed.url)
        return
      ensureState(current.name)
      db.query('UPDATE feed_state SET last_checked_at = ?, error = NULL, failures = 0 WHERE name = ?')
        .run(new Date(now).toISOString(), current.name)
    })()
  }

  const recordFailure = (feed: Feed, message: string, now: number): void => {
    db.transaction(() => {
      const current = getFeed(feed.name)
      if (current === undefined || current.url !== feed.url)
        return
      ensureState(current.name)
      db.query('UPDATE feed_state SET last_checked_at = ?, error = ?, failures = failures + 1 WHERE name = ?')
        .run(new Date(now).toISOString(), message, current.name)
    })()
  }

  const status = (): FeedStatus[] => db.query<FeedRow & { error: null | string, failures: number, lastCheckedAt: null | string }, []>(
    `SELECT f.name, f.url, f.poll_interval_ms, f.cap, f.include_patterns, f.exclude_patterns,
            s.error, s.failures, s.last_checked_at AS lastCheckedAt
     FROM feeds f LEFT JOIN feed_state s ON s.name = f.name
     ORDER BY f.name`,
  ).all().map(row => ({
    cap: row.cap,
    error: row.error,
    exclude: parsePatterns(row.exclude_patterns),
    failures: row.failures ?? 0,
    include: parsePatterns(row.include_patterns),
    lastCheckedAt: row.lastCheckedAt,
    name: row.name,
    pollIntervalMs: row.poll_interval_ms,
    url: row.url,
  }))

  const listItems = (options: ListItemsOptions = {}) => {
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 20)))
    const needle = options.query?.trim().toLowerCase() ?? ''
    const where = options.feed === undefined
      ? ''
      : ' WHERE feed_name = ?'
    const parameters = options.feed === undefined
      ? []
      : [options.feed]
    if (needle === '') {
      return db.query<Omit<FeedItemRow, 'content' | 'fetchedAt'>, (number | string)[]>(
        `SELECT feed_name AS feed, item_id AS id, title, link, author, time, summary
         FROM feed_items${where}
         ORDER BY COALESCE(time, fetched_at) DESC, rowid DESC LIMIT ?`,
      ).all(...parameters, limit)
    }
    const matches: Omit<FeedItemRow, 'content' | 'fetchedAt'>[] = []
    const statement = db.query<Omit<FeedItemRow, 'fetchedAt'>, string[]>(
      `SELECT feed_name AS feed, item_id AS id, title, link, author, time, summary, content
       FROM feed_items${where}
       ORDER BY COALESCE(time, fetched_at) DESC, rowid DESC`,
    )
    for (const row of statement.iterate(...parameters)) {
      if (
        row.title.toLowerCase().includes(needle)
        || row.summary.toLowerCase().includes(needle)
        || row.content.toLowerCase().includes(needle)
      ) {
        matches.push({
          author: row.author,
          feed: row.feed,
          id: row.id,
          link: row.link,
          summary: row.summary,
          time: row.time,
          title: row.title,
        })
        if (matches.length >= limit)
          break
      }
    }
    return matches
  }

  const getItem = (feed: string, id: string): FeedItemRow | undefined => db.query<FeedItemRow, [string, string]>(
    `SELECT feed_name AS feed, item_id AS id, title, link, author, time, summary, content, fetched_at AS fetchedAt
     FROM feed_items WHERE feed_name = ? AND item_id = ?`,
  ).get(feed, id) ?? undefined

  return {
    addFeed,
    applyItems,
    checkEvents,
    close: () => db.close(),
    getFeed,
    getItem,
    listFeeds,
    listItems,
    recordFailure,
    recordNotModified,
    removeFeed,
    stateOf,
    status,
    updateFeed,
  }
}

export type RavufeedStore = ReturnType<typeof createRavufeedStore>
