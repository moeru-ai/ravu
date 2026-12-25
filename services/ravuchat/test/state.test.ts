import { join } from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { openDatabase } from '../src/database'
import { createSqliteState } from '../src/state'
import { makeDirectory, removeDirectory } from './helpers'

let dir: string
let path: string

beforeEach(() => {
  dir = makeDirectory()
  path = join(dir, 'state.db')
})

afterEach(() => {
  vi.useRealTimers()
  removeDirectory(dir)
})

it('remembers a value and a subscription across a restart', async () => {
  const state = createSqliteState(openDatabase(path))
  await state.set('sync', { nextBatch: 's1' })
  await state.subscribe('slack:D1:')

  const reopened = createSqliteState(openDatabase(path))

  expect(await reopened.get('sync')).toEqual({ nextBatch: 's1' })
  expect(await reopened.isSubscribed('slack:D1:')).toBe(true)
})

it('forgets a value after its ttl', async () => {
  vi.useFakeTimers()
  const state = createSqliteState(openDatabase(path))
  await state.set('dedupe', true, 1000)

  vi.advanceTimersByTime(1001)

  expect(await state.get('dedupe')).toBeNull()
  expect(await state.setIfNotExists('dedupe', true)).toBe(true)
})

it('hands a thread to one lock at a time', async () => {
  const state = createSqliteState(openDatabase(path))

  const lock = await state.acquireLock('slack:D1:', 60_000)

  expect(lock).not.toBeNull()
  expect(await state.acquireLock('slack:D1:', 60_000)).toBeNull()
  await state.releaseLock(lock!)
  expect(await state.acquireLock('slack:D1:', 60_000)).not.toBeNull()
})

it('keeps the newest entries of a list', async () => {
  const state = createSqliteState(openDatabase(path))
  for (const value of ['a', 'b', 'c'])
    await state.appendToList('history', value, { maxLength: 2 })

  expect(await state.getList('history')).toEqual(['b', 'c'])
})

it('drops the oldest entry of a full queue', async () => {
  const state = createSqliteState(openDatabase(path))
  const entry = (text: string) => ({
    enqueuedAt: 0,
    expiresAt: 1,
    message: { text },
  }) as never
  await state.enqueue('slack:D1:', entry('first'), 1)
  await state.enqueue('slack:D1:', entry('second'), 1)

  expect(await state.queueDepth('slack:D1:')).toBe(1)
  expect(await state.dequeue('slack:D1:')).toMatchObject({
    message: { text: 'second' },
  })
})
