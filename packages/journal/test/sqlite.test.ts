import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createSqliteJournal } from '../src/sqlite'
import { registerJournalConformance } from '../src/testing'

const message = (content: string) => ({ content, role: 'user' as const })

describe('createSqliteJournal', () => {
  let dir: string
  let path: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ravu-journal-'))
    path = join(dir, 'entries.db')
  })

  afterEach(() => rmSync(dir, { force: true, recursive: true }))

  registerJournalConformance({ describe, expect, it }, 'SQLite', () => createSqliteJournal({
    path: join(dir, `${crypto.randomUUID()}.db`),
  }))

  it('uses WAL and keeps its data across a reopen', async () => {
    const before = createSqliteJournal({ path })
    await before.commit([
      {
        data: message('kept'),
        kind: 'message',
      },
    ])
    await before.close()

    const journal = createSqliteJournal({ path })
    const db = new Database(path)

    expect(db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    expect((await journal.query({
      kinds: ['message'],
    })).map(entry => entry.data)).toEqual([
      message('kept'),
    ])
    db.close()
    await journal.close()
  })

  it('opens read-only without creating the file, migrating it or taking a write', async () => {
    expect(() => createSqliteJournal({
      path: join(dir, 'missing.db'),
      readonly: true,
    })).toThrow()

    const writer = createSqliteJournal({ path })
    await writer.commit([
      {
        data: message('kept'),
        kind: 'message',
      },
    ])
    await writer.close()

    const journal = createSqliteJournal({
      path,
      readonly: true,
    })
    expect((await journal.query({
      kinds: ['message'],
    })).map(entry => entry.data)).toEqual([
      message('kept'),
    ])
    await expect(journal.commit([
      {
        data: message('nope'),
        kind: 'message',
      },
    ])).rejects.toThrow()
    await journal.close()
  })

  it('blocks updates and deletes', async () => {
    const journal = createSqliteJournal({ path })
    await journal.commit([
      {
        data: message('x'),
        kind: 'message',
      },
    ])
    const db = new Database(path)

    expect(() => db.run('UPDATE entries SET at = 0')).toThrow('append-only')
    expect(() => db.run('DELETE FROM entries')).toThrow('append-only')

    db.close()
    await journal.close()
  })

  it('assigns the clock time and an increasing seq', async () => {
    const journal = createSqliteJournal({
      now: () => 1234,
      path,
    })

    const [first] = await journal.commit([
      {
        data: message('a'),
        kind: 'message',
      },
    ])
    const [second] = await journal.commit([
      {
        data: message('b'),
        kind: 'message',
      },
    ])

    expect(first).toMatchObject({ at: 1234, seq: 1, v: 1 })
    expect(second.seq).toBeGreaterThan(first.seq)
    await journal.close()
  })

  it('upgrades an older version on read and never rewrites the row', async () => {
    const before = createSqliteJournal({ path })
    await before.commit([
      {
        data: message('old'),
        kind: 'message',
      },
    ])
    await before.close()

    const journal = createSqliteJournal({
      path,
      upgrades: {
        message: [
          data => ({ ...(data as object), content: `${(data as { content: string }).content}, upgraded` }),
        ],
      },
    })

    expect(await journal.query()).toMatchObject([
      {
        data: { content: 'old, upgraded' },
        v: 2,
      },
    ])
    const db = new Database(path)
    expect(db.query('SELECT v, data FROM entries').get()).toEqual({ data: '{"content":"old","role":"user"}', v: 1 })
    db.close()

    const [added] = await journal.commit([
      {
        data: message('new'),
        kind: 'message',
      },
    ])
    expect(added).toMatchObject({
      data: { content: 'new' },
      v: 2,
    })
    await journal.close()
  })
})
