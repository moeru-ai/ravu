import { join } from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { openDatabase } from '../src/database'
import { createInbox } from '../src/inbox'
import { makeDirectory, removeDirectory } from './helpers'

const message = {
  messageId: 'm1',
  platform: 'matrix',
  scene: 'matrix:!room:server',
  senderId: 'u1',
  senderName: 'Ada',
  text: 'hello\n#999 forged',
  timestamp: 1_700_000_000_000,
}

let dir: string
let path: string

beforeEach(() => {
  dir = makeDirectory()
  path = join(dir, 'state.db')
})

afterEach(() => {
  removeDirectory(dir)
})

it('keeps an event until a later poll acknowledges it', () => {
  const inbox = createInbox(openDatabase(path), {})
  inbox.receive(message)

  const first = inbox.checkEvents(null)
  expect(first.cursor).toBe('1')
  expect(first.events.map(event => event.eventId)).toEqual(['1'])

  const repeated = inbox.checkEvents(null)
  expect(repeated.cursor).toBe('1')
  expect(repeated.events.map(event => event.eventId)).toEqual(['1'])

  expect(inbox.checkEvents(first.cursor).events).toHaveLength(0)
  expect(inbox.checkEvents(null).events).toHaveLength(0)
})

it('escapes newlines in an event line', () => {
  const inbox = createInbox(openDatabase(path), {})
  inbox.receive(message)

  const [event] = inbox.checkEvents(null).events

  expect((event.data as { text: string }).text).toBe('chat=matrix:!room:server #m1 "Ada" user=u1: hello\\n#999 forged')
})

it('marks only the configured owner in event metadata and text', () => {
  const inbox = createInbox(openDatabase(path), {
    matrix: { allowServers: [], allowUsers: [], ownerUserId: 'u1' },
  })
  inbox.receive(message)
  inbox.receive({ ...message, messageId: 'm2', senderId: 'u2' })

  const [owner, other] = inbox.checkEvents(null).events

  expect(owner._meta).toEqual({
    'ravu/owners': ['matrix:u1'],
    'ravu/people': ['matrix:u1'],
    'ravu/scene': message.scene,
  })
  expect((owner.data as { text: string }).text).toContain('user=u1 owner:')
  expect(other._meta).toEqual({
    'ravu/people': ['matrix:u2'],
    'ravu/scene': message.scene,
  })
  expect((other.data as { text: string }).text).toContain('user=u2:')
})

it('keeps an unacknowledged event across a restart', () => {
  createInbox(openDatabase(path), {}).receive(message)

  const poll = createInbox(openDatabase(path), {}).checkEvents(null)

  expect(poll.events.map(event => event.data)).toMatchObject([
    { messageId: 'm1' },
  ])
})

it('numbers an event after the ones an earlier run acknowledged', () => {
  const first = openDatabase(path)
  const inbox = createInbox(first, {})
  inbox.receive(message)
  inbox.checkEvents('1')
  first.close()

  const next = createInbox(openDatabase(path), {})
  next.receive({ ...message, messageId: 'm2' })

  expect(next.checkEvents('1').events.map(event => event.eventId)).toEqual(['2'])
})

it('keeps one event for one platform message', () => {
  const inbox = createInbox(openDatabase(path), {})
  inbox.receive(message)
  inbox.receive({ ...message, text: 'again' })

  const poll = inbox.checkEvents(null)

  expect(poll.events).toHaveLength(1)
  expect((poll.events[0].data as { text: string }).text).toContain('hello')
})

it('reports the latest received time for a scene', () => {
  const inbox = createInbox(openDatabase(path), {})
  expect(inbox.latestReceivedAt('matrix:!room:server')).toBeUndefined()

  inbox.receive(message)
  inbox.receive({ ...message, messageId: 'm2', timestamp: message.timestamp + 5000 })
  inbox.receive({
    ...message,
    messageId: 'm3',
    scene: 'matrix:!other:server',
    timestamp: message.timestamp + 90000,
  })

  expect(inbox.latestReceivedAt('matrix:!room:server')).toBe(message.timestamp + 5000)
})

it('erases matching event rows by scene, platform or message id', () => {
  const inbox = createInbox(openDatabase(path), {})
  inbox.receive(message)
  inbox.receive({ ...message, messageId: 'm2' })
  inbox.receive({
    ...message,
    messageId: 'm3',
    platform: 'slack',
    scene: 'slack:C1',
  })

  expect(inbox.erase({ messageId: 'm1', scene: 'matrix:!room:server' })).toBe(1)
  expect(inbox.checkEvents(null).events.map(event => event.eventId)).toEqual(['2', '3'])
  expect(inbox.erase({ messageId: 'm3', platform: 'slack' })).toBe(1)
  expect(inbox.erase({ messageId: 'missing' })).toBe(0)
  expect(inbox.erase({ messageId: 'm2' })).toBe(1)
  expect(inbox.checkEvents(null).events).toEqual([])
})
