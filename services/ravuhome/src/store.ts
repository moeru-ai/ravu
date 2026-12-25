import type { PollResult } from '@ravu/mcp-events'
import type { Database } from 'bun:sqlite'

import { randomUUID } from 'node:crypto'

import { pollEventLog } from '@ravu/mcp-events'
import { Database as Sqlite } from 'bun:sqlite'

export interface HomeChange {
  entityId: string
  friendlyName?: string
  from: string
  timestamp: string
  to: string
}

interface EventRow {
  data: string
  eventId: string
  seq: number
  timestamp: string
}

const schema = `
  CREATE TABLE IF NOT EXISTS home_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    entity_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    data TEXT NOT NULL
  );
`

const openDatabase = (path: string): Database => {
  const db = new Sqlite(path)
  db.run('PRAGMA busy_timeout = 5000')
  db.run('PRAGMA journal_mode = WAL')
  db.run(schema)
  return db
}

export const createRavuhomeStore = (path: string) => {
  const db = openDatabase(path)

  const recordChange = (change: HomeChange): void => {
    const label = change.friendlyName === undefined || change.friendlyName === ''
      ? `home ${change.entityId}: ${change.from} -> ${change.to}`
      : `home ${change.entityId} ("${change.friendlyName}"): ${change.from} -> ${change.to}`
    const data = {
      entityId: change.entityId,
      from: change.from,
      ...(change.friendlyName !== undefined && change.friendlyName !== '' && { friendlyName: change.friendlyName }),
      text: label,
      to: change.to,
    }
    db.query('INSERT INTO home_events (event_id, entity_id, timestamp, data) VALUES (?, ?, ?, ?)')
      .run(randomUUID(), change.entityId, change.timestamp, JSON.stringify(data))
  }

  const checkEvents = (cursor: null | string): PollResult => pollEventLog<EventRow>({
    cursor,
    db,
    name: 'ravuhome',
    select: 'SELECT seq, event_id AS eventId, timestamp, data FROM home_events WHERE seq > ? ORDER BY seq ASC',
    table: 'home_events',
    toOccurrence: row => ({
      _meta: {
        'ravu/people': [],
        'ravu/scene': 'home',
      },
      cursor: String(row.seq),
      data: JSON.parse(row.data) as Record<string, unknown>,
      eventId: row.eventId,
      name: 'home',
      timestamp: row.timestamp,
    }),
  })

  return {
    checkEvents,
    close: () => db.close(),
    recordChange,
  }
}

export type RavuhomeStore = ReturnType<typeof createRavuhomeStore>
