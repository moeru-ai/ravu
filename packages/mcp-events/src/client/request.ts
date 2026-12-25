import type { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

import { fromJsonSchema, SdkError, SdkErrorCode } from '@modelcontextprotocol/client'
import { encodeBase64 } from '@moeru/std/base64'

import { EVENTS_METHODS } from '../protocol/constants'

type TransportFetch = NonNullable<NonNullable<ConstructorParameters<typeof StreamableHTTPClientTransport>[1]>['fetch']>

const MCP_NAME_METHODS = new Set<string>([
  EVENTS_METHODS.poll,
  EVENTS_METHODS.stream,
])

export const anyObjectSchema = fromJsonSchema({ type: 'object' })

export const errorCode = (error: unknown): number | string | undefined =>
  (error as { code?: number | string })?.code

export const isDeadTransport = (error: unknown): boolean =>
  error instanceof SdkError
  && (error.code === SdkErrorCode.ConnectionClosed
    || error.code === SdkErrorCode.NotInitialized
    || error.code === SdkErrorCode.SendFailed)

const encodeMcpName = (value: string): string => {
  const needsBase64
    = value !== value.trim()
      || (value.startsWith('=?base64?') && value.endsWith('?='))
      || Array.from(value).some((ch) => {
        const code = ch.codePointAt(0)!
        return code !== 9 && (code < 32 || code > 126)
      })
  return needsBase64
    ? `=?base64?${encodeBase64(value)}?=`
    : value
}

export const eventsFetch = (baseFetch: TransportFetch = fetch): TransportFetch =>
  async (input, init) => {
    if (init?.method === 'POST' && typeof init.body === 'string') {
      const headers = new Headers(init.headers)
      const method = headers.get('mcp-method')
      if (method !== null && MCP_NAME_METHODS.has(method) && !headers.has('mcp-name')) {
        try {
          const body = JSON.parse(init.body) as { params?: { name?: unknown } }
          if (typeof body.params?.name === 'string') {
            headers.set('mcp-name', encodeMcpName(body.params.name))
            return await baseFetch(input, { ...init, headers })
          }
        }
        catch {}
      }
    }
    return baseFetch(input, init)
  }
