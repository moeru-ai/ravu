/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { readCharacter } from '../src/character'
import { loadConfig, readConfigFile } from '../src/config'
import { loadPlugins } from '../src/plugins'
import { characterFolder, executeRavu, makeHome, removeHome, runRavu, writeCharacter, writeConfig, writePlugin } from './helpers'

const cleanup: (() => void)[] = []

afterEach(() => {
  cleanup.splice(0).forEach(fn => fn())
})

const writeServeConfig = (home: string): void => {
  writeConfig(home, {
    model: {
      apiKey: 'test-key',
      baseURL: 'http://127.0.0.1:1/v1/',
      model: 'scripted',
    },
    plugins: { telegram: false },
  })
}

const writeSource = (source: string, name: string, character: boolean): void => {
  mkdirSync(join(source, name, 'agents'), { recursive: true })
  writeFileSync(join(source, name, 'SKILL.md'), `---\nname: ${name}\ndescription: A ${name} skill.\n---\n\nYou are ${name}.\n`)
  writeFileSync(join(source, name, 'agents', 'ravu.yaml'), Bun.YAML.stringify({
    ...(character && { character: {} }),
    needs: {
      pressure: { calmMeanMs: 1 },
    },
  }))
}

describe('the character', () => {
  it('reads her instructions from SKILL.md and the plugin options from ravu.yaml', () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeCharacter(home, {
      plugins: {
        fixture: { label: 'her choice' },
      },
      text: '# You are her.',
    })

    expect(readCharacter({ config: home, data: home, fromEnv: true }, 'test')).toEqual({
      folder: characterFolder(home),
      path: join(characterFolder(home), 'agents', 'ravu.yaml'),
      plugins: {
        fixture: { label: 'her choice' },
      },
      text: '# You are her.\n',
    })
  })

  it('does not treat her own character section as a plugin', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    await writePlugin(home, 'fixture', {})
    writeCharacter(home, {
      plugins: {
        character: {},
        fixture: { label: 'her choice' },
      },
    })
    writeConfig(home, {
      model: {
        apiKey: 'test-key',
        baseURL: 'http://127.0.0.1:1/v1/',
        model: 'scripted',
      },
      plugins: { telegram: false },
    })
    const { config } = loadConfig({ config: home, data: home, fromEnv: true })
    const character = readCharacter({ config: home, data: home, fromEnv: true }, config.character)

    const plugins = loadPlugins({
      character,
      environment: {},
      home: { config: home, data: home, fromEnv: true },
      pluginsConfig: config.plugins,
      secrets: new Set(),
      workspace: join(home, 'workspace'),
    })

    expect(plugins.find(plugin => plugin.name === 'fixture')?.options).toEqual({ label: 'her choice' })
  })

  it('has no plugin options without an agents/ravu.yaml', () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeCharacter(home)

    expect(readCharacter({ config: home, data: home, fromEnv: true }, 'test').plugins).toEqual({})
  })

  it('merges a section over the options in the config, with the character winning', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    await writePlugin(home, 'fixture', {})
    writeCharacter(home, {
      plugins: {
        fixture: { label: 'from the character' },
      },
    })
    writeConfig(home, {
      model: {
        apiKey: 'test-key',
        baseURL: 'http://127.0.0.1:1/v1/',
        model: 'scripted',
      },
      plugins: {
        fixture: { kept: true, label: 'from the config' },
        telegram: false,
      },
    })
    const { config } = loadConfig({ config: home, data: home, fromEnv: true })
    const character = readCharacter({ config: home, data: home, fromEnv: true }, config.character)

    const plugins = loadPlugins({
      character,
      environment: {},
      home: { config: home, data: home, fromEnv: true },
      pluginsConfig: config.plugins,
      secrets: new Set(),
      workspace: join(home, 'workspace'),
    })

    expect(plugins.find(plugin => plugin.name === 'fixture')?.options).toEqual({
      kept: true,
      label: 'from the character',
    })
  })

  it('keeps the model context window in the config', () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeConfig(home, {
      model: {
        apiKey: 'test-key',
        baseURL: 'http://127.0.0.1:1/v1/',
        contextWindow: 128000,
        model: 'scripted',
      },
    })

    expect(loadConfig({ config: home, data: home, fromEnv: true }).config.model?.contextWindow).toBe(128000)
    expect(readConfigFile(join(import.meta.dirname, '../config.example.toml')).model?.contextWindow).toBe(128000)
  })

  it('keeps simulation numbers out of the example config', () => {
    expect(readConfigFile(join(import.meta.dirname, '../config.example.toml')).plugins).toEqual({
      'shell': { backend: 'docker' },
      'shell-docker': {
        env: { OPENAI_API_KEY: '${OPENAI_API_KEY}' },
      },
    })
  })

  it('stops serve on invalid YAML and names the file', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeServeConfig(home)
    writeCharacter(home)
    const path = join(characterFolder(home), 'agents', 'ravu.yaml')
    writeFileSync(path, 'needs: [unclosed\n')

    const result = await runRavu(home, ['serve'])

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain(`Invalid ${path}`)
  })

  it('stops serve on a section for a plugin that is not installed, naming the file and the section', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeServeConfig(home)
    writeCharacter(home, {
      plugins: {
        'no-such-plugin': { calmMeanMs: 1 },
      },
    })

    const result = await runRavu(home, ['serve'])

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain(join(characterFolder(home), 'agents', 'ravu.yaml'))
    expect(result.stderr).toContain('\'no-such-plugin\'')
  })

  it('stops serve when no character is chosen', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeServeConfig(home)

    const result = await runRavu(home, ['serve'])

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('No character is chosen. Run `ravu character`.')
  })
})

