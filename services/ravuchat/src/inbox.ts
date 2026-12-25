import type { EventOccurrence, PollResult } from '@ravu/mcp-events'
import type { Database } from 'bun:sqlite'

import type { RavuchatAccess } from './config'

import { escapeText, pollEventLog } from '@ravu/mcp-events'

import { ownerMark } from './config'

export interface ReceivedMessage {
  content?: unknown
  messageId: string
  platform: string
  scene: string
  senderId: string
  senderName: string
  text: string
  timestamp: number
}

interface EventRow {
  content: null | string
  messageId: string
  platform: string
  scene: string
  senderId: string
  senderName: string
  sentAt: number
  seq: number
  text: string
}

const eventLine = (row: Pick<EventRow, 'messageId' | 'platform' | 'scene' | 'senderId' | 'senderName' | 'text'>, access: RavuchatAccess): string =>
  `chat=${row.scene} #${row.messageId} ${JSON.stringify(row.senderName)} user=${row.senderId}${ownerMark(access, row.platform, row.senderId)}: ${escapeText(row.text)}`

const occurrenceOf = (row: EventRow, access: RavuchatAccess): EventOccurrence => {
  const isOwner = access[row.platform]?.ownerUserId === row.senderId
  const personId = `${row.platform}:${row.senderId}`
  return {
    _meta: {
      ...(isOwner && {
        'ravu/owners': [personId],
      }),
      'ravu/people': [personId],
      'ravu/scene': row.scene,
    },
    cursor: String(row.seq),
    data: {
      ...(row.content !== null && {
        content: JSON.parse(row.content) as unknown,
      }),
      messageId: row.messageId,
      platform: row.platform,
      scene: row.scene,
      senderId: row.senderId,
      text: eventLine(row, access),
    },
    eventId: String(row.seq),
    name: 'message',
    timestamp: new Date(row.sentAt).toISOString(),
  }
}

export const createInbox = (db: Database, access: RavuchatAccess) => {
  const receive = (message: ReceivedMessage): void => {
    db.query('INSERT OR IGNORE INTO events (platform, scene, message_id, sender_id, sender_name, text, content, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        message.platform,
        message.scene,
        message.messageId,
        message.senderId,
        message.senderName,
        message.text,
        message.content === undefined
          ? null
          : JSON.stringify(message.content),
        message.timestamp,
      )
  }

  const checkEvents = (cursor: null | string): PollResult => pollEventLog<EventRow>({
    cursor,
    db,
    name: 'ravuchat',
    select: 'SELECT seq, platform, scene, message_id AS messageId, sender_id AS senderId, sender_name AS senderName, text, content, sent_at AS sentAt FROM events WHERE seq > ? ORDER BY seq ASC',
    table: 'events',
    toOccurrence: row => occurrenceOf(row, access),
  })

  const erase = ({ messageId, platform, scene }: { messageId: string, platform?: string, scene?: string }): number => {
    if (scene !== undefined)
      return db.query('DELETE FROM events WHERE scene = ? AND message_id = ?').run(scene, messageId).changes
    if (platform !== undefined)
      return db.query('DELETE FROM events WHERE platform = ? AND message_id = ?').run(platform, messageId).changes
    return db.query('DELETE FROM events WHERE message_id = ?').run(messageId).changes
  }

  const latestReceivedAt = (scene: string): number | undefined => db.query<{ sentAt: null | number }, [string]>(
    'SELECT MAX(sent_at) AS sentAt FROM events WHERE scene = ?',
  ).get(scene)?.sentAt ?? undefined

  return {
    checkEvents,
    erase,
    latestReceivedAt,
    receive,
  }
}

export type Inbox = ReturnType<typeof createInbox>
