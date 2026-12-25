import type { EventSubscription, PollResult } from '../types'
import type { ClientContext } from './types'

import { sleepWithAbort } from '@moeru/std/sleep'

import { EVENTS_METHODS, isTerminalEventsError } from '../protocol/constants'
import { parsePollResult } from '../protocol/parse'
import { anyObjectSchema, errorCode, isDeadTransport } from './request'

export const createPoller = ({ client, options, pollFloorMs, state }: ClientContext) => {
  const deliver = options.sink.deliver
  const pollOnce = async (sub: EventSubscription, params: Record<string, unknown>): Promise<'ended' | 'retry' | 'stopped' | PollResult> => {
    let raw: unknown
    try {
      raw = await client.request({ method: EVENTS_METHODS.poll, params }, anyObjectSchema, { signal: state.abort.signal, timeout: 60_000 })
    }
    catch (error) {
      if (state.stopping || isDeadTransport(error))
        return 'stopped'
      const code = errorCode(error)
      if (typeof code === 'number' && isTerminalEventsError(code)) {
        await deliver({ reason: `error_${code}`, subscription: sub, type: 'ended' })
        return 'ended'
      }
      console.warn(`[mcp-events] poll failed for '${sub.name}':`, error)
      return 'retry'
    }
    const result = parsePollResult(raw)
    if (result === null) {
      console.warn(`[mcp-events] malformed poll result for '${sub.name}'`)
      return 'retry'
    }
    return result
  }

  const deliverPollResult = async (sub: EventSubscription, result: PollResult, announce: boolean): Promise<void> => {
    if (announce)
      await deliver({ cursor: result.cursor, subscription: sub, type: 'active' })
    if (result.truncated)
      await deliver({ cursor: result.cursor, subscription: sub, type: 'gap' })
    if (result.events.length > 0) {
      await deliver({
        cursor: result.cursor,
        events: result.events,
        subscription: sub,
        type: 'events',
      })
    }
  }

  return async (sub: EventSubscription, initialCursor?: null | string): Promise<void> => {
    let cursor = initialCursor ?? (await options.sink.resume?.(sub))?.cursor ?? null
    let first = true
    while (!state.stopping) {
      const params: Record<string, unknown> = { arguments: sub.arguments ?? {}, cursor, name: sub.name }
      if (first && cursor !== null && options.resumeMaxAgeMs !== undefined)
        params.maxAgeMs = options.resumeMaxAgeMs
      const result = await pollOnce(sub, params)
      if (result === 'ended' || result === 'stopped')
        return
      if (result === 'retry') {
        await sleepWithAbort(pollFloorMs, state.abort.signal).catch(() => {})
        continue
      }
      try {
        await deliverPollResult(sub, result, first)
      }
      catch (error) {
        console.warn(`[mcp-events] delivery for '${sub.name}' failed:`, error)
        await sleepWithAbort(pollFloorMs, state.abort.signal).catch(() => {})
        continue
      }
      first = false
      cursor = result.cursor
      if (result.hasMore)
        continue
      await sleepWithAbort(Math.max(result.nextPollMs ?? pollFloorMs, pollFloorMs), state.abort.signal).catch(() => {})
    }
  }
}
