import type { TranscriptionEvent, TranscriptionModel } from '@xsai/audio'

import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { contentInEvent } from '../../src/mcp/content'
import { testAttachments } from '../fixtures/attachments'

const audio = new Uint8Array([1, 2, 3])

const event = (text: string) => ({
  content: [
    {
      data: Buffer.from(audio).toString('base64'),
      mimeType: 'audio/ogg',
      type: 'audio',
    },
  ],
  text,
})

const transcription = (text: string, durationInSeconds?: number): TranscriptionModel => async () => new ReadableStream<TranscriptionEvent>({
  start: (controller) => {
    controller.enqueue({ type: 'transcription.start' })
    controller.enqueue({ delta: text, type: 'transcription.text.delta' })
    controller.enqueue({
      text,
      ...(durationInSeconds !== undefined && { durationInSeconds }),
      type: 'transcription.end',
    })
    controller.close()
  },
})

const context = (model?: TranscriptionModel) => ({
  attachments: testAttachments(),
  readResource: async () => ({ contents: [] }),
  ...(model !== undefined && { transcription: model }),
})

describe('an audio event', () => {
  it('becomes a voice line with its duration and caption', async () => {
    const converted = await contentInEvent(context(transcription('good morning', 72)), event('listen'))
    expect(converted.data).toEqual({ text: '[voice 1:12] good morning listen' })
    expect(converted.content).toEqual([])
  })

  it('becomes a non-text line without a transcription backend', async () => {
    const converted = await contentInEvent(context(), event(''))
    expect(converted.data).toEqual({ text: '[non-text message]' })
    expect(converted.content).toEqual([])
  })

  it('becomes a non-text line when the backend fails', async () => {
    const failing: TranscriptionModel = async () => {
      throw new Error('unavailable')
    }
    const converted = await contentInEvent(context(failing), event(''))
    expect(converted.data).toEqual({ text: '[non-text message]' })
  })
})
