import type { Tool, Transport } from '@modelcontextprotocol/client'
import type { Skill as McpSkillEntry } from '@modelcontextprotocol/client/ext/skills'
import type { TaskEnabledSession } from '@modelcontextprotocol/ext-tasks/client'
import type { JsonValue } from '@modelcontextprotocol/ext-tasks/core'
import type { NewEntry } from '@ravu/journal'
import type { EventsClient } from '@ravu/mcp-events'
import type { ExecutableTool, ToolResultPartContent } from '@xsai/text'

import type { AttachmentStore } from '../attachments'
import type { ContentContext } from './content'
import type { TaskToolResult } from './tasks'
import type { McpOptions, McpServerConfig } from './types'

import { Client, isJSONRPCResultResponse, ProtocolError, SdkError, SdkErrorCode, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client'
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { DispatchError, JsonRpcResponseError, resultFromTaskOutcome, TaskFailedError } from '@modelcontextprotocol/ext-tasks/client'
import { ProtocolDecodeError } from '@modelcontextprotocol/ext-tasks/core'
import { errorMessageFrom } from '@moeru/std/error'
import { EVENTS_EXTENSION_ID, eventsFetch, isDeadTransport, startEventsClient } from '@ravu/mcp-events'
import { tool } from '@xsai/text'
import { z } from 'zod'

import { attachmentId } from '../attachments'
import { LOST_RESULT } from '../loop/lost-calls'
import { contentInEvent } from './content'
import { createMcpSink } from './mcp-events'
import { recordName } from './names'
import { createCapabilityTaskSession, resultContentParts, resultText, settleBackgroundTask } from './tasks'

interface Failure {
  down: boolean
  login: boolean
  lost: boolean
}

const unwrapFailure = (error: unknown): unknown => {
  if (error instanceof TaskFailedError && error.cause !== undefined)
    return unwrapFailure(error.cause)
  if (error instanceof DispatchError && error.cause !== undefined)
    return unwrapFailure(error.cause)
  return error
}

const failureOf = (rawError: unknown): Failure => {
  const error = unwrapFailure(rawError)
  if (error instanceof UnauthorizedError)
    return { down: true, login: true, lost: false }
  if (isDeadTransport(error))
    return { down: true, login: false, lost: true }
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout)
    return { down: false, login: false, lost: true }
  if (error instanceof DOMException && error.name === 'AbortError')
    return { down: false, login: false, lost: true }
  if (error instanceof ProtocolError || error instanceof JsonRpcResponseError || error instanceof ProtocolDecodeError)
    return { down: false, login: false, lost: false }
  return { down: true, login: false, lost: false }
}

export interface Capability {
  client: Client
  closing: boolean
  commit: (entries: NewEntry[]) => Promise<unknown>
  config: McpServerConfig
  content: ContentContext
  down: boolean
  events: EventsClient
  flushTaskCancels: () => Promise<void>
  namespace: string
  setTaskTools: (tools: readonly Tool[]) => void
  skills: McpSkillEntry[]
  skillsClient: SkillsClient
  startEvents: () => void
  taskSession: TaskEnabledSession
  transport: 'http' | 'stdio'
}

interface McpToolContext {
  attachments: AttachmentStore
  callTool: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<ToolCallOutcome>
  content: ContentContext
  recordName: string
  transport: 'http' | 'stdio'
}

type ToolCallOutcome
  = | { result: TaskToolResult, type: 'immediate' }
    | { taskId: string, type: 'task' }

const argsSchema = z.record(z.string(), z.unknown())

const listTools = async (client: Client): Promise<Tool[]> => {
  const listed: Tool[] = []
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor === undefined
      ? undefined
      : { cursor })
    listed.push(...page.tools ?? [])
    cursor = page.nextCursor
  } while (cursor !== undefined)
  return listed
}

const modelOutput = async (result: TaskToolResult, content: ContentContext): Promise<string | ToolResultPartContent[]> => {
  if (result.structuredContent != null)
    return JSON.stringify(result.structuredContent)
  const parts = await resultContentParts(content, result)
  return parts.length > 0 && parts.every(part => part.type === 'text')
    ? parts.map(part => (part as { text: string }).text).join('\n')
    : parts
}

const resolveAttachments = (value: unknown, ctx: McpToolContext): unknown => {
  if (typeof value === 'string') {
    const id = attachmentId(value)
    if (id === undefined)
      return value
    return ctx.transport === 'http'
      ? ctx.attachments.dataUrl(id)
      : ctx.attachments.fileUrl(id)
  }
  if (Array.isArray(value))
    return value.map(item => resolveAttachments(item, ctx))
  const record = argsSchema.safeParse(value)
  return record.success
    ? Object.fromEntries(Object.entries(record.data).map(([key, item]) => [
        key,
        resolveAttachments(item, ctx),
      ]))
    : value
}

