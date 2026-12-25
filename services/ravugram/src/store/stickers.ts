import type { Database } from 'bun:sqlite'

export interface ReceivedSticker {
  emoji: string
  fileId: string
  fileUniqueId: string
  imageFileId: string
  imageMimeType: string
  setName: string
}

export interface StoredSticker extends ReceivedSticker {
  description: string
  id: number
}

const STICKER_LIMIT = 50

const STICKER_COLUMNS = `id, file_id AS fileId, emoji, set_name AS setName, image_file_id AS imageFileId,
  image_mime_type AS imageMimeType, description`

export const createStickers = (db: Database) => {
  const deleteSticker = (scene: string, messageId: number): void => {
    db.query('DELETE FROM stickers WHERE scene = ? AND message_id = ?').run(scene, messageId)
  }

  const getSticker = (id: number): StoredSticker | undefined => db.query<StoredSticker, [number]>(
    `SELECT ${STICKER_COLUMNS} FROM stickers WHERE id = ?`,
  ).get(id) ?? undefined

  const recordSticker = (sticker: ReceivedSticker, { at, messageId, scene }: { at: number, messageId: number, scene: string }): void => {
    db.query(`INSERT INTO stickers (file_unique_id, file_id, emoji, set_name, image_file_id, image_mime_type, scene, message_id, seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (file_unique_id) DO UPDATE SET
        file_id = excluded.file_id, emoji = excluded.emoji, set_name = excluded.set_name,
        image_file_id = excluded.image_file_id, image_mime_type = excluded.image_mime_type,
        scene = excluded.scene, message_id = excluded.message_id, seen_at = excluded.seen_at`)
      .run(sticker.fileUniqueId, sticker.fileId, sticker.emoji, sticker.setName, sticker.imageFileId, sticker.imageMimeType, scene, messageId, at)
  }

  const saveStickerSet = (stickers: readonly ReceivedSticker[]): void => {
    db.transaction(() => {
      for (const sticker of stickers) {
        db.query(`INSERT INTO stickers (file_unique_id, file_id, emoji, set_name, image_file_id, image_mime_type, seen_at)
          VALUES (?, ?, ?, ?, ?, ?, 0)
          ON CONFLICT (file_unique_id) DO UPDATE SET
            file_id = excluded.file_id, emoji = excluded.emoji, set_name = excluded.set_name,
            image_file_id = excluded.image_file_id, image_mime_type = excluded.image_mime_type`)
          .run(sticker.fileUniqueId, sticker.fileId, sticker.emoji, sticker.setName, sticker.imageFileId, sticker.imageMimeType)
      }
    })()
  }

  const listRecentStickers = (): StoredSticker[] => db.query<StoredSticker, [number]>(
    `SELECT ${STICKER_COLUMNS} FROM stickers WHERE message_id IS NOT NULL ORDER BY seen_at DESC, id DESC LIMIT ?`,
  ).all(STICKER_LIMIT)

  const listSavedStickers = (): StoredSticker[] => db.query<StoredSticker, [number]>(
    `SELECT ${STICKER_COLUMNS} FROM stickers WHERE description != '' ORDER BY seen_at DESC, id DESC LIMIT ?`,
  ).all(STICKER_LIMIT)

  const listStickersInSet = (setName: string): StoredSticker[] => db.query<StoredSticker, [string, number]>(
    `SELECT ${STICKER_COLUMNS} FROM stickers WHERE set_name = ? COLLATE NOCASE ORDER BY id ASC LIMIT ?`,
  ).all(setName, STICKER_LIMIT)

  const findStickers = (query: string): StoredSticker[] => db.query<StoredSticker, [string, number]>(
    `SELECT ${STICKER_COLUMNS} FROM stickers
    WHERE instr(lower(emoji || ' ' || set_name || ' ' || description), lower(?)) > 0
    ORDER BY seen_at DESC, id DESC LIMIT ?`,
  ).all(query, STICKER_LIMIT)

  const saveStickerDescription = (id: number, description: string): StoredSticker | undefined => {
    if (getSticker(id) === undefined)
      return undefined
    db.query('UPDATE stickers SET description = ? WHERE id = ?').run(description, id)
    return getSticker(id)
  }

  const listStickerSetNames = (): string[] => db.query<{ setName: string }, []>(
    'SELECT DISTINCT set_name AS setName FROM stickers WHERE set_name != \'\' ORDER BY set_name',
  ).all().map(row => row.setName)

  return {
    deleteSticker,
    findStickers,
    getSticker,
    listRecentStickers,
    listSavedStickers,
    listStickerSetNames,
    listStickersInSet,
    recordSticker,
    saveStickerDescription,
    saveStickerSet,
  }
}

export type Stickers = ReturnType<typeof createStickers>
