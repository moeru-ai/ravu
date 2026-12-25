import type { LanguageModel, ToolResultPart } from '@xsai/text'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { describe, expect, it, vi } from 'vitest'

import { systemClock } from '../../src'
import { createFakeHost, say, scripted, stream, toolCall } from '../../src/testing'

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
const PNG_ID = `${createHash('sha256').update(Buffer.from(PNG_BASE64, 'base64')).digest('hex')}.png`
const TASK_TIME = '2026-11-25T10:00:00Z'

interface FakeTaskState {
  error?: { code: number, message: string }
  inputRequests?: Record<string, unknown>
  pollIntervalMs?: number
  result?: Record<string, unknown>
  status: 'cancelled' | 'completed' | 'failed' | 'input_required' | 'working'
  statusMessage?: string
  taskId: string
}

interface RecordedRequest {
  headers: {
    mcpMethod: null | string
    mcpName: null | string
    mcpProtocolVersion: null | string
  }
  method: string
  params: Record<string, unknown> | undefined
}

const createFakeTasksServer = ({
  advertiseTasks = true,
  onToolCall,
  tasks = new Map<string, FakeTaskState>(),
  tools,
}: {
  advertiseTasks?: boolean
  onToolCall: (name: string, args: Record<string, unknown>) => {
    body: Record<string, unknown>
  }
  tasks?: Map<string, FakeTaskState>
  tools: { description?: string, name: string }[]
}) => {
  const recorded: RecordedRequest[] = []
  const updates: { inputResponses: unknown, taskId: string }[] = []
  const cancelledIds: string[] = []
  const getCalls = new Map<string, number>()
  const onGet = new Map<string, (task: FakeTaskState, pollCount: number) => void>()

  const server = Bun.serve({
    fetch: async (request) => {
      if (request.method !== 'POST')
        return new Response(null, { status: 405 })
      const body = await request.json() as {
        id?: number | string
        method: string
        params?: Record<string, unknown>
      }
      recorded.push({
        headers: {
          mcpMethod: request.headers.get('mcp-method'),
          mcpName: request.headers.get('mcp-name'),
          mcpProtocolVersion: request.headers.get('mcp-protocol-version'),
        },
        method: body.method,
        params: body.params,
      })

      const ok = (result: Record<string, unknown>): Response =>
        Response.json({
          id: body.id,
          jsonrpc: '2.0',
          result: {
            resultType: 'complete',
            ...result,
          },
        })

      switch (body.method) {
        case 'server/discover':
          return ok({
            capabilities: {
              ...(advertiseTasks && {
                extensions: {
                  'io.modelcontextprotocol/tasks': {},
                },
              }),
              tools: {},
            },
            supportedVersions: ['2026-07-28'],
          })
        case 'tasks/cancel': {
          const taskId = String(body.params?.taskId ?? '')
          cancelledIds.push(taskId)
          const task = tasks.get(taskId)
          if (task !== undefined)
            task.status = 'cancelled'
          return ok({})
        }
        case 'tasks/get': {
          const taskId = String(body.params?.taskId ?? '')
          const task = tasks.get(taskId)
          if (task === undefined) {
            return Response.json({
              error: { code: -32602, message: `Task not found: ${taskId}` },
              id: body.id,
              jsonrpc: '2.0',
            })
          }
          const count = (getCalls.get(taskId) ?? 0) + 1
          getCalls.set(taskId, count)
          onGet.get(taskId)?.(task, count)
          return ok({
            createdAt: TASK_TIME,
            lastUpdatedAt: TASK_TIME,
            ...(task.pollIntervalMs !== undefined && { pollIntervalMs: task.pollIntervalMs }),
            status: task.status,
            ...(task.statusMessage !== undefined && { statusMessage: task.statusMessage }),
            taskId: task.taskId,
            ttlMs: 60_000,
            ...(task.status === 'completed' && { result: task.result }),
            ...(task.status === 'failed' && { error: task.error }),
            ...(task.status === 'input_required' && { inputRequests: task.inputRequests }),
          })
        }
        case 'tasks/update': {
          const taskId = String(body.params?.taskId ?? '')
          updates.push({
            inputResponses: body.params?.inputResponses,
            taskId,
          })
          return ok({})
        }
        case 'tools/call': {
          const name = String(body.params?.name ?? '')
          const args = (body.params?.arguments ?? {}) as Record<string, unknown>
          const outcome = onToolCall(name, args)
          return Response.json({
            id: body.id,
            jsonrpc: '2.0',
            result: outcome.body,
          })
        }
        case 'tools/list':
          return ok({
            cacheScope: 'private',
            tools: tools.map(tool => ({
              description: tool.description,
              inputSchema: { type: 'object' },
              name: tool.name,
            })),
            ttlMs: 0,
          })
        default:
          return Response.json({
            error: { code: -32601, message: `Method not found: ${body.method}` },
            id: body.id,
            jsonrpc: '2.0',
          })
      }
    },
    port: 0,
  })

  return {
    cancelledIds,
    onGet,
    recorded,
    server,
    tasks,
    updates,
    url: `${server.url.origin}/mcp`,
  }
}

