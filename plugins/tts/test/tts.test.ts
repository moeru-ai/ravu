import type { SpeechModel } from '@xsai/audio'
import type { ExecutableTool } from '@xsai/text'

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { tts } from '../src'

const directories: string[] = []

const makeDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-tts-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  directories.splice(0).forEach(directory => rmSync(directory, { force: true, recursive: true }))
})

const say = (bytes: Uint8Array<ArrayBuffer>, type = 'audio/ogg'): SpeechModel => async () => new Response(bytes, {
  headers: { 'content-type': type },
})

const speakTool = (speech: SpeechModel, directory: string, limit?: number): ExecutableTool =>
  tts({ attachments: directory, limit, speech }).tools!()[0] as ExecutableTool

describe('the speak tool', () => {
  it('stores the audio and returns its attachment id', async () => {
    const directory = makeDirectory()
    const bytes = new Uint8Array([1, 2, 3])
    const result = await speakTool(say(bytes), directory).execute({ text: 'good morning' })
    const [part] = result as { text: string, type: string }[]
    expect(part.type).toBe('text')
    expect(part.text).toMatch(/^attachment:[\da-f]{64}\.ogg$/)
    const id = part.text.slice('attachment:'.length)
    expect(new Uint8Array(readFileSync(join(directory, id)))).toEqual(bytes)
  })

  it('refuses text over the provider limit', async () => {
    const directory = makeDirectory()
    const text = 'x'.repeat(4097)
    const refused = speakTool(say(new Uint8Array()), directory, 4096).execute({ text })
    await expect(refused).rejects.toThrow('the text is 4097 characters, over the provider\'s limit of 4096')
  })

  it('leaves the length to a provider that gives no limit', async () => {
    const directory = makeDirectory()
    const bytes = new Uint8Array([1, 2, 3])
    const result = await speakTool(say(bytes), directory).execute({
      text: 'x'.repeat(4097),
    })
    expect(result).toHaveLength(1)
  })

  it('speaks with the voice the plugin was given', async () => {
    const directory = makeDirectory()
    const heard: string[] = []
    const speech: SpeechModel = async (options) => {
      heard.push(options.voice)
      return new Response(new Uint8Array([1]), {
        headers: { 'content-type': 'audio/ogg' },
      })
    }
    const speak = tts({ attachments: directory, speech, voice: 'nova' }).tools!()[0] as ExecutableTool
    await speak.execute({ text: 'good morning' })
    expect(heard).toEqual(['nova'])
  })

  it('says which backend failed', async () => {
    const directory = makeDirectory()
    const failing: SpeechModel = async () => {
      throw new Error('unavailable')
    }
    const refused = speakTool(failing, directory).execute({ text: 'hello' })
    await expect(refused).rejects.toThrow('unavailable')
  })
})
