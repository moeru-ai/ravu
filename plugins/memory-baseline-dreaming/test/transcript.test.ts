import type { Entry } from '@ravu/journal'

import { expect, it } from 'vitest'

import { ANALYZER_PROMPT, ORGANIZER_PROMPT, ORGANIZER_WITHOUT_WIKI_PROMPT } from '../src/prompt'
import { NIGHT_LIMIT, PART_LIMIT, renderTranscript, splitTranscript } from '../src/transcript'

const at = Date.parse('2026-11-13T11:00:00Z')

const entry = (seq: number, kind: string, data: unknown): Entry => ({
  at,
  id: String(seq),
  seq,
  v: 1,
  ...(kind === 'event'
    ? { data, kind: 'event' }
    : { data, kind: 'message' }),
} as Entry)

it('renders labelled lines and cuts a tool result to 2,000 characters', () => {
  const entries = [
    entry(1, 'message', {
      content: [
        {
          arguments: '{"command":"ls"}',
          callId: 'call-1',
          name: 'shell',
          type: 'tool-call',
        },
      ],
      role: 'assistant',
    }),
    entry(2, 'message', {
      content: [
        {
          callId: 'call-1',
          output: 'x'.repeat(2_500),
          type: 'tool-result',
        },
      ],
      role: 'user',
    }),
    entry(3, 'message', { content: '<event source="telegram">The keeper wrote.</event>', role: 'user' }),
    entry(4, 'message', { content: '<context source="wiki">\nstuff\n</context>', role: 'user' }),
    entry(5, 'message', { content: '<card>\n# Koi\n</card>', role: 'user' }),
    entry(6, 'message', { content: '<summary>\nEarlier summary.\n</summary>', role: 'user' }),
  ]

  const lines = renderTranscript(entries, 'UTC')
  expect(lines).toHaveLength(3)
  expect(lines[0].text).toMatch(/^TOOL CALL shell #1 /)
  expect(lines[0].text).toContain('{"command":"ls"}')
  expect(lines[1].text).toMatch(/^TOOL RESULT shell #2 /)
  expect(lines[1].text.endsWith('x'.repeat(2_000))).toBe(true)
  expect(lines[1].text.endsWith('x'.repeat(2_001))).toBe(false)
  expect(lines[2].text).toMatch(/^EVENT #3 /)
  expect(lines[2].text).toContain('The keeper wrote.')
})

it('labels her speech as hers and keeps repeated behavior out of owner facts', () => {
  const lines = renderTranscript([
    entry(5, 'message', { content: 'I will send it again.', role: 'assistant' }),
  ], 'UTC')

  expect(lines[0].text).toMatch(/^YOU #5 /)
  for (const prompt of [ANALYZER_PROMPT, ORGANIZER_PROMPT, ORGANIZER_WITHOUT_WIKI_PROMPT])
    expect(prompt).toContain('are not evidence about the owner or a reason to repeat them')
})

it('splits lines into parts of at most 60,000 characters', () => {
  const lines = Array.from({ length: 100 }, (_, index) => ({
    seq: index + 1,
    text: 'a'.repeat(1_000),
  }))
  const parts = splitTranscript(lines)
  expect(parts.every(part => part.text.length <= PART_LIMIT)).toBe(true)
  expect(parts.reduce((total, part) => total + part.text.length, 0)).toBeLessThanOrEqual(NIGHT_LIMIT)
  expect(parts.at(-1)?.through).toBe(100)
})

it('stops a night at 200,000 characters and keeps the rest for the next night', () => {
  const lines = Array.from({ length: 250 }, (_, index) => ({
    seq: index + 1,
    text: 'a'.repeat(1_000),
  }))
  const parts = splitTranscript(lines)
  expect(parts.every(part => part.text.length <= PART_LIMIT)).toBe(true)
  expect(parts.reduce((total, part) => total + part.text.length, 0)).toBeLessThanOrEqual(NIGHT_LIMIT)
  expect(parts.at(-1)?.through).toBe(199)
})

it('splits a line longer than one part without losing its seq', () => {
  const parts = splitTranscript([
    {
      seq: 7,
      text: 'a'.repeat(PART_LIMIT + 10),
    },
  ])
  expect(parts).toHaveLength(2)
  expect(parts[0].through).toBe(0)
  expect(parts[1].through).toBe(7)
  expect(parts.map(part => part.text).join('')).toHaveLength(PART_LIMIT + 10)
})

it('does not move through backwards when a line is longer than one part', () => {
  const parts = splitTranscript([
    {
      seq: 1,
      text: 'a'.repeat(100),
    },
    {
      seq: 2,
      text: 'b'.repeat(PART_LIMIT + 10),
    },
  ])
  expect(parts.map(part => part.through)).toEqual([1, 1, 2])
})
