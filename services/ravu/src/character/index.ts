import type { RavuHome } from '../config'

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { parseSkill, readRavuYaml } from '@ravu/core'

import { writeConfigFile } from '../config'
import { addSkills, listSkills, removeSkills } from '../skills'
import { presets } from './presets.generated'

export interface Character {
  folder: string
  path: string
  plugins: Record<string, Record<string, unknown>>
  text: string
}

export interface ListedCharacter {
  description: string
  name: string
}

const charactersDirectory = (home: RavuHome): string => join(home.config, 'characters')

const characterFolder = (home: RavuHome, name: string): string =>
  join(charactersDirectory(home), '.agents', 'skills', name)

const isCharacter = (folder: string): boolean =>
  Object.hasOwn(readRavuYaml(join(folder, 'agents', 'ravu.yaml')), 'character')

export const readCharacter = (home: RavuHome, name: string | undefined): Character => {
  if (name === undefined)
    throw new Error('No character is chosen. Run `ravu character`.')
  const folder = characterFolder(home, name)
  const skill = join(folder, 'SKILL.md')
  if (!existsSync(skill))
    throw new Error(`The character '${name}' is not installed. Run \`ravu character list\`.`)
  const path = join(folder, 'agents', 'ravu.yaml')
  const plugins = readRavuYaml(path)
  delete plugins.character
  return {
    folder,
    path,
    plugins,
    text: parseSkill(readFileSync(skill, 'utf8'), folder).body,
  }
}

const charactersIn = async (directory: string): Promise<ListedCharacter[]> =>
  (await listSkills(directory))
    .filter(skill => isCharacter(skill.path))
    .map(({ description, name }) => ({ description, name }))
    .toSorted((left, right) => left.name.localeCompare(right.name))

export const listCharacters = async (home: RavuHome): Promise<ListedCharacter[]> =>
  charactersIn(charactersDirectory(home))

const installCharacters = async (directory: string, source: string, only?: readonly string[]): Promise<ListedCharacter[]> => {
  const installed = await addSkills(directory, source, 'character', only)
  const characters = (await charactersIn(directory)).filter(character => installed.includes(character.name))
  if (characters.length === 0)
    throw new Error(`Nothing in ${source} is a character.`)
  return characters
}

export const addCharacters = async (home: RavuHome, source: string, only?: readonly string[]): Promise<string[]> =>
  (await installCharacters(charactersDirectory(home), source, only)).map(character => character.name)

export const listSource = async (source: string): Promise<ListedCharacter[]> => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-source-'))
  try {
    return await installCharacters(directory, source)
  }
  finally {
    rmSync(directory, { force: true, recursive: true })
  }
}

export const useCharacter = async (home: RavuHome, name: string): Promise<void> => {
  const characters = await listCharacters(home)
  if (!characters.some(character => character.name === name))
    throw new Error(`No character named '${name}' is installed.`)
  writeConfigFile(join(home.config, 'config.toml'), { character: name })
}

export const removeCharacter = async (home: RavuHome, name: string): Promise<void> => {
  await removeSkills(charactersDirectory(home), name, 'character')
}

export interface ListedPreset {
  code: string
  description: string
}

export const listPresets = (): ListedPreset[] =>
  presets.map(preset => ({
    code: preset.code,
    description: parseSkill(preset.files['SKILL.md'], preset.code).description ?? '',
  }))

export const characterId = (name: string): string =>
  name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-')

export const installPreset = async (home: RavuHome, code: string, name: string, id: string): Promise<string> => {
  const preset = presets.find(candidate => candidate.code === code)
  if (preset === undefined)
    throw new Error(`No built-in character '${code}'. Run \`ravu character list\`.`)
  if (id === '' || characterId(id) !== id)
    throw new Error(`'${id}' is not an ID: use lowercase letters, digits and hyphens.`)
  if ((await listCharacters(home)).some(character => character.name === id))
    throw new Error(`A character called '${id}' is already installed.`)
  const source = mkdtempSync(join(tmpdir(), 'ravu-preset-'))
  try {
    for (const [file, text] of Object.entries(preset.files)) {
      const path = join(source, id, file)
      mkdirSync(dirname(path), { recursive: true })
      const named = text.replaceAll('{{name}}', name)
      writeFileSync(path, file === 'SKILL.md'
        ? named.replace(/^name: .*$/m, `name: ${id}`)
        : named)
    }
    const [installed] = await addCharacters(home, join(source, id))
    return installed
  }
  finally {
    rmSync(source, { force: true, recursive: true })
  }
}
