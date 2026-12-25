import type { Clock } from '@ravu/core'
import type { Entry } from '@ravu/journal'
import type { DecisionModel, DecisionModelOptions, DecisionModelResult } from '@xsai/decide'
import type { AssistantMessageContent, LanguageModel, LanguageModelOptions, Message, TextEvent } from '@xsai/text'

import type { FeelingKind } from '../src'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFakeHost } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { describe, expect, it, vi } from 'vitest'

import feelings, { FEELING_KINDS } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')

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

const probabilities = (values: Partial<Record<FeelingKind, number>> = {}): Record<FeelingKind, number> =>
  Object.fromEntries(FEELING_KINDS.map(kind => [kind, values[kind] ?? 0])) as Record<FeelingKind, number>

const answers = (values: Partial<Record<FeelingKind, number>> = {}): DecisionModelResult => ({
  answers: Object.fromEntries(FEELING_KINDS.map(kind => [
    kind,
    {
      probability: values[kind] ?? 0,
      type: 'boolean',
    },
  ])),
  usage: {},
})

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

interface TestDecision {
  calls: DecisionModelOptions[]
  model: DecisionModel
}

const testDecision = (...results: DecisionModelResult[]): TestDecision => {
  const calls: DecisionModelOptions[] = []
  return {
    calls,
    model: async (options) => {
      calls.push(options)
      return results.shift() ?? answers()
    },
  }
}

const createHost = async ({ decision, options, personality = 'You are RAVU, a careful friend.', replies = ['I am here.'], workspace }: {
  decision: DecisionModel
  options?: unknown
  personality?: string
  replies?: (AssistantMessageContent[] | string)[]
  workspace?: string
}) => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-feelings-host-'))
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
    module: feelings,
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

const appraisals = async (journal: Awaited<ReturnType<typeof createHost>>['journal']): Promise<Entry<'appraisal'>[]> =>
  journal.query({
    kinds: ['appraisal'],
  })

