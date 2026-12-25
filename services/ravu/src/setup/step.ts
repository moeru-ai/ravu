import type { SetupConfig, SetupContext, SetupFlags, SetupTerminal } from '@ravu/setup'

import type { RavuHome } from '../config'

import process from 'node:process'

import { join } from 'node:path'

import { createSetupContext } from '@ravu/setup'
import { writeSecret } from '@ravu/setup/home'

import { pluginOptions, readFileConfig, readSecretsFile, writeConfigFile } from '../config'
import { setPluginEnabled } from '../plugins'
import { connectCommand } from './connect'

export interface SetupStepOptions {
  fetch: typeof globalThis.fetch
  flags: SetupFlags
  force: boolean
  terminal: SetupTerminal
}

export const setupContext = (home: RavuHome, options: SetupStepOptions): SetupContext => {
  const configPath = join(home.config, 'config.toml')
  const secretsPath = join(home.config, 'secrets.env')
  const config: SetupConfig = {
    environment: {
      ...process.env,
      ...readSecretsFile(secretsPath),
    },
    options: plugin => pluginOptions(readFileConfig(configPath).plugins[plugin]),
    set: keys => writeConfigFile(configPath, keys),
    setEnabled: (plugin, enabled) => setPluginEnabled(home, plugin, enabled),
    setOptions: (plugin, options) => {
      const { plugins } = readFileConfig(configPath)
      const configured = plugins[plugin]
      writeConfigFile(configPath, {
        plugins: {
          ...plugins,
          [plugin]: {
            ...(typeof configured === 'object'
              ? configured
              : {}),
            ...options,
          },
        },
      })
    },
    setSecret: (name, value) => {
      writeSecret(secretsPath, name, value)
      config.environment[name] = value
    },
  }
  return createSetupContext({
    config,
    connect: async (provider) => {
      await connectCommand(home, {
        fetch: options.fetch,
        provider,
        terminal: options.terminal,
      })
      Object.assign(config.environment, readSecretsFile(secretsPath))
    },
    flags: options.flags,
    force: options.force,
    home,
    terminal: options.terminal,
  })
}
