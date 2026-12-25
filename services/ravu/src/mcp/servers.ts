import type { SetupTerminal } from '@ravu/setup'

import type { ConfigFile, RavuHome } from '../config'

import process from 'node:process'

import { join } from 'node:path'

import { log, select, text } from '@clack/prompts'
import { checkServerName, ConnectorStore } from '@ravu/core/mcp'
import { ask } from '@ravu/setup'

import { isWebAddress, readConfigFile, writeConfigFile } from '../config'
import { allPlugins, isEnabled } from '../plugins'
import { runningPid } from '../service'

export interface AddOptions {
  command?: string[]
  env?: string[]
  header?: string[]
  terminal?: SetupTerminal
  url?: string
}

export interface ServerEntry {
  disabled: boolean
  name: string
  plugin?: string
  remote: boolean
  signedIn: boolean
  type: 'owner' | 'plugin'
  url?: string
}

type SignedIn = (name: string, url: string | undefined) => boolean

const configPath = (home: RavuHome): string => join(home.config, 'config.toml')

export const connectorStore = (home: RavuHome): ConnectorStore => new ConnectorStore(join(home.data, 'plugins', 'mcp'))

const ownerServers = (home: RavuHome): Record<string, unknown> => readConfigFile(configPath(home)).mcpServers

const writeServers = (home: RavuHome, servers: Record<string, unknown>): void => {
  writeConfigFile(configPath(home), {
    mcp_servers: Object.keys(servers).length === 0
      ? undefined
      : servers,
  })
}

const serverEntry = (fields: Omit<ServerEntry, 'remote' | 'url'>, url: string | undefined): ServerEntry => url === undefined
  ? { ...fields, remote: false }
  : { ...fields, remote: true, url }

const ownerEntries = (config: ConfigFile, names: Set<string>, signedIn: SignedIn): ServerEntry[] => {
  const entries: ServerEntry[] = []
  for (const [name, server] of Object.entries(config.mcpServers)) {
    names.add(name)
    const url = 'url' in server
      ? server.url
      : undefined
    entries.push(serverEntry({
      disabled: server.enabled === false,
      name,
      signedIn: signedIn(name, url),
      type: 'owner',
    }, url))
  }
  return entries
}

const pluginEntries = (home: RavuHome, config: ConfigFile, names: Set<string>, signedIn: SignedIn): ServerEntry[] => {
  const entries: ServerEntry[] = []
  for (const plugin of allPlugins(home)) {
    if (!isEnabled(plugin, config.plugins))
      continue
    const servers = plugin.manifest.mcpServers ?? {}
    for (const [name, server] of Object.entries(servers)) {
      if (names.has(name))
        continue
      names.add(name)
      const url = 'url' in server
        ? server.url
        : undefined
      entries.push(serverEntry({
        disabled: server.enabled === false,
        name,
        plugin: plugin.name,
        signedIn: signedIn(name, url),
        type: 'plugin',
      }, url))
    }
  }
  return entries
}

export const serverEntries = (home: RavuHome): ServerEntry[] => {
  const config = readConfigFile(configPath(home))
  const records = new Map(connectorStore(home).list().map(({ name, record }) => [name, record]))
  const signedIn = (name: string, url: string | undefined): boolean => {
    const record = records.get(name)
    return record?.tokens !== undefined && record.url === url
  }
  const names = new Set<string>()
  return [
    ...ownerEntries(config, names, signedIn),
    ...pluginEntries(home, config, names, signedIn),
  ].sort((left, right) => left.name.localeCompare(right.name))
}

export const warnRunning = (home: RavuHome, terminal: SetupTerminal, message: string): void => {
  const pid = runningPid(home.data)
  if (pid !== undefined)
    log.warn(`She is running as process ${pid}. ${message}`, { output: terminal.output })
}

const pairs = (values: string[] | undefined, what: string): Record<string, string> | undefined => {
  if (values === undefined || values.length === 0)
    return undefined
  return Object.fromEntries(values.map((value) => {
    const index = value.indexOf('=')
    if (index < 1)
      throw new Error(`A ${what} must be KEY=VALUE, not '${value}'.`)
    return [
      value.slice(0, index),
      value.slice(index + 1),
    ]
  }))
}

const splitCommand = (value: string): string[] =>
  value.trim().split(/\s+/).filter(part => part !== '')

const askKind = async (terminal: SetupTerminal): Promise<'local' | 'remote'> => ask(select({
  ...terminal,
  message: 'Server kind',
  options: [
    { label: 'remote (an address)', value: 'remote' },
    { label: 'local (a command)', value: 'local' },
  ],
}))

