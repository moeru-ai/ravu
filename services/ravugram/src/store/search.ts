import type { Database } from 'bun:sqlite'

import type { RenderedMessage } from '../render'
import type { MessageRow } from './messages'

import { MESSAGE_COLUMNS, toRendered } from './messages'

interface MessageSearch {
  expression: string
  limit: number
  replyTo?: { messageId: number, scene: string }
  scene?: string
  sender?: string
  since?: number
  until?: number
}

const REPLY_CHAIN = `m.message_id IN (
  WITH RECURSIVE ancestors(id) AS (
    SELECT ?
    UNION
    SELECT parent.reply_to_id FROM messages AS parent JOIN ancestors ON parent.scene = ? AND parent.message_id = ancestors.id
    WHERE parent.reply_to_id IS NOT NULL
  ),
  chain(id) AS (
    SELECT id FROM ancestors
    WHERE NOT EXISTS (SELECT 1 FROM messages AS own WHERE own.scene = ? AND own.message_id = ancestors.id AND own.reply_to_id IS NOT NULL)
    UNION
    SELECT reply.message_id FROM messages AS reply JOIN chain ON reply.scene = ? AND reply.reply_to_id = chain.id
  )
  SELECT id FROM chain
)`

export const createSearch = (db: Database) => {
  const findMessages = ({ expression, limit, replyTo, scene, sender, since, until }: MessageSearch): RenderedMessage[] => {
    const conditions = ['message_search MATCH ?']
    const params: (number | string)[] = [expression]
    if (scene !== undefined) {
      conditions.push('m.scene = ?')
      params.push(scene)
    }
    if (sender !== undefined) {
      conditions.push('lower(m.sender_name) = lower(?)')
      params.push(sender)
    }
    if (since !== undefined) {
      conditions.push('m.sent_at >= ?')
      params.push(since)
    }
    if (until !== undefined) {
      conditions.push('m.sent_at <= ?')
      params.push(until)
    }
    if (replyTo !== undefined) {
      conditions.push(REPLY_CHAIN)
      params.push(replyTo.messageId, replyTo.scene, replyTo.scene, replyTo.scene)
    }
    params.push(limit)
    return db.query<MessageRow, (number | string)[]>(`
      SELECT ${MESSAGE_COLUMNS} FROM message_search JOIN messages AS m ON m.seq = message_search.rowid
      WHERE ${conditions.join(' AND ')}
      ORDER BY bm25(message_search), m.seq DESC
      LIMIT ?
    `).all(...params).map(toRendered)
  }

  return { findMessages }
}

export type Search = ReturnType<typeof createSearch>
