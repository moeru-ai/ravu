import type { Message } from 'grammy/types'

import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { Api } from 'grammy'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSpeech } from '../src/send'
import { createRavugramStore } from '../src/store'

const sent = {
  chat: { first_name: 'owner', id: 7, type: 'private' },
  date: 1_700_000_000,
  document: { file_id: 'document', file_unique_id: 'document' },
  message_id: 42,
  photo: [
    {
      file_id: 'photo',
      file_unique_id: 'photo',
      height: 1,
      width: 1,
    },
  ],
  text: 'hi',
  voice: { duration: 1, file_id: 'voice', file_unique_id: 'voice' },
} satisfies Message

const makeSpeech = (fileRoot: string | undefined, databasePath: string) => {
  const api = new Api('test-token')
  vi.spyOn(api, 'sendChatAction').mockResolvedValue(true)
  const sendDocument = vi.spyOn(api, 'sendDocument').mockResolvedValue(sent)
  vi.spyOn(api, 'sendMessage').mockResolvedValue(sent)
  const sendPhoto = vi.spyOn(api, 'sendPhoto').mockResolvedValue(sent)
  const sendVoice = vi.spyOn(api, 'sendVoice').mockResolvedValue(sent)
  const store = createRavugramStore({
    chatIdleCloseMs: 600_000,
    databasePath,
    ownerUserId: 1,
    quietWindowCapMs: 8000,
    quietWindowMs: 2000,
  })
  const speech = createSpeech({
    api,
    config: {
      sendPacingCapMs: 0,
      sendPacingMsPerChar: 0,
      sendTimeoutMs: 5000,
      sendTypingIntervalMs: 0,
    },
    fileRoot,
    store,
  })
  return {
    sendDocument,
    sendPhoto,
    sendVoice,
    speech,
  }
}

describe('file:// sends', () => {
  let root: string
  let inside: string
  let outside: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ravugram-send-file-'))
    inside = join(root, 'inside')
    outside = join(root, 'outside')
    mkdirSync(inside)
    mkdirSync(outside)
  })

  afterEach(() => {
    rmSync(root, { force: true, recursive: true })
  })

  it('refuses a file URL when no file root is set', async () => {
    const file = join(inside, 'notes.txt')
    writeFileSync(file, 'hello')
    const { sendDocument, sendPhoto, sendVoice, speech } = makeSpeech(undefined, join(root, 'state.db'))

    const result = await speech.send({ chatId: 7 }, [pathToFileURL(file).href], undefined, {})

    expect(result.failed).toBe(true)
    expect(result.stoppedBecause).toContain('cannot be sent')
    expect(sendDocument).not.toHaveBeenCalled()
    expect(sendPhoto).not.toHaveBeenCalled()
    expect(sendVoice).not.toHaveBeenCalled()
  })

  it('refuses a symlink inside the file root that points outside it', async () => {
    const target = join(outside, 'secret.txt')
    writeFileSync(target, 'secret')
    const link = join(inside, 'link.txt')
    symlinkSync(target, link)
    const { sendDocument, sendPhoto, sendVoice, speech } = makeSpeech(inside, join(root, 'state.db'))

    const result = await speech.send({ chatId: 7 }, [pathToFileURL(link).href], undefined, {})

    expect(result.failed).toBe(true)
    expect(result.stoppedBecause).toContain('cannot be sent')
    expect(sendDocument).not.toHaveBeenCalled()
    expect(sendPhoto).not.toHaveBeenCalled()
    expect(sendVoice).not.toHaveBeenCalled()
  })

  it('sends a file directly inside the file root', async () => {
    const file = join(inside, 'notes.txt')
    writeFileSync(file, 'hello')
    const { sendDocument, speech } = makeSpeech(inside, join(root, 'state.db'))

    const result = await speech.send({ chatId: 7 }, [pathToFileURL(file).href], undefined, {})

    expect(result).toMatchObject({
      failed: false,
      messageIds: [42],
    })
    expect(sendDocument).toHaveBeenCalledOnce()
  })

  it('sends an audio file inside the file root as a voice message', async () => {
    const file = join(inside, 'voice.ogg')
    writeFileSync(file, Buffer.from('OggS a voice in Ogg Opus'))
    const { sendVoice, speech } = makeSpeech(inside, join(root, 'state.db'))

    const result = await speech.send({ chatId: 7 }, [pathToFileURL(file).href], undefined, {})

    expect(result.failed).toBe(false)
    expect(sendVoice).toHaveBeenCalledOnce()
  })

  it('reports a file inside the file root over the size limit', async () => {
    const file = join(inside, 'huge.bin')
    writeFileSync(file, '')
    truncateSync(file, 100 * 1024 * 1024)
    const { sendDocument, speech } = makeSpeech(inside, join(root, 'state.db'))

    const result = await speech.send({ chatId: 7 }, [pathToFileURL(file).href], undefined, {})

    expect(result.failed).toBe(true)
    expect(result.stoppedBecause).toContain('over Telegram\'s limit of 50 MB')
    expect(sendDocument).not.toHaveBeenCalled()
  })
})
