import type { Manifests } from '@ravu/core'

import type { ConfigFile, McpServerConfig } from '../config'
import type { Plugin, PluginManifest, Program } from './plugins'

import process from 'node:process'

import { resolve } from 'node:path'

const normalizeServer = (server: McpServerConfig, plugin: Plugin | undefined, program: Program): McpServerConfig => {
  if ('url' in server)
    return server
  const environment = Object.fromEntries(Object.entries(server.env ?? {}).map(([key, value]) => [
    key,
    String(value),
  ]))
  let args = server.args ?? []
  let command = server.command
  if (plugin?.builtIn === true && command === 'ravu') {
    command = program.command
    args = [
      ...program.args,
      ...args,
    ]
  }
  else if (command === 'bun') {
    command = process.execPath
    environment.BUN_BE_BUN = '1'
  }
  const cwd = plugin === undefined || plugin.builtIn
    ? server.cwd
    : resolve(plugin.dir, server.cwd ?? '.')
  return {
    ...server,
    args,
    command,
    env: environment,
    ...(cwd !== undefined && { cwd }),
  }
}

const normalizedServers = (plugin: Plugin, manifest: PluginManifest, program: Program, configNames: Set<string>): Record<string, McpServerConfig> | undefined => {
  if (manifest.mcpServers === undefined)
    return undefined
  const entries = Object.entries(manifest.mcpServers)
    .filter(([name]) => !configNames.has(name))
    .map(([name, server]) => [
      name,
      normalizeServer(server, plugin, program),
    ] as const)
  return Object.fromEntries(entries)
}

const manifestForPlugin = (plugin: Plugin, program: Program, configNames: Set<string>): Record<string, unknown> => {
  const manifest: PluginManifest = { ...plugin.manifest }
  const servers = normalizedServers(plugin, manifest, program, configNames)
  if (servers !== undefined)
    manifest.mcpServers = servers
  if (manifest.skills !== undefined)
    manifest.skills = manifest.skills.map(path => resolve(plugin.dir, path))
  return manifest
}

export const manifestsFor = (plugins: Plugin[], config: ConfigFile['mcpServers'], program: Program): Manifests => {
  const configServers: Record<string, McpServerConfig> = {}
  for (const [name, server] of Object.entries(config))
    configServers[name] = normalizeServer(server, undefined, program)
  const configNames = new Set(Object.keys(configServers))
  const manifests = Object.fromEntries(plugins.map(plugin => [
    plugin.name,
    manifestForPlugin(plugin, program, configNames),
  ]))
  if (Object.keys(configServers).length > 0)
    manifests.mcp = { mcpServers: configServers }
  return manifests
}
