import type { LanguageModel, TextEvent, Tool } from '@xsai/text'

import type { PluginModule } from '../src'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { maxSteps, tool } from '@xsai/text'
import { expect, it } from 'vitest'

import { createRavuHost } from '../src'

interface Step {
  call?: { name: string }
  text?: string
}

const createModel = (steps: Step[], order: string[] = []): { model: LanguageModel, tools: string[][] } => {
  const tools: string[][] = []
  let at = 0
  const model: LanguageModel = (options) => {
    tools.push((options.tools ?? []).map(item => item.name))
    const step: Step | undefined = steps[at]
    order.push(`step:${at}`)
    at += 1
    if (step == null)
      throw new Error('the model was called more often than the script expected')
    return new ReadableStream<TextEvent>({
      start: (controller) => {
        controller.enqueue({
          message: step.call === undefined
            ? { content: step.text ?? '', role: 'assistant' }
            : {
                content: [
                  {
                    arguments: '{}',
                    callId: `${step.call.name}-1`,
                    name: step.call.name,
                    type: 'tool-call',
                  },
                ],
                role: 'assistant',
              },
          reason: step.call === undefined
            ? 'stop'
            : 'tool_calls',
          status: 'completed',
          type: 'step.end',
        })
        controller.close()
      },
    })
  }
  return { model, tools }
}

const pluginModule = (name: string, toolName: string, output: string, order: string[] = []): PluginModule => ({ keys, provide }) => {
  provide(`plugin:${name}`, {
    build: () => ({
      name,
      setup: () => {
        order.push(`setup:${name}`)
        return () => {
          order.push(`cleanup:${name}`)
        }
      },
      tools: () => [
        tool({
          description: `${name} tool`,
          execute: () => output,
          inputSchema: { type: 'object' },
          name: toolName,
        }),
      ],
    }),
    dependsOn: { journal: keys.journal },
  })
}

const inputSchema = { type: 'object' } as const

const createHost = (journal: import('@ravu/journal').Journal, model: LanguageModel, tools: readonly Tool[] = [], stopWhen = maxSteps(4)) => createRavuHost({
  character: 'A card.',
  home: '/tmp',
  journal,
  model,
  stopWhen,
  timeZone: 'UTC',
  tools,
})

const send = async (host: ReturnType<typeof createRavuHost>, content: string): Promise<void> => {
  await host.ravu.commit([
    {
      data: { content, role: 'user' },
      kind: 'message',
    },
  ])
  host.wake()
}

it('adds a plugin while a tool runs, and the tool finishes before the next step', async () => {
  const order: string[] = []
  const hangStarted = Promise.withResolvers<void>()
  const release = Promise.withResolvers<string>()
  const { model, tools } = createModel([
    {
      call: { name: 'hang' },
    },
    { text: 'done' },
  ], order)
  const journal = createSqliteJournal({ path: ':memory:' })
  const hang: Tool = tool({
    execute: async () => {
      order.push('tool:start')
      hangStarted.resolve()
      const value = await release.promise
      order.push('tool:end')
      return value
    },
    inputSchema,
    name: 'hang',
  })
  const host = createHost(journal, model, [hang])

  await host.start()
  await send(host, 'go')
  await hangStarted.promise
  await host.add('late', pluginModule('late', 'late_tool', 'late', order))
  release.resolve('finished')
  await host.idle()

  expect(order).toContain('tool:start')
  expect(order).toContain('tool:end')
  expect(order.indexOf('setup:late')).toBeLessThan(order.indexOf('step:1'))
  expect(tools[0]).toContain('hang')
  expect(tools[0]).not.toContain('late_tool')
  expect(tools[1]).toContain('late_tool')

  await host.remove('late')
  expect(order).toContain('cleanup:late')
  await host.stop()
  await journal.close()
})

it('waits until the agent is idle before removing a plugin', async () => {
  const order: string[] = []
  const hangStarted = Promise.withResolvers<void>()
  const release = Promise.withResolvers<string>()
  const { model } = createModel([
    {
      call: { name: 'hang' },
    },
    { text: 'done' },
  ])
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createHost(journal, model, [
    tool({
      execute: async () => {
        hangStarted.resolve()
        return release.promise
      },
      inputSchema,
      name: 'hang',
    }),
  ])

  await host.start()
  await host.add('late', pluginModule('late', 'late_tool', 'late', order))
  await send(host, 'go')
  await hangStarted.promise

  let removed = false
  const removal = host.remove('late').then(() => {
    removed = true
  })
  await Bun.sleep(50)
  expect(removed).toBe(false)
  expect(order).not.toContain('cleanup:late')

  release.resolve('finished')
  await removal
  expect(removed).toBe(true)
  expect(order).toContain('cleanup:late')
  await host.stop()
  await journal.close()
})