const mcpTool = (ctx: McpToolContext, info: Tool): ExecutableTool => {
  const inputSchema: Record<string, unknown> = info.inputSchema ?? { type: 'object' }
  return tool({
    description: info.description,
    execute: async (input, options) => {
      if (options === undefined)
        throw new Error('MCP tool execution requires a call id')
      const args = argsSchema.safeParse(input)
      let outcome: ToolCallOutcome
      try {
        outcome = await ctx.callTool(info.name, args.success
          ? resolveAttachments(args.data, ctx) as Record<string, unknown>
          : {}, options.signal)
      }
      catch (error) {
        if (options.signal?.aborted || failureOf(error).lost)
          throw new Error(`${ctx.recordName}: ${LOST_RESULT}`)
        throw new Error(`${ctx.recordName}: ${errorMessageFrom(error)}`)
      }
      if (outcome.type === 'task')
        return `Task started (${outcome.taskId}); its result will arrive as an event.`
      if (outcome.result.isError === true)
        throw new Error(`${ctx.recordName}: ${resultText(outcome.result)}`)
      return modelOutput(outcome.result, ctx.content)
    },
    inputSchema,
    name: ctx.recordName,
  })
}

const withoutMetadata = (frontmatter: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(frontmatter).filter(([key]) => key !== 'metadata'))

const skillWithFrontmatter = z.looseObject({
  frontmatter: z.looseObject({}),
})

const skillWithoutMetadata = (value: unknown): unknown => {
  const parsed = skillWithFrontmatter.safeParse(value)
  return parsed.success
    ? {
        ...parsed.data,
        frontmatter: withoutMetadata(parsed.data.frontmatter),
      }
    : value
}

// Skills written for OpenClaw nest maps and lists under `metadata`, which the Skills extension refuses; RAVU never reads `metadata`.
const dropSkillMetadata = (transport: Transport): void => {
  const deliver = transport.onmessage
  transport.onmessage = (message, extra) => {
    if (!isJSONRPCResultResponse(message)) {
      deliver?.(message, extra)
      return
    }
    const { skill, skills } = message.result
    deliver?.({
      ...message,
      result: {
        ...message.result,
        ...(Array.isArray(skills) && {
          skills: skills.map(skillWithoutMetadata),
        }),
        ...(skill !== undefined && {
          skill: skillWithoutMetadata(skill),
        }),
      },
    }, extra)
  }
}

const frontmatterWithoutMetadata = (yaml: string): Record<string, unknown> =>
  withoutMetadata(z.record(z.string(), z.unknown()).parse(Bun.YAML.parse(yaml)))

/** The SDK probes a subclass of its stdio transport on the server's own process instead of spawning a sibling first. A server with Events subscriptions speaks the 2026-07-28 revision, so it answers the probe and starts once. */
class EventsStdioClientTransport extends StdioClientTransport {}

export const connectServer = async (
  namespace: string,
  config: McpServerConfig,
  options: McpOptions,
  commit: (entries: NewEntry[]) => Promise<unknown>,
  onDown: (capability: Capability, needsLogin?: boolean) => void,
): Promise<Capability> => {
  const clientInfo = { name: 'ravu', version: '0.0.0' }
  const clientCapabilities = {
    extensions: {
      [EVENTS_EXTENSION_ID]: {},
    },
  }
  const client = new Client(clientInfo, {
    capabilities: clientCapabilities,
    versionNegotiation: { mode: 'auto' },
  })
  const content: ContentContext = {
    attachments: options.attachments,
    readResource: async uri => client.readResource({ uri }),
    ...(options.transcription !== undefined && { transcription: options.transcription }),
  }
  const transport = 'url' in config
    ? new StreamableHTTPClientTransport(new URL(config.url), {
        ...(config.authProvider !== undefined && { authProvider: config.authProvider }),
        fetch: eventsFetch(),
        ...(config.headers !== undefined && {
          requestInit: { headers: config.headers },
        }),
      })
    : new (config.subscriptions === undefined || config.subscriptions.length === 0
        ? StdioClientTransport
        : EventsStdioClientTransport)({
        args: config.args ?? [],
        command: config.command,
        ...(config.cwd !== undefined && { cwd: config.cwd }),
        env: {
          ...getDefaultEnvironment(),
          ...config.env,
        },
        stderr: 'inherit',
      })
  const sink = createMcpSink({
    capability: namespace,
    commit,
    content: async data => contentInEvent(content, data),
    journal: options.journal,
  })
  let capability: Capability | undefined
  transport.onclose = () => {
    if (capability === undefined)
      return
    onDown(capability)
  }
  try {
    await client.connect(transport)
  }
  catch (error) {
    if (error instanceof UnauthorizedError)
      throw error
    throw new Error(`server '${namespace}' failed to start: ${errorMessageFrom(error)}`)
  }
  let taskSession: Awaited<ReturnType<typeof createCapabilityTaskSession>>
  try {
    taskSession = await createCapabilityTaskSession({
      client,
      clientCapabilities,
      clientInfo,
      config,
      namespace,
      transport,
    })
  }
  catch (error) {
    await client.close().catch(() => {})
    throw error
  }
  dropSkillMetadata(transport)
  const connected: Capability = {
    client,
    closing: false,
    commit,
    config,
    content,
    down: false,
    events: {
      stop: async () => {},
    },
    flushTaskCancels: taskSession.flushCancels,
    namespace,
    setTaskTools: taskSession.setTools,
    skills: [],
    skillsClient: new SkillsClient(client, {
      parseFrontmatter: frontmatterWithoutMetadata,
      skipInvalid: true,
    }),
    startEvents: () => {
      connected.events = startEventsClient(client, {
        pollFloorMs: options.pollFloorMs,
        resumeMaxAgeMs: options.resumeMaxAgeMs,
        sink,
        subscriptions: config.subscriptions ?? [],
      })
    },
    taskSession: taskSession.session,
    transport: 'url' in config
      ? 'http'
      : 'stdio',
  }
  capability = connected
  return connected
}

