import { generateSpeech, generateTranscription } from '@xsai/audio'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { speechModel, speechPartOf, transcriptionModel } from '../src/speech'

type FetchInput = Request | string | URL

const calls: { body: unknown, request: Request }[] = []

afterEach(() => {
  calls.length = 0
  vi.unstubAllGlobals()
})

const audio = () => {
  const bytes = new Uint8Array([1, 2, 3])
  return new Blob([bytes], { type: 'audio/ogg' })
}

describe('speech models', () => {
  it('transcribes through the DeepSeek ASR endpoint', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      const request = new Request(input, init)
      calls.push({ body: await request.formData(), request })
      return Response.json({ duration_ms: 72_000, request_id: 'request-1', text: 'good morning' })
    })
    const result = await generateTranscription(transcriptionModel('deepseek', { apiKey: 'deepseek-test' }), {
      audio: audio(),
      fileName: 'voice.ogg',
    })
    expect(result).toEqual({ durationInSeconds: 72, text: 'good morning' })
    expect(calls[0].request.url).toBe('https://api.deepseek.com/v1/tools/asr')
    expect(calls[0].request.headers.get('authorization')).toBe('Bearer deepseek-test')
    expect((calls[0].body as FormData).get('file')).toBeInstanceOf(Blob)
  })

  it('synthesizes through the DeepSeek TTS endpoint', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      const request = new Request(input, init)
      calls.push({ body: await request.json(), request })
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'audio/wav' },
      })
    })
    const audio = await generateSpeech(speechModel('deepseek', { apiKey: 'deepseek-test' }), {
      input: 'good morning',
      voice: '',
    })
    expect(audio.type).toBe('audio/wav')
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect(calls[0].request.url).toBe('https://api.deepseek.com/v1/tools/tts')
    expect(calls[0].body).toEqual({
      filter_markdown: true,
      format: 'wav',
      text: 'good morning',
      voice_id: 'stella',
    })
  })

  it('uses xsAI for an OpenAI-compatible server', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      const request = new Request(input, init)
      calls.push({ body: await request.json(), request })
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'audio/ogg' },
      })
    })
    const audio = await generateSpeech(speechModel('openai', {
      apiKey: 'openai-test',
      baseURL: 'https://example.com/v1/',
      model: 'gpt-4o-mini-tts',
      voice: 'alloy',
    }), {
      input: 'good morning',
      providerOptions: {
        speech: { outputFormat: 'opus' },
      },
      voice: 'coral',
    })
    expect(audio.type).toBe('audio/ogg')
    expect(calls[0].request.url).toBe('https://example.com/v1/audio/speech')
    expect(calls[0].body).toEqual({
      input: 'good morning',
      model: 'gpt-4o-mini-tts',
      response_format: 'opus',
      stream_format: 'audio',
      voice: 'coral',
    })
  })

  it('speaks with the voice the owner set when the request gives none', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      const request = new Request(input, init)
      calls.push({ body: await request.json(), request })
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'audio/ogg' },
      })
    })
    await generateSpeech(speechModel('openai', { apiKey: 'openai-test', voice: 'nova' }), {
      input: 'good morning',
      providerOptions: {
        speech: { outputFormat: 'opus' },
      },
      voice: '',
    })
    expect((calls[0].body as { voice: string }).voice).toBe('nova')
  })

  it('speaks to the base URL the owner gave for DeepSeek', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      const request = new Request(input, init)
      calls.push({ body: await request.json(), request })
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'audio/wav' },
      })
    })
    await generateSpeech(speechModel('deepseek', { apiKey: 'deepseek-test', baseURL: 'https://gw.example.com/v1/' }), {
      input: 'good morning',
      voice: '',
    })
    expect(calls[0].request.url).toBe('https://gw.example.com/v1/tools/tts')
  })

  it('asks for the language the owner set', async () => {
    vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
      const request = new Request(input, init)
      calls.push({ body: await request.formData(), request })
      return Response.json({ text: 'おはよう' })
    })
    const result = await generateTranscription(transcriptionModel('openai', {
      apiKey: 'openai-test',
      language: 'ja',
    }), {
      audio: audio(),
      fileName: 'voice.ogg',
    })
    expect(result.text).toBe('おはよう')
    expect((calls[0].body as FormData).get('language')).toBe('ja')
  })

  it('names an unknown provider without a baseURL', () => {
    expect(() => transcriptionModel('whisper.cpp', {})).toThrow('Unknown stt provider \'whisper.cpp\': give a baseURL.')
  })

  it('refuses a provider that has no speech-to-text part', () => {
    expect(() => transcriptionModel('anthropic', {})).toThrow('Unknown stt provider \'anthropic\': give a baseURL.')
    expect(() => speechModel('anthropic', {})).toThrow('Unknown tts provider \'anthropic\': give a baseURL.')
  })

  it('gives the limit and the container of each provider it speaks through', () => {
    expect(speechPartOf('openai')).toEqual({ container: 'ogg', inputLimit: 4096 })
    expect(speechPartOf('deepseek')).toEqual({ container: 'wav' })
    expect(speechPartOf('edge')).toEqual({ container: 'webm' })
    expect(speechPartOf('somewhere')).toEqual({ container: 'ogg' })
  })

  it('refuses a transcript that names no text', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ duration_ms: 1 }))
    const result = generateTranscription(transcriptionModel('deepseek', { apiKey: 'deepseek-test' }), {
      audio: audio(),
      fileName: 'voice.ogg',
    })
    await expect(result).rejects.toThrow()
  })
})
