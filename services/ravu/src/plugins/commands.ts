import type { ConfigFile, RavuHome } from '../config'
import type { BundleEntry } from './bundles'

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { pluginOptions, readConfigFile, readConfigTable, writeConfigFile } from '../config'
import { runningPid } from '../service'
import { buildBundle, readBundleIndex, runBun, setBundleIndexEntry } from './bundles'
import { allPlugins, installedDependencies, installedManifest, isEnabled } from './plugins'

const installedPackageName = (spec: string): string | undefined => {
  if (spec.startsWith('file:')) {
    const packagePath = join(resolve(spec.slice(5)), 'package.json')
    if (!existsSync(packagePath))
      return undefined
    return (JSON.parse(readFileSync(packagePath, 'utf8')) as { name: string }).name
  }
  if (spec.startsWith('@')) {
    const slash = spec.indexOf('/')
    if (slash === -1)
      return undefined
    const version = spec.indexOf('@', slash)
    return version === -1
      ? spec
      : spec.slice(0, version)
  }
  const version = spec.indexOf('@')
  return version === -1
    ? spec
    : spec.slice(0, version)
}

const bundleInstalledPackage = async (home: string, name: string): Promise<BundleEntry | undefined> => {
  const directory = join(home, 'plugins', 'node_modules', name)
  const packagePath = join(directory, 'package.json')
  const { ravu: manifest, version } = JSON.parse(readFileSync(packagePath, 'utf8')) as { ravu?: unknown, version?: string }
  if (manifest === undefined)
    return undefined
  const parsed = installedManifest(manifest, packagePath)
  const entry: BundleEntry = {
    version: version ?? '0.0.0',
  }
  if (parsed.plugin !== undefined)
    entry.plugin = await buildBundle(home, directory, parsed.plugin, name)
  return entry
}

export const bundleInstalledPlugin = async (home: string, name: string): Promise<void> => {
  setBundleIndexEntry(home, name, await bundleInstalledPackage(home, name))
}

export const addPlugin = async (home: RavuHome, packageName: string): Promise<void> => {
  const spec = packageName.startsWith('file:')
    ? `file:${resolve(packageName.slice(5))}`
    : packageName
  const known = installedPackageName(spec)
  await runBun(home.data, ['add', spec])
  const name = known ?? Object.entries(installedDependencies(home.data)).find(([, value]) => value === spec)?.[0]
  if (name === undefined)
    throw new Error(`Cannot tell which package '${spec}' installed.`)
  await bundleInstalledPlugin(home.data, name)
}

export const removePlugin = async (home: RavuHome, packageName: string): Promise<void> => {
  await runBun(home.data, ['remove', packageName])
  if (readBundleIndex(home.data)[packageName] === undefined)
    return
  setBundleIndexEntry(home.data, packageName, undefined)
}

export const setPluginEnabled = (home: RavuHome, name: string, enabled: boolean): void => {
  const path = join(home.config, 'config.toml')
  const plugins = readConfigTable(path).plugins as ConfigFile['plugins'] | undefined
  const options = pluginOptions(plugins?.[name])
  const table = enabled
    ? options
    : { ...options, enabled }
  writeConfigFile(path, {
    plugins: {
      ...plugins,
      [name]: Object.keys(options).length > 0
        ? table
        : enabled,
    },
  })
}

export const listPlugins = (home: RavuHome): string[] => {
  const config = readConfigFile(join(home.config, 'config.toml'))
  return allPlugins(home).map((plugin) => {
    const source = plugin.builtIn
      ? 'built-in'
      : 'package'
    const state = isEnabled(plugin, config.plugins)
      ? 'enabled'
      : 'disabled'
    return `${plugin.name}\t${source}\t${state}`
  })
}

export const runPluginCommand = async (home: RavuHome, name: string, args: string[]): Promise<void> => {
  const plugin = allPlugins(home).find(candidate => candidate.name === name)
  if (plugin === undefined)
    throw new Error(`Unknown plugin action or plugin '${name}'.`)
  if (plugin.command === undefined)
    throw new Error(`The plugin '${name}' has no command.`)
  const { default: command } = await plugin.command()
  await command(args, {
    home: home.data,
    runningPid: runningPid(home.data),
  })
}
