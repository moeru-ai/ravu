import type { SpeechModel } from '@xsai/audio'

import { MsEdgeTTS } from 'msedge-tts'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { edgeSpeechModel, findProvider, speechModel } from '../src'

interface Received {
  messages: string[]
  url?: URL
}

const originalURL = (MsEdgeTTS as unknown as { WSS_URL: string }).WSS_URL
const servers: ReturnType<typeof Bun.serve>[] = []

afterEach(async () => {
  ;(MsEdgeTTS as unknown as { WSS_URL: string }).WSS_URL = originalURL
  await Promise.all(servers.splice(0).map(async server => server.stop(true)))
})

const startEdge = (audio: Uint8Array): Received => {
  const received: Received = { messages: [] }
  const server = Bun.serve({
    fetch: (request, server) => {
      received.url = new URL(request.url)
      if (server.upgrade(request))
        return
      return new Response(null, { status: 400 })
    },
    port: 0,
    websocket: {
      message: (socket, message) => {
        const text = typeof message === 'string'
          ? message
          : new TextDecoder().decode(message)
        received.messages.push(text)
        if (!text.includes('Path:ssml'))
          return
        const requestId = /X-RequestId:(\S+)/.exec(text)?.[1]
        if (requestId === undefined)
          return
        const header = new TextEncoder().encode(`X-RequestId:${requestId}\r\nContent-Type:application/octet-stream\r\nPath:audio\r\n`)
        const frame = new Uint8Array(2 + header.length + audio.length)
        new DataView(frame.buffer).setUint16(0, header.length)
        frame.set(header, 2)
        frame.set(audio, 2 + header.length)
        socket.sendBinary(frame)
        socket.send(`X-RequestId:${requestId}\r\nContent-Type:application/json; charset=utf-8\r\nPath:turn.end\r\n\r\n{}`)
      },
    },
  })
  servers.push(server)
  ;(MsEdgeTTS as unknown as { WSS_URL: string }).WSS_URL = `ws://127.0.0.1:${server.port}/edge/v1`
  return received
}

const say = async (speech: SpeechModel, text: string): Promise<Uint8Array> =>
  new Uint8Array(await (await speech({ input: text, voice: '' })).arrayBuffer())

describe('the Edge speech model', () => {
  it('speaks in WebM Opus with the plain default voice', async () => {
    const audio = new Uint8Array([1, 2, 3, 4])
    const received = startEdge(audio)
    const spoken = await say(speechModel('edge', {}), 'good morning')
    expect(spoken).toEqual(audio)
    expect(received.url?.searchParams.get('TrustedClientToken')).toBe('6A5AA1D4EAFF4E9FB37E23D68491D6F4')
    expect(received.url?.searchParams.get('Sec-MS-GEC')).toMatch(/^[\dA-F]+(?:-[\dA-F]+)?$/)
    const config = received.messages.find(message => message.includes('Path:speech.config'))
    expect(config).toContain('webm-24khz-16bit-mono-opus')
    const ssml = received.messages.find(message => message.includes('Path:ssml'))
    expect(ssml).toContain('<voice name="en-US-AvaMultilingualNeural">')
    expect(ssml).toContain('xml:lang="en-US"')
    expect(ssml).toContain('good morning')
  })

  it('uses the voice the owner names', async () => {
    const received = startEdge(new Uint8Array([1]))
    await say(edgeSpeechModel({ voice: 'ja-JP-NanamiNeural' }), 'こんにちは')
    const ssml = received.messages.find(message => message.includes('Path:ssml'))
    expect(ssml).toContain('<voice name="ja-JP-NanamiNeural">')
    expect(ssml).toContain('xml:lang="ja-JP"')
  })

  it('closes the socket when the signal aborts during the handshake', async () => {
    let reached = false
    const server = Bun.serve({
      fetch: async () => {
        reached = true
        return new Promise<Response>(() => {})
      },
      port: 0,
    })
    servers.push(server)
    ;(MsEdgeTTS as unknown as { WSS_URL: string }).WSS_URL = `ws://127.0.0.1:${server.port}/edge/v1`
    const controller = new AbortController()
    const spoken = edgeSpeechModel()({
      input: 'good morning',
      signal: controller.signal,
      voice: '',
    })
    await vi.waitFor(() => expect(reached).toBe(true))
    controller.abort()
    await expect(spoken).rejects.toThrow()
  })

  it('lists Edge as a speech-only provider', () => {
    expect(findProvider('edge')).toEqual({ name: 'edge', tts: true })
  })
})
