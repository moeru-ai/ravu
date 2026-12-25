import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createMcpHandler, fromJsonSchema, McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { memorySkillFiles, skillEntry, SkillsExtension } from '@modelcontextprotocol/server/ext/skills'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { EVENTS_EXTENSION_ID, registerEvents } from '@ravu/mcp-events'
import { describe, expect, it, vi } from 'vitest'

import { createAttachmentStore } from '../../src/attachments'
import { connectServer } from '../../src/mcp/connect'
import { createMcpSink } from '../../src/mcp/mcp-events'
import { useHost } from '../fixtures/host-harness'

const text = (value: unknown): string => JSON.stringify(value)

describe.concurrent('the host with MCP servers', () => {
  it('gives her a plain server\'s tools, named the same in the Journal and on the wire', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__echo', 'c1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          { name: 'echo', result: 'pong' },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    expect(h.toolNames(h.requests[0])).toContain('world__echo')
    expect(h.toolNames(h.requests[0])).not.toContain('world.echo')
    expect(h.toolNames(h.requests[1])).toEqual(h.toolNames(h.requests[0]))
    expect(h.fakeMarks()).toEqual(['call:echo'])

    const assistant = (await h.entries()).find(entry => entry.kind === 'message' && entry.data.role === 'assistant')
    expect(text(assistant?.data)).toContain('world__echo')
    expect(text(assistant?.data)).not.toContain('world.echo')
    expect((await h.toolResults())[0]).toMatchObject({ callId: 'c1', output: 'pong' })
  })

  it('puts each server\'s instructions in context in mcpServers order', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      first: h.fakeServer({ FAKE_INSTRUCTIONS: 'First instructions.' }),
      second: h.fakeServer({ FAKE_INSTRUCTIONS: 'Second instructions.' }),
    }, {
      HOST_CARD: 'A card.',
    }))
    await h.send(host, 'go')
    await h.waitForRequests(1)

    expect(h.requests[0].instructions).toContain('A card.')
    const context = h.requests[0].input.find(item => typeof item.content === 'string' && item.content.startsWith('<context source="ravu/mcp">'))?.content as string
    expect(context).toContain('First instructions.\n\nSecond instructions.')
  })

  it('ingests a poll event exactly once, keeps the cursor in the entry, and wakes her', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const occurrence = {
      data: {
        actor: { id: '1001', name: 'alice' },
        scene: 'chat:1',
        text: 'hello from outside',
      },
      eventId: 'e1',
      name: 'updates',
      timestamp: '2026-11-20T10:00:00Z',
    }
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c1',
                events: [occurrence],
                hasMore: false,
                truncated: false,
              },
              {
                cursor: 'c1',
                events: [occurrence],
                hasMore: false,
                truncated: false,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }))

    await h.waitForRequests(1)
    const events = (await h.entries()).filter(entry => entry.kind === 'event' && h.eventId(entry) === 'e1')
    expect(events).toHaveLength(1)
    expect(events[0].key).toBe('world:e1')
    expect(events[0].data).toMatchObject({ cursor: 'c1', eventName: 'updates' })
    expect('data' in events[0].data
      ? events[0].data.data
      : undefined).toEqual(occurrence.data)
    expect(text(h.requests[0].input)).toContain('hello from outside')
    await h.kill(host)
  })

  it('starts a server with Events subscriptions once, with no probe process', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const starts = join(h.dir, 'starts')
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
          FAKE_STARTS: starts,
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }))
    await vi.waitFor(() => expect(h.fakeMarks()).toContain('check:updates:null'), { timeout: 30_000 })

    expect(readFileSync(starts, 'utf8')).toBe('start\n')
    await h.kill(host)
  })

  it('calls the hidden erase tool its manifest names, and never offers it to the model', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const occurrence = {
      data: {
        scene: 'chat:1',
        text: 'to erase',
      },
      eventId: 'e1',
      name: 'updates',
      timestamp: '2026-11-20T10:00:00Z',
    }
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c1',
                events: [occurrence],
                hasMore: false,
                truncated: false,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
          FAKE_TOOLS: JSON.stringify([
            { name: 'echo' },
            { name: 'erase', readArgument: 'scene' },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }, {
      HOST_MCP_ERASE: 'erase',
    }))

    await h.waitForRequests(1)
    expect(h.toolNames(h.requests[0])).toContain('world__echo')
    expect(h.toolNames(h.requests[0])).not.toContain('world__erase')

    const event = (await h.entries()).find(entry => entry.kind === 'event' && h.eventId(entry) === 'e1')
    await h.send(host, `!erase ${event?.id}`)
    await vi.waitFor(() => expect(h.fakeMarks()).toContain('call:erase'), { interval: 10, timeout: 5000 })
    await vi.waitFor(() => expect(h.fakeMarks()).toContain('argument:chat:1'), { interval: 10, timeout: 5000 })
    await h.kill(host)
  })

  it('turns truncated: true into a gap event she can read', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c9',
                events: [],
                hasMore: false,
                truncated: true,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }))

    await h.waitForRequests(1)
    const gap = (await h.entries()).find(entry => entry.kind === 'event' && text(entry.data).includes('skipped events'))
    expect(gap).toBeDefined()
    expect(gap?.data).toMatchObject({ capability: 'world', cursor: 'c9' })
    expect(text(h.requests[0].input)).toContain('skipped events')
    await h.kill(host)
  })

  it('resumes a poll cursor after a restart and never duplicates an event', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const occurrence = {
      data: { text: 'first one' },
      eventId: 'e1',
      name: 'updates',
      timestamp: '2026-11-20T10:00:00Z',
    }
    const later = {
      data: { text: 'second one' },
      eventId: 'e2',
      name: 'updates',
      timestamp: '2026-11-20T10:01:00Z',
    }
    const config = {
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c1',
                events: [occurrence],
                hasMore: false,
                truncated: false,
              },
              {
                cursor: 'c2',
                events: [occurrence, later],
                hasMore: false,
                truncated: false,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }
    h.script = [
      { text: '' },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv(config))
    await h.waitForRequests(1)
    await vi.waitFor(async () => {
      expect((await h.entries()).filter(entry => entry.kind === 'event' && h.eventId(entry) === 'e2')).toHaveLength(1)
    }, { interval: 10, timeout: 30_000 })
    await vi.waitFor(async () => {
      const all = await h.entries()
      const event = all.find(entry => entry.kind === 'event' && h.eventId(entry) === 'e2')
      expect(all.some(entry => entry.kind === 'message' && entry.causedBy?.includes(event?.id ?? ''))).toBe(true)
      expect(all.some(entry => entry.kind === 'turn' && entry.data.phase === 'end' && entry.seq > (event?.seq ?? Infinity))).toBe(true)
    }, { interval: 10, timeout: 30_000 })
    await h.kill(host)

    h.script = [
      { text: '' },
    ]
    await h.startHost(h.hostEnv(config))
    await vi.waitFor(async () => {
      const events = (await h.entries()).filter(entry => entry.kind === 'event' && h.eventId(entry) !== undefined)
      expect(events.filter(entry => h.eventId(entry) === 'e1')).toHaveLength(1)
      expect(events.filter(entry => h.eventId(entry) === 'e2')).toHaveLength(1)
      expect(h.fakeMarks()).toContain('check:updates:c2')
    }, { interval: 10, timeout: 30_000 })
  })

  it('ingests a pushed event over events/stream', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const occurrence = {
      data: {
        actor: { id: 'alice' },
        text: 'pushed hello',
      },
      eventId: 'p1',
      name: 'updates',
      timestamp: '2026-11-20T10:00:00Z',
    }
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c1',
                events: [occurrence],
                hasMore: false,
                truncated: false,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['push'],
              name: 'updates',
            },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'push', name: 'updates' },
          ],
        },
      ),
    }))

    await h.waitForRequests(1)
    const events = (await h.entries()).filter(entry => entry.kind === 'event' && h.eventId(entry) === 'p1')
    expect(events).toHaveLength(1)
    expect(text(h.requests[0].input)).toContain('pushed hello')
    await h.kill(host)
  })

  it('fails an isError result and answers a killed call as unknown, never rerunning it', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__boom', 'b1'],
        ],
      },
      {
        calls: [
          ['world__hang', 'h1'],
        ],
      },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          { isError: true, name: 'boom', result: 'exploded' },
          { hang: true, name: 'hang' },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await vi.waitFor(() => expect(h.fakeMarks()).toEqual(['call:boom', 'call:hang', 'hang:hang']), { interval: 10, timeout: 30_000 })
    await h.kill(host)

    h.script = [
      {
        calls: [
          ['say', 's1'],
        ],
      },
      { text: '' },
    ]
    await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          { isError: true, name: 'boom', result: 'exploded' },
          { hang: true, name: 'hang' },
        ]),
      }),
    }))
    await h.waitForRequests(4)

    const results = await h.toolResults()
    expect(results.find(result => result.callId === 'b1')).toMatchObject({ isError: true })
    expect(text(results.find(result => result.callId === 'b1'))).toContain('world__boom')
    expect(text(results.find(result => result.callId === 'b1'))).toContain('exploded')
    expect(text(results.find(result => result.callId === 'h1'))).toContain('The result is unknown')
    expect(h.fakeMarks().filter(line => line === 'call:hang')).toHaveLength(1)
  })

  it('writes an event when a Capability goes away and fails its calls explicitly', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { text: '' },
      {
        calls: [
          ['world__echo', 'c1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_DIE_AFTER_MS: '300',
        FAKE_TOOLS: JSON.stringify([
          { name: 'echo', result: 'pong' },
        ]),
      }),
    }))
    await vi.waitFor(async () => {
      const gone = (await h.entries()).find(entry => entry.kind === 'event' && text(entry.data).includes('unavailable'))
      expect(gone).toBeDefined()
    })
    await h.waitForRequests(1)
    await h.send(host, 'try')
    await h.waitForRequests(3)

    const result = (await h.toolResults()).find(part => part.callId === 'c1')
    expect(result?.isError).toBe(true)
    expect(text(result)).toContain('unavailable')
    expect(text(result)).not.toContain('unknown')
  })

  it('ends the turn promptly on abort, answers the cut call as unknown, and never reruns it', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__hang', 'h1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          { hang: true, name: 'hang' },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await vi.waitFor(() => expect(h.fakeMarks()).toEqual(['call:hang', 'hang:hang']), { interval: 10, timeout: 30_000 })
    await h.send(host, '!abort')
    await vi.waitFor(async () => {
      const aborted = (await h.entries()).find(entry => entry.kind === 'turn' && entry.data.phase === 'end' && entry.data.status === 'aborted')
      expect(aborted).toBeDefined()
    }, { interval: 10, timeout: 5000 })
    await h.send(host, 'again')
    await h.waitForRequests(2)

    expect(text(h.requests[1].input)).toContain('h1')
    expect(text(h.requests[1].input)).toContain('unknown')
    expect(h.fakeMarks().filter(line => line === 'call:hang')).toHaveLength(1)
  })

  it('gives the model a result\'s structured content as JSON text instead of its content', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__peek', 'p1'],
          ['world__plain', 'p2'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          {
            name: 'peek',
            result: 'the text that structured content replaces',
            structuredContent: {
              seen: [
                { eventId: 'm2', text: 'hi' },
              ],
            },
          },
          {
            name: 'plain',
            result: 'the view',
          },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    const results = await h.toolResults()
    expect(results.find(part => part.callId === 'p1')?.output).toBe(JSON.stringify({
      seen: [
        { eventId: 'm2', text: 'hi' },
      ],
    }))
    expect(results.find(part => part.callId === 'p2')?.output).toBe('the view')
    expect(text(h.requests[1].input)).toContain('eventId')
    expect(text(h.requests[1].input)).not.toContain('the text that structured content replaces')
  })

  it('redacts a secret in the head of an over-limit result before she sees the truncated output', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const secret = 'hunter2'
    const long = `${secret} ${'x'.repeat(25_000)}`
    h.script = [
      {
        calls: [
          ['world__leak', 'l1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          {
            name: 'leak',
            result: long,
          },
        ]),
      }),
    }, {
      HOST_SECRETS: JSON.stringify([secret]),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    const result = (await h.toolResults()).find(part => part.callId === 'l1')
    expect(result?.output).toMatch(/^\[redacted\] /)
    expect(result?.output).toContain('characters truncated')
    expect(result?.output).not.toContain(secret)
    expect(text(await h.entries())).not.toContain(secret)
  })

  it('writes an event for every time a server goes down, even across runs', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const config = h.hostEnv({
      world: h.fakeServer({
        FAKE_DIE_AFTER_MS: '300',
        FAKE_TOOLS: JSON.stringify([
          { name: 'echo', result: 'pong' },
        ]),
      }),
    })
    const downEntries = async () => (await h.entries()).filter(entry => entry.kind === 'event' && text(entry.data).includes('unavailable'))
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(config)
    await vi.waitFor(async () => expect(await downEntries()).toHaveLength(1), { interval: 10, timeout: 30_000 })
    await vi.waitFor(async () => expect((await h.entries()).some(entry => entry.kind === 'turn' && entry.data.phase === 'end')).toBe(true))
    await h.kill(host)

    h.script = [
      { text: '' },
    ]
    await h.startHost(config)
    await vi.waitFor(async () => expect(await downEntries()).toHaveLength(2), { interval: 10, timeout: 30_000 })
  })

  it('does not wake her when a subscription reports only that it is live', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c1',
                events: [],
                hasMore: false,
                truncated: false,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }))
    await vi.waitFor(() => expect(h.fakeMarks()).toContain('check:updates:null'), { interval: 10, timeout: 30_000 })
    await Bun.sleep(250)

    expect(h.requests).toEqual([])
    expect((await h.entries()).filter(entry => entry.kind === 'event')).toEqual([])
    await h.kill(host)
  })

  it('finds a subscription cursor behind another capability\'s events', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const seeded = createSqliteJournal({
      path: h.db(),
    })
    await seeded.commit([
      {
        data: {
          capability: 'world',
          cursor: 'c1',
          eventId: 'w1',
          eventName: 'updates',
          text: 'an earlier world event',
        },
        kind: 'event',
      },
    ])
    await seeded.commit(
      Array.from({ length: 250 }, (_, index) => ({
        data: {
          capability: 'busy',
          cursor: `b${index}`,
          eventId: `b${index}`,
          eventName: 'noisy',
          text: `noise ${index}`,
        },
        key: `busy:b${index}`,
        kind: 'event' as const,
      })),
    )
    await seeded.close()

    h.script = [
      { text: '' },
    ]
    await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c2',
                events: [],
                hasMore: false,
                truncated: false,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }))
    await vi.waitFor(() => expect(h.fakeMarks()).toContain('check:updates:c1'), { interval: 10, timeout: 30_000 })
  })

  it('still delivers events and calls tools after a setup failure and a retried start', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__echo', 'c1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv(
      {
        world: h.fakeServer(
          {
            FAKE_CHECK: JSON.stringify({
              updates: [
                {
                  cursor: 'c1',
                  events: [
                    {
                      data: { text: 'event after retry' },
                      eventId: 'retry-event',
                      name: 'updates',
                      timestamp: '2026-11-20T10:00:00Z',
                    },
                  ],
                  hasMore: false,
                  truncated: false,
                },
              ],
            }),
            FAKE_EVENTS: JSON.stringify([
              {
                delivery: ['poll'],
                name: 'updates',
              },
            ]),
            FAKE_TOOLS: JSON.stringify([
              { name: 'echo', result: 'pong' },
            ]),
          },
          {
            subscriptions: [
              { delivery: 'poll', name: 'updates' },
            ],
          },
        ),
      },
      { HOST_FAIL_SETUP: '1' },
    ))
    await vi.waitFor(() => expect(h.marks()).toContain('start-failed'), { interval: 10, timeout: 30_000 })
    const pollsSoFar = h.fakeMarks().filter(line => line.startsWith('check:')).length
    await h.send(host, '!start')
    await vi.waitFor(() => expect(h.fakeMarks().filter(line => line.startsWith('check:')).length).toBeGreaterThan(pollsSoFar), { interval: 10, timeout: 30_000 })
    await h.waitForRequests(2)

    expect(h.fakeMarks()).toContain('call:echo')
    expect((await h.entries()).some(entry => entry.kind === 'event' && h.eventId(entry) === 'retry-event')).toBe(true)
  })

  it('stays alive when the write for a Capability going down fails', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv(
      {
        world: h.fakeServer({
          FAKE_DIE_AFTER_MS: '300',
          FAKE_TOOLS: JSON.stringify([
            { name: 'echo', result: 'pong' },
          ]),
        }),
      },
      { HOST_FAIL_DOWN_WRITE: '1' },
    ))
    await vi.waitFor(() => expect(h.fakeMarks()).toContain('died'), { interval: 10, timeout: 30_000 })
    await h.send(host, 'go')
    await h.waitForRequests(1)

    expect(text(h.requests[0].input)).toContain('go')
    await vi.waitFor(() => expect(h.diagnostics.join('')).toContain('[ravu/mcp] failed to record'), { interval: 10, timeout: 30_000 })
    await h.kill(host)
  })

  it('answers a timed-out call as unknown and never reruns it', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__hang', 'h1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv(
      {
        world: h.fakeServer({
          FAKE_TOOLS: JSON.stringify([
            { hang: true, name: 'hang' },
          ]),
        }),
      },
      { HOST_MCP_CALL_TIMEOUT: '300' },
    ))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    const result = (await h.toolResults()).find(part => part.callId === 'h1')
    expect(result?.isError).toBe(true)
    expect(text(result)).toContain('unknown')
    expect(h.fakeMarks().filter(line => line === 'call:hang')).toHaveLength(1)
  })

  it('appends a chat view returned by a tool without changing the earlier request', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__open', 'o1'],
        ],
      },
      { text: 'done' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          { name: 'open', result: 'Open: chat=2 "B"\n#1 "B" id=2 12:00: there' },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    expect(text(h.requests[0].input)).not.toContain('Open: chat=2')
    expect(text(h.requests[1].input)).toContain('Open: chat=2')
    expect(text(h.requests[1].input)).toContain('there')
    expect(h.requests[1].input.slice(0, h.requests[0].input.length)).toEqual(h.requests[0].input)
    expect(h.requests[1].tools).toEqual(h.requests[0].tools)
  })

  it('shows a notification only as pushed, never the text it left out', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const long = `${'x'.repeat(200)}…`
    const occurrence = {
      data: {
        chatId: 2,
        messageId: 6,
        senderId: 2,
        text: `[notification] (+5 earlier) chat=2 #6 "B" id=2: ${long}`,
      },
      eventId: 'n1',
      name: 'updates',
      timestamp: '2026-11-20T10:00:00Z',
    }
    h.script = [
      { text: 'done' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c1',
                events: [occurrence],
                hasMore: false,
                truncated: false,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }))
    await h.waitForRequests(1)

    expect(text(h.requests[0].input)).toContain('+5 earlier')
    expect(text(h.requests[0].input)).toContain('x'.repeat(200))
    expect(text(h.requests[0].input)).not.toContain('x'.repeat(201))
    await h.kill(host)
  })

  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
  const pngBytes = Buffer.from(png, 'base64')
  const pngId = `${createHash('sha256').update(pngBytes).digest('hex')}.png`
  const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n')
  const pdf = pdfBytes.toString('base64')
  const pdfId = `${createHash('sha256').update(pdfBytes).digest('hex')}.pdf`

  it('stores an image from a tool result and shows the model a data URL', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__photo', 'p1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          {
            blocks: [
              { data: png, mimeType: 'image/png', type: 'image' },
            ],
            name: 'photo',
          },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    expect(h.stored(pngId)).toBe(true)
    expect((await h.toolResults()).find(result => result.callId === 'p1')?.output).toEqual([
      { text: 'ok', type: 'text' },
      { text: `attachment:${pngId}`, type: 'text' },
      { data: `attachment:${pngId}`, type: 'image' },
    ])
    expect(JSON.stringify(h.requests[1].input)).toContain(`data:image/png;base64,${png}`)
  })

  it('turns an image type the model cannot take into an attachment line', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const heicBytes = Buffer.from('heic')
    const heic = heicBytes.toString('base64')
    const heicId = `${createHash('sha256').update(heicBytes).digest('hex')}.bin`
    h.script = [
      {
        calls: [
          ['world__photo', 'p1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          {
            blocks: [
              { data: heic, mimeType: 'image/heic', type: 'image' },
            ],
            name: 'photo',
          },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    expect(h.stored(heicId)).toBe(true)
    expect((await h.toolResults()).find(result => result.callId === 'p1')?.output)
      .toContain(`[attachment ${heicId}: image, image/heic, ${heicBytes.length}]`)
    expect(JSON.stringify(h.requests[1].input)).not.toContain('data:image/heic')
  })

  it('stores a resource blob and reads a resource_link from the server that returned it', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['world__report', 'r1'],
          ['world__linked', 'r2'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_RESOURCES: JSON.stringify({
          'fake://linked.pdf': { blob: pdf, mimeType: 'application/pdf' },
        }),
        FAKE_TOOLS: JSON.stringify([
          {
            blocks: [
              {
                resource: { blob: pdf, mimeType: 'application/pdf', uri: 'file:///report.pdf' },
                type: 'resource',
              },
            ],
            name: 'report',
          },
          {
            blocks: [
              {
                mimeType: 'application/pdf',
                name: 'linked.pdf',
                type: 'resource_link',
                uri: 'fake://linked.pdf',
              },
            ],
            name: 'linked',
          },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    const results = await h.toolResults()
    expect(results.find(result => result.callId === 'r1')?.output)
      .toContain(`[attachment ${pdfId}: report.pdf, application/pdf, ${pdfBytes.length}]`)
    expect(results.find(result => result.callId === 'r2')?.output)
      .toContain(`[attachment ${pdfId}: linked.pdf, application/pdf, ${pdfBytes.length}]`)
    expect(h.stored(pdfId)).toBe(true)
    expect(h.fakeMarks()).toContain('read-resource:fake://linked.pdf')
  })

  it('lists and reads a server\'s resources through the resource tools', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['list_mcp_resources', 'l1', '{}'],
          [
            'list_mcp_resource_templates',
            'l2',
            JSON.stringify({ server: 'world' }),
          ],
          [
            'read_mcp_resource',
            'r1',
            JSON.stringify({ server: 'world', uri: 'fake://notes.txt' }),
          ],
          [
            'read_mcp_resource',
            'r2',
            JSON.stringify({ server: 'world', uri: 'fake://linked.pdf' }),
          ],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer({
        FAKE_RESOURCES: JSON.stringify({
          'fake://linked.pdf': { blob: pdf, mimeType: 'application/pdf' },
          'fake://notes.txt': { mimeType: 'text/plain', text: 'buy milk' },
        }),
        FAKE_TEMPLATES: JSON.stringify([
          { name: 'note', uriTemplate: 'fake://notes/{name}' },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    const results = await h.toolResults()
    const output = (id: string) => results.find(result => result.callId === id)?.output
    expect(JSON.parse(output('l1') as string)).toEqual({
      resources: [
        { name: 'linked.pdf', server: 'world', uri: 'fake://linked.pdf' },
        { name: 'notes.txt', server: 'world', uri: 'fake://notes.txt' },
      ],
    })
    expect(JSON.parse(output('l2') as string)).toEqual({
      resourceTemplates: [
        { name: 'note', server: 'world', uriTemplate: 'fake://notes/{name}' },
      ],
    })
    expect(output('r1')).toEqual([
      { text: 'buy milk', type: 'text' },
    ])
    expect(output('r2')).toEqual([
      { text: `[attachment ${pdfId}: linked.pdf, application/pdf, ${pdfBytes.length}]`, type: 'text' },
    ])
  })

  it('puts an image from an event in the store and shows it beside the event text', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const occurrence = {
      data: {
        content: [
          { data: png, mimeType: 'image/png', type: 'image' },
        ],
        text: 'a photo',
      },
      eventId: 'photo-1',
      name: 'updates',
      timestamp: '2026-11-20T10:00:00Z',
    }
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      world: h.fakeServer(
        {
          FAKE_CHECK: JSON.stringify({
            updates: [
              {
                cursor: 'c1',
                events: [occurrence],
                hasMore: false,
                truncated: false,
              },
            ],
          }),
          FAKE_EVENTS: JSON.stringify([
            {
              delivery: ['poll'],
              name: 'updates',
            },
          ]),
        },
        {
          subscriptions: [
            { delivery: 'poll', name: 'updates' },
          ],
        },
      ),
    }))
    await h.waitForRequests(1)

    const event = (await h.entries()).find(entry => entry.kind === 'event' && h.eventId(entry) === 'photo-1')
    expect(event?.data).toMatchObject({
      content: [
        { text: `attachment:${pngId}`, type: 'text' },
        { data: `attachment:${pngId}`, type: 'image' },
      ],
      data: { text: 'a photo' },
    })
    expect(h.stored(pngId)).toBe(true)
    expect(JSON.stringify(h.requests[0].input)).toContain(`data:image/png;base64,${png}`)
    await h.kill(host)
  })

  it('gives a second server the stored file as a file URL', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['first__photo', 'p1'],
        ],
      },
      {
        calls: [
          [
            'second__consume',
            'c1',
            JSON.stringify({ attachment: `attachment:${pngId}` }),
          ],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      first: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          {
            blocks: [
              { data: png, mimeType: 'image/png', type: 'image' },
            ],
            name: 'photo',
          },
        ]),
      }),
      second: h.fakeServer({
        FAKE_TOOLS: JSON.stringify([
          { name: 'consume', readArgument: 'attachment' },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)

    await vi.waitFor(() => {
      expect(h.fakeMarks()).toContain(`argument:file://${join(h.dir, 'attachments', pngId)}`)
      expect(h.fakeMarks()).toContain(`read:${createHash('sha256').update(pngBytes).digest('hex')}`)
    }, { interval: 10, timeout: 5000 })
  })

  it('gives an HTTP server the stored file as a data URI', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const received: string[] = []
    mkdirSync(join(h.dir, 'attachments'), { recursive: true })
    writeFileSync(join(h.dir, 'attachments', pngId), pngBytes)
    const http = Bun.serve({
      fetch: async (request) => {
        const mcpServer = new McpServer({ name: 'remote', version: '0.0.0' }, {
          capabilities: { tools: {} },
        })
        mcpServer.registerTool('consume', {
          inputSchema: fromJsonSchema<{ attachment: string }>({
            properties: {
              attachment: { type: 'string' },
            },
            required: ['attachment'],
            type: 'object',
          }),
        }, ({ attachment }) => {
          received.push(attachment)
          return {
            content: [
              { text: 'ok', type: 'text' },
            ],
          }
        })
        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
        await mcpServer.connect(transport)
        return transport.handleRequest(request)
      },
      port: 0,
    })
    try {
      h.script = [
        {
          calls: [
            [
              'remote__consume',
              'c1',
              JSON.stringify({ attachment: `attachment:${pngId}` }),
            ],
          ],
        },
        { text: '' },
      ]
      const host = await h.startHost(h.hostEnv({
        remote: { url: http.url.origin },
      }))
      await h.send(host, 'go')
      await h.waitForRequests(2)

      expect(received).toEqual([`data:image/png;base64,${png}`])
    }
    finally {
      await http.stop(true)
    }
  })

  it('refuses to start when a namespace is invalid', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const host = Bun.spawn([
      'bun',
      join(import.meta.dirname, '../fixtures/host.ts'),
    ], {
      env: {
        ...process.env,
        HOST_DB: h.db(),
        HOST_HOME: h.dir,
        HOST_MARKER: join(h.dir, 'marks'),
        HOST_MCP: JSON.stringify({
          mcpServers: {
            bad__name: h.fakeServer(),
          },
        }),
        HOST_URL: `${h.url}/v1/`,
      },
      stderr: 'pipe',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    const code = await host.exited
    expect(code).not.toBe(0)
    const stderr = await new Response(host.stderr).text()
    expect(stderr).toContain('valid identifier')
  })
})

