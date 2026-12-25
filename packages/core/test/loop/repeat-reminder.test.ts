import type { Entry } from '@ravu/journal'

import type { Ravu } from '../../src/loop/types'

import { expect, it } from 'vitest'

import { repeatReminder } from '../../src/loop/repeat-reminder'

it('forgets a call that was never answered when the next turn starts', async () => {
  const plugin = repeatReminder()
  let turn: ((entry: Entry<'turn'>) => void) | undefined
  await plugin.setup?.({
    on: (_kind, handler) => {
      turn = handler as (entry: Entry<'turn'>) => void
      return () => {}
    },
  } as Ravu)
  const result = {
    callId: 'c1',
    isError: false as const,
    output: 'still here',
    type: 'tool-result' as const,
  }
  await plugin.preToolCall?.({
    arguments: '{}',
    callId: 'c1',
    name: 'exec_command',
    type: 'tool-call',
  }, {} as never)
  turn?.({
    data: { phase: 'start' },
  } as Entry<'turn'>)

  const next = await plugin.postToolCall?.(result, {} as never)
  expect(next).toEqual(result)
})
