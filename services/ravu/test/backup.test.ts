import process from 'node:process'

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { Database } from 'bun:sqlite'
import { expect, it, vi } from 'vitest'

import { backup, restore, scheduleBackups } from '../src/service/backup'
import { runningPid } from '../src/service/pid'
import { makeHome, removeHome, runRavu, startRavu, writeCharacter, writeConfig } from './helpers'

const manualClock = (start: number) => {
  let current = start
  let nextHandle = 0
  const timers = new Map<number, { at: number, run: () => void }>()
  return {
    advance: (delayMs: number): void => {
      const target = current + delayMs
      while (true) {
        const due = [
          ...timers.entries(),
        ]
          .filter(([, timer]) => timer.at <= target)
          .toSorted((left, right) => left[1].at - right[1].at)
        const first = due.at(0)
        if (first === undefined)
          break
        timers.delete(first[0])
        current = first[1].at
        first[1].run()
      }
      current = target
    },
    clock: {
      clearTimeout: (handle: unknown) => {
        timers.delete(handle as number)
      },
      now: () => current,
      setTimeout: (run: () => void, delayMs: number) => {
        const handle = nextHandle
        nextHandle += 1
        timers.set(handle, { at: current + delayMs, run })
        return handle
      },
    },
  }
}

const dataDirectory = (): string => mkdtempSync(join(tmpdir(), 'ravu-backup-'))

const HASH = 'a'.repeat(64)

const write = (path: string, contents: string): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, contents)
}

const writeRavugramDatabase = (path: string): Database => {
  mkdirSync(dirname(path), { recursive: true })
  const database = new Database(path)
  database.run('PRAGMA journal_mode = WAL')
  database.run('CREATE TABLE messages (id INTEGER PRIMARY KEY, text TEXT)')
  database.run('INSERT INTO messages (text) VALUES (?)', ['the telegram world'])
  return database
}

const writeJournal = async (data: string, text: string): Promise<void> => {
  const journal = createSqliteJournal({
    path: join(data, 'ravu.db'),
  })
  await journal.commit([
    {
      data: { content: text, role: 'user' },
      kind: 'message',
    },
  ])
  await journal.close()
}

const journalTexts = async (path: string): Promise<string[]> => {
  const journal = createSqliteJournal({ path })
  const entries = await journal.query({
    kinds: ['message'],
  })
  await journal.close()
  return entries
    .map(entry => entry.data.content)
    .filter((content): content is string => typeof content === 'string')
}

it('backs up at 04:00 in her time zone, with a Journal the backup can be read from', async () => {
  const data = dataDirectory()
  const clock = manualClock(Date.parse('2026-11-21T03:00:00Z'))
  try {
    await writeJournal(data, 'before the backup')
    const stop = scheduleBackups({
      clock: clock.clock,
      data,
      timeZone: 'UTC',
      workspace: join(data, 'workspace'),
    })

    clock.advance(59 * 60 * 1000)
    expect(existsSync(join(data, 'backups', '2026-11-21'))).toBe(false)

    clock.advance(60 * 1000)

    expect(await journalTexts(join(data, 'backups', '2026-11-21', 'ravu.db'))).toEqual(['before the backup'])
    stop()
  }
  finally {
    rmSync(data, { force: true, recursive: true })
  }
})

