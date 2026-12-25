export type DeliveryMode = 'poll' | 'push'

export interface EventDescriptor {
  _meta?: Record<string, unknown>
  delivery?: readonly ('poll' | 'push' | 'webhook')[]
  description?: string
  inputSchema?: Record<string, unknown>
  name: string
  payloadSchema?: Record<string, unknown>
}

export type { EventOccurrence, PollResult } from '../protocol/parse'

export interface EventSubscription {
  arguments?: Record<string, unknown>
  delivery?: DeliveryMode
  name: string
}
