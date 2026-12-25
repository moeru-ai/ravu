import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { parseSkill } from '@ravu/core'
import { afterEach, describe, expect, it } from 'vitest'

import { characterId, installPreset, listCharacters, listPresets, readCharacter } from '../src/character'
import { loadPlugins, pluginModuleOptions } from '../src/plugins'
import { characterFolder, makeHome, removeHome } from './helpers'

const cleanup: (() => void)[] = []

afterEach(() => {
  cleanup.splice(0).forEach(fn => fn())
})

const homeOf = (dir: string) => ({ config: dir, data: dir, fromEnv: true })

const filesIn = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name))

const stubKeys = new Proxy({}, {
  get: () => ({}),
})

describe('built-in characters', () => {
  it('lists the presets with a description each', () => {
    const presets = listPresets()

    expect(presets.map(preset => preset.code)).toEqual(['koi'])
    expect(presets.every(preset => preset.description.length > 0)).toBe(true)
  })

  it('makes an id from the Latin letters of a name', () => {
    expect(characterId('Ava Lin')).toBe('ava-lin')
    expect(characterId('ゆき')).toBe('')
  })

  it('installs a preset under the owner\'s name, with her id in the front matter', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))

    const installed = await installPreset(homeOf(home), 'koi', 'ゆき', 'yuki')

    const folder = characterFolder(home, 'yuki')
    const skill = parseSkill(readFileSync(join(folder, 'SKILL.md'), 'utf8'), folder)
    expect(installed).toBe('yuki')
    expect(skill.name).toBe('yuki')
    expect(skill.body).toContain('# ゆき')
    expect(filesIn(folder).some(file => readFileSync(file, 'utf8').includes('{{name}}'))).toBe(false)
    expect((await listCharacters(homeOf(home))).map(character => character.name)).toEqual(['yuki'])
  })

  it.each(listPresets().map(preset => preset.code))('gives %s options every plugin accepts, and Skills that name their Needs', async (code) => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    await installPreset(homeOf(home), code, 'Ava', 'ava')
    const character = readCharacter(homeOf(home), 'ava')

    const plugins = loadPlugins({
      character,
      home: homeOf(home),
      pluginsConfig: { telegram: false },
      secrets: new Set(),
      workspace: join(home, 'workspace'),
    })
    const modules = (await pluginModuleOptions(plugins))
      .filter(entry => Object.hasOwn(character.plugins, entry.name))

    const byName = (left: string, right: string): number => left.localeCompare(right)
    expect(modules.map(entry => entry.name).toSorted(byName)).toEqual(Object.keys(character.plugins).toSorted(byName))
    for (const entry of modules) {
      expect(() => entry.module({
        dataDir: home,
        keys: stubKeys as never,
        options: entry.options,
        provide: (() => ({})) as never,
      })).not.toThrow()
    }
  })
})
