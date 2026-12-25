import type { Clock } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { DecisionModel } from '@xsai/decide'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { call, createFakeHost, say, scripted } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { describe, expect, it } from 'vitest'

import sleep from '../src'

const A = Date.parse('2026-11-10T22:00:00Z')
const HOUR = 3_600_000

const noDecision: DecisionModel = async () => ({ answers: {}, usage: {} })

const createHost = async (awakeMs = 16 * HOUR) => {
  let now = A - awakeMs
  let nextId = 0
  const timers = new Map<number, { callback: () => void, dueAt: number }>()
  const clock: Clock = {
    clearTimeout: handle => timers.delete(handle as number),
    now: () => now,
    setTimeout: (callback, delayMs) => {
      nextId += 1
      timers.set(nextId, { callback, dueAt: now + delayMs })
      return nextId
    },
  }
  const advance = (delayMs: number): void => {
    now += delayMs
    for (const [id, timer] of timers) {
      if (timer.dueAt <= now) {
        timers.delete(id)
        timer.callback()
      }
    }
  }
  const directory = mkdtempSync(join(tmpdir(), 'ravu-sleep-host-'))
  const journal = createSqliteJournal({
    now: () => now,
    path: join(directory, 'ravu.db'),
  })
  const { model } = scripted(
    call('sleep'),
    say('Good night.'),
    say('I am up.'),
  )
  const host = await createFakeHost({
    clock,
    decision: noDecision,
    journal,
    model,
    module: sleep,
    settings: {
      character: 'You are RAVU, a careful friend.',
      home: directory,
      timeZone: 'UTC',
    },
  })
  now = A
  const receive = async (text: string, scene = 'test:chat', person = 'test:7'): Promise<void> => {
    await host.ravu.commit([
      {
        data: {
          capability: 'test',
          data: { senderId: person },
          people: [person],
          scene,
          text,
        },
        kind: 'event',
      },
    ])
  }
  return {
    advance,
    close: async () => {
      await host.stop()
      await journal.close()
      rmSync(directory, { force: true, recursive: true })
    },
    idle: host.idle,
    journal,
    receive,
  }
}

const ends = async (journal: Journal): Promise<number> =>
  (await journal.query({
    kinds: ['turn'],
  }))
    .filter(entry => entry.data.phase === 'end')
    .length

const userTexts = async (journal: Journal): Promise<string[]> =>
  (await journal.query({
    kinds: ['message'],
  }))
    .flatMap(entry => entry.data.role === 'user' && typeof entry.data.content === 'string'
      ? [entry.data.content]
      : [])

describe('the sleep plugin', () => {
  it('sleeps its full length when the next Wake is days away', async () => {
    const host = await createHost()
    try {
      const wake = A + 6 * 24 * HOUR
      await host.journal.commit([
        {
          data: {
            id: 'w-1',
            nextAt: wake,
            note: 'Walk.',
            phase: 'set',
            timeZone: 'UTC',
          },
          kind: 'wake',
        },
      ])
      await host.receive('Good night.')
      await host.idle()
      const starts = (await host.journal.query({
        kinds: ['sleep'],
      })).flatMap(entry => entry.data.phase === 'start'
        ? [entry.data.until]
        : [])
      expect(starts).toEqual([A + 8 * HOUR])
    }
    finally {
      await host.close()
    }
  })

  it('wakes at a Wake that comes before its full length', async () => {
    const host = await createHost()
    try {
      const wake = A + 2 * HOUR
      await host.journal.commit([
        {
          data: {
            id: 'w-1',
            nextAt: wake,
            note: 'Walk.',
            phase: 'set',
            timeZone: 'UTC',
          },
          kind: 'wake',
        },
      ])
      await host.receive('Good night.')
      await host.idle()
      const starts = (await host.journal.query({
        kinds: ['sleep'],
      })).flatMap(entry => entry.data.phase === 'start'
        ? [entry.data.until]
        : [])
      expect(starts).toEqual([wake])
    }
    finally {
      await host.close()
    }
  })

  it('wakes her once when she becomes very tired, so she can go to sleep', async () => {
    const host = await createHost(15 * HOUR)
    try {
      host.advance(HOUR)
      await new Promise(resolve => setTimeout(resolve, 0))
      await host.idle()
      host.advance(HOUR)
      await new Promise(resolve => setTimeout(resolve, 0))
      await host.idle()
      const tired = (await host.journal.query({
        kinds: ['event'],
      })).filter(entry => entry.data.capability === 'ravu/sleep')
      expect(tired.map(entry => entry.data.text)).toEqual(['You are very tired. You can fall asleep now.'])
      const starts = (await host.journal.query({
        kinds: ['sleep'],
      })).filter(entry => entry.data.phase === 'start')
      expect(starts).toHaveLength(1)
    }
    finally {
      await host.close()
    }
  })

  it('cannot fall asleep before she is tired', async () => {
    const host = await createHost(HOUR)
    try {
      await host.receive('Good night.')
      await host.idle()
      expect(await host.journal.query({
        kinds: ['sleep'],
      })).toEqual([])
    }
    finally {
      await host.close()
    }
  })

  it('cannot fall asleep when she is only tired, before she is very tired', async () => {
    const host = await createHost(14 * HOUR)
    try {
      await host.receive('Good night.')
      await host.idle()
      expect(await host.journal.query({
        kinds: ['sleep'],
      })).toEqual([])
    }
    finally {
      await host.close()
    }
  })

  it('holds turns during sleep and wakes on the third message from one person', async () => {
    const host = await createHost()
    try {
      await host.receive('I am home.')
      await host.idle()
      expect(await ends(host.journal)).toBe(1)

      await host.receive('Are you awake?', 'other:chat', 'other:7')
      await host.idle()
      expect(await ends(host.journal)).toBe(1)

      await host.receive('Hello?')
      await host.receive('Please answer.')
      await host.receive('I am waiting.')
      await host.idle()

      expect(await ends(host.journal)).toBe(2)
      const texts = await userTexts(host.journal)
      expect(texts.some(text => text.includes('Please answer.'))).toBe(true)
      expect(texts.some(text => text.includes('Are you awake?'))).toBe(true)
      const sleeps = await host.journal.query({
        kinds: ['sleep'],
      })
      expect(sleeps.some(entry => entry.data.phase === 'start')).toBe(true)
      expect(sleeps.some(entry => entry.data.phase === 'end' && entry.data.reason === 'woken')).toBe(true)
    }
    finally {
      await host.close()
    }
  })
})
