import type { Clock, PluginModule } from '@ravu/core'
import type { Entry } from '@ravu/journal'
import type { DecisionModel, DecisionModelOptions } from '@xsai/decide'
import type { LanguageModel, LanguageModelOptions, Message, TextEvent } from '@xsai/text'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFakeHost, say, scripted } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { feelingsKey } from '@ravu/plugin-feelings/key'
import { describe, expect, it, vi } from 'vitest'

import glance, { DECISION_TIMEOUT_MS, DEFAULT_QUIET_GAP_MS, GLANCE_CAPABILITY, GLANCE_TEXT } from '../src'

const START = Date.parse('2026-11-20T10:00:00Z')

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

const withOpinions = (opinions: Record<string, number>): PluginModule => (context) => {
  context.provide(feelingsKey.key, {
    build: () => ({
      live: () => [],
      name: 'test/feelings',
      opinion: async (person: string) => opinions[person] ?? 0,
    }),
    dependsOn: {},
  })
  glance(context)
}

const createHost = async ({
  decision,
  directory = mkdtempSync(join(tmpdir(), 'ravu-glance-host-')),
  model,
  opinions,
  options,
  personality = 'You are RAVU, a careful friend.',
  start = START,
}: {
  decision: DecisionModel
  directory?: string
  model?: LanguageModel
  opinions?: Record<string, number>
  options?: unknown
  personality?: string
  start?: number
}) => {
  const { advance, clock } = createClock(start)
  const journal = createSqliteJournal({
    now: clock.now,
    path: join(directory, 'ravu.db'),
  })
  const requests: Message[][] = []
  const scriptedModel = model ?? scripted(say('one'), say('two'), say('three')).model
  const wrappedModel: LanguageModel = async (modelOptions: LanguageModelOptions) => {
    requests.push(structuredClone(modelOptions.input as Message[]))
    return scriptedModel(modelOptions)
  }
  const host = await createFakeHost({
    clock,
    decision,
    journal,
    model: wrappedModel,
    module: opinions === undefined
      ? glance
      : withOpinions(opinions),
    options,
    settings: {
      character: personality,
      home: directory,
      timeZone: 'UTC',
    },
  })
  const pushPreview = async ({ scene = '-1001', sender = 'telegram:2', text }: { scene?: string, sender?: string, text: string }): Promise<Entry<'event'>> => {
    const [entry] = await host.ravu.commit([
      {
        data: {
          capability: 'telegram',
          eventName: 'preview',
          people: [sender],
          scene,
          text,
        },
        kind: 'event',
      },
    ])
    return entry as Entry<'event'>
  }
  const pushMessage = async ({ scene = '1', sender = 'telegram:1', text }: { scene?: string, sender?: string, text: string }): Promise<Entry<'event'>> => {
    const [entry] = await host.ravu.commit([
      {
        data: {
          capability: 'telegram',
          eventName: 'message',
          people: [sender],
          scene,
          text,
        },
        kind: 'event',
      },
    ])
    return entry as Entry<'event'>
  }
  const glances = async (): Promise<Entry<'glance'>[]> => journal.query({
    kinds: ['glance'],
  })
  const ends = async (): Promise<Entry<'turn'>[]> =>
    (await journal.query({
      kinds: ['turn'],
    })).filter(entry => entry.data.phase === 'end')

  return {
    advance,
    clock,
    close: async (remove = true) => {
      await host.stop()
      await journal.close()
      if (remove)
        rmSync(directory, { force: true, recursive: true })
    },
    directory,
    ends,
    glances,
    host,
    journal,
    pushMessage,
    pushPreview,
    requests,
  }
}

