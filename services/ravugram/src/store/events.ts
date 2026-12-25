import type { EventOccurrence, PollResult } from '@ravu/mcp-events'
import type { Database } from 'bun:sqlite'

import type { ReceivedMessage } from './messages'

import { renderEventLine } from '../render'
import { parseScene } from '../scene'

export type EventName = 'message' | 'preview'

interface EventRow {
  arrivedAt: number
  content: null | string
  deliverAt: number
  earlier: number
  messageId: number
  scene: string
  senderId: number
  seq: number
  text: string
}

interface EventsOptions {
  db: Database
  ownerUserId: number
  quietWindowCapMs: number
  quietWindowMs: number
}

const NOTIFICATION_LIMIT = 200

export const cut = (text: string): string => {
  const characters = Array.from(text)
  return characters.length > NOTIFICATION_LIMIT
    ? `${characters.slice(0, NOTIFICATION_LIMIT).join('')}…`
    : text
}

export const createEvents = ({ db, ownerUserId, quietWindowCapMs, quietWindowMs }: EventsOptions) => {
  const heldNotifications = (scene: string, now: number, eventName: EventName): { earlier: number, seq: number }[] => db.query<{ earlier: number, seq: number }, [string, EventName, number]>(
    'SELECT seq, earlier FROM events WHERE scene = ? AND event_name = ? AND notification = 1 AND deliver_at > ? ORDER BY seq ASC',
  ).all(scene, eventName, now)

  const notificationLine = (message: ReceivedMessage, now: number, eventName: EventName = 'message'): string => {
    const held = heldNotifications(message.scene, now, eventName)
    const dropped = held.slice(0, Math.max(0, held.length - 2))
    if (dropped.length > 0) {
      db.query(`DELETE FROM events WHERE seq IN (${dropped.map(() => '?').join(', ')})`)
        .run(...dropped.map(event => event.seq))
      db.query('UPDATE events SET earlier = earlier + ? WHERE seq = ?')
        .run(dropped.reduce((total, event) => total + 1 + event.earlier, 0), held[dropped.length].seq)
    }
    return `[notification] ${renderEventLine({
      ...message,
      text: cut(message.text),
    }, ownerUserId)}`
  }

  const nextDelivery = (scene: string, now: number, eventName: EventName = 'message'): number => {
    const held = db.query<{ firstArrival: null | number }, [string, EventName, number]>(
      'SELECT MIN(arrived_at) AS firstArrival FROM events WHERE scene = ? AND event_name = ? AND deliver_at > ?',
    ).get(scene, eventName, now)
    return Math.min(now + quietWindowMs, (held?.firstArrival ?? now) + quietWindowCapMs)
  }

  const insertEvent = (message: ReceivedMessage, text: string, content: unknown, notification: boolean, now: number, deliveryAt: number, eventName: EventName = 'message'): void => {
    db.query('UPDATE events SET deliver_at = ? WHERE scene = ? AND event_name = ? AND deliver_at > ?')
      .run(deliveryAt, message.scene, eventName, now)
    db.query('INSERT INTO events (event_name, scene, message_id, sender_id, text, content, media_group_id, arrived_at, deliver_at, notification) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        eventName,
        message.scene,
        message.messageId,
        message.senderId,
        text,
        content === undefined
          ? null
          : JSON.stringify(content),
        message.mediaGroupId ?? null,
        now,
        deliveryAt,
        notification ? 1 : 0,
      )
  }

  const mergeAlbum = (message: ReceivedMessage, now: number, eventName: EventName = 'message'): boolean => {
    if (message.mediaGroupId === undefined)
      return false
    const held = db.query<{ content: null | string, earlier: number, seq: number, text: string }, [string, EventName, string, number]>(
      'SELECT seq, content, earlier, text FROM events WHERE scene = ? AND event_name = ? AND media_group_id = ? AND notification = 1 AND deliver_at > ? ORDER BY seq DESC LIMIT 1',
    ).get(message.scene, eventName, message.mediaGroupId, now)
    if (held === null)
      return false
    const earlier = held.content === null
      ? []
      : JSON.parse(held.content) as unknown[]
    const blocks = message.content === undefined
      ? []
      : message.content as unknown[]
    const context = held.text.indexOf('\n')
    const text = `[notification] ${renderEventLine({
      ...message,
      text: cut(message.text),
    }, ownerUserId)}${context === -1
      ? ''
      : held.text.slice(context)}`
    db.query('UPDATE events SET content = ?, earlier = earlier + 1, message_id = ?, sender_id = ?, text = ? WHERE seq = ?')
      .run(JSON.stringify([
        ...earlier,
        ...blocks,
      ]), message.messageId, message.senderId, text, held.seq)
    return true
  }

  const occurrenceOf = (row: EventRow, eventName: EventName): EventOccurrence => {
    const content = row.content === null
      ? undefined
      : JSON.parse(row.content) as unknown
    return {
      _meta: {
        ...(row.senderId === ownerUserId && {
          'ravu/owners': [
            String(row.senderId),
          ],
        }),
        'ravu/people': [
          String(row.senderId),
        ],
        'ravu/scene': row.scene,
      },
      cursor: String(row.seq),
      data: {
        chatId: parseScene(row.scene)?.chatId,
        ...(content !== undefined && { content }),
        messageId: row.messageId,
        senderId: row.senderId,
        text: row.earlier === 0
          ? row.text
          : row.text.replace('[notification]', `[notification] (+${row.earlier} earlier)`),
      },
      eventId: String(row.seq),
      name: eventName,
      timestamp: new Date(row.arrivedAt).toISOString(),
    }
  }

  const checkEvents = (cursor: null | string, eventName: EventName = 'message'): PollResult => {
    if (cursor !== null && !/^\d+$/.test(cursor))
      throw new Error(`ravugram: invalid event cursor '${cursor}'`)
    const after = cursor === null
      ? 0
      : Number.parseInt(cursor, 10)
    if (after > 0)
      db.query('DELETE FROM events WHERE event_name = ? AND seq <= ?').run(eventName, after)
    const now = Date.now()
    const events: EventOccurrence[] = []
    for (const row of db.query<EventRow, [EventName, number]>(
      'SELECT seq, scene, message_id AS messageId, sender_id AS senderId, text, content, arrived_at AS arrivedAt, deliver_at AS deliverAt, earlier FROM events WHERE event_name = ? AND seq > ? ORDER BY seq ASC',
    ).all(eventName, after)) {
      if (row.deliverAt > now)
        break
      events.push(occurrenceOf(row, eventName))
    }
    return {
      cursor: events.at(-1)?.cursor ?? cursor,
      events,
      hasMore: false,
      truncated: false,
    }
  }

  const getLatestDeliveryAt = (scene: string): number | undefined => db.query<{ deliveredAt: null | number }, [string]>(
    'SELECT MAX(deliver_at) AS deliveredAt FROM events WHERE scene = ?',
  ).get(scene)?.deliveredAt ?? undefined

  return {
    checkEvents,
    editNotificationLine: (message: ReceivedMessage): string => `[notification] ${renderEventLine({
      ...message,
      text: cut(message.text),
    }, ownerUserId, '(edit)')}`,
    getLatestDeliveryAt,
    insertEvent,
    mergeAlbum,
    nextDelivery,
    notificationLine,
  }
}

export type Events = ReturnType<typeof createEvents>
