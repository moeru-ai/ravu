import type { Entry } from '@ravu/journal'
import type { Hit, SearchRequest } from '@ravu/plugin-memory'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createSqliteMemory } from '../src/sqlite'
import { tokenize } from '../src/tokenize'

const entry = (seq: number, text: string): Entry<'message'> => ({
  at: seq,
  data: { content: text, role: 'user' },
  id: `message-${seq}`,
  kind: 'message',
  seq,
  v: 1,
})

const texts = (hits: Hit[]): string[] => hits.map(hit => hit.text)

describe('the tokenizer', () => {
  it('folds Han forms and keeps CJK bigrams', () => {
    expect(tokenize('秋葉原')).toEqual(expect.arrayContaining(['秋叶', '叶原', '秋', '叶', '原']))
    expect(tokenize('秋叶原')).toContain('秋叶')
    expect(tokenize('안녕하세요')).toContain('안녕')
    expect(tokenize('Hello, WORLD!')).toContain('hello')
  })
})

describe('the sqlite memory', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ravu-memory-'))
  })

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true })
  })

  it('finds messages in English, Japanese, Chinese and Korean without embeddings', async () => {
    const memory = createSqliteMemory({
      path: join(dir, 'memory.db'),
      timeZone: 'UTC',
    })
    await memory.ingest([
      entry(1, 'The quick brown fox jumps over the lazy dog.'),
      entry(2, '秋葉原へ行きましょう。'),
      entry(3, '我们今天去公园散步。'),
      entry(4, '안녕하세요 반갑습니다.'),
    ])

    const search = async (query: string): Promise<Hit[]> => memory.search({ query })

    expect(texts(await search('quick fox'))).toEqual(['The quick brown fox jumps over the lazy dog.'])
    expect(texts(await search('秋叶原'))).toEqual(['秋葉原へ行きましょう。'])
    expect(texts(await search('我们今天去公园散步'))).toEqual(['我们今天去公园散步。'])
    expect(texts(await search('안녕'))).toEqual(['안녕하세요 반갑습니다.'])
    expect(await search('missing')).toEqual([])
    memory.close()
  })

  it('expands a window to its whole turn', async () => {
    const memory = createSqliteMemory({
      path: join(dir, 'memory.db'),
      timeZone: 'UTC',
    })
    const long = Array.from({ length: 400 }, (_, index) => `word${index}`).join(' ')
    await memory.ingest([
      entry(1, long),
      entry(2, 'a separate turn'),
    ])

    const hits = await memory.search({ query: 'word399' })

    expect(hits).toHaveLength(1)
    expect(hits[0].text).toBe(long)
    expect(hits[0].sourceIds).toEqual(['message-1'])
    memory.close()
  })

  it('merges keyword and vector ranks with RRF', async () => {
    const vectors = new Map<string, number[]>([
      [
        'alpha',
        [1, 0],
      ],
      [
        'alpha signal',
        [0.1, 1],
      ],
      [
        'alpha signal\nbeta',
        [1, 0],
      ],
    ])
    const memory = createSqliteMemory({
      embedding: {
        model: async ({ input }) => ({
          embeddings: (input as string[]).map(text => vectors.get(text) ?? [0, 0]),
        }),
        name: 'fake',
      },
      path: join(dir, 'memory.db'),
      timeZone: 'UTC',
    })
    await memory.ingest([
      entry(1, 'alpha signal'),
      entry(2, 'beta'),
    ])

    const hits = await memory.search({ query: 'alpha' })

    expect(texts(hits)).toEqual(['alpha signal', 'beta'])
    memory.close()
  })

  it('keeps what was said and dates her words, but not tool results or reasoning', async () => {
    const memory = createSqliteMemory({
      path: join(dir, 'memory.db'),
      timeZone: 'UTC',
    })
    const message = (seq: number, data: Entry<'message'>['data']): Entry<'message'> => ({
      at: Date.UTC(2026, 10, 13, 15, seq),
      data,
      id: `message-${seq}`,
      kind: 'message',
      seq,
      v: 1,
    })
    await memory.ingest([
      message(1, {
        content: [
          { text: '<event>owner: [photo] the harbour at dusk</event>', type: 'text' },
          { text: 'attachment:abc.jpg', type: 'text' },
        ],
        role: 'user',
      }),
      message(2, {
        content: [
          {
            content: [
              { text: 'gAAAAAencrypted', type: 'text' },
            ],
            type: 'reasoning',
          },
          {
            arguments: '{"text":"lovely harbour"}',
            callId: 'call-1',
            name: 'send',
            type: 'tool-call',
          },
        ],
        role: 'assistant',
      }),
      message(3, {
        content: [
          { callId: 'call-1', output: '{"message_id":7,"harbour":true}', type: 'tool-result' },
        ],
        role: 'user',
      }),
      message(4, { content: '<event>owner: and the lighthouse</event>', role: 'user' }),
    ])

    expect(await memory.search({ query: 'harbour' })).toEqual([
      {
        sourceIds: ['message-1', 'message-2'],
        text: '<event>owner: [photo] the harbour at dusk</event>\n[13 Nov 2026, 15:02] you: send {"text":"lovely harbour"}',
        type: 'raw',
      },
    ])
    expect(await memory.search({ query: 'gAAAAAencrypted' })).toEqual([])
    expect(await memory.search({ query: 'message_id' })).toEqual([])
    expect(texts(await memory.search({ query: 'lighthouse' }))).toEqual(['<event>owner: and the lighthouse</event>'])
    memory.close()
  })

  it('starts over when the embedding model changes', async () => {
    const path = join(dir, 'memory.db')
    const fake = (name: string) => ({
      model: async ({ input }: { input: string | string[] }) => ({
        embeddings: [input].flat().map(() => [1, 0]),
      }),
      name,
    })
    const first = createSqliteMemory({
      embedding: fake('one'),
      path,
      timeZone: 'UTC',
    })
    await first.ingest([
      entry(1, 'The lighthouse keeper remembers the sea.'),
    ])
    expect(await first.ingestedThrough()).toBe(1)
    first.close()

    const same = createSqliteMemory({
      embedding: fake('one'),
      path,
      timeZone: 'UTC',
    })
    expect(await same.ingestedThrough()).toBe(1)
    same.close()

    const changed = createSqliteMemory({
      embedding: fake('two'),
      path,
      timeZone: 'UTC',
    })
    expect(await changed.ingestedThrough()).toBe(1)
    expect(texts(await changed.search({ query: 'lighthouse' }))).toEqual(['The lighthouse keeper remembers the sea.'])
    changed.close()
  })

  it('finds a document beside the raw evidence, by keyword and by vector', async () => {
    const path = join(dir, 'memory.db')
    const vectors = new Map<string, number[]>([
      [
        'sea timing',
        [1, 0],
      ],
      [
        'tide tables for the harbour',
        [1, 0],
      ],
    ])
    const memory = createSqliteMemory({
      embedding: {
        model: async ({ input }) => ({
          embeddings: (input as string[]).map(text => vectors.get(text) ?? [0, 1]),
        }),
        name: 'fake',
      },
      path,
      timeZone: 'UTC',
    })
    await memory.ingest([
      entry(1, 'We walked to the harbour.'),
    ])
    await memory.putDocument({
      id: 'wiki/harbour.md',
      sourceIds: ['message-1'],
      text: 'tide tables for the harbour',
    })

    expect(await memory.search({ query: 'harbour' })).toEqual(expect.arrayContaining([
      {
        sourceIds: ['message-1'],
        text: 'We walked to the harbour.',
        type: 'raw',
      },
      {
        sourceIds: ['message-1'],
        text: 'wiki/harbour.md\ntide tables for the harbour',
        type: 'derived',
      },
    ]))
    expect(texts(await memory.search({ query: 'sea timing' }))).toContain('wiki/harbour.md\ntide tables for the harbour')
    memory.close()

    const reopened = createSqliteMemory({
      embedding: {
        model: async ({ input }) => ({
          embeddings: [input].flat().map(() => [0, 1]),
        }),
        name: 'fake',
      },
      path,
      timeZone: 'UTC',
    })
    expect(texts(await reopened.search({ query: 'tide' }))).toContain('wiki/harbour.md\ntide tables for the harbour')
    reopened.close()
  })

  it('removes a document that cites an erased message', async () => {
    const memory = createSqliteMemory({
      path: join(dir, 'memory.db'),
      timeZone: 'UTC',
    })
    await memory.ingest([
      entry(1, 'We walked to the harbour.'),
      entry(2, 'The kettle is blue.'),
    ])
    await memory.putDocument({
      id: 'wiki/harbour.md',
      sourceIds: ['message-1'],
      text: 'tide tables for the harbour',
    })
    await memory.putDocument({
      id: 'wiki/kettle.md',
      sourceIds: ['message-2'],
      text: 'the kettle is blue',
    })

    await memory.erase?.(['message-1'])

    expect(await memory.search({ query: 'harbour' })).toEqual([])
    expect(texts(await memory.search({ query: 'kettle' }))).toEqual(['The kettle is blue.', 'wiki/kettle.md\nthe kettle is blue'])
    memory.close()
  })

  it('replaces and removes a document', async () => {
    const memory = createSqliteMemory({
      path: join(dir, 'memory.db'),
      timeZone: 'UTC',
    })
    await memory.putDocument({ id: 'wiki/kettle.md', sourceIds: [], text: 'The kettle is blue.' })
    await memory.putDocument({ id: 'wiki/kettle.md', sourceIds: [], text: 'The kettle is green.' })

    expect(await memory.search({ query: 'blue' })).toEqual([])
    expect(texts(await memory.search({ query: 'green' }))).toEqual(['wiki/kettle.md\nThe kettle is green.'])

    await memory.removeDocument('wiki/kettle.md')
    expect(await memory.search({ query: 'kettle' })).toEqual([])
    memory.close()
  })

  it('is idempotent, and a rebuilt index gives the same hits', async () => {
    const path = join(dir, 'memory.db')
    const entries = [
      entry(1, 'The lighthouse keeper remembers the sea.'),
      entry(2, 'A different message.'),
    ]
    const first = createSqliteMemory({ path, timeZone: 'UTC' })
    await first.ingest(entries)
    await first.ingest(entries)
    const before = await first.search({ query: 'lighthouse' } satisfies SearchRequest)
    expect(before).toHaveLength(1)
    first.close()

    rmSync(path, { force: true })
    const rebuilt = createSqliteMemory({ path, timeZone: 'UTC' })
    await rebuilt.ingest(entries)
    const after = await rebuilt.search({ query: 'lighthouse' })

    expect(after.map(hit => ({ sourceIds: hit.sourceIds, text: hit.text }))).toEqual(before.map(hit => ({ sourceIds: hit.sourceIds, text: hit.text })))
    rebuilt.close()
  })
})
