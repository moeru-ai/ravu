import { expect, it } from 'vitest'

import { largeResults } from '../../src/loop/result-plugins'

const truncate = async (output: string): Promise<string> => {
  const result = await largeResults().postToolCall?.({
    callId: 'call',
    output,
    type: 'tool-result',
  }, { callId: 'call' })
  if (result == null || typeof result.output !== 'string')
    throw new Error('expected a string output')
  return result.output
}

it('leaves a result at the limit unchanged', async () => {
  const output = 'a'.repeat(20_000)
  expect(await truncate(output)).toBe(output)
})

it('keeps the head and tail and drops the middle of an over-limit result', async () => {
  const head = 'a'.repeat(10_000)
  const tail = 'c'.repeat(10_000)
  expect(await truncate(`${head}${'b'.repeat(5_000)}${tail}`)).toBe(`${head}\n…5000 characters truncated…\n${tail}`)
})

it('leaves well-formed text when the cut splits an emoji', async () => {
  const output = await truncate(`${'a'.repeat(9_999)}😀${'b'.repeat(20_000)}`)
  expect(output.isWellFormed()).toBe(true)
})
