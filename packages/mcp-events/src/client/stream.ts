import type { EventDescriptor, EventSubscription } from '../types'
import type { ClientContext, PushHandle } from './types'

import { sleepWithAbort } from '@moeru/std/sleep'

import { EVENTS_ERROR_CODES, EVENTS_METHODS, isTerminalEventsError } from '../protocol/constants'
import { enqueue } from './notifications'
import { anyObjectSchema, errorCode } from './request'

const STREAM_REQUEST_TIMEOUT_MS = 2_147_483_647
const RECONNECT_BASE_MS = 5000
const RECONNECT_MAX_MS = 30_000
const RECONNECT_MAX_ATTEMPTS = 6

export const createStreamRunner = (
  { client, deadAfterMs, options, state, streams }: ClientContext,
  listEvents: () => Promise<EventDescriptor[]>,
  runPollSubscription: (sub: EventSubscription, cursor?: null | string) => Promise<void>,
) => {
  const deliver = options.sink.deliver
  const openStream = async (
    sub: EventSubscription,
    cursor: null | string,
  ): Promise<{ bound: boolean, handle: PushHandle }> => {
    const previousGate = streams.gate
    const gate = Promise.withResolvers<void>()
    streams.gate = gate.promise
    await previousGate
    const handle: PushHandle = {
      abort: new AbortController(),
      chain: Promise.resolve(),
      cursor,
      deadError: undefined,
      ended: false,
      lastMessageAt: Date.now(),
      refresh: false,
      request: Promise.resolve(),
      sub,
    }
    if (state.stopping) {
      gate.resolve()
      return { bound: false, handle }
    }
    const params: Record<string, unknown> = { arguments: sub.arguments ?? {}, cursor, name: sub.name }
    if (cursor !== null && options.resumeMaxAgeMs !== undefined)
      params.maxAgeMs = options.resumeMaxAgeMs
    if (options.heartbeatMs !== undefined)
      params.heartbeatMs = options.heartbeatMs
    const binding = Promise.withResolvers<'bound' | 'dead'>()
    streams.pending = { handle, resolve: binding.resolve }
    const onAbort = (): void => {
      handle.abort.abort()
      binding.resolve('dead')
    }
    const timer = setTimeout(onAbort, deadAfterMs)
    state.abort.signal.addEventListener('abort', onAbort, { once: true })
    handle.request = client
      .request({ method: EVENTS_METHODS.stream, params }, anyObjectSchema, { signal: handle.abort.signal, timeout: STREAM_REQUEST_TIMEOUT_MS })
      .then(
        () => {},
        (error: unknown) => { handle.deadError = error },
      )
    const outcome = await Promise.race([
      binding.promise,
      handle.request.then(() => 'dead' as const),
    ])
    clearTimeout(timer)
    state.abort.signal.removeEventListener('abort', onAbort)
    if (streams.pending?.handle === handle)
      streams.pending = null
    gate.resolve()
    return { bound: outcome === 'bound', handle }
  }

  const watchHandle = async (handle: PushHandle): Promise<void> => {
    while (!state.stopping && !handle.ended && !handle.refresh && handle.deadError === undefined) {
      const limit = handle.heartbeatMs !== undefined
        ? handle.heartbeatMs * 3
        : deadAfterMs
      const remaining = limit - (Date.now() - handle.lastMessageAt)
      if (remaining <= 0) {
        handle.abort.abort()
        return
      }
      await sleepWithAbort(remaining, handle.abort.signal).catch(() => {})
    }
  }

  const reconnectDelay = (attempts: number) =>
    Math.floor(Math.min(RECONNECT_BASE_MS * attempts, RECONNECT_MAX_MS) * Math.random())

  const handleTerminalError = async (sub: EventSubscription, error: unknown): Promise<'ended' | 'poll' | null> => {
    const code = errorCode(error)
    if (typeof code !== 'number' || !isTerminalEventsError(code))
      return null
    if (code === EVENTS_ERROR_CODES.unsupported)
      return 'poll'
    await deliver({ reason: `error_${code}`, subscription: sub, type: 'ended' })
    return 'ended'
  }

  const drainStream = async (handle: PushHandle): Promise<void> => {
    const watcher = watchHandle(handle)
    await handle.request
    handle.abort.abort()
    await watcher
    if (handle.subId !== undefined)
      streams.bound.delete(handle.subId)
    if (!handle.ended && !handle.refresh && handle.deadError === undefined && !state.stopping) {
      handle.ended = true
      enqueue(handle, async () => deliver({ reason: 'closed', subscription: handle.sub, type: 'ended' }))
    }
    await handle.chain
  }

  const afterDeath = async (sub: EventSubscription, handle: PushHandle, attempts: number, cursor: null | string): Promise<'retry' | 'stop'> => {
    const terminal = await handleTerminalError(sub, handle.deadError)
    if (terminal === 'poll') {
      await runPollSubscription(sub, cursor)
      return 'stop'
    }
    if (terminal === 'ended')
      return 'stop'
    if (attempts > RECONNECT_MAX_ATTEMPTS) {
      await deliver({ reason: 'unreachable', subscription: sub, type: 'ended' })
      return 'stop'
    }
    await sleepWithAbort(reconnectDelay(attempts), state.abort.signal).catch(() => {})
    return 'retry'
  }

  const handleRefresh = async (
    sub: EventSubscription,
    cursor: null | string,
    refreshAttempts: number,
  ): Promise<'resubscribe' | 'stop'> => {
    if (refreshAttempts > RECONNECT_MAX_ATTEMPTS) {
      await deliver({ reason: 'unreachable', subscription: sub, type: 'ended' })
      return 'stop'
    }
    try {
      const descriptors = await listEvents()
      const descriptor = descriptors.find(item => item.name === sub.name)
      if (descriptor?.delivery !== undefined && !descriptor.delivery.includes('push') && descriptor.delivery.includes('poll')) {
        await runPollSubscription(sub, cursor)
        return 'stop'
      }
    }
    catch (error) {
      if (state.stopping)
        return 'stop'
      console.warn(`[mcp-events] events/list refresh failed for '${sub.name}':`, error)
    }
    if (refreshAttempts > 2)
      await sleepWithAbort(reconnectDelay(refreshAttempts - 2), state.abort.signal).catch(() => {})
    return 'resubscribe'
  }

  return async (sub: EventSubscription): Promise<void> => {
    let cursor = (await options.sink.resume?.(sub))?.cursor ?? null
    let attempts = 0
    let refreshAttempts = 0
    while (!state.stopping) {
      const { bound, handle } = await openStream(sub, cursor)
      if (!bound) {
        attempts += 1
        cursor = handle.cursor
        if (state.stopping || await afterDeath(sub, handle, attempts, cursor) === 'stop')
          return
        continue
      }
      await drainStream(handle)
      cursor = handle.cursor
      if (handle.ended || state.stopping)
        return
      if (handle.refresh) {
        refreshAttempts += 1
        if (await handleRefresh(sub, cursor, refreshAttempts) === 'stop')
          return
        continue
      }
      refreshAttempts = 0
      attempts = 1
      if (await afterDeath(sub, handle, attempts, cursor) === 'stop')
        return
    }
  }
}
