import type { Client, ContentBlock, Tool, Transport } from '@modelcontextprotocol/client'
import type {
  DispatchOptions,
  JsonRpcResponse,
  RawClientDispatch,
  TaskEnabledSession,
  TaskExecutionEvent,
  ToolDeclaration,
  ToolExecution,
} from '@modelcontextprotocol/ext-tasks/client'
import type { JsonValue } from '@modelcontextprotocol/ext-tasks/core'
import type { CallToolResultV1 } from '@modelcontextprotocol/ext-tasks/core/v1'
import type { CallToolResultV2, ErrorV2 } from '@modelcontextprotocol/ext-tasks/core/v2'
import type { NewEntry } from '@ravu/journal'
import type { ToolResultPartContent } from '@xsai/text'

import type { ContentContext } from './content'
import type { McpServerConfig } from './types'

import { isJSONRPCErrorResponse, isJSONRPCResultResponse, SdkError, SdkErrorCode } from '@modelcontextprotocol/client'
import {
  createTaskSessionEndpointId,
  createTaskSessionFromClient,
  DispatchError,
  toolDeclarationFromMcpTool,
} from '@modelcontextprotocol/ext-tasks/client'
import { hasTaskServerCapabilityV2 } from '@modelcontextprotocol/ext-tasks/core/v2'
import { errorMessageFrom } from '@moeru/std/error'
import { z } from 'zod'

import { contentParts } from './content'

export type TaskToolResult = CallToolResultV1 | CallToolResultV2

const resultBlocks = (result: TaskToolResult): readonly ContentBlock[] =>
  Array.isArray(result.content)
    ? result.content as readonly ContentBlock[]
    : []

export const resultText = (result: TaskToolResult): string =>
  resultBlocks(result)
    .filter((block): block is { text: string, type: 'text' } => block.type === 'text')
    .map(block => block.text)
    .join('\n')

export const resultContentParts = async (
  content: ContentContext,
  result: TaskToolResult,
): Promise<ToolResultPartContent[]> => {
  if (result.structuredContent != null) {
    return [
      {
        text: JSON.stringify(result.structuredContent),
        type: 'text',
      },
    ]
  }
  return contentParts(content, resultBlocks(result))
}

export interface CapabilityTaskSession {
  flushCancels: () => Promise<void>
  session: TaskEnabledSession
  setTools: (tools: readonly Tool[]) => void
}

export type TaskExecutionHandle = Extract<ToolExecution<TaskToolResult>, { kind: 'task' }>

const rawRequestSchema = z.object({
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
})

const CANCEL_FLUSH_TIMEOUT_MS = 2000
const INPUT_GRACE_MS = 250

