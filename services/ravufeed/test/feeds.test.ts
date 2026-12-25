import type { Feed } from '../src/config'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { McpServer } from '@modelcontextprotocol/server'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { EVENTS_EXTENSION_ID, registerEvents, startEventsClient } from '@ravu/mcp-events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createMcpSink } from '../../../packages/core/src/mcp/mcp-events'
import { ravufeedDatabasePath } from '../src/config'
import { discoverFeed } from '../src/discover'
import { matchesFeedFilters, parseFeed } from '../src/feed'
import { pollFeed, retryAfterMs, startFeedPolling } from '../src/poll'
import { createRavufeedServer } from '../src/server'
import { createRavufeedStore } from '../src/store'

const rss = (items: string[]): string => `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Fixture</title>${items.join('')}</channel></rss>`
const rssItem = (id: string, date?: string): string => {
  const dateXml = date === undefined
    ? ''
    : `<pubDate>${date}</pubDate>`
  return `<item><title>${id}</title><guid>${id}</guid><link>https://feeds.test/${id}</link>${dateXml}<description>Summary for ${id}</description></item>`
}
const atom = (items: string[]): string => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Fixture</title>${items.join('')}</feed>`
const atomEntry = (id: string, date?: string): string => {
  const dateXml = date === undefined
    ? ''
    : `<updated>${date}</updated>`
  return `<entry><id>${id}</id><title>Atom ${id}</title><link href="https://feeds.test/${id}" rel="alternate"/><summary>Summary for ${id}</summary>${dateXml}</entry>`
}
const rdf = (items: string[]): string => `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel rdf:about="https://feeds.test/"><title>Fixture</title><link>https://feeds.test/</link><description>Fixture feed</description></channel>${items.join('')}</rdf:RDF>`
const rdfItem = (id: string, date = '2026-01-01T00:00:00Z'): string => `<item rdf:about="https://feeds.test/${id}"><title>RDF ${id}</title><link>https://feeds.test/${id}</link><description>Summary for ${id}</description><dc:creator>Creator ${id}</dc:creator><dc:date>${date}</dc:date></item>`
const jsonFeed = (items: unknown[]): string => JSON.stringify({
  items,
  title: 'Fixture',
  version: 'https://jsonfeed.org/version/1.1',
})

const textOf = (result: { content: readonly unknown[] }): string => {
  const first = result.content[0] as undefined | { text?: string, type: string }
  return first?.type === 'text' && typeof first.text === 'string'
    ? first.text
    : ''
}

const delay = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    void timer
  })
}

interface FixtureResponse {
  body: string
  etag?: string
  lastModified?: string
  retryAfter?: string
  status?: number
}

const fixtures: ReturnType<typeof Bun.serve>[] = []
const directories: string[] = []

const serveFixture = (respond: (request: Request) => FixtureResponse): { close: () => Promise<void>, requests: Headers[], url: string } => {
  const requests: Headers[] = []
  const server = Bun.serve({
    fetch: (request) => {
      requests.push(new Headers(request.headers))
      const result = respond(request)
      if (result.status === 304)
        return new Response(null, { status: 304 })
      return new Response(result.body, {
        headers: {
          ...(result.etag !== undefined && { ETag: result.etag }),
          ...(result.lastModified !== undefined && { 'Last-Modified': result.lastModified }),
          ...(result.retryAfter !== undefined && { 'Retry-After': result.retryAfter }),
        },
        status: result.status ?? 200,
      })
    },
    hostname: '127.0.0.1',
    port: 0,
  })
  fixtures.push(server)
  return {
    close: async () => server.stop(true),
    requests,
    url: `http://127.0.0.1:${server.port}/feed.xml`,
  }
}

const feedOf = (url: string, name = 'studio', cap = 100, pollIntervalMs = 300_000, include: string[] = [], exclude: string[] = []): Feed => ({
  cap,
  exclude,
  include,
  name,
  pollIntervalMs,
  url,
})

const stores: ReturnType<typeof createRavufeedStore>[] = []

const makeStore = (): ReturnType<typeof createRavufeedStore> => {
  const store = createRavufeedStore(':memory:')
  stores.push(store)
  return store
}

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(async server => server.stop(true)))
  for (const store of stores.splice(0))
    store.close()
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true })
})

