import { generateImage } from '@xsai/image'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { findProvider, imageModel } from '../src'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

interface Call {
  body: Record<string, unknown>
  headers: Headers
  url: string
}

const calls: Call[] = []

const answerWith = (answer: () => Response): void => {
  vi.stubGlobal('fetch', async (input: Request | string | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    calls.push({
      body: await request.json() as Record<string, unknown>,
      headers: request.headers,
      url: request.url,
    })
    return answer()
  })
}

afterEach(() => {
  calls.length = 0
  vi.unstubAllGlobals()
})

describe('image models', () => {
  it('draws through an OpenAI-compatible endpoint', async () => {
    answerWith(() => Response.json({
      data: [
        { b64_json: png },
      ],
    }))
    const { image } = await generateImage(imageModel('openai', {
      apiKey: 'openai-test',
      baseURL: 'https://example.com/v1/',
    }), { input: 'a red circle' })
    expect(image.type).toBe('image/png')
    expect(calls[0].url).toBe('https://example.com/v1/images/generations')
    expect(calls[0].headers.get('authorization')).toBe('Bearer openai-test')
    expect(calls[0].body).toEqual({
      model: 'gpt-image-1',
      prompt: 'a red circle',
    })
  })

  it('uses the model the owner names', async () => {
    answerWith(() => Response.json({
      data: [
        { b64_json: png },
      ],
    }))
    await generateImage(imageModel('openai', {
      apiKey: 'openai-test',
      model: 'a-picture-model',
    }), { input: 'a red circle' })
    expect(calls[0].url).toBe('https://api.openai.com/v1/images/generations')
    expect(calls[0].body.model).toBe('a-picture-model')
  })

  it('names an unknown provider without a baseURL', () => {
    expect(() => imageModel('somewhere', {})).toThrow('Unknown image provider \'somewhere\': give a baseURL.')
  })

  it('refuses a provider that has no image part', () => {
    expect(() => imageModel('anthropic', {})).toThrow('Unknown image provider \'anthropic\': give a baseURL.')
  })

  it('lists OpenAI as an image provider', () => {
    expect(findProvider('openai')?.image).toBe(true)
  })
})