const askAddress = async (terminal: SetupTerminal): Promise<string> => ask(text({
  ...terminal,
  message: 'Server address',
  placeholder: 'https://example.com/mcp',
  validate: value => value === undefined || !isWebAddress(value)
    ? 'An http or https address is needed.'
    : undefined,
}))

const askCommand = async (terminal: SetupTerminal): Promise<string[]> => ask(text({
  ...terminal,
  message: 'Command to run, with its arguments',
  placeholder: 'npx -y @upstash/context7-mcp',
  validate: value => splitCommand(value ?? '').length === 0
    ? 'A command is needed.'
    : undefined,
})).then(splitCommand)

const serverTarget = async (terminal: SetupTerminal, options: AddOptions): Promise<{ command?: string[], url?: string }> => {
  if (options.url !== undefined && (options.command?.length ?? 0) > 0)
    throw new Error('Give either --url or a command after --, not both.')
  if (options.url !== undefined)
    return { url: options.url }
  if (options.command !== undefined && options.command.length > 0)
    return { command: options.command }
  return await askKind(terminal) === 'remote'
    ? { url: await askAddress(terminal) }
    : { command: await askCommand(terminal) }
}

const addRemote = (home: RavuHome, name: string, url: string, header: string[] | undefined): void => {
  if (!isWebAddress(url))
    throw new Error(`'${url}' is not an http or https address.`)
  const headers = pairs(header, 'header')
  writeServers(home, {
    ...ownerServers(home),
    [name]: {
      ...(headers !== undefined && { headers }),
      url,
    },
  })
}

const addLocal = (home: RavuHome, name: string, command: string[], env: string[] | undefined): void => {
  const [program, ...args] = command
  const environment = pairs(env, 'environment variable')
  writeServers(home, {
    ...ownerServers(home),
    [name]: {
      ...(args.length > 0 && { args }),
      command: program,
      ...(environment !== undefined && { env: environment }),
    },
  })
}

export const addCommand = async (home: RavuHome, name: string, options: AddOptions = {}): Promise<void> => {
  const terminal = options.terminal ?? {}
  checkServerName(name)
  const target = await serverTarget(terminal, options)
  if (target.url !== undefined) {
    if (options.env !== undefined && options.env.length > 0)
      throw new Error('--env works only with a local server.')
    addRemote(home, name, target.url, options.header)
  }
  else {
    if (options.header !== undefined && options.header.length > 0)
      throw new Error('--header works only with a remote server.')
    addLocal(home, name, target.command ?? [], options.env)
  }
  log.success(`Added '${name}'.`, { output: terminal.output })
}

export const listServers = (home: RavuHome, output?: { write: (text: string) => unknown }): void => {
  const write = (line: string): void => {
    (output ?? process.stdout).write(`${line}\n`)
  }
  const entries = serverEntries(home)
  if (entries.length === 0)
    write('No MCP servers.')
  for (const entry of entries) {
    const source = entry.type === 'plugin'
      ? `plugin ${entry.plugin}`
      : entry.type
    const state = entry.disabled
      ? 'disabled'
      : entry.remote && entry.signedIn
        ? 'signed in'
        : 'configured'
    write(`${entry.name}\t${source}\t${state}`)
  }
  const pid = runningPid(home.data)
  if (pid !== undefined)
    write(`She is running as process ${pid}. Sign-ins and connector changes apply when she restarts.`)
}

export const removeCommand = (home: RavuHome, name: string, options: { terminal?: SetupTerminal } = {}): void => {
  const terminal = options.terminal ?? {}
  const entry = serverEntries(home).find(candidate => candidate.name === name)
  if (entry === undefined)
    throw new Error(`Unknown MCP server '${name}'.`)
  if (entry.type === 'plugin')
    throw new Error(`'${name}' comes from the plugin '${entry.plugin}'. Disable or remove that plugin instead.`)
  if (entry.type === 'owner') {
    const servers = ownerServers(home)
    delete servers[name]
    writeServers(home, servers)
  }
  connectorStore(home).remove(name)
  log.success(`Removed '${name}'.`, { output: terminal.output })
}

export const logoutCommand = (home: RavuHome, name: string, options: { terminal?: SetupTerminal } = {}): void => {
  const terminal = options.terminal ?? {}
  const entry = serverEntries(home).find(candidate => candidate.name === name)
  if (entry === undefined)
    throw new Error(`Unknown MCP server '${name}'.`)
  const store = connectorStore(home)
  if (store.read(name)?.tokens === undefined)
    throw new Error(`'${name}' has no stored sign-in.`)
  store.remove(name)
  log.success(`Signed out of '${name}'.`, { output: terminal.output })
  warnRunning(home, terminal, 'Restart her to apply the sign-out.')
}
