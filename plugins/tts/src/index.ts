import type { Plugin, PluginModule } from '@ravu/core'
import type { SpeechModel } from '@xsai/audio'

import { attachmentRef, attachmentsDirectory, createAttachmentStore } from '@ravu/core'
import { providerOptionsSchema, resolveApiKey, speechModel, speechPartOf } from '@ravu/providers'
import { generateSpeech } from '@xsai/audio'
import { tool } from '@xsai/text'
import { z } from 'zod'

const optionsSchema = providerOptionsSchema.extend({
  provider: z.string().default('edge'),
  voice: z.string().optional(),
})

const speakInputSchema = z.strictObject({
  text: z.string().min(1).describe('What to say.'),
})

const toOpus = async (audio: Blob): Promise<{ bytes: Uint8Array<ArrayBuffer>, mimeType: string }> => {
  const bytes = new Uint8Array(await audio.arrayBuffer())
  if (audio.type === 'audio/ogg')
    return { bytes, mimeType: audio.type }
  const convert = Bun.spawn([
    'ffmpeg',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    'pipe:0',
    '-c:a',
    'libopus',
    '-f',
    'ogg',
    'pipe:1',
  ], {
    stderr: 'pipe',
    stdin: 'pipe',
    stdout: 'pipe',
  })
  await convert.stdin.write(bytes)
  await convert.stdin.end()
  const converted = new Response(convert.stdout).arrayBuffer()
  const failure = new Response(convert.stderr).text()
  const [convertedAudio, error, exitCode] = await Promise.all([converted, failure, convert.exited])
  if (exitCode !== 0)
    throw new Error(`ffmpeg could not convert the audio: ${error.trim()}`)
  return {
    bytes: new Uint8Array(convertedAudio),
    mimeType: 'audio/ogg',
  }
}

interface TtsOptions {
  attachments: string
  limit?: number
  speech: SpeechModel
  voice?: string
}

export const tts = ({ attachments, limit, speech, voice }: TtsOptions): Plugin => {
  const store = createAttachmentStore(attachments)
  const speak = tool({
    description: 'Speak text as an audio attachment. Give its id to send as the whole bubble to make a voice message.',
    execute: async ({ text }) => {
      if (limit !== undefined && text.length > limit)
        throw new Error(`the text is ${text.length} characters, over the provider's limit of ${limit}`)
      const audio = await generateSpeech(speech, {
        input: text,
        providerOptions: {
          speech: { outputFormat: 'opus' },
        },
        voice: voice ?? '',
      })
      const { bytes, mimeType } = await toOpus(audio)
      const attachment = store.put(bytes, mimeType)
      return [
        {
          text: attachmentRef(attachment.id),
          type: 'text' as const,
        },
      ]
    },
    inputSchema: speakInputSchema,
    name: 'speak',
  })
  return {
    name: 'ravu/tts',
    tools: () => [speak],
  }
}

const ttsModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = optionsSchema.parse(options ?? {})
  const apiKey = resolveApiKey(parsed.provider, parsed.apiKey)
  const model = speechModel(parsed.provider, { ...parsed, apiKey })
  provide('@ravu/plugin-tts', {
    build: ({ dependsOn }) => tts({
      attachments: attachmentsDirectory(dependsOn.settings.home),
      limit: speechPartOf(parsed.provider).inputLimit,
      speech: model,
      voice: parsed.voice,
    }),
    dependsOn: {
      settings: keys.settings,
    },
  })
}

export default ttsModule
