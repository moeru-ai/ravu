import type { Clock, PluginModule } from '@ravu/core'
import type { Reply } from '@ravu/core/testing'
import type { Entry } from '@ravu/journal'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import feelings, { feelingsKey, WARM_OPINION_THRESHOLD } from '@ravu/plugin-feelings'

import { createFakeHost, say, scripted, stream, toolCall } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { describe, expect, it } from 'vitest'

import bond from '../src'

import { fold, initialState } from '../src/bonds'

const A = Date.parse('2026-11-12T09:00:00Z')
const DAY = 24 * 3_600_000

const createClock = (start: number) => {
  let now = start
  const clock: Clock = {
    clearTimeout: () => {},
    now: () => now,
    setTimeout: () => 0,
  }
  return {
    advance: (delayMs: number): void => {
      now += delayMs
    },
    clock,
  }
}

const act = (name: string, personId: string, reason: string, callId = `call-${name}`) => ({
  content: [
    toolCall(name, callId, JSON.stringify({ personId, reason })),
  ],
  role: 'assistant' as const,
})

const moduleForOpinion = (opinion: number): PluginModule => (context) => {
  context.provide(feelingsKey, {
    build: () => ({
      live: () => [],
      name: 'ravu/test-feelings',
      opinion: async () => opinion,
    }),
    dependsOn: {},
  })
  bond(context)
}

const moduleForFeelings: PluginModule = (context) => {
  feelings({ ...context, options: undefined })
  bond(context)
}

const createHost = async ({ opinion = WARM_OPINION_THRESHOLD, options = {}, realFeelings = false, replies = [] }: { opinion?: number, options?: unknown, realFeelings?: boolean, replies?: Reply[] } = {}) => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-bond-host-'))
  const { advance, clock } = createClock(A)
  const journal = createSqliteJournal({
    now: clock.now,
    path: join(directory, 'ravu.db'),
  })
  if (realFeelings) {
    const probabilities = {
      'broken promise': 0,
      'help': 1,
      'kindness': 0,
      'shared fun': 1,
      'slight': 0,
    }
    await journal.commit([
      ...Array.from({ length: 2 }, (_, index) => ({
        data: {
          burst: [`message-${index}`],
          probabilities,
          quote: 'You were kind.',
          senderId: 'telegram:123',
        },
        kind: 'appraisal' as const,
      })),
    ])
  }
  const script = scripted(...replies)
  const host = await createFakeHost({
    clock,
    decision: async () => ({ answers: {}, usage: {} }),
    journal,
    model: script.model,
    module: realFeelings
      ? moduleForFeelings
      : moduleForOpinion(opinion),
    options,
    settings: {
      character: 'You are a careful friend.',
      home: directory,
      timeZone: 'UTC',
    },
  })
  return {
    advance,
    close: async () => {
      await host.stop()
      await journal.close()
      rmSync(directory, { force: true, recursive: true })
    },
    inputs: script.inputs,
    journal,
    notice: async (text: string, owners: readonly string[] = []): Promise<Entry> => {
      const [entry] = await host.ravu.commit([
        {
          data: {
            text,
            ...(owners.length > 0 && { owners }),
          },
          kind: 'event',
        },
      ])
      return entry
    },
    options: script.options,
    ravu: host,
  }
}

const textOf = (input: unknown): string => JSON.stringify(input)

const invoke = async (host: Awaited<ReturnType<typeof createHost>>, text: string, owners?: readonly string[]): Promise<void> => {
  await host.notice(text, owners)
  host.ravu.wake()
  await host.ravu.idle()
}