describe('the MCP delivery journal', () => {
  it('copies a Scene and prefixes each Person with the Capability name', async () => {
    const journal = createSqliteJournal({ path: ':memory:' })
    const sink = createMcpSink({
      capability: 'world',
      commit: journal.commit,
      content: async data => ({ data }),
      journal,
    })
    await sink.deliver({
      cursor: 'c1',
      events: [
        {
          _meta: {
            'ravu/owners': ['1002', 'outside'],
            'ravu/people': ['1001', '1002'],
            'ravu/scene': 'chat:1',
          },
          cursor: null,
          data: {},
          eventId: 'e1',
          name: 'updates',
          timestamp: '2026-11-20T10:00:00Z',
        },
      ],
      subscription: { name: 'updates' },
      type: 'events',
    })
    const [entry] = await journal.query({
      kinds: ['event'],
    })
    expect(entry.data).toMatchObject({
      owners: ['world:1002'],
      people: ['world:1001', 'world:1002'],
      scene: 'chat:1',
    })
    await journal.close()
  })

  it('stores no owners when _meta has none', async () => {
    const journal = createSqliteJournal({ path: ':memory:' })
    const sink = createMcpSink({
      capability: 'world',
      commit: journal.commit,
      content: async data => ({ data }),
      journal,
    })
    await sink.deliver({
      cursor: 'c1',
      events: [
        {
          _meta: {
            'ravu/people': ['1001'],
          },
          cursor: null,
          data: {},
          eventId: 'e1',
          name: 'updates',
          timestamp: '2026-11-20T10:00:00Z',
        },
      ],
      subscription: { name: 'updates' },
      type: 'events',
    })
    const [entry] = await journal.query({
      kinds: ['event'],
    })
    expect(entry.data).not.toHaveProperty('owners')
    await journal.close()
  })

  it('stores each ended occurrence', async () => {
    const journal = createSqliteJournal({ path: ':memory:' })
    const sink = createMcpSink({
      capability: 'world',
      commit: journal.commit,
      content: async data => ({ data }),
      journal,
    })
    const subscription = { name: 'updates' }
    await sink.deliver({ reason: 'closed', subscription, type: 'ended' })
    await sink.deliver({ reason: 'closed', subscription, type: 'ended' })
    expect(await journal.query()).toHaveLength(2)
    await journal.close()
  })

  it('commits each delivery once and deduplicates gap and occurrence redeliveries', async () => {
    const journal = createSqliteJournal({ path: ':memory:' })
    const commit = vi.spyOn(journal, 'commit')
    const sink = createMcpSink({
      capability: 'world',
      commit: journal.commit,
      content: async data => ({ data }),
      journal,
    })
    const subscription = { name: 'updates' }
    const events = ['e1', 'e2'].map(eventId => ({
      cursor: null,
      data: {},
      eventId,
      name: 'updates',
      timestamp: '2026-11-20T10:00:00Z',
    }))
    for (let attempt = 0; attempt < 2; attempt++) {
      await sink.deliver({
        cursor: 'c1',
        events,
        subscription,
        type: 'events',
      })
      await sink.deliver({ cursor: 'c1', subscription, type: 'gap' })
    }
    expect(commit).toHaveBeenCalledTimes(4)
    expect(commit.mock.calls.map(([batch]) => batch.length)).toEqual([2, 1, 2, 1])
    expect(await journal.query()).toHaveLength(3)
    await journal.close()
  })
})

