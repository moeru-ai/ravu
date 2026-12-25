import type { Clock, PluginModule } from '@ravu/core'
import type { Entry } from '@ravu/journal'
import type { Feeling } from '@ravu/plugin-feelings/fold'
import type { DecisionModel } from '@xsai/decide'
import type { AssistantMessageContent, LanguageModel, LanguageModelOptions, Message, TextEvent } from '@xsai/text'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFakeHost } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { feelingsKey } from '@ravu/plugin-feelings/key'
import { describe, expect, it } from 'vitest'

import needs, { PRESSURE_CAPABILITY } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const MINUTE = 60_000
const HOUR = 3_600_000

const stream = (content: AssistantMessageContent[] | string): ReadableStream<TextEvent> => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.enqueue({
      message: { content, role: 'assistant' },
      reason: Array.isArray(content)
        ? 'tool-calls'
        : 'stop',
      status: 'completed',
      type: 'step.end',
    })
    controller.close()
  },
})

const noDecision: DecisionModel = async () => ({ answers: {}, usage: {} })

const createClock = (start: number) => {
  let now = start
  let nextId = 0
  const timers = new Map<number, { callback: () => void, dueAt: number }>()
  const clock: Clock = {
    clearTimeout: (handle) => {
      timers.delete(handle as number)
    },
    now: () => now,
    setTimeout: (callback, delayMs) => {
      const id = nextId
      nextId += 1
      timers.set(id, { callback, dueAt: now + delayMs })
      return id
    },
  }
  return {
    advance: (delayMs: number): void => {
      const target = now + delayMs
      while (true) {
        const due = [
          ...timers.entries(),
        ]
          .filter(([, timer]) => timer.dueAt <= target)
          .toSorted((left, right) => left[1].dueAt - right[1].dueAt)
          .at(0)
        if (due === undefined)
          break
        timers.delete(due[0])
        now = due[1].dueAt
        due[1].callback()
      }
      now = target
    },
    clock,
  }
}

interface Request {
  input: Message[]
  instructions?: string
  toolNames: string[]
}

const act = (): AssistantMessageContent[] => [
  {
    arguments: '{}',
    callId: 'call-1',
    name: 'search',
    type: 'tool-call',
  },
]

const withLiveFeelings = (live: () => readonly Feeling[]): PluginModule => (context) => {
  context.provide(feelingsKey.key, {
    build: () => ({
      live,
      name: 'test/feelings',
    }),
    dependsOn: {},
  })
  needs(context)
}

const createHost = async ({ decision, feelings, options, personality = 'You are RAVU, a careful friend.', replies = ['I am here.'], workspace }: {
  decision: DecisionModel
  feelings?: () => readonly Feeling[]
  options?: unknown
  personality?: string
  replies?: (AssistantMessageContent[] | string)[]
  workspace?: string
}) => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-needs-host-'))
  const { advance, clock } = createClock(A)
  const journal = createSqliteJournal({
    now: clock.now,
    path: join(directory, 'ravu.db'),
  })
  const requests: Request[] = []
  const model: LanguageModel = (options: LanguageModelOptions) => {
    requests.push({
      input: structuredClone(options.input as Message[]),
      instructions: typeof options.input === 'string'
        ? undefined
        : options.input.find(message => message.role === 'system')?.content as string | undefined,
      toolNames: options.tools?.map(tool => tool.name) ?? [],
    })
    const reply = replies.shift()
    if (reply === undefined)
      throw new Error('the model was called more often than the script expected')
    return stream(reply)
  }
  const host = await createFakeHost({
    clock,
    decision,
    journal,
    model,
    module: withLiveFeelings(feelings ?? (() => [])),
    options,
    settings: {
      character: personality,
      home: directory,
      timeZone: 'UTC',
    },
    workspace,
  })
  return {
    advance,
    clock,
    close: async () => {
      await host.stop()
      await journal.close()
      rmSync(directory, { force: true, recursive: true })
    },
    journal,
    ravu: host,
    receive: async (text: string, senderId = 7, occurredAt?: number) => {
      const [entry] = await host.ravu.commit([
        {
          data: {
            capability: 'test',
            data: { senderId, text },
            people: [`test:${senderId}`],
            ...(occurredAt !== undefined && { occurredAt }),
            text,
          },
          kind: 'event',
        },
      ])
      return entry
    },
    requests,
  }
}

