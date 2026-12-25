import type { Entry, EntryKind, EntryQuery, Journal } from '@ravu/journal'
import type { RecallResponse, RecallResult } from '@vectorize-io/hindsight-client'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it } from 'vitest'

import { createHindsightMemory } from '../src/hindsight'

type ChunkData = NonNullable<RecallResponse['chunks']>[string]

interface FakeHindsight {
  chunks: Record<string, ChunkData>
  recalls: RecallResult[]
  requests: RequestRecord[]
  sourceFacts: Record<string, RecallResult>
  stop: () => Promise<void>
  url: string
}

interface RequestRecord {
  body?: unknown
  method: string
  path: string
}

const fakeHindsight = (): FakeHindsight => {
  const chunks: Record<string, ChunkData> = {}
  const recalls: RecallResult[] = []
  const sourceFacts: Record<string, RecallResult> = {}
  const requests: RequestRecord[] = []
  const endpoint = Bun.serve({
    fetch: async (request) => {
      const { pathname } = new URL(request.url)
      const body = request.method === 'POST'
        ? await request.json() as unknown
        : undefined
      requests.push({ body, method: request.method, path: pathname })
      if (pathname.endsWith('/memories/recall'))
        return Response.json({ chunks, results: recalls, source_facts: sourceFacts })
      if (request.method === 'DELETE')
        return Response.json({ success: true })
      const { items } = body as { items: unknown[] }
      return Response.json({
        async: false,
        bank_id: 'ravu',
        items_count: items.length,
        success: true,
      })
    },
    port: 0,
  })
  return {
    chunks,
    recalls,
    requests,
    sourceFacts,
    stop: async () => endpoint.stop(true),
    url: endpoint.url.origin,
  }
}

const message = (seq: number, at: number, content: string, role: 'assistant' | 'user' = 'user'): Entry<'message'> => ({
  at,
  data: { content, role },
  id: `message-${seq}`,
  kind: 'message',
  seq,
  v: 1,
})

const journalEntries: Entry[] = [
  {
    at: 0,
    data: { capability: 'test', text: 'the sea' },
    id: 'event-1',
    kind: 'event',
    seq: 1,
    v: 1,
  },
  message(2, 0, 'the lighthouse keeper remembers the sea'),
  message(3, 0, ''),
]

const journal: Pick<Journal, 'query'> = {
  query: async <K extends EntryKind = EntryKind>({ ids, kinds }: EntryQuery<K> = {}): Promise<Entry<K>[]> => {
    const wanted = kinds === undefined
      ? undefined
      : new Set<string>(kinds)
    return journalEntries.filter(entry =>
      (ids === undefined || ids.includes(entry.id)) && (wanted === undefined || wanted.has(entry.kind))) as Entry<K>[]
  },
}

const withServer = async (run: (hindsight: FakeHindsight, dir: string) => Promise<void>): Promise<void> => {
  const hindsight = fakeHindsight()
  const dir = mkdtempSync(join(tmpdir(), 'ravu-hindsight-'))
  try {
    await run(hindsight, dir)
  }
  finally {
    await hindsight.stop()
    rmSync(dir, { force: true, recursive: true })
  }
}

it('retains each message as one item, batched per call', async () => {
  await withServer(async (hindsight, dir) => {
    const memory = createHindsightMemory({
      bank: 'ravu',
      baseUrl: hindsight.url,
      dataDir: dir,
      journal,
      timeZone: 'UTC',
    })
    const at = Date.UTC(2026, 10, 13, 9, 30)

    await memory.ingest([
      message(1, at, 'the lighthouse keeper remembers the sea'),
      message(2, at + 60_000, 'the sea is salt', 'assistant'),
    ])

    expect(hindsight.requests).toHaveLength(1)
    expect(hindsight.requests[0].method).toBe('POST')
    expect(hindsight.requests[0].path).toBe('/v1/default/banks/ravu/memories')
    const { async, items } = hindsight.requests[0].body as { async: boolean, items: { content: string, context: string, document_id: string, timestamp: string }[] }
    expect(async).toBe(true)
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({
      content: 'the lighthouse keeper remembers the sea',
      context: 'A conversation between her and the people she talks to. Lines that start with "you:" are hers.',
      document_id: 'message-1',
      timestamp: new Date(at).toISOString(),
    })
    expect(items[1].content).toMatch(/^\[.+\] you: the sea is salt$/)
    expect(items[1].document_id).toBe('message-2')
    expect(items[1].timestamp).toBe(new Date(at + 60_000).toISOString())
    expect(await memory.ingestedThrough()).toBe(2)
  })
})

it('keeps the marker after a restart', async () => {
  await withServer(async (hindsight, dir) => {
    const options = {
      bank: 'ravu',
      baseUrl: hindsight.url,
      dataDir: dir,
      journal,
      timeZone: 'UTC',
    }
    await createHindsightMemory(options).ingest([
      message(1, Date.UTC(2026, 10, 13, 9, 30), 'the lighthouse keeper remembers the sea'),
      message(2, Date.UTC(2026, 10, 13, 9, 31), 'the sea is salt'),
    ])

    expect(await createHindsightMemory(options).ingestedThrough()).toBe(2)
  })
})

