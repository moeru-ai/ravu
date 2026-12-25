import type { SpeechModel, TranscriptionEvent, TranscriptionModel } from '@xsai/audio'

import { speech, transcriptionsNonStreaming } from '@xsai/audio'
import { z } from 'zod'

import { edgeSpeechModel } from './edge'
import { baseURLOf } from './providers'

export interface SpeechOptions {
  apiKey?: string
  baseURL?: string
  language?: string
  model?: string
  voice?: string
}

export interface SpeechPart {
  container: 'ogg' | 'wav' | 'webm'
  inputLimit?: number
}

interface SpeechEndpoint {
  apiKey?: string
  baseURL: string
}

const DEEPSEEK_URL = 'https://api.deepseek.com/v1/'
const DEFAULT_SPEECH: SpeechPart = { container: 'ogg' }

const SPEECH_PARTS: Record<string, SpeechPart> = {
  deepseek: { container: 'wav' },
  edge: { container: 'webm' },
  openai: { container: 'ogg', inputLimit: 4096 },
}

const deepseekAnswer = z.object({
  duration_ms: z.number().optional(),
  text: z.string(),
})

export const speechPartOf = (provider: string): SpeechPart => SPEECH_PARTS[provider] ?? DEFAULT_SPEECH

const deepseekSpeechEndpoint = (endpoint: string, options: SpeechOptions): SpeechEndpoint => ({
  apiKey: options.apiKey,
  baseURL: new URL(endpoint, options.baseURL ?? DEEPSEEK_URL).href,
})

const deepseekTranscription = ({ apiKey, baseURL }: SpeechEndpoint): TranscriptionModel => async (options) => {
  if (apiKey === undefined || apiKey === '')
    throw new Error('DeepSeek needs its key: set DEEPSEEK_API_KEY or the plugin option apiKey.')
  const body = new FormData()
  body.append('file', options.audio, options.fileName ?? 'audio')
  const response = await fetch(baseURL, {
    body,
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    method: 'POST',
    signal: options.signal,
  })
  if (!response.ok)
    throw new Error(`DeepSeek answered ${response.status}.`)
  const result = deepseekAnswer.parse(await response.json())
  return new ReadableStream<TranscriptionEvent>({
    start: (controller) => {
      controller.enqueue({ type: 'transcription.start' })
      controller.enqueue({ delta: result.text, type: 'transcription.text.delta' })
      controller.enqueue({
        text: result.text,
        ...(result.duration_ms !== undefined && { durationInSeconds: result.duration_ms / 1000 }),
        type: 'transcription.end',
      })
      controller.close()
    },
  })
}

const deepseekSpeech = ({ apiKey, baseURL }: SpeechEndpoint): SpeechModel => async (options) => {
  if (apiKey === undefined || apiKey === '')
    throw new Error('DeepSeek needs its key: set DEEPSEEK_API_KEY or the plugin option apiKey.')
  const response = await fetch(baseURL, {
    body: JSON.stringify({
      filter_markdown: true,
      format: 'wav',
      text: options.input,
      voice_id: 'stella',
    }),
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
    signal: options.signal,
  })
  if (!response.ok)
    throw new Error(`DeepSeek answered ${response.status}.`)
  const contentType = response.headers.get('content-type')
  return new Response(response.body, {
    headers: {
      'content-type': contentType === null || contentType === 'application/octet-stream'
        ? 'audio/wav'
        : contentType,
    },
    status: response.status,
    statusText: response.statusText,
  })
}

export const transcriptionModel = (name: string, options: SpeechOptions): TranscriptionModel => {
  const model = name === 'deepseek'
    ? deepseekTranscription(deepseekSpeechEndpoint('tools/asr', options))
    : transcriptionsNonStreaming({
        apiKey: options.apiKey,
        baseURL: baseURLOf('stt', name, options.baseURL),
        model: options.model ?? 'whisper-1',
      })
  const { language } = options
  return language === undefined || language === ''
    ? model
    : async request => model({ language, ...request })
}

export const speechModel = (name: string, options: SpeechOptions): SpeechModel => {
  if (name === 'edge')
    return edgeSpeechModel(options)
  if (name === 'deepseek')
    return deepseekSpeech(deepseekSpeechEndpoint('tools/tts', options))
  const model = speech({
    apiKey: options.apiKey,
    baseURL: baseURLOf('tts', name, options.baseURL),
    model: options.model ?? 'gpt-4o-mini-tts',
  })
  const fallback = options.voice !== undefined && options.voice !== ''
    ? options.voice
    : 'alloy'
  return async request => model({
    ...request,
    voice: request.voice !== ''
      ? request.voice
      : fallback,
  })
}