const createRawDispatch = (
  client: Client,
  transport: Transport,
): { dispatch: RawClientDispatch, flushCancels: () => Promise<void> } => {
  const pending = new Map<string, {
    reject: (error: unknown) => void
    resolve: (response: JsonRpcResponse) => void
  }>()
  const inFlightCancels = new Set<Promise<unknown>>()
  const previousOnMessage = transport.onmessage
  const previousOnClose = transport.onclose
  let closed = false
  let nextId = 0

  transport.onmessage = (message, extra) => {
    if ((isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message))
      && typeof message.id === 'string') {
      const entry = pending.get(message.id)
      if (entry !== undefined) {
        pending.delete(message.id)
        if (isJSONRPCResultResponse(message))
          entry.resolve({ kind: 'result', result: message.result as JsonValue })
        else
          entry.resolve({ error: message.error as ErrorV2, kind: 'error' })
        return
      }
    }
    previousOnMessage?.(message, extra)
  }

  transport.onclose = () => {
    closed = true
    const error = new DispatchError('Connection closed', false, {
      cause: new SdkError(SdkErrorCode.ConnectionClosed, 'Connection closed'),
    })
    for (const entry of pending.values())
      entry.reject(error)
    pending.clear()
    previousOnClose?.()
  }

  const dispatch: RawClientDispatch = async (request, options?: DispatchOptions): Promise<JsonRpcResponse> => {
    if (closed) {
      throw new DispatchError('Connection closed', false, {
        cause: new SdkError(SdkErrorCode.ConnectionClosed, 'Connection closed'),
      })
    }
    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new DOMException('The operation was aborted', 'AbortError')
    }
    const parsed = rawRequestSchema.safeParse(request)
    if (!parsed.success)
      throw new DispatchError('Invalid MCP request envelope')

    const id = `ravu-task:${++nextId}`
    const requestAbort = transport.hasPerRequestStream === true
      ? new AbortController()
      : undefined

    const sendCancelNotification = (reason: unknown): void => {
      if (requestAbort !== undefined) {
        requestAbort.abort()
        return
      }
      void client.notification({
        method: 'notifications/cancelled',
        params: {
          reason: errorMessageFrom(reason) ?? String(reason),
          requestId: id,
        },
      }).catch(() => {})
    }

    const run = new Promise<JsonRpcResponse>((resolve, reject) => {
      let settled = false
      let timeoutId: ReturnType<typeof setTimeout> | undefined
      let removeAbort: (() => void) | undefined

      const cleanup = (): void => {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId)
          timeoutId = undefined
        }
        removeAbort?.()
        removeAbort = undefined
        pending.delete(id)
      }

      const fail = (error: unknown): void => {
        if (settled)
          return
        settled = true
        cleanup()
        reject(error)
      }

      const succeed = (response: JsonRpcResponse): void => {
        if (settled)
          return
        settled = true
        cleanup()
        resolve(response)
      }

      const onAbort = (): void => {
        const reason: unknown = options?.signal?.reason
        sendCancelNotification(reason ?? 'Aborted')
        fail(reason instanceof Error
          ? reason
          : new DOMException('The operation was aborted', 'AbortError'))
      }

      pending.set(id, { reject: fail, resolve: succeed })
      if (options?.signal !== undefined) {
        const signal = options.signal
        signal.addEventListener('abort', onAbort, { once: true })
        removeAbort = () => signal.removeEventListener('abort', onAbort)
      }

      const timeoutMs = options?.context?.requestTimeoutMs
      if (timeoutMs !== undefined) {
        timeoutId = setTimeout(() => {
          const timeoutError = new SdkError(SdkErrorCode.RequestTimeout, 'Request timed out', { timeout: timeoutMs })
          sendCancelNotification(timeoutError)
          fail(timeoutError)
        }, timeoutMs)
      }

      void transport.send(
        {
          id,
          jsonrpc: '2.0',
          method: parsed.data.method,
          ...(parsed.data.params !== undefined && { params: parsed.data.params }),
        },
        {
          ...(options?.context?.headers !== undefined && { headers: options.context.headers }),
          onRequestStreamEnd: () => {
            if (!pending.has(id))
              return
            fail(new DispatchError('MCP request stream ended without a response', true))
          },
          ...(requestAbort !== undefined && { requestSignal: requestAbort.signal }),
        },
      ).catch(fail)
    })

    if (parsed.data.method === 'tasks/cancel') {
      const tracked = run.catch(() => {})
      inFlightCancels.add(tracked)
      void tracked.finally(() => {
        inFlightCancels.delete(tracked)
      })
    }

    return run
  }

  const flushCancels = async (): Promise<void> => {
    if (inFlightCancels.size === 0)
      return
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.allSettled([
          ...inFlightCancels,
        ]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, CANCEL_FLUSH_TIMEOUT_MS)
        }),
      ])
    }
    finally {
      if (timer !== undefined)
        clearTimeout(timer)
    }
  }

  return { dispatch, flushCancels }
}

