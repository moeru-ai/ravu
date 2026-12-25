import type { Entry } from '@ravu/journal'

import { describe, expect, it } from 'vitest'

import expected from '../test/fixtures/timeline.md'

import { GROUP_SCENE } from './chat'
import { summaryEntry, timelineOf } from './timeline'

const at = (text: string): number => Date.parse(text)

const entry = (seq: number, time: number, kind: Entry['kind'], data: unknown): Entry => ({
  at: time,
  data,
  id: `e${seq}`,
  kind,
  seq,
  v: 1,
}) as Entry

const note = (name: string, text: string): Entry['data'] => ({ content: `<context source="${name}">\n${text}\n</context>`, role: 'user' })

const entriesOf = (): Entry[] => [
  entry(1, at('2026-11-23T08:05:00Z'), 'event', {
    capability: 'simchat',
    text: 'Morning, I am off to work.',
  }),
  entry(2, at('2026-11-23T08:05:00Z'), 'turn', { phase: 'start' }),
  entry(3, at('2026-11-23T08:05:01Z'), 'message', note('ravu/sleep', 'You are tired.')),
  entry(4, at('2026-11-23T08:05:02Z'), 'message', {
    content: [
      {
        arguments: '{"text":"Have a good day."}',
        callId: 'send-1',
        name: 'simchat__send',
        type: 'tool-call',
      },
    ],
    role: 'assistant',
  }),
  entry(5, at('2026-11-23T08:05:02Z'), 'step', { status: 'completed' }),
  entry(6, at('2026-11-23T08:05:02Z'), 'turn', { phase: 'end', status: 'done' }),
  entry(7, at('2026-11-23T08:05:03Z'), 'sleep', {
    phase: 'start',
    until: at('2026-11-23T16:05:00Z'),
  }),
  entry(8, at('2026-11-23T16:05:00Z'), 'sleep', { phase: 'end', reason: 'time' }),
  entry(9, at('2026-11-23T16:05:00Z'), 'turn', { phase: 'start' }),
  entry(10, at('2026-11-23T16:05:01Z'), 'message', {
    content: [
      {
        arguments: '{"when":"in an hour","note":"check the oven"}',
        callId: 'wake-1',
        name: 'wake_create',
        type: 'tool-call',
      },
    ],
    role: 'assistant',
  }),
  entry(11, at('2026-11-23T16:05:01Z'), 'step', { status: 'completed' }),
  entry(12, at('2026-11-23T16:05:01Z'), 'turn', { phase: 'end', status: 'done' }),
  entry(13, at('2026-11-23T16:05:02Z'), 'wake', {
    id: 'w-1',
    nextAt: at('2026-11-23T17:05:00Z'),
    note: 'check the oven',
    phase: 'set',
    timeZone: 'UTC',
  }),
  entry(14, at('2026-11-23T18:09:00Z'), 'event', {
    capability: 'simchat',
    text: 'I am home.',
  }),
  entry(15, at('2026-11-23T18:10:00Z'), 'turn', { phase: 'start' }),
  entry(16, at('2026-11-23T18:10:01Z'), 'message', {
    content: [
      {
        arguments: '{"text":"Are you back?"}',
        callId: 'send-2',
        name: 'simchat__send',
        type: 'tool-call',
      },
    ],
    role: 'assistant',
  }),
  entry(17, at('2026-11-23T18:10:01Z'), 'step', { status: 'completed' }),
  entry(18, at('2026-11-23T18:10:01Z'), 'turn', { phase: 'end', status: 'done' }),
  entry(19, at('2026-11-23T19:00:00Z'), 'event', summaryEntry({
    away: [
      {
        from: at('2026-11-23T18:00:00Z'),
        to: at('2026-11-24T07:30:00Z'),
      },
    ],
    ownerCalls: 1,
    realMs: 4200,
    start: at('2026-11-23T08:00:00Z'),
  }).data),
]

describe('the timeline', () => {
  it('is built from the Journal of a small run', () => {
    expect(timelineOf(entriesOf(), 'UTC')).toBe(expected)
  })

  it('marks group lines by sender and chat', () => {
    const entries: Entry[] = [
      entry(1, at('2026-11-23T08:05:00Z'), 'event', {
        capability: 'simchat',
        data: {
          rawText: 'anyone know a good terminal editor?',
          senderName: 'Lin',
        },
        scene: GROUP_SCENE,
        text: `chat=${GROUP_SCENE} "Moeru" #1 "Lin" user=2: anyone know a good terminal editor?`,
      }),
      entry(2, at('2026-11-23T08:06:00Z'), 'event', {
        capability: 'simchat',
        data: {
          rawText: 'Helix is worth a try.',
          senderName: 'RAVU',
        },
        owners: ['simchat:1'],
        scene: GROUP_SCENE,
        text: `chat=${GROUP_SCENE} "Moeru" #2 "RAVU" user=1 owner: Helix is worth a try.`,
      }),
      entry(3, at('2026-11-23T08:06:00Z'), 'turn', { phase: 'start' }),
      entry(4, at('2026-11-23T08:06:02Z'), 'message', {
        content: [
          {
            arguments: '{"chat":"group","text":"I use Neovim."}',
            callId: 'send-1',
            name: 'simchat__send',
            type: 'tool-call',
          },
        ],
        role: 'assistant',
      }),
      entry(5, at('2026-11-23T08:06:02Z'), 'step', { status: 'completed' }),
      entry(6, at('2026-11-23T08:06:02Z'), 'turn', { phase: 'end', status: 'done' }),
      entry(7, at('2026-11-23T19:00:00Z'), 'event', summaryEntry({
        away: [],
        ownerCalls: 1,
        realMs: 1000,
        start: at('2026-11-23T08:00:00Z'),
      }).data),
    ]
    const timeline = timelineOf(entries, 'UTC')
    expect(timeline).toContain('- 2026-11-23 08:05 Lin (group): anyone know a good terminal editor?')
    expect(timeline).toContain('- 2026-11-23 08:06 the owner (group): Helix is worth a try.')
    expect(timeline).toContain('  - 2026-11-23 08:06 she (group): I use Neovim.')
    expect(timeline).toContain('Messages: 1 from the owner, 1 from her, 0 of hers while the owner was away')
  })
})
