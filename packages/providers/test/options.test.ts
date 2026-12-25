import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerOptionsSchema, resolveApiKey } from '../src'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the provider options', () => {
  it('keeps the key, the base URL, the model and the provider', () => {
    expect(providerOptionsSchema.parse({
      apiKey: 'sk-test',
      baseURL: 'https://example.com/v1/',
      model: 'a-model',
      provider: 'openai',
    })).toEqual({
      apiKey: 'sk-test',
      baseURL: 'https://example.com/v1/',
      model: 'a-model',
      provider: 'openai',
    })
  })

  it('refuses an option it does not know', () => {
    expect(() => providerOptionsSchema.parse({ provider: 'openai', voice: 'alloy' })).toThrow()
  })
})

describe('resolving the key of a provider', () => {
  it('takes the key the owner gave', () => {
    vi.stubEnv('OPENAI_API_KEY', 'from-the-environment')
    expect(resolveApiKey('openai', 'from-the-option')).toBe('from-the-option')
  })

  it('falls back to the variable the provider names', () => {
    vi.stubEnv('OPENCODE_API_KEY', 'sk-opencode')
    expect(resolveApiKey('opencode-go', undefined)).toBe('sk-opencode')
  })

  it('gives nothing for a provider it does not know', () => {
    expect(resolveApiKey('somewhere', undefined)).toBeUndefined()
  })
})
