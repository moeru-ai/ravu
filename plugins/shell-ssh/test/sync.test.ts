import type { FileSyncOptions } from '../src/sync'

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createFileSync, SYNC_INTERVAL_MS } from '../src/sync'

type Transport = FileSyncOptions['transport'] & {
  calls: TransportCalls
}

interface TransportCalls {
  downloads: number
  removed: string[][]
  uploads: { files: string[], localBase: string, remoteBase: string }[]
}

const directories: string[] = []

const make = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return directory
}

const write = (directory: string, rel: string, content: string): void => {
  const path = join(directory, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

const createTransport = (remoteOf: (remoteBase: string) => string): Transport => {
  const calls: TransportCalls = {
    downloads: 0,
    removed: [],
    uploads: [],
  }

  return {
    calls,
    download: async (destination: string, remoteBase: string): Promise<void> => {
      calls.downloads++
      mkdirSync(remoteOf(remoteBase), { recursive: true })
      const tar = Bun.spawnSync([
        'tar',
        'cf',
        destination,
        '-C',
        remoteOf(remoteBase),
        '.',
      ])
      if (tar.exitCode !== 0)
        throw new Error(tar.stderr.toString())
    },
    remove: async (paths: string[]): Promise<void> => {
      calls.removed.push(paths)
    },
    upload: async (localBase: string, remoteBase: string, files: string[]): Promise<void> => {
      calls.uploads.push({ files, localBase, remoteBase })
    },
  }
}

const later = async (ms: number, run: () => Promise<void>): Promise<void> => {
  const now = Date.now()
  const realNow = Date.now
  Date.now = () => now + ms
  try {
    await run()
  }
  finally {
    Date.now = realNow
  }
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true })
})

describe('the file sync', () => {
  it('sends every file once, then only what changed after five seconds, and sends removed files as deletions', async () => {
    const local = make('ravu-sync-local-')
    const remote = make('ravu-sync-remote-')
    write(local, 'notes.txt', 'one')
    write(local, 'skills/a/SKILL.md', 'a')
    const transport = createTransport(() => remote)
    const sync = createFileSync({
      roots: [
        { local, remote: '/her/workspace' },
      ],
      transport,
    })

    await sync.push()
    expect(transport.calls.uploads).toHaveLength(1)
    expect(transport.calls.uploads[0]?.files.toSorted((left, right) => left.localeCompare(right))).toEqual(['notes.txt', 'skills/a/SKILL.md'])
    expect(transport.calls.uploads[0]?.remoteBase).toBe('/her/workspace')

    write(local, 'notes.txt', 'two, but longer')
    await sync.push()
    expect(transport.calls.uploads).toHaveLength(1)
    expect(SYNC_INTERVAL_MS).toBe(5000)

    await later(SYNC_INTERVAL_MS, async () => sync.push())
    expect(transport.calls.uploads).toHaveLength(2)
    expect(transport.calls.uploads[1]?.files).toEqual(['notes.txt'])

    rmSync(join(local, 'skills'), { force: true, recursive: true })
    await later(SYNC_INTERVAL_MS * 2, async () => sync.push())
    expect(transport.calls.removed).toEqual([
      ['/her/workspace/skills/a/SKILL.md'],
    ])
  })

  it('sends the same files again after a failed push', async () => {
    const local = make('ravu-sync-local-')
    const remote = make('ravu-sync-remote-')
    write(local, 'notes.txt', 'one')
    const transport = createTransport(() => remote)
    const upload = transport.upload
    let failures = 1
    transport.upload = async (localBase, remoteBase, files) => {
      if (failures > 0) {
        failures--
        throw new Error('the ssh link dropped')
      }
      await upload(localBase, remoteBase, files)
    }
    const sync = createFileSync({
      roots: [
        { local, remote: '/her/workspace' },
      ],
      transport,
    })

    await expect(sync.push(true)).rejects.toThrow('the ssh link dropped')
    expect(transport.calls.uploads).toHaveLength(0)
    await sync.push(true)
    expect(transport.calls.uploads).toHaveLength(1)
    expect(transport.calls.uploads[0]?.files).toEqual(['notes.txt'])
  })

  it('copies back only the files the remote changed, and never a file that is upload-only', async () => {
    const local = make('ravu-sync-local-')
    const attachments = make('ravu-sync-attachments-')
    const remote = make('ravu-sync-remote-')
    const remoteAttachments = make('ravu-sync-remote-attachments-')
    write(local, 'MEMORY.md', 'before')
    write(local, 'skills/a/SKILL.md', 'unchanged')
    write(attachments, 'photo.png', 'bytes')
    const transport = createTransport(remoteBase => remoteBase === '/her/attachments'
      ? remoteAttachments
      : remote)
    const sync = createFileSync({
      roots: [
        { local, remote: '/her/workspace' },
        { local: attachments, remote: '/her/attachments', uploadOnly: true },
      ],
      transport,
    })

    await sync.push()
    write(remote, 'MEMORY.md', 'after')
    write(remote, 'skills/new/SKILL.md', 'new')
    write(remote, 'skills/a/SKILL.md', 'unchanged')
    write(remoteAttachments, 'photo.png', 'changed remotely')

    await sync.pull()

    expect(readFileSync(join(local, 'MEMORY.md'), 'utf8')).toBe('after')
    expect(readFileSync(join(local, 'skills/new/SKILL.md'), 'utf8')).toBe('new')
    expect(readFileSync(join(attachments, 'photo.png'), 'utf8')).toBe('bytes')
    expect(transport.calls.downloads).toBe(1)
  })

  it('removes a local file the remote deleted', async () => {
    const local = make('ravu-sync-local-')
    const remote = make('ravu-sync-remote-')
    write(local, 'MEMORY.md', 'before')
    write(local, 'notes.txt', 'a note')
    const transport = createTransport(() => remote)
    const sync = createFileSync({
      roots: [
        { local, remote: '/her/workspace' },
      ],
      transport,
    })

    await sync.push()
    write(remote, 'MEMORY.md', 'after')
    write(remote, 'notes.txt', 'a note')
    rmSync(join(remote, 'notes.txt'), { force: true })
    await sync.pull()

    expect(readFileSync(join(local, 'MEMORY.md'), 'utf8')).toBe('after')
    expect(existsSync(join(local, 'notes.txt'))).toBe(false)
  })

  it('keeps a local file it has not sent yet', async () => {
    const local = make('ravu-sync-local-')
    const remote = make('ravu-sync-remote-')
    write(local, 'MEMORY.md', 'before')
    const transport = createTransport(() => remote)
    const sync = createFileSync({
      roots: [
        { local, remote: '/her/workspace' },
      ],
      transport,
    })

    await sync.push()
    write(local, 'draft.md', 'not sent yet')
    await sync.pull()

    expect(readFileSync(join(local, 'draft.md'), 'utf8')).toBe('not sent yet')
  })

  it('brings nothing back before it has sent anything', async () => {
    const local = make('ravu-sync-local-')
    const remote = make('ravu-sync-remote-')
    const transport = createTransport(() => remote)
    const sync = createFileSync({
      roots: [
        { local, remote: '/her/workspace' },
      ],
      transport,
    })
    await sync.pull()
    expect(transport.calls.downloads).toBe(0)
  })
})
