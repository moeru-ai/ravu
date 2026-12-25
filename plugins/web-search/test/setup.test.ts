/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import type { SetupContext, SetupFlags } from '@ravu/setup'

import { envKeyOf, keyIsOptional, PROVIDERS } from '@ravu/providers'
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
      throw new Error('The web-search step never asks for a secret itself.')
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
      if (found !== undefined && envKey !== undefined && !keyIsOptional(found))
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

describe('the web-search setup step', () => {
  it('leaves a keyless backend out of the keys', async () => {
    const harness = makeHarness({
      flags: {
        provider: ['tavily'],
      },
    })
    await step(harness.context)
    expect(harness.connected).toEqual(['tavily'])
    expect(harness.written).toEqual([
      {
        backends: ['tavily'],
      },
    ])
  })

  it('records the key of a backend that has one', async () => {
    const harness = makeHarness({
      environment: { TAVILY_API_KEY: 'tvly-test' },
      flags: {
        provider: ['tavily'],
      },
    })
    await step(harness.context)
    expect(harness.connected).toEqual([])
    expect(harness.written).toEqual([
      {
        apiKeys: { tavily: '${TAVILY_API_KEY}' },
        backends: ['tavily'],
      },
    ])
  })

  it('connects a backend whose key is required', async () => {
    const harness = makeHarness({
      flags: {
        provider: ['deepseek'],
      },
    })
    await step(harness.context)
    expect(harness.connected).toEqual(['deepseek'])
    expect(harness.written).toEqual([
      {
        apiKeys: { deepseek: '${DEEPSEEK_API_KEY}' },
        backends: ['deepseek'],
      },
    ])
  })

  it('keeps the backends it already has when the flags name them again', async () => {
    const harness = makeHarness({
      environment: { DEEPSEEK_API_KEY: 'ds-test', TAVILY_API_KEY: 'tvly-test' },
      flags: {
        provider: ['deepseek', 'tavily'],
      },
    })
    await step(harness.context)
    expect(harness.written).toEqual([
      {
        apiKeys: { deepseek: '${DEEPSEEK_API_KEY}', tavily: '${TAVILY_API_KEY}' },
        backends: ['deepseek', 'tavily'],
      },
    ])
  })

  it('refuses a backend the plugin does not have', async () => {
    const harness = makeHarness({
      flags: {
        provider: ['openai'],
      },
    })
    await expect(step(harness.context)).rejects.toThrow('The web-search plugin has no backend \'openai\'.')
  })
})

describe('the web-search setup check', () => {
  it('fails until the backends are written', async () => {
    expect(await check(makeHarness({}).context)).toEqual({
      detail: 'no backend chosen',
      fix: 'run ravu setup web-search',
      status: 'fail',
    })
    expect(await check(makeHarness({
      options: {
        backends: ['tavily'],
      },
    }).context)).toEqual({ detail: 'tavily', status: 'pass' })
    expect(await check(makeHarness({
      options: { backends: [] },
    }).context)).toEqual({ detail: 'no backend', status: 'pass' })
  })

  it('fails when a backend it names has no key', async () => {
    expect(await check(makeHarness({
      options: {
        backends: ['tavily', 'deepseek'],
      },
    }).context)).toEqual({
      detail: 'deepseek needs DEEPSEEK_API_KEY',
      fix: 'run ravu connect deepseek',
      status: 'fail',
    })
  })

  it('passes once the key of every backend that needs one is there', async () => {
    expect(await check(makeHarness({
      environment: { DEEPSEEK_API_KEY: 'ds-test' },
      options: {
        apiKeys: { deepseek: '${DEEPSEEK_API_KEY}' },
        backends: ['tavily', 'deepseek'],
      },
    }).context)).toEqual({ detail: 'tavily, deepseek', status: 'pass' })
  })
})
