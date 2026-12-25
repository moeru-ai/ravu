import type { Entry, Journal, NewEntry } from '@ravu/journal'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { tool } from '@xsai/text'
import { expect, it, vi } from 'vitest'

import { createLoop } from '../../src/loop/create-loop'
import { call, say, scripted } from '../../src/testing'
import { testAttachments } from '../fixtures/attachments'

const START = Date.parse('2026-11-20T10:00:00Z')

const manualClock = () => {
  let now = START
  let nextHandle = 0
  const timers = new Map<number, { at: number, callback: () => void }>()
  return {
    advance: (ms: number) => {
      const target = now + ms
      while (true) {
        const due = [
          ...timers.entries(),
        ]
          .filter(([, timer]) => timer.at <= target)
          .toSorted((left, right) => left[1].at - right[1].at)
        const first = due.at(0)
        if (first === undefined)
          break
        timers.delete(first[0])
        now = first[1].at
        first[1].callback()
      }
      now = target
    },
    clearTimeout: (handle: unknown) => {
      timers.delete(handle as number)
    },
    now: () => now,
    setTimeout: (callback: () => void, delayMs: number) => {
      const handle = nextHandle
      nextHandle += 1
      timers.set(handle, { at: now + delayMs, callback })
      return handle
    },
  }
}

const endedTurns = async (journal: Journal): Promise<Entry<'turn'>[]> => {
  const entries = await journal.query({
    kinds: ['turn'],
  })
  return entries.filter(entry => entry.data.phase === 'end')
}

const turnCount = async (journal: Journal, count: number): Promise<void> => {
  await vi.waitFor(async () => {
    expect(await endedTurns(journal)).toHaveLength(count)
  }, { timeout: 5_000 })
}

const userTexts = async (journal: Journal): Promise<string[]> => {
  const messages = await journal.query({
    kinds: ['message'],
  })
  return messages
    .filter(entry => entry.data.role === 'user' && typeof entry.data.content === 'string')
    .map(entry => entry.data.content as string)
}

const defer = (until: number, eventName?: string): NewEntry<'defer'> => ({
  data: {
    ...(eventName !== undefined && { eventName }),
    reason: 'busy',
    until,
  },
  kind: 'defer',
})

it('holds back a turn for a waiting event until the Deferral ends', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  const { model } = scripted(say('one'))
  const loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
  })
  await loop.start()

  await loop.ravu.commit([
    defer(START + 1_000),
    {
      data: { scene: 'chat-1', text: 'hello' },
      kind: 'event',
    },
  ])
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(0)

  clock.advance(1_000)
  await turnCount(journal, 1)

  expect((await userTexts(journal)).some(text => text.includes('hello'))).toBe(true)
  await loop.stop()
  await journal.close()
})

it('takes the end time of the newest Deferral', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  const { model } = scripted(say('one'))
  const loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
  })
  await loop.start()

  await loop.ravu.commit([
    defer(START + 10_000),
    {
      data: { text: 'hello' },
      kind: 'event',
    },
    defer(START + 1_000),
  ])
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(0)

  clock.advance(1_000)
  await turnCount(journal, 1)

  expect((await userTexts(journal)).some(text => text.includes('hello'))).toBe(true)
  await loop.stop()
  await journal.close()
})

it('reloads a stored Deferral at start', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  const { model } = scripted(say('one'))
  await journal.commit([
    defer(START + 1_000),
    {
      data: { text: 'hello' },
      kind: 'event',
    },
  ])
  const loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
  })
  await loop.start()

  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(0)

  clock.advance(1_000)
  await turnCount(journal, 1)

  expect((await userTexts(journal)).some(text => text.includes('hello'))).toBe(true)
  await loop.stop()
  await journal.close()
})

it('starts one turn when several waiting events share the Deferral that just ended', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  const { model } = scripted(say('one'))
  const loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
  })
  await loop.start()

  await loop.ravu.commit([
    defer(START + 1_000),
    {
      data: { scene: 'chat-1', text: 'from one' },
      kind: 'event',
    },
    {
      data: { scene: 'chat-2', text: 'from two' },
      kind: 'event',
    },
  ])
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(0)

  clock.advance(1_000)
  await turnCount(journal, 1)

  const texts = await userTexts(journal)
  expect(texts.some(text => text.includes('from one'))).toBe(true)
  expect(texts.some(text => text.includes('from two'))).toBe(true)
  await loop.stop()
  await journal.close()
})

it('drops a waiting event that is erased before its Deferral ends', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('one'))
  const loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
  })
  await loop.start()

  const [, secret] = await loop.ravu.commit([
    defer(START + 1_000),
    {
      data: { scene: 'chat-1', text: 'a secret' },
      kind: 'event',
    },
    {
      data: { scene: 'chat-1', text: 'hello' },
      kind: 'event',
    },
  ])
  await loop.ravu.commit([
    {
      data: { target: secret.id },
      kind: 'erase',
    },
  ])

  clock.advance(1_000)
  await turnCount(journal, 1)

  expect(JSON.stringify(inputs[0])).toContain('hello')
  expect(JSON.stringify(inputs[0])).not.toContain('a secret')
  await loop.stop()
  await journal.close()
})

