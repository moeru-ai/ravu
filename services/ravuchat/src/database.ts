import type { Database } from 'bun:sqlite'

import { Database as Sqlite } from 'bun:sqlite'

const schema = `
  CREATE TABLE IF NOT EXISTS state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    expires_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS state_list (
    key TEXT NOT NULL,
    position INTEGER NOT NULL,
    value TEXT NOT NULL,
    expires_at INTEGER,
    PRIMARY KEY (key, position)
  );
  CREATE TABLE IF NOT EXISTS locks (
    thread_id TEXT PRIMARY KEY,
    token TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS subscriptions (
    thread_id TEXT PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS queues (
    thread_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (thread_id, position)
  );
  CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL,
    scene TEXT NOT NULL,
    message_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    text TEXT NOT NULL,
    content TEXT,
    sent_at INTEGER NOT NULL,
    UNIQUE (platform, message_id)
  );
  CREATE TABLE IF NOT EXISTS seen (
    scene TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    sent_at INTEGER NOT NULL
  );
`

export const openDatabase = (path: string): Database => {
  const db = new Sqlite(path)
  db.run('PRAGMA busy_timeout = 5000')
  db.run('PRAGMA journal_mode = WAL')
  db.run(schema)
  return db
}
