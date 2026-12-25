import type { Database } from 'bun:sqlite'

import type { RenderedMessage } from '../render'
import type { Scene } from '../scene'
import type { Chats } from './chats'
import type { EventName, Events } from './events'
import type { Reactions } from './reactions'
import type { ReceivedSticker, Stickers } from './stickers'

import { OWN_SENDER_ID, renderEventLine, renderViewLine } from '../render'
import { chatScene, sceneId } from '../scene'
import { indexMessage, writeState } from './database'
import { cut } from './events'

export interface MessageRow {
  edited: number
  messageId: number
  scene: string
  senderId: number
  senderName: string
  sentAt: number
  text: string
}

export interface ReceivedMessage {
  content?: unknown
  media?: StoredMedia
  mediaGroupId?: string
  messageId: number
  replyToId?: number
  scene: string
  senderId: number
  senderName: string
  sentAt: number
  sticker?: ReceivedSticker
  text: string
}

export interface StoredMedia {
  fileId: string
  lowFileId: string
  mimeType: string
  name: string
}

export interface StoredMessage {
  mediaGroupId?: string
  messageId: number
  scene: string
  senderId: number
  senderName: string
  sentAt: number
  text: string
}

interface MessagesOptions {
  chats: Chats
  db: Database
  events: Events
  ownerUserId: number
  reactions: Reactions
  stickers: Stickers
}

interface RecordOptions {
  eventName?: EventName
  push: boolean
  quiet: boolean
}

export const RECENT_MESSAGES = 50

const GROUP_CONTEXT_LIMIT = 20

export const MESSAGE_COLUMNS = `m.scene, m.message_id AS messageId, m.sender_id AS senderId,
  m.sender_name AS senderName, m.sent_at AS sentAt, m.text, m.edited`

export const toRendered = ({ edited, ...message }: MessageRow): RenderedMessage => ({ ...message, edited: edited === 1 })

const saveMedia = (db: Database, message: ReceivedMessage): void => {
  if (message.media === undefined)
    return
  db.query('INSERT INTO media (scene, message_id, mime_type, name, file_id, low_file_id) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (scene, message_id) DO UPDATE SET mime_type = excluded.mime_type, name = excluded.name, file_id = excluded.file_id, low_file_id = excluded.low_file_id')
    .run(message.scene, message.messageId, message.media.mimeType, message.media.name, message.media.fileId, message.media.lowFileId)
}