describe('ravufeed', () => {
  it('emits each item once and limits a later event to new items', async () => {
    let items = [
      rssItem('old'),
    ]
    const fixture = serveFixture(() => ({
      body: rss(items),
      etag: '"studio-1"',
    }))
    const store = makeStore()
    const feed = feedOf(fixture.url)
    store.addFeed(feed)

    await pollFeed(feed, store)
    await pollFeed(feed, store)
    expect(store.checkEvents(null).events).toEqual([])

    items = [
      rssItem('new'),
      rssItem('old'),
    ]
    await pollFeed(feed, store)
    await pollFeed(feed, store)

    items = [
      rssItem('later'),
      rssItem('new'),
      rssItem('old'),
    ]
    await pollFeed(feed, store)
    await pollFeed(feed, store)

    const events = store.checkEvents(null).events
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      _meta: { 'ravu/people': [], 'ravu/scene': 'studio' },
      data: {
        count: 1,
        items: [
          { id: 'new' },
        ],
        omitted: 0,
      },
      name: 'feed',
    })
    expect(events[1]?.data).toMatchObject({
      count: 1,
      items: [
        { id: 'later' },
      ],
      omitted: 0,
    })
    expect(events[0]?.data.text).toContain('studio: 1 new item')
    expect(events[0]?.data.text).toContain('- new')
    expect(events[0]?.data.text).toContain('https://feeds.test/new')
    expect(events[0]?.data.text).toContain('Summary for new')
    expect(events[0]?.data.text).not.toContain('more new')
  })

  it('seeds a new feed and keeps seen IDs after a store restart', async () => {
    const fixture = serveFixture(() => ({
      body: rss([
        rssItem('backlog'),
      ]),
    }))
    const directory = mkdtempSync(join(tmpdir(), 'ravufeed-test-'))
    directories.push(directory)
    const databasePath = join(directory, 'ravufeed.db')
    const first = createRavufeedStore(databasePath)
    stores.push(first)
    const feed = feedOf(fixture.url)
    first.addFeed(feed)

    await pollFeed(feed, first)
    expect(first.checkEvents(null).events).toEqual([])
    expect(first.listItems()).toEqual([
      {
        author: null,
        feed: 'studio',
        id: 'backlog',
        link: 'https://feeds.test/backlog',
        summary: 'Summary for backlog',
        time: null,
        title: 'backlog',
      },
    ])
    expect(first.getItem('studio', 'backlog')).toMatchObject({
      content: 'Summary for backlog',
      id: 'backlog',
      title: 'backlog',
    })
    expect(first.getItem('studio', 'missing')).toBeUndefined()
    expect(first.listItems({ query: 'SUMMARY FOR' })).toHaveLength(1)
    expect(first.listItems({ feed: 'other' })).toEqual([])
    first.close()
    stores.splice(stores.indexOf(first), 1)

    const restarted = createRavufeedStore(databasePath)
    stores.push(restarted)
    await pollFeed(feed, restarted)
    expect(restarted.checkEvents(null).events).toEqual([])
  })

  it('emits one capped event for 1,000 new items', async () => {
    let includeItems = false
    const allItems = Array.from({ length: 1000 }, (_, index) => rssItem(`item-${index}`, new Date(Date.UTC(2026, 0, 1, 0, index)).toUTCString()))
    const fixture = serveFixture(() => ({
      body: rss(includeItems
        ? allItems
        : []),
    }))
    const store = makeStore()
    const feed = feedOf(fixture.url, 'studio', 17)
    store.addFeed(feed)

    await pollFeed(feed, store)
    includeItems = true
    await pollFeed(feed, store)

    const events = store.checkEvents(null).events
    expect(events).toHaveLength(1)
    const data = z.object({
      count: z.number(),
      items: z.array(z.object({
        id: z.string(),
      })),
      omitted: z.number(),
    }).parse(events[0]?.data)
    expect(data.count).toBe(1000)
    expect(data.omitted).toBe(983)
    expect(data.items).toHaveLength(17)
    expect(data.items[0]?.id).toBe('item-999')
    const text = events[0]?.data.text as string
    expect(text).toContain('studio: 1000 new items (983 omitted)')
    expect(text).toContain('- item-999')
    expect(text).toContain('https://feeds.test/item-999')
    expect(text).toContain('Summary for item-999')
    expect(text).toContain('… and 990 more new items')
    expect(text).toContain('list_items')
    expect(text).not.toContain('item-989\n')
  })

  it('uses conditional requests and emits nothing for an unchanged feed or 304', async () => {
    let returnNotModified = false
    const fixture = serveFixture(request => returnNotModified && request.headers.get('If-None-Match') === '"etag-1"'
      ? { body: '', status: 304 }
      : {
          body: rss([
            rssItem('item'),
          ]),
          etag: '"etag-1"',
          lastModified: 'Sun, 15 Nov 2026 00:00:00 GMT',
        })
    const store = makeStore()
    const feed = feedOf(fixture.url)
    store.addFeed(feed)

    await pollFeed(feed, store)
    await pollFeed(feed, store)
    returnNotModified = true
    await pollFeed(feed, store)

    expect(fixture.requests[1]?.get('If-None-Match')).toBe('"etag-1"')
    expect(fixture.requests[1]?.get('If-Modified-Since')).toBe('Sun, 15 Nov 2026 00:00:00 GMT')
    expect(fixture.requests[2]?.get('If-None-Match')).toBe('"etag-1"')
    expect(store.checkEvents(null).events).toEqual([])
    expect(fixture.requests[0]?.get('User-Agent')).toBe('ravufeed/0.0.0 (+https://github.com/moeru-ai/ravu)')
    expect(fixture.requests[0]?.get('Accept')).toContain('application/atom+xml')
    expect(fixture.requests[0]?.get('Accept')).toContain('application/rss+xml')
    expect(fixture.requests[0]?.get('Accept')).toContain('application/feed+json')
  })

  it('honours Retry-After on 429 and 503 responses', async () => {
    expect(retryAfterMs(new Headers({ 'Retry-After': '120' }), 1000)).toBe(120_000)
    expect(retryAfterMs(new Headers({
      'Retry-After': new Date(61_000).toUTCString(),
    }), 1000)).toBe(60_000)
    expect(retryAfterMs(new Headers({ 'Retry-After': 'soon' }), 1000)).toBeUndefined()
    expect(retryAfterMs(new Headers(), 1000)).toBeUndefined()

    const fixture = serveFixture(() => ({
      body: 'slow down',
      retryAfter: '45',
      status: 503,
    }))
    const store = makeStore()
    const feed = feedOf(fixture.url)
    store.addFeed(feed)
    const error = await pollFeed(feed, store).catch((caught: unknown) => caught) as Error & { retryAfterMs?: number }
    expect(error.message).toContain('HTTP 503')
    expect(error.retryAfterMs).toBe(45_000)
  })

  it('records a broken feed while continuing to poll another feed', async () => {
    const fixture = serveFixture((request) => {
      const path = new URL(request.url).pathname
      if (path === '/broken.xml')
        return { body: 'unavailable', status: 503 }
      if (path === '/malformed.xml')
        return { body: '<rss><channel></rss>' }
      return {
        body: rss([]),
      }
    })
    const store = makeStore()
    const feeds = [
      feedOf(fixture.url.replace('/feed.xml', '/broken.xml'), 'broken'),
      feedOf(fixture.url.replace('/feed.xml', '/malformed.xml'), 'malformed'),
      feedOf(fixture.url, 'working'),
    ]
    for (const feed of feeds)
      store.addFeed(feed)
    const polling = startFeedPolling(store)
    try {
      await vi.waitFor(() => {
        const status = store.status()
        expect(status).toHaveLength(3)
        expect(status[0]?.name).toBe('broken')
        expect(status[0]?.error).toContain('HTTP 503')
        expect(status[1]?.name).toBe('malformed')
        expect(status[1]?.error).toContain('valid feed')
        expect(status[2]).toMatchObject({ error: null, name: 'working' })
      }, { timeout: 5000 })
    }
    finally {
      await polling.stop()
    }
  })

  it('delivers an event through MCP Events and deduplicates its Journal replay', async () => {
    let includeItems = false
    const fixture = serveFixture(() => ({
      body: rss(includeItems
        ? [
            rssItem('entry-1'),
          ]
        : []),
    }))
    const store = makeStore()
    const feed = feedOf(fixture.url)
    store.addFeed(feed)
    await pollFeed(feed, store)
    includeItems = true
    await pollFeed(feed, store)
    const expectedOccurrence = store.checkEvents(null).events[0]

    const mcpServer = new McpServer({ name: 'ravufeed-test', version: '0.0.0' }, { capabilities: {} })
    registerEvents(mcpServer.server, {
      events: [
        {
          check: ({ cursor }) => store.checkEvents(cursor),
          name: 'feed',
        },
      ],
      heartbeatMs: 50,
      pollMs: 10,
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })
    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ])
    const journal = createSqliteJournal({ path: ':memory:' })
    const sink = createMcpSink({
      capability: 'feed',
      commit: async entries => journal.commit(entries),
      content: async data => ({ data }),
      journal,
    })
    const eventsClient = startEventsClient(client, {
      pollFloorMs: 10,
      sink,
      subscriptions: [
        { delivery: 'push', name: 'feed' },
      ],
    })
    try {
      await vi.waitFor(async () => {
        expect(await journal.query({
          kinds: ['event'],
        })).toHaveLength(1)
      }, { timeout: 5000 })
      const [entry] = await journal.query({
        kinds: ['event'],
      })
      expect(entry).toMatchObject({
        data: {
          capability: 'feed',
          data: {
            items: [
              { id: 'entry-1' },
            ],
          },
          eventName: 'feed',
          scene: 'studio',
        },
        key: `feed:${expectedOccurrence.eventId}`,
      })
      expect(entry?.data.eventId).toMatch(/^[a-f\d]{64}$/)
      await sink.deliver({
        cursor: expectedOccurrence.cursor ?? null,
        events: [expectedOccurrence],
        subscription: { delivery: 'push', name: 'feed' },
        type: 'events',
      })
      expect(await journal.query({
        kinds: ['event'],
      })).toHaveLength(1)
    }
    finally {
      await Promise.all([
        eventsClient.stop(),
        client.close(),
        mcpServer.close(),
        journal.close(),
      ])
    }
  })

  it('parses RSS and Atom, using links as RSS IDs and allowing missing dates', async () => {
    const fixture = serveFixture(() => ({
      body: rss([
        '<item><title>RSS without guid or date</title><link>https://feeds.test/no-guid</link><description>short</description></item>',
      ]),
    }))
    const store = makeStore()
    const rssFeed = feedOf(fixture.url, 'rss')
    store.addFeed(rssFeed)
    await pollFeed(rssFeed, store)

    const atomFixture = serveFixture(() => ({
      body: atom([
        atomEntry('urn:atom:1'),
      ]),
    }))
    const atomFeedConfig = feedOf(atomFixture.url, 'atom')
    store.addFeed(atomFeedConfig)
    await pollFeed(atomFeedConfig, store)

    expect(parseFeed(atom([
      atomEntry('urn:atom:1'),
    ]))[0]).toMatchObject({
      id: 'urn:atom:1',
      link: 'https://feeds.test/urn:atom:1',
      time: null,
    })
    expect(parseFeed(rss(['<item><title>No guid</title><link>https://feeds.test/link-id</link></item>']))[0]).toMatchObject({
      id: 'https://feeds.test/link-id',
      link: 'https://feeds.test/link-id',
      time: null,
    })
    expect(store.status()).toHaveLength(2)
  })

  it('parses RDF and JSON Feed and accepts every empty feed', () => {
    expect(parseFeed(rdf([
      rdfItem('one'),
    ]))[0]).toMatchObject({
      author: 'Creator one',
      content: 'Summary for one',
      id: 'https://feeds.test/one',
      link: 'https://feeds.test/one',
      summary: 'Summary for one',
      time: '2026-01-01T00:00:00.000Z',
      title: 'RDF one',
    })
    expect(parseFeed(jsonFeed([
      {
        authors: [
          { name: 'Dana' },
        ],
        content_html: '<p>Html body</p>',
        content_text: 'Text body',
        date_modified: '2026-01-07T00:00:00Z',
        date_published: '2026-01-06T00:00:00Z',
        external_url: 'https://feeds.test/external',
        id: 'json-1',
        summary: 'Json summary',
        title: 'Json One',
        url: 'https://feeds.test/json-1',
      },
      {
        content_html: '<p>Only html</p>',
        external_url: 'https://feeds.test/external-only',
        id: 'json-2',
      },
    ]))).toEqual([
      {
        author: 'Dana',
        content: 'Text body',
        id: 'json-1',
        link: 'https://feeds.test/json-1',
        summary: 'Json summary',
        time: '2026-01-06T00:00:00.000Z',
        title: 'Json One',
      },
      {
        author: null,
        content: 'Only html',
        id: 'json-2',
        link: 'https://feeds.test/external-only',
        summary: 'Only html',
        time: null,
        title: '(untitled)',
      },
    ])
    expect(parseFeed(atom([]))).toEqual([])
    expect(parseFeed(rss([]))).toEqual([])
    expect(parseFeed(rdf([]))).toEqual([])
    expect(parseFeed(jsonFeed([]))).toEqual([])
  })

  it('strips HTML and decodes entities in summary and content', () => {
    const [item] = parseFeed(rss([
      '<item><title>Fish &amp;amp; Chips</title><guid>html-1</guid><link>https://feeds.test/html-1</link><author>alice@feeds.test (Alice)</author><pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate><description>&lt;p&gt;Fish &amp;amp; Chips &amp;copy; 2026&lt;/p&gt;&lt;script&gt;evil()&lt;/script&gt;</description><content:encoded>&lt;p&gt;Full&lt;br&gt;line &lt;b&gt;bold&lt;/b&gt;&lt;/p&gt;&lt;p&gt;Second para&lt;/p&gt;&lt;style&gt;.x{}&lt;/style&gt;</content:encoded></item>',
      `<item><title>Long</title><guid>html-2</guid><description>${'word '.repeat(100)}</description></item>`,
    ]))
    expect(item).toMatchObject({
      author: 'Alice',
      summary: 'Fish & Chips © 2026',
      time: '2026-01-01T00:00:00.000Z',
      title: 'Fish & Chips',
    })
    expect(item?.content).toBe('Full\nline bold\nSecond para')
    expect(item?.summary).not.toContain('<')
    expect(item?.content).not.toContain('evil')
    const [long] = parseFeed(rss([
      `<item><title>Long</title><guid>html-2</guid><description>${'word '.repeat(100)}</description></item>`,
    ]))
    expect(Array.from(long?.summary ?? '')).toHaveLength(280)
    expect(long?.summary.endsWith('…')).toBe(true)
  })

  it('tolerates a BOM and malformed or incomplete entries', () => {
    const rssBody = rss([
      rssItem('bom'),
    ])
    const bomRss = `\uFEFF${rssBody}`
    expect(parseFeed(bomRss)[0]?.id).toBe('bom')
    const jsonBody = jsonFeed([
      {
        content_text: 'bom json',
        id: 'bom-json',
      },
    ])
    const bomJson = `\uFEFF${jsonBody}`
    expect(parseFeed(bomJson)[0]?.id).toBe('bom-json')

    const [partial] = parseFeed(rss([
      '<item><description>Only a description</description></item>',
    ]))
    expect(partial?.title).toBe('(untitled)')
    expect(partial?.content).toBe('Only a description')
    expect(partial?.id).toMatch(/^[a-f\d]{64}$/)
    expect(partial?.link).toBe(partial?.id)
    const [again] = parseFeed(rss([
      '<item><description>Only a description</description></item>',
    ]))
    expect(again?.id).toBe(partial?.id)

    expect(parseFeed(rss([
      '<item></item>',
      rssItem('kept'),
    ])).map(item => item.id)).toEqual([
      'kept',
    ])
    expect(parseFeed(jsonFeed([
      {},
      {
        id: 'kept-json',
        title: 'Kept',
      },
    ])).map(item => item.id)).toEqual([
      'kept-json',
    ])
    expect(() => parseFeed('<rss><channel></rss>')).toThrow('valid feed')
    expect(() => parseFeed('not a feed')).toThrow('valid feed')
  })

  it('reports status for subscribed feeds', async () => {
    const fixture = serveFixture(() => ({
      body: rss([
        rssItem('item'),
      ]),
    }))
    const store = makeStore()
    store.addFeed(feedOf(fixture.url, 'studio'))
    store.addFeed(feedOf(fixture.url.replace('/feed.xml', '/removed.xml'), 'removed'))
    await pollFeed(feedOf(fixture.url, 'studio'), store)
    await pollFeed(feedOf(fixture.url.replace('/feed.xml', '/removed.xml'), 'removed'), store)
    expect(store.status()).toEqual([
      expect.objectContaining({
        cap: 100,
        error: null,
        exclude: [],
        failures: 0,
        include: [],
        name: 'removed',
        pollIntervalMs: 300_000,
        url: fixture.url.replace('/feed.xml', '/removed.xml'),
      }),
      expect.objectContaining({
        error: null,
        name: 'studio',
        url: fixture.url,
      }),
    ])
    expect(store.status()).toHaveLength(2)
  })

  it('serves status, list_items, get_item and refresh tools with skill instructions', async () => {
    let includeNew = false
    const fixture = serveFixture(() => ({
      body: rss(includeNew
        ? [
            rssItem('fresh', 'Thu, 01 Jan 2026 00:00:00 GMT'),
            rssItem('seeded'),
          ]
        : [
            rssItem('seeded'),
          ]),
    }))
    const store = makeStore()
    const studio = feedOf(fixture.url, 'studio')
    const other = feedOf(fixture.url.replace('/feed.xml', '/other.xml'), 'other')
    store.addFeed(studio)
    store.addFeed(other)
    await pollFeed(studio, store)
    const server = createRavufeedServer({ store })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'ravufeed-tools-test', version: '0.0.0' })
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ])
    try {
      expect(client.getInstructions()).toContain('list_items')
      expect(client.getInstructions()).toContain('get_item')
      expect(client.getInstructions()).toContain('subscribe')
      const toolNames = (await client.listTools()).tools.map(tool => tool.name).sort((left, right) => left.localeCompare(right, 'en'))
      expect(toolNames).toEqual([
        'get_item',
        'list_items',
        'refresh',
        'status',
        'subscribe',
        'unsubscribe',
        'update_feed',
      ])

      const status = JSON.parse(textOf(await client.callTool({
        arguments: {},
        name: 'status',
      }))) as { error: null | string, lastCheckedAt: null | string, name: string }[]
      expect(status.map(entry => entry.name)).toEqual([
        'other',
        'studio',
      ])
      expect(status[0]).toMatchObject({
        cap: 100,
        error: null,
        exclude: [],
        failures: 0,
        include: [],
        lastCheckedAt: null,
        name: 'other',
        pollIntervalMs: 300_000,
      })

      const listed = textOf(await client.callTool({
        arguments: {},
        name: 'list_items',
      }))
      expect(listed).toContain('seeded')
      expect(listed).toContain('https://feeds.test/seeded')
      expect(listed).toContain('id: seeded')
      expect(textOf(await client.callTool({
        arguments: { feed: 'other' },
        name: 'list_items',
      }))).toContain('No feed items found.')
      expect(textOf(await client.callTool({
        arguments: { limit: 1, query: 'SEED' },
        name: 'list_items',
      }))).toContain('seeded')

      const item = textOf(await client.callTool({
        arguments: {
          feed: 'studio',
          id: 'seeded',
        },
        name: 'get_item',
      }))
      expect(item).toContain('Summary for seeded')
      expect(item).toContain('Content:')
      const missing = await client.callTool({
        arguments: {
          feed: 'studio',
          id: 'missing',
        },
        name: 'get_item',
      })
      expect(missing.isError).toBe(true)
      expect(textOf(missing)).toContain('No item \'missing\'')

      includeNew = true
      expect(textOf(await client.callTool({
        arguments: { feed: 'studio' },
        name: 'refresh',
      }))).toContain('studio: 1 new item')
      expect(textOf(await client.callTool({
        arguments: {},
        name: 'list_items',
      }))).toContain('fresh')
      expect(store.getItem('studio', 'fresh')).toMatchObject({
        summary: 'Summary for fresh',
        time: '2026-01-01T00:00:00.000Z',
      })
      const unknown = await client.callTool({
        arguments: { feed: 'nope' },
        name: 'refresh',
      })
      expect(unknown.isError).toBe(true)
      expect(textOf(unknown)).toContain('Unknown feed \'nope\'')
      const all = textOf(await client.callTool({
        arguments: {},
        name: 'refresh',
      }))
      expect(all).toContain('studio: 0 new items')
      expect(all).toContain('other: 0 new items')
    }
    finally {
      await Promise.all([
        client.close(),
        server.close(),
      ])
    }
  })

  it('preserves literal < comparisons and escaped tags, updates existing items, omits content from events, and matches Unicode queries', async () => {
    const [parsed] = parseFeed(rss([
      '<item><guid>cmp</guid><title>5 &lt; 10 and Éclair</title><link>https://feeds.test/cmp</link><description><![CDATA[<p>a &lt; b and &lt;div&gt; literal</p><script>evil()</script>]]></description></item>',
    ]))
    expect(parsed).toMatchObject({
      content: 'a < b and <div> literal',
      summary: 'a < b and <div> literal',
      title: '5 < 10 and Éclair',
    })

    let entries = [
      '<item><guid>e1</guid><title>Éclair v1</title><link>https://feeds.test/e1</link><description>First pastry</description></item>',
    ]
    const fixture = serveFixture(() => ({
      body: rss(entries),
    }))
    const store = makeStore()
    const feed = feedOf(fixture.url)
    store.addFeed(feed)
    await pollFeed(feed, store)
    expect(store.listItems({ query: 'éclair' })).toHaveLength(1)
    expect(store.listItems({ query: 'ÉCLAIR' })).toHaveLength(1)

    entries = [
      '<item><guid>e1</guid><title>Éclair v2</title><link>https://feeds.test/e1</link><description>First pastry</description></item>',
    ]
    await pollFeed(feed, store)
    expect(store.getItem('studio', 'e1')?.title).toBe('Éclair v2')
    expect(store.checkEvents(null).events).toEqual([])

    entries = [
      '<item><guid>e2</guid><title>Second</title><link>https://feeds.test/e2</link><description>Body text</description></item>',
      ...entries,
    ]
    await pollFeed(feed, store)
    const [event] = store.checkEvents(null).events
    const items = (event.data as { items: Record<string, unknown>[] }).items
    expect(items[0]).not.toHaveProperty('content')
  })

  it('shares in-flight polls between background polling and manual refresh and flags single-feed refresh errors', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    const fetcher = (async () => {
      calls += 1
      await gate
      return new Response(rss([
        rssItem('one'),
      ]), { status: 200 })
    }) as unknown as typeof fetch
    const store = makeStore()
    const feed = feedOf('https://feeds.test/shared.xml')
    store.addFeed(feed)
    const polling = startFeedPolling(store, fetcher)
    try {
      await vi.waitFor(() => {
        expect(calls).toBe(1)
      })
      const manual = polling.pollNow(feed)
      expect(calls).toBe(1)
      release()
      await manual
      expect(calls).toBe(1)
    }
    finally {
      await polling.stop()
    }

    store.addFeed(feedOf('https://feeds.test/broken.xml', 'broken'))
    const failingServer = createRavufeedServer({
      fetcher: (async () => new Response('down', { status: 500 })) as unknown as typeof fetch,
      store,
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'ravufeed-error-test', version: '0.0.0' })
    await Promise.all([
      failingServer.connect(serverTransport),
      client.connect(clientTransport),
    ])
    try {
      const result = await client.callTool({
        arguments: { feed: 'broken' },
        name: 'refresh',
      })
      expect(result.isError).toBe(true)
    }
    finally {
      await Promise.all([
        client.close(),
        failingServer.close(),
      ])
    }
  })

  it('answers server/discover over stdio and declares the events extension', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ravufeed-stdio-'))
    directories.push(directory)
    const transport = new StdioClientTransport({
      args: [
        join(import.meta.dirname, '../src/index.ts'),
      ],
      command: 'bun',
      env: {
        ...getDefaultEnvironment(),
        RAVU_HOME: directory,
      },
      stderr: 'pipe',
    })
    const client = new Client({ name: 'ravufeed-stdio-test', version: '0.0.0' }, {
      versionNegotiation: { mode: 'auto' },
    })
    try {
      await client.connect(transport)
      expect(client.getProtocolEra()).toBe('modern')
      expect(client.getServerCapabilities()?.extensions?.[EVENTS_EXTENSION_ID]).toEqual({})
    }
    finally {
      await client.close()
    }
  })

  it('starts with zero configuration in a fresh home', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ravufeed-zero-'))
    directories.push(directory)
    const previous = process.env.RAVU_HOME
    process.env.RAVU_HOME = directory
    try {
      const databasePath = ravufeedDatabasePath()
      expect(databasePath).toBe(join(directory, 'ravufeed', 'ravufeed.db'))
      const store = createRavufeedStore(databasePath)
      stores.push(store)
      expect(store.listFeeds()).toEqual([])
      expect(store.status()).toEqual([])
      const feed = feedOf('https://feeds.test/a.xml', 'studio')
      store.addFeed(feed)
      expect(store.listFeeds()).toEqual([feed])
      expect(() => store.addFeed(feed)).toThrow('already exists')
      expect(() => store.addFeed(feedOf(feed.url, 'other'))).toThrow('already subscribed')
    }
    finally {
      if (previous === undefined)
        delete process.env.RAVU_HOME
      else
        process.env.RAVU_HOME = previous
    }
  })

  it('filters by include and exclude, case-insensitively, and marks filtered items seen', async () => {
    const good = '<item><guid>g1</guid><title>Éclair recipe</title><link>https://feeds.test/g1</link><description>French pastry</description></item>'
    const spam = '<item><guid>s1</guid><title>Éclair offer</title><link>https://feeds.test/s1</link><description>Buy spam now</description></item>'
    const other = '<item><guid>o1</guid><title>Bread news</title><link>https://feeds.test/o1</link><description>Daily loaf</description></item>'
    let items = [good, spam, other]
    const fixture = serveFixture(() => ({
      body: rss(items),
    }))
    const store = makeStore()
    const feed = feedOf(fixture.url, 'studio', 100, 300_000, ['éclair'], ['SPAM'])
    store.addFeed(feed)
    const parsed = parseFeed(rss(items))
    expect(matchesFeedFilters(parsed[0], feed)).toBe(true)
    expect(matchesFeedFilters(parsed[1], feed)).toBe(false)
    expect(matchesFeedFilters(parsed[2], feed)).toBe(false)
    expect(matchesFeedFilters({
      author: 'ÉCLAIR fan',
      content: '',
      id: 'a1',
      link: '',
      summary: '',
      time: null,
      title: 'Post',
    }, {
      exclude: [],
      include: ['éclair'],
    })).toBe(true)

    await pollFeed(feed, store)
    expect(store.listItems().map(item => item.id)).toEqual(['g1'])
    expect(store.checkEvents(null).events).toEqual([])

    store.updateFeed('studio', { exclude: [] })
    await pollFeed(store.getFeed('studio')!, store)
    expect(store.listItems().map(item => item.id)).toEqual(['g1'])
    expect(store.checkEvents(null).events).toEqual([])

    const fresh = '<item><guid>g2</guid><title>Éclair two</title><link>https://feeds.test/g2</link><description>More pastry</description></item>'
    items = [fresh, ...items]
    await pollFeed(store.getFeed('studio')!, store)
    const events = store.checkEvents(null).events
    expect(events).toHaveLength(1)
    expect(events[0]?.data).toMatchObject({
      count: 1,
      items: [
        { id: 'g2' },
      ],
    })
    expect(store.listItems().map(item => item.id).sort((left, right) => left.localeCompare(right, 'en'))).toEqual(['g1', 'g2'])
  })

  it('discovers a feed linked from a webpage, preferring Atom then RSS', async () => {
    const html = '<html><head><link rel="ALTERNATE" type="application/atom+xml" href="/missing.xml"><link rel="alternate" type="application/rss+xml" href="feed.xml"><link rel="alternate" type="application/rss+xml" href="feed.xml"></head><body>Page</body></html>'
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
      if (url.endsWith('/missing.xml'))
        return new Response('nope', { status: 404 })
      if (url.endsWith('/feed.xml')) {
        return new Response(rss([
          rssItem('x'),
        ]), {
          headers: { ETag: '"e1"' },
          status: 200,
        })
      }
      return new Response(html, { status: 200 })
    }) as unknown as typeof fetch
    const discovered = await discoverFeed('https://example.test/page', fetcher)
    expect(discovered.url).toBe('https://example.test/feed.xml')
    expect(discovered.title).toBe('Fixture')
    expect(discovered.etag).toBe('"e1"')
    expect(discovered.items[0]?.id).toBe('x')
    await expect(discoverFeed('ftp://example.test/feed.xml', fetcher)).rejects.toThrow('must use http or https')
    const plain = (async () => new Response('<html><body>Nothing</body></html>', { status: 200 })) as unknown as typeof fetch
    await expect(discoverFeed('https://example.test/plain', plain)).rejects.toThrow('No valid feed was found')
  })

  it('subscribes with a direct feed URL and a webpage URL, seeding without an event', async () => {
    let secondItems = [
      rssItem('second-item'),
    ]
    const fixture = serveFixture((request) => {
      const path = new URL(request.url).pathname
      if (path === '/page')
        return { body: '<html><head><link rel="alternate" type="application/atom+xml" href="/missing.xml"><link rel="alternate" type="application/rss+xml" href="feed.xml"></head><body>Page</body></html>' }
      if (path === '/missing.xml')
        return { body: 'nope', status: 404 }
      if (path === '/second.xml') {
        return {
          body: rss(secondItems),
        }
      }
      if (path === '/direct.xml') {
        return {
          body: rss([
            rssItem('direct-item'),
          ]),
        }
      }
      if (path === '/plain')
        return { body: '<html><body>Nothing here</body></html>' }
      return {
        body: rss([
          rssItem('direct-item'),
        ]),
      }
    })
    const directUrl = fixture.url.replace('/feed.xml', '/direct.xml')
    const pageUrl = fixture.url.replace('/feed.xml', '/page')
    const secondUrl = fixture.url.replace('/feed.xml', '/second.xml')
    const plainUrl = fixture.url.replace('/feed.xml', '/plain')
    const store = makeStore()
    const wake = vi.fn()
    const server = createRavufeedServer({ store, wake })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'ravufeed-subscribe-test', version: '0.0.0' })
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ])
    try {
      const direct = await client.callTool({
        arguments: { name: 'direct', url: directUrl },
        name: 'subscribe',
      })
      expect(direct.isError).toBeFalsy()
      expect(textOf(direct)).toContain('direct')
      expect(textOf(direct)).toContain(directUrl)
      expect(textOf(direct)).toContain('1 seeded item')
      expect(store.listItems({ feed: 'direct' }).map(item => item.id)).toEqual(['direct-item'])
      expect(store.checkEvents(null).events).toEqual([])

      const duplicateUrl = await client.callTool({
        arguments: { name: 'again', url: directUrl },
        name: 'subscribe',
      })
      expect(duplicateUrl.isError).toBe(true)
      expect(textOf(duplicateUrl)).toContain('already subscribed')
      expect(textOf(duplicateUrl)).toContain('direct')

      const duplicateName = await client.callTool({
        arguments: { name: 'direct', url: secondUrl },
        name: 'subscribe',
      })
      expect(duplicateName.isError).toBe(true)
      expect(textOf(duplicateName)).toContain('already exists')

      const fromPage = await client.callTool({
        arguments: { url: pageUrl },
        name: 'subscribe',
      })
      expect(fromPage.isError).toBeFalsy()
      expect(textOf(fromPage)).toContain('Fixture')
      expect(textOf(fromPage)).toContain(fixture.url)
      expect(store.getFeed('Fixture')?.url).toBe(fixture.url)
      expect(store.listItems({ feed: 'Fixture' }).map(item => item.id)).toEqual(['direct-item'])

      const autoNamed = await client.callTool({
        arguments: { url: secondUrl },
        name: 'subscribe',
      })
      expect(autoNamed.isError).toBeFalsy()
      expect(textOf(autoNamed)).toContain('Fixture (2)')
      expect(store.getFeed('Fixture (2)')?.url).toBe(secondUrl)

      const plain = await client.callTool({
        arguments: { url: plainUrl },
        name: 'subscribe',
      })
      expect(plain.isError).toBe(true)
      expect(textOf(plain)).toContain('No valid feed was found')

      expect(wake.mock.calls.length).toBeGreaterThan(0)
      secondItems = [
        rssItem('second-new'),
        ...secondItems,
      ]
      expect(textOf(await client.callTool({
        arguments: { feed: 'Fixture (2)' },
        name: 'refresh',
      }))).toContain('1 new item')
    }
    finally {
      await Promise.all([
        client.close(),
        server.close(),
      ])
    }
  })

  it('updates a feed and unsubscribes it, cleaning up the poller', async () => {
    let items = [
      rssItem('one'),
    ]
    const fixture = serveFixture(() => ({
      body: rss(items),
    }))
    const store = makeStore()
    let calls = 0
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      return fetch(input, init)
    }) as unknown as typeof fetch
    const polling = startFeedPolling(store, fetcher)
    const server = createRavufeedServer({ pollNow: polling.pollNow, store, wake: polling.wake })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'ravufeed-update-test', version: '0.0.0' })
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ])
    try {
      expect(textOf(await client.callTool({
        arguments: { name: 'news', url: fixture.url },
        name: 'subscribe',
      }))).toContain('news')

      const updated = textOf(await client.callTool({
        arguments: {
          cap: 5,
          exclude: ['spam'],
          feed: 'news',
          include: ['one', 'two'],
          poll_interval_ms: 60_000,
        },
        name: 'update_feed',
      }))
      expect(JSON.parse(updated)).toMatchObject({
        cap: 5,
        exclude: ['spam'],
        include: ['one', 'two'],
        pollIntervalMs: 60_000,
      })
      const status = JSON.parse(textOf(await client.callTool({
        arguments: {},
        name: 'status',
      }))) as Record<string, unknown>[]
      expect(status).toHaveLength(1)
      expect(status[0]).toMatchObject({
        cap: 5,
        include: ['one', 'two'],
        name: 'news',
        pollIntervalMs: 60_000,
      })

      const unknownUpdate = await client.callTool({
        arguments: { feed: 'nope', poll_interval_ms: 60_000 },
        name: 'update_feed',
      })
      expect(unknownUpdate.isError).toBe(true)
      expect(textOf(unknownUpdate)).toContain('Unknown feed')

      items = [
        rssItem('two'),
        ...items,
      ]
      expect(textOf(await client.callTool({
        arguments: { feed: 'news' },
        name: 'refresh',
      }))).toContain('news: 1 new item')
      expect(store.checkEvents(null).events).toHaveLength(1)

      expect(textOf(await client.callTool({
        arguments: { feed: 'news' },
        name: 'unsubscribe',
      }))).toContain('Unsubscribed from \'news\'')
      expect(store.getFeed('news')).toBeUndefined()
      expect(store.listItems({ feed: 'news' })).toEqual([])
      expect(store.status()).toEqual([])
      expect(store.checkEvents(null).events).toHaveLength(1)

      const gone = await client.callTool({
        arguments: { feed: 'news' },
        name: 'unsubscribe',
      })
      expect(gone.isError).toBe(true)

      await delay(350)
      const callsAfterRemove = calls
      await delay(350)
      expect(calls).toBe(callsAfterRemove)
    }
    finally {
      await polling.stop()
      await Promise.all([
        client.close(),
        server.close(),
      ])
    }
  })

  it('wakes polling from zero feeds when a feed is subscribed', async () => {
    const store = makeStore()
    let calls = 0
    const fetcher = (async () => {
      calls += 1
      return new Response(rss([
        rssItem('dyn'),
      ]), { status: 200 })
    }) as unknown as typeof fetch
    const polling = startFeedPolling(store, fetcher)
    try {
      await delay(50)
      expect(calls).toBe(0)
      const feed = feedOf('https://feeds.test/dyn.xml', 'dyn', 100, 50)
      store.addFeed(feed)
      polling.wake()
      await vi.waitFor(() => {
        expect(calls).toBeGreaterThan(0)
        expect(store.listItems({ feed: 'dyn' })).toHaveLength(1)
      }, { timeout: 5000 })
      store.removeFeed('dyn')
      polling.wake()
      await delay(300)
      const afterRemove = calls
      await delay(300)
      expect(calls).toBe(afterRemove)
    }
    finally {
      await polling.stop()
    }
  })

  it('omits subscription tools when read-only', async () => {
    const store = makeStore()
    const server = createRavufeedServer({ readOnly: true, store })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'ravufeed-readonly-test', version: '0.0.0' })
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ])
    try {
      const names = (await client.listTools()).tools.map(tool => tool.name).sort((left, right) => left.localeCompare(right, 'en'))
      expect(names).toEqual([
        'get_item',
        'list_items',
        'refresh',
        'status',
      ])
    }
    finally {
      await Promise.all([
        client.close(),
        server.close(),
      ])
    }
  })

  it('decodes HTML entities and uppercase LINK tags during discovery', async () => {
    let seenFeedUrl = ''
    const fixture = serveFixture((request) => {
      const parsed = new URL(request.url)
      if (parsed.pathname === '/feed') {
        seenFeedUrl = request.url
        if (parsed.searchParams.get('cat') === '1' && parsed.searchParams.get('format') === 'rss') {
          return {
            body: rss([
              rssItem('decoded'),
            ]),
          }
        }
        return { body: 'not found', status: 404 }
      }
      return {
        body: '<!doctype html><html><head><LINK rel="alternate" type="application/rss+xml" href="/feed?cat=1&amp;format=rss"></head></html>',
      }
    })
    const discovered = await discoverFeed(fixture.url)
    expect(seenFeedUrl).toContain('cat=1&format=rss')
    expect(discovered.items.map(item => item.id)).toEqual(['decoded'])
  })

  it('ignores in-flight poll results after unsubscribe and avoids polluting a same-name resubscribe', async () => {
    const store = makeStore()
    const oldFeed = store.addFeed(feedOf('https://feeds.test/old.xml', 'news'))
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const slowFetch = (async () => {
      await gate
      return new Response(rss([
        rssItem('stale-item'),
      ]), { status: 200 })
    }) as unknown as typeof fetch

    const inFlight = pollFeed(oldFeed, store, slowFetch)
    expect(store.removeFeed('news')).toBe(true)
    release()
    expect(await inFlight).toBe(0)
    expect(store.listItems({ feed: 'news' })).toEqual([])
    expect(store.status()).toEqual([])

    const replacement = store.addFeed(feedOf('https://feeds.test/new.xml', 'news'))
    const staleCount = store.applyItems(oldFeed, [
      {
        author: null,
        content: 'old body',
        id: 'old-1',
        link: 'https://feeds.test/old-1',
        summary: 'old summary',
        time: null,
        title: 'Old',
      },
    ], {}, Date.now())
    expect(staleCount).toBe(0)
    expect(store.getFeed('news')?.url).toBe(replacement.url)
    expect(store.listItems({ feed: 'news' })).toEqual([])
  })
})
