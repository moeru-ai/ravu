import { expect, it } from 'vitest'

import { LOST_RESULT, outcomeOf } from '../../src/loop/lost-calls'

it('recognises a lost result whether it is bare or prefixed by its Capability', () => {
  expect(outcomeOf({
    callId: 'c',
    isError: true,
    output: LOST_RESULT,
    type: 'tool-result',
  })).toBe('unknown')
  expect(outcomeOf({
    callId: 'c',
    isError: true,
    output: `world__hang: ${LOST_RESULT}`,
    type: 'tool-result',
  })).toBe('unknown')
  expect(outcomeOf({
    callId: 'c',
    isError: true,
    output: 'world__boom: exploded',
    type: 'tool-result',
  })).toBe('failed')
})
