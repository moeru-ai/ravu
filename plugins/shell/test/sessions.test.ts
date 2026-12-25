import { describe, expect, it } from 'vitest'

import { sessionEndText } from '../src/sessions'

const end = {
  command: 'sleep 5',
  exitCode: 3,
  output: 'last line\n',
  sessionId: 'abc',
}

describe('the session end text', () => {
  it('names the session, exit code and command, then the unread output', () => {
    expect(sessionEndText(end)).toBe('[session ended] session=abc exit=3: sleep 5\nlast line\n')
  })

  it('keeps only the last 2,000 characters of output', () => {
    expect(sessionEndText({ ...end, output: `${'a'.repeat(3000)}tail` }))
      .toBe(`[session ended] session=abc exit=3: sleep 5\n${'a'.repeat(1996)}tail`)
  })

  it('counts characters rather than UTF-16 units', () => {
    const text = sessionEndText({
      ...end,
      output: '😀'.repeat(2500),
    })
    expect(Array.from(text.split('\n')[1])).toHaveLength(2000)
  })

  it('leaves no empty line when there is no unread output', () => {
    expect(sessionEndText({ ...end, output: '' }))
      .toBe('[session ended] session=abc exit=3: sleep 5')
  })
})
