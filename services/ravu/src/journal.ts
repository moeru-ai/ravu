import type { Entry, Journal } from '@ravu/journal'

import type { RavuHome } from './config'
import type { OwnerOptions } from './setup'

import process from 'node:process'

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'

import { readConfigFileIfValid } from './config'
import { runningPid } from './service'
import { emit, writeError, writeLine } from './setup'

export const openJournal = (home: RavuHome): Journal | undefined => {
  const path = join(home.data, 'ravu.db')
  return existsSync(path)
    ? createSqliteJournal({
        path,
        readonly: true,
      })
    : undefined
}

export interface JournalFilters {
  all?: boolean
  follow?: boolean
  person?: string
  scene?: string
  since?: string
  until?: string
}

interface JournalOptions {
  all: boolean
  follow: boolean
  person?: string
  scene?: string
  since?: number
  until?: number
}

const at = (flag: string, value: string | undefined): number | undefined => {
  if (value === undefined)
    return undefined
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed))
    throw new TypeError(`${flag} needs a date or time, not '${value}'.`)
  return parsed
}

const flatten = (value: string): string => value.replace(/\s+/g, ' ').trim()

const sceneOf = (entry: Entry): string => entry.kind === 'event'
  ? entry.data.scene ?? entry.data.capability ?? '—'
  : '—'

const partsOf = (entry: Entry<'message'>) => typeof entry.data.content === 'string'
  ? []
  : entry.data.content

const resultsOf = (entry: Entry<'message'>): boolean => entry.data.role === 'user'
  && partsOf(entry).some(part => part.type === 'tool-result')

const whoOf = (entry: Entry): string => {
  if (entry.kind === 'event')
    return entry.data.people?.join(', ') ?? '—'
  if (entry.kind !== 'message')
    return 'system'
  if (entry.data.role === 'assistant')
    return 'her'
  return resultsOf(entry)
    ? 'tool'
    : 'system'
}

const visible = (entry: Entry, options: JournalOptions): boolean => {
  if (!options.all && entry.kind === 'step')
    return false
  if (options.since !== undefined && entry.at < options.since)
    return false
  if (options.until !== undefined && entry.at > options.until)
    return false
  if (options.scene !== undefined && (entry.kind !== 'event' || entry.data.scene !== options.scene))
    return false
  if (options.person !== undefined && (entry.kind !== 'event' || entry.data.people?.includes(options.person) !== true))
    return false
  return true
}

const timeOf = (timeZone: string | undefined): ((at: number) => string) => {
  const format = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: '2-digit',
    second: '2-digit',
    timeZone,
    year: 'numeric',
  })
  return (at) => {
    const fields = Object.fromEntries(format.formatToParts(new Date(at))
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, part.value]))
    return `${fields.year}-${fields.month}-${fields.day} ${fields.hour}:${fields.minute}:${fields.second}`
  }
}

const resultText = (part: { output: readonly { text?: string, type: string }[] | string }): string => typeof part.output === 'string'
  ? part.output
  : part.output.flatMap(inner => inner.type === 'text' && inner.text !== undefined
      ? [inner.text]
      : []).join(' ')

interface Line {
  content: string
  who: string
}

const messageLines = (entry: Entry<'message'>, names: Map<string, string>): Line[] => {
  const content = entry.data.content
  if (typeof content === 'string') {
    return [
      {
        content,
        who: whoOf(entry),
      },
    ]
  }
  const lines: Line[] = []
  for (const part of content) {
    if (part.type === 'text') {
      lines.push({
        content: part.text,
        who: whoOf(entry),
      })
    }
    else if (part.type === 'tool-call') {
      names.set(part.callId, part.name)
      lines.push({ content: `${part.name}(${part.arguments})`, who: 'her' })
    }
    else if (part.type === 'tool-result') {
      const name = names.get(part.callId)
      const label = name === undefined
        ? 'result'
        : `${name} result`
      lines.push({ content: `${label}: ${resultText(part)}`, who: 'tool' })
    }
    else if (part.type === 'reasoning') {
      lines.push({
        content: part.content.map(inner => inner.text).join(' '),
        who: 'her',
      })
    }
    else if (part.type === 'refusal') {
      lines.push({ content: part.refusal, who: 'her' })
    }
  }
  return lines
}

const turnContent = (entry: Entry<'turn'>): string => {
  if (entry.data.phase === 'start')
    return 'turn started'
  const error = entry.data.error === undefined
    ? ''
    : `: ${entry.data.error}`
  return `turn ${entry.data.status}${error}`
}

