import type { RavuHome } from '@ravu/ravu/internal'

import process from 'node:process'

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { allPlugins } from '@ravu/ravu/internal'
import { stringify } from 'smol-toml'

export const writeSimHome = (keep: readonly string[], model?: { apiKey?: string, baseURL: string, model: string }): { dir: string, home: RavuHome } => {
  process.env.RAVU_TEST_MODEL_KEY ??= 'test-key'
  const dir = mkdtempSync(join(tmpdir(), 'ravusim-test-'))
  const home: RavuHome = {
    config: dir,
    data: dir,
    fromEnv: true,
  }
  const characterFolder = join(dir, 'characters', '.agents', 'skills', 'test')
  mkdirSync(join(characterFolder, 'agents'), { recursive: true })
  writeFileSync(join(characterFolder, 'SKILL.md'), '---\nname: test\ndescription: A test character.\n---\n\nYou are a test character.\n')
  writeFileSync(join(characterFolder, 'agents', 'ravu.yaml'), Bun.YAML.stringify({
    character: { name: 'Ravu' },
  }))
  writeFileSync(join(dir, 'config.toml'), stringify({
    character: 'test',
    mcp_servers: {
      telegram: { url: 'http://127.0.0.1:1/mcp' },
    },
    model: model?.model ?? 'scripted',
    model_provider: 'test-1',
    model_providers: {
      'test-1': {
        base_url: model?.baseURL ?? 'http://127.0.0.1:1/v1',
        env_key: 'RAVU_TEST_MODEL_KEY',
      },
    },
    plugins: {
      shell: { backend: 'local' },
      ...Object.fromEntries(allPlugins(home).map(plugin => [
        plugin.name,
        keep.includes(plugin.name),
      ])),
    },
    time_zone: 'UTC',
  }))
  return { dir, home }
}

export const writeScenario = (dir: string, text: string): string => {
  const path = join(dir, 'scenario.toml')
  writeFileSync(path, text)
  return path
}
