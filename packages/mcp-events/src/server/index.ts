import type { McpServer, ServerContext } from '@modelcontextprotocol/server'

import type { DeliveryMode, EventDescriptor, PollResult } from '../types'

import {
  fromJsonSchema,
  ProtocolError,
  SUBSCRIPTION_ID_META_KEY,
} from '@modelcontextprotocol/server'
import { sleepWithAbort } from '@moeru/std/sleep'
import { z } from 'zod'

import { EVENTS_ERROR_CODES, EVENTS_EXTENSION_ID, EVENTS_METHODS, EVENTS_NOTIFICATIONS } from '../protocol/constants'
import { isRecord } from '../protocol/parse'

export { pollEventLog } from './event-log'
export type { EventLogOptions } from './event-log'

const anyObjectSchema = fromJsonSchema({ type: 'object' })
const recordSchema = z.record(z.string(), z.unknown())
const listArgsSchema = z.object({
  cursor: z.string().nullish().transform(value => value ?? null),
})
const checkArgsSchema = z.object({
  arguments: recordSchema.default({}),
  cursor: z.string().nullish().transform(value => value ?? null),
  heartbeatMs: z.number().positive().optional(),
  maxAgeMs: z.number().min(0).optional(),
  maxEvents: z.number().min(1).optional(),
})
const checkArgMessages: Record<string, string> = {
  arguments: 'events: arguments must be an object',
  cursor: 'events: cursor must be a string or null',
  heartbeatMs: 'events: heartbeatMs must be a positive number',
  maxAgeMs: 'events: maxAgeMs must be a positive number',
  maxEvents: 'events: maxEvents must be a positive number',
}
const DEFAULT_HEARTBEAT_MS = 30_000
const MAX_HEARTBEAT_MS = 60_000
const MIN_HEARTBEAT_MS = 1000
const DEFAULT_POLL_MS = 1000
const LIST_PAGE_SIZE = 100
const ALL_MODES: readonly DeliveryMode[] = ['poll', 'push']

export interface EventCheckArgs {
  arguments: Record<string, unknown>
  cursor: null | string
  maxAgeMs?: number
  maxEvents?: number
}

export interface EventsServerOptions {
  events: readonly EventType[]
  heartbeatMs?: number
  pollMs?: number
}

/**
 * `check` is the event log reader: it returns the occurrences strictly after
 * `cursor` (or the freshest window when cursor is null), plus the cursor the
 * caller must persist next. `truncated: true` means occurrences between the
 * asked cursor and the returned one may have been skipped.
 */
export interface EventType {
  _meta?: Record<string, unknown>
  check: (args: EventCheckArgs) => PollResult | Promise<PollResult>
  delivery?: readonly DeliveryMode[]
  description?: string
  inputSchema?: Record<string, unknown>
  name: string
  payloadSchema?: Record<string, unknown>
}

const readParams = (params: unknown): Record<string, unknown> => {
  const parsed = recordSchema.safeParse(params)
  if (!parsed.success)
    throw new ProtocolError(EVENTS_ERROR_CODES.invalidParams, 'events: params must be an object')
  return parsed.data
}

const readStreamArgs = (params: Record<string, unknown>) => {
  const parsed = checkArgsSchema.safeParse(params)
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? '')
    throw new ProtocolError(
      EVENTS_ERROR_CODES.invalidParams,
      checkArgMessages[field] ?? 'events: invalid arguments',
    )
  }
  return parsed.data
}

const serialize = (type: EventType): EventDescriptor => ({
  ...(type._meta !== undefined && { _meta: type._meta }),
  ...(type.delivery !== undefined && { delivery: type.delivery }),
  ...(type.description !== undefined && { description: type.description }),
  ...(type.inputSchema !== undefined && { inputSchema: type.inputSchema }),
  name: type.name,
  ...(type.payloadSchema !== undefined && { payloadSchema: type.payloadSchema }),
})

const serializeResult = (result: PollResult) => ({
  cursor: result.cursor,
  events: result.events,
  hasMore: result.hasMore,
  ...(result.nextPollMs !== undefined && { nextPollMs: result.nextPollMs }),
  resultType: 'complete' as const,
  truncated: result.truncated,
})

const findCheckedType = (types: Map<string, EventType>, params: Record<string, unknown>, mode: DeliveryMode): EventType => {
  const name = z.string().safeParse(params.name)
  const type = name.success
    ? types.get(name.data)
    : undefined
  if (type === undefined || !name.success) {
    throw new ProtocolError(EVENTS_ERROR_CODES.notFound, `events: unknown event name '${String(params.name)}'`, { kind: 'event' })
  }
  const modes = type.delivery ?? ALL_MODES
  if (!modes.includes(mode)) {
    throw new ProtocolError(EVENTS_ERROR_CODES.unsupported, `events: '${name.data}' does not offer delivery '${mode}'`, { feature: 'deliveryMode', value: mode })
  }
  return type
}

const grantHeartbeatMs = (serverDefault: number, suggested?: number): number => {
  if (suggested === undefined)
    return serverDefault
  const min = Math.min(serverDefault, MIN_HEARTBEAT_MS)
  return Math.min(Math.max(suggested, min), MAX_HEARTBEAT_MS)
}

