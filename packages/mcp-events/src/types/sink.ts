import type { EventOccurrence, EventSubscription } from './index'

export type EventsDelivery
  = | { cursor: null | string, events: EventOccurrence[], subscription: EventSubscription, type: 'events' }
    | { cursor: null | string, subscription: EventSubscription, type: 'active' }
    | { cursor: null | string, subscription: EventSubscription, type: 'gap' }
    | { reason: string, subscription: EventSubscription, type: 'ended' }

/**
 * Contract: `deliver` is awaited before the stream's cursor advances, so
 * durably persisting a delivery inside it is enough to resume correctly.
 * `resume` returns the last persisted cursor for a subscription, if any.
 */
export interface EventsSink {
  deliver: (delivery: EventsDelivery) => Promise<void> | void
  resume?: (subscription: EventSubscription) => Promise<undefined | { cursor: null | string }> | undefined | { cursor: null | string }
}
