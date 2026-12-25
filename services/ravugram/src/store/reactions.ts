import type { Database } from 'bun:sqlite'

import type { RenderedReaction } from '../render'

export const createReactions = (db: Database) => {
  const setReactions = (scene: string, messageId: number, reactor: { id: number, name: string }, reactions: readonly string[]): void => {
    db.transaction(() => {
      db.query('DELETE FROM reactions WHERE scene = ? AND message_id = ? AND reactor_id = ?')
        .run(scene, messageId, reactor.id)
      for (const reaction of reactions) {
        db.query('INSERT OR IGNORE INTO reactions (scene, message_id, reactor_id, reactor_name, reaction) VALUES (?, ?, ?, ?, ?)')
          .run(scene, messageId, reactor.id, reactor.name, reaction)
      }
    })()
  }

  const listReactions = (scene: string, messageId: number): RenderedReaction[] => db.query<RenderedReaction, [string, number]>(
    'SELECT reactor_id AS reactorId, reactor_name AS reactorName, reaction FROM reactions WHERE scene = ? AND message_id = ? ORDER BY reactor_id, rowid',
  ).all(scene, messageId)

  const eraseReactions = (scene: string, messageId: number): void => {
    db.query('DELETE FROM reactions WHERE scene = ? AND message_id = ?').run(scene, messageId)
  }

  return {
    eraseReactions,
    listReactions,
    setReactions,
  }
}

export type Reactions = ReturnType<typeof createReactions>
