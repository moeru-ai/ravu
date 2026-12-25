import type { LanguageModel, TextEvent } from '@xsai/text'

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { maxSteps, tool } from '@xsai/text'
import { expect, it } from 'vitest'

import { createRavuHost } from '../src'

const model: LanguageModel = () => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.enqueue({
      message: { content: '', role: 'assistant' },
      reason: 'stop',
      status: 'completed',
      type: 'step.end',
    })
    controller.close()
  },
})

it('stops startup with the error of a failing plugin', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createRavuHost({
    character: 'A card.',
    home: '/tmp',
    journal,
    model,
    timeZone: 'UTC',
  })
  await host.add('module', ({ provide }) => {
    provide('plugin:bad', {
      build: () => {
        throw new Error('the plugin failed to build')
      },
      dependsOn: {},
    })
  })

  await expect(host.start()).rejects.toThrow('the plugin failed to build')
  await journal.close()
})

it('stops startup with what the graph says about an unmet dependency', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createRavuHost({
    character: 'A card.',
    home: '/tmp',
    journal,
    model,
    timeZone: 'UTC',
  })
  await host.add('module', ({ provide }) => {
    provide('plugin:needs', {
      build: () => ({ name: 'plugin/needs' }),
      dependsOn: { missing: 'plugin:missing' },
    })
  })

  const error = await host.start().catch((failure: unknown) => failure)
  expect(String(error)).toContain('plugin:missing')
  expect(String(error)).toContain('missing-provider')
  await journal.close()
})

it('gives a plugin module its own data directory', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const home = mkdtempSync(join(tmpdir(), 'ravu-data-dir-'))
  const host = createRavuHost({
    character: 'A card.',
    home,
    journal,
    model,
    timeZone: 'UTC',
  })
  let dataDir: string | undefined
  await host.add('module', (context) => {
    dataDir = context.dataDir
    context.provide('plugin:data', {
      build: () => ({ name: 'data' }),
      dependsOn: {},
    })
  })
  await host.start()

  expect(dataDir).toBe(join(home, 'plugins', 'module'))
  expect(existsSync(join(home, 'plugins', 'module'))).toBe(false)
  await host.stop()
  await journal.close()
  rmSync(home, { force: true, recursive: true })
})

it('stops startup with the plugin name when its options are invalid', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createRavuHost({
    character: 'A card.',
    home: '/tmp',
    journal,
    model,
    timeZone: 'UTC',
  })
  const schema = {
    parse: (value: unknown) => {
      if (typeof value !== 'object' || value === null || typeof (value as { answer?: unknown }).answer !== 'string')
        throw new Error('invalid options')
    },
  }
  await expect(host.add('options', (context) => {
    schema.parse(context.options)
  }, { answer: 1 })).rejects.toThrow('\'options\'')
  await journal.close()
})

it('redacts a secret before any plugin or truncation can see the result', async () => {
  const secret = 'super-secret-token-value'
  const seen: unknown[] = []
  const journal = createSqliteJournal({ path: ':memory:' })
  let step = 0
  const host = createRavuHost({
    character: 'A card.',
    home: '/tmp',
    journal,
    model: () => new ReadableStream<TextEvent>({
      start: (controller) => {
        step += 1
        controller.enqueue({
          message: step === 1
            ? {
                content: [
                  {
                    arguments: '{}',
                    callId: 'call',
                    name: 'act',
                    type: 'tool-call',
                  },
                ],
                role: 'assistant',
              }
            : { content: '', role: 'assistant' },
          reason: step === 1
            ? 'tool_calls'
            : 'stop',
          status: 'completed',
          type: 'step.end',
        })
        controller.close()
      },
    }),
    secrets: [secret],
    stopWhen: maxSteps(3),
    timeZone: 'UTC',
  })
  await host.add('module', ({ provide }) => {
    provide('plugin:early', {
      build: () => ({
        name: 'a/early',
        postToolCall: (result) => {
          seen.push(result.output)
          return result
        },
      }),
      dependsOn: {},
    })
    provide('plugin:tools', {
      build: () => ({
        name: 'tools',
        tools: () => [
          tool({
            execute: () => `${'a'.repeat(9_990)}${secret}${'b'.repeat(20_000)}`,
            inputSchema: { type: 'object' },
            name: 'act',
          }),
        ],
      }),
      dependsOn: {},
    })
  })
  await host.start()
  await host.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await host.idle()

  const stored = JSON.stringify(await journal.query({
    kinds: ['message'],
  }))
  expect(seen[0]).not.toContain(secret)
  expect(stored).not.toContain('super-secret')
  expect(stored).toContain('[redacted]')
  await host.stop()
  await journal.close()
})

it('runs plugin hooks by name', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const order: string[] = []
  let step = 0
  const host = createRavuHost({
    character: 'A card.',
    home: '/tmp',
    journal,
    model: () => new ReadableStream<TextEvent>({
      start: (controller) => {
        step += 1
        controller.enqueue({
          message: step === 1
            ? {
                content: [
                  {
                    arguments: '{}',
                    callId: 'call',
                    name: 'act',
                    type: 'tool-call',
                  },
                ],
                role: 'assistant',
              }
            : { content: '', role: 'assistant' },
          reason: step === 1
            ? 'tool_calls'
            : 'stop',
          status: 'completed',
          type: 'step.end',
        })
        controller.close()
      },
    }),
    stopWhen: maxSteps(3),
    timeZone: 'UTC',
  })
  await host.add('first', ({ provide }) => {
    provide('plugin:first', {
      build: () => ({
        name: 'z-first',
        preToolCall: () => {
          order.push('z-first')
        },
      }),
      dependsOn: {},
    })
  })
  await host.add('second', ({ provide }) => {
    provide('plugin:second', {
      build: () => ({
        name: 'a-second',
        preToolCall: () => {
          order.push('a-second')
        },
      }),
      dependsOn: {},
    })
  })
  await host.start()
  await host.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await host.idle()

  expect(order).toEqual(['a-second', 'z-first'])
  await host.stop()
  await journal.close()
})