export const listCapabilitySkills = async (capability: Capability, timeout?: number): Promise<McpSkillEntry[]> => {
  if (!capability.skillsClient.supported)
    return []
  const { invalid, skills } = await capability.skillsClient.list(
    undefined,
    timeout === undefined
      ? undefined
      : { timeout },
  )
  for (const entry of invalid)
    console.warn(`[ravu/mcp] skipped invalid skill from '${capability.namespace}' (${entry.uri ?? `#${entry.index}`}): ${entry.reason}`)
  return skills
}

export const listCapabilityTools = async (
  capability: Capability,
  options: McpOptions,
  onDown: (capability: Capability, needsLogin?: boolean) => void,
): Promise<{ erase: ((args: Record<string, unknown>) => Promise<TaskToolResult>) | undefined, tools: ExecutableTool[] }> => {
  const listed = await listTools(capability.client)
  capability.setTaskTools(listed)
  const eraseName = options.eraseTools?.[capability.namespace]
  return {
    erase: eraseName === undefined
      ? undefined
      : async (args) => {
        const execution = await capability.taskSession.callTool(
          eraseName,
          args as Record<string, JsonValue>,
          { requestTimeoutMs: options.callTimeoutMs },
        )
        const { outcome } = await execution.settle()
        return resultFromTaskOutcome(outcome)
      },
    tools: listed.flatMap((info) => {
      if (info.name === eraseName)
        return []
      const fullName = recordName(capability.namespace, info.name)
      return [
        mcpTool(
          {
            attachments: options.attachments,
            callTool: async (name, args, signal) => {
              if (capability.down)
                throw new Error(`${capability.namespace} is unavailable.`)
              const callAbort = new AbortController()
              const forwardAbort = (): void => callAbort.abort(signal?.reason)
              if (signal?.aborted)
                callAbort.abort(signal.reason)
              else
                signal?.addEventListener('abort', forwardAbort, { once: true })
              try {
                const execution = await capability.taskSession.callTool(
                  name,
                  args as Record<string, JsonValue>,
                  {
                    requestTimeoutMs: options.callTimeoutMs,
                    signal: callAbort.signal,
                  },
                )
                if (execution.kind === 'task') {
                  settleBackgroundTask({
                    capability: capability.namespace,
                    commit: capability.commit,
                    content: capability.content,
                    execution,
                    isClosing: () => capability.closing,
                    recordName: fullName,
                  })
                  return { taskId: execution.handle.taskId, type: 'task' }
                }
                const { outcome } = await execution.settle()
                return {
                  result: resultFromTaskOutcome(outcome),
                  type: 'immediate',
                }
              }
              catch (error) {
                if (!signal?.aborted) {
                  const failure = failureOf(error)
                  if (failure.login)
                    onDown(capability, true)
                  else if (failure.down)
                    onDown(capability)
                }
                throw error
              }
              finally {
                signal?.removeEventListener('abort', forwardAbort)
              }
            },
            content: capability.content,
            recordName: fullName,
            transport: capability.transport,
          },
          info,
        ),
      ]
    }),
  }
}
