import { createBoundaries } from './boundaries'
import { createChats } from './chats'
import { openStoreDatabase, readState, writeState } from './database'
import { createEvents } from './events'
import { createMessages } from './messages'
import { createReactions } from './reactions'
import { createSearch } from './search'
import { createStickers } from './stickers'

export interface RavugramStoreOptions {
  chatIdleCloseMs: number
  databasePath: string
  ownerUserId: number
  quietWindowCapMs: number
  quietWindowMs: number
}

export const createRavugramStore = ({ chatIdleCloseMs, databasePath, ownerUserId, quietWindowCapMs, quietWindowMs }: RavugramStoreOptions) => {
  const db = openStoreDatabase(databasePath)
  const boundaries = createBoundaries(db)
  const chats = createChats({ chatIdleCloseMs, db })
  const events = createEvents({
    db,
    ownerUserId,
    quietWindowCapMs,
    quietWindowMs,
  })
  const reactions = createReactions(db)
  const stickers = createStickers(db)
  const messages = createMessages({
    chats,
    db,
    events,
    ownerUserId,
    reactions,
    stickers,
  })
  const search = createSearch(db)

  return {
    advanceUpdate: (nextUpdateId: number) => writeState(db, 'update_id', nextUpdateId),
    boundaries,
    chats,
    close: () => db.close(),
    events,
    getUpdateId: () => readState(db, 'update_id'),
    messages,
    reactions,
    search,
    stickers,
  }
}

export type RavugramStore = ReturnType<typeof createRavugramStore>
export type { Boundary } from './boundaries'
export type { ChatSummary } from './chats'
export { RECENT_MESSAGES } from './messages'
export type { StoredMedia } from './messages'
export type { ReceivedSticker, StoredSticker } from './stickers'
