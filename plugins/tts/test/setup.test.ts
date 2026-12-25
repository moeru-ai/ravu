/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import type { SetupContext } from '@ravu/setup'

import { describe, expect, it } from 'vitest'

import { check } from '../src/setup'

const contextWith = (options: Record<string, unknown>, environment: Record<string, string | undefined> = {}): SetupContext => ({
  ask: () => {
    throw new Error('The tts check never asks a question.')
  },
  askSecret: async () => {
    throw new Error('The tts check never asks for a secret.')
  },
  config: {
    environment,
    options: () => options,
    set: () => {},
    setEnabled: () => {},
    setOptions: () => {},
    setSecret: () => {},
  },
  connect: async () => {},
  flags: {},
  force: false,
  home: { config: '/ravu/config', data: '/ravu/data', fromEnv: false },
  terminal: {},
  withSpinner: async (_message, work) => work(() => {}),
})

describe('the tts setup check', () => {
  it('fails until a provider is chosen', async () => {
    expect(await check(contextWith({}))).toEqual({
      detail: 'no provider chosen',
      fix: 'run ravu setup tts',
      status: 'fail',
    })
  })

  it('fails when the provider it names has no key', async () => {
    expect(await check(contextWith({ provider: 'openai' }))).toEqual({
      detail: 'openai needs OPENAI_API_KEY',
      fix: 'run ravu connect openai',
      status: 'fail',
    })
  })

  it('passes for a provider that needs no key', async () => {
    expect(await check(contextWith({ provider: 'edge' }))).toEqual({ detail: 'edge', status: 'pass' })
  })

  it('passes once the key the plugin was pointed at is there', async () => {
    expect(await check(contextWith({ apiKey: '${OPENAI_API_KEY}', provider: 'openai' }, { OPENAI_API_KEY: 'sk-test' }))).toEqual({
      detail: 'openai',
      status: 'pass',
    })
  })
})
