import type { Entry, EntryKind, Journal, NewEntry } from '@ravu/journal'
import type { Promisable } from '@xsai/shared'
import type { LanguageModel, Message, StopCondition, StreamTextOptions, TextEvent, TextEventType, Tool } from '@xsai/text'

import type { AttachmentStore } from '../attachments'
import type { Clock } from '../host/clock'

export interface CreateLoopOptions {
  attachments: AttachmentStore
  clock?: Clock
  contextWindow?: number
  instructions?: string
  journal: Journal
  model: LanguageModel
  plugins?: readonly Plugin[]
  secrets?: readonly string[]
  stopWhen?: StopCondition
  timeZone?: string
  tools?: readonly Tool[]
}

export type Handler<K extends EntryKind | StreamEventKind> = K extends EntryKind
  ? (entry: Entry<K>) => Promisable<void>
  : K extends StreamEventKind
    ? (event: Extract<TextEvent, { type: K }>) => Promisable<void>
    : never

export interface Loop {
  abort: (reason?: unknown) => void
  addPlugin: (plugin: Plugin) => Promise<void>
  idle: () => Promise<void>
  ravu: Ravu
  removePlugin: (plugin: Plugin) => Promise<void>
  start: () => Promise<void>
  stop: () => Promise<void>
  wake: () => void
}

export interface Plugin extends Pick<StreamTextOptions, 'postToolCall' | 'preToolCall'> {
  context?: (messages: readonly Message[]) => Promisable<string | undefined>
  name: string
  /** Runs when the plugin is set up. Return what to run when it is removed or the host stops. */
  setup?: (ravu: Ravu) => Promisable<(() => Promisable<void>) | void>
  tools?: () => Tool[]
}

export interface Ravu {
  commit: (entries: NewEntry[]) => Promise<Entry[]>
  journal: Pick<Journal, 'query'>
  on: <K extends EntryKind | StreamEventKind>(kind: K, handler: Handler<K>) => () => void
}

export type StreamEventKind = Exclude<TextEventType, 'raw'>

export interface TurnEndDetail {
  error?: unknown
  status: TurnEndStatus
}

/** `empty` means there was nothing to answer, and `stopped` that `stopWhen` ended unfinished work. */
export type TurnEndStatus = 'aborted' | 'done' | 'empty' | 'failed' | 'stopped'
