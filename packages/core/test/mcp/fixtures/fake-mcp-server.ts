/* eslint-disable @masknet/no-top-level, antfu/no-top-level-await -- this file is a script */
import type { CallToolResult } from '@modelcontextprotocol/server'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { env, exit } from 'node:process'

import { McpServer, ProtocolError } from '@modelcontextprotocol/server'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { registerEvents } from '@ravu/mcp-events'

const mark = (line: string): void => appendFileSync(env.FAKE_MARKER!, `${line}\n`)

interface FakeTool {
  blocks?: CallToolResult['content']
  description?: string
  hang?: boolean
  isError?: boolean
  name: string
  readArgument?: string
  result?: string
  structuredContent?: Record<string, unknown>
}

const tools = JSON.parse(env.FAKE_TOOLS ?? '[]') as FakeTool[]
const checks = JSON.parse(env.FAKE_CHECK ?? '{}') as Record<string, Record<string, unknown>[]>
const events = JSON.parse(env.FAKE_EVENTS ?? '[]') as Record<string, unknown>[]
const resources = JSON.parse(env.FAKE_RESOURCES ?? '{}') as Record<string, undefined | { blob: string, mimeType?: string } | { mimeType?: string, text: string }>
const templates = JSON.parse(env.FAKE_TEMPLATES ?? '[]') as { name: string, uriTemplate: string }[]
const checkCounts = new Map<string, number>()

const createServer = (): McpServer => {
  const mcpServer = new McpServer(
    { name: env.FAKE_NAME ?? 'fake', version: '0.0.0' },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
      instructions: env.FAKE_INSTRUCTIONS,
    },
  )
  const server = mcpServer.server

  server.setRequestHandler('resources/read', (request: { params: { uri: string } }) => {
    mark(`read-resource:${request.params.uri}`)
    const found = resources[request.params.uri]
    if (found === undefined)
      throw new ProtocolError(-32602, `unknown resource '${request.params.uri}'`)
    return {
      contents: [
        {
          uri: request.params.uri,
          ...found,
        },
      ],
    }
  })

  server.setRequestHandler('resources/list', () => ({
    resources: Object.keys(resources).map(uri => ({ name: uri.split('/').at(-1) ?? uri, uri })),
  }))

  server.setRequestHandler('resources/templates/list', () => ({
    resourceTemplates: templates,
  }))

  server.setRequestHandler('tools/list', () => ({
    tools: tools.map(entry => ({
      description: entry.description,
      inputSchema: { type: 'object' },
      name: entry.name,
    })),
  }))

  server.setRequestHandler('tools/call', async (request: { params: { arguments?: Record<string, unknown>, name: string } }) => {
    const { name } = request.params
    mark(`call:${name}`)
    const found = tools.find(entry => entry.name === name)
    if (found === undefined) {
      throw new ProtocolError(-32602, `unknown tool '${name}'`)
    }
    if (found.hang === true) {
      mark(`hang:${name}`)
      await new Promise(() => {})
    }
    const argument = request.params.arguments?.[found.readArgument ?? '']
    if (found.readArgument !== undefined && typeof argument === 'string') {
      mark(`argument:${argument}`)
      const bytes = argument.startsWith('data:')
        ? Buffer.from(argument.slice(argument.indexOf(',') + 1), 'base64')
        : readFileSync(new URL(argument))
      mark(`read:${createHash('sha256').update(bytes).digest('hex')}`)
    }
    if (found.isError === true) {
      return {
        content: [
          { text: found.result ?? 'failed', type: 'text' },
        ],
        isError: true,
      }
    }
    return {
      content: [
        { text: found.result ?? 'ok', type: 'text' },
        ...found.blocks ?? [],
      ],
      ...(found.structuredContent !== undefined && { structuredContent: found.structuredContent }),
    }
  })

  if (events.length > 0) {
    registerEvents(server, {
      events: events.map(descriptor => ({
        ...(descriptor as { name: string }),
        check: ({ cursor }) => {
          const name = (descriptor as { name: string }).name
          const sequence = checks[name] ?? []
          const index = Math.min(checkCounts.get(name) ?? 0, Math.max(sequence.length - 1, 0))
          checkCounts.set(name, (checkCounts.get(name) ?? 0) + 1)
          mark(`check:${name}:${cursor ?? 'null'}`)
          return (sequence[index] ?? {
            cursor: cursor ?? null,
            events: [],
            hasMore: false,
            truncated: false,
          }) as never
        },
      })),
      heartbeatMs: Number.parseInt(env.FAKE_HEARTBEAT_MS ?? '200', 10),
      pollMs: Number.parseInt(env.FAKE_POLL_MS ?? '50', 10),
    })
  }
  return mcpServer
}

if (env.FAKE_STARTS !== undefined)
  appendFileSync(env.FAKE_STARTS, 'start\n')

if (env.FAKE_LEGACY === '1') {
  await createServer().connect(new StdioServerTransport())
}
else {
  serveStdio(createServer)
}

if (env.FAKE_DIE_AFTER_MS !== undefined) {
  const dieTimer = setTimeout(() => {
    mark('died')
    exit(3)
  }, Number.parseInt(env.FAKE_DIE_AFTER_MS, 10))
  dieTimer.unref()
}