const pressureWakes = async (journal: Awaited<ReturnType<typeof createHost>>['journal']): Promise<Entry<'event'>[]> =>
  (await journal.query({
    kinds: ['event'],
  })).filter(entry => entry.data.capability === PRESSURE_CAPABILITY)

const advanceUntilWakes = async (host: Awaited<ReturnType<typeof createHost>>, count: number, { stepMs = 1_000, steps = 900 } = {}): Promise<number[]> => {
  for (let index = 0; index < steps; index += 1) {
    host.advance(stepMs)
    await new Promise(resolve => setTimeout(resolve, 0))
    await host.ravu.idle()
    const found = await pressureWakes(host.journal)
    if (found.length >= count)
      return found.map(entry => entry.at)
  }
  throw new Error('no pressure wake arrived')
}

describe('the pressure wake', () => {
  it.each([
    [5, undefined],
    [8, 'You have not talked with anyone for a while.'],
    [12, 'You have not talked with anyone for a long time.'],
  ])('after %i hours alone shows the Need %s', async (hours, line) => {
    const host = await createHost({
      decision: noDecision,
      options: {
        pressure: {
          calmMeanMs: 30 * 24 * 3_600_000,
          urgentMeanMs: 30 * 24 * 3_600_000,
        },
      },
      replies: ['I am here.'],
    })
    try {
      await host.receive('Are you there?')
      host.advance(hours * 3_600_000)
      host.ravu.wake()
      await host.ravu.idle()

      const note = host.requests.at(-1)!.input.at(-1)?.content
      if (line === undefined) {
        expect(note).not.toEqual(expect.stringContaining('talked with anyone'))
      }
      else {
        expect(note).toEqual(expect.stringContaining('<system note="needs">'))
        expect(note).toEqual(expect.stringContaining('What you need:'))
        expect(note).toEqual(expect.stringContaining(line))
      }
    }
    finally {
      await host.close()
    }
  })

  it('wakes her from a pressure wake, and an empty turn doubles the wait', async () => {
    const quiet = {
      pressure: { calmMeanMs: 60_000, urgentMeanMs: 60_000 },
    }
    const empty = await createHost({
      decision: noDecision,
      options: quiet,
      replies: ['Nothing to do.'],
    })
    const acted = await createHost({
      decision: noDecision,
      options: quiet,
      replies: [
        act(),
        'Noted.',
        'Nothing to do.',
      ],
    })
    try {
      expect(await pressureWakes(empty.journal)).toEqual([])

      const [firstEmpty] = await advanceUntilWakes(empty, 1)
      expect(empty.requests).toHaveLength(1)
      expect(JSON.stringify(empty.requests[0].input)).toContain('You have some time to yourself.')
      expect((await empty.journal.query({
        kinds: ['turn'],
      })).length).toBeGreaterThan(0)

      const [, secondEmpty] = await advanceUntilWakes(empty, 2)
      const [firstActed, secondActed] = await advanceUntilWakes(acted, 2)

      expect(firstActed).toBe(firstEmpty)
      expect(secondEmpty - firstEmpty).toBeCloseTo(2 * (secondActed - firstActed))
    }
    finally {
      await empty.close()
      await acted.close()
    }
  })

  it('brings the next pressure wake sooner for a strong live Feeling', async () => {
    const feeling: Feeling = {
      burst: [],
      expiresAt: A + 30 * 24 * HOUR,
      formedAt: A,
      kind: 'broken promise',
      magnitude: -3,
      quote: 'I will call you back tomorrow.',
      senderId: '7',
    }
    const options = {
      pressure: { calmMeanMs: 8 * HOUR, urgentMeanMs: 2 * HOUR },
    }
    const withFeeling = await createHost({
      decision: noDecision,
      feelings: () => [feeling],
      options: {
        pressure: { ...options.pressure, feelingScale: 6 },
      },
      replies: ['Noted.'],
    })
    const without = await createHost({
      decision: noDecision,
      options,
      replies: ['Noted.'],
    })
    try {
      const [wokenWithFeeling] = await advanceUntilWakes(withFeeling, 1, { stepMs: MINUTE, steps: 60 })
      const [wokenWithout] = await advanceUntilWakes(without, 1, { stepMs: MINUTE, steps: 60 })

      expect(wokenWithFeeling).toBeLessThan(wokenWithout)
    }
    finally {
      await withFeeling.close()
      await without.close()
    }
  })
})