export const createCapabilityTaskSession = async ({
  client,
  clientCapabilities,
  clientInfo,
  config,
  namespace,
  transport,
}: {
  client: Client
  clientCapabilities: Readonly<Record<string, JsonValue>>
  clientInfo: Readonly<Record<string, JsonValue>>
  config: McpServerConfig
  namespace: string
  transport: Transport
}): Promise<CapabilityTaskSession> => {
  const endpointId = await createTaskSessionEndpointId(namespace, 'url' in config
    ? { transport: 'streamable-http', url: config.url }
    : { args: config.args ?? [], command: config.command, transport: 'stdio' })

  const declarations = new Map<string, ToolDeclaration>()
  const tools = {
    currentTool: (name: string) => declarations.get(name),
  }

  const setTools = (listed: readonly Tool[]): void => {
    declarations.clear()
    for (const entry of listed)
      declarations.set(entry.name, toolDeclarationFromMcpTool(entry))
  }

  const supportsV2Tasks = client.getProtocolEra() === 'modern'
    && hasTaskServerCapabilityV2(client.getServerCapabilities())

  if (!supportsV2Tasks) {
    return {
      flushCancels: async () => {},
      session: createTaskSessionFromClient(client, {
        endpointId,
        tools,
      }),
      setTools,
    }
  }

  const protocolVersion = client.getNegotiatedProtocolVersion()
  if (protocolVersion === undefined)
    throw new Error(`server '${namespace}' negotiated modern era without a protocol version`)

  const raw = createRawDispatch(client, transport)
  return {
    flushCancels: raw.flushCancels,
    session: createTaskSessionFromClient(client, {
      endpointId,
      rawDispatch: raw.dispatch,
      tools,
      v2RequestFraming: {
        clientCapabilities,
        clientInfo,
        protocolVersion,
      },
    }),
    setTools,
  }
}

export const settleBackgroundTask = ({
  capability,
  commit,
  content,
  execution,
  isClosing,
  recordName,
}: {
  capability: string
  commit: (entries: NewEntry[]) => Promise<unknown>
  content: ContentContext
  execution: TaskExecutionHandle
  isClosing: () => boolean
  recordName: string
}): void => {
  const taskId = execution.handle.taskId
  let inputTimer: ReturnType<typeof setTimeout> | undefined
  let sawInputRequired = false
  let cancelledForInput = false

  const clearInputTimer = (): void => {
    if (inputTimer === undefined)
      return
    clearTimeout(inputTimer)
    inputTimer = undefined
  }

  const cancelForInput = (): void => {
    clearInputTimer()
    if (cancelledForInput || isClosing())
      return
    cancelledForInput = true
    void execution.cancel().catch(() => {})
  }

  const onEvent = (event: TaskExecutionEvent<TaskToolResult>): void => {
    if (event.type !== 'task')
      return
    if (event.task.status !== 'input_required') {
      sawInputRequired = false
      clearInputTimer()
      return
    }
    if (sawInputRequired) {
      cancelForInput()
      return
    }
    sawInputRequired = true
    const delayMs = event.task.suggestedPollIntervalMs === undefined
      ? 1000 + INPUT_GRACE_MS
      : Math.max(event.task.suggestedPollIntervalMs * 2, 150)
    clearInputTimer()
    inputTimer = setTimeout(cancelForInput, delayMs)
  }

  void (async () => {
    try {
      const { outcome } = await execution.settle({ onEvent })
      clearInputTimer()
      if (isClosing())
        return

      let entry: NewEntry<'event'>
      switch (outcome.status) {
        case 'cancelled': {
          entry = {
            data: {
              capability,
              eventId: taskId,
              eventName: 'task',
              text: cancelledForInput
                ? `${recordName} (task ${taskId}) cancelled: it needed input RAVU cannot give.`
                : `${recordName} (task ${taskId}) cancelled.`,
            },
            key: `${capability}:${taskId}`,
            kind: 'event',
          }
          break
        }
        case 'completed': {
          const result = outcome.result
          const converted = await resultContentParts(content, result)
          const status = result.isError === true
            ? 'completed with error'
            : 'completed'
          entry = {
            data: {
              capability,
              ...(converted.length > 0 && { content: converted }),
              eventId: taskId,
              eventName: 'task',
              text: `${recordName} (task ${taskId}) ${status}.`,
            },
            key: `${capability}:${taskId}`,
            kind: 'event',
          }
          break
        }
        case 'failed': {
          entry = {
            data: {
              capability,
              eventId: taskId,
              eventName: 'task',
              text: `${recordName} (task ${taskId}) failed: ${errorMessageFrom(outcome.error) ?? outcome.error.message}`,
            },
            key: `${capability}:${taskId}`,
            kind: 'event',
          }
          break
        }
      }

      await commit([entry])
    }
    catch (error) {
      clearInputTimer()
      if (!isClosing())
        console.warn('[ravu/mcp] failed to record task outcome:', errorMessageFrom(error) ?? String(error))
    }
  })()
}
