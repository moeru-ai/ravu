import type { Database } from 'bun:sqlite'

import type { Scene } from '../scene'

import { OWN_SENDER_ID } from '../render'
import { parseScene, sceneId } from '../scene'
import { readState, writeState } from './database'

export interface ChatSummary {
  latestMessageId: number
  latestSentAt: number
  latestText: string
  name: string
  scene: string
  unread: number
  unreadSenders: string[]
}

const UNREAD_SENDER_LIMIT = 3

interface ChatsOptions {
  chatIdleCloseMs: number
  db: Database
}

export const createChats = ({ chatIdleCloseMs, db }: ChatsOptions) => {
  const closeIdleScene = (): void => {
    const usedAt = readState(db, 'open_scene_used_at') ?? 0
    if (Date.now() - usedAt >= chatIdleCloseMs)
      db.query('DELETE FROM state WHERE key IN (?, ?)').run('open_scene', 'open_scene_used_at')
  }

  const getOpenScene = (): Scene | undefined => {
    closeIdleScene()
    const value = db.query<{ value: string }, [string]>('SELECT value FROM state WHERE key = ?').get('open_scene')?.value
    return value === undefined
      ? undefined
      : parseScene(value)
  }

  const openChat = (scene: Scene): void => {
    db.query('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run('open_scene', sceneId(scene))
    writeState(db, 'open_scene_used_at', Date.now())
  }

  const markRead = (scene: string): void => {
    const row = db.query<{ seq: null | number }, [string]>('SELECT MAX(seq) AS seq FROM messages WHERE scene = ?').get(scene)
    if (row?.seq == null)
      return
    db.query('INSERT INTO reads (scene, seq) VALUES (?, ?) ON CONFLICT (scene) DO UPDATE SET seq = excluded.seq').run(scene, row.seq)
  }

  const listChats = (): ChatSummary[] => db.query<Omit<ChatSummary, 'unreadSenders'> & { unreadSenders: string }, []>(`
    SELECT
      scene,
      COALESCE((SELECT sender_name FROM messages AS latest WHERE latest.scene = messages.scene AND latest.sender_id != ${OWN_SENDER_ID} ORDER BY seq DESC LIMIT 1), '') AS name,
      COALESCE((SELECT message_id FROM messages AS latest WHERE latest.scene = messages.scene AND latest.sender_id != ${OWN_SENDER_ID} ORDER BY seq DESC LIMIT 1), 0) AS latestMessageId,
      COALESCE((SELECT text FROM messages AS latest WHERE latest.scene = messages.scene AND latest.sender_id != ${OWN_SENDER_ID} ORDER BY seq DESC LIMIT 1), '') AS latestText,
      COALESCE((SELECT sent_at FROM messages AS latest WHERE latest.scene = messages.scene AND latest.sender_id != ${OWN_SENDER_ID} ORDER BY seq DESC LIMIT 1), 0) AS latestSentAt,
      (SELECT json_group_array(sender_name) FROM (
        SELECT sender_name FROM messages AS unseen
          WHERE unseen.scene = messages.scene
            AND unseen.sender_id != ${OWN_SENDER_ID}
            AND unseen.seq > COALESCE((SELECT seq FROM reads WHERE reads.scene = messages.scene), 0)
          GROUP BY sender_id
          ORDER BY MAX(seq) DESC
          LIMIT ${UNREAD_SENDER_LIMIT})) AS unreadSenders,
      (SELECT COUNT(*) FROM messages AS unseen
        WHERE unseen.scene = messages.scene
          AND unseen.sender_id != ${OWN_SENDER_ID}
          AND unseen.seq > COALESCE((SELECT seq FROM reads WHERE reads.scene = messages.scene), 0)) AS unread
    FROM messages
    GROUP BY scene
    ORDER BY MAX(seq) DESC
  `).all().map(chat => ({
    ...chat,
    unreadSenders: JSON.parse(chat.unreadSenders) as string[],
  }))

  const hasMessage = (scene: string, messageId: number): boolean => db.query<{ found: number }, [string, number]>(
    'SELECT EXISTS(SELECT 1 FROM messages WHERE scene = ? AND message_id = ?) AS found',
  ).get(scene, messageId)?.found === 1

  const findScene = (chatId: number, messageId: number): Scene | undefined => {
    const row = db.query<{ scene: string }, [string, string, number]>(
      'SELECT scene FROM messages WHERE (scene = ? OR scene LIKE ?) AND message_id = ? LIMIT 1',
    ).get(String(chatId), `${chatId}:%`, messageId)
    return row === null
      ? undefined
      : parseScene(row.scene)
  }

  const getRecordStart = (scene: string): number | undefined => db.query<{ messageId: number }, [string]>(
    'SELECT message_id AS messageId FROM messages WHERE scene = ? ORDER BY seq ASC LIMIT 1',
  ).get(scene)?.messageId

  return {
    findScene,
    getOpenScene,
    getRecordStart,
    hasMessage,
    listChats,
    markRead,
    openChat,
  }
}

export type Chats = ReturnType<typeof createChats>