const setupHost = async (url: string, model: LanguageModel) => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-mcp-tasks-'))
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = await createFakeHost({
    clock: systemClock,
    decision: async () => {
      throw new Error('The mcp plugin has no decision model.')
    },
    journal,
    manifests: {
      world: {
        mcpServers: {
          world: { url },
        },
      },
    },
    model,
    settings: {
      character: '',
      home: dir,
      timeZone: 'UTC',
    },
  })
  return {
    cleanup: async () => {
      await host.stop()
      await journal.close()
      rmSync(dir, { force: true, recursive: true })
    },
    dir,
    host,
    journal,
  }
}

const sendEvent = async (host: Awaited<ReturnType<typeof setupHost>>['host'], text: string): Promise<void> => {
  await host.ravu.commit([
    {
      data: { capability: 'test', text },
      kind: 'event',
    },
  ])
  await host.idle()
}

const toolResultsOf = async (journal: ReturnType<typeof createSqliteJournal>): Promise<ToolResultPart[]> =>
  (await journal.query()).flatMap(entry => entry.kind === 'message' && typeof entry.data.content !== 'string'
    ? (entry.data.content as readonly { type: string }[]).filter((part): part is ToolResultPart => part.type === 'tool-result')
    : [])

describe('tasks as events', () => {
  it('returns immediate results unchanged and wakes her with converted content when a task completes', async () => {
    const seenInputs: unknown[] = []
    const tasks = new Map<string, FakeTaskState>()
    const fake = createFakeTasksServer({
      onToolCall: (name) => {
        if (name === 'instant') {
          return {
            body: {
              content: [
                { text: 'immediate-ok', type: 'text' },
              ],
              resultType: 'complete',
            },
          }
        }
        tasks.set('task-1', {
          pollIntervalMs: 20,
          status: 'working',
          taskId: 'task-1',
        })
        return {
          body: {
            createdAt: TASK_TIME,
            lastUpdatedAt: TASK_TIME,
            pollIntervalMs: 20,
            resultType: 'task',
            status: 'working',
            taskId: 'task-1',
            ttlMs: 60_000,
          },
        }
      },
      tasks,
      tools: [
        { name: 'instant' },
        { name: 'render' },
      ],
    })
    fake.onGet.set('task-1', (task, pollCount) => {
      if (pollCount < 2)
        return
      task.status = 'completed'
      task.result = {
        content: [
          { text: 'done rendering', type: 'text' },
          { data: PNG_BASE64, mimeType: 'image/png', type: 'image' },
        ],
        resultType: 'complete',
      }
    })

    const baseScript = scripted(
      () => stream({
        content: [
          toolCall('world__instant', 'c1'),
          toolCall('world__render', 'c2'),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('started render'),
      say('saw completion'),
    )
    const model: LanguageModel = async (request) => {
      seenInputs.push(request.input)
      return baseScript.model(request)
    }

    const env = await setupHost(fake.url, model)
    try {
      await sendEvent(env.host, 'go')

      const results = await toolResultsOf(env.journal)
      expect(results.find(part => part.callId === 'c1')?.output).toBe('immediate-ok')
      const started = results.find(part => part.callId === 'c2')?.output
      expect(typeof started === 'string' && started.includes('task-1')).toBe(true)

      await vi.waitFor(async () => {
        const events = await env.journal.query({
          kinds: ['event'],
        })
        const taskEvent = events.find(entry => entry.kind === 'event' && entry.data.eventName === 'task')
        expect(taskEvent).toBeDefined()
        await env.host.idle()
        expect(seenInputs.length).toBeGreaterThanOrEqual(3)
      }, { interval: 10, timeout: 5000 })

      const events = await env.journal.query({
        kinds: ['event'],
      })
      const taskEvent = events.find(entry => entry.kind === 'event' && entry.data.eventName === 'task')
      expect(taskEvent?.key).toBe('world:task-1')
      expect(taskEvent?.data).toMatchObject({
        capability: 'world',
        content: [
          { text: 'done rendering', type: 'text' },
          { text: `attachment:${PNG_ID}`, type: 'text' },
          { data: `attachment:${PNG_ID}`, type: 'image' },
        ],
        eventId: 'task-1',
        eventName: 'task',
      })
      expect(taskEvent?.data.text).toContain('world__render')
      expect(taskEvent?.data.text).toContain('completed')
      expect(existsSync(join(env.dir, 'attachments', PNG_ID))).toBe(true)

      const getReq = fake.recorded.find(item => item.method === 'tasks/get')
      expect(getReq?.headers.mcpName).toBe('task-1')
      const callReq = fake.recorded.find(item => item.method === 'tools/call')
      const callMeta = (callReq?.params?._meta as Record<string, unknown> | undefined)?.['io.modelcontextprotocol/clientCapabilities'] as undefined | { extensions?: Record<string, unknown> }
      expect(callMeta?.extensions).toMatchObject({
        'io.modelcontextprotocol/tasks': {},
      })
    }
    finally {
      await env.cleanup()
      await fake.server.stop(true)
    }
  })

  it('commits a failed task outcome event with the error message', async () => {
    const tasks = new Map<string, FakeTaskState>()
    const fake = createFakeTasksServer({
      onToolCall: () => {
        tasks.set('task-fail', {
          pollIntervalMs: 20,
          status: 'working',
          taskId: 'task-fail',
        })
        return {
          body: {
            createdAt: TASK_TIME,
            lastUpdatedAt: TASK_TIME,
            pollIntervalMs: 20,
            resultType: 'task',
            status: 'working',
            taskId: 'task-fail',
            ttlMs: 60_000,
          },
        }
      },
      tasks,
      tools: [
        { name: 'explode' },
      ],
    })
    fake.onGet.set('task-fail', (task) => {
      task.error = { code: -32603, message: 'boom on worker' }
      task.status = 'failed'
    })

    const script = scripted(
      () => stream({
        content: [
          toolCall('world__explode', 'f1'),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('started'),
      say('noted failure'),
    )
    const env = await setupHost(fake.url, script.model)
    try {
      await sendEvent(env.host, 'go')
      await vi.waitFor(async () => {
        const events = await env.journal.query({
          kinds: ['event'],
        })
        const taskEvent = events.find(entry => entry.kind === 'event' && entry.data.eventName === 'task')
        expect(taskEvent).toBeDefined()
        await env.host.idle()
      }, { interval: 10, timeout: 5000 })

      const events = await env.journal.query({
        kinds: ['event'],
      })
      const taskEvent = events.find(entry => entry.kind === 'event' && entry.data.eventName === 'task')
      expect(taskEvent?.key).toBe('world:task-fail')
      expect(taskEvent?.data.text).toContain('world__explode')
      expect(taskEvent?.data.text).toContain('failed')
      expect(taskEvent?.data.text).toContain('boom on worker')
    }
    finally {
      await env.cleanup()
      await fake.server.stop(true)
    }
  })

  it('applies the conservative input response and cancels a task that stays in input_required', async () => {
    const tasks = new Map<string, FakeTaskState>()
    const fake = createFakeTasksServer({
      onToolCall: () => {
        tasks.set('task-input', {
          inputRequests: {
            askName: {
              method: 'elicitation/create',
              params: {
                message: 'Your name?',
                mode: 'form',
                requestedSchema: {
                  properties: {
                    name: { type: 'string' },
                  },
                  required: ['name'],
                  type: 'object',
                },
              },
            },
          },
          pollIntervalMs: 20,
          status: 'input_required',
          taskId: 'task-input',
        })
        return {
          body: {
            createdAt: TASK_TIME,
            lastUpdatedAt: TASK_TIME,
            pollIntervalMs: 20,
            resultType: 'task',
            status: 'input_required',
            taskId: 'task-input',
            ttlMs: 60_000,
          },
        }
      },
      tasks,
      tools: [
        { name: 'ask' },
      ],
    })

    const script = scripted(
      () => stream({
        content: [
          toolCall('world__ask', 'i1'),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('started'),
      say('noted cancel'),
    )
    const env = await setupHost(fake.url, script.model)
    try {
      await sendEvent(env.host, 'go')
      await vi.waitFor(async () => {
        const events = await env.journal.query({
          kinds: ['event'],
        })
        const taskEvent = events.find(entry => entry.kind === 'event' && entry.data.eventName === 'task')
        expect(taskEvent).toBeDefined()
        await env.host.idle()
      }, { interval: 10, timeout: 5000 })

      expect(fake.updates).toEqual([
        {
          inputResponses: {
            askName: { action: 'cancel' },
          },
          taskId: 'task-input',
        },
      ])
      expect(fake.cancelledIds).toEqual(['task-input'])
      const events = await env.journal.query({
        kinds: ['event'],
      })
      const taskEvent = events.find(entry => entry.kind === 'event' && entry.data.eventName === 'task')
      expect(taskEvent?.key).toBe('world:task-input')
      expect(taskEvent?.data.text).toContain('world__ask')
      expect(taskEvent?.data.text).toContain('needed input RAVU cannot give')
    }
    finally {
      await env.cleanup()
      await fake.server.stop(true)
    }
  })

  it('never sends tasks/* to a server that does not declare the tasks extension', async () => {
    const fake = createFakeTasksServer({
      advertiseTasks: false,
      onToolCall: () => ({
        body: {
          content: [
            { text: 'plain-ok', type: 'text' },
          ],
          resultType: 'complete',
        },
      }),
      tools: [
        { name: 'echo' },
      ],
    })

    const script = scripted(
      () => stream({
        content: [
          toolCall('world__echo', 'p1'),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('done'),
    )
    const env = await setupHost(fake.url, script.model)
    try {
      await sendEvent(env.host, 'go')
      const results = await toolResultsOf(env.journal)
      expect(results.find(part => part.callId === 'p1')?.output).toBe('plain-ok')
      expect(fake.recorded.some(item => item.method.startsWith('tasks/'))).toBe(false)
      const callReq = fake.recorded.find(item => item.method === 'tools/call')
      const callMeta = (callReq?.params?._meta as Record<string, unknown> | undefined)?.['io.modelcontextprotocol/clientCapabilities'] as undefined | { extensions?: Record<string, unknown> }
      expect(callMeta?.extensions?.['io.modelcontextprotocol/tasks']).toBeUndefined()
    }
    finally {
      await env.cleanup()
      await fake.server.stop(true)
    }
  })

  it('commits a cancelled event when the server cancels a task or when sampling input is required', async () => {
    const tasks = new Map<string, FakeTaskState>()
    const fake = createFakeTasksServer({
      onToolCall: (name) => {
        if (name === 'remoteCancel') {
          tasks.set('task-remote-cancel', {
            pollIntervalMs: 20,
            status: 'working',
            taskId: 'task-remote-cancel',
          })
          return {
            body: {
              createdAt: TASK_TIME,
              lastUpdatedAt: TASK_TIME,
              pollIntervalMs: 20,
              resultType: 'task',
              status: 'working',
              taskId: 'task-remote-cancel',
              ttlMs: 60_000,
            },
          }
        }
        tasks.set('task-sample', {
          inputRequests: {
            draft: {
              method: 'sampling/createMessage',
              params: {
                maxTokens: 50,
                messages: [
                  {
                    content: { text: 'hello', type: 'text' },
                    role: 'user',
                  },
                ],
              },
            },
          },
          pollIntervalMs: 20,
          status: 'input_required',
          taskId: 'task-sample',
        })
        return {
          body: {
            createdAt: TASK_TIME,
            lastUpdatedAt: TASK_TIME,
            pollIntervalMs: 20,
            resultType: 'task',
            status: 'input_required',
            taskId: 'task-sample',
            ttlMs: 60_000,
          },
        }
      },
      tasks,
      tools: [
        { name: 'remoteCancel' },
        { name: 'sample' },
      ],
    })
    fake.onGet.set('task-remote-cancel', (task) => {
      task.status = 'cancelled'
    })

    const script = scripted(
      () => stream({
        content: [
          toolCall('world__remoteCancel', 'r1'),
          toolCall('world__sample', 's1'),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('started'),
      say('noted'),
      say('noted second'),
    )
    const env = await setupHost(fake.url, script.model)
    try {
      await sendEvent(env.host, 'go')
      await vi.waitFor(async () => {
        const events = await env.journal.query({
          kinds: ['event'],
        })
        const taskEvents = events.filter(entry => entry.kind === 'event' && entry.data.eventName === 'task')
        expect(taskEvents).toHaveLength(2)
        await env.host.idle()
      }, { interval: 10, timeout: 5000 })

      const events = await env.journal.query({
        kinds: ['event'],
      })
      const remote = events.find(entry => entry.kind === 'event' && entry.data.eventId === 'task-remote-cancel')
      expect(remote?.data.text).toBe('world__remoteCancel (task task-remote-cancel) cancelled.')
      const sample = events.find(entry => entry.kind === 'event' && entry.data.eventId === 'task-sample')
      expect(sample?.data.text).toBe('world__sample (task task-sample) cancelled: it needed input RAVU cannot give.')
      expect(fake.cancelledIds).toEqual(['task-sample'])
    }
    finally {
      await env.cleanup()
      await fake.server.stop(true)
    }
  })

  it('cancels an unfinished task when Core stops', async () => {
    const tasks = new Map<string, FakeTaskState>()
    const fake = createFakeTasksServer({
      onToolCall: () => {
        tasks.set('task-slow', {
          pollIntervalMs: 5000,
          status: 'working',
          taskId: 'task-slow',
        })
        return {
          body: {
            createdAt: TASK_TIME,
            lastUpdatedAt: TASK_TIME,
            pollIntervalMs: 5000,
            resultType: 'task',
            status: 'working',
            taskId: 'task-slow',
            ttlMs: 60_000,
          },
        }
      },
      tasks,
      tools: [
        { name: 'slow' },
      ],
    })

    const script = scripted(
      () => stream({
        content: [
          toolCall('world__slow', 's1'),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('started'),
    )
    const env = await setupHost(fake.url, script.model)
    try {
      await sendEvent(env.host, 'go')
      await env.host.stop()

      expect(fake.cancelledIds).toEqual(['task-slow'])
      const cancelReq = fake.recorded.find(item => item.method === 'tasks/cancel')
      expect(cancelReq?.headers.mcpName).toBe('task-slow')
      const events = await env.journal.query({
        kinds: ['event'],
      })
      expect(events.some(entry => entry.kind === 'event' && entry.data.eventName === 'task')).toBe(false)
    }
    finally {
      await env.journal.close()
      rmSync(env.dir, { force: true, recursive: true })
      await fake.server.stop(true)
    }
  })
})
