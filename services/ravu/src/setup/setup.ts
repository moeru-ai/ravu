import type { SetupTerminal } from '@ravu/setup'

import type { RavuHome } from '../config'
import type { Plugin, Program } from '../plugins'
import type { CoreSetupFlags } from './core'
import type { SetupStepOptions } from './step'

import { join } from 'node:path'

import { intro, log, multiselect, outro } from '@clack/prompts'
import { ask } from '@ravu/setup'

import { readConfigFile } from '../config'
import { allPlugins, isEnabled, setPluginEnabled } from '../plugins'
import { installService } from '../service'
import { check as browserCheck, step as browserStep, installAgentBrowserSkill, localShell } from './browser'
import { coreStep } from './core'
import { doctor, requiredToolChecks } from './doctor'
import { setupContext } from './step'

export interface SetupOptions {
  fetch?: typeof globalThis.fetch
  flags?: CoreSetupFlags
  force?: boolean
  plugin?: string
  service?: boolean
  terminal?: SetupTerminal
}

const CHAT_PLUGINS = [
  { label: 'Telegram', name: 'telegram' },
  { label: 'Discord, Slack or Matrix', name: 'ravuchat' },
] as const

const askPlatforms = async (home: RavuHome, terminal: SetupTerminal): Promise<void> => {
  const chosen = await ask(multiselect({
    ...terminal,
    initialValues: ['telegram'],
    message: 'Where she talks',
    options: CHAT_PLUGINS.map(({ label, name }) => ({ label, value: name })),
    required: true,
  }))
  for (const { name } of CHAT_PLUGINS)
    setPluginEnabled(home, name, chosen.includes(name))
}

const askEnabled = async (home: RavuHome, terminal: SetupTerminal, flags: CoreSetupFlags): Promise<void> => {
  const plugins = allPlugins(home)
  const { plugins: configured } = readConfigFile(join(home.config, 'config.toml'))
  if (flags.plugins === undefined && Object.keys(configured).length === 0) {
    await askPlatforms(home, terminal)
    return
  }
  const chosen = flags.plugins ?? await ask(multiselect({
    ...terminal,
    initialValues: plugins.filter(plugin => isEnabled(plugin, configured)).map(plugin => plugin.name),
    message: 'Plugins',
    options: plugins.map(plugin => ({
      hint: typeof plugin.manifest.description === 'string'
        ? plugin.manifest.description
        : plugin.builtIn
          ? 'built-in'
          : 'package',
      label: plugin.name,
      value: plugin.name,
    })),
    required: false,
  }))
  for (const name of chosen) {
    if (!plugins.some(plugin => plugin.name === name))
      throw new Error(`Unknown plugin '${name}'.`)
  }
  for (const plugin of plugins) {
    const enabled = chosen.includes(plugin.name)
    if (enabled !== isEnabled(plugin, configured))
      setPluginEnabled(home, plugin.name, enabled)
  }
}

const greeting = (home: RavuHome): string => {
  const { plugins: configured } = readConfigFile(join(home.config, 'config.toml'))
  const on = (name: string): boolean => allPlugins(home).some(plugin => plugin.name === name && isEnabled(plugin, configured))
  if (on('telegram'))
    return 'she answers on Telegram, starting with the message you sent her bot'
  if (on('ravuchat'))
    return 'say hi to her on Discord, Slack or Matrix'
  return 'she has no chat platform; turn one on with `ravu setup`'
}

const runStep = async (home: RavuHome, plugin: Plugin, options: SetupStepOptions): Promise<boolean> => {
  const setup = await plugin.setup?.()
  if (setup === undefined)
    return false
  const context = setupContext(home, options)
  const result = await setup.check(context)
  if (!options.force && result.status === 'pass')
    return false
  await setup.step(context)
  return true
}

const runNamed = async (home: RavuHome, name: string, options: SetupStepOptions): Promise<void> => {
  const plugin = allPlugins(home).find(candidate => candidate.name === name)
  if (plugin === undefined)
    throw new Error(`Unknown plugin '${name}'.`)
  if (plugin.setup === undefined)
    throw new Error(`The plugin '${name}' has nothing to ask.`)
  if (!await runStep(home, plugin, options))
    log.info(`${name} is already set up.`, { output: options.terminal.output })
}

const runEnabled = async (home: RavuHome, options: SetupStepOptions): Promise<void> => {
  const plugins = allPlugins(home)
  const done = new Set<string>()
  for (const plugin of plugins) {
    const { plugins: configured } = readConfigFile(join(home.config, 'config.toml'))
    if (!isEnabled(plugin, configured) || done.has(plugin.name))
      continue
    done.add(plugin.name)
    await runStep(home, plugin, options)
  }
}

const runBrowser = async (home: RavuHome, options: SetupStepOptions): Promise<void> => {
  const { plugins } = readConfigFile(join(home.config, 'config.toml'))
  const context = setupContext(home, options)
  if (!localShell(plugins.shell)) {
    const docker = plugins['shell-docker']
    if (typeof docker !== 'object' || docker.display !== true)
      return
    await installAgentBrowserSkill(home, context)
    return
  }
  if (!options.force && (await browserCheck(home)).status === 'pass')
    return
  await browserStep(context)
}

export const setup = async (home: RavuHome, program: Program, options: SetupOptions = {}): Promise<void> => {
  const terminal = options.terminal ?? {}
  const fetch = options.fetch ?? globalThis.fetch
  const stepOptions: SetupStepOptions = {
    fetch,
    flags: options.flags ?? {},
    force: options.force === true,
    terminal,
  }

  intro('ravu setup', { output: terminal.output })
  if (options.plugin !== undefined) {
    await runNamed(home, options.plugin, stepOptions)
    outro('done', { output: terminal.output })
    return
  }

  const missingTools = requiredToolChecks().filter(check => check.status === 'fail')
  if (missingTools.length > 0) {
    for (const check of missingTools)
      log.error(`${check.name}: ${check.detail}\nfix: ${check.fix}`, { output: terminal.output })
    throw new Error('Required tools are missing. Install them and run ravu setup again.')
  }

  await coreStep(home, { fetch, flags: options.flags ?? {}, terminal })
  await askEnabled(home, terminal, options.flags ?? {})
  await runEnabled(home, stepOptions)
  await runBrowser(home, stepOptions)

  const passed = await doctor(home, terminal.output, fetch)
  if (!passed)
    throw new Error('The checks above failed, so the service was not installed. Fix them and run ravu setup again.')
  if (options.service === false) {
    outro(`start her with \`ravu serve\`; ${greeting(home)}`, { output: terminal.output })
    return
  }
  installService(program, terminal.output)
  outro(greeting(home), { output: terminal.output })
}
