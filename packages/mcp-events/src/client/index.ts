import type { Client } from '@modelcontextprotocol/client'

import type { EventDescriptor } from '../types'
import type { ClientContext, EventsClient, EventsClientOptions } from './types'

import { errorMessageFrom } from '@moeru/std/error'

import { EVENTS_EXTENSION_ID, EVENTS_METHODS } from '../protocol/constants'
import { isRecord, listEventsResultSchema } from '../protocol/parse'
import { registerNotifications } from './notifications'
import { createPoller } from './poll'
import { anyObjectSchema } from './request'
import { createStreamRunner } from './stream'

export type { EventsClient, EventsClientOptions } from './types'

const LIST_MAX_PAGES = 64

export const listEvents = async (client: Client): Promise<EventDescriptor[]> => {
  const events: EventDescriptor[] = []
  let cursor: string | undefined
  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    const raw = await client.request(
      {
        method: EVENTS_METHODS.list,
        params: cursor === undefined
          ? {}
          : { cursor },
      },
      anyObjectSchema,
      { timeout: 60_000 },
    )
    const parsed = listEventsResultSchema.safeParse(raw)
    if (!parsed.success)
      throw new Error(`events/list returned an invalid response: ${parsed.error.message}`)
    events.push(...parsed.data.events)
    if (parsed.data.nextCursor === undefined || parsed.data.nextCursor === cursor)
      return events
    cursor = parsed.data.nextCursor
  }
  throw new Error(`events/list exceeded ${LIST_MAX_PAGES} pages`)
}

export const startEventsClient = (client: Client, options: EventsClientOptions): EventsClient => {
  const subscriptions = options.subscriptions.filter(sub => sub.name !== '')
  const capabilities = client.getServerCapabilities()
  const supported = isRecord(capabilities?.extensions?.[EVENTS_EXTENSION_ID])
  if (!supported || subscriptions.length === 0) {
    return {
      stop: async () => {},
    }
  }
  const ctx: ClientContext = {
    client,
    deadAfterMs: options.deadAfterMs ?? 60_000,
    options,
    pollFloorMs: options.pollFloorMs ?? 1000,
    state: {
      abort: new AbortController(),
      stopping: false,
      tasks: [],
    },
    streams: {
      bound: new Map(),
      gate: Promise.resolve(),
      pending: null,
    },
  }
  const { state } = ctx
  registerNotifications(ctx)
  const runPollSubscription = createPoller(ctx)
  const runPushSubscription = createStreamRunner(ctx, async () => listEvents(client), runPollSubscription)
  for (const sub of subscriptions) {
    state.tasks.push(
      (sub.delivery === 'push'
        ? runPushSubscription(sub)
        : runPollSubscription(sub))
        .catch(async (error: unknown) => {
          console.warn(`[mcp-events] subscription '${sub.name}' failed:`, error)
          try {
            await options.sink.deliver({
              reason: errorMessageFrom(error) ?? String(error),
              subscription: sub,
              type: 'ended',
            })
          }
          catch {}
        }),
    )
  }

  return {
    stop: async () => {
      state.stopping = true
      for (const handle of ctx.streams.bound.values()) handle.abort.abort()
      state.abort.abort()
      await Promise.allSettled(state.tasks)
    },
  }
}