it('keeps her notes, her Skills, the Capability store and hard-linked attachments', async () => {
  const data = dataDirectory()
  const workspace = join(data, 'workspace')
  try {
    await writeJournal(data, 'the entry')
    write(join(data, 'attachments', `${HASH}.png`), 'image')
    write(join(data, 'attachments', `${HASH}.jpg`), 'other image')
    const ravugram = writeRavugramDatabase(join(data, 'ravugram', 'ravugram.db'))
    const ravuchat = writeRavugramDatabase(join(data, 'ravuchat', 'state.db'))
    write(join(data, 'plugins', 'mcp', 'connectors', 'bot.json'), 'the login')
    chmodSync(join(data, 'plugins', 'mcp', 'connectors', 'bot.json'), 0o600)
    write(join(workspace, 'MEMORY.md'), 'her notes')
    write(join(workspace, 'skills', 'demo', 'SKILL.md'), 'a skill')
    write(join(workspace, 'wiki', 'subject.md'), 'a page')
    write(join(data, 'memory.db'), 'a search index')
    write(join(data, 'runtime', 'ravu.pid'), '1')
    write(join(data, 'plugins', 'dist', 'index.json'), '{}')

    try {
      backup({
        at: Date.parse('2026-11-21T04:00:00Z'),
        data,
        timeZone: 'UTC',
        workspace,
      })
    }
    finally {
      ravugram.close()
      ravuchat.close()
    }

    const directory = join(data, 'backups', '2026-11-21')
    expect(await journalTexts(join(directory, 'ravu.db'))).toEqual(['the entry'])
    expect(statSync(join(directory, 'attachments', `${HASH}.png`)).ino)
      .toBe(statSync(join(data, 'attachments', `${HASH}.png`)).ino)
    const snapshot = new Database(join(directory, 'ravugram', 'ravugram.db'), { readonly: true })
    expect(snapshot.query('SELECT text FROM messages').get()).toEqual({ text: 'the telegram world' })
    snapshot.close()
    const chatState = new Database(join(directory, 'ravuchat', 'state.db'), { readonly: true })
    expect(chatState.query('SELECT text FROM messages').get()).toEqual({ text: 'the telegram world' })
    chatState.close()
    const connector = join(directory, 'plugins', 'mcp', 'connectors', 'bot.json')
    expect(readFileSync(connector, 'utf8')).toBe('the login')
    expect(statSync(connector).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(directory, 'workspace', 'MEMORY.md'), 'utf8')).toBe('her notes')
    expect(readFileSync(join(directory, 'workspace', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('a skill')
    expect(readFileSync(join(directory, 'workspace', 'wiki', 'subject.md'), 'utf8')).toBe('a page')
    expect(existsSync(join(directory, 'memory.db'))).toBe(false)
    expect(existsSync(join(directory, 'runtime'))).toBe(false)
    expect(existsSync(join(directory, 'plugins', 'dist'))).toBe(false)
  }
  finally {
    rmSync(data, { force: true, recursive: true })
  }
})

it('keeps the last 7 backups', async () => {
  const data = dataDirectory()
  const clock = manualClock(Date.parse('2026-11-21T03:00:00Z'))
  try {
    await writeJournal(data, 'the entry')
    const stop = scheduleBackups({
      clock: clock.clock,
      data,
      timeZone: 'UTC',
      workspace: join(data, 'workspace'),
    })

    for (let day = 0; day < 8; day += 1)
      clock.advance(24 * 60 * 60 * 1000)

    expect(existsSync(join(data, 'backups', '2026-11-28', 'ravu.db'))).toBe(true)
    const kept = readdirSync(join(data, 'backups')).toSorted((left, right) => left.localeCompare(right))
    expect(kept).toEqual([
      '2026-11-22',
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
    ])
    stop()
  }
  finally {
    rmSync(data, { force: true, recursive: true })
  }
})

it('logs a failing backup and tries again the next day', async () => {
  const data = dataDirectory()
  const clock = manualClock(Date.parse('2026-11-21T03:00:00Z'))
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    writeFileSync(join(data, 'backups'), 'not a directory')
    const stop = scheduleBackups({
      clock: clock.clock,
      data,
      timeZone: 'UTC',
      workspace: join(data, 'workspace'),
    })

    clock.advance(24 * 60 * 60 * 1000)
    clock.advance(24 * 60 * 60 * 1000)

    expect(logged).toHaveBeenCalledTimes(2)
    stop()
  }
  finally {
    logged.mockRestore()
    rmSync(data, { force: true, recursive: true })
  }
})

it('puts a backup back and keeps the replaced files until the next backup', async () => {
  const data = dataDirectory()
  const workspace = join(data, 'workspace')
  try {
    await writeJournal(data, 'before the backup')
    write(join(data, 'attachments', `${HASH}.png`), 'image')
    write(join(workspace, 'MEMORY.md'), 'old notes')
    writeRavugramDatabase(join(data, 'ravuchat', 'state.db')).close()
    backup({
      at: Date.parse('2026-11-21T04:00:00Z'),
      data,
      timeZone: 'UTC',
      workspace,
    })

    await writeJournal(data, 'after the backup')
    write(join(data, 'ravuchat', 'state.db-wal'), 'old chat wal')
    write(join(data, 'attachments', `${'b'.repeat(64)}.png`), 'new image')
    write(join(workspace, 'MEMORY.md'), 'new notes')
    write(join(data, 'ravugram', 'ravugram.db-wal'), 'old wal')
    write(join(data, 'ravugram', 'ravugram.db-shm'), 'old shm')

    restore({ data, date: '2026-11-21', workspace })

    expect(await journalTexts(join(data, 'ravu.db'))).toEqual(['before the backup'])
    expect(readFileSync(join(workspace, 'MEMORY.md'), 'utf8')).toBe('old notes')
    expect(readdirSync(join(data, 'attachments'))).toEqual([`${HASH}.png`])
    expect(await journalTexts(join(data, 'backups', '2026-11-21', 'replaced', 'ravu.db')))
      .toEqual(['before the backup', 'after the backup'])
    expect(readFileSync(join(data, 'backups', '2026-11-21', 'replaced', 'workspace', 'MEMORY.md'), 'utf8'))
      .toBe('new notes')
    expect(readFileSync(join(data, 'backups', '2026-11-21', 'replaced', 'ravugram', 'ravugram.db-wal'), 'utf8'))
      .toBe('old wal')
    expect(readFileSync(join(data, 'backups', '2026-11-21', 'replaced', 'ravugram', 'ravugram.db-shm'), 'utf8'))
      .toBe('old shm')
    expect(readFileSync(join(data, 'backups', '2026-11-21', 'replaced', 'ravuchat', 'state.db-wal'), 'utf8'))
      .toBe('old chat wal')
    expect(existsSync(join(data, 'ravuchat', 'state.db-wal'))).toBe(false)
    const restoredState = new Database(join(data, 'ravuchat', 'state.db'))
    expect(restoredState.query('SELECT text FROM messages').get()).toEqual({ text: 'the telegram world' })
    restoredState.close()

    backup({
      at: Date.parse('2026-11-21T20:00:00Z'),
      data,
      timeZone: 'UTC',
      workspace,
    })
    expect(existsSync(join(data, 'backups', '2026-11-21', 'replaced'))).toBe(false)
  }
  finally {
    rmSync(data, { force: true, recursive: true })
  }
})

it('refuses a restore while she runs, and puts the backup back once she is stopped', async () => {
  const home = makeHome()
  const workspace = join(home, 'workspace')
  try {
    await writeJournal(home, 'before the backup')
    write(join(home, 'attachments', `${HASH}.png`), 'image')
    write(join(workspace, 'MEMORY.md'), 'old notes')
    backup({
      at: Date.parse('2026-11-21T04:00:00Z'),
      data: home,
      timeZone: 'UTC',
      workspace,
    })
    await writeJournal(home, 'after the backup')
    write(join(home, 'runtime', 'ravu.pid'), `${process.pid}\n`)

    const refused = await runRavu(home, ['restore', '2026-11-21'])

    expect(refused.code, refused.stdout).toBe(1)
    expect(refused.stderr).toContain('running')
    expect(await journalTexts(join(home, 'ravu.db'))).toEqual(['before the backup', 'after the backup'])

    rmSync(join(home, 'runtime', 'ravu.pid'))
    const restored = await runRavu(home, ['restore', '2026-11-21'])

    expect(restored.code, restored.stderr).toBe(0)
    expect(await journalTexts(join(home, 'ravu.db'))).toEqual(['before the backup'])
    expect(readFileSync(join(workspace, 'MEMORY.md'), 'utf8')).toBe('old notes')
  }
  finally {
    removeHome(home)
  }
})

it('names the missing date when there is no such backup', async () => {
  const home = makeHome()
  try {
    const result = await runRavu(home, ['restore', '2026-01-01'])

    expect(result.code, result.stdout).toBe(1)
    expect(result.stderr).toContain('2026-01-01')
  }
  finally {
    removeHome(home)
  }
})

it('writes the pid file while she runs and removes it on exit', async () => {
  const home = makeHome()
  writeCharacter(home)
  writeConfig(home, {
    model: { apiKey: 'test-key', baseURL: 'http://127.0.0.1:1/v1/', model: 'scripted' },
    plugins: { telegram: false, workspace: false },
  })
  const app = startRavu(home, { RAVU_MODEL_API_KEY: 'test-key' })
  try {
    await vi.waitFor(() => expect(runningPid(home)).toBe(app.pid), { timeout: 10_000 })

    app.kill('SIGTERM')
    await app.exited

    expect(existsSync(join(home, 'runtime', 'ravu.pid'))).toBe(false)
  }
  finally {
    if (app.exitCode === null)
      app.kill('SIGKILL')
    await app.exited
    removeHome(home)
  }
})
