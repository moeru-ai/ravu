/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import type { ProviderSetup } from '../src'

import { describe, expect, it } from 'vitest'

import { connectProvider, missingKeyOf, providersWith } from '../src'

const setup = (environment: Record<string, string | undefined>, connected: string[]): ProviderSetup => ({
  config: { environment },
  connect: async (provider) => {
    connected.push(provider)
  },
})

describe('the key a provider still needs', () => {
  it('is nothing when the provider needs no key', () => {
    expect(missingKeyOf('edge', { provider: 'edge' }, {})).toBeUndefined()
    expect(missingKeyOf('tavily', { provider: 'tavily' }, {})).toBeUndefined()
  })

  it('is the variable a provider with no key names', () => {
    expect(missingKeyOf('openai', { provider: 'openai' }, {})).toBe('OPENAI_API_KEY')
  })

  it('is nothing once that variable is set', () => {
    expect(missingKeyOf('openai', { provider: 'openai' }, { OPENAI_API_KEY: 'sk-test' })).toBeUndefined()
  })

  it('is nothing when the plugin was pointed at a key of its own', () => {
    expect(missingKeyOf('openai', { apiKey: 'sk-test', provider: 'openai' }, {})).toBeUndefined()
  })

  it('follows the variable the plugin was pointed at', () => {
    expect(missingKeyOf('openai', { apiKey: '${MY_KEY}', provider: 'openai' }, {})).toBe('MY_KEY')
    expect(missingKeyOf('openai', { apiKey: '${MY_KEY}', provider: 'openai' }, { MY_KEY: 'sk-test' })).toBeUndefined()
  })

  it('is nothing for another server, whose key is its own business', () => {
    expect(missingKeyOf('openai', { baseURL: 'http://127.0.0.1:8080/v1/', provider: 'openai' }, {})).toBeUndefined()
  })
})

describe('connecting the provider a step chose', () => {
  const providers = providersWith('stt', {})

  it('connects a provider whose key is not there', async () => {
    const connected: string[] = []
    const listed = await connectProvider(setup({}, connected), { plugin: 'stt', provider: 'deepseek', providers })
    expect(connected).toEqual(['deepseek'])
    expect(listed.envKey).toBe('DEEPSEEK_API_KEY')
  })

  it('leaves a provider whose key is there alone', async () => {
    const connected: string[] = []
    await connectProvider(setup({ DEEPSEEK_API_KEY: 'sk-test' }, connected), { plugin: 'stt', provider: 'deepseek', providers })
    expect(connected).toEqual([])
  })

  it('refuses a provider the plugin does not have', async () => {
    await expect(connectProvider(setup({}, []), { plugin: 'stt', provider: 'tavily', providers }))
      .rejects
      .toThrow('The stt plugin has no provider \'tavily\'.')
  })
})