it('skips the entries its marker already covers', async () => {
  await withServer(async (hindsight, dir) => {
    const memory = createHindsightMemory({
      bank: 'ravu',
      baseUrl: hindsight.url,
      dataDir: dir,
      journal,
      timeZone: 'UTC',
    })
    const at = Date.UTC(2026, 10, 13, 9, 30)

    await memory.ingest([
      message(1, at, 'the first thing'),
    ])
    await memory.ingest([
      message(1, at, 'the first thing'),
      message(2, at + 60_000, 'the second thing'),
    ])

    expect(hindsight.requests).toHaveLength(2)
    const { items } = hindsight.requests[1].body as { items: { document_id: string }[] }
    expect(items.map(item => item.document_id)).toEqual(['message-2'])
    expect(await memory.ingestedThrough()).toBe(2)
  })
})

it('refuses a marker it cannot parse', async () => {
  await withServer(async (hindsight, dir) => {
    writeFileSync(join(dir, 'ingested.json'), '{"through": -1}')
    const memory = createHindsightMemory({
      bank: 'ravu',
      baseUrl: hindsight.url,
      dataDir: dir,
      journal,
      timeZone: 'UTC',
    })

    await expect(memory.ingestedThrough()).rejects.toThrow(/could not be read/)
  })
})

it('interleaves recalled observations with the raw chunks behind them', async () => {
  await withServer(async (hindsight, dir) => {
    hindsight.recalls.push(
      {
        id: 'observation-1',
        source_fact_ids: ['fact-1', 'fact-2'],
        text: 'the sea is salt',
        type: 'observation',
      },
      {
        id: 'observation-2',
        source_fact_ids: ['fact-3'],
        text: 'no known source',
        type: 'observation',
      },
      {
        id: 'observation-3',
        source_fact_ids: ['fact-4'],
        text: 'the keeper is old',
        type: 'observation',
      },
    )
    Object.assign(hindsight.sourceFacts, {
      'fact-1': {
        chunk_id: 'chunk-1',
        document_id: 'message-1',
        id: 'fact-1',
        text: 'salt',
      },
      'fact-2': {
        chunk_id: 'chunk-1',
        document_id: 'message-1',
        id: 'fact-2',
        text: 'sea',
      },
      'fact-3': {
        chunk_id: 'chunk-3',
        document_id: null,
        id: 'fact-3',
        text: 'none',
      },
      'fact-4': {
        chunk_id: 'chunk-4',
        document_id: 'message-2',
        id: 'fact-4',
        text: 'old',
      },
    })
    Object.assign(hindsight.chunks, {
      'chunk-1': { chunk_index: 0, id: 'chunk-1', text: 'the lighthouse keeper remembers the salt sea' },
      'chunk-3': { chunk_index: 0, id: 'chunk-3', text: 'no document' },
      'chunk-4': { chunk_index: 0, id: 'chunk-4', text: 'the keeper turned eighty' },
    })
    const memory = createHindsightMemory({
      bank: 'ravu',
      baseUrl: hindsight.url,
      dataDir: dir,
      journal,
      timeZone: 'UTC',
    })
    const before = Date.now()

    expect(await memory.search({ query: 'the sea' })).toEqual([
      {
        sourceIds: ['message-1'],
        text: 'the sea is salt',
        type: 'derived',
      },
      {
        sourceIds: ['message-1'],
        text: 'the lighthouse keeper remembers the salt sea',
        type: 'raw',
      },
      {
        sourceIds: ['message-2'],
        text: 'the keeper is old',
        type: 'derived',
      },
      {
        sourceIds: ['message-2'],
        text: 'the keeper turned eighty',
        type: 'raw',
      },
    ])
    expect(await memory.search({ limit: 2, query: 'the sea' })).toEqual([
      {
        sourceIds: ['message-1'],
        text: 'the sea is salt',
        type: 'derived',
      },
      {
        sourceIds: ['message-1'],
        text: 'the lighthouse keeper remembers the salt sea',
        type: 'raw',
      },
    ])

    const recall = hindsight.requests.at(-1)!
    expect(recall.path).toBe('/v1/default/banks/ravu/memories/recall')
    const body = recall.body as { budget: string, include: unknown, max_tokens: number, query: string, query_timestamp: string, types: string[] }
    expect(body).toMatchObject({
      budget: 'mid',
      max_tokens: 4_096,
      query: 'the sea',
      types: ['observation'],
    })
    expect(body.include).toMatchObject({
      chunks: { max_tokens: 4_096 },
      source_facts: {},
    })
    expect(Date.parse(body.query_timestamp)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(body.query_timestamp)).toBeLessThanOrEqual(Date.now())
  })
})

it('deletes only the documents it retained for the erased entries', async () => {
  await withServer(async (hindsight, dir) => {
    const memory = createHindsightMemory({
      bank: 'ravu',
      baseUrl: hindsight.url,
      dataDir: dir,
      journal,
      timeZone: 'UTC',
    })

    await memory.erase?.(['event-1', 'message-2', 'message-3'])

    expect(hindsight.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'DELETE /v1/default/banks/ravu/documents/message-2',
    ])
  })
})
