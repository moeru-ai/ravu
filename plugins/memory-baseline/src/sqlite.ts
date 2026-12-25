import type { Entry } from '@ravu/journal'
import type { Hit, MemoryProvider, SearchRequest } from '@ravu/plugin-memory'
import type { EmbeddingModel } from '@xsai/embed'

import { cosineSimilarity } from '@moeru-ai/cosine-similarity'
import { errorMessageFrom } from '@moeru/std/error'
import { formatMoment } from '@ravu/core'
import { spokenText } from '@ravu/plugin-memory'
import { embedMany } from '@xsai/embed'
import { Database } from 'bun:sqlite'

import { tokenize } from './tokenize'

export interface BaselineDocument {
  id: string
  sourceIds: string[]
  text: string
}

export interface MemoryOptions {
  embedding?: { model: EmbeddingModel, name: string }
  path: string
  timeZone: string
}

export interface SqliteMemory extends MemoryProvider {
  close: () => void
  putDocument: (document: BaselineDocument) => Promise<void>
  removeDocument: (id: string) => Promise<void>
}

interface ChunkRow {
  document: null | string
  id: number
  text: string
  turn: null | number
}

interface MessageRow {
  at: number
  id: string
  seq: number
  text: string
  turn: number
}

interface VectorRow {
  id: number
  vector: Uint8Array
}

interface WindowRow {
  at: number
  context: string
  entry: Entry<'message'>
  text: string
  tokens: string
  turn: number
}

const INDEX_FORMAT = 3
const WINDOW_TOKENS = 256
const WINDOW_OVERLAP = 32
const EMBEDDING_BATCH = 64
const CANDIDATES = 50
const RRF_K = 60
const EMBEDDING_TIMEOUT_MS = 30_000

const schema = `
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    at INTEGER NOT NULL,
    turn INTEGER NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_turn ON messages(turn, seq);
  CREATE TABLE IF NOT EXISTS chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turn INTEGER,
    seq INTEGER,
    document TEXT,
    text TEXT NOT NULL,
    vector BLOB
  );
  CREATE INDEX IF NOT EXISTS chunks_turn ON chunks(turn);
  CREATE INDEX IF NOT EXISTS chunks_document ON chunks(document);
  CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(tokens);
  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    source_ids TEXT NOT NULL
  );
`

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

const windows = (text: string): string[] => {
  const words = [
    ...segmenter.segment(text),
  ].filter(segment => segment.isWordLike)
  if (words.length <= WINDOW_TOKENS)
    return [text]
  const parts: string[] = []
  for (let start = 0; ; start += WINDOW_TOKENS - WINDOW_OVERLAP) {
    const last = words[Math.min(start + WINDOW_TOKENS, words.length) - 1]
    parts.push(text.slice(words[start].index, last.index + last.segment.length))
    if (start + WINDOW_TOKENS >= words.length)
      return parts
  }
}

const toBlob = (vector: number[]): Uint8Array => new Uint8Array(Float32Array.from(vector).buffer)

const fromBlob = (blob: Uint8Array): number[] => Array.from(new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / Float32Array.BYTES_PER_ELEMENT))

