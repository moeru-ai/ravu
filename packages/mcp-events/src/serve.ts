import type { McpServer } from '@modelcontextprotocol/server'
import type { StdioServerHandle } from '@modelcontextprotocol/server/stdio'

import process, { stderr, stdin, stdout } from 'node:process'

import { createMcpHandler } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { errorMessageFrom } from '@moeru/std/error'

export interface ServeOptions {
  close?: () => Promise<void> | void
  createServer: () => McpServer
  host?: string
  name: string
  port?: number
  transport: 'http' | 'stdio'
}

export const serveMcp = async ({ close: cleanUp, createServer, host, name, port, transport }: ServeOptions): Promise<(code?: number) => Promise<void>> => {
  let closing = false
  let http: ReturnType<typeof Bun.serve> | undefined
  let stdio: StdioServerHandle | undefined
  const close = async (code = 0): Promise<void> => {
    if (closing)
      return
    closing = true
    try {
      if (http !== undefined)
        await http.stop(true)
      if (stdio !== undefined)
        await stdio.close()
      await cleanUp?.()
    }
    finally {
      process.exit(code)
    }
  }

  if (transport === 'http') {
    const handler = createMcpHandler(createServer, {
      onerror: error => stderr.write(`${name}: ${errorMessageFrom(error)}\n`),
    })
    http = Bun.serve({
      fetch: async request => new URL(request.url).pathname === '/mcp'
        ? handler.fetch(request)
        : new Response('Not found', { status: 404 }),
      hostname: host ?? '127.0.0.1',
      idleTimeout: 0,
      port: port ?? 3000,
    })
    stderr.write(`${name}: MCP HTTP listening at http://${http.hostname}:${http.port}/mcp\n`)
  }
  else {
    stdio = serveStdio(createServer, {
      onerror: error => stderr.write(`${name}: ${errorMessageFrom(error)}\n`),
    })
    stdin.on('end', () => void close())
    stdin.on('close', () => void close())
    stdout.on('error', () => void close())
  }
  process.once('SIGINT', () => void close())
  process.once('SIGTERM', () => void close())
  return close
}
