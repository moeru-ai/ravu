import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { withRetry } from '@moeru/std/with-retry'

export interface FileSync {
  pull: () => Promise<void>
  push: (force?: boolean) => Promise<void>
}

export interface FileSyncOptions {
  roots: readonly SyncRoot[]
  transport: SyncTransport
}

export interface SyncRoot {
  local: string
  remote: string
  uploadOnly?: boolean
}

export interface SyncTransport {
  download: (destination: string, remoteBase: string) => Promise<void>
  remove: (paths: string[]) => Promise<void>
  upload: (localBase: string, remoteBase: string, files: string[]) => Promise<void>
}

export const SYNC_INTERVAL_MS = 5_000
const MAX_BACK_BYTES = 2 * 1024 * 1024 * 1024

const walk = async (directory: string, prefix = ''): Promise<string[]> => {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix === ''
      ? entry.name
      : `${prefix}/${entry.name}`
    if (entry.isDirectory())
      files.push(...await walk(join(directory, entry.name), path))
    else if (entry.isFile())
      files.push(path)
  }
  return files
}

const keyOf = (path: string): string => {
  const { mtimeMs, size } = statSync(path)
  return `${mtimeMs}:${size}`
}

const sha256 = async (path: string): Promise<string> => {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path) as AsyncIterable<Uint8Array>)
    hash.update(chunk)
  return hash.digest('hex')
}

const restore = (target: Map<string, string>, previous: Map<string, string>): void => {
  target.clear()
  for (const [key, value] of previous)
    target.set(key, value)
}

const groupByRoot = (roots: readonly SyncRoot[], files: readonly { rel: string, root: SyncRoot }[]): { files: string[], root: SyncRoot }[] =>
  roots.flatMap((root) => {
    const rels = files.filter(file => file.root === root).map(file => file.rel)
    return rels.length === 0
      ? []
      : [
          { files: rels, root },
        ]
  })

export const createFileSync = ({ roots, transport }: FileSyncOptions): FileSync => {
  const synced = new Map<string, string>()
  const pushed = new Map<string, string>()
  let lastSync = 0

  const filesHere = async (): Promise<Map<string, { key: string, local: string, rel: string, root: SyncRoot }>> => {
    const current = new Map<string, { key: string, local: string, rel: string, root: SyncRoot }>()
    for (const root of roots) {
      for (const rel of await walk(root.local)) {
        const local = join(root.local, rel)
        current.set(`${root.remote}/${rel}`, {
          key: keyOf(local),
          local,
          rel,
          root,
        })
      }
    }
    return current
  }

  const push = async (force = false): Promise<void> => {
    if (!force && Date.now() - lastSync < SYNC_INTERVAL_MS)
      return

    const current = await filesHere()
    const uploads = [...current].filter(([remote, file]) => synced.get(remote) !== file.key)
    const deletes = [
      ...synced.keys(),
    ].filter(remote => !current.has(remote))
    if (uploads.length === 0 && deletes.length === 0) {
      lastSync = Date.now()
      return
    }

    const previousSynced = new Map(synced)
    const previousPushed = new Map(pushed)
    try {
      for (const group of groupByRoot(roots, uploads.map(([, file]) => file)))
        await transport.upload(group.root.local, group.root.remote, group.files)
      if (deletes.length > 0)
        await transport.remove(deletes)
      for (const [remote, file] of uploads) {
        synced.set(remote, file.key)
        pushed.set(remote, await sha256(file.local))
      }
      for (const remote of deletes) {
        synced.delete(remote)
        pushed.delete(remote)
      }
      lastSync = Date.now()
    }
    catch (error) {
      restore(synced, previousSynced)
      restore(pushed, previousPushed)
      throw error
    }
  }

  const pullOnce = async (root: SyncRoot): Promise<void> => {
    const archive = join(mkdtempSync(join(tmpdir(), 'ravu-ssh-pull-')), 'workspace.tar')
    const staging = mkdtempSync(join(tmpdir(), 'ravu-ssh-staging-'))
    try {
      await transport.download(archive, root.remote)
      const size = statSync(archive).size
      if (size > MAX_BACK_BYTES)
        throw new Error(`the remote workspace came back as ${size} bytes, over the ${MAX_BACK_BYTES}-byte limit`)
      const extracted = Bun.spawnSync(['tar', 'xf', archive, '-C', staging], {
        stderr: 'pipe',
        stdout: 'pipe',
      })
      if (extracted.exitCode !== 0)
        throw new Error(`the remote workspace archive could not be read: ${extracted.stderr.toString().trim()}`)

      const present = new Set<string>()
      for (const rel of await walk(staging)) {
        const staged = join(staging, rel)
        const remote = `${root.remote}/${rel}`
        present.add(remote)
        const pushedHash = pushed.get(remote)
        if (pushedHash !== undefined && await sha256(staged) === pushedHash)
          continue
        const host = join(root.local, rel)
        mkdirSync(dirname(host), { recursive: true })
        copyFileSync(staged, host)
        synced.set(remote, keyOf(host))
        pushed.set(remote, await sha256(host))
      }
      for (const remote of [
        ...synced.keys(),
      ]) {
        if (!remote.startsWith(`${root.remote}/`) || present.has(remote))
          continue
        rmSync(join(root.local, remote.slice(root.remote.length + 1)), { force: true })
        synced.delete(remote)
        pushed.delete(remote)
      }
    }
    finally {
      rmSync(dirname(archive), { force: true, recursive: true })
      rmSync(staging, { force: true, recursive: true })
    }
  }

  const pullWithRetry = withRetry(pullOnce, {
    retry: 2,
    retryDelay: 2_000,
    retryDelayFactor: 2,
    retryDelayMax: 4_000,
  })

  const pull = async (): Promise<void> => {
    if (pushed.size === 0 && synced.size === 0)
      return
    for (const root of roots.filter(root => root.uploadOnly !== true)) {
      await pullWithRetry(root).catch((error: unknown) =>
        console.warn('[ravu/shell-ssh] the remote workspace did not come back:', error))
    }
  }

  return { pull, push }
}
