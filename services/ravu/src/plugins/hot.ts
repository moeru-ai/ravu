import type { Manifests, RavuHost } from '@ravu/core'

import type { RavuHome } from '../config'
import type { Plugin, Program } from './plugins'

import { mkdirSync, watch } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { errorMessageFrom } from '@moeru/std/error'

import { readCharacter } from '../character'
import { loadConfig } from '../config'
import { manifestsFor } from './manifests'
import { loadPlugins, pluginModuleOptions } from './plugins'

export interface HotReload {
  close: () => void
}

export interface HotReloadOptions {
  home: RavuHome
  host: RavuHost
  manifests: Manifests
  plugins: Plugin[]
  program: Program
  workspace: string
}

const DEBOUNCE_MS = 100

const syncManifests = (current: Manifests, next: Manifests): void => {
  for (const name of Object.keys(current)) {
    if (next[name] === undefined)
      delete current[name]
  }
  Object.assign(current, next)
}

export const createHotReload = ({ home, host, manifests, program, workspace, ...initial }: HotReloadOptions): HotReload => {
  let installed = new Map(initial.plugins.map(plugin => [plugin.name, plugin]))
  const modules = new Set(initial.plugins
    .filter(plugin => plugin.module !== undefined || plugin.bundle?.plugin !== undefined)
    .map(plugin => plugin.name))

  const applyModules = async (plugins: Plugin[], previous: Map<string, Plugin>): Promise<void> => {
    const wanted = plugins.filter(plugin => plugin.module !== undefined || plugin.bundle?.plugin !== undefined)
    for (const name of modules) {
      if (wanted.some(plugin => plugin.name === name))
        continue
      await host.remove(name).then(
        () => modules.delete(name),
        (error: unknown) => console.warn(`[ravu/hot] the plugin '${name}' failed to remove:`, errorMessageFrom(error)),
      )
    }
    for (const plugin of wanted) {
      const before = previous.get(plugin.name)
      const changed = modules.has(plugin.name) && before !== undefined && !isDeepStrictEqual(before.options, plugin.options)
      if (changed) {
        try {
          await host.remove(plugin.name)
          modules.delete(plugin.name)
        }
        catch (error) {
          console.warn(`[ravu/hot] the plugin '${plugin.name}' failed to reload:`, errorMessageFrom(error))
          continue
        }
      }
      if (modules.has(plugin.name))
        continue
      try {
        const [loaded] = await pluginModuleOptions([plugin])
        await host.add(plugin.name, loaded.module, loaded.options)
        modules.add(plugin.name)
      }
      catch (error) {
        console.warn(`[ravu/hot] the plugin '${plugin.name}' failed to install:`, errorMessageFrom(error))
      }
    }
  }

  const reconcile = async (): Promise<void> => {
    const loaded = loadConfig(home)
    const { config, secrets } = loaded
    const character = readCharacter(home, config.character)
    const previous = installed
    const plugins = loadPlugins({
      character,
      environment: loaded.environment,
      home,
      pluginsConfig: config.plugins,
      secrets,
      workspace,
    }).map((plugin) => {
      const current = previous.get(plugin.name)
      if (current?.version === undefined || isDeepStrictEqual([current.version, current.bundle], [plugin.version, plugin.bundle]))
        return plugin
      console.warn(`[ravu/hot] restart RAVU to use the new version of '${plugin.name}'.`)
      return current
    })
    installed = new Map(plugins.map(plugin => [plugin.name, plugin]))
    syncManifests(manifests, manifestsFor(plugins, config.mcpServers, program))
    await applyModules(plugins, previous)
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let running = Promise.resolve()
  const schedule = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      running = running
        .then(reconcile)
        .catch((error: unknown) => console.warn('[ravu/hot] a reload failed:', errorMessageFrom(error)))
    }, DEBOUNCE_MS)
  }

  const directory = join(home.data, 'plugins', 'dist')
  mkdirSync(directory, { recursive: true })
  const watchers = [
    watch(directory, schedule),
    watch(home.config, schedule),
  ]

  return {
    close: () => {
      clearTimeout(timer)
      for (const watcher of watchers)
        watcher.close()
    },
  }
}