const emitOccurrences = async (
  notify: (method: string, params: Record<string, unknown>) => Promise<void>,
  result: PollResult,
): Promise<void> => {
  const occurrences = result.events
  for (const [index, occurrence] of occurrences.entries()) {
    const isLast = index === occurrences.length - 1
    const cursor = occurrence.cursor ?? (isLast
      ? result.cursor ?? null
      : null)
    const payload: Record<string, unknown> = { ...occurrence, cursor }
    await notify(EVENTS_NOTIFICATIONS.event, payload)
  }
}

const runStream = async (
  ctx: ServerContext,
  types: Map<string, EventType>,
  params: Record<string, unknown>,
  options: EventsServerOptions,
): Promise<Record<string, unknown>> => {
  const type = findCheckedType(types, params, 'push')
  const { heartbeatMs: suggestedHeartbeatMs, ...checkArgs } = readStreamArgs(params)
  const heartbeatMs = grantHeartbeatMs(options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS, suggestedHeartbeatMs)
  const signal = ctx.mcpReq.signal
  let cursor: null | string = checkArgs.cursor
  let heartbeatTimer: ReturnType<typeof setTimeout> | undefined
  let notify: (method: string, body: Record<string, unknown>) => Promise<void>

  const resetHeartbeat = () => {
    if (heartbeatTimer !== undefined)
      clearTimeout(heartbeatTimer)
    if (signal.aborted)
      return
    heartbeatTimer = setTimeout(() => {
      if (signal.aborted)
        return
      void notify(EVENTS_NOTIFICATIONS.heartbeat, { cursor }).catch(() => {})
    }, heartbeatMs)
  }

  notify = async (method: string, body: Record<string, unknown>) => {
    const bodyMeta = isRecord(body._meta)
      ? body._meta
      : undefined
    await ctx.mcpReq.notify({
      method,
      params: {
        ...body,
        _meta: {
          ...bodyMeta,
          [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id,
        },
      },
    })
    resetHeartbeat()
  }

  try {
    const bootstrap = await type.check(checkArgs)
    cursor = bootstrap.cursor ?? checkArgs.cursor
    await notify(EVENTS_NOTIFICATIONS.active, { cursor, heartbeatMs, truncated: bootstrap.truncated === true })
    await emitOccurrences(notify, bootstrap)

    while (!signal.aborted) {
      await sleepWithAbort(options.pollMs ?? DEFAULT_POLL_MS, signal).catch(() => {})
      if (signal.aborted)
        break
      const result = await type.check({ ...checkArgs, cursor })
      if (result.truncated) {
        cursor = result.cursor ?? cursor
        await notify(EVENTS_NOTIFICATIONS.active, { cursor, heartbeatMs, truncated: true })
      }
      await emitOccurrences(notify, result)
      cursor = result.cursor ?? cursor
    }
  }
  finally {
    if (heartbeatTimer !== undefined)
      clearTimeout(heartbeatTimer)
  }
  return {
    _meta: { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id },
    resultType: 'complete',
  }
}

/** SEP-3415 needs the low-level request API, reached through `new McpServer(...).server`. */
export const registerEvents = (server: McpServer['server'], options: EventsServerOptions): void => {
  const types = new Map(options.events.map(type => [type.name, type]))
  server.registerCapabilities({
    extensions: {
      [EVENTS_EXTENSION_ID]: {},
    },
  })

  server.setRequestHandler(EVENTS_METHODS.list, { params: anyObjectSchema, result: anyObjectSchema }, (params: unknown) => {
    const wire = params === undefined
      ? {}
      : readParams(params)
    const parsed = listArgsSchema.safeParse(wire)
    if (!parsed.success)
      throw new ProtocolError(EVENTS_ERROR_CODES.invalidParams, 'events: cursor must be a string or null')
    const cursor = parsed.data.cursor
    const offset = cursor === null
      ? 0
      : /^\d+$/.test(cursor)
        ? Number.parseInt(cursor, 10)
        : -1
    if (offset < 0)
      throw new ProtocolError(EVENTS_ERROR_CODES.invalidParams, `events: invalid list cursor '${cursor}'`)
    const all = [
      ...types.values(),
    ]
    const page = all.slice(offset, offset + LIST_PAGE_SIZE).map(serialize)
    const nextOffset = offset + LIST_PAGE_SIZE
    return {
      events: page,
      ...(nextOffset < all.length && {
        nextCursor: String(nextOffset),
      }),
      resultType: 'complete',
    }
  })

  server.setRequestHandler(EVENTS_METHODS.poll, { params: anyObjectSchema, result: anyObjectSchema }, async (params: unknown) => {
    const wire = readParams(params)
    const type = findCheckedType(types, wire, 'poll')
    const { arguments: args, cursor, maxAgeMs, maxEvents } = readStreamArgs(wire)
    const result = await type.check({
      arguments: args,
      cursor,
      maxAgeMs,
      maxEvents,
    })
    return serializeResult(result)
  })

  server.setRequestHandler(EVENTS_METHODS.stream, { params: anyObjectSchema, result: anyObjectSchema }, async (params: unknown, ctx) =>
    runStream(ctx, types, readParams(params), options))
}
