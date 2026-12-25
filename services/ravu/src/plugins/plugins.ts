import type { PluginModule } from '@ravu/core'
import type { Entry } from '@ravu/journal'
import type { SetupModule } from '@ravu/setup'

import type { Character } from '../character'
import type { ConfigFile, RavuHome } from '../config'
import type { BundleEntry, BundleFiles } from './bundles'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { z } from 'zod'

import { expandValue, mcpServerConfigSchema, pluginOptions } from '../config'
import { builtInPlugins as generatedPlugins } from './builtin-plugins.generated'
import { bundlesDirectory, readBundleIndex } from './bundles'

export interface Plugin {
  builtIn: boolean
  bundle?: BundleFiles
  command?: () => Promise<PluginCommand>
  dir: string
  embeddedSkills?: Record<string, Record<string, string>>
  manifest: PluginManifest
  module?: PluginModule
  name: string
  options?: unknown
  setup?: () => Promise<SetupModule>
  status?: () => Promise<PluginStatus>
  version?: string
}

export interface PluginCommand {
  default: (args: string[], context: PluginCommandContext) => Promise<void>
}

export interface PluginCommandContext {
  /** Her data home, where the Journal, the runtime pid file and the plugin data live. */
  home: string
  /** The process id while she runs, or `undefined` while she does not. */
  runningPid: number | undefined
}

export interface PluginStatus {
  status: (state: readonly Entry[]) => string | undefined
}

const serviceManifestSchema = z.looseObject({
  command: z.string().optional(),
  default: z.boolean().optional(),
  mcpServers: z.record(z.string(), mcpServerConfigSchema).optional(),
  plugin: z.string().optional(),
  setup: z.string().optional(),
  skills: z.array(z.string()).optional(),
  status: z.string().optional(),
})

export type PluginManifest = Record<string, unknown> & z.infer<typeof serviceManifestSchema>

export interface Program {
  args: string[]
  command: string
}

export const installedManifest = (value: unknown, where: string): PluginManifest => {
  const parsed = serviceManifestSchema.safeParse(value)
  if (!parsed.success)
    throw new Error(`Invalid plugin manifest at ${where}:\n${z.prettifyError(parsed.error)}`)
  return parsed.data
}

