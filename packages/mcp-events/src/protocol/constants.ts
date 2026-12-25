export const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events'

export const EVENTS_METHODS = {
  list: 'events/list',
  poll: 'events/poll',
  stream: 'events/stream',
} as const

export const EVENTS_NOTIFICATIONS = {
  active: 'notifications/events/active',
  ended: 'notifications/events/terminated',
  error: 'notifications/events/error',
  event: 'notifications/events/event',
  heartbeat: 'notifications/events/heartbeat',
} as const

export const EVENTS_ERROR_CODES = {
  forbidden: -32024,
  invalidParams: -32602,
  notFound: -32023,
  resourceExhausted: -32025,
  unsupported: -32026,
} as const

export const isTerminalEventsError = (code: number | undefined): boolean =>
  code === EVENTS_ERROR_CODES.invalidParams
  || code === EVENTS_ERROR_CODES.notFound
  || code === EVENTS_ERROR_CODES.forbidden
  || code === EVENTS_ERROR_CODES.unsupported