describe('ravu character', () => {
  it('installs, lists, uses and removes a character from a local source', async () => {
    const home = makeHome()
    const source = mkdtempSync(join(tmpdir(), 'ravu-character-source-'))
    try {
      writeSource(source, 'tess', true)
      writeSource(source, 'plain', false)

      const added = await executeRavu(home, ['character', 'add', source])
      expect(added.code, added.stderr).toBe(0)
      expect(added.stdout).toBe('tess\n')
      expect(existsSync(join(home, 'characters', '.agents', 'skills', 'tess', 'SKILL.md'))).toBe(true)
      expect(existsSync(join(home, 'characters', '.agents', 'skills', 'tess', 'agents', 'ravu.yaml'))).toBe(true)

      const listed = await executeRavu(home, ['character', 'list'])
      expect(listed.code, listed.stderr).toBe(0)
      expect(listed.stdout).toMatch(/^tess: A tess skill\.\n\nBuilt in, install with `ravu character add preset:<code> --name <name>`:\npreset:koi: /)

      const used = await executeRavu(home, ['character', 'use', 'tess'])
      expect(used.code, used.stderr).toBe(0)
      expect(Bun.TOML.parse(readFileSync(join(home, 'config.toml'), 'utf8'))).toEqual({ character: 'tess' })
      expect((await executeRavu(home, ['character', 'list'])).stdout).toMatch(/^tess: A tess skill\. \(in use\)\n/)

      const removed = await executeRavu(home, ['character', 'remove', 'tess'])
      expect(removed.code, removed.stderr).toBe(0)
      expect(existsSync(join(home, 'characters', '.agents', 'skills', 'tess'))).toBe(false)
      expect((await executeRavu(home, ['character', 'list'])).stdout).toMatch(/^Built in/)
    }
    finally {
      rmSync(source, { force: true, recursive: true })
      removeHome(home)
    }
  })

  it('lists the characters in a source without installing them, and installs only the one asked for', async () => {
    const home = makeHome()
    const source = mkdtempSync(join(tmpdir(), 'ravu-character-source-'))
    try {
      writeSource(source, 'tess', true)
      writeSource(source, 'vera', true)
      writeSource(source, 'plain', false)

      const listed = await executeRavu(home, ['character', 'add', source, '--list'])
      expect(listed.code, listed.stderr).toBe(0)
      expect(listed.stdout).toBe('tess: A tess skill.\nvera: A vera skill.\n')
      expect(existsSync(join(home, 'characters'))).toBe(false)

      const both = await executeRavu(home, ['character', 'add', source, '--use'])
      expect(both.code).toBe(1)
      expect(both.stderr).toContain('Installed tess, vera; choose one with `ravu character use`.')

      const one = await executeRavu(home, [
        'character',
        'add',
        source,
        '--skill',
        'vera',
        '--use',
      ])
      expect(one.code, one.stderr).toBe(0)
      expect(one.stdout).toBe('vera\n')
      expect(Bun.TOML.parse(readFileSync(join(home, 'config.toml'), 'utf8'))).toEqual({ character: 'vera' })
    }
    finally {
      rmSync(source, { force: true, recursive: true })
      removeHome(home)
    }
  })

  it('installs a built-in character under the name and ID the owner gives her', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))

    const unnamed = await executeRavu(home, ['character', 'add', 'preset:koi'])
    expect(unnamed.code).toBe(1)
    expect(unnamed.stderr).toContain('give it with --name')

    const noLatin = await executeRavu(home, [
      'character',
      'add',
      'preset:koi',
      '--name',
      'ゆき',
    ])
    expect(noLatin.code).toBe(1)
    expect(noLatin.stderr).toContain('--id')

    const added = await executeRavu(home, [
      'character',
      'add',
      'preset:koi',
      '--name',
      'ゆき',
      '--id',
      'yuki',
      '--use',
    ])
    expect(added.code, added.stderr).toBe(0)
    expect(added.stdout).toBe('yuki\n')
    expect(Bun.TOML.parse(readFileSync(join(home, 'config.toml'), 'utf8'))).toEqual({ character: 'yuki' })
    expect(readFileSync(join(home, 'characters', '.agents', 'skills', 'yuki', 'SKILL.md'), 'utf8')).toContain('# ゆき')

    const again = await executeRavu(home, [
      'character',
      'add',
      'preset:koi',
      '--name',
      'Yuki',
    ])
    expect(again.code).toBe(1)
    expect(again.stderr).toContain('A character called \'yuki\' is already installed.')
  })

  it('reports a source that has no character', async () => {
    const home = makeHome()
    const source = mkdtempSync(join(tmpdir(), 'ravu-character-source-'))
    try {
      writeSource(source, 'plain', false)

      const added = await executeRavu(home, ['character', 'add', source])

      expect(added.code).toBe(1)
      expect(added.stderr).toContain(`Nothing in ${source} is a character.`)
    }
    finally {
      rmSync(source, { force: true, recursive: true })
      removeHome(home)
    }
  })

  it('refuses to use or remove a character that is not installed', async () => {
    const home = makeHome()
    try {
      const used = await executeRavu(home, ['character', 'use', 'missing'])
      expect(used.code).toBe(1)
      expect(used.stderr).toContain('No character named \'missing\' is installed.')

      const removed = await executeRavu(home, ['character', 'remove', 'missing'])
      expect(removed.code).toBe(1)
      expect(removed.stderr).toContain('No character named \'missing\' is installed.')
    }
    finally {
      removeHome(home)
    }
  })

  it('keeps the rest of the config when it chooses a character', async () => {
    const home = makeHome()
    try {
      writeConfig(home, {
        model: {
          apiKey: 'test-key',
          baseURL: 'http://127.0.0.1:1/v1/',
          model: 'scripted',
        },
        timeZone: 'Asia/Tokyo',
      })
      const source = mkdtempSync(join(tmpdir(), 'ravu-character-source-'))
      try {
        writeSource(source, 'tess', true)
        await executeRavu(home, ['character', 'add', source])
        expect((await executeRavu(home, ['character', 'use', 'tess'])).code).toBe(0)
      }
      finally {
        rmSync(source, { force: true, recursive: true })
      }

      expect(Bun.TOML.parse(readFileSync(join(home, 'config.toml'), 'utf8'))).toMatchObject({
        character: 'tess',
        model: 'scripted',
        time_zone: 'Asia/Tokyo',
      })
    }
    finally {
      removeHome(home)
    }
  })
})
