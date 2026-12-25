import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'bun:test'

import { commands } from '../services/ravu/src/cli'
import { fileConfigSchema } from '../services/ravu/src/config/config'

const page = (name: string): string => readFileSync(join(import.meta.dir, '..', 'website', 'reference', name), 'utf8')

describe('reference pages', () => {
  it('documents every command and subcommand', () => {
    const cli = page('cli.md')
    for (const command of commands) {
      expect(cli).toContain(`ravu ${command.name}`)
      for (const child of command.children ?? [])
        expect(cli).toContain(`ravu ${command.name} ${child.name}`)
    }
  })

  it('documents every top-level config key', () => {
    const config = page('config.md')
    for (const key of Object.keys(fileConfigSchema.shape))
      expect(config).toMatch(new RegExp(`(?:^## .*\\b${key}\\b|\`${key}\`)`, 'm'))
  })
})
