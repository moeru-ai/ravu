import type { Clock } from '@ravu/core'

import { cpSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { errorMessageFrom } from '@moeru/std/error'
import { attachmentsDirectory } from '@ravu/core'
import { Database } from 'bun:sqlite'
import { Cron } from 'croner'

const BACKUP_TIME = '0 4 * * *'
const KEEP = 7
const DATE = /^\d{4}-\d{2}-\d{2}$/
const DATABASE_SUFFIXES = ['', '-shm', '-wal']

const dateIn = (at: number, timeZone: string): string => new Intl.DateTimeFormat('en-CA', {
  day: '2-digit',
  month: '2-digit',
  timeZone,
  year: 'numeric',
}).format(at)

const vacuumInto = (path: string, destination: string): void => {
  const database = new Database(path, { readonly: true, strict: true })
  try {
    database.run('VACUUM INTO ?', [destination])
  }
  finally {
    database.close()
  }
}

interface StoredEntry {
  link?: true
  live: string
  name: string
  snapshot?: true
}

const storedEntries = (data: string, workspace: string): StoredEntry[] => [
  {
    link: true,
    live: attachmentsDirectory(data),
    name: 'attachments',
  },
  {
    live: join(data, 'plugins', 'mcp', 'connectors'),
    name: 'plugins/mcp/connectors',
  },
  {
    live: join(data, 'ravugram', 'ravugram.db'),
    name: 'ravugram/ravugram.db',
    snapshot: true,
  },
  {
    live: join(data, 'ravuchat', 'state.db'),
    name: 'ravuchat/state.db',
    snapshot: true,
  },
  {
    live: join(workspace, 'MEMORY.md'),
    name: 'workspace/MEMORY.md',
  },
  {
    live: join(workspace, 'skills'),
    name: 'workspace/skills',
  },
  {
    live: join(workspace, 'wiki'),
    name: 'workspace/wiki',
  },
]

const linkFiles = (from: string, to: string): void => {
  mkdirSync(to, { recursive: true })
  for (const name of readdirSync(from))
    linkSync(join(from, name), join(to, name))
}

const place = (from: string, to: string, link?: true): void => {
  mkdirSync(dirname(to), { recursive: true })
  if (link !== true) {
    cpSync(from, to, { recursive: true })
    return
  }
  linkFiles(from, to)
}

export interface BackupOptions {
  at: number
  data: string
  timeZone: string
  workspace: string
}

export const backup = ({ at, data, timeZone, workspace }: BackupOptions): string => {
  const backups = join(data, 'backups')
  const directory = join(backups, dateIn(at, timeZone))
  if (existsSync(backups)) {
    for (const name of readdirSync(backups))
      rmSync(join(backups, name, 'replaced'), { force: true, recursive: true })
  }
  rmSync(directory, { force: true, recursive: true })
  mkdirSync(directory, { recursive: true })
  vacuumInto(join(data, 'ravu.db'), join(directory, 'ravu.db'))
  for (const entry of storedEntries(data, workspace)) {
    if (!existsSync(entry.live))
      continue
    const to = join(directory, entry.name)
    if (entry.snapshot === true) {
      mkdirSync(dirname(to), { recursive: true })
      vacuumInto(entry.live, to)
    }
    else {
      place(entry.live, to, entry.link)
    }
  }
  const kept = (existsSync(backups)
    ? readdirSync(backups)
    : [])
    .filter(name => DATE.test(name))
    .toSorted((left, right) => left.localeCompare(right))
  for (const name of kept.slice(0, -KEEP))
    rmSync(join(backups, name), { force: true, recursive: true })
  return directory
}

export interface RestoreOptions {
  data: string
  date: string
  workspace: string
}

export const restore = ({ data, date, workspace }: RestoreOptions): string => {
  if (!DATE.test(date))
    throw new Error(`'${date}' is not a backup date. Use the date shown in ${join(data, 'backups')}.`)
  const directory = join(data, 'backups', date)
  const journal = join(directory, 'ravu.db')
  if (!existsSync(journal))
    throw new Error(`There is no backup from ${date} at ${directory}.`)
  const replaced = join(directory, 'replaced')
  const move = (live: string, name: string): void => {
    if (!existsSync(live))
      return
    const target = join(replaced, name)
    rmSync(target, { force: true, recursive: true })
    mkdirSync(dirname(target), { recursive: true })
    try {
      renameSync(live, target)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV')
        throw error
      place(live, target)
      rmSync(live, { force: true, recursive: true })
    }
  }
  for (const entry of [
    {
      live: join(data, 'ravu.db'),
      name: 'ravu.db',
      snapshot: true,
    },
    ...storedEntries(data, workspace),
  ]) {
    for (const suffix of entry.snapshot === true
      ? DATABASE_SUFFIXES
      : [''])
      move(`${entry.live}${suffix}`, `${entry.name}${suffix}`)
  }
  place(journal, join(data, 'ravu.db'))
  for (const entry of storedEntries(data, workspace)) {
    const from = join(directory, entry.name)
    if (existsSync(from))
      place(from, entry.live)
  }
  return directory
}

export interface ScheduleOptions {
  clock: Clock
  data: string
  timeZone: string
  workspace: string
}

export const scheduleBackups = ({ clock, data, timeZone, workspace }: ScheduleOptions): () => void => {
  let handle: unknown
  const schedule = (): void => {
    const now = clock.now()
    const delay = new Cron(BACKUP_TIME, { paused: true, timezone: timeZone }).nextRun(new Date(now))!.getTime() - now
    handle = clock.setTimeout(() => {
      try {
        backup({
          at: clock.now(),
          data,
          timeZone,
          workspace,
        })
      }
      catch (error) {
        console.error(`[ravu] backup failed: ${errorMessageFrom(error) ?? String(error)}`)
      }
      schedule()
    }, delay)
  }
  schedule()
  return () => clock.clearTimeout(handle)
}
