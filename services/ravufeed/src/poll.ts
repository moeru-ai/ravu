import type { Feed } from './config'
import type { RavufeedStore } from './store'

import { errorMessageFrom } from '@moeru/std/error'

import { REQUEST_TIMEOUT_MS, requestHeaders } from './discover'
import { parseFeed } from './feed'

const MAX_BACKOFF_MS = 30 * 60_000

export const retryAfterMs = (headers: Headers, now = Date.now()): number | undefined => {
  const value = headers.get('Retry-After')?.trim()
  if (value === undefined || value === '')
    return undefined
  if (/^\d+$/.test(value))
    return Number.parseInt(value, 10) * 1000
  const at = Date.parse(value)
  return Number.isNaN(at)
    ? undefined
    : Math.max(0, at - now)
}

export const pollFeed = async (
  feed: Feed,
  store: RavufeedStore,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<number> => {
  const state = store.stateOf(feed.name)
  const headers = requestHeaders()
  if (state?.etag !== null && state?.etag !== undefined)
    headers.set('If-None-Match', state.etag)
  if (state?.lastModified !== null && state?.lastModified !== undefined)
    headers.set('If-Modified-Since', state.lastModified)
  const response = await fetcher(feed.url, {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (response.status === 304) {
    store.recordNotModified(feed, now)
    return 0
  }
  if (!response.ok) {
    const error = new Error(`feed returned HTTP ${response.status}`) as Error & { retryAfterMs?: number }
    if (response.status === 429 || response.status === 503) {
      const retryAfter = retryAfterMs(response.headers, now)
      if (retryAfter !== undefined)
        error.retryAfterMs = retryAfter
    }
    throw error
  }
  const items = parseFeed(await response.text())
  return store.applyItems(feed, items, {
    etag: response.headers.get('ETag') ?? undefined,
    lastModified: response.headers.get('Last-Modified') ?? undefined,
  }, now)
}

export const startFeedPolling = (
  store: RavufeedStore,
  fetcher: typeof fetch = fetch,
): {
  pollNow: (feed: Feed) => Promise<number>
  stop: () => Promise<void>
  wake: () => void
} => {
  let stopped = false
  let woken = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let wakeTimer: (() => void) | undefined
  const startupFeeds = new Set(store.listFeeds().map(feed => feed.name))
  const lastPollAt = new Map<string, number>()
  const backoffUntil = new Map<string, number>()
  const failures = new Map(store.status().map(status => [status.name, status.failures]))
  const inflight = new Map<string, Promise<number>>()

  const prune = (names: ReadonlySet<string>): void => {
    for (const map of [
      lastPollAt,
      backoffUntil,
      failures,
    ]) {
      for (const name of [
        ...map.keys(),
      ]) {
        if (!names.has(name))
          map.delete(name)
      }
    }
    for (const name of [
      ...startupFeeds,
    ]) {
      if (!names.has(name))
        startupFeeds.delete(name)
    }
  }

  const dueAtOf = (feed: Feed, lastCheckedAt: null | string): number => {
    const backoff = backoffUntil.get(feed.name) ?? 0
    const recorded = lastPollAt.get(feed.name)
    if (recorded !== undefined)
      return Math.max(recorded + feed.pollIntervalMs, backoff)
    if (startupFeeds.has(feed.name))
      return backoff
    if (lastCheckedAt !== null) {
      const checkedMs = Date.parse(lastCheckedAt)
      if (!Number.isNaN(checkedMs)) {
        lastPollAt.set(feed.name, checkedMs)
        return Math.max(checkedMs + feed.pollIntervalMs, backoff)
      }
    }
    return backoff
  }

  const pollNow = async (feed: Feed): Promise<number> => {
    const pending = inflight.get(feed.name)
    if (pending !== undefined)
      return pending
    const task = (async () => {
      try {
        const count = await pollFeed(feed, store, fetcher)
        const now = Date.now()
        startupFeeds.delete(feed.name)
        failures.set(feed.name, 0)
        backoffUntil.delete(feed.name)
        lastPollAt.set(feed.name, now)
        return count
      }
      catch (error) {
        const message = errorMessageFrom(error) ?? String(error)
        const now = Date.now()
        const count = (failures.get(feed.name) ?? 0) + 1
        startupFeeds.delete(feed.name)
        failures.set(feed.name, count)
        store.recordFailure(feed, message, now)
        const retryAfter = (error as { retryAfterMs?: unknown }).retryAfterMs
        const current = store.getFeed(feed.name) ?? feed
        const backoff = typeof retryAfter === 'number' && Number.isFinite(retryAfter)
          ? Math.max(current.pollIntervalMs * 2 ** Math.min(count - 1, 10), retryAfter)
          : current.pollIntervalMs * 2 ** Math.min(count - 1, 10)
        lastPollAt.set(feed.name, now)
        backoffUntil.set(feed.name, now + Math.min(MAX_BACKOFF_MS, Math.max(1000, backoff)))
        throw error
      }
      finally {
        inflight.delete(feed.name)
      }
    })()
    inflight.set(feed.name, task)
    return task
  }

  const wake = (): void => {
    woken = true
    if (timer !== undefined)
      clearTimeout(timer)
    wakeTimer?.()
  }

  const wait = async (delayMs?: number): Promise<void> => {
    if (woken) {
      woken = false
      return
    }
    await new Promise<void>((resolve) => {
      wakeTimer = resolve
      if (delayMs === undefined) {
        timer = undefined
      }
      else {
        const timerId = setTimeout(resolve, delayMs)
        timer = timerId
      }
    })
    timer = undefined
    wakeTimer = undefined
    woken = false
  }

  const run = async (): Promise<void> => {
    while (true) {
      if (stopped)
        break
      const statuses = store.status()
      prune(new Set(statuses.map(entry => entry.name)))
      if (statuses.length === 0) {
        await wait()
        continue
      }
      const now = Date.now()
      const due = statuses.filter(entry => dueAtOf(entry, entry.lastCheckedAt) <= now)
      await Promise.all(due.map(async entry => pollNow(entry).catch(() => {})))
      if (stopped)
        break
      const current = store.status()
      prune(new Set(current.map(entry => entry.name)))
      if (current.length === 0)
        continue
      const next = Math.min(...current.map(entry => dueAtOf(entry, entry.lastCheckedAt)))
      await wait(Math.max(100, next - Date.now()))
    }
  }

  const task = run()
  return {
    pollNow,
    stop: async () => {
      stopped = true
      wake()
      await task
    },
    wake,
  }
}
