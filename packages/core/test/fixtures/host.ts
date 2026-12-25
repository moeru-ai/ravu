/* eslint-disable @masknet/no-top-level, antfu/no-top-level-await -- this file is a script */
import type { Journal, NewEntry } from '@ravu/journal'
import type { LanguageModel } from '@xsai/text'

import type { Clock } from '../../src'

import { appendFileSync } from 'node:fs'
import { env, exit, stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { createResilientModel, TransientFailureError } from '@ravu/resilience'
import { collect, maxSteps, tool } from '@xsai/text'
import { responses } from '@xsai/text-responses'

import { createRavuHost, SPEECH_RULE } from '../../src'
import { receive } from './receive'

const mark = (line: string): void => appendFileSync(env.HOST_MARKER!, `${line}\n`)
const inputSchema = { type: 'object' } as const

const journal = createSqliteJournal({ path: env.HOST_DB! })
const secrets = JSON.parse(env.HOST_SECRETS ?? '[]') as string[]
const mcpJournal: Journal = env.HOST_FAIL_DOWN_WRITE === '1'
  ? {
      ...journal,
      commit: async (added: readonly NewEntry[]) => {
        if (added.some(entry => entry.kind === 'event' && entry.data.text.includes('unavailable')))
          throw new Error('the disk rejected the write')
        return journal.commit(added)
      },
    }
  : journal
const mcpConfig = JSON.parse(env.HOST_MCP ?? '{}') as { mcpServers?: Record<string, unknown> }
const mcpOptions = {
  ...(env.HOST_MCP_CALL_TIMEOUT !== undefined && {
    callTimeoutMs: Number.parseInt(env.HOST_MCP_CALL_TIMEOUT, 10),
  }),
  ...(env.HOST_MCP_POLL_FLOOR !== undefined && {
    pollFloorMs: Number.parseInt(env.HOST_MCP_POLL_FLOOR, 10),
  }),
}

let setupFailures = Number.parseInt(env.HOST_FAIL_SETUP ?? '0', 10)
let transientFailures = Number.parseInt(env.HOST_TRANSIENT ?? '0', 10)

const liveModel = responses({ baseURL: env.HOST_URL!, model: 'scripted' })
const flakyModel: LanguageModel = async (options) => {
  if (transientFailures > 0) {
    transientFailures -= 1
    await collect(await liveModel(options))
    throw new TransientFailureError()
  }
  return liveModel(options)
}

const model = env.HOST_RESILIENCE === '1'
  ? createResilientModel({
      model: flakyModel,
    })
  : flakyModel

const timers = new Map<number, () => void>()
let nextTimer = 0
let newestTimer: number | undefined
let now = Number.parseInt(env.HOST_NOW ?? String(Date.now()), 10)
const clock: Clock | undefined = env.HOST_CLOCK === 'manual'
  ? {
      clearTimeout: (handle) => {
        timers.delete(handle as number)
        appendFileSync(env.HOST_CLOCK_LOG!, 'cleared\n')
      },
      now: () => now,
      setTimeout: (callback, delayMs) => {
        const handle = nextTimer
        nextTimer += 1
        appendFileSync(env.HOST_CLOCK_LOG!, `${delayMs}\n`)
        timers.set(handle, callback)
        newestTimer = handle
        return handle
      },
    }
  : undefined

const card = env.HOST_CARD ?? 'You are a test character.'
const host = createRavuHost({
  character: card,
  home: env.HOST_HOME ?? '.',
  instructions: `${card}\n\n${SPEECH_RULE}`,
  ...(clock == null
    ? {}
    : { clock }),
  journal: mcpJournal,
  manifests: {
    fixture: {
      ...(env.HOST_MCP_ERASE === undefined
        ? {}
        : { erase: env.HOST_MCP_ERASE }),
      mcpServers: mcpConfig.mcpServers ?? {},
    },
  },
  mcp: mcpOptions,
  model,
  secrets,
  stopWhen: maxSteps(Number.parseInt(env.HOST_MAX_STEPS ?? '16', 10)),
  timeZone: 'UTC',
  tools: [
    tool({
      execute: () => {
        mark('act')
        return 'acted'
      },
      inputSchema,
      name: 'act',
    }),
    tool({
      execute: async (_, options) => {
        mark('hang')
        return new Promise<string>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
      },
      inputSchema,
      name: 'hang',
    }),
    tool({
      execute: () => {
        mark('see')
        return [
          { data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', type: 'image' as const },
          { text: 'a picture of the sea', type: 'text' as const },
        ]
      },
      inputSchema,
      name: 'see',
    }),
    tool({
      execute: () => {
        mark('say')
        return 'sent'
      },
      inputSchema,
      name: 'say',
    }),
  ],
  workspace: env.HOST_WORKSPACE,
})
await host.add('fixture', ({ provide }) => {
  provide('fixture/flaky', {
    build: () => ({
      name: 'flaky',
      setup: () => {
        if (setupFailures <= 0)
          return
        setupFailures -= 1
        throw new Error('setup failed on purpose')
      },
    }),
    dependsOn: {},
  })
})
const tryStart = async (): Promise<void> => {
  try {
    await host.start()
  }
  catch (error) {
    if (Number.parseInt(env.HOST_FAIL_SETUP ?? '0', 10) <= 0)
      throw error
    mark('start-failed')
  }
}

await tryStart()
stdout.write('ready\n')

const lines = createInterface({ input: stdin })
for await (const line of lines) {
  if (line === '!abort') {
    host.abort()
    continue
  }
  if (line === '!start') {
    await tryStart()
    continue
  }
  if (line === '!wake') {
    host.wake()
    continue
  }
  if (line.startsWith('!advance ')) {
    now += Number.parseInt(line.slice(9), 10)
    continue
  }
  if (line === '!tick') {
    const handle = newestTimer
    newestTimer = undefined
    if (handle !== undefined) {
      const callback = timers.get(handle)
      timers.delete(handle)
      callback?.()
    }
    continue
  }
  if (line.startsWith('!transient ')) {
    transientFailures = Number.parseInt(line.slice(11), 10)
    continue
  }
  if (line.startsWith('!erase ')) {
    await host.ravu.commit([
      {
        data: {
          target: line.slice(7),
        },
        kind: 'erase',
      },
    ])
    continue
  }
  if (line === '!stop')
    break
  await receive({ host }, {
    text: line,
  })
}

lines.close()
await host.stop()
exit(0)
