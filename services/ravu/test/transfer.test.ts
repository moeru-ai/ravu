import type { RavuHome } from '../src/config'

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, expect, it } from 'vitest'

import { exportHome, importHome } from '../src/service'

const roots: string[] = []

const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'ravu-transfer-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true })
})

const write = (path: string, text: string, mode?: number): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  if (mode !== undefined)
    chmodSync(path, mode)
}

const splitHome = (root: string): RavuHome => ({
  config: join(root, 'config'),
  data: join(root, 'data'),
  fromEnv: true,
})

const makeSource = (): RavuHome => {
  const home = splitHome(makeRoot())
  write(join(home.config, 'config.toml'), 'time_zone = "Asia/Tokyo"\n')
  write(join(home.config, 'secrets.env'), 'OPENAI_API_KEY=sk-test\n', 0o600)
  write(join(home.config, 'codex-auth.json'), '{}\n', 0o600)
  write(join(home.config, 'ravugram', 'config.toml'), 'owner_user_id = 42\n')
  write(join(home.config, 'ravugram', 'secrets.env'), 'TELEGRAM_BOT_TOKEN=1:token\n', 0o600)
  write(join(home.config, 'characters', '.agents', 'skills', 'tess', 'SKILL.md'), '---\nname: tess\n---\n')
  write(join(home.data, 'ravu.db'), 'journal')
  write(join(home.data, 'ravuchat', 'state.db'), 'chat')
  write(join(home.data, 'ravuchat', 'state.db-wal'), 'chat wal')
  write(join(home.data, 'ravuchat', 'state.db-shm'), 'chat shm')
  write(join(home.data, 'attachments', 'photo.png'), 'png')
  write(join(home.data, 'plugins', 'mcp', 'connectors', 'notion.json'), '{"tokens":{}}')
  write(join(home.data, 'plugins', 'dist', 'compiled.js'), 'cache')
  write(join(home.data, 'backups', '2026-11-17', 'ravu.db'), 'old')
  write(join(home.data, 'runtime', 'ravu.pid'), '1')
  write(join(home.data, 'browser', 'profile', 'Cookies'), 'cookies')
  write(join(home.data, 'models.dev.json'), '{}')
  write(join(home.data, 'workspace', 'MEMORY.md'), 'She likes tea.\n')
  write(join(home.data, 'workspace', 'notes', 'garden.md'), 'Roses.\n')
  return home
}

const exported = (source: RavuHome, secrets = true): string => {
  const file = join(makeRoot(), 'her.tar.gz')
  exportHome({ file, home: source, secrets })
  return file
}

it('moves her config, Journal, stores and Workspace to a fresh home, and leaves caches behind', () => {
  const file = exported(makeSource())
  const target = splitHome(makeRoot())
  expect(statSync(file).mode & 0o777).toBe(0o600)

  const result = importHome({ file, home: target })

  expect(result).toEqual({
    secrets: true,
    workspace: join(target.data, 'workspace'),
  })
  expect(readFileSync(join(target.config, 'config.toml'), 'utf8')).toContain('Asia/Tokyo')
  expect(statSync(join(target.config, 'secrets.env')).mode & 0o777).toBe(0o600)
  expect(readFileSync(join(target.config, 'ravugram', 'secrets.env'), 'utf8')).toContain('TELEGRAM_BOT_TOKEN')
  expect(existsSync(join(target.config, 'characters', '.agents', 'skills', 'tess', 'SKILL.md'))).toBe(true)
  expect(readFileSync(join(target.data, 'ravu.db'), 'utf8')).toBe('journal')
  expect(existsSync(join(target.data, 'attachments', 'photo.png'))).toBe(true)
  expect(existsSync(join(target.data, 'plugins', 'mcp', 'connectors', 'notion.json'))).toBe(true)
  expect(readFileSync(join(target.data, 'workspace', 'notes', 'garden.md'), 'utf8')).toBe('Roses.\n')
  for (const left of [
    'backups',
    'runtime',
    'browser',
    'models.dev.json',
    join('plugins', 'dist'),
  ])
    expect(existsSync(join(target.data, left)), left).toBe(false)
})

it('leaves out keys, tokens and connector sign-ins when asked', () => {
  const file = exported(makeSource(), false)
  const target = splitHome(makeRoot())

  const result = importHome({ file, home: target })

  expect(result.secrets).toBe(false)
  expect(existsSync(join(target.config, 'secrets.env'))).toBe(false)
  expect(existsSync(join(target.config, 'codex-auth.json'))).toBe(false)
  expect(existsSync(join(target.config, 'ravugram', 'secrets.env'))).toBe(false)
  expect(existsSync(join(target.config, 'ravugram', 'config.toml'))).toBe(true)
  expect(existsSync(join(target.data, 'plugins', 'mcp', 'connectors'))).toBe(false)
  expect(existsSync(join(target.data, 'ravuchat', 'state.db'))).toBe(false)
  expect(existsSync(join(target.data, 'ravuchat', 'state.db-wal'))).toBe(false)
  expect(existsSync(join(target.data, 'ravuchat', 'state.db-shm'))).toBe(false)
  expect(existsSync(join(target.data, 'ravu.db'))).toBe(true)
})

it('keeps the keys that setup already wrote on the new machine when the archive has none', () => {
  const file = exported(makeSource(), false)
  const target = splitHome(makeRoot())
  write(join(target.config, 'secrets.env'), 'OPENAI_API_KEY=sk-new\n', 0o600)

  importHome({ file, home: target })

  expect(readFileSync(join(target.config, 'secrets.env'), 'utf8')).toBe('OPENAI_API_KEY=sk-new\n')
})

it('refuses a home where she already lives, and a Workspace that is not empty, writing nothing', () => {
  const file = exported(makeSource())
  const lived = splitHome(makeRoot())
  write(join(lived.data, 'ravu.db'), 'another life')
  expect(() => importHome({ file, home: lived })).toThrow('already holds her Journal')

  const busy = splitHome(makeRoot())
  write(join(busy.data, 'workspace', 'draft.md'), 'mine')
  expect(() => importHome({ file, home: busy })).toThrow('is not empty')
  expect(existsSync(join(busy.config, 'config.toml'))).toBe(false)
  expect(existsSync(join(busy.data, 'ravu.db'))).toBe(false)
})

it('asks for RAVU_HOME to import an archive from a home where config and data share a directory', () => {
  const root = makeRoot()
  const shared: RavuHome = { config: root, data: root, fromEnv: true }
  write(join(root, 'config.toml'), 'time_zone = "UTC"\n')
  write(join(root, 'secrets.env'), 'OPENAI_API_KEY=sk-test\n', 0o600)
  write(join(root, 'ravu.db'), 'journal')
  const file = exported(shared)

  expect(() => importHome({
    file,
    home: splitHome(makeRoot()),
  })).toThrow('Set RAVU_HOME')

  const again = makeRoot()
  const result = importHome({
    file,
    home: { config: again, data: again, fromEnv: true },
  })
  expect(result.secrets).toBe(true)
  expect(readFileSync(join(again, 'secrets.env'), 'utf8')).toContain('sk-test')
})
