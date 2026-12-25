import type { SQL } from 'drizzle-orm'
import type { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'

import type { Entry, EntryKind, EntryQuery, Journal, NewEntry, Upgrades } from './index'

import { Database } from 'bun:sqlite'
import { and, asc, desc, eq, gt, inArray, isNotNull, lt } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/bun-sqlite'

import { embeddedMigrations } from './migrations' with { type: 'macro' }
import { entries } from './schema'

export interface SqliteJournalOptions {
  /** @default `Date.now` */
  now?: () => number
  path: string
  /**
   * Opens the file as it is: no migration and no write pragmas, with a busy timeout
   * so a reader waits for a running writer instead of failing at once.
   * @default false
   */
  readonly?: boolean
  upgrades?: Upgrades
}

export const createSqliteJournal = ({ now = Date.now, path, readonly = false, upgrades = {} }: SqliteJournalOptions): Journal => {
  const client = new Database(path, readonly
    ? { readonly: true, strict: true }
    : { create: true, strict: true })
  client.run('PRAGMA busy_timeout = 5000')
  if (!readonly) {
    client.run('PRAGMA journal_mode = WAL')
    client.run('PRAGMA synchronous = FULL')
  }
  const db = drizzle({ client })
  const { dialect, session } = db as unknown as { dialect: SQLiteSyncDialect, session: Parameters<SQLiteSyncDialect['migrate']>[1] }
  if (!readonly)
    dialect.migrate(embeddedMigrations(), session)

  const versionOf = (kind: string): number => (upgrades[kind as EntryKind]?.length ?? 0) + 1

  const toEntry = <K extends EntryKind = EntryKind>(row: typeof entries.$inferSelect): Entry<K> => ({
    at: row.at,
    causedBy: row.causedBy ?? undefined,
    data: (upgrades[row.kind as EntryKind]?.slice(row.v - 1) ?? []).reduce((data, upgrade) => upgrade(data), row.data),
    id: row.id,
    key: row.key ?? undefined,
    kind: row.kind,
    seq: row.seq,
    v: versionOf(row.kind),
  }) as Entry<K>

  // `bun:sqlite` rolls back only a synchronous callback. An async one commits at its first `await`.
  const commitAll = (added: readonly NewEntry[]) => db.transaction(tx => added.flatMap(entry => tx.insert(entries).values({
    at: now(),
    causedBy: entry.causedBy,
    data: entry.data,
    id: entry.id ?? crypto.randomUUID(),
    key: entry.key,
    kind: entry.kind,
    v: versionOf(entry.kind),
  }).onConflictDoNothing({ target: entries.key }).returning().all()))

  const select = ({ afterSeq = 0, beforeSeq, hasCause, ids, kinds, limit, order = 'asc' }: EntryQuery = {}) => {
    const conditions: (SQL | undefined)[] = [
      gt(entries.seq, afterSeq),
      beforeSeq === undefined
        ? undefined
        : lt(entries.seq, beforeSeq),
      hasCause === true
        ? isNotNull(entries.causedBy)
        : undefined,
      ids && inArray(entries.id, [...ids]),
      kinds && inArray(entries.kind, [...kinds]),
    ]
    const rows = db.select().from(entries).where(and(...conditions)).orderBy(order === 'asc'
      ? asc(entries.seq)
      : desc(entries.seq)).$dynamic()
    return (limit == null
      ? rows
      : rows.limit(limit)).all()
  }

  return {
    close: async () => client.close(true),
    commit: async added => commitAll(added).map(row => toEntry(row)),
    erase: async (id, data) => {
      db.update(entries).set({ data }).where(eq(entries.id, id)).run()
    },
    query: async <K extends EntryKind = EntryKind>(query?: EntryQuery<K>): Promise<Entry<K>[]> => select(query).map(row => toEntry<K>(row)),
  }
}