describe('the appraising host', () => {
  it('makes one narrow decide call per delivered burst and appends what is on her mind', async () => {
    const decision = testDecision(answers({ slight: 0.9 }))
    const host = await createHost({ decision: decision.model })
    try {
      await host.ravu.ravu.commit([
        {
          data: { content: 'They are always unkind.', role: 'assistant' },
          kind: 'message',
        },
      ])
      const [first, second] = await host.ravu.ravu.commit([
        {
          data: {
            capability: 'test',
            data: { senderId: 7, text: 'What you said was stupid.' },
            occurredAt: A - 8 * 3_600_000,
            people: ['test:7'],
            text: 'What you said was stupid.',
          },
          kind: 'event',
        },
        {
          data: {
            capability: 'test',
            data: { senderId: 7, text: 'And you never listen.' },
            occurredAt: A - 7 * 3_600_000,
            people: ['test:7'],
            text: 'And you never listen.',
          },
          kind: 'event',
        },
      ])

      expect(decision.calls).toHaveLength(0)

      host.ravu.wake()
      await host.ravu.idle()

      expect(decision.calls).toHaveLength(1)
      const [call] = decision.calls
      expect(call.input).toEqual({
        burst: ['What you said was stupid.', 'And you never listen.'],
        personality: 'You are RAVU, a careful friend.',
        sender: 'test:7',
      })
      expect(JSON.stringify(call.input)).not.toContain('They are always unkind.')
      expect(Object.keys(call.questions)).toEqual([...FEELING_KINDS])
      expect(call.questions.slight).toMatchObject({
        type: 'boolean',
      })
      expect(JSON.stringify(call.questions.slight)).toContain('friendly teasing do not count.')

      const [appraisal] = await appraisals(host.journal)
      expect(appraisal.data).toEqual({
        burst: [first.id, second.id],
        occurredAt: A - 8 * 3_600_000,
        probabilities: probabilities({ slight: 0.9 }),
        quote: 'And you never listen.',
        senderId: 'test:7',
      })
      expect(host.requests).toHaveLength(1)
      const onHerMind = host.requests[0].input.at(-1)
      expect(onHerMind?.role).toBe('user')
      expect(onHerMind?.content).toContain('<system note="feelings">')
      expect(onHerMind?.content).toContain('What you feel:')
      expect(onHerMind?.content).toContain('a slight still stings')
      expect(onHerMind?.content).toContain('after: And you never listen.')
      expect(onHerMind?.content).toContain('How you feel about id=test:7: wary')
      expect(onHerMind?.content).not.toMatch(/\d\.\d|-\d/)
    }
    finally {
      await host.close()
    }
  })

  it('names a run of slights that a cap dropped', async () => {
    const host = await createHost({
      decision: testDecision(...Array.from({ length: 6 }, () => answers({ slight: 0.9 }))).model,
      replies: Array.from<string>({ length: 6 }).fill('I hear you.'),
    })
    try {
      for (let index = 0; index < 6; index++) {
        await host.receive('What you said was stupid.')
        host.ravu.wake()
        await host.ravu.idle()
        host.advance(3_600_000)
      }

      const note = host.requests.at(-1)!.input.at(-1)?.content
      expect(String(note).match(/^- A slight still stings/gm)).toHaveLength(2)
      expect(note).toContain('This is the sixth slight in a row.')
    }
    finally {
      await host.close()
    }
  })

  it('keeps a Feeling through her reply and never calls the model again for it', async () => {
    const decision = testDecision(answers({ slight: 0.9 }), answers())
    const host = await createHost({
      decision: decision.model,
      replies: ['That was unkind.', 'I am still here.'],
    })
    try {
      await host.receive('What you said was stupid.')
      host.ravu.wake()
      await host.ravu.idle()
      expect(decision.calls).toHaveLength(1)

      host.ravu.wake()
      await host.ravu.idle()
      expect(decision.calls).toHaveLength(1)

      await host.receive('Are you upset?')
      host.ravu.wake()
      await host.ravu.idle()

      expect(decision.calls).toHaveLength(2)
      expect(host.requests).toHaveLength(2)
      expect(JSON.stringify(host.requests[1].input).match(/What you feel:/g)).toHaveLength(1)
      expect(JSON.stringify(host.requests[1].input)).toContain('a slight still stings')
    }
    finally {
      await host.close()
    }
  })

  it('retries an appraisal that failed on the next pass', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let calls = 0
    const host = await createHost({
      decision: async () => {
        calls += 1
        if (calls === 1)
          throw new Error('the decision model is down')
        return answers({ slight: 0.9 })
      },
      replies: ['I am here.', 'Still here.'],
    })
    try {
      await host.receive('Hello.')
      host.ravu.wake()
      await host.ravu.idle()

      expect(calls).toBe(1)
      expect(await appraisals(host.journal)).toEqual([])

      await host.receive('Are you there?')
      host.ravu.wake()
      await host.ravu.idle()

      expect(calls).toBe(2)
      expect(await appraisals(host.journal)).toHaveLength(1)
      expect(warn).toHaveBeenCalledWith('[ravu] the appraisal failed:', 'the decision model is down')
    }
    finally {
      warn.mockRestore()
      await host.close()
    }
  })

  it('applies a late answer from the next step instead of delaying her reply', async () => {
    const late = Promise.withResolvers<DecisionModelResult>()
    const calls: DecisionModelOptions[] = []
    const host = await createHost({
      decision: async (options) => {
        calls.push(options)
        return late.promise
      },
      replies: ['I am here.', 'Still here.'],
    })
    try {
      await host.receive('Did you hear me?')
      host.ravu.wake()
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      host.advance(5_000)
      await host.ravu.idle()

      expect(host.requests).toHaveLength(1)
      expect(await appraisals(host.journal)).toEqual([])
      expect(calls[0].signal?.aborted).toBe(false)

      late.resolve(answers({ slight: 0.9 }))
      await vi.waitFor(async () => expect(await appraisals(host.journal)).toHaveLength(1))

      await host.receive('Still there?')
      host.ravu.wake()
      await host.ravu.idle()
      expect(JSON.stringify(host.requests[1].input)).toContain('a slight still stings')
    }
    finally {
      await host.close()
    }
  })

  it('extends every request byte for byte across the Feelings block', async () => {
    const host = await createHost({
      decision: testDecision(answers({ slight: 0.9 }), answers({ slight: 0.9 }), answers({ slight: 0.9 })).model,
      replies: ['First answer.', 'Second answer.', 'Third answer.'],
    })
    try {
      await host.receive('First message.')
      host.ravu.wake()
      await host.ravu.idle()
      await host.receive('Second message.')
      host.ravu.wake()
      await host.ravu.idle()

      await host.receive('Third message.')
      host.ravu.wake()
      await host.ravu.idle()

      const contents = (index: number): string => host.requests[index].input
        .map(message => typeof message.content === 'string'
          ? message.content
          : '')
        .join('\n')
      const first = contents(0)
      expect(first).toContain('<system note="feelings">')

      for (const [index, request] of host.requests.entries()) {
        if (index === 0)
          continue
        const before = host.requests[index - 1]
        expect(request.toolNames).toEqual(before.toolNames)
        expect(request.input.slice(0, before.input.length)).toEqual(before.input)
      }
    }
    finally {
      await host.close()
    }
  })

  it('keeps the Opinion base on her mind after the Feeling expired', async () => {
    const host = await createHost({
      decision: testDecision(answers({ kindness: 0.9 }), answers()).model,
      options: {
        opinionHalfLifeDays: 10,
      },
      replies: ['Thank you.', 'Still here.'],
    })
    try {
      await host.receive('You are doing well.')
      host.ravu.wake()
      await host.ravu.idle()
      expect(JSON.stringify(host.requests.at(-1)!.input)).toContain('Lately: they were kind to you.')

      host.advance(7 * 3_600_000)
      await host.receive('Still there?')
      host.ravu.wake()
      await host.ravu.idle()

      const note = host.requests.at(-1)!.input.at(-1)?.content
      expect(note).toEqual(expect.stringContaining('What stays with you: they were kind to you (10 Nov): "You are doing well.".'))
      expect(note).not.toEqual(expect.stringContaining('Lately:'))
    }
    finally {
      await host.close()
    }
  })
})
