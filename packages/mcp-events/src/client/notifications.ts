import type { RequestId } from '@modelcontextprotocol/client'

import type { ClientContext, PushHandle } from './types'

import { SUBSCRIPTION_ID_META_KEY } from '@modelcontextprotocol/client'

import { EVENTS_ERROR_CODES, EVENTS_NOTIFICATIONS } from '../protocol/constants'
import {
  eventsActiveSchema,
  eventsErrorSchema,
  eventsHeartbeatSchema,
  isRecord,
  parseEventOccurrence,
} from '../protocol/parse'
import { anyObjectSchema } from './request'

type EventsNotification = undefined | { method?: string, params?: Record<string, unknown> }

export const enqueue = (handle: PushHandle, work: () => Promise<void> | void) => {
  handle.chain = handle.chain.then(work).catch((error: unknown) => {
    console.warn(`[mcp-events] delivery for '${handle.sub.name}' failed:`, error)
    handle.abort.abort()
  })
}

export const registerNotifications = ({ client, options, streams }: ClientContext): void => {
  const deliver = options.sink.deliver
  const findStream = (subId: RequestId): null | PushHandle => {
    if (streams.bound.has(subId))
      return streams.bound.get(subId) ?? null
    if (streams.pending === null)
      return null
    const { handle, resolve } = streams.pending
    streams.pending = null
    handle.subId = subId
    streams.bound.set(subId, handle)
    resolve('bound')
    return handle
  }

  const readNotification = (notification: EventsNotification, bind = false) => {
    const params = notification?.params
    if (params === undefined)
      return undefined
    const meta = params._meta
    const subId = isRecord(meta)
      ? meta[SUBSCRIPTION_ID_META_KEY]
      : undefined
    if (typeof subId !== 'string' && typeof subId !== 'number')
      return undefined
    const handle = bind
      ? findStream(subId)
      : streams.bound.get(subId)
    if (!handle)
      return undefined
    handle.lastMessageAt = Date.now()
    return { handle, params }
  }

  client.setNotificationHandler(EVENTS_NOTIFICATIONS.event, { params: anyObjectSchema }, (_params: unknown, notification: EventsNotification) => {
    const stream = readNotification(notification)
    if (!stream)
      return
    const { handle, params } = stream
    const occurrence = parseEventOccurrence(params)
    if (!occurrence)
      return
    const cursor = occurrence.cursor
    enqueue(handle, async () => {
      await deliver({
        cursor,
        events: [occurrence],
        subscription: handle.sub,
        type: 'events',
      })
      handle.cursor = cursor
    })
  })

  client.setNotificationHandler(EVENTS_NOTIFICATIONS.heartbeat, { params: anyObjectSchema }, (_params: unknown, notification: EventsNotification) => {
    const stream = readNotification(notification)
    if (!stream)
      return
    const { handle, params } = stream
    const parsed = eventsHeartbeatSchema.safeParse(params)
    if (!parsed.success)
      return
    enqueue(handle, () => {
      handle.cursor = parsed.data.cursor
    })
  })

  client.setNotificationHandler(EVENTS_NOTIFICATIONS.active, { params: anyObjectSchema }, (_params: unknown, notification: EventsNotification) => {
    const stream = readNotification(notification, true)
    if (!stream)
      return
    const { handle, params } = stream
    const parsed = eventsActiveSchema.safeParse(params)
    if (!parsed.success)
      return
    if (parsed.data.heartbeatMs !== undefined)
      handle.heartbeatMs = parsed.data.heartbeatMs
    const cursor = parsed.data.cursor
    const truncated = parsed.data.truncated === true
    enqueue(handle, async () => {
      await deliver(
        truncated
          ? { cursor, subscription: handle.sub, type: 'gap' }
          : { cursor, subscription: handle.sub, type: 'active' },
      )
      handle.cursor = cursor
    })
  })

  client.setNotificationHandler(EVENTS_NOTIFICATIONS.ended, { params: anyObjectSchema }, (_params: unknown, notification: EventsNotification) => {
    const stream = readNotification(notification, true)
    if (!stream)
      return
    const { handle, params } = stream
    const parsed = eventsErrorSchema.safeParse(params)
    if (parsed.success) {
      const { code, data, message } = parsed.data.error
      const shouldRefresh
        = (code === EVENTS_ERROR_CODES.notFound && data?.kind === 'event')
          || (code === EVENTS_ERROR_CODES.unsupported && data?.reason === 'schema_changed')
      if (shouldRefresh) {
        handle.refresh = true
        return
      }
      handle.ended = true
      const reason = typeof data?.reason === 'string'
        ? data.reason
        : message
      enqueue(handle, async () => deliver({ reason, subscription: handle.sub, type: 'ended' }))
      return
    }
    handle.ended = true
    enqueue(handle, async () => deliver({ reason: 'terminated', subscription: handle.sub, type: 'ended' }))
  })

  client.setNotificationHandler(EVENTS_NOTIFICATIONS.error, { params: anyObjectSchema }, (_params: unknown, notification: EventsNotification) => {
    const stream = readNotification(notification)
    if (!stream)
      return
    const { handle, params } = stream
    const parsed = eventsErrorSchema.safeParse(params)
    console.warn(`[mcp-events] stream error notification for '${handle.sub.name}':`, parsed.success
      ? parsed.data.error
      : params)
  })
}
