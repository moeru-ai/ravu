import type { Entry, NewEntry } from '@ravu/journal'
import type { ExecutableTool } from '@xsai/text'

import type { Clock } from '../host/clock'
import type { Capability } from './connect'
import type { ConnectorStore } from './connector-store'
import type { TaskToolResult } from './tasks'
import type { McpOptions, McpServerConfig, McpSkill } from './types'

import { errorMessageFrom } from '@moeru/std/error'
import { z } from 'zod'

import { connectServer, listCapabilitySkills, listCapabilityTools } from './connect'
import { ConnectorProvider } from './connector-provider'
import { checkServerName, McpConfigError } from './names'

export interface Servers {
  capabilities: () => readonly Capability[]
  close: () => Promise<void>
  connect: (namespace: string, config: McpServerConfig) => Promise<void>
  connectInitial: (servers: Record<string, McpServerConfig>) => Promise<void>
  disconnect: (namespace: string) => Promise<void>
  erase: (entry: Entry<'erase'>) => Promise<void>
  instructions: () => string | undefined
  recordAvailable: (namespace: string) => Promise<void>
  recordUnavailable: (namespace: string, needsLogin?: boolean) => Promise<void>
  skills: () => McpSkill[]
  startEvents: () => void
  tools: () => ExecutableTool[]
}

export interface ServersOptions {
  clock: Clock
  mcp: McpOptions
  record: (entries: NewEntry[]) => Promise<unknown>
}

const argsSchema = z.record(z.string(), z.unknown())

export const enabledServers = (servers: Record<string, McpServerConfig>): Record<string, McpServerConfig> =>
  Object.fromEntries(Object.entries(servers).filter(([, server]) => server.enabled !== false))

export const resolveServers = (
  declared: Record<string, McpServerConfig>,
  store?: ConnectorStore,
): Record<string, McpServerConfig> => {
  const servers = enabledServers(declared)
  if (store === undefined)
    return servers
  for (const [name, configured] of Object.entries(servers)) {
    if (!('url' in configured))
      continue
    const stored = store.read(name)
    if (stored?.tokens === undefined || stored.url !== configured.url)
      continue
    servers[name] = {
      ...configured,
      authProvider: new ConnectorProvider(store, name, stored.url),
    }
  }
  return servers
}

