import type { EventsDelivery, PollResult } from '../src'

import { Client, fromJsonSchema, InMemoryTransport, StreamableHTTPClientTransport, SUBSCRIPTION_ID_META_KEY } from '@modelcontextprotocol/client'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { describe, expect, it, vi } from 'vitest'

import {
  EVENTS_EXTENSION_ID,
  eventsFetch,
  listEvents,
  parseEventOccurrence,
  parsePollResult,
  registerEvents,
  startEventsClient,
} from '../src'

const anyObject = fromJsonSchema({ type: 'object' })

const occurrence = (eventId: string) => ({
  data: { text: `text of ${eventId}` },
  eventId,
  name: 'updates',
  timestamp: '2026-11-20T10:00:00Z',
})

const pair = async (checks: Record<string, PollResult[]>, delivery: readonly ('poll' | 'push')[] = ['poll', 'push']) => {
  const sequences = new Map(Object.entries(checks).map(([name, results]) => [
    name,
    { index: 0, results },
  ]))
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const stdio = serveStdio(() => {
    const server = new McpServer({ name: 'test-server', version: '0.0.0' }, { capabilities: {} })
    registerEvents(server.server, {
      events: [
        {
          check: ({ cursor: _cursor }) => {
            const sequence = sequences.get('updates')
            if (sequence === undefined || sequence.results.length === 0) {
              return {
                cursor: null,
                events: [],
                hasMore: false,
                truncated: false,
              }
            }
            const result = sequence.results[Math.min(sequence.index, sequence.results.length - 1)]
            sequence.index += 1
            return result
          },
          delivery,
          name: 'updates',
        },
      ],
      heartbeatMs: 50,
      pollMs: 20,
    })
    return server
  }, { transport: serverTransport })
  const client = new Client({ name: 'test-client', version: '0.0.0' }, {
    capabilities: {
      extensions: { [EVENTS_EXTENSION_ID]: {} },
    },
    versionNegotiation: { mode: 'auto' },
  })
  await client.connect(clientTransport)
  return {
    client,
    server: {
      close: async () => stdio.close(),
    },
  }
}

const collect = () => {
  const deliveries: EventsDelivery[] = []
  return {
    deliveries,
    sink: {
      deliver: async (delivery: EventsDelivery) => { deliveries.push(delivery) },
    },
  }
}

const waitFor = async (check: () => boolean): Promise<void> =>
  vi.waitFor(() => { expect(check()).toBe(true) }, { interval: 5, timeout: 5000 })

describe('the events boundary', () => {
  it('rejects occurrences and poll results that do not match the SEP shape', () => {
    expect(parseEventOccurrence({ eventId: 'e', name: 'n' })).toBeNull()
    expect(parseEventOccurrence({ eventId: '', name: 'n', timestamp: 't' })).toBeNull()
    expect(parseEventOccurrence({
      data: 'not-an-object',
      eventId: 'e',
      name: 'n',
      timestamp: 't',
    })).toBeNull()
    expect(parseEventOccurrence({
      cursor: 3,
      data: {},
      eventId: 'e',
      name: 'n',
      timestamp: 't',
    })).toBeNull()
    expect(parseEventOccurrence(occurrence('e1'))).toMatchObject({ cursor: null, eventId: 'e1' })

    expect(parsePollResult({
      cursor: 'c',
      events: 'no',
      hasMore: false,
      truncated: false,
    })).toBeNull()
    expect(parsePollResult({
      cursor: 'c',
      events: [
        { eventId: 'e' },
      ],
      hasMore: false,
      truncated: false,
    })).toBeNull()
    expect(parsePollResult({
      events: [
        occurrence('e1'),
      ],
      hasMore: false,
      resultType: 'complete',
      truncated: false,
    }))
      .toMatchObject({ cursor: null, resultType: 'complete' })
  })
})

