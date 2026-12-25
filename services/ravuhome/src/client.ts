import { stripTrailingSlash } from './config'

export const ENTITY_ID_RE = /^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/
export const SERVICE_NAME_RE = /^[a-z][a-z0-9_]*$/
export const BLOCKED_DOMAINS = new Set([
  'command_line',
  'hassio',
  'pyscript',
  'python_script',
  'rest_command',
  'shell_command',
])

export interface HaDomainServices {
  domain: string
  services: HaServiceSummary[]
}

export interface HaEntitySummary {
  entityId: string
  friendlyName?: string
  lastChanged: string
  state: string
}

export interface HaPing {
  message: string
  version?: string
}

export interface HaServiceSummary {
  description?: string
  name: string
}

export interface RavuhomeClientOptions {
  baseUrl: string
  requestTimeoutMs?: number
  token: string | undefined
}

interface HaState {
  attributes?: Record<string, unknown>
  entity_id?: unknown
  last_changed?: unknown
  last_updated?: unknown
  state?: unknown
}

const friendlyNameOf = (state: HaState): string | undefined => {
  const name = state.attributes?.friendly_name
  return typeof name === 'string' && name !== ''
    ? name
    : undefined
}

const textOf = (value: unknown): string => typeof value === 'string'
  ? value
  : String(value ?? '')

export const clientErrorMessage = (body: unknown, status: number): string => {
  if (body !== null && typeof body === 'object') {
    const record = body as Record<string, unknown>
    const detail = record.message ?? record.error
    if (typeof detail === 'string' && detail !== '')
      return `Home Assistant returned HTTP ${status}: ${detail}`
  }
  return `Home Assistant returned HTTP ${status}`
}

export const createRavuhomeClient = ({ baseUrl, requestTimeoutMs = 15_000, token }: RavuhomeClientOptions) => {
  const base = stripTrailingSlash(baseUrl)

  const request = async (path: string, init: { body?: string, method?: string } = {}): Promise<unknown> => {
    if (token === undefined || token === '')
      throw new Error('HASS_TOKEN is not set')
    const response = await fetch(`${base}${path}`, {
      ...(init.body !== undefined && { body: init.body }),
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: init.method ?? 'GET',
      signal: AbortSignal.timeout(requestTimeoutMs),
    })
    const text = await response.text()
    let body: unknown = null
    if (text !== '') {
      try {
        body = JSON.parse(text) as unknown
      }
      catch {
        body = text
      }
    }
    if (!response.ok)
      throw new Error(clientErrorMessage(body, response.status))
    return body
  }

  const ping = async (): Promise<HaPing> => {
    const body = await request('/api/') as HaState & { message?: unknown, version?: unknown }
    return {
      message: typeof body.message === 'string'
        ? body.message
        : 'ok',
      ...(typeof body.version === 'string' && { version: body.version }),
    }
  }

  const listEntities = async (options: { domain?: string, limit?: number, query?: string } = {}): Promise<{ entities: HaEntitySummary[], total: number }> => {
    const body = await request('/api/states')
    const states = Array.isArray(body)
      ? body as HaState[]
      : []
    const query = options.query?.toLowerCase()
    const filtered = states.filter((state) => {
      const entityId = textOf(state.entity_id)
      if (options.domain !== undefined && options.domain !== '' && !entityId.startsWith(`${options.domain}.`))
        return false
      if (query !== undefined && query !== '') {
        const friendly = friendlyNameOf(state)?.toLowerCase() ?? ''
        if (!entityId.toLowerCase().includes(query) && !friendly.includes(query))
          return false
      }
      return true
    })
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200)
    return {
      entities: filtered.slice(0, limit).map(state => ({
        entityId: textOf(state.entity_id),
        ...(friendlyNameOf(state) !== undefined && {
          friendlyName: friendlyNameOf(state),
        }),
        lastChanged: textOf(state.last_changed ?? state.last_updated),
        state: textOf(state.state),
      })),
      total: filtered.length,
    }
  }

  const getState = async (entityId: string): Promise<unknown> => {
    if (!ENTITY_ID_RE.test(entityId))
      throw new Error(`'${entityId}' is not a valid entity id`)
    return request(`/api/states/${entityId}`)
  }

  const listServices = async (domain?: string): Promise<HaDomainServices[]> => {
    const body = await request('/api/services') as Record<string, Record<string, { description?: unknown }>>
    return Object.entries(body ?? {})
      .filter(([name]) => !BLOCKED_DOMAINS.has(name) && (domain === undefined || domain === '' || name === domain))
      .sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([name, services]) => ({
        domain: name,
        services: Object.entries(services ?? {})
          .sort(([left], [right]) => left.localeCompare(right, 'en'))
          .map(([service, detail]) => ({
            ...(typeof detail?.description === 'string' && detail.description !== '' && { description: detail.description }),
            name: service,
          })),
      }))
  }

  const callService = async (serviceDomain: string, service: string, data?: Record<string, unknown>): Promise<unknown> => {
    if (!SERVICE_NAME_RE.test(serviceDomain))
      throw new Error(`'${serviceDomain}' is not a valid service domain`)
    if (!SERVICE_NAME_RE.test(service))
      throw new Error(`'${service}' is not a valid service name`)
    if (BLOCKED_DOMAINS.has(serviceDomain))
      throw new Error(`the '${serviceDomain}' domain is blocked`)
    return request(`/api/services/${serviceDomain}/${service}`, {
      body: JSON.stringify(data ?? {}),
      method: 'POST',
    })
  }

  return {
    callService,
    getState,
    listEntities,
    listServices,
    ping,
  }
}

export type RavuhomeClient = ReturnType<typeof createRavuhomeClient>
