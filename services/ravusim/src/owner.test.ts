import { say, scripted } from '@ravu/core/testing'
import { describe, expect, it } from 'vitest'

import { askOwner } from './owner'

const ask = async (reply: string): Promise<string | undefined> =>
  askOwner(scripted(say(reply)).model, {
    chat: [],
    name: 'RAVU',
    persona: 'A programmer.',
    time: '09:00',
  })

describe('askOwner', () => {
  it('treats a reply that is only a stage direction as silence', async () => {
    expect(await ask('(no reply)')).toBeUndefined()
    expect(await ask('（no reply）')).toBeUndefined()
    expect(await ask('No response.')).toBeUndefined()
  })

  it('treats the agreed no-reply word and invisible characters as silence', async () => {
    expect(await ask('NONE')).toBeUndefined()
    expect(await ask('\u200B')).toBeUndefined()
  })

  it('keeps a message that only contains a parenthesis', async () => {
    expect(await ask('Back now (finally)')).toBe('Back now (finally)')
  })
})
