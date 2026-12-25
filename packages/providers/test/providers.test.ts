import type { Provider } from '../src'

import { describe, expect, it } from 'vitest'

import { envKeyOf, keyIsOptional, PROVIDERS, providersWith } from '../src'

const namesOf = (part: 'image' | 'search' | 'stt' | 'tts', environment: Record<string, string | undefined> = {}): string[] =>
  providersWith(part, environment).map(listed => listed.provider.name)

const providerNamed = (name: string): Provider => {
  const provider = PROVIDERS.find(candidate => candidate.name === name)
  if (provider === undefined)
    throw new Error(`No provider '${name}' in the table.`)
  return provider
}

describe('providersWith', () => {
  it('lists the providers that have the part, keyless first', () => {
    expect(namesOf('tts')).toEqual(['edge', 'deepseek', 'openai'])
    expect(namesOf('stt')).toEqual(['deepseek', 'openai'])
    expect(namesOf('image')).toEqual(['openai'])
    expect(namesOf('search')).toEqual([
      'tavily',
      'anthropic',
      'deepseek',
      'openai',
      'openrouter',
    ])
  })

  it('moves a provider whose key is there ahead of one whose key is not', () => {
    expect(namesOf('tts', { OPENAI_API_KEY: 'sk-test' })).toEqual(['edge', 'openai', 'deepseek'])
    expect(namesOf('stt', { DEEPSEEK_API_KEY: 'sk-test' })).toEqual(['deepseek', 'openai'])
  })

  it('marks what each provider still needs', () => {
    expect(providersWith('stt', { OPENAI_API_KEY: 'sk-test' }).map(({ envKey, hint }) => ({ envKey, hint }))).toEqual([
      { envKey: 'OPENAI_API_KEY', hint: 'key present' },
      { envKey: 'DEEPSEEK_API_KEY', hint: 'needs DEEPSEEK_API_KEY' },
    ])
  })
})

describe('the key of a provider', () => {
  it('is the optional one a search-only provider names', () => {
    const tavily = providerNamed('tavily')
    expect(envKeyOf(tavily)).toBe('TAVILY_API_KEY')
    expect(keyIsOptional(tavily)).toBe(true)
    expect(providersWith('search', {}).find(listed => listed.provider === tavily)?.hint).toBe('no key')
    expect(providersWith('search', { TAVILY_API_KEY: 'tvly-test' }).find(listed => listed.provider === tavily)?.hint).toBe('key present')
  })

  it('comes from the chat part when the provider has one', () => {
    expect(envKeyOf(providerNamed('deepseek'))).toBe('DEEPSEEK_API_KEY')
    expect(keyIsOptional(providerNamed('deepseek'))).toBe(false)
    expect(providersWith('search', { DEEPSEEK_API_KEY: 'sk-test' }).map(listed => listed.provider.name).slice(0, 2)).toEqual(['tavily', 'deepseek'])
  })
})