export const createMessages = ({ chats, db, events, ownerUserId, reactions, stickers }: MessagesOptions) => {
  const senderName = (senderId: number): string => db.query<{ senderName: string }, [number]>(
    'SELECT sender_name AS senderName FROM messages WHERE sender_id = ? ORDER BY seq DESC LIMIT 1',
  ).get(senderId)?.senderName ?? ''

  const getMedia = (scene: string, messageId: number): StoredMedia | undefined => {
    const row = db.query<StoredMedia, [string, number]>(
      'SELECT file_id AS fileId, low_file_id AS lowFileId, mime_type AS mimeType, name FROM media WHERE scene = ? AND message_id = ?',
    ).get(scene, messageId)
    return row ?? undefined
  }

  const unreadBefore = (scene: string, seq: number): string[] => {
    const unread = db.query<MessageRow, [string, number, string]>(`
      SELECT ${MESSAGE_COLUMNS} FROM messages AS m
      WHERE m.scene = ? AND m.seq < ? AND m.seq > COALESCE((SELECT seq FROM reads WHERE reads.scene = ?), 0)
      ORDER BY m.seq ASC
    `).all(scene, seq, scene).map(toRendered)
    if (unread.length === 0)
      return []
    const shown = unread.slice(-GROUP_CONTEXT_LIMIT)
    return [
      unread.length > shown.length
        ? `Unread before it (the latest ${shown.length} of ${unread.length}; open the chat for the rest):`
        : 'Unread before it:',
      ...shown.map(earlier => renderViewLine({
        ...earlier,
        text: cut(earlier.text),
      }, ownerUserId)),
    ]
  }

  const recordMessage = (message: ReceivedMessage, { eventName = 'message', push, quiet }: RecordOptions, nextUpdateId: number): void => {
    db.transaction(() => {
      const now = Date.now()
      const { lastInsertRowid } = db.query('INSERT INTO messages (scene, message_id, sender_id, sender_name, text, sent_at, arrived_at, reply_to_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(message.scene, message.messageId, message.senderId, message.senderName, message.text, message.sentAt, now, message.replyToId ?? null)
      const seq = Number.parseInt(String(lastInsertRowid), 10)
      indexMessage(db, seq, message.text)
      const open = chats.getOpenScene()
      const isOpen = open !== undefined && sceneId(open) === message.scene
      const groupPing = quiet && push && eventName === 'message'
      if (!quiet || push) {
        const context = groupPing
          ? unreadBefore(message.scene, seq)
          : []
        if (isOpen) {
          events.insertEvent(message, [
            renderEventLine(message, ownerUserId),
            ...context,
          ].join('\n'), message.content, false, now, now, eventName)
        }
        else if (!events.mergeAlbum(message, now, eventName)) {
          events.insertEvent(message, [
            events.notificationLine(message, now, eventName),
            ...context,
          ].join('\n'), message.content, true, now, events.nextDelivery(message.scene, now, eventName), eventName)
        }
      }
      if (groupPing)
        chats.markRead(message.scene)
      saveMedia(db, message)
      if (message.sticker !== undefined)
        stickers.recordSticker(message.sticker, { at: now, messageId: message.messageId, scene: message.scene })
      if (isOpen && !quiet)
        chats.markRead(message.scene)
      writeState(db, 'update_id', nextUpdateId)
    })()
  }

  const recordEdit = (message: StoredMessage, { eventName = 'message', push, quiet }: RecordOptions, nextUpdateId: number): void => {
    db.transaction(() => {
      const now = Date.now()
      const row = db.query<{ seq: number, text: string }, [string, number]>(
        'SELECT seq, text FROM messages WHERE scene = ? AND message_id = ?',
      ).get(message.scene, message.messageId)
      if (row === null) {
        writeState(db, 'update_id', nextUpdateId)
        return
      }
      db.query('UPDATE messages SET text = ?, edited = 1 WHERE seq = ?').run(message.text, row.seq)
      indexMessage(db, row.seq, `${row.text}\n${message.text}`)
      const open = chats.getOpenScene()
      if (!quiet || push) {
        if (open !== undefined && sceneId(open) === message.scene)
          events.insertEvent(message, renderEventLine(message, ownerUserId, '(edit)'), undefined, false, now, now, eventName)
        else
          events.insertEvent(message, events.editNotificationLine(message), undefined, true, now, events.nextDelivery(message.scene, now, eventName), eventName)
      }
      writeState(db, 'update_id', nextUpdateId)
    })()
  }

  const recordTap = (tap: StoredMessage, { push, quiet }: RecordOptions, nextUpdateId: number): void => {
    db.transaction(() => {
      const now = Date.now()
      if (!quiet || push) {
        const open = chats.getOpenScene()
        if (open !== undefined && sceneId(open) === tap.scene)
          events.insertEvent(tap, renderEventLine(tap, ownerUserId), undefined, false, now, now)
        else
          events.insertEvent(tap, events.notificationLine(tap, now), undefined, true, now, events.nextDelivery(tap.scene, now))
      }
      writeState(db, 'update_id', nextUpdateId)
    })()
  }

  const recordSent = ({ messageId, scene, sentAt, text }: Pick<ReceivedMessage, 'messageId' | 'scene' | 'sentAt' | 'text'>): void => {
    const { lastInsertRowid } = db.query('INSERT INTO messages (scene, message_id, sender_id, sender_name, text, sent_at, arrived_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(scene, messageId, OWN_SENDER_ID, '', text, sentAt, Date.now())
    indexMessage(db, Number.parseInt(String(lastInsertRowid), 10), text)
  }

  const editMessage = (scene: string, messageId: number, text: string, senderId: null | number = null): void => {
    const row = db.query<{ seq: number, text: string }, [string, number, null | number, null | number]>(
      'SELECT seq, text FROM messages WHERE scene = ? AND message_id = ? AND (? IS NULL OR sender_id = ?)',
    ).get(scene, messageId, senderId, senderId)
    if (row === null)
      return
    db.query('UPDATE messages SET text = ?, edited = 1 WHERE seq = ?').run(text, row.seq)
    indexMessage(db, row.seq, `${row.text}\n${text}`)
  }

  const editSent = ({ messageId, scene, text }: Pick<StoredMessage, 'messageId' | 'scene' | 'text'>): void => {
    editMessage(scene, messageId, text, OWN_SENDER_ID)
  }

  const recordPoll = (pollId: string, scene: string, messageId: number): void => {
    db.query('INSERT OR REPLACE INTO polls (poll_id, scene, message_id) VALUES (?, ?, ?)').run(pollId, scene, messageId)
  }

  const updatePoll = (pollId: string, text: string): void => {
    const row = db.query<{ seq: number }, [string]>(
      'SELECT m.seq FROM polls AS p JOIN messages AS m ON m.scene = p.scene AND m.message_id = p.message_id WHERE p.poll_id = ?',
    ).get(pollId)
    if (row === null)
      return
    db.query('UPDATE messages SET text = ? WHERE seq = ?').run(text, row.seq)
    indexMessage(db, row.seq, text)
  }

  const deleteSent = ({ messageId, scene }: Pick<StoredMessage, 'messageId' | 'scene'>): void => {
    db.query('DELETE FROM message_search WHERE rowid IN (SELECT seq FROM messages WHERE scene = ? AND message_id = ? AND sender_id = ?)')
      .run(scene, messageId, OWN_SENDER_ID)
    db.query('DELETE FROM messages WHERE scene = ? AND message_id = ? AND sender_id = ?')
      .run(scene, messageId, OWN_SENDER_ID)
  }

  const eraseMessage = (target: Scene, messageId: number): void => {
    const scene = sceneId(target)
    db.transaction(() => {
      db.query('DELETE FROM message_search WHERE rowid IN (SELECT seq FROM messages WHERE scene = ? AND message_id = ?)').run(scene, messageId)
      db.query('DELETE FROM messages WHERE scene = ? AND message_id = ?').run(scene, messageId)
      db.query('DELETE FROM events WHERE scene = ? AND message_id = ?').run(scene, messageId)
      db.query('DELETE FROM media WHERE scene = ? AND message_id = ?').run(scene, messageId)
      reactions.eraseReactions(chatScene(target), messageId)
      stickers.deleteSticker(scene, messageId)
    })()
  }

  const listRecentMessages = (scene: string): RenderedMessage[] => db.query<MessageRow, [string, number]>(`
    SELECT ${MESSAGE_COLUMNS} FROM messages AS m WHERE m.scene = ? ORDER BY m.seq DESC LIMIT ?
  `).all(scene, RECENT_MESSAGES).reverse().map(toRendered)

  const listMessagesEndingAt = (scene: string, messageId: number, limit: number): RenderedMessage[] => db.query<MessageRow, [string, string, number, number]>(`
    SELECT ${MESSAGE_COLUMNS} FROM messages AS m
    WHERE m.scene = ? AND m.seq <= (SELECT seq FROM messages WHERE scene = ? AND message_id = ?)
    ORDER BY m.seq DESC LIMIT ?
  `).all(scene, scene, messageId, limit).reverse().map(toRendered)

  const listMessagesBefore = (scene: string, messageId: number, limit: number): RenderedMessage[] => db.query<MessageRow, [string, string, number, number]>(`
    SELECT ${MESSAGE_COLUMNS} FROM messages AS m
    WHERE m.scene = ? AND m.seq < (SELECT seq FROM messages WHERE scene = ? AND message_id = ?)
    ORDER BY m.seq DESC LIMIT ?
  `).all(scene, scene, messageId, limit).reverse().map(toRendered)

  const listMessagesAfter = (scene: string, messageId: number, limit: number): RenderedMessage[] => db.query<MessageRow, [string, string, number, number]>(`
    SELECT ${MESSAGE_COLUMNS} FROM messages AS m
    WHERE m.scene = ? AND m.seq > (SELECT seq FROM messages WHERE scene = ? AND message_id = ?)
    ORDER BY m.seq ASC LIMIT ?
  `).all(scene, scene, messageId, limit).map(toRendered)

  return {
    deleteSent,
    editSent,
    eraseMessage,
    getMedia,
    listMessagesAfter,
    listMessagesBefore,
    listMessagesEndingAt,
    listRecentMessages,
    recordEdit,
    recordMessage,
    recordPoll,
    recordSent,
    recordTap,
    senderName,
    updatePoll,
  }
}

export type Messages = ReturnType<typeof createMessages>
