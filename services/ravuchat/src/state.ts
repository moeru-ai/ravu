import type { Database } from 'bun:sqlite'
import type { Lock, QueueEntry, StateAdapter } from 'chat'

import { randomUUID } from 'node:crypto'

interface PositionedRow extends ValueRow {
  position: number
}

interface ValueRow {
  value: string
}

const decode = (value: string): unknown => JSON.parse(value)

const encode = (value: unknown): string => JSON.stringify(value) ?? 'null'

export const createSqliteState = (db: Database): StateAdapter => {
  const expiresAt = (ttlMs: number | undefined): null | number => ttlMs === undefined
    ? null
    : Date.now() + ttlMs

  return {
    acquireLock: async (threadId, ttlMs) => {
      const now = Date.now()
      return db.transaction((): Lock | null => {
        db.query('DELETE FROM locks WHERE thread_id = ? AND expires_at <= ?').run(threadId, now)
        if (db.query('SELECT 1 FROM locks WHERE thread_id = ?').get(threadId) !== null)
          return null
        const lock: Lock = {
          expiresAt: now + ttlMs,
          threadId,
          token: randomUUID(),
        }
        db.query('INSERT INTO locks (thread_id, token, expires_at) VALUES (?, ?, ?)')
          .run(threadId, lock.token, lock.expiresAt)
        return lock
      })()
    },
    appendToList: async (key, value, options) => {
      db.transaction(() => {
        const expiry = expiresAt(options?.ttlMs)
        db.query('UPDATE state_list SET expires_at = ? WHERE key = ?').run(expiry, key)
        if (expiry !== null)
          db.query('DELETE FROM state_list WHERE key = ? AND expires_at <= ?').run(key, Date.now())
        const position = (db.query<{ position: null | number }, [string]>(
          'SELECT MAX(position) AS position FROM state_list WHERE key = ?',
        ).get(key)?.position ?? 0) + 1
        db.query('INSERT INTO state_list (key, position, value, expires_at) VALUES (?, ?, ?, ?)')
          .run(key, position, encode(value), expiry)
        if (options?.maxLength !== undefined) {
          db.query('DELETE FROM state_list WHERE key = ? AND position <= ?')
            .run(key, position - options.maxLength)
        }
      })()
    },
    connect: async () => {},
    delete: async (key) => {
      db.query('DELETE FROM state WHERE key = ?').run(key)
    },
    dequeue: async threadId => db.transaction((): null | QueueEntry => {
      const row = db.query<PositionedRow, [string]>(
        'SELECT position, value FROM queues WHERE thread_id = ? ORDER BY position ASC LIMIT 1',
      ).get(threadId)
      if (row === null)
        return null
      db.query('DELETE FROM queues WHERE thread_id = ? AND position <= ?').run(threadId, row.position)
      return decode(row.value) as QueueEntry
    })(),
    disconnect: async () => {},
    enqueue: async (threadId, entry, maxSize) => db.transaction(() => {
      const position = (db.query<{ position: null | number }, [string]>(
        'SELECT MAX(position) AS position FROM queues WHERE thread_id = ?',
      ).get(threadId)?.position ?? 0) + 1
      db.query('INSERT INTO queues (thread_id, position, value) VALUES (?, ?, ?)')
        .run(threadId, position, encode(entry))
      db.query('DELETE FROM queues WHERE thread_id = ? AND position <= ?').run(threadId, position - maxSize)
      return db.query<{ depth: number }, [string]>(
        'SELECT COUNT(*) AS depth FROM queues WHERE thread_id = ?',
      ).get(threadId)!.depth
    })(),
    extendLock: async (lock, ttlMs) => db.query(
      'UPDATE locks SET expires_at = ? WHERE thread_id = ? AND token = ? AND expires_at > ?',
    ).run(Date.now() + ttlMs, lock.threadId, lock.token, Date.now()).changes > 0,
    forceReleaseLock: async (threadId) => {
      db.query('DELETE FROM locks WHERE thread_id = ?').run(threadId)
    },
    get: async <T>(key: string) => {
      const row = db.query<ValueRow, [string, number]>(
        'SELECT value FROM state WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)',
      ).get(key, Date.now())
      return row === null
        ? null
        : decode(row.value) as T
    },
    getList: async <T>(key: string) => db.query<ValueRow, [string, number]>(
      'SELECT value FROM state_list WHERE key = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY position ASC',
    ).all(key, Date.now()).map(row => decode(row.value) as T),
    isSubscribed: async threadId => db.query('SELECT 1 FROM subscriptions WHERE thread_id = ?').get(threadId) !== null,
    queueDepth: async threadId => db.query<{ depth: number }, [string]>(
      'SELECT COUNT(*) AS depth FROM queues WHERE thread_id = ?',
    ).get(threadId)!.depth,
    releaseLock: async (lock) => {
      db.query('DELETE FROM locks WHERE thread_id = ? AND token = ?').run(lock.threadId, lock.token)
    },
    set: async (key, value, ttlMs) => {
      db.query('INSERT INTO state (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at')
        .run(key, encode(value), expiresAt(ttlMs))
    },
    setIfNotExists: async (key, value, ttlMs) => {
      db.query('DELETE FROM state WHERE key = ? AND expires_at IS NOT NULL AND expires_at <= ?').run(key, Date.now())
      return db.query('INSERT OR IGNORE INTO state (key, value, expires_at) VALUES (?, ?, ?)')
        .run(key, encode(value), expiresAt(ttlMs))
        .changes > 0
    },
    subscribe: async (threadId) => {
      db.query('INSERT OR IGNORE INTO subscriptions (thread_id) VALUES (?)').run(threadId)
    },
    unsubscribe: async (threadId) => {
      db.query('DELETE FROM subscriptions WHERE thread_id = ?').run(threadId)
    },
  }
}