export const createSqliteMemory = ({ embedding, path, timeZone }: MemoryOptions): SqliteMemory => {
  const db = new Database(path, { create: true, strict: true })
  db.run('PRAGMA busy_timeout = 5000')
  db.run('PRAGMA journal_mode = WAL')
  db.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const index = JSON.stringify({ embedding: embedding?.name ?? null, format: INDEX_FORMAT })
  const stale = db.query<{ value: string }, []>('SELECT value FROM meta WHERE key = \'index\'').get()?.value !== index
  if (stale) {
    db.transaction(() => {
      for (const table of [
        'chunks',
        'chunks_fts',
        'documents',
      ])
        db.run(`DROP TABLE IF EXISTS ${table}`)
      db.query('INSERT OR REPLACE INTO meta (key, value) VALUES (\'index\', ?)').run(index)
    })()
  }
  db.run(schema)

  const insertChunks = (chunks: { document?: string, seq?: number, text: string, tokens: string, turn?: number }[], vectors: number[][] | undefined): void => {
    const insertChunk = db.query<{ lastInsertRowid: number }, [null | number, null | number, null | string, string, null | Uint8Array]>(
      'INSERT INTO chunks (turn, seq, document, text, vector) VALUES (?, ?, ?, ?, ?)',
    )
    const insertFts = db.query('INSERT INTO chunks_fts (rowid, tokens) VALUES (?, ?)')
    chunks.forEach((chunk, index) => {
      const stored = insertChunk.run(chunk.turn ?? null, chunk.seq ?? null, chunk.document ?? null, chunk.text, vectors == null
        ? null
        : toBlob(vectors[index]))
      insertFts.run(stored.lastInsertRowid, chunk.tokens)
    })
  }
  const formatTime = formatMoment(timeZone)

  const ingestedThrough = async (): Promise<number> =>
    db.query<{ seq: null | number }, []>('SELECT MAX(seq) AS seq FROM messages').get()?.seq ?? 0

  const embed = async (input: string[]): Promise<number[][]> => {
    const vectors: number[][] = []
    for (let start = 0; start < input.length; start += EMBEDDING_BATCH) {
      const batch = input.slice(start, start + EMBEDDING_BATCH)
      const { embeddings } = await embedMany(embedding!.model, {
        input: batch,
        signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
      })
      if (embeddings.length !== batch.length)
        throw new Error('The embedding endpoint returned the wrong number of vectors.')
      vectors.push(...embeddings)
    }
    return vectors
  }

  const rebuild = async (): Promise<void> => {
    if (!stale)
      return
    const rows = db.query<MessageRow, []>('SELECT id, seq, at, text, turn FROM messages ORDER BY seq').all()
    if (rows.length === 0)
      return
    const chunks: { context: string, seq: number, text: string, tokens: string, turn: number }[] = []
    let previous = ''
    for (const row of rows) {
      const context = windows(previous).at(-1)!
      previous = row.text
      for (const text of windows(row.text)) {
        chunks.push({
          context,
          seq: row.seq,
          text,
          tokens: tokenize(text).join(' '),
          turn: row.turn,
        })
      }
    }
    const vectors = embedding == null
      ? undefined
      : await embed(chunks.map(chunk => chunk.context === ''
          ? chunk.text
          : `${chunk.context}\n${chunk.text}`))
    insertChunks(chunks.map(chunk => ({
      seq: chunk.seq,
      text: chunk.text,
      tokens: chunk.tokens,
      turn: chunk.turn,
    })), vectors)
  }

  let ready: Promise<void> | undefined
  const prepare = async (): Promise<void> => {
    ready ??= rebuild().catch((error: unknown) => {
      ready = undefined
      throw error
    })
    await ready
  }

  const ingest = async (entries: Entry[]): Promise<void> => {
    await prepare()
    const through = await ingestedThrough()
    const incoming = entries.flatMap((entry) => {
      if (entry.kind !== 'message' || entry.seq <= through)
        return []
      const text = spokenText(entry, formatTime)
      return text === ''
        ? []
        : [
            { entry, text },
          ]
    })
    if (incoming.length === 0)
      return

    const last = db.query<{ text: string, turn: number }, []>('SELECT text, turn FROM messages ORDER BY seq DESC LIMIT 1').get()
    let turn = last?.turn ?? 0
    const rows = incoming.map(({ entry, text }) => {
      if (entry.data.role === 'user')
        turn += 1
      return { at: entry.at, entry, text, turn }
    })
    let previous = last?.text ?? ''
    const chunks: WindowRow[] = rows.flatMap((row) => {
      const context = windows(previous).at(-1)!
      previous = row.text
      return windows(row.text).map(text => ({
        ...row,
        context,
        text,
        tokens: tokenize(text).join(' '),
      }))
    })
    const vectors = embedding == null
      ? undefined
      : await embed(chunks.map(chunk => chunk.context === ''
          ? chunk.text
          : `${chunk.context}\n${chunk.text}`))

    db.transaction(() => {
      const insertMessage = db.query('INSERT OR IGNORE INTO messages (id, seq, at, turn, text) VALUES (?, ?, ?, ?, ?)')
      for (const row of rows)
        insertMessage.run(row.entry.id, row.entry.seq, row.at, row.turn, row.text)
      insertChunks(chunks.map(chunk => ({
        seq: chunk.entry.seq,
        text: chunk.text,
        tokens: chunk.tokens,
        turn: chunk.turn,
      })), vectors)
    })()
  }

  const deleteDocument = (id: string): void => {
    db.query('DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE document = ?)').run(id)
    db.query('DELETE FROM chunks WHERE document = ?').run(id)
    db.query('DELETE FROM documents WHERE id = ?').run(id)
  }

  const erase = async (ids: readonly string[]): Promise<void> => {
    if (ids.length === 0)
      return
    await prepare()
    const placeholders = ids.map(() => '?').join(', ')
    const erased = new Set(ids)
    db.transaction(() => {
      const seqs = db.query<{ seq: number }, string[]>(`SELECT seq FROM messages WHERE id IN (${placeholders})`).all(...ids)
      for (const { seq } of seqs) {
        db.query('DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE seq = ?)').run(seq)
        db.query('DELETE FROM chunks WHERE seq = ?').run(seq)
      }
      for (const document of db.query<{ id: string, source_ids: string }, []>('SELECT id, source_ids FROM documents').all()) {
        const sources = JSON.parse(document.source_ids) as string[]
        if (sources.some(id => erased.has(id)))
          deleteDocument(document.id)
      }
      db.query(`DELETE FROM messages WHERE id IN (${placeholders})`).run(...ids)
    })()
  }

  const putDocument = async ({ id, sourceIds, text }: BaselineDocument): Promise<void> => {
    await prepare()
    const parts = windows(text)
    const vectors = embedding == null
      ? undefined
      : await embed(parts)
    db.transaction(() => {
      deleteDocument(id)
      db.query('INSERT INTO documents (id, source_ids) VALUES (?, ?)').run(id, JSON.stringify(sourceIds))
      insertChunks(parts.map(part => ({
        document: id,
        text: part,
        tokens: tokenize(part).join(' '),
      })), vectors)
    })()
  }

  const removeDocument = async (id: string): Promise<void> => {
    await prepare()
    db.transaction(() => deleteDocument(id))()
  }

  const hitOf = (chunk: ChunkRow): Hit | undefined => {
    if (chunk.document !== null) {
      const document = db.query<{ source_ids: string }, [string]>('SELECT source_ids FROM documents WHERE id = ?').get(chunk.document)
      return {
        sourceIds: JSON.parse(document?.source_ids ?? '[]') as string[],
        text: `${chunk.document}\n${chunk.text}`,
        type: 'derived',
      }
    }
    const messages = db.query<MessageRow, [number]>('SELECT id, seq, at, text, turn FROM messages WHERE turn = ? ORDER BY seq').all(chunk.turn!)
    return messages.length === 0
      ? undefined
      : {
          sourceIds: messages.map(message => message.id),
          text: messages.map(message => message.text).join('\n'),
          type: 'raw',
        }
  }

  const search = async ({ limit = 10, query }: SearchRequest): Promise<Hit[]> => {
    await prepare()
    if (query.trim() === '')
      return []
    const terms = tokenize(query)
    const keyword = terms.length === 0
      ? []
      : db.query<{ id: number }, [string, number]>(
          'SELECT rowid AS id FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY bm25(chunks_fts) LIMIT ?',
        ).all(terms.map(term => `"${term.replaceAll('"', '""')}"`).join(' OR '), CANDIDATES)

    let semantic: { id: number, score: number }[] = []
    if (embedding != null) {
      const [queryVector] = await embed([query]).catch((error: unknown) => {
        console.warn('[ravu/memory] embedding failed, using keywords alone:', errorMessageFrom(error))
        return []
      })
      if (queryVector != null) {
        semantic = db.query<VectorRow, []>('SELECT id, vector FROM chunks WHERE vector IS NOT NULL')
          .all()
          .map(row => ({
            id: row.id,
            score: cosineSimilarity(queryVector, fromBlob(row.vector)),
          }))
          .filter(row => row.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, CANDIDATES)
      }
    }

    const scores = new Map<number, number>()
    keyword.forEach((row, index) => scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (RRF_K + index + 1)))
    semantic.forEach((row, index) => scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (RRF_K + index + 1)))
    if (scores.size === 0)
      return []

    const seen = new Set<string>()
    const hits: Hit[] = []
    for (const [id] of [...scores].sort((a, b) => b[1] - a[1])) {
      const chunk = db.query<ChunkRow, [number]>('SELECT id, turn, document, text FROM chunks WHERE id = ?').get(id)
      if (chunk == null)
        continue
      const key = chunk.document ?? `turn ${chunk.turn}`
      if (seen.has(key))
        continue
      seen.add(key)
      const hit = hitOf(chunk)
      if (hit !== undefined)
        hits.push(hit)
      if (hits.length >= Math.min(Math.max(Math.trunc(limit), 1), CANDIDATES))
        break
    }
    return hits
  }

  return {
    close: () => db.close(),
    erase,
    ingest,
    ingestedThrough,
    putDocument,
    removeDocument,
    search,
  }
}
