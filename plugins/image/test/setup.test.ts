/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import type { SetupContext, SetupFlags } from '@ravu/setup'

import { envKeyOf, PROVIDERS } from '@ravu/providers'
import { describe, expect, it } from 'vitest'

import { check, step } from '../src/setup'

interface Harness {
  connected: string[]
  context: SetupContext
  written: Record<string, unknown>[]
}

const makeHarness = ({ environment = {}, flags = {}, options = {} }: {
  environment?: Record<string, string | undefined>
  flags?: SetupFlags
  options?: Record<string, unknown>
}): Harness => {
  const written: Record<string, unknown>[] = []
  const connected: string[] = []
  const context: SetupContext = {
    ask: () => {
      throw new Error('This test gives every answer as a flag or as an environment variable.')
    },
    askSecret: async () => {
      throw new Error('The image step never asks for a secret itself.')
    },
    config: {
      environment,
      options: () => options,
      set: () => {},
      setEnabled: () => {},
      setOptions: (_plugin, next) => {
        written.push(next)
      },
      setSecret: () => {},
    },
    connect: async (provider) => {
      connected.push(provider)
      const found = PROVIDERS.find(candidate => candidate.name === provider)
      const envKey = found === undefined
        ? undefined
        : envKeyOf(found)
      if (envKey !== undefined)
        environment[envKey] = 'connected'
    },
    flags,
    force: false,
    home: { config: '/ravu/config', data: '/ravu/data', fromEnv: false },
    terminal: {},
    withSpinner: async (_message, work) => work(() => {}),
  }
  return {
    connected,
    context,
    written,
  }
}

describe('the image setup step', () => {
  it('picks a provider whose key is there and points the plugin at it', async () => {
    const harness = makeHarness({
      environment: { OPENAI_API_KEY: 'sk-test' },
      flags: {
        provider: ['openai'],
      },
    })
    await step(harness.context)
    expect(harness.connected).toEqual([])
    expect(harness.written).toEqual([
      { apiKey: '${OPENAI_API_KEY}', provider: 'openai' },
    ])
  })

  it('connects a provider whose key is missing', async () => {
    const harness = makeHarness({
      flags: {
        provider: ['openai'],
      },
    })
    await step(harness.context)
    expect(harness.connected).toEqual(['openai'])
    expect(harness.written).toEqual([
      { apiKey: '${OPENAI_API_KEY}', provider: 'openai' },
    ])
  })

  it('takes another OpenAI-compatible server by base URL and model', async () => {
    const harness = makeHarness({
      flags: { baseUrl: 'http://127.0.0.1:8080/v1', model: 'flux' },
    })
    await step(harness.context)
    expect(harness.connected).toEqual([])
    expect(harness.written).toEqual([
      { baseURL: 'http://127.0.0.1:8080/v1/', model: 'flux', provider: 'openai' },
    ])
  })

  it('refuses a provider the table does not have', async () => {
    const harness = makeHarness({
      flags: {
        provider: ['tavily'],
      },
    })
    await expect(step(harness.context)).rejects.toThrow('The image plugin has no provider \'tavily\'.')
  })
})

describe('the image setup check', () => {
  it('fails until a provider is chosen', async () => {
    const harness = makeHarness({})
    expect(await check(harness.context)).toEqual({
      detail: 'no provider chosen',
      fix: 'run ravu setup image',
      status: 'fail',
    })
  })

  it('fails when the provider it names has no key', async () => {
    expect(await check(makeHarness({
      options: { provider: 'openai' },
    }).context)).toEqual({
      detail: 'openai needs OPENAI_API_KEY',
      fix: 'run ravu connect openai',
      status: 'fail',
    })
  })

  it('passes once the key the plugin was pointed at is there', async () => {
    expect(await check(makeHarness({
      environment: { OPENAI_API_KEY: 'sk-test' },
      options: { apiKey: '${OPENAI_API_KEY}', provider: 'openai' },
    }).context)).toEqual({ detail: 'openai', status: 'pass' })
  })

  it('names the provider and the base URL it was given', async () => {
    expect(await check(makeHarness({
      environment: { OPENAI_API_KEY: 'sk-test' },
      options: { provider: 'openai' },
    }).context)).toEqual({ detail: 'openai', status: 'pass' })
    expect(await check(makeHarness({
      options: { baseURL: 'http://127.0.0.1:8080/v1', provider: 'openai' },
    }).context)).toEqual({
      detail: 'openai at http://127.0.0.1:8080/v1',
      status: 'pass',
    })
  })
})
