import type { Database } from 'bun:sqlite'

import type { EventOccurrence, PollResult } from '../types'

export interface EventLogOptions<Row extends { seq: number }> {
  cursor: null | string
  db: Database
  name: string
  select: string
  table: string
  /**
   * Returns `undefined` for a row that is not due yet: the poll stops there and
   * leaves that row and the ones after it for a later poll.
   */
  toOccurrence: (row: Row) => EventOccurrence | undefined
}

export const pollEventLog = <Row extends { seq: number }>({ cursor, db, name, select, table, toOccurrence }: EventLogOptions<Row>): PollResult => {
  if (cursor !== null && !/^\d+$/.test(cursor))
    throw new Error(`${name}: invalid event cursor '${cursor}'`)
  const after = cursor === null
    ? 0
    : Number.parseInt(cursor, 10)
  if (after > 0)
    db.query(`DELETE FROM ${table} WHERE seq <= ?`).run(after)
  const events: EventOccurrence[] = []
  for (const row of db.query<Row, [number]>(select).all(after)) {
    const occurrence = toOccurrence(row)
    if (occurrence === undefined)
      break
    events.push(occurrence)
  }
  return {
    cursor: events.at(-1)?.cursor ?? cursor,
    events,
    hasMore: false,
    truncated: false,
  }
}
