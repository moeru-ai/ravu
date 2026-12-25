import type { Entry, EntryKind, EntryQuery, Journal } from '@ravu/journal'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, it } from 'vitest'

import { createHonchoMemory } from '../src/honcho'

interface FakeHoncho {
  conclusions: () => { content: string, id: string, sourceMessageIds: string[] }[]
  messages: Posted[]
  peers: string[]
  sessions: { id: string, peers: Record<string, unknown> }[]
  stop: () => Promise<void>
  url: string
  workspace: () => string
}

interface Posted {
  content: string
  createdAt: string
  metadata: Record<string, unknown>
  peerId: string
  sessionId: string
}

const messageResponse = (message: Posted, id: string) => ({
  content: message.content,
  created_at: message.createdAt,
  id,
  metadata: message.metadata,
  peer_id: message.peerId,
  session_id: message.sessionId,
  token_count: 1,
  workspace_id: 'ravu',
})

const startFakeHoncho = (): FakeHoncho => {
  const posted: Posted[] = []
  const peers: string[] = []
  const sessions: { id: string, peers: Record<string, unknown> }[] = []
  let workspaces: string[] = []
  const conclusions: { content: string, id: string, sourceMessageIds: string[] }[] = []

  const server = Bun.serve({
    fetch: async (request) => {
      const url = new URL(request.url)
      const path = url.pathname
      const body = request.method === 'POST'
        ? await request.json() as Record<string, unknown>
        : undefined

      if (path === '/v3/workspaces') {
        workspaces = [
          ...new Set([
            ...workspaces,
            String(body!.id),
          ]),
        ]
        return Response.json({
          configuration: {},
          created_at: new Date(0).toISOString(),
          id: body!.id,
          metadata: {},
          uid: 'w-1',
        })
      }
      const messages = /^\/v3\/workspaces\/([^/]+)\/sessions\/([^/]+)\/messages$/.exec(path)
      if (messages != null) {
        const sessionId = messages[2]
        const created = (body!.messages as { content: string, created_at: string, metadata: Record<string, unknown>, peer_id: string }[]).map((item) => {
          const message: Posted = {
            content: item.content,
            createdAt: item.created_at,
            metadata: item.metadata,
            peerId: item.peer_id,
            sessionId,
          }
          posted.push(message)
          return messageResponse(message, `m-${posted.length}`)
        })
        return Response.json(created)
      }
      if (path === '/v3/workspaces/ravu/sessions') {
        const id = String(body!.id)
        const attached = (body!.peers as Record<string, unknown> | undefined) ?? {}
        if (!sessions.some(session => session.id === id))
          sessions.push({ id, peers: attached })
        return Response.json({
          configuration: {},
          created_at: new Date(0).toISOString(),
          id,
          is_active: true,
          metadata: {},
          uid: `s-${id}`,
        })
      }
      if (path === '/v3/workspaces/ravu/peers') {
        const id = String(body!.id)
        if (!peers.includes(id))
          peers.push(id)
        return Response.json({
          configuration: {},
          created_at: new Date(0).toISOString(),
          id,
          metadata: {},
          uid: `p-${id}`,
        })
      }
      if (path === '/v3/workspaces/ravu/search') {
        const last = posted.at(-1)
        return Response.json(last === undefined
          ? []
          : [
              messageResponse(last, `m-${posted.length}`),
            ])
      }
      if (path === '/v3/workspaces/ravu/conclusions/query') {
        return Response.json(conclusions.map(item => ({
          content: item.content,
          created_at: new Date(0).toISOString(),
          id: item.id,
          level: 'explicit',
          observed_id: 'ravuchat-42',
          observer_id: 'ravu',
          session_id: null,
          source_message_ids: item.sourceMessageIds,
        })))
      }
      return new Response(`unknown ${request.method} ${path}`, { status: 404 })
    },
    port: 0,
  })

  return {
    conclusions: () => conclusions,
    messages: posted,
    peers,
    sessions,
    stop: async () => {
      await server.stop(true)
    },
    url: server.url.origin,
    workspace: () => workspaces.at(-1) ?? '',
  }
}

const entry = <K extends Entry['kind']>(value: Entry<K>): Entry<K> => value

const journalOf = (entries: Entry[]): Pick<Journal, 'query'> => ({
  query: async <K extends EntryKind = EntryKind>(query: EntryQuery<K> = {}): Promise<Entry<K>[]> => entries.filter(item => query.ids === undefined || query.ids.includes(item.id)) as Entry<K>[],
})