it('holds only matching events under a named Deferral, and delivers held events when another wakes', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('one'), say('two'))
  const loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
  })
  await loop.start()

  await loop.ravu.commit([
    defer(START + 10_000, 'preview'),
    {
      data: { eventName: 'preview', scene: 'group-1', text: 'held preview' },
      kind: 'event',
    },
  ])
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(0)

  await loop.ravu.commit([
    {
      data: { eventName: 'message', scene: 'dm-1', text: 'direct ping' },
      kind: 'event',
    },
  ])
  await turnCount(journal, 1)

  expect(JSON.stringify(inputs[0])).toContain('held preview')
  expect(JSON.stringify(inputs[0])).toContain('direct ping')

  await loop.ravu.commit([
    {
      data: { eventName: 'preview', scene: 'group-1', text: 'later preview' },
      kind: 'event',
    },
  ])
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(1)

  clock.advance(10_000)
  await turnCount(journal, 2)
  expect(JSON.stringify(inputs[1])).toContain('later preview')

  await loop.stop()
  await journal.close()
})

it('re-arms on the earliest end time across global and named Deferrals without mixing them', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('one'), say('two'))
  const loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
  })
  await loop.start()

  await loop.ravu.commit([
    defer(START + 5_000),
    defer(START + 2_000, 'preview'),
    defer(START + 10_000, 'preview'),
    defer(START + 7_000, 'alert'),
    {
      data: { eventName: 'preview', text: 'preview item' },
      kind: 'event',
    },
    {
      data: { eventName: 'alert', text: 'alert item' },
      kind: 'event',
    },
  ])

  clock.advance(5_000)
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(0)

  clock.advance(2_000)
  await turnCount(journal, 1)
  expect(JSON.stringify(inputs[0])).toContain('alert item')
  expect(JSON.stringify(inputs[0])).toContain('preview item')

  await loop.ravu.commit([
    {
      data: { eventName: 'preview', text: 'still held preview' },
      kind: 'event',
    },
  ])
  clock.advance(2_000)
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(1)

  clock.advance(1_000)
  await turnCount(journal, 2)
  expect(JSON.stringify(inputs[1])).toContain('still held preview')

  await loop.stop()
  await journal.close()
})

it('reloads the latest global and per-name Deferrals on start', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  const { model } = scripted(say('one'), say('two'))
  await journal.commit([
    defer(START + 1_000),
    defer(START + 4_000),
    defer(START + 10_000, 'preview'),
    defer(START + 6_000, 'preview'),
    defer(START + 8_000, 'other'),
    {
      data: { eventName: 'preview', text: 'preview' },
      kind: 'event',
    },
    {
      data: { eventName: 'message', text: 'message' },
      kind: 'event',
    },
  ])

  const loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
  })
  await loop.start()

  clock.advance(3_999)
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(0)

  clock.advance(1)
  await turnCount(journal, 1)

  await loop.ravu.commit([
    {
      data: { eventName: 'preview', text: 'still deferred' },
      kind: 'event',
    },
  ])
  clock.advance(1_999)
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(1)

  clock.advance(1)
  await turnCount(journal, 2)

  await loop.stop()
  await journal.close()
})

it('joins a deferred event that arrives during a running turn at the next step', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  let loop!: ReturnType<typeof createLoop>
  const pushPreview = tool({
    execute: async () => {
      await loop.ravu.commit([
        {
          data: { eventName: 'preview', text: 'arrived mid-turn' },
          kind: 'event',
        },
      ])
      return 'ok'
    },
    inputSchema: { type: 'object' },
    name: 'push_preview',
  })
  const { inputs, model } = scripted(call('push_preview'), say('done'))
  loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
    tools: [pushPreview],
  })
  await loop.start()

  await loop.ravu.commit([
    defer(START + 10_000, 'preview'),
    {
      data: { eventName: 'message', text: 'start turn' },
      kind: 'event',
    },
  ])
  await turnCount(journal, 1)

  expect(JSON.stringify(inputs[1])).toContain('arrived mid-turn')
  await loop.stop()
  await journal.close()
})

it('does not start an extra turn after a mid-turn event is already consumed, and respects a deferral set mid-turn', async () => {
  const clock = manualClock()
  const journal = createSqliteJournal({ path: ':memory:' })
  let loop!: ReturnType<typeof createLoop>
  const receiveAndSleep = tool({
    execute: async () => {
      await loop.ravu.commit([
        {
          data: { text: 'mid-turn event' },
          kind: 'event',
        },
        defer(START + 10_000),
      ])
      return 'asleep'
    },
    inputSchema: { type: 'object' },
    name: 'receive_and_sleep',
  })
  const postTurnPlugin = {
    name: 'test/post-turn',
    setup: (ravu: ReturnType<typeof createLoop>['ravu']) => {
      let emitted = false
      ravu.on('turn', async (entry) => {
        if (entry.data.phase !== 'end' || emitted)
          return
        emitted = true
        await ravu.commit([
          {
            data: { text: 'review skills' },
            kind: 'event',
          },
        ])
      })
    },
  }
  const { model } = scripted(call('receive_and_sleep'), say('going to sleep'), say('awake now'))
  loop = createLoop({
    attachments: testAttachments(),
    clock,
    journal,
    model,
    plugins: [postTurnPlugin],
    tools: [receiveAndSleep],
  })
  await loop.start()

  await loop.ravu.commit([
    {
      data: { text: 'start' },
      kind: 'event',
    },
  ])
  await turnCount(journal, 1)
  await Bun.sleep(50)
  expect(await endedTurns(journal)).toHaveLength(1)

  clock.advance(10_000)
  await turnCount(journal, 2)
  expect((await userTexts(journal)).some(text => text.includes('review skills'))).toBe(true)

  await loop.stop()
  await journal.close()
})
