import type { Entry } from '@ravu/journal'
import type { ToolResultPart } from '@xsai/text'
import type { Subprocess } from 'bun'
import type { OnTestFinishedHandler } from 'vitest'

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath, env as processEnv } from 'node:process'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, vi } from 'vitest'

import { waitForReady } from './ready'

export interface ModelRequest {
  input: { call_id?: string, content?: unknown, output?: unknown, role?: string, type: string }[]
  instructions?: string
  tools?: { name?: string }[]
}

export type Reply = (() => Promise<Reply>) | { calls: [name: string, id: string, args?: string][] } | { failure: number } | { text: string }

const event = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`

const reply = async (next: Reply): Promise<Response> => {
  if (typeof next === 'function')
    return reply(await next())
  if ('failure' in next)
    return new Response('{"error":{"message":"down"}}', { status: next.failure })
  const output = 'text' in next
    ? [
        {
          content: [
            { text: next.text, type: 'output_text' },
          ],
          id: 'msg-1',
          role: 'assistant',
          type: 'message',
        },
      ]
    : next.calls.map(([name, id, args]) => ({
        arguments: args ?? '{}',
        call_id: id,
        id: `fc-${id}`,
        name,
        type: 'function_call',
      }))
  const body = event({
    response: { id: 'resp-1', model: 'scripted', status: 'in_progress' },
    type: 'response.created',
  })
  + event({
    response: {
      id: 'resp-1',
      model: 'scripted',
      output,
      status: 'completed',
    },
    type: 'response.completed',
  })
  return new Response(`${body}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const eventId = (entry: Entry): string | undefined =>
  'eventId' in entry.data
    ? entry.data.eventId
    : undefined

export interface HostHarness {
  clockLog: () => string[]
  db: () => string
  diagnostics: string[]
  dir: string
  entries: () => Promise<Entry[]>
  eventId: (entry: Entry) => string | undefined
  fakeMarks: () => string[]
  fakeServer: (env?: Record<string, string>, extra?: Record<string, unknown>) => Record<string, unknown>
  hostEnv: (servers: Record<string, unknown>, env?: Record<string, string>) => Record<string, string>
  kill: (host: Subprocess<'pipe', 'pipe', 'pipe'>) => Promise<void>
  marks: () => string[]
  requests: ModelRequest[]
  script: Reply[]
  send: (host: Subprocess<'pipe', 'pipe', 'pipe'>, line: string) => Promise<void>
  startHost: (env?: Record<string, string>) => Promise<Subprocess<'pipe', 'pipe', 'pipe'>>
  stored: (id: string) => boolean
  toolNames: (request: ModelRequest) => string[]
  toolResults: () => Promise<ToolResultPart[]>
  url: string
  waitForRequests: (count: number) => Promise<void>
}

export const useHost = (onTestFinished: (fn: OnTestFinishedHandler) => void): HostHarness => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-host-'))
  const hosts: Subprocess<'pipe', 'pipe', 'pipe'>[] = []
  const diagnostics: string[] = []
  let unexpectedRequests = 0
  const script: Reply[] = []
  const requests: ModelRequest[] = []

  const server = Bun.serve({
    fetch: async (request) => {
      const body = await request.json() as ModelRequest
      requests.push({
        ...body,
        instructions: body.instructions ?? body.input.find(item => item.role === 'system')?.content as string | undefined,
      })
      const next = script.shift()
      if (next === undefined) {
        unexpectedRequests += 1
        return reply({ text: '' })
      }
      return reply(next)
    },
    port: 0,
  })

  const db = (): string => join(dir, 'ravu.db')
  const fakeMarks = (): string[] => existsSync(join(dir, 'fake-marks'))
    ? readFileSync(join(dir, 'fake-marks'), 'utf8').trim().split('\n')
    : []
  const clockLog = (): string[] => existsSync(join(dir, 'clock'))
    ? readFileSync(join(dir, 'clock'), 'utf8').trim().split('\n').filter(Boolean)
    : []
  const marks = (): string[] => existsSync(join(dir, 'marks'))
    ? readFileSync(join(dir, 'marks'), 'utf8').trim().split('\n')
    : []

  const fakeServer = (env: Record<string, string> = {}, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    args: [
      join(import.meta.dirname, '../mcp/fixtures/fake-mcp-server.ts'),
    ],
    command: execPath,
    env: {
      FAKE_MARKER: join(dir, 'fake-marks'),
      ...env,
    },
    ...extra,
  })

  const hostEnv = (servers: Record<string, unknown>, env: Record<string, string> = {}): Record<string, string> => ({
    HOST_MCP: JSON.stringify({ mcpServers: servers }),
    ...env,
  })

  const entries = async (): Promise<Entry[]> => {
    const journal = createSqliteJournal({
      path: db(),
    })
    const all = await journal.query()
    await journal.close()
    return all
  }

  const startHost = async (env: Record<string, string> = {}): Promise<Subprocess<'pipe', 'pipe', 'pipe'>> => {
    const host = Bun.spawn([
      'bun',
      join(import.meta.dirname, 'host.ts'),
    ], {
      env: {
        ...processEnv,
        HOST_CLOCK_LOG: join(dir, 'clock'),
        HOST_DB: db(),
        HOST_HOME: dir,
        HOST_MARKER: join(dir, 'marks'),
        HOST_MCP_POLL_FLOOR: '30',
        HOST_URL: `${server.url.origin}/v1/`,
        ...env,
      },
      stderr: 'pipe',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    hosts.push(host)
    void (async () => {
      for await (const chunk of host.stderr.pipeThrough(new TextDecoderStream()))
        diagnostics.push(chunk)
    })()
    await waitForReady(host, diagnostics)
    return host
  }

  const send = async (host: Subprocess<'pipe', 'pipe', 'pipe'>, line: string): Promise<void> => {
    await host.stdin.write(`${line}\n`)
    await host.stdin.flush()
  }

  const kill = async (host: Subprocess<'pipe', 'pipe', 'pipe'>): Promise<void> => {
    host.kill('SIGKILL')
    await host.exited
  }

  const toolResults = async (): Promise<ToolResultPart[]> => (await entries()).flatMap((entry) => {
    if (entry.kind !== 'message' || typeof entry.data.content === 'string')
      return []
    return (entry.data.content as readonly { type: string }[]).filter((part): part is ToolResultPart => part.type === 'tool-result')
  })

  const waitForRequests = async (count: number): Promise<void> => vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(count), { interval: 10, timeout: 25_000 })

  const toolNames = (request: ModelRequest): string[] =>
    (request.tools ?? []).map(tool => tool.name ?? '')

  onTestFinished(async () => {
    await Promise.all(hosts.map(kill))
    await server.stop(true)
    rmSync(dir, { force: true, recursive: true })
    expect(unexpectedRequests, 'the model was called more often than the script expected').toBe(0)
  })

  return {
    clockLog,
    db,
    diagnostics,
    dir,
    entries,
    eventId,
    fakeMarks,
    fakeServer,
    hostEnv,
    kill,
    marks,
    requests,
    get script(): Reply[] {
      return script
    },
    set script(next: Reply[]) {
      script.splice(0, script.length, ...next)
    },
    send,
    startHost,
    stored: (id: string): boolean => existsSync(join(dir, 'attachments', id)),
    toolNames,
    toolResults,
    url: server.url.origin,
    waitForRequests,
  }
}
