import type { Journal } from '@ravu/journal'
import type { EventSubscription } from '@ravu/mcp-events'
import type { TranscriptionModel } from '@xsai/audio'
import type { ExecutableTool } from '@xsai/text'

import type { AttachmentStore } from '../attachments'
import type { Clock } from '../host/clock'
import type { Plugin } from '../loop/types'
import type { ConnectorProvider } from './connector-provider'
import type { ConnectorStore } from './connector-store'

export interface McpHandle {
  close: () => Promise<void>
  connectServer: (namespace: string, config: McpServerConfig) => Promise<void>
  disconnectServer: (namespace: string) => Promise<void>
  plugin: Plugin & { tools: () => ExecutableTool[] }
  skills: () => McpSkill[]
}

export interface McpOptions {
  attachments: AttachmentStore
  callTimeoutMs?: number
  clock?: Clock
  connectorStore?: ConnectorStore
  /** The hidden tool each namespace names in its manifest, keyed by namespace. */
  eraseTools?: Record<string, string>
  journal: Pick<Journal, 'query'>
  mcpServers: Record<string, McpServerConfig>
  pollFloorMs?: number
  resumeMaxAgeMs?: number
  transcription?: TranscriptionModel
}

export type McpServerConfig
  = | {
    args?: string[]
    command: string
    cwd?: string
    enabled?: boolean
    env?: Record<string, string>
    subscriptions?: EventSubscription[]
  }
  | {
    authProvider?: ConnectorProvider
    enabled?: boolean
    headers?: Record<string, string>
    subscriptions?: EventSubscription[]
    url: string
  }

export interface McpSkill {
  capability: string
  description: string
  name: string
  uri: string
}
