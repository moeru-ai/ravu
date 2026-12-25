import type { PluginModule } from '../host/host'
import type { Manifests } from '../host/keys'
import type { Plugin } from '../loop/types'
import type { McpHandle, McpServerConfig } from './types'

import { isDeepStrictEqual } from 'node:util'

import { errorMessageFrom } from '@moeru/std/error'
import { defineKey, optional } from 'injeca'
import { z } from 'zod'

import { attachmentsDirectory, createAttachmentStore } from '../attachments'
import { ConnectorStore } from './connector-store'
import { enabledServers, mcp } from './mcp'

export { signIn } from './connector-login'
export type { SignInPrompt } from './connector-login'
export { ConnectorProvider } from './connector-provider'
export { ConnectorStore } from './connector-store'
export type { ConnectorRecord } from './connector-store'
export { checkServerName } from './names'
export type { McpHandle, McpServerConfig, McpSkill } from './types'

export const mcpHandleKey = defineKey<McpHandle>('@ravu/core/mcp-handle')

const mcpSubscriptionSchema = z.strictObject({
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.enum(['poll', 'push']).optional(),
  name: z.string(),
})

const mcpServerSchema = z.union([
  z.strictObject({
    args: z.array(z.string()).optional(),
    command: z.string(),
    cwd: z.string().optional(),
    enabled: z.boolean().optional(),
    env: z.record(z.string(), z.union([
      z.string(),
      z.number(),
    ]).transform(String)).optional(),
    subscriptions: z.array(mcpSubscriptionSchema).optional(),
  }),
  z.strictObject({
    enabled: z.boolean().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    subscriptions: z.array(mcpSubscriptionSchema).optional(),
    url: z.string(),
  }),
])

const mcpServersSchema = z.record(z.string(), mcpServerSchema)

const mcpOptionsSchema = z.strictObject({
  callTimeoutMs: z.number().optional(),
  pollFloorMs: z.number().optional(),
  resumeMaxAgeMs: z.number().optional(),
})

const serversFrom = (manifests: Manifests): Record<string, McpServerConfig> => {
  const servers: Record<string, McpServerConfig> = {}
  for (const [name, manifest] of Object.entries(manifests)) {
    if (manifest.mcpServers === undefined)
      continue
    const parsed = mcpServersSchema.safeParse(manifest.mcpServers)
    if (!parsed.success)
      throw new Error(`Invalid mcpServers in the manifest of '${name}':\n${z.prettifyError(parsed.error)}`)
    Object.assign(servers, parsed.data)
  }
  return servers
}

const reconcileServers = async (handle: McpHandle, connected: Map<string, McpServerConfig>, wanted: Record<string, McpServerConfig>): Promise<void> => {
  for (const name of [
    ...connected.keys(),
  ].sort((left, right) => left.localeCompare(right))) {
    if (wanted[name] === undefined) {
      await handle.disconnectServer(name)
      connected.delete(name)
    }
  }
  for (const [name, server] of Object.entries(wanted)) {
    if (isDeepStrictEqual(connected.get(name), server))
      continue
    if (connected.has(name))
      await handle.disconnectServer(name)
    try {
      await handle.connectServer(name, server)
      connected.set(name, server)
    }
    catch (error) {
      console.warn(`[ravu/mcp] the MCP server '${name}' failed to connect:`, errorMessageFrom(error))
    }
  }
}

const hiddenToolsFrom = (manifests: Manifests, field: string): Record<string, string> => {
  const tools: Record<string, string> = {}
  for (const manifest of Object.values(manifests)) {
    const name = manifest[field]
    if (typeof name !== 'string')
      continue
    const servers = mcpServersSchema.safeParse(manifest.mcpServers)
    if (!servers.success)
      continue
    for (const namespace of Object.keys(servers.data))
      tools[namespace] = name
  }
  return tools
}

const reconcilingPlugin = (handle: McpHandle, manifests: Manifests): Plugin => {
  const connected = new Map(Object.entries(enabledServers(serversFrom(manifests))))
  const base = handle.plugin
  return {
    ...base,
    context: async () => {
      await reconcileServers(handle, connected, enabledServers(serversFrom(manifests)))
      return base.context?.([])
    },
    setup: async (ravu) => {
      const cleanup = await base.setup?.(ravu)
      return async () => {
        await cleanup?.()
      }
    },
  }
}

const mcpPlugin: PluginModule = ({ dataDir, keys, options, provide }) => {
  const parsed = mcpOptionsSchema.parse(options ?? {})
  provide(mcpHandleKey, {
    build: async ({ dependsOn }) => mcp({
      attachments: createAttachmentStore(attachmentsDirectory(dependsOn.settings.home)),
      callTimeoutMs: parsed.callTimeoutMs ?? 130_000,
      clock: dependsOn.clock,
      connectorStore: new ConnectorStore(dataDir),
      eraseTools: hiddenToolsFrom(dependsOn.manifests, 'erase'),
      journal: dependsOn.journal,
      mcpServers: serversFrom(dependsOn.manifests),
      ...(parsed.pollFloorMs !== undefined && { pollFloorMs: parsed.pollFloorMs }),
      ...(parsed.resumeMaxAgeMs !== undefined && { resumeMaxAgeMs: parsed.resumeMaxAgeMs }),
      ...(dependsOn.transcription !== undefined && { transcription: dependsOn.transcription.value }),
    }),
    dependsOn: {
      clock: keys.clock,
      journal: keys.journal,
      manifests: keys.manifests,
      settings: keys.settings,
      transcription: optional(keys.transcription),
    },
  })
  provide('@ravu/core/mcp', {
    build: ({ dependsOn }) => reconcilingPlugin(dependsOn.mcp, dependsOn.manifests),
    dependsOn: {
      manifests: keys.manifests,
      mcp: mcpHandleKey,
    },
  })
}

export default mcpPlugin
