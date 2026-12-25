import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'

import { describe, expect, it } from 'vitest'

import { expandVariables, readSecretsFile, resolveRavuHome, writeSecret } from '../src/home'

const temporary = (): string => mkdtempSync(join(tmpdir(), 'ravu-setup-'))

describe('resolveRavuHome', () => {
  it('takes the one directory for both when RAVU_HOME is set', () => {
    const root = temporary()
    const previous = env.RAVU_HOME
    env.RAVU_HOME = root
    try {
      expect(resolveRavuHome()).toEqual({ config: root, data: root, fromEnv: true })
    }
    finally {
      env.RAVU_HOME = previous
    }
  })

  it('reads the config and data directories apart without RAVU_HOME', () => {
    const root = temporary()
    const previous = env.RAVU_HOME
    const previousConfig = env.RAVU_CONFIG_HOME
    delete env.RAVU_HOME
    env.RAVU_CONFIG_HOME = root
    try {
      const home = resolveRavuHome()
      expect(home.config).toBe(root)
      expect(home.data.endsWith(join('ravu'))).toBe(true)
      expect(home.fromEnv).toBe(false)
    }
    finally {
      env.RAVU_HOME = previous
      env.RAVU_CONFIG_HOME = previousConfig
    }
  })
})

describe('readSecretsFile', () => {
  it('reads quoted and unquoted values', () => {
    const path = join(temporary(), 'secrets.env')
    writeFileSync(path, '# comment\nA=one\nB="two"\n', { mode: 0o600 })
    expect(readSecretsFile(path)).toEqual({ A: 'one', B: 'two' })
  })

  it('refuses a file other users can read', () => {
    const path = join(temporary(), 'secrets.env')
    writeFileSync(path, 'A=one\n')
    chmodSync(path, 0o644)
    expect(() => readSecretsFile(path)).toThrow('must be 600')
  })
})

describe('writeSecret', () => {
  it('replaces one name and keeps the others', () => {
    const path = join(temporary(), 'nested', 'secrets.env')
    writeSecret(path, 'A', 'one')
    writeSecret(path, 'B', 'two')
    writeSecret(path, 'A', 'three')
    expect(readFileSync(path, 'utf8')).toBe('B=two\nA=three\n')
  })
})

const reference = (name: string): string => `\${${name}}`

describe('expandVariables', () => {
  it('replaces every name in a nested value', () => {
    expect(expandVariables({
      keys: [
        reference('KEY'),
      ],
      url: `https://${reference('HOST')}/v1`,
    }, name => name === 'HOST'
      ? 'example.test'
      : 'sk-1')).toEqual({
      keys: ['sk-1'],
      url: 'https://example.test/v1',
    })
  })
})