describe('core MCP protocol era and events', () => {
  it('negotiates 2026-07-28, sends Mcp-Name and clientCapabilities, and ingests _meta into the Journal', async () => {
    const journal = createSqliteJournal({ path: ':memory:' })
    const seenMethods: string[] = []
    const seenMcpNames: (null | string)[] = []
    const seenClientExt: unknown[] = []
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'modern-world', version: '0.0.0' }, {
        capabilities: { tools: {} },
      })
      registerEvents(server.server, {
        events: [
          {
            check: ({ cursor }) => ({
              cursor: cursor === null
                ? 'c1'
                : cursor,
              events: cursor === null
                ? [
                    {
                      _meta: {
                        'ravu/owners': ['u1'],
                        'ravu/people': ['u1', 'u2'],
                        'ravu/scene': 'room:7',
                      },
                      cursor: 'c1',
                      data: { text: 'modern event' },
                      eventId: 'ev1',
                      name: 'updates',
                      timestamp: '2026-11-25T10:00:00Z',
                    },
                  ]
                : [],
              hasMore: false,
              truncated: false,
            }),
            delivery: ['poll'],
            name: 'updates',
          },
        ],
      })
      return server
    })
    const http = Bun.serve({
      fetch: async (request) => {
        if (request.method === 'POST') {
          const cloned = await request.clone().json() as {
            method?: string
            params?: { _meta?: { 'io.modelcontextprotocol/clientCapabilities'?: { extensions?: unknown } } }
          }
          if (cloned.method !== undefined)
            seenMethods.push(cloned.method)
          if (cloned.method === 'events/poll') {
            seenMcpNames.push(request.headers.get('mcp-name'))
            seenClientExt.push(cloned.params?._meta?.['io.modelcontextprotocol/clientCapabilities']?.extensions)
          }
        }
        return handler.fetch(request)
      },
      port: 0,
    })
    const dir = mkdtempSync(join(tmpdir(), 'ravu-connect-'))
    const capability = await connectServer(
      'world',
      {
        subscriptions: [
          { delivery: 'poll', name: 'updates' },
        ],
        url: `${http.url.origin}/mcp`,
      },
      {
        attachments: createAttachmentStore(join(dir, 'att')),
        journal,
        mcpServers: {},
        pollFloorMs: 20,
      },
      async entries => journal.commit(entries),
      () => {},
    )
    try {
      expect(capability.client.getProtocolEra()).toBe('modern')
      expect(capability.client.getServerCapabilities()?.extensions?.[EVENTS_EXTENSION_ID]).toEqual({})
      capability.startEvents()
      await vi.waitFor(async () => {
        expect(await journal.query({
          kinds: ['event'],
        })).toHaveLength(1)
      }, { interval: 10, timeout: 5000 })
      const [entry] = await journal.query({
        kinds: ['event'],
      })
      expect(entry.data).toMatchObject({
        capability: 'world',
        eventId: 'ev1',
        owners: ['world:u1'],
        people: ['world:u1', 'world:u2'],
        scene: 'room:7',
        text: 'modern event',
      })
      expect(seenMethods).toContain('server/discover')
      expect(seenMethods).not.toContain('events/list')
      expect(seenMcpNames[0]).toBe('updates')
      expect(seenClientExt[0]).toEqual({ [EVENTS_EXTENSION_ID]: {} })
    }
    finally {
      await capability.events.stop()
      await capability.client.close()
      await handler.close()
      await http.stop(true)
      await journal.close()
      rmSync(dir, { force: true, recursive: true })
    }
  })

  it('connects to a 2025-era legacy server and sends no events/* request when the extension is absent', async () => {
    const journal = createSqliteJournal({ path: ':memory:' })
    const seenMethods: string[] = []
    const http = Bun.serve({
      fetch: async (request) => {
        if (request.method === 'POST') {
          const body = await request.clone().json() as { method?: string }
          if (body.method !== undefined)
            seenMethods.push(body.method)
        }
        const server = new McpServer({ name: 'legacy-world', version: '0.0.0' }, {
          capabilities: { tools: {} },
        })
        server.registerTool('ping', {
          inputSchema: fromJsonSchema<Record<string, never>>({ properties: {}, type: 'object' }),
        }, () => ({
          content: [
            { text: 'pong', type: 'text' },
          ],
        }))
        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
        await server.connect(transport)
        return transport.handleRequest(request)
      },
      port: 0,
    })
    const dir = mkdtempSync(join(tmpdir(), 'ravu-legacy-'))
    const capability = await connectServer(
      'legacy',
      {
        subscriptions: [
          { delivery: 'poll', name: 'updates' },
        ],
        url: `${http.url.origin}/mcp`,
      },
      {
        attachments: createAttachmentStore(join(dir, 'att')),
        journal,
        mcpServers: {},
      },
      async entries => journal.commit(entries),
      () => {},
    )
    try {
      expect(capability.client.getProtocolEra()).toBe('legacy')
      capability.startEvents()
      await Bun.sleep(100)
      const result = await capability.client.callTool({ arguments: {}, name: 'ping' })
      expect(result.content).toEqual([
        { text: 'pong', type: 'text' },
      ])
      expect(seenMethods.some(method => method.startsWith('events/'))).toBe(false)
    }
    finally {
      await capability.events.stop()
      await capability.client.close()
      await http.stop(true)
      await journal.close()
      rmSync(dir, { force: true, recursive: true })
    }
  })

  it('connects to a 2025-era legacy stdio server', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['legacy__echo', 'c1'],
        ],
      },
      { text: '' },
    ]
    const host = await h.startHost(h.hostEnv({
      legacy: h.fakeServer({
        FAKE_LEGACY: '1',
        FAKE_TOOLS: JSON.stringify([
          { name: 'echo', result: 'pong' },
        ]),
      }),
    }))
    await h.send(host, 'go')
    await h.waitForRequests(2)
    expect((await h.toolResults())[0]).toMatchObject({ callId: 'c1', output: 'pong' })
    await h.kill(host)
  })
})

