import { sql } from 'drizzle-orm'
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const entries = sqliteTable('entries', {
  at: integer().notNull(),
  causedBy: text('caused_by', { mode: 'json' }).$type<string[]>(),
  data: text({ mode: 'json' }).notNull(),
  id: text().notNull().unique(),
  key: text().unique(),
  kind: text().notNull(),
  seq: integer().primaryKey({ autoIncrement: true }),
  v: integer().notNull(),
}, table => [
  index('entries_kind').on(table.kind, table.seq),
  index('entries_caused').on(table.seq).where(sql`caused_by IS NOT NULL`),
])
