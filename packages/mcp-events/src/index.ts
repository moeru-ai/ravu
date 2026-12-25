export { listEvents, startEventsClient } from './client'
export type { EventsClient, EventsClientOptions } from './client'
export { eventsFetch, isDeadTransport } from './client/request'
export { EVENTS_EXTENSION_ID } from './protocol/constants'
export { parseEventOccurrence, parsePollResult } from './protocol/parse'
export { serveMcp } from './serve'
export type { ServeOptions } from './serve'
export { pollEventLog, registerEvents } from './server'
export type { EventCheckArgs, EventLogOptions, EventsServerOptions, EventType } from './server'
export { contentBlock, errorResult, escapeText, textResult } from './tool'
export type {
  DeliveryMode,
  EventDescriptor,
  EventOccurrence,
  EventSubscription,
  PollResult,
} from './types'
export type { EventsDelivery, EventsSink } from './types/sink'