describe('the Bond plugin', () => {
  it('reads the prefixed Person id from Feelings through its key', async () => {
    const host = await createHost({
      options: {
        lock: {
          enabled: true,
        },
      },
      realFeelings: true,
      replies: [
        () => stream(act('take_bond', 'telegram:123', 'you were kind'), 'tool_calls'),
        say('I will take that step.'),
      ],
    })
    try {
      await invoke(host, 'A first message.', ['telegram:123'])
      expect(await host.journal.query({
        kinds: ['bond'],
      })).toHaveLength(1)
    }
    finally {
      await host.close()
    }
  })

  it('refuses a regard below warm and accepts exactly the warm threshold', async () => {
    const below = await createHost({
      opinion: WARM_OPINION_THRESHOLD - 0.01,
      options: {
        lock: {
          enabled: true,
        },
      },
      replies: [
        () => stream(act('take_bond', 'telegram:123', 'we understand each other'), 'tool_calls'),
        say('I will wait.'),
      ],
    })
    try {
      await invoke(below, 'A first message.')
      expect(textOf(below.inputs)).toContain('Your regard for this person is not warm enough.')
      expect(await below.journal.query({
        kinds: ['bond'],
      })).toEqual([])
    }
    finally {
      await below.close()
    }

    const atThreshold = await createHost({
      options: {
        lock: {
          enabled: true,
        },
      },
      replies: [
        () => stream(act('take_bond', 'telegram:123', 'we understand each other'), 'tool_calls'),
        say('I will take that step.'),
      ],
    })
    try {
      await invoke(atThreshold, 'A first message.', ['telegram:123'])
      expect(await atThreshold.journal.query({
        kinds: ['bond'],
      })).toMatchObject([
        {
          data: {
            action: 'begin',
            personId: 'telegram:123',
            reason: 'we understand each other',
          },
        },
      ])
      expect(atThreshold.options[0].tools?.map(tool => tool.name).filter(name => name === 'end_bond' || name === 'take_bond')).toEqual(['end_bond', 'take_bond'])
    }
    finally {
      await atThreshold.close()
    }
  })

  it('uses the default owner lock and allows any warm Person when disabled', async () => {
    const locked = await createHost({
      replies: [
        () => stream(act('take_bond', 'telegram:456', 'we understand each other'), 'tool_calls'),
        say('I understand.'),
      ],
    })
    try {
      await invoke(locked, 'A first message.')
      expect(textOf(locked.inputs)).toContain('The bond lock does not allow this person.')
      expect(await locked.journal.query({
        kinds: ['bond'],
      })).toEqual([])
    }
    finally {
      await locked.close()
    }

    const unlocked = await createHost({
      options: {
        lock: { enabled: false },
      },
      replies: [
        () => stream(act('take_bond', 'telegram:456', 'we understand each other'), 'tool_calls'),
        say('I will take that step.'),
      ],
    })
    try {
      await invoke(unlocked, 'A first message.')
      expect(await unlocked.journal.query({
        kinds: ['bond'],
      })).toHaveLength(1)
    }
    finally {
      await unlocked.close()
    }
  })

  it('refuses a second Bond, then ends the first with a new entry', async () => {
    const host = await createHost({
      options: {
        lock: { enabled: true },
      },
      replies: [
        () => stream(act('take_bond', 'friend', 'you listened'), 'tool_calls'),
        say('I am glad.'),
        () => stream(act('take_bond', 'friend', 'you listened again', 'second-take'), 'tool_calls'),
        say('I already took that step.'),
        () => stream(act('end_bond', 'friend', 'we have grown apart'), 'tool_calls'),
        say('I understand.'),
      ],
    })
    try {
      await invoke(host, 'A first message.', ['friend'])
      await invoke(host, 'A second message.')
      await invoke(host, 'A third message.')

      expect(textOf(host.inputs)).toContain('A bond with this person already exists.')
      expect(await host.journal.query({
        kinds: ['bond'],
      })).toMatchObject([
        {
          data: { action: 'begin', personId: 'friend', reason: 'you listened' },
        },
        {
          data: { action: 'end', personId: 'friend', reason: 'we have grown apart' },
        },
      ])
    }
    finally {
      await host.close()
    }
  })

  it('keeps the Bond after a year of silence and renders no Opinion number', async () => {
    const host = await createHost({
      options: {
        lock: {
          enabled: true,
        },
        partnerText: 'You are allowed to take your time with this bond.',
      },
      replies: [
        () => stream(act('take_bond', 'friend', 'you listened'), 'tool_calls'),
        say('I am glad.'),
        say('I am still here.'),
      ],
    })
    try {
      await invoke(host, 'A first message.', ['friend'])
      host.advance(365 * DAY)
      await invoke(host, 'A year later.')

      const context = host.inputs.flat().flatMap(message => typeof message.content === 'string'
        ? [message.content]
        : []).filter(content => content.includes('<system note="bond">')).join('\n')
      expect(context).toContain('You are partners with friend since earlier, because you listened.')
      expect(context).toContain('You are allowed to take your time with this bond.')
      expect(context).not.toMatch(/\d/)
      expect(await host.journal.query({
        kinds: ['bond'],
      })).toHaveLength(1)
    }
    finally {
      await host.close()
    }
  })

  it('folds the same Journal entries to the same current Bond', () => {
    const entries: Entry<'bond' | 'event'>[] = [
      {
        at: A,
        data: {
          owners: ['friend'],
          text: 'owner event',
        },
        id: 'event-1',
        kind: 'event',
        seq: 1,
        v: 1,
      },
      {
        at: A,
        data: {
          action: 'begin',
          personId: 'friend',
          reason: 'you listened',
        },
        id: 'bond-1',
        kind: 'bond',
        seq: 2,
        v: 1,
      },
    ]
    const foldJournal = () => entries.reduce((state, entry) => fold(state, { at: entry.at, entry }), initialState())

    expect(foldJournal()).toEqual(foldJournal())
    expect(foldJournal().owners).toEqual(['friend'])
  })
})