export const createServers = ({ clock, mcp: options, record }: ServersOptions): Servers => {
  const capabilities: Capability[] = []
  const configs = new Map<string, McpServerConfig>()
  const eraseCalls = new Map<string, (args: Record<string, unknown>) => Promise<TaskToolResult>>()
  const instructions = new Map<string, string>()
  const reconnectTimers = new Map<string, unknown>()
  const tools: ExecutableTool[] = []
  let closed = false
  let live = false

  const recordUnavailable = async (namespace: string, needsLogin = false): Promise<void> => {
    await record([
      {
        data: {
          capability: namespace,
          text: needsLogin
            ? `${namespace} is unavailable and needs a new login.`
            : `${namespace} is unavailable.`,
        },
        kind: 'event',
      },
    ]).catch((error: unknown) => console.warn('[ravu/mcp] failed to record Capability going down:', error))
  }

  const recordAvailable = async (namespace: string): Promise<void> => {
    await record([
      {
        data: {
          capability: namespace,
          text: `${namespace} is available again.`,
        },
        kind: 'event',
      },
    ]).catch((error: unknown) => console.warn('[ravu/mcp] failed to record Capability coming back:', error))
  }

  const loginNeeded = (serverConfig: McpServerConfig, authFailed = false): boolean => {
    const provider = 'authProvider' in serverConfig
      ? serverConfig.authProvider
      : undefined
    const loginUrl = provider?.takeLoginUrl()
    return authFailed || loginUrl !== undefined
  }

  const closeCapability = async (capability: Capability): Promise<void> => {
    capability.closing = true
    await capability.events.stop().catch(() => {})
    await capability.taskSession.close().catch(() => {})
    await capability.flushTaskCancels().catch(() => {})
    await capability.client.close().catch(() => {})
  }

  const closeClient = async (namespace: string): Promise<void> => {
    const index = capabilities.findIndex(capability => capability.namespace === namespace)
    if (index === -1)
      return
    const [capability] = capabilities.splice(index, 1)
    await closeCapability(capability)
  }

  const detach = async (namespace: string): Promise<void> => {
    await closeClient(namespace)
    eraseCalls.delete(namespace)
    instructions.delete(namespace)
    tools.splice(0, tools.length, ...tools.filter(tool => !tool.name.startsWith(`${namespace}__`)))
  }

  const attach = async (namespace: string, serverConfig: McpServerConfig, onDown: (capability: Capability, needsLogin?: boolean) => void): Promise<void> => {
    if (capabilities.some(capability => capability.namespace === namespace))
      throw new McpConfigError(`ravu/mcp config: server '${namespace}' is already connected`)
    checkServerName(namespace)

    const capability = await connectServer(namespace, serverConfig, options, record, onDown)
    try {
      const { erase, tools: listed } = await listCapabilityTools(capability, options, onDown)
      capability.skills = await listCapabilitySkills(capability, options.callTimeoutMs)
      if (erase !== undefined)
        eraseCalls.set(namespace, erase)
      const others = tools.filter(tool => !tool.name.startsWith(`${namespace}__`))
      const names = new Set(others.map(tool => tool.name))
      for (const tool of listed) {
        if (names.has(tool.name))
          throw new McpConfigError(`ravu/mcp config: tool name '${tool.name}' collides`)
        names.add(tool.name)
      }
      const serverInstructions = capability.client.getInstructions()
      if (serverInstructions != null && serverInstructions !== '')
        instructions.set(namespace, serverInstructions)
      else
        instructions.delete(namespace)
      capabilities.push(capability)
      configs.set(namespace, serverConfig)
      tools.splice(0, tools.length, ...others, ...listed)
      if (live)
        capability.startEvents()
    }
    catch (error) {
      await closeCapability(capability)
      throw error
    }
  }

  const reconnect = (namespace: string, serverConfig: McpServerConfig, attempt: number, onDown: (capability: Capability, needsLogin?: boolean) => void): void => {
    if (closed || reconnectTimers.has(namespace))
      return
    const timer = clock.setTimeout(() => {
      reconnectTimers.delete(namespace)
      void (async () => {
        if (closed || configs.get(namespace) !== serverConfig)
          return
        await closeClient(namespace)
        try {
          await attach(namespace, serverConfig, onDown)
          if (closed || configs.get(namespace) !== serverConfig) {
            await detach(namespace)
            return
          }
          await recordAvailable(namespace)
        }
        catch {
          if (closed || configs.get(namespace) !== serverConfig)
            return
          if (loginNeeded(serverConfig)) {
            await recordUnavailable(namespace, true)
            return
          }
          reconnect(namespace, serverConfig, attempt + 1, onDown)
        }
      })()
    }, Math.min(1000 * 2 ** attempt, 30_000))
    reconnectTimers.set(namespace, timer)
  }

  const markDown = (capability: Capability, authFailed = false): void => {
    if (closed || capability.closing || capability.down)
      return
    const needsLogin = loginNeeded(capability.config, authFailed)
    capability.down = true
    void recordUnavailable(capability.namespace, needsLogin)
    if (!needsLogin && capability.transport === 'http')
      reconnect(capability.namespace, capability.config, 0, markDown)
  }

  const connect = async (namespace: string, serverConfig: McpServerConfig): Promise<void> => {
    try {
      await attach(namespace, serverConfig, markDown)
    }
    catch (error) {
      await recordUnavailable(namespace, loginNeeded(serverConfig))
      throw error
    }
  }

  const connectInitial = async (wanted: Record<string, McpServerConfig>): Promise<void> => {
    for (const [namespace, serverConfig] of Object.entries(wanted)) {
      checkServerName(namespace)
      if ('url' in serverConfig && !URL.canParse(serverConfig.url))
        throw new McpConfigError(`ravu/mcp config: server '${namespace}': '${serverConfig.url}' is not a URL`)
    }
    for (const [namespace, serverConfig] of Object.entries(wanted)) {
      try {
        await attach(namespace, serverConfig, markDown)
      }
      catch (error) {
        if (error instanceof McpConfigError)
          throw error
        console.warn(`[ravu/mcp] the MCP server '${namespace}' failed to start:`, errorMessageFrom(error))
        const needsLogin = loginNeeded(serverConfig)
        await recordUnavailable(namespace, needsLogin)
        configs.set(namespace, serverConfig)
        if (!needsLogin && 'url' in serverConfig)
          reconnect(namespace, serverConfig, 0, markDown)
      }
    }
  }

  const disconnect = async (namespace: string): Promise<void> => {
    const timer = reconnectTimers.get(namespace)
    if (timer !== undefined) {
      clock.clearTimeout(timer)
      reconnectTimers.delete(namespace)
    }
    await detach(namespace)
    configs.delete(namespace)
  }

  const erase = async (entry: Entry<'erase'>): Promise<void> => {
    const [target] = await options.journal.query({
      ids: [entry.data.target],
    })
    if (target?.kind !== 'event' || target.data.capability === undefined)
      return
    const call = eraseCalls.get(target.data.capability)
    if (call === undefined)
      return
    const args = argsSchema.safeParse(target.data.data)
    await call(args.success
      ? args.data
      : {})
  }

  const close = async (): Promise<void> => {
    closed = true
    live = false
    for (const timer of reconnectTimers.values())
      clock.clearTimeout(timer)
    reconnectTimers.clear()
    for (const capability of capabilities)
      await closeCapability(capability)
    capabilities.splice(0)
    configs.clear()
    eraseCalls.clear()
    instructions.clear()
    tools.splice(0)
  }

  return {
    capabilities: () => capabilities,
    close,
    connect,
    connectInitial,
    disconnect,
    erase,
    instructions: () => instructions.size === 0
      ? undefined
      : [
          ...instructions.values(),
        ].join('\n\n'),
    recordAvailable,
    recordUnavailable,
    skills: () => capabilities.flatMap(capability =>
      capability.skills.map(skill => ({
        capability: capability.namespace,
        description: skill.frontmatter.description,
        name: skill.frontmatter.name,
        uri: skill.uri,
      }))),
    startEvents: () => {
      live = true
      for (const capability of capabilities)
        capability.startEvents()
    },
    tools: () => tools,
  }
}