describe('client and server over a live connection', () => {
  it('declares extension capabilities, answers events/list with resultType and pagination, and omits listChanged', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const stdio = serveStdio(() => {
      const server = new McpServer({ name: 'test-server', version: '0.0.0' }, { capabilities: {} })
      registerEvents(server.server, {
        events: Array.from({ length: 105 }, (_, index) => ({
          _meta: index === 0
            ? { 'ravu/example': true }
            : undefined,
          check: () => ({
            cursor: null,
            events: [],
            hasMore: false,
            truncated: false,
          }),
          description: `event ${index}`,
          name: `event.${index}`,
        })),
      })
      return server
    }, { transport: serverTransport })
    const client = new Client({ name: 'test-client', version: '0.0.0' }, {
      capabilities: {
        extensions: { [EVENTS_EXTENSION_ID]: {} },
      },
      versionNegotiation: { mode: 'auto' },
    })
    await client.connect(clientTransport)
    expect(client.getProtocolEra()).toBe('modern')
    expect(client.getServerCapabilities()?.extensions?.[EVENTS_EXTENSION_ID]).toEqual({})
    expect((client.getServerCapabilities() as Record<string, unknown>)?.events).toBeUndefined()

    const firstPage = await client.request({ method: 'events/list', params: {} }, anyObject)
    expect(firstPage.nextCursor).toBe('100')
    expect(firstPage.events).toHaveLength(100)
    expect((firstPage.events as { _meta?: unknown }[])[0]?._meta).toEqual({ 'ravu/example': true })

    const all = await listEvents(client)
    expect(all).toHaveLength(105)
    expect(all[104]?.name).toBe('event.104')
    await Promise.all([
      client.close(),
      stdio.close(),
    ])
  })

  it('delivers poll occurrences with their cursor and drains hasMore immediately', async () => {
    const { client, server } = await pair({
      updates: [
        {
          cursor: 'c1',
          events: [
            occurrence('e1'),
          ],
          hasMore: true,
          nextPollMs: 60_000,
          truncated: false,
        },
        {
          cursor: 'c2',
          events: [
            occurrence('e2'),
          ],
          hasMore: false,
          truncated: false,
        },
      ],
    })
    const { deliveries, sink } = collect()
    const handle = startEventsClient(client, {
      pollFloorMs: 10,
      sink,
      subscriptions: [
        { delivery: 'poll', name: 'updates' },
      ],
    })
    await waitFor(() => deliveries.filter(delivery => delivery.type === 'events').length === 2)
    const eventDeliveries = deliveries.filter(delivery => delivery.type === 'events')
    expect(eventDeliveries[0]).toMatchObject({ cursor: 'c1' })
    expect(eventDeliveries[1]).toMatchObject({ cursor: 'c2' })
    await Promise.all([
      handle.stop(),
      client.close(),
      server.close(),
    ])
  })

  it('retries a poll whose delivery failed without advancing the cursor', async () => {
    const cursors: (null | string)[] = []
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const stdio = serveStdio(() => {
      const server = new McpServer({ name: 'test-server', version: '0.0.0' }, { capabilities: {} })
      registerEvents(server.server, {
        events: [
          {
            check: ({ cursor }) => {
              cursors.push(cursor)
              return {
                cursor: 'c1',
                events: [
                  occurrence('e1'),
                ],
                hasMore: false,
                truncated: false,
              }
            },
            delivery: ['poll'],
            name: 'updates',
          },
        ],
        pollMs: 20,
      })
      return server
    }, { transport: serverTransport })
    const client = new Client({ name: 'test-client', version: '0.0.0' }, {
      capabilities: {
        extensions: { [EVENTS_EXTENSION_ID]: {} },
      },
      versionNegotiation: { mode: 'auto' },
    })
    await client.connect(clientTransport)
    const deliveries: EventsDelivery[] = []
    let failed = false
    const handle = startEventsClient(client, {
      pollFloorMs: 10,
      sink: {
        deliver: (delivery) => {
          if (delivery.type === 'events' && !failed) {
            failed = true
            throw new Error('the disk is full')
          }
          deliveries.push(delivery)
        },
      },
      subscriptions: [
        { delivery: 'poll', name: 'updates' },
      ],
    })
    await waitFor(() => deliveries.some(delivery => delivery.type === 'events'))
    expect(cursors[0]).toBeNull()
    expect(cursors[1]).toBeNull()
    expect(deliveries.find(delivery => delivery.type === 'events')).toMatchObject({ cursor: 'c1' })
    await Promise.all([
      handle.stop(),
      client.close(),
      stdio.close(),
    ])
  })

  it('delivers pushed occurrences over events/stream and accepts suggested heartbeatMs', async () => {
    const { client, server } = await pair({
      updates: [
        {
          cursor: 'c1',
          events: [
            occurrence('e1'),
          ],
          hasMore: false,
          truncated: false,
        },
      ],
    })
    const { deliveries, sink } = collect()
    const handle = startEventsClient(client, {
      heartbeatMs: 80,
      sink,
      subscriptions: [
        { delivery: 'push', name: 'updates' },
      ],
    })
    await waitFor(() => deliveries.some(delivery => delivery.type === 'events'))
    expect(deliveries[0]).toMatchObject({ type: 'active' })
    const events = deliveries.find(delivery => delivery.type === 'events')
    expect(events && 'events' in events && events.events?.[0]).toMatchObject({ eventId: 'e1' })
    await Promise.all([
      handle.stop(),
      client.close(),
      server.close(),
    ])
  })

  it('treats a silent push stream as dead after three times the granted heartbeatMs from active', async () => {
    const streamAttempts: number[] = []
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const stdio = serveStdio(() => {
      const server = new McpServer({ name: 'test-server', version: '0.0.0' }, { capabilities: {} })
      server.server.registerCapabilities({
        extensions: { [EVENTS_EXTENSION_ID]: {} },
      })
      server.server.setRequestHandler('events/stream', { params: anyObject, result: anyObject }, async (_params, ctx) => {
        const attempt = streamAttempts.length + 1
        streamAttempts.push(attempt)
        await ctx.mcpReq.notify({
          method: 'notifications/events/active',
          params: {
            _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
            cursor: attempt === 1
              ? 'c1'
              : 'c2',
            heartbeatMs: 40,
            truncated: false,
          },
        })
        if (attempt === 1) {
          // Stay silent past 3 * 40 = 120ms so the client aborts this stream.
          await new Promise<void>(resolve => ctx.mcpReq.signal.addEventListener('abort', () => resolve(), { once: true }))
        }
        else {
          await ctx.mcpReq.notify({
            method: 'notifications/events/event',
            params: {
              ...occurrence('recovered'),
              _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
              cursor: 'c2',
            },
          })
          await ctx.mcpReq.notify({
            method: 'notifications/events/terminated',
            params: {
              _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
              error: {
                code: -32024,
                data: { reason: 'Access revoked' },
                message: 'Forbidden',
              },
            },
          })
        }
        return {
          _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
          resultType: 'complete',
        }
      })
      return server
    }, { transport: serverTransport })
    const client = new Client({ name: 'test-client', version: '0.0.0' }, {
      capabilities: {
        extensions: { [EVENTS_EXTENSION_ID]: {} },
      },
      versionNegotiation: { mode: 'auto' },
    })
    await client.connect(clientTransport)
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)
    // Make reconnect fast enough to stay well within test timeout while testing real jitter scaling
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const { deliveries, sink } = collect()
    const handle = startEventsClient(client, {
      deadAfterMs: 5000,
      sink,
      subscriptions: [
        { delivery: 'push', name: 'updates' },
      ],
    })
    try {
      await waitFor(() => deliveries.some(delivery => delivery.type === 'ended'))
      expect(streamAttempts).toEqual([1, 2])
      expect(deliveries.some(delivery => delivery.type === 'events')).toBe(true)
      expect(deliveries.at(-1)).toMatchObject({ reason: 'Access revoked', type: 'ended' })
      // Verify the 3 * 40ms = 120ms watchdog timer ran (not the 5000ms deadAfterMs).
      expect(setTimeoutSpy.mock.calls.some(call => typeof call[1] === 'number' && call[1] <= 120)).toBe(true)
    }
    finally {
      randomSpy.mockRestore()
      setTimeoutSpy.mockRestore()
      await handle.stop()
      await client.close()
      await stdio.close()
    }
  })

  it('refreshes events/list and resubscribes on terminated NotFound(event) and Unsupported(schema_changed), and keeps stream open on error', async () => {
    let listCalls = 0
    let streamCalls = 0
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const stdio = serveStdio(() => {
      const server = new McpServer({ name: 'test-server', version: '0.0.0' }, { capabilities: {} })
      server.server.registerCapabilities({
        extensions: { [EVENTS_EXTENSION_ID]: {} },
      })
      server.server.setRequestHandler('events/list', { params: anyObject, result: anyObject }, () => {
        listCalls += 1
        return {
          events: [
            {
              delivery: ['push'],
              name: 'updates',
            },
          ],
          resultType: 'complete',
        }
      })
      server.server.setRequestHandler('events/stream', { params: anyObject, result: anyObject }, async (_params, ctx) => {
        streamCalls += 1
        await ctx.mcpReq.notify({
          method: 'notifications/events/active',
          params: {
            _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
            heartbeatMs: 500,
            truncated: false,
          },
        })
        if (streamCalls === 1) {
          await ctx.mcpReq.notify({
            method: 'notifications/events/error',
            params: {
              _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
              error: {
                code: -32603,
                data: { reason: 'transient' },
                message: 'UpstreamError',
              },
            },
          })
          await ctx.mcpReq.notify({
            method: 'notifications/events/terminated',
            params: {
              _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
              error: {
                code: -32026,
                data: { feature: 'payloadSchema', reason: 'schema_changed' },
                message: 'Unsupported',
              },
            },
          })
        }
        else if (streamCalls === 2) {
          await ctx.mcpReq.notify({
            method: 'notifications/events/terminated',
            params: {
              _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
              error: {
                code: -32023,
                data: { kind: 'event' },
                message: 'NotFound',
              },
            },
          })
        }
        else {
          await ctx.mcpReq.notify({
            method: 'notifications/events/event',
            params: {
              ...occurrence('after-refresh'),
              _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
            },
          })
          await ctx.mcpReq.notify({
            method: 'notifications/events/terminated',
            params: {
              _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
              error: { code: -32024, message: 'Forbidden' },
            },
          })
        }
        return {
          _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
          resultType: 'complete',
        }
      })
      return server
    }, { transport: serverTransport })
    const client = new Client({ name: 'test-client', version: '0.0.0' }, {
      capabilities: {
        extensions: { [EVENTS_EXTENSION_ID]: {} },
      },
      versionNegotiation: { mode: 'auto' },
    })
    await client.connect(clientTransport)
    const { deliveries, sink } = collect()
    const handle = startEventsClient(client, {
      sink,
      subscriptions: [
        { delivery: 'push', name: 'updates' },
      ],
    })
    await waitFor(() => deliveries.some(delivery => delivery.type === 'ended'))
    expect(listCalls).toBe(2)
    expect(streamCalls).toBe(3)
    expect(deliveries.some(delivery => delivery.type === 'events')).toBe(true)
    expect(deliveries.filter(delivery => delivery.type === 'ended')).toEqual([
      {
        reason: 'Forbidden',
        subscription: { delivery: 'push', name: 'updates' },
        type: 'ended',
      },
    ])
    await Promise.all([
      handle.stop(),
      client.close(),
      stdio.close(),
    ])
  })

  it('sets Mcp-Name on events/poll and events/stream and resultType on wire responses over Streamable HTTP', async () => {
    const headersSeen: { mcpName: null | string, method?: string }[] = []
    const wireResults: { method?: string, resultType?: unknown }[] = []
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'http-server', version: '0.0.0' }, { capabilities: {} })
      registerEvents(server.server, {
        events: [
          {
            check: ({ cursor }) => ({
              cursor: cursor === null
                ? 'c1'
                : cursor,
              events: cursor === null
                ? [
                    occurrence('e1'),
                  ]
                : [],
              hasMore: false,
              truncated: false,
            }),
            delivery: ['poll', 'push'],
            name: 'updates',
          },
          {
            check: () => ({
              cursor: null,
              events: [],
              hasMore: false,
              truncated: false,
            }),
            delivery: ['poll'],
            name: '通知',
          },
        ],
        heartbeatMs: 40,
        pollMs: 20,
      })
      return server
    })
    const http = Bun.serve({
      fetch: async (request) => {
        let method: string | undefined
        if (request.method === 'POST') {
          const parsed = await request.clone().json() as { method?: string }
          method = parsed.method
          if (method === 'events/poll' || method === 'events/stream') {
            headersSeen.push({
              mcpName: request.headers.get('mcp-name'),
              method,
            })
          }
        }
        const response = await handler.fetch(request)
        if (method === 'events/list' || method === 'events/poll') {
          const text = await response.clone().text()
          const match = /data: (\{.*\})/.exec(text)
          const json = (match !== null
            ? JSON.parse(match[1])
            : JSON.parse(text)) as { result?: { resultType?: unknown } }
          wireResults.push({ method, resultType: json.result?.resultType })
        }
        return response
      },
      port: 0,
    })
    const client = new Client({ name: 'http-client', version: '0.0.0' }, {
      capabilities: {
        extensions: { [EVENTS_EXTENSION_ID]: {} },
      },
      versionNegotiation: { mode: 'auto' },
    })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${http.url.origin}/mcp`), {
      fetch: eventsFetch(),
    }))
    try {
      await listEvents(client)
      await client.request({
        method: 'events/poll',
        params: { name: '通知' },
      }, anyObject)
      const { deliveries, sink } = collect()
      const handle = startEventsClient(client, {
        pollFloorMs: 10,
        sink,
        subscriptions: [
          { delivery: 'poll', name: 'updates' },
          { delivery: 'push', name: 'updates' },
        ],
      })
      await waitFor(() => deliveries.filter(delivery => delivery.type === 'events').length >= 2)
      await handle.stop()
      expect(headersSeen.some(item => item.method === 'events/poll' && item.mcpName === 'updates')).toBe(true)
      expect(headersSeen.some(item => item.method === 'events/stream' && item.mcpName === 'updates')).toBe(true)
      expect(headersSeen.some(item => item.method === 'events/poll' && item.mcpName?.startsWith('=?base64?') === true)).toBe(true)
      expect(wireResults.every(item => item.resultType === 'complete')).toBe(true)
    }
    finally {
      await client.close()
      await handler.close()
      await http.stop(true)
    }
  })

  it('reports truncated polls as gaps', async () => {
    const { client, server } = await pair({
      updates: [
        {
          cursor: 'c9',
          events: [],
          hasMore: false,
          truncated: true,
        },
      ],
    })
    const { deliveries, sink } = collect()
    const handle = startEventsClient(client, {
      sink,
      subscriptions: [
        { delivery: 'poll', name: 'updates' },
      ],
    })
    await waitFor(() => deliveries.some(delivery => delivery.type === 'gap'))
    expect(deliveries.find(delivery => delivery.type === 'gap')).toMatchObject({ cursor: 'c9' })
    await Promise.all([
      handle.stop(),
      client.close(),
      server.close(),
    ])
  })

  it('ends a subscription the server does not know', async () => {
    const { client, server } = await pair({})
    const { deliveries, sink } = collect()
    const handle = startEventsClient(client, {
      sink,
      subscriptions: [
        { delivery: 'poll', name: 'ghost' },
      ],
    })
    await waitFor(() => deliveries.some(delivery => delivery.type === 'ended'))
    expect(deliveries[0]).toMatchObject({ reason: 'error_-32023', type: 'ended' })
    await Promise.all([
      handle.stop(),
      client.close(),
      server.close(),
    ])
  })

  it('does not accumulate abort listeners while polling', async () => {
    const adds = vi.spyOn(AbortSignal.prototype, 'addEventListener')
    const removes = vi.spyOn(AbortSignal.prototype, 'removeEventListener')
    const pending = () => {
      const added = adds.mock.calls.filter(call => call[0] === 'abort').length
      const removed = removes.mock.calls.filter(call => call[0] === 'abort').length
      return added - removed
    }
    const { client, server } = await pair({
      updates: [
        {
          cursor: 'c1',
          events: [],
          hasMore: false,
          truncated: false,
        },
      ],
    })
    const { sink } = collect()
    const handle = startEventsClient(client, {
      pollFloorMs: 10,
      sink,
      subscriptions: [
        { delivery: 'poll', name: 'updates' },
      ],
    })
    await Bun.sleep(300)
    const first = pending()
    await Bun.sleep(300)
    expect(pending() - first).toBeLessThanOrEqual(1)
    await Promise.all([
      handle.stop(),
      client.close(),
      server.close(),
    ])
    adds.mockRestore()
    removes.mockRestore()
  })

  it('clears the binding timer and abort listener when a stream binds', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const clears = vi.spyOn(globalThis, 'clearTimeout')
    const adds = vi.spyOn(AbortSignal.prototype, 'addEventListener')
    const removes = vi.spyOn(AbortSignal.prototype, 'removeEventListener')
    const { client, server } = await pair({
      updates: [
        {
          cursor: 'c1',
          events: [
            occurrence('e1'),
          ],
          hasMore: false,
          truncated: false,
        },
      ],
    })
    const { deliveries, sink } = collect()
    const handle = startEventsClient(client, {
      deadAfterMs: 1234,
      sink,
      subscriptions: [
        { delivery: 'push', name: 'updates' },
      ],
    })
    try {
      await waitFor(() => deliveries.some(delivery => delivery.type === 'events'))
      const index = timers.mock.calls.findIndex(call => call[1] === 1234)
      expect(index).toBeGreaterThanOrEqual(0)
      expect(clears).toHaveBeenCalledWith(timers.mock.results[index].value)
      const listeners = adds.mock.calls.filter(call => call[0] === 'abort' && typeof call[2] === 'object' && call[2]?.once)
      expect(listeners.some(call => removes.mock.calls.some(removed => removed[0] === 'abort' && removed[1] === call[1]))).toBe(true)
    }
    finally {
      await handle.stop()
      await Promise.all([
        client.close(),
        server.close(),
      ])
      timers.mockRestore()
      clears.mockRestore()
      adds.mockRestore()
      removes.mockRestore()
    }
  })

  it('sends no events/* request against a server without the events extension', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const seenMethods: string[] = []
    const stdio = serveStdio(() => {
      const server = new McpServer({ name: 'plain', version: '0.0.0' }, { capabilities: {} })
      server.server.setRequestHandler('events/list', { params: anyObject, result: anyObject }, () => {
        seenMethods.push('events/list')
        return { events: [], resultType: 'complete' }
      })
      server.server.setRequestHandler('events/poll', { params: anyObject, result: anyObject }, () => {
        seenMethods.push('events/poll')
        return {
          cursor: null,
          events: [],
          hasMore: false,
          resultType: 'complete',
          truncated: false,
        }
      })
      return server
    }, { transport: serverTransport })
    const client = new Client({ name: 'test-client', version: '0.0.0' }, {
      capabilities: {
        extensions: { [EVENTS_EXTENSION_ID]: {} },
      },
      versionNegotiation: { mode: 'auto' },
    })
    await client.connect(clientTransport)
    const { deliveries, sink } = collect()
    const handle = startEventsClient(client, {
      sink,
      subscriptions: [
        { delivery: 'poll', name: 'updates' },
      ],
    })
    await Bun.sleep(150)
    expect(deliveries).toEqual([])
    expect(seenMethods).toEqual([])
    await Promise.all([
      handle.stop(),
      client.close(),
      stdio.close(),
    ])
  })
})
