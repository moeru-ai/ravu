import type { CallToolResult } from '@modelcontextprotocol/server'

import type { Feed } from './config'
import type { RavufeedStore } from './store'

import { stderr } from 'node:process'

import { McpServer } from '@modelcontextprotocol/server'
import { errorMessageFrom } from '@moeru/std/error'
import { parseSkill } from '@ravu/core'
import { errorResult, registerEvents, serveMcp, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import skill from './skill.md' with { type: 'text' }

import { ravufeedDatabasePath } from './config'
import { discoverFeed } from './discover'
import { matchesFeedFilters } from './feed'
import { pollFeed, startFeedPolling } from './poll'
import { createRavufeedStore } from './store'

const instructions = parseSkill(skill, 'ravufeed').body

export const createRavufeedServer = ({
  fetcher = fetch,
  pollNow,
  readOnly = false,
  store,
  wake,
}: {
  fetcher?: typeof fetch
  pollNow?: (feed: Feed) => Promise<number>
  readOnly?: boolean
  store: RavufeedStore
  wake?: () => void
}): McpServer => {
  const server = new McpServer(
    { name: 'ravufeed', version: '0.0.0' },
    {
      capabilities: { tools: {} },
      instructions,
    },
  )
  const inflight = new Map<string, Promise<number>>()
  const refreshFeed = pollNow ?? (async (feed: Feed): Promise<number> => {
    const pending = inflight.get(feed.name)
    if (pending !== undefined)
      return pending
    const task = (async () => {
      try {
        return await pollFeed(feed, store, fetcher)
      }
      catch (error) {
        store.recordFailure(feed, errorMessageFrom(error) ?? String(error), Date.now())
        throw error
      }
      finally {
        inflight.delete(feed.name)
      }
    })()
    inflight.set(feed.name, task)
    return task
  })

  server.registerTool('status', {
    description: 'Show every subscribed feed, its URL, poll interval, cap, include/exclude filters, last poll time and current failure.',
    inputSchema: z.strictObject({}),
  }, async () => textResult(JSON.stringify(store.status())))

  server.registerTool('list_items', {
    description: 'List recent items stored from the subscribed feeds, newest first. Full content is omitted; use get_item to read one item.',
    inputSchema: z.strictObject({
      feed: z.string().optional().describe('Only items from this feed name.'),
      limit: z.number().int().min(1).max(100).default(20).describe('Maximum number of items to return.'),
      query: z.string().optional().describe('Case-insensitive text to match against the title, summary or content.'),
    }),
  }, async ({ feed, limit, query }) => {
    const items = store.listItems({
      ...(feed !== undefined && { feed }),
      limit,
      ...(query !== undefined && { query }),
    })
    if (items.length === 0)
      return textResult('No feed items found.')
    return textResult(items.map((item) => {
      const meta = [
        item.time === null
          ? undefined
          : item.time,
        item.author === null
          ? undefined
          : `by ${item.author}`,
      ].filter(part => part !== undefined).join(' · ')
      const heading = meta === ''
        ? `- ${item.title} [${item.feed}]`
        : `- ${item.title} (${meta}) [${item.feed}]`
      return [
        heading,
        item.link === ''
          ? undefined
          : `  ${item.link}`,
        item.summary === ''
          ? undefined
          : `  ${item.summary}`,
        `  id: ${item.id}`,
      ].filter(part => part !== undefined).join('\n')
    }).join('\n'))
  })

  server.registerTool('get_item', {
    description: 'Read one stored feed item in full, including its cleaned plain-text content.',
    inputSchema: z.strictObject({
      feed: z.string().describe('The feed name the item came from, as shown by list_items.'),
      id: z.string().describe('The item id, as shown by list_items.'),
    }),
  }, async ({ feed, id }): Promise<CallToolResult> => {
    const item = store.getItem(feed, id)
    if (item === undefined)
      return errorResult(`No item '${id}' in feed '${feed}'. Use list_items to find item ids for that feed.`)
    return textResult([
      item.title,
      `Feed: ${item.feed}`,
      item.author === null
        ? undefined
        : `Author: ${item.author}`,
      item.time === null
        ? undefined
        : `Time: ${item.time}`,
      item.link === ''
        ? undefined
        : `Link: ${item.link}`,
      `Id: ${item.id}`,
      item.summary === ''
        ? undefined
        : `\nSummary:\n${item.summary}`,
      item.content === ''
        ? undefined
        : `\nContent:\n${item.content}`,
    ].filter(part => part !== undefined).join('\n'))
  })

  server.registerTool('refresh', {
    description: 'Poll a subscribed feed now instead of waiting for the next scheduled poll, and report how many new items each feed produced.',
    inputSchema: z.strictObject({
      feed: z.string().optional().describe('Name of one subscribed feed to poll. Omit to poll every subscribed feed.'),
    }),
  }, async ({ feed }) => {
    const feeds = store.listFeeds()
    const targets = feed === undefined
      ? feeds
      : feeds.filter(candidate => candidate.name === feed)
    if (feed !== undefined && targets.length === 0) {
      const names = feeds.map(candidate => candidate.name)
      const subscribed = names.length === 0
        ? 'none'
        : names.join(', ')
      return errorResult(`Unknown feed '${feed}'. Subscribed feeds: ${subscribed}.`)
    }
    if (targets.length === 0)
      return textResult('No feeds subscribed.')
    const outcomes = await Promise.all(targets.map(async (target) => {
      try {
        const count = await refreshFeed(target)
        const label = count === 1
          ? 'item'
          : 'items'
        return { failed: false, line: `${target.name}: ${count} new ${label}` }
      }
      catch (error) {
        return { failed: true, line: `${target.name}: failed: ${errorMessageFrom(error) ?? String(error)}` }
      }
    }))
    if (feed !== undefined && outcomes[0]?.failed)
      return errorResult(outcomes[0].line)
    return textResult(outcomes.map(outcome => outcome.line).join('\n'))
  })

  if (!readOnly) {
    server.registerTool('subscribe', {
      description: 'Subscribe to a feed by its direct feed URL or by a webpage URL, which is searched for a linked feed. The feed and its current items are stored straight away.',
      inputSchema: z.strictObject({
        cap: z.number().int().positive().optional().describe('Maximum items kept in an event for this feed.'),
        exclude: z.array(z.string()).optional().describe('Terms that keep an item out of this feed, matched case-insensitively.'),
        include: z.array(z.string()).optional().describe('Terms an item must match to be kept, matched case-insensitively.'),
        name: z.string().optional().describe('Name for this feed. Defaults to the feed title, or the hostname.'),
        poll_interval_ms: z.number().int().min(1000).optional().describe('How often to poll this feed, in milliseconds.'),
        url: z.string().describe('The feed URL, or a webpage URL that links to one.'),
      }),
    }, async ({ cap, exclude, include, name, poll_interval_ms, url }): Promise<CallToolResult> => {
      try {
        const discovered = await discoverFeed(url, fetcher)
        const byUrl = store.listFeeds().find(candidate => candidate.url === discovered.url)
        if (byUrl !== undefined)
          return errorResult(`Feed URL '${discovered.url}' is already subscribed as '${byUrl.name}'.`)
        const explicit = name?.trim() ?? ''
        let candidateName = explicit !== ''
          ? explicit
          : (discovered.title?.trim() ?? '') !== ''
              ? discovered.title!.trim()
              : new URL(discovered.url).hostname
        if (explicit !== '') {
          if (store.getFeed(candidateName) !== undefined)
            return errorResult(`A feed named '${candidateName}' already exists.`)
        }
        else {
          let suffix = 2
          while (store.getFeed(candidateName) !== undefined) {
            candidateName = `${discovered.title?.trim() ?? new URL(discovered.url).hostname} (${suffix})`
            suffix += 1
          }
        }
        const feed: Feed = {
          cap: cap ?? 100,
          exclude: exclude ?? [],
          include: include ?? [],
          name: candidateName,
          pollIntervalMs: poll_interval_ms ?? 300_000,
          url: discovered.url,
        }
        const saved = store.addFeed(feed)
        try {
          const seeded = discovered.items.filter(item => matchesFeedFilters(item, saved)).length
          store.applyItems(saved, discovered.items, {
            etag: discovered.etag,
            lastModified: discovered.lastModified,
          }, Date.now())
          wake?.()
          const label = seeded === 1
            ? 'item'
            : 'items'
          return textResult(`Subscribed to '${saved.name}' (${saved.url}) with ${seeded} seeded ${label}.`)
        }
        catch (error) {
          store.removeFeed(saved.name)
          throw error
        }
      }
      catch (error) {
        return errorResult(errorMessageFrom(error) ?? String(error))
      }
    })

    server.registerTool('unsubscribe', {
      description: 'Remove a subscribed feed and its stored items. Events already sent stay sent.',
      inputSchema: z.strictObject({
        feed: z.string().describe('The feed name to remove.'),
      }),
    }, async ({ feed }): Promise<CallToolResult> => {
      if (!store.removeFeed(feed)) {
        const names = store.listFeeds().map(candidate => candidate.name)
        const subscribed = names.length === 0
          ? 'none'
          : names.join(', ')
        return errorResult(`Unknown feed '${feed}'. Subscribed feeds: ${subscribed}.`)
      }
      wake?.()
      return textResult(`Unsubscribed from '${feed}'.`)
    })

    server.registerTool('update_feed', {
      description: 'Change a subscribed feed polling interval, cap, or include and exclude terms.',
      inputSchema: z.strictObject({
        cap: z.number().int().positive().optional().describe('Maximum items kept in an event for this feed.'),
        exclude: z.array(z.string()).optional().describe('Terms that keep an item out of this feed. An empty list clears them.'),
        feed: z.string().describe('The feed name to update.'),
        include: z.array(z.string()).optional().describe('Terms an item must match to be kept. An empty list clears them.'),
        poll_interval_ms: z.number().int().min(1000).optional().describe('How often to poll this feed, in milliseconds.'),
      }),
    }, async ({ cap, exclude, feed, include, poll_interval_ms }): Promise<CallToolResult> => {
      const updated = store.updateFeed(feed, {
        cap,
        exclude,
        include,
        pollIntervalMs: poll_interval_ms,
      })
      if (updated === undefined) {
        const names = store.listFeeds().map(candidate => candidate.name)
        const subscribed = names.length === 0
          ? 'none'
          : names.join(', ')
        return errorResult(`Unknown feed '${feed}'. Subscribed feeds: ${subscribed}.`)
      }
      wake?.()
      return textResult(JSON.stringify(updated))
    })
  }

  registerEvents(server.server, {
    events: [
      {
        check: ({ cursor }) => store.checkEvents(cursor),
        description: 'New items from a subscribed RSS, Atom, RDF or JSON feed.',
        name: 'feed',
      },
    ],
    pollMs: 1000,
  })
  return server
}

export const startRavufeed = async ({ readOnly = false }: { readOnly?: boolean } = {}): Promise<void> => {
  const store = createRavufeedStore(ravufeedDatabasePath())
  const polling = startFeedPolling(store)
  try {
    await serveMcp({
      close: async () => {
        await polling.stop()
        store.close()
      },
      createServer: () => createRavufeedServer({
        pollNow: polling.pollNow,
        readOnly,
        store,
        wake: polling.wake,
      }),
      name: 'ravufeed',
      transport: 'stdio',
    })
  }
  catch (error) {
    stderr.write(`ravufeed: ${errorMessageFrom(error)}\n`)
    await polling.stop()
    store.close()
    throw error
  }
}