const flushMicrotasks = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('the glance plugin', () => {
  it('judges a settled burst and wakes her on a yes with character, previews, and opinions', async () => {
    const calls: DecisionModelOptions[] = []
    const host = await createHost({
      decision: async (options) => {
        calls.push(options)
        return {
          answers: {
            glance: { probability: 0.85, type: 'boolean' },
          },
          usage: {},
        }
      },
      opinions: { 'telegram:2': 4 },
    })
    try {
      const preview = await host.pushPreview({
        sender: 'telegram:2',
        text: '[notification] chat=-1001 #1 "Lin" user=2: anyone up for ramen?',
      })
      await flushMicrotasks()
      expect(calls).toHaveLength(0)

      host.advance(DEFAULT_QUIET_GAP_MS)
      await vi.waitFor(async () => {
        expect(await host.ends()).toHaveLength(1)
      })

      expect(calls).toHaveLength(1)
      expect(calls[0].input).toEqual({
        opinions: { 'telegram:2': 'warm' },
        personality: 'You are RAVU, a careful friend.',
        previews: ['[notification] chat=-1001 #1 "Lin" user=2: anyone up for ramen?'],
      })
      expect(calls[0].questions.glance.instructions).toContain('never whether she should reply')

      const verdicts = await host.glances()
      expect(verdicts).toHaveLength(1)
      expect(verdicts[0].data).toEqual({
        answer: true,
        events: [preview.id],
        probability: 0.85,
        scene: '-1001',
      })

      const events = await host.journal.query({
        kinds: ['event'],
      })
      const wake = events.find(entry => entry.data.capability === GLANCE_CAPABILITY)
      expect(wake?.data.text).toBe(GLANCE_TEXT)

      const turnInput = JSON.stringify(host.requests[0])
      expect(turnInput).toContain('anyone up for ramen?')
      expect(turnInput).toContain(GLANCE_TEXT)
    }
    finally {
      await host.close()
    }
  })

  it('keeps previews waiting on a no without waking her, and omits opinions when feelings is absent', async () => {
    const calls: DecisionModelOptions[] = []
    const host = await createHost({
      decision: async (options) => {
        calls.push(options)
        return {
          answers: {
            glance: { probability: 0.2, type: 'boolean' },
          },
          usage: {},
        }
      },
      options: { quietGapMs: 1_000 },
    })
    try {
      const preview = await host.pushPreview({
        text: '[notification] chat=-1001 #1 "stranger" user=9: random chatter',
      })
      host.advance(1_000)
      await vi.waitFor(async () => {
        expect(await host.glances()).toHaveLength(1)
      })

      expect(calls[0].input).toEqual({
        personality: 'You are RAVU, a careful friend.',
        previews: ['[notification] chat=-1001 #1 "stranger" user=9: random chatter'],
      })
      expect((await host.glances())[0].data).toEqual({
        answer: false,
        events: [preview.id],
        probability: 0.2,
        scene: '-1001',
      })
      expect(await host.ends()).toHaveLength(0)

      await host.pushMessage({ text: 'ping in DM' })
      await vi.waitFor(async () => {
        expect(await host.ends()).toHaveLength(1)
      })
      const turnInput = JSON.stringify(host.requests[0])
      expect(turnInput).toContain('random chatter')
      expect(turnInput).toContain('ping in DM')
    }
    finally {
      await host.close()
    }
  })

  it('resets the settle gap as previews arrive and judges one burst per Scene', async () => {
    const calls: DecisionModelOptions[] = []
    const host = await createHost({
      decision: async (options) => {
        calls.push(options)
        return {
          answers: {
            glance: { probability: 0.1, type: 'boolean' },
          },
          usage: {},
        }
      },
      options: { quietGapMs: 2_000 },
    })
    try {
      await host.pushPreview({ scene: '-1001', text: 'first in 1' })
      host.advance(1_500)
      await flushMicrotasks()
      expect(calls).toHaveLength(0)

      await host.pushPreview({ scene: '-1001', text: 'second in 1' })
      await host.pushPreview({ scene: '-1002', text: 'only in 2' })
      host.advance(1_500)
      await flushMicrotasks()
      expect(calls).toHaveLength(0)

      host.advance(500)
      await vi.waitFor(async () => {
        expect(await host.glances()).toHaveLength(2)
      })

      expect(calls).toHaveLength(2)
      expect(calls.map(call => call.input)).toEqual([
        {
          personality: 'You are RAVU, a careful friend.',
          previews: ['first in 1', 'second in 1'],
        },
        {
          personality: 'You are RAVU, a careful friend.',
          previews: ['only in 2'],
        },
      ])
    }
    finally {
      await host.close()
    }
  })

  it('does not judge while a turn runs, and judges remaining previews after the turn ends', async () => {
    const calls: DecisionModelOptions[] = []
    let releaseTurn!: () => void
    const model: LanguageModel = () => new ReadableStream<TextEvent>({
      start: async (controller) => {
        await new Promise<void>((resolve) => {
          releaseTurn = resolve
        })
        controller.enqueue({
          message: { content: 'done', role: 'assistant' },
          reason: 'stop',
          status: 'completed',
          type: 'step.end',
        })
        controller.close()
      },
    })
    const host = await createHost({
      decision: async (options) => {
        calls.push(options)
        return {
          answers: {
            glance: { probability: 0.1, type: 'boolean' },
          },
          usage: {},
        }
      },
      model,
      options: { quietGapMs: 2_000 },
    })
    try {
      await host.pushMessage({ text: 'start turn' })
      await vi.waitFor(() => expect(releaseTurn).toBeTypeOf('function'))

      await host.pushPreview({ text: 'arrived during turn' })
      host.advance(5_000)
      await flushMicrotasks()
      expect(calls).toHaveLength(0)
      expect(await host.glances()).toHaveLength(0)

      releaseTurn()
      await vi.waitFor(async () => {
        expect(await host.ends()).toHaveLength(1)
        expect(await host.glances()).toHaveLength(1)
      })
      expect(calls[0].input).toEqual({
        personality: 'You are RAVU, a careful friend.',
        previews: ['arrived during turn'],
      })
    }
    finally {
      await host.close()
    }
  })

  it('does not judge while a global Deferral is in force, and judges once it ends', async () => {
    const calls: DecisionModelOptions[] = []
    const host = await createHost({
      decision: async (options) => {
        calls.push(options)
        return {
          answers: {
            glance: { probability: 0.1, type: 'boolean' },
          },
          usage: {},
        }
      },
      options: { quietGapMs: 2_000 },
    })
    try {
      await host.host.ravu.commit([
        {
          data: { reason: 'asleep', until: START + 10_000 },
          kind: 'defer',
        },
      ])
      await host.pushPreview({ text: 'while asleep one' })
      host.advance(3_000)
      await host.pushPreview({ text: 'while asleep two' })
      host.advance(6_999)
      await flushMicrotasks()
      expect(calls).toHaveLength(0)

      host.advance(1)
      await vi.waitFor(async () => {
        expect(await host.glances()).toHaveLength(1)
      })
      expect(calls[0].input).toEqual({
        personality: 'You are RAVU, a careful friend.',
        previews: ['while asleep one', 'while asleep two'],
      })
    }
    finally {
      await host.close()
    }
  })

  it('records a failed or timed-out decision without waking her, leaving previews waiting', async () => {
    let mode: 'fail' | 'hang' | 'ok' = 'fail'
    const calls: DecisionModelOptions[] = []
    const host = await createHost({
      decision: async (options) => {
        calls.push(options)
        if (mode === 'fail')
          throw new Error('decision down')
        if (mode === 'hang')
          return new Promise(() => {})
        return {
          answers: {
            glance: { probability: 0.9, type: 'boolean' },
          },
          usage: {},
        }
      },
      options: { quietGapMs: 1_000 },
    })
    try {
      const first = await host.pushPreview({ text: 'first preview' })
      host.advance(1_000)
      await vi.waitFor(async () => {
        expect(await host.glances()).toHaveLength(1)
      })
      expect((await host.glances())[0].data).toEqual({
        error: 'decision down',
        events: [first.id],
        scene: '-1001',
      })
      expect(await host.ends()).toHaveLength(0)

      host.advance(10_000)
      await flushMicrotasks()
      expect(calls).toHaveLength(1)

      mode = 'hang'
      const second = await host.pushPreview({ text: 'second preview' })
      host.advance(1_000)
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      host.advance(DECISION_TIMEOUT_MS)
      await vi.waitFor(async () => {
        expect(await host.glances()).toHaveLength(2)
      })
      expect((await host.glances())[1].data).toEqual({
        error: 'The glance decision timed out.',
        events: [first.id, second.id],
        scene: '-1001',
      })
      expect(await host.ends()).toHaveLength(0)

      await host.pushMessage({ text: 'DM wakes her' })
      await vi.waitFor(async () => {
        expect(await host.ends()).toHaveLength(1)
      })
      const turnInput = JSON.stringify(host.requests[0])
      expect(turnInput).toContain('first preview')
      expect(turnInput).toContain('second preview')
    }
    finally {
      await host.close()
    }
  })

  it('replays glance entries on restart so the same burst is not judged twice', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ravu-glance-replay-'))
    const firstCalls: DecisionModelOptions[] = []
    const first = await createHost({
      decision: async (options) => {
        firstCalls.push(options)
        return {
          answers: {
            glance: { probability: 0.2, type: 'boolean' },
          },
          usage: {},
        }
      },
      directory,
      options: { quietGapMs: 1_000 },
    })
    try {
      await first.pushPreview({ text: 'already judged' })
      first.advance(1_000)
      await vi.waitFor(async () => {
        expect(await first.glances()).toHaveLength(1)
      })
      expect(firstCalls).toHaveLength(1)
    }
    finally {
      await first.close(false)
    }

    const secondCalls: DecisionModelOptions[] = []
    const second = await createHost({
      decision: async (options) => {
        secondCalls.push(options)
        return {
          answers: {
            glance: { probability: 0.9, type: 'boolean' },
          },
          usage: {},
        }
      },
      directory,
      options: { quietGapMs: 1_000 },
      start: START + 2_000,
    })
    try {
      second.advance(5_000)
      await flushMicrotasks()
      expect(secondCalls).toHaveLength(0)
      expect(await second.glances()).toHaveLength(1)
      expect(await second.ends()).toHaveLength(0)

      await second.pushPreview({ text: 'fresh after restart' })
      second.advance(1_000)
      await vi.waitFor(async () => {
        expect(await second.ends()).toHaveLength(1)
      })
      expect(secondCalls).toHaveLength(1)
      expect(secondCalls[0].input).toEqual({
        personality: 'You are RAVU, a careful friend.',
        previews: ['fresh after restart'],
      })
    }
    finally {
      await second.close(true)
    }
  })
})