export const installedDependencies = (home: string): Record<string, string> => {
  const path = join(home, 'plugins', 'package.json')
  if (!existsSync(path))
    return {}
  return (JSON.parse(readFileSync(path, 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {}
}

const builtInPlugins = (): Plugin[] => generatedPlugins.map(plugin => ({
  builtIn: true,
  ...(plugin.command === undefined
    ? {}
    : { command: plugin.command }),
  dir: import.meta.dirname,
  ...(plugin.skills === undefined
    ? {}
    : { embeddedSkills: plugin.skills }),
  manifest: serviceManifestSchema.parse(plugin.manifest),
  ...(plugin.module === undefined
    ? {}
    : { module: plugin.module }),
  name: plugin.name,
  ...(plugin.setup === undefined
    ? {}
    : { setup: plugin.setup }),
  ...(plugin.status === undefined
    ? {}
    : { status: plugin.status }),
}))

const readInstalledPlugins = (home: string): Plugin[] => Object.keys(installedDependencies(home))
  .sort((a, b) => a.localeCompare(b))
  .flatMap((name) => {
    const dir = join(home, 'plugins', 'node_modules', name)
    const packagePath = join(dir, 'package.json')
    const { ravu: manifest } = JSON.parse(readFileSync(packagePath, 'utf8')) as { ravu?: unknown }
    if (manifest === undefined)
      return []
    const parsed = installedManifest(manifest, packagePath)
    const { command, setup, status } = parsed
    return [
      {
        builtIn: false,
        ...(command === undefined
          ? {}
          : {
              command: async (): Promise<PluginCommand> => import(pathToFileURL(join(dir, command)).href) as Promise<PluginCommand>,
            }),
        dir,
        manifest: parsed,
        name,
        ...(setup === undefined
          ? {}
          : {
              setup: async (): Promise<SetupModule> => import(pathToFileURL(join(dir, setup)).href) as Promise<SetupModule>,
            }),
        ...(status === undefined
          ? {}
          : {
              status: async (): Promise<PluginStatus> => import(pathToFileURL(join(dir, status)).href) as Promise<PluginStatus>,
            }),
      },
    ]
  })

export const allPlugins = (home: RavuHome): Plugin[] => {
  const builtIns = builtInPlugins()
  const names = new Set(builtIns.map(plugin => plugin.name))
  return [
    ...builtIns,
    ...readInstalledPlugins(home.data).filter(plugin => !names.has(plugin.name)),
  ]
}

const withEmbeddedSkills = (plugin: Plugin, home: string): Plugin => {
  if (plugin.embeddedSkills === undefined)
    return plugin
  const dir = join(home, 'runtime', 'builtin-skills', plugin.name)
  for (const [path, files] of Object.entries(plugin.embeddedSkills)) {
    for (const [name, text] of Object.entries(files)) {
      const file = join(dir, path, name)
      if (existsSync(file) && readFileSync(file, 'utf8') === text)
        continue
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
  }
  return {
    ...plugin,
    dir,
    manifest: {
      ...plugin.manifest,
      skills: Object.keys(plugin.embeddedSkills),
    },
  }
}

export const isEnabled = (plugin: Plugin, plugins: ConfigFile['plugins']): boolean => {
  const configured = plugins[plugin.name] ?? plugin.manifest.default ?? true
  return typeof configured === 'object'
    ? configured.enabled !== false
    : configured
}

export interface LoadPluginsOptions {
  character: Character
  environment?: Record<string, string | undefined>
  home: RavuHome
  pluginsConfig: ConfigFile['plugins']
  secrets: Set<string>
  workspace: string
}

export const loadPlugins = ({ character, environment = {}, home, pluginsConfig, secrets, workspace }: LoadPluginsOptions): Plugin[] => {
  const index = readBundleIndex(home.data)
  const installed = allPlugins(home)
  const installedNames = new Set(installed.map(plugin => plugin.name))
  for (const name of Object.keys(character.plugins)) {
    if (!installedNames.has(name) && name !== 'mcp' && name !== 'skills')
      throw new Error(`The character at ${character.path} has a section '${name}' for a plugin that is not installed.`)
  }
  return installed
    .filter(plugin => isEnabled(plugin, pluginsConfig))
    .map(plugin => withEmbeddedSkills(plugin, home.data))
    .map((plugin) => {
      const options = {
        ...pluginOptions(pluginsConfig[plugin.name]),
        ...character.plugins[plugin.name],
      }
      const entry: BundleEntry | undefined = index[plugin.name]
      const bundle: BundleFiles | undefined = entry?.plugin === undefined
        ? undefined
        : {
            plugin: join(bundlesDirectory(home.data), entry.plugin),
          }
      return {
        ...plugin,
        ...(bundle !== undefined && { bundle }),
        ...(Object.keys(options).length > 0 && { options }),
        manifest: serviceManifestSchema.parse(expandValue(plugin.manifest, {
          configHome: home.config,
          environment,
          home: home.data,
          secrets,
          workspace,
        })),
        version: entry?.version,
      }
    })
}

export const pluginModuleOptions = async (plugins: Plugin[]): Promise<{ module: PluginModule, name: string, options?: unknown }[]> => {
  const modules: { module: PluginModule, name: string, options?: unknown }[] = []
  for (const plugin of plugins) {
    if (plugin.module !== undefined) {
      modules.push({ module: plugin.module, name: plugin.name, options: plugin.options })
      continue
    }
    if (plugin.bundle?.plugin === undefined)
      continue
    const module = await import(pathToFileURL(plugin.bundle.plugin).href) as { default: PluginModule }
    modules.push({ module: module.default, name: plugin.name, options: plugin.options })
  }
  return modules
}
