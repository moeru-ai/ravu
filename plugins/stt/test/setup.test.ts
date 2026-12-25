/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import type { SetupContext } from '@ravu/setup'

import { describe, expect, it } from 'vitest'

import { check } from '../src/setup'

const contextWith = (options: Record<string, unknown>, environment: Record<string, string | undefined> = {}): SetupContext => ({
  ask: () => {
    throw new Error('The stt check never asks a question.')
  },
  askSecret: async () => {
    throw new Error('The stt check never asks for a secret.')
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

describe('the stt setup check', () => {
  it('fails until a provider is chosen', async () => {
    expect(await check(contextWith({}))).toEqual({
      detail: 'no provider chosen',
      fix: 'run ravu setup stt',
      status: 'fail',
    })
  })

  it('fails when the provider it names has no key', async () => {
    expect(await check(contextWith({ provider: 'deepseek' }))).toEqual({
      detail: 'deepseek needs DEEPSEEK_API_KEY',
      fix: 'run ravu connect deepseek',
      status: 'fail',
    })
  })

  it('names the provider and the base URL it was given', async () => {
    expect(await check(contextWith({ apiKey: '${DEEPSEEK_API_KEY}', provider: 'deepseek' }, { DEEPSEEK_API_KEY: 'sk-test' }))).toEqual({
      detail: 'deepseek',
      status: 'pass',
    })
    expect(await check(contextWith({ baseURL: 'http://127.0.0.1:8080/v1/', provider: 'openai' }))).toEqual({
      detail: 'openai at http://127.0.0.1:8080/v1/',
      status: 'pass',
    })
  })
})
