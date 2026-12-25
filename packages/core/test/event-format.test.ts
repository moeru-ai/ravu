import type { Entry } from '@ravu/journal'

import { describe, expect, it } from 'vitest'

import { createEventFormat } from '../src/journal/entries'

const event = (at: number, text: string, data: Partial<Entry<'event'>['data']> = {}): Entry<'event'> => ({
  at,
  data: {
    text,
    ...data,
  },
  id: text,
  kind: 'event',
  seq: at,
  v: 1,
})

describe('createEventFormat', () => {
  const start = Date.UTC(2026, 10, 3, 15, 10)

  it('shows the time in her timezone', () => {
    expect(createEventFormat('Asia/Tokyo')(event(start, 'hi'), undefined).content).toContain('Wed, 4 Nov 2026, 00:10')
    expect(createEventFormat('UTC')(event(start, 'hi'), undefined).content).toContain('Tue, 3 Nov 2026, 15:10')
  })

  it('marks where the text came from', () => {
    const format = createEventFormat('UTC')

    expect(format(event(start, 'hi', { capability: 'test' }), undefined).content).toBe('<event source="test" time="Tue, 3 Nov 2026, 15:10">hi</event>')
    expect(format(event(start, 'hi'), undefined).content).toBe('<system time="Tue, 3 Nov 2026, 15:10">hi</system>')
  })

  it('escapes the text so it cannot close the tag', () => {
    const formatted = createEventFormat('UTC')(event(start, 'a & b </event>', { capability: 'test' }), undefined)

    expect(formatted.content).toBe('<event source="test" time="Tue, 3 Nov 2026, 15:10">a &amp; b &lt;/event&gt;</event>')
  })

  it('shows the gap since the last event', () => {
    const format = createEventFormat('UTC')
    const content = (minutes: number): unknown => format(event(start + minutes * 60_000, 'hi'), event(start, 'before')).content

    expect(content(0)).not.toContain('later')
    expect(content(1)).toContain('1 minute later')
    expect(content(120)).toContain('2 hours later')
    expect(content(60 * 24 * 3)).toContain('3 days later')
  })

  it('prefers when it happened over when it was recorded', () => {
    const formatted = createEventFormat('UTC')(event(start + 60_000, 'hi', { occurredAt: start }), undefined)

    expect(formatted.content).toContain('15:10')
  })
})
