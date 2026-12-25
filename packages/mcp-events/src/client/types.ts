import type { Client, RequestId } from '@modelcontextprotocol/client'

import type { EventSubscription } from '../types'
import type { EventsSink } from '../types/sink'

export interface ClientContext {
  client: Client
  deadAfterMs: number
  options: EventsClientOptions
  pollFloorMs: number
  state: {
    abort: AbortController
    stopping: boolean
    tasks: Promise<void>[]
  }
  streams: {
    bound: Map<RequestId, PushHandle>
    gate: Promise<void>
    pending: null | { handle: PushHandle, resolve: (outcome: 'bound' | 'dead') => void }
  }
}

export interface EventsClient {
  stop: () => Promise<void>
}

export interface EventsClientOptions {
  deadAfterMs?: number
  heartbeatMs?: number
  pollFloorMs?: number
  resumeMaxAgeMs?: number
  sink: EventsSink
  subscriptions: readonly EventSubscription[]
}

export interface PushHandle {
  abort: AbortController
  chain: Promise<void>
  cursor: null | string
  deadError: unknown
  ended: boolean
  heartbeatMs?: number
  lastMessageAt: number
  refresh: boolean
  request: Promise<void>
  sub: EventSubscription
  subId?: RequestId
}
