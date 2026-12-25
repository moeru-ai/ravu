import { describe, expect, it } from 'vitest'

import { bubblesOf } from '../src/bubbles'

describe('bubblesOf', () => {
  it('keeps a list of bubbles', () => {
    expect(bubblesOf(['Morning', 'safe travels'])).toEqual(['Morning', 'safe travels'])
  })

  it('splits a string that is a JSON list of bubbles', () => {
    expect(bubblesOf(' ["Morning", "safe travels"] ')).toEqual(['Morning', 'safe travels'])
  })

  it('keeps any other string as one bubble', () => {
    expect(bubblesOf('[draft] Morning')).toEqual(['[draft] Morning'])
    expect(bubblesOf('[]')).toEqual(['[]'])
  })
})
