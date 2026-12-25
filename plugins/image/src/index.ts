import type { Plugin, PluginModule } from '@ravu/core'
import type { ImageModel } from '@xsai/image'

import { attachmentRef, attachmentsDirectory, createAttachmentStore } from '@ravu/core'
import { imageModel, providerOptionsSchema, resolveApiKey } from '@ravu/providers'
import { generateImage } from '@xsai/image'
import { tool } from '@xsai/text'
import { z } from 'zod'

const optionsSchema = providerOptionsSchema.extend({
  provider: z.string().default('openai'),
})

const drawInputSchema = z.strictObject({
  prompt: z.string().min(1).describe('What the picture shows.'),
})

interface ImagePluginOptions {
  attachments: string
  image: ImageModel
}

export const image = ({ attachments, image }: ImagePluginOptions): Plugin => {
  const store = createAttachmentStore(attachments)
  const draw = tool({
    description: 'Draw a picture and store it as an image attachment. Give its id to send as the whole bubble.',
    execute: async ({ prompt }) => {
      const { image: picture } = await generateImage(image, { input: prompt })
      const attachment = store.put(new Uint8Array(await picture.arrayBuffer()), picture.type)
      return [
        {
          text: attachmentRef(attachment.id),
          type: 'text' as const,
        },
      ]
    },
    inputSchema: drawInputSchema,
    name: 'draw',
  })
  return {
    name: 'ravu/image',
    tools: () => [draw],
  }
}

const imageModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = optionsSchema.parse(options ?? {})
  const apiKey = resolveApiKey(parsed.provider, parsed.apiKey)
  const model = imageModel(parsed.provider, { ...parsed, apiKey })
  provide('@ravu/plugin-image', {
    build: ({ dependsOn }) => image({
      attachments: attachmentsDirectory(dependsOn.settings.home),
      image: model,
    }),
    dependsOn: {
      settings: keys.settings,
    },
  })
}

export default imageModule
