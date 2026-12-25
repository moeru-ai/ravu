import type { SpeechModel } from '@xsai/audio'

import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'

const DEFAULT_VOICE = 'en-US-AvaMultilingualNeural'

interface EdgeSpeechOptions {
  voice?: string
}

export const edgeSpeechModel = ({ voice = DEFAULT_VOICE }: EdgeSpeechOptions = {}): SpeechModel => async (options) => {
  options.signal?.throwIfAborted()
  const tts = new MsEdgeTTS()
  const close = (): void => tts.close()
  options.signal?.addEventListener('abort', close, { once: true })
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.WEBM_24KHZ_16BIT_MONO_OPUS)
    const chunks: Uint8Array<ArrayBuffer>[] = []
    for await (const chunk of tts.toStream(options.input).audioStream) {
      options.signal?.throwIfAborted()
      chunks.push(Uint8Array.from(chunk as Uint8Array))
    }
    return new Response(new Blob(chunks), {
      headers: { 'content-type': 'audio/webm' },
    })
  }
  finally {
    options.signal?.removeEventListener('abort', close)
    tts.close()
  }
}