it('changes nothing when an install fails to build', async () => {
  const { model, tools } = createModel([
    { text: 'done' },
  ])
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createHost(journal, model)

  await host.start()
  await expect(host.add('bad', ({ provide }) => {
    provide('plugin:bad', {
      build: () => {
        throw new Error('the plugin failed to build')
      },
      dependsOn: {},
    })
  })).rejects.toThrow('the plugin failed to build')

  await send(host, 'go')
  await host.idle()
  expect(tools[0]).not.toContain('bad_tool')
  await host.stop()
  await journal.close()
})

it('removes the plugins it already added when a later one fails', async () => {
  const { model, tools } = createModel([
    { text: 'done' },
  ])
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createHost(journal, model)

  await host.start()
  await expect(host.add('pair', ({ keys, provide }) => {
    provide('plugin:first', {
      build: () => ({
        name: 'first',
        tools: () => [
          tool({
            description: 'first tool',
            execute: () => 'first',
            inputSchema,
            name: 'first_tool',
          }),
        ],
      }),
      dependsOn: { journal: keys.journal },
    })
    provide('plugin:second', {
      build: () => ({
        name: 'second',
        setup: () => {
          throw new Error('the second plugin failed')
        },
      }),
      dependsOn: { journal: keys.journal },
    })
  })).rejects.toThrow('the second plugin failed')

  await send(host, 'go')
  await host.idle()
  expect(tools[0]).not.toContain('first_tool')
  await host.stop()
  await journal.close()
})

it('reports an unmet dependency with what the graph says', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createHost(journal, () => new ReadableStream<TextEvent>({
    start: (controller) => {
      controller.enqueue({
        message: { content: '', role: 'assistant' },
        reason: 'stop',
        status: 'completed',
        type: 'step.end',
      })
      controller.close()
    },
  }))

  await host.start()
  const error = await host.add('needs', ({ provide }) => {
    provide('plugin:needs', {
      build: () => ({ name: 'needs' }),
      dependsOn: { missing: 'plugin:missing' },
    })
  }).catch((failure: unknown) => failure)

  expect(String(error)).toContain('plugin:needs')
  expect(String(error)).toContain('missing-provider')
  expect(String(error)).toContain('plugin:missing')
  await host.stop()
  await journal.close()
})

it('keeps the same tool order across an add and a rebuild', async () => {
  const { model, tools } = createModel([
    { text: 'first' },
    { text: 'second' },
    { text: 'third' },
  ])
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createHost(journal, model, [
    tool({
      execute: () => 'base',
      inputSchema,
      name: 'base',
    }),
  ])

  await host.start()
  await host.add('b', pluginModule('b', 'b_tool', 'b'))
  await host.add('a', pluginModule('a', 'a_tool', 'v1'))
  await send(host, 'go')
  await host.idle()

  await host.remove('a')
  await host.add('a', pluginModule('a', 'a_tool', 'v2'))
  await send(host, 'again')
  await host.idle()

  await host.remove('b')
  await send(host, 'once more')
  await host.idle()

  const added = (at: number): string[] => tools[at].filter(name => name === 'base' || name.endsWith('_tool'))
  expect(added(0)).toEqual(['a_tool', 'b_tool', 'base'])
  expect(added(1)).toEqual(['a_tool', 'b_tool', 'base'])
  expect(added(2)).toEqual(['a_tool', 'base'])

  await host.stop()
  await journal.close()
})

it('removes a plugin module registered before start', async () => {
  const { model, tools } = createModel([
    { text: 'first' },
    { text: 'second' },
  ])
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = createHost(journal, model)
  await host.add('early', pluginModule('early', 'early_tool', 'v1'))

  await host.start()
  await send(host, 'go')
  await host.idle()
  expect(tools[0]).toContain('early_tool')

  await host.remove('early')
  await send(host, 'again')
  await host.idle()
  expect(tools[1]).not.toContain('early_tool')

  await host.stop()
  await journal.close()
})