const stepContent = (entry: Entry<'step'>): string => {
  const reason = entry.data.reason === undefined
    ? ''
    : ` (${entry.data.reason})`
  return `step ${entry.data.status}${reason}`
}

const deferContent = (entry: Entry<'defer'>): string => `deferred to ${entry.data.until}: ${entry.data.reason}`

const wakeContent = (entry: Entry<'wake'>): string => {
  if (entry.data.phase === 'fired')
    return `Wake ${entry.data.id} fired`
  if (entry.data.phase === 'cancelled')
    return `Wake ${entry.data.id} cancelled`
  return `Wake ${entry.data.id} set`
}

const contentOf = (entry: Entry): string | undefined => {
  if (entry.kind === 'turn')
    return turnContent(entry)
  if (entry.kind === 'step')
    return stepContent(entry)
  if (entry.kind === 'compaction')
    return `compacted through entry ${entry.data.firstKeptSeq}`
  if (entry.kind === 'defer')
    return deferContent(entry)
  if (entry.kind === 'erase')
    return `erased ${entry.data.target}`
  if (entry.kind === 'wake')
    return wakeContent(entry)
  return undefined
}

const linesOf = (entries: readonly Entry[], options: JournalOptions, time: (at: number) => string, names = new Map<string, string>()): string[] => {
  const lines: string[] = []
  for (const entry of entries) {
    if (!visible(entry, options))
      continue
    const parts: Line[] = entry.kind === 'event'
      ? [
          {
            content: entry.data.text,
            who: whoOf(entry),
          },
        ]
      : entry.kind === 'message'
        ? messageLines(entry, names)
        : [
            { content: contentOf(entry) ?? JSON.stringify(entry.data), who: 'system' },
          ]
    for (const part of parts) {
      const stamp = time(entry.at)
      lines.push(`${stamp} · ${sceneOf(entry)} · ${part.who} · ${flatten(part.content)}`)
    }
  }
  return lines
}

const followJournal = async (
  journal: Journal,
  options: JournalOptions,
  time: (at: number) => string,
  names: Map<string, string>,
  last: number,
  follow: { pollMs?: number, signal?: AbortSignal },
  write: (line: string) => void,
): Promise<void> => {
  const pollMs = follow.pollMs ?? 100
  while (follow.signal?.aborted !== true) {
    await Bun.sleep(pollMs)
    const added = await journal.query({ afterSeq: last })
    for (const entry of added) {
      last = entry.seq
      if (!visible(entry, options))
        continue
      for (const line of linesOf([entry], options, time, names))
        write(line)
    }
  }
}

const page = async (text: string, options: OwnerOptions): Promise<void> => {
  const stdout = options.stdout ?? process.stdout
  const tty = options.tty ?? (process.stdin.isTTY === true && process.stdout.isTTY === true)
  if (!tty) {
    stdout.write(text)
    return
  }
  const configuredPager = process.env.PAGER
  const pager = configuredPager === undefined || configuredPager === ''
    ? 'less -R'
    : configuredPager
  const child = Bun.spawn(['sh', '-c', pager], {
    stderr: 'inherit',
    stdin: 'pipe',
    stdout: 'inherit',
  })
  await child.stdin.write(text)
  await child.stdin.end()
  await child.exited
}

export const journalCommand = async (home: RavuHome, filters: JournalFilters = {}, options: OwnerOptions = {}): Promise<void> => {
  const settings: JournalOptions = {
    all: filters.all === true,
    follow: filters.follow === true,
    person: filters.person,
    scene: filters.scene,
    since: at('--since', filters.since),
    until: at('--until', filters.until),
  }
  const running = runningPid(home.data)
  writeError(options, running === undefined
    ? 'She is not running.'
    : 'She is running.')
  const journal = openJournal(home)
  if (journal === undefined) {
    if (settings.follow)
      return
    emit(options, '')
    return
  }
  try {
    const configPath = join(home.config, 'config.toml')
    const config = readConfigFileIfValid(configPath)
    const time = timeOf(existsSync(configPath)
      ? config?.timeZone
      : undefined)
    const entries = await journal.query()
    const names = new Map<string, string>()
    const lines = linesOf(entries, settings, time, names)
    if (settings.follow) {
      for (const line of lines)
        writeLine(options, line)
      await followJournal(journal, settings, time, names, entries.at(-1)?.seq ?? 0, options.follow ?? { signal: undefined }, line => writeLine(options, line))
      return
    }
    if (lines.length === 0)
      return
    await page(`${lines.join('\n')}\n`, options)
  }
  finally {
    await journal.close()
  }
}
