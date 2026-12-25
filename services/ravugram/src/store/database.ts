import type { Database } from 'bun:sqlite'

import { Database as Sqlite } from 'bun:sqlite'

import { searchText } from '../search-text'

const schema = `
  CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    scene TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    sender_name TEXT NOT NULL,
    text TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    arrived_at INTEGER NOT NULL,
    reply_to_id INTEGER,
    edited INTEGER NOT NULL DEFAULT 0
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS message_search USING fts5(tokens, tokenize = 'ascii');
  CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_name TEXT NOT NULL DEFAULT 'message',
    scene TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    content TEXT,
    media_group_id TEXT,
    arrived_at INTEGER NOT NULL,
    deliver_at INTEGER NOT NULL,
    notification INTEGER NOT NULL DEFAULT 0,
    earlier INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS media (
    scene TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    mime_type TEXT NOT NULL,
    name TEXT NOT NULL,
    file_id TEXT NOT NULL,
    low_file_id TEXT NOT NULL,
    PRIMARY KEY (scene, message_id)
  );
  CREATE TABLE IF NOT EXISTS stickers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_unique_id TEXT NOT NULL UNIQUE,
    file_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    set_name TEXT NOT NULL,
    image_file_id TEXT NOT NULL,
    image_mime_type TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    scene TEXT,
    message_id INTEGER,
    seen_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reactions (
    scene TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    reactor_id INTEGER NOT NULL,
    reactor_name TEXT NOT NULL,
    reaction TEXT NOT NULL,
    PRIMARY KEY (scene, message_id, reactor_id, reaction)
  );
  CREATE TABLE IF NOT EXISTS polls (
    poll_id TEXT PRIMARY KEY,
    scene TEXT NOT NULL,
    message_id INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reads (
    scene TEXT PRIMARY KEY,
    seq INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS muted (
    user_id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS followed (
    user_id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS blocked (
    user_id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_scene_seq ON messages(scene, seq);
  CREATE INDEX IF NOT EXISTS messages_scene_message ON messages(scene, message_id);
  CREATE INDEX IF NOT EXISTS messages_sender_seq ON messages(sender_id, seq);
  CREATE INDEX IF NOT EXISTS events_scene_deliver ON events(scene, deliver_at);
`

export const openStoreDatabase = (databasePath: string): Database => {
  const db = new Sqlite(databasePath)
  db.run('PRAGMA busy_timeout = 5000')
  db.run('PRAGMA journal_mode = WAL')
  db.run(schema)
  return db
}

export const readState = (db: Database, key: string): number | undefined => {
  const row = db.query<{ value: string }, [string]>('SELECT value FROM state WHERE key = ?').get(key)
  return row === null
    ? undefined
    : Number.parseInt(row.value, 10)
}

export const writeState = (db: Database, key: string, value: number): void => {
  db.query('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, String(value))
}

export const indexMessage = (db: Database, seq: number, text: string): void => {
  db.query('DELETE FROM message_search WHERE rowid = ?').run(seq)
  db.query('INSERT INTO message_search (rowid, tokens) VALUES (?, ?)').run(seq, searchText(text))
}
