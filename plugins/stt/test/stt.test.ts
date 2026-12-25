import type { TranscriptionModel } from '@xsai/audio'

import { Buffer } from 'node:buffer'

import { generateTranscription } from '@xsai/audio'
import { afterEach, describe, expect, it, vi } from 'vitest'

import sttModule from '../src'

type FetchInput = Request | string | URL

const calls: Request[] = []

afterEach(() => {
  calls.length = 0
  vi.unstubAllGlobals()
})

const model = (options: unknown): TranscriptionModel => {
  let built: TranscriptionModel | undefined
  sttModule({
    dataDir: '',
    keys: {} as never,
    options,
    provide: ((_key: unknown, unit: { build: () => TranscriptionModel }) => {
      built = unit.build()
      return {}
    }) as never,
  })
  if (built === undefined)
    throw new Error('the plugin provided no transcription model')
  return built
}

describe('the stt plugin', () => {
  it('builds the DeepSeek model from the provider option', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      calls.push(new Request(input, init))
      return Response.json({ duration_ms: 72_000, text: 'good morning' })
    })
    const bytes = Buffer.from('a voice note')
    const audio = new Blob([bytes], { type: 'audio/ogg' })
    const result = await generateTranscription(model({
      apiKey: 'deepseek-test',
      provider: 'deepseek',
    }), {
      audio,
      fileName: 'voice.ogg',
    })
    expect(result).toEqual({ durationInSeconds: 72, text: 'good morning' })
    expect(calls[0].url).toBe('https://api.deepseek.com/v1/tools/asr')
    expect(calls[0].headers.get('authorization')).toBe('Bearer deepseek-test')
  })

  it('builds an OpenAI-compatible model from a baseURL', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      calls.push(new Request(input, init))
      return Response.json({ text: 'hello there' })
    })
    const audio = new Blob(['a voice note'], { type: 'audio/ogg' })
    const result = await generateTranscription(model({
      apiKey: 'openai-test',
      baseURL: 'https://example.com/v1/',
      model: 'whisper-1',
      provider: 'openai',
    }), {
      audio,
      fileName: 'voice.ogg',
    })
    expect(result.text).toBe('hello there')
    expect(calls[0].url).toBe('https://example.com/v1/audio/transcriptions')
  })

  it('asks for the language the owner set', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      calls.push(new Request(input, init))
      return Response.json({ text: 'おはよう' })
    })
    await generateTranscription(model({
      apiKey: 'openai-test',
      language: 'ja',
      provider: 'openai',
    }), {
      audio: new Blob(['a voice note'], { type: 'audio/ogg' }),
      fileName: 'voice.ogg',
    })
    const form = await calls[0].formData()
    expect(form.get('language')).toBe('ja')
  })
})
