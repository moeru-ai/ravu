import type { Message } from '@xsai/text'

export type Entry<K extends EntryKind = EntryKind> = {
  [P in K]: EntryBase & { data: EntryMap[P], kind: P }
}[K]

export interface EntryBase {
  at: number
  causedBy?: string[]
  id: string
  /** Unique. An entry that repeats a key is skipped, which gives exactly-once delivery. */
  key?: string
  seq: number
  v: number
}

export type EntryKind = keyof EntryMap

/** Extend this through `declare module` to store more kinds. */
export interface EntryMap {
  message: Message
}

export interface EntryQuery<K extends EntryKind = EntryKind> {
  afterSeq?: number
  beforeSeq?: number
  hasCause?: true
  ids?: readonly string[]
  kinds?: readonly K[]
  limit?: number
  /** @default `'asc'` */
  order?: 'asc' | 'desc'
}

export interface Journal {
  close: () => Promise<void>
  /** Atomic, and durable when it resolves. Returns the entries it stored, without any it skipped. */
  commit: (entries: readonly NewEntry[]) => Promise<Entry[]>
  /** Replaces one entry's data and keeps its envelope, for Erase. */
  erase: (id: string, data: unknown) => Promise<void>
  query: <K extends EntryKind = EntryKind>(query?: EntryQuery<K>) => Promise<Entry<K>[]>
}

export type NewEntry<K extends EntryKind = EntryKind> = {
  [P in K]: Pick<EntryBase, 'causedBy' | 'key'> & { data: EntryMap[P], id?: string, kind: P }
}[K]

/** Pure functions, where the function at index `n` turns version `n + 1` of a kind's data into the next. */
export type Upgrades = Partial<Record<EntryKind, readonly ((data: unknown) => unknown)[]>>
