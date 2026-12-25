import type { RavuHome } from '../config'

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { readConfigFile, resolveWorkspace } from '../config'

const SECRET_FILES = ['secrets.env', 'codex-auth.json']

const LEFT_BEHIND = [
  './backups',
  './browser',
  './models.dev.json',
  './plugins/dist',
  './runtime',
]

const tar = (args: readonly string[]): string => {
  const result = Bun.spawnSync(['tar', ...args], { stderr: 'pipe', stdout: 'pipe' })
  if (result.exitCode !== 0)
    throw new Error(`tar ${args[0]} failed: ${result.stderr.toString().trim()}`)
  return result.stdout.toString()
}

const inside = (parent: string, child: string): boolean => {
  const path = relative(resolve(parent), resolve(child))
  return path !== '' && !path.startsWith('..') && !path.startsWith('/')
}

export interface ExportOptions {
  file: string
  home: RavuHome
  secrets: boolean
}

export const exportHome = ({ file, home, secrets }: ExportOptions): void => {
  const target = resolve(file)
  const workspace = resolveWorkspace(readConfigFile(join(home.config, 'config.toml')).workspace, home)
  const shared = resolve(home.config) === resolve(home.data)
  const secretFiles = secrets
    ? []
    : SECRET_FILES
  const stage = mkdtempSync(join(dirname(target), '.ravu-export-'))
  try {
    const parts: string[] = []
    const pack = (name: string, directory: string, exclude: readonly string[]): void => {
      if (!existsSync(directory))
        return
      tar([
        '-cf',
        join(stage, `${name}.tar`),
        ...exclude.map(pattern => `--exclude=${pattern}`),
        '-C',
        directory,
        '.',
      ])
      parts.push(`${name}.tar`)
    }
    if (!shared)
      pack('config', home.config, secretFiles)
    pack('data', home.data, [
      ...LEFT_BEHIND,
      ...secretFiles,
      ...(secrets
        ? []
        : [
            './plugins/mcp/connectors',
            './ravuchat/state.db',
            './ravuchat/state.db-wal',
            './ravuchat/state.db-shm',
          ]),
      ...(inside(home.data, workspace)
        ? [`./${relative(resolve(home.data), resolve(workspace))}`]
        : []),
    ])
    pack('workspace', workspace, [])
    const stagedArchive = join(stage, 'archive.tar.gz')
    tar([
      '-czf',
      stagedArchive,
      '-C',
      stage,
      ...parts,
    ])
    chmodSync(stagedArchive, 0o600)
    renameSync(stagedArchive, target)
  }
  finally {
    rmSync(stage, { force: true, recursive: true })
  }
}

export interface ImportOptions {
  file: string
  home: RavuHome
}

export interface ImportResult {
  secrets: boolean
  workspace: string
}

const isEmpty = (directory: string): boolean => !existsSync(directory) || readdirSync(directory).length === 0

export const importHome = ({ file, home }: ImportOptions): ImportResult => {
  if (existsSync(join(home.data, 'ravu.db')))
    throw new Error(`${home.data} already holds her Journal. Import into a fresh home, or move ${home.data} away first.`)
  mkdirSync(dirname(resolve(home.data)), { recursive: true })
  const stage = mkdtempSync(join(dirname(resolve(home.data)), '.ravu-import-'))
  try {
    tar([
      '-xzf',
      resolve(file),
      '-C',
      stage,
    ])
    const part = (name: string): string | undefined => existsSync(join(stage, `${name}.tar`))
      ? join(stage, `${name}.tar`)
      : undefined
    const data = part('data')
    const config = part('config')
    const workspace = part('workspace')
    if (data === undefined)
      throw new Error(`${file} is not a RAVU export: it has no data.tar.`)
    const shared = resolve(home.config) === resolve(home.data)
    if (config === undefined && !shared)
      throw new Error(`${file} came from a home where config and data share one directory. Set RAVU_HOME to import it.`)

    const peek = join(stage, 'config')
    mkdirSync(peek)
    tar([
      '-xf',
      config ?? data,
      '-C',
      peek,
      './config.toml',
    ])
    const workspaceTarget = resolveWorkspace(readConfigFile(join(peek, 'config.toml')).workspace, home)
    if (workspace !== undefined && !isEmpty(workspaceTarget))
      throw new Error(`Her Workspace ${workspaceTarget} is not empty. Move it away first.`)

    const members = [config, data].flatMap(archive => archive === undefined
      ? []
      : tar(['-tf', archive]).split('\n'))
    const unpack = (archive: string, directory: string): void => {
      mkdirSync(directory, { recursive: true })
      tar(['-xf', archive, '-C', directory])
    }
    if (config !== undefined)
      unpack(config, home.config)
    unpack(data, home.data)
    if (workspace !== undefined)
      unpack(workspace, workspaceTarget)
    return {
      secrets: members.some(member => SECRET_FILES.some(name => member.endsWith(`/${name}`))),
      workspace: workspaceTarget,
    }
  }
  finally {
    rmSync(stage, { force: true, recursive: true })
  }
}
