import type { SetupFlags, SetupTerminal } from '@ravu/setup'

import type { RavuHome } from '../config'

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { log, select, text } from '@clack/prompts'
import { chatProviders } from '@ravu/providers'
import { ask } from '@ravu/setup'

import { addCharacters, characterId, installPreset, listCharacters, listPresets } from '../character'
import { readConfigFile, writeConfigFile } from '../config'
import { connectCommand } from './connect'
import { modelCommand } from './model'

interface Answers {
  character: string
  timeZone: string
}

const isTimeZone = (value: string): boolean => {
  try {
    const formatter = new Intl.DateTimeFormat(undefined, { timeZone: value })
    return formatter.resolvedOptions().timeZone !== ''
  }
  catch {
    return false
  }
}

const askTimeZone = async (terminal: SetupTerminal, keep: string): Promise<string> =>
  ask(text({
    ...terminal,
    defaultValue: keep,
    message: 'Time zone',
    placeholder: keep,
    validate: value => value === undefined || value === '' || isTimeZone(value)
      ? undefined
      : `Unknown time zone ${value}.`,
  }))

const askPreset = async (terminal: SetupTerminal, home: RavuHome, code: string, taken: readonly string[]): Promise<string> => {
  const free = (id: string): string | undefined => taken.includes(id)
    ? `A character called '${id}' is already installed.`
    : undefined
  const name = await ask(text({
    ...terminal,
    message: 'Her name',
    validate: value => value === undefined || value.trim() === ''
      ? 'She needs a name.'
      : characterId(value) === ''
        ? undefined
        : free(characterId(value)),
  }))
  const id = characterId(name) !== ''
    ? characterId(name)
    : await ask(text({
        ...terminal,
        message: 'A short ID for her files, in Latin letters',
        validate: value => value === undefined || characterId(value) !== value || value === ''
          ? 'Use lowercase letters, digits and hyphens.'
          : free(value),
      }))
  return installPreset(home, code, name.trim(), id)
}

const askCharacter = async (terminal: SetupTerminal, home: RavuHome, current: string | undefined): Promise<string> => {
  const installed = await listCharacters(home)
  const presets = listPresets()
  const choice = await ask(select({
    ...terminal,
    initialValue: installed.some(character => character.name === current)
      ? current
      : installed[0]?.name ?? `preset:${presets[0]?.code}`,
    message: 'Character',
    options: [
      ...installed.map(character => ({
        hint: character.description,
        label: character.name,
        value: character.name,
      })),
      ...presets.map(preset => ({
        hint: 'built in; you name her',
        label: preset.description,
        value: `preset:${preset.code}`,
      })),
      { hint: 'install one from a repository, URL or directory', label: 'add from a source', value: 'add' },
    ],
  }))
  if (choice.startsWith('preset:'))
    return askPreset(terminal, home, choice.slice('preset:'.length), installed.map(character => character.name))
  if (choice !== 'add')
    return choice
  const source = await ask(text({
    ...terminal,
    message: 'Source of the character',
    validate: value => value === undefined || value === ''
      ? 'A source is needed.'
      : undefined,
  }))
  const added = await addCharacters(home, source)
  if (added.length === 1)
    return added[0]
  return ask(select({
    ...terminal,
    message: 'Character',
    options: added.map(name => ({ label: name, value: name })),
  }))
}

const writeAnswers = (home: RavuHome, answers: Answers): void => {
  const configPath = join(home.config, 'config.toml')
  const current = existsSync(configPath)
    ? readConfigFile(configPath)
    : undefined
  writeConfigFile(configPath, {
    ...(current?.character !== answers.character && { character: answers.character }),
    ...(current?.timeZone !== answers.timeZone && { time_zone: answers.timeZone }),
  })
}

export interface CoreSetupFlags extends SetupFlags {
  character?: string
  plugins?: readonly string[]
  timeZone?: string
}

export interface CoreStepOptions {
  fetch: typeof globalThis.fetch
  flags?: CoreSetupFlags
  terminal: SetupTerminal
}

const modelProviderOf = (flags: CoreSetupFlags): string | undefined => {
  const provider = flags.provider?.find(name => chatProviders().some(candidate => candidate.name === name))
  if (provider !== undefined)
    return provider
  return flags.baseUrl === undefined
    ? undefined
    : 'custom'
}

const characterOf = async (home: RavuHome, terminal: SetupTerminal, current: string | undefined, flags: CoreSetupFlags): Promise<string> => {
  if (flags.character === undefined)
    return askCharacter(terminal, home, current)
  if (!(await listCharacters(home)).some(candidate => candidate.name === flags.character))
    throw new Error(`The character '${flags.character}' is not installed. Run \`ravu character list\`.`)
  return flags.character
}

export const coreStep = async (home: RavuHome, { fetch, flags = {}, terminal }: CoreStepOptions): Promise<void> => {
  const configPath = join(home.config, 'config.toml')
  const config = existsSync(configPath)
    ? readConfigFile(configPath)
    : undefined
  const modelProvider = modelProviderOf(flags)
  await connectCommand(home, {
    ...(flags.baseUrl !== undefined && { baseUrl: flags.baseUrl }),
    fetch,
    ...(flags.model !== undefined && { model: flags.model }),
    ...(modelProvider !== undefined && { provider: modelProvider }),
    terminal,
  })
  await modelCommand(home, {
    fetch,
    ...(modelProvider !== undefined && flags.model !== undefined && { reference: `${modelProvider}/${flags.model}` }),
    terminal,
  })
  const timeZone = config?.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone
  const character = await characterOf(home, terminal, config?.character, flags)
  if (flags.timeZone !== undefined && !isTimeZone(flags.timeZone))
    throw new Error(`Unknown time zone ${flags.timeZone}.`)
  const answers = {
    character,
    timeZone: flags.timeZone ?? await askTimeZone(terminal, timeZone),
  }
  writeAnswers(home, answers)
  log.success(`Wrote ${configPath}.`, { output: terminal.output })
}