describe('skills from MCP servers', () => {
  it('lists MCP skills with qualified names, reads SKILL.md and supporting files, and ignores servers without the extension', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const workspace = mkdtempSync(join(tmpdir(), 'ravu-mcp-skills-ws-'))
    mkdirSync(join(workspace, 'skills', 'sample'), { recursive: true })
    writeFileSync(join(workspace, 'skills', 'sample', 'SKILL.md'), '---\nname: sample\ndescription: Her sample.\n---\n\nLocal steps.\n')
    const catalog = await SkillsExtension.load(memorySkillFiles({
      'pdf-processing/SKILL.md': '---\nname: pdf-processing\ndescription: Extract PDFs.\n---\n\nRead `templates/invoice.md`.\n',
      'pdf-processing/templates/invoice.md': '# Invoice\nAmount:\n',
      'sample/SKILL.md': '---\nname: sample\ndescription: Server sample.\n---\n\nServer steps.\n',
    }))
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'docs', version: '0.0.0' }, {
        capabilities: { resources: {} },
      })
      catalog.attach(server)
      return server
    })
    const http = Bun.serve({
      fetch: async request => handler.fetch(request),
      port: 0,
    })
    try {
      h.script = [
        {
          calls: [
            [
              'read_mcp_resource',
              's1',
              JSON.stringify({ server: 'docs', uri: 'skill://pdf-processing/SKILL.md' }),
            ],
            [
              'read_mcp_resource',
              's2',
              JSON.stringify({ server: 'docs', uri: 'skill://pdf-processing/templates/invoice.md' }),
            ],
          ],
        },
        { text: '' },
      ]
      const host = await h.startHost(h.hostEnv({
        docs: { url: `${http.url.origin}/mcp` },
        plain: h.fakeServer({
          FAKE_TOOLS: JSON.stringify([
            { name: 'ping' },
          ]),
        }),
      }, {
        HOST_WORKSPACE: workspace,
      }))
      await h.send(host, 'go')
      await h.waitForRequests(2)

      const skillsContext = h.requests[0].input.find(item => typeof item.content === 'string' && item.content.startsWith('<context source="ravu/skills">'))?.content as string
      expect(skillsContext).toContain('- sample: Her sample. (skills/sample/SKILL.md)')
      expect(skillsContext).toContain('- docs/pdf-processing: Extract PDFs. (mcp: docs skill://pdf-processing/SKILL.md)')
      expect(skillsContext).toContain('- docs/sample: Server sample. (mcp: docs skill://sample/SKILL.md)')
      expect(skillsContext).not.toContain('plain/')
      expect(skillsContext.indexOf('skills/sample/SKILL.md')).toBeLessThan(skillsContext.indexOf('docs/pdf-processing'))

      const results = await h.toolResults()
      expect(results.find(result => result.callId === 's1')?.output).toEqual([
        { text: '---\nname: pdf-processing\ndescription: Extract PDFs.\n---\n\nRead `templates/invoice.md`.\n', type: 'text' },
      ])
      expect(results.find(result => result.callId === 's2')?.output).toEqual([
        { text: '# Invoice\nAmount:\n', type: 'text' },
      ])
      expect(h.requests[0].tools?.find(item => item.name === 'read_mcp_resource')).toBeDefined()
      await h.kill(host)
    }
    finally {
      await handler.close()
      await http.stop(true)
      rmSync(workspace, { force: true, recursive: true })
    }
  })

  it('refuses a tampered skill file and an unlisted URI after refreshing with skills/get once', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const validMd = '---\nname: pdf-processing\ndescription: Extract PDFs.\n---\n\nSteps.\n'
    const validInvoice = '# Invoice\n'
    const entry = await skillEntry('pdf-processing', {
      'SKILL.md': validMd,
      'templates/invoice.md': validInvoice,
    })
    let getCalls = 0
    const readCalls: string[] = []
    const extension = new SkillsExtension({
      source: {
        get: async (uri) => {
          getCalls += 1
          return uri === entry.uri
            ? entry
            : undefined
        },
        list: async () => ({
          skills: [entry],
        }),
        read: async (uri) => {
          readCalls.push(uri)
          if (uri === 'skill://pdf-processing/SKILL.md')
            return { mimeType: 'text/markdown', text: validMd }
          if (uri === 'skill://pdf-processing/templates/invoice.md')
            return { mimeType: 'text/markdown', text: '# Tamper!\n' }
          if (uri === 'skill://pdf-processing/secret.md')
            return { mimeType: 'text/markdown', text: 'secret' }
          return undefined
        },
      },
    })
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'docs', version: '0.0.0' }, {
        capabilities: { resources: {} },
      })
      extension.attach(server)
      return server
    })
    const http = Bun.serve({
      fetch: async request => handler.fetch(request),
      port: 0,
    })
    try {
      h.script = [
        {
          calls: [
            [
              'read_mcp_resource',
              'bad-digest',
              JSON.stringify({ server: 'docs', uri: 'skill://pdf-processing/templates/invoice.md' }),
            ],
            [
              'read_mcp_resource',
              'outside',
              JSON.stringify({ server: 'docs', uri: 'skill://pdf-processing/secret.md' }),
            ],
          ],
        },
        { text: '' },
      ]
      const host = await h.startHost(h.hostEnv({
        docs: { url: `${http.url.origin}/mcp` },
      }))
      await h.send(host, 'go')
      await h.waitForRequests(2)

      const results = await h.toolResults()
      const tampered = results.find(result => result.callId === 'bad-digest')
      expect(tampered?.isError).toBe(true)
      expect(text(tampered?.output)).toContain('digest')
      expect(text(tampered?.output)).not.toContain('Tamper!')

      const unlisted = results.find(result => result.callId === 'outside')
      expect(unlisted?.isError).toBe(true)
      expect(text(unlisted?.output)).toContain('not a file of the skill')
      expect(readCalls).not.toContain('skill://pdf-processing/secret.md')
      expect(getCalls).toBe(2)
      await h.kill(host)
    }
    finally {
      await handler.close()
      await http.stop(true)
    }
  })
})