const at = Date.parse('2026-01-02T03:04:05.000Z')

const events: Entry[] = [
  entry<'event'>({
    at,
    data: {
      people: ['ravuchat:42'],
      scene: 'discord:7',
      text: 'Ada says hello.',
    },
    id: 'event-1',
    kind: 'event',
    seq: 1,
    v: 0,
  }),
]

const messages: Entry[] = [
  entry<'message'>({
    at,
    causedBy: ['event-1'],
    data: { content: 'Hello Ada.', role: 'user' },
    id: 'entry-1',
    kind: 'message',
    seq: 3,
    v: 0,
  }),
  entry<'message'>({
    at: at + 1_000,
    data: { content: 'A note to myself.', role: 'assistant' },
    id: 'entry-2',
    kind: 'message',
    seq: 4,
    v: 0,
  }),
]

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { force: true, recursive: true })
})

const create = (fake: FakeHoncho) => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-honcho-'))
  dirs.push(dir)
  return createHonchoMemory({
    baseUrl: fake.url,
    journal: journalOf([
      ...events,
      ...messages,
    ]),
    path: join(dir, 'honcho.json'),
    timeZone: 'UTC',
    workspace: 'ravu',
  })
}

it('ingests a message under the person and Scene its events name, and her reply in the same Scene', async () => {
  const fake = startFakeHoncho()
  try {
    const memory = create(fake)
    await memory.ingest(messages)

    expect(fake.workspace()).toBe('ravu')
    expect(fake.peers).toEqual(['ravuchat-42', 'ravu'])
    expect(fake.sessions).toEqual([
      {
        id: 'discord-7',
        peers: {
          'ravu': { observe_me: true, observe_others: true },
          'ravuchat-42': { observe_me: true, observe_others: false },
        },
      },
    ])
    expect(fake.messages.map(({ createdAt, metadata, peerId, sessionId }) => ({
      createdAt,
      metadata,
      peerId,
      sessionId,
    }))).toEqual([
      {
        createdAt: new Date(at).toISOString(),
        metadata: { ravu_id: 'entry-1' },
        peerId: 'ravuchat-42',
        sessionId: 'discord-7',
      },
      {
        createdAt: new Date(at + 1_000).toISOString(),
        metadata: { ravu_id: 'entry-2' },
        peerId: 'ravu',
        sessionId: 'discord-7',
      },
    ])
    expect(fake.messages[0].content).toContain('Hello Ada.')
    expect(fake.messages[1].content).toContain('A note to myself.')
    expect(await memory.ingestedThrough()).toBe(4)
  }
  finally {
    await fake.stop()
  }
})

it('alternates her conclusions with the workspace search, each joined to its entries', async () => {
  const fake = startFakeHoncho()
  try {
    const memory = create(fake)
    await memory.ingest(messages)
    fake.conclusions().push({
      content: 'Ada likes lighthouses.',
      id: 'c-1',
      sourceMessageIds: ['m-1'],
    }, {
      content: 'Ada keeps a lighthouse log.',
      id: 'c-2',
      sourceMessageIds: ['m-1'],
    })

    const hits = await memory.search({ limit: 2, query: 'lighthouse' })

    expect(hits.map(({ sourceIds, type }) => ({ sourceIds, type }))).toEqual([
      {
        sourceIds: ['entry-1'],
        type: 'derived',
      },
      {
        sourceIds: ['entry-2'],
        type: 'raw',
      },
    ])
    expect(hits[0].text).toBe('Ada likes lighthouses.')
    expect(hits[1].text).toContain('A note to myself.')
  }
  finally {
    await fake.stop()
  }
})

it('does not post a message the state already has', async () => {
  const fake = startFakeHoncho()
  try {
    const memory = create(fake)
    await memory.ingest(messages)
    const posted = fake.messages.length

    await memory.ingest(messages)

    expect(fake.messages).toHaveLength(posted)
    expect(await memory.ingestedThrough()).toBe(4)
  }
  finally {
    await fake.stop()
  }
})

it('refuses a state file it cannot parse', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-honcho-'))
  dirs.push(dir)
  const path = join(dir, 'honcho.json')
  writeFileSync(path, '{not json')

  expect(() => createHonchoMemory({
    baseUrl: 'http://127.0.0.1:1',
    journal: journalOf([]),
    path,
    timeZone: 'UTC',
    workspace: 'ravu',
  })).toThrow(/could not be read/)
})
