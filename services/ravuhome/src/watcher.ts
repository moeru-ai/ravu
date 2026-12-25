import type { RavuhomeConfig } from './config'
import type { RavuhomeStore } from './store'

import { stderr } from 'node:process'

import { stripTrailingSlash } from './config'

export const DEFAULT_BACKOFF_MS = [5000, 10000, 30000, 60000]

export interface HomeWatcherOptions {
  backoffMs?: readonly number[]
  config: Pick<RavuhomeConfig, 'cooldownMs' | 'ignoreEntities' | 'url' | 'watchDomains' | 'watchEntities'>
  onError?: (message: string) => void
  store: RavuhomeStore
  token: string | undefined
}

const recordOf = (value: unknown): null | Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null

const websocketUrl = (base: string): string => {
  const url = new URL(base)
  url.protocol = url.protocol === 'https:'
    ? 'wss:'
    : 'ws:'
  url.pathname = `${stripTrailingSlash(url.pathname)}/api/websocket`
  url.search = ''
  url.hash = ''
  return url.toString()
}

export const createHomeWatcher = ({ backoffMs = DEFAULT_BACKOFF_MS, config, onError, store, token }: HomeWatcherOptions) => {
  const watched = config.watchDomains.length > 0 || config.watchEntities.length > 0
  const lastEmittedAt = new Map<string, number>()
  let socket: null | WebSocket = null
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let attempt = 0
  let scheduled = false

  const report = (message: string): void => {
    if (onError !== undefined)
      onError(message)
    else
      stderr.write(`ravuhome: ${message}\n`)
  }

  let scheduleReconnect: () => void = () => {}

  const matches = (entityId: string): boolean => {
    if (config.ignoreEntities.includes(entityId))
      return false
    const domain = entityId.slice(0, entityId.indexOf('.'))
    return config.watchEntities.includes(entityId) || config.watchDomains.includes(domain)
  }

  const handleStateChanged = (data: Record<string, unknown>): void => {
    const entityId = typeof data.entity_id === 'string'
      ? data.entity_id
      : ''
    if (entityId === '' || !matches(entityId))
      return
    const oldState = recordOf(data.old_state)
    const newState = recordOf(data.new_state)
    if (newState === null || newState.state === undefined)
      return
    if (oldState?.state !== undefined && String(oldState.state) === String(newState.state))
      return
    const now = Date.now()
    const last = lastEmittedAt.get(entityId)
    if (last !== undefined && now - last < config.cooldownMs)
      return
    lastEmittedAt.set(entityId, now)
    const friendly = recordOf(newState.attributes)?.friendly_name
    const timestamp = typeof newState.last_changed === 'string' && newState.last_changed !== ''
      ? newState.last_changed
      : new Date(now).toISOString()
    store.recordChange({
      entityId,
      ...(typeof friendly === 'string' && friendly !== '' && { friendlyName: friendly }),
      from: oldState?.state === undefined
        ? 'unknown'
        : String(oldState.state),
      timestamp,
      to: String(newState.state),
    })
  }

  const connect = (): void => {
    if (stopped || !watched)
      return
    if (token === undefined || token === '') {
      report('Home Assistant token is not set, so state changes cannot be watched')
      scheduleReconnect()
      return
    }
    let current: WebSocket
    try {
      current = new WebSocket(websocketUrl(config.url))
    }
    catch (error) {
      const detail = error instanceof Error
        ? error.message
        : String(error)
      report(`could not connect to Home Assistant: ${detail}`)
      scheduleReconnect()
      return
    }
    socket = current
    current.addEventListener('message', (event) => {
      if (socket !== current || stopped)
        return
      let parsed: unknown
      try {
        parsed = JSON.parse(String(event.data))
      }
      catch {
        return
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        return
      const message = parsed as Record<string, unknown>
      if (message.type === 'auth_required') {
        current.send(JSON.stringify({ access_token: token, type: 'auth' }))
      }
      else if (message.type === 'auth_ok') {
        attempt = 0
        current.send(JSON.stringify({ event_type: 'state_changed', id: 1, type: 'subscribe_events' }))
      }
      else if (message.type === 'auth_invalid') {
        const detail = typeof message.message === 'string'
          ? message.message
          : 'authentication failed'
        report(`Home Assistant authentication failed: ${detail}`)
        current.close()
      }
      else if (message.type === 'event') {
        const payload = (message.event ?? {}) as Record<string, unknown>
        if (payload.event_type === 'state_changed')
          handleStateChanged((payload.data ?? {}) as Record<string, unknown>)
      }
    })
    current.addEventListener('error', () => {
      if (socket !== current)
        return
      socket = null
      scheduleReconnect()
    })
    current.addEventListener('close', () => {
      if (socket !== current)
        return
      socket = null
      scheduleReconnect()
    })
  }

  scheduleReconnect = (): void => {
    if (stopped || scheduled)
      return
    scheduled = true
    const delays = backoffMs.length === 0
      ? [5000]
      : backoffMs
    const delay = delays[Math.min(attempt, delays.length - 1)] ?? 5000
    attempt += 1
    timer = setTimeout(() => {
      scheduled = false
      timer = undefined
      connect()
    }, delay)
  }

  return {
    start: (): void => {
      if (!watched)
        return
      connect()
    },
    stop: (): void => {
      stopped = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      scheduled = false
      const current = socket
      socket = null
      try {
        current?.close()
      }
      catch {
      }
    },
    watched,
  }
}

export type HomeWatcher = ReturnType<typeof createHomeWatcher>
