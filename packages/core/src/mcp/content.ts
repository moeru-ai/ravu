import type { ContentBlock, ReadResourceResult } from '@modelcontextprotocol/client'
import type { TranscriptionModel } from '@xsai/audio'
import type { ToolResultPartContent } from '@xsai/text'

import type { Attachment, AttachmentStore } from '../attachments'

import { Buffer } from 'node:buffer'

import { isSpecType } from '@modelcontextprotocol/client'
import { errorMessageFrom } from '@moeru/std/error'
import { generateTranscription } from '@xsai/audio'
import { z } from 'zod'

import { attachmentRef, imageMimeTypes } from '../attachments'

export interface ContentContext {
  attachments: AttachmentStore
  readResource: (uri: string) => Promise<ReadResourceResult>
  transcription?: TranscriptionModel
}

const nameOf = (uri: string): string => {
  const name = uri.split('/').at(-1)
  return name === undefined || name === ''
    ? uri
    : name
}

const line = (attachment: Attachment, name: string): string =>
  `[attachment ${attachment.id}: ${name}, ${attachment.mimeType}, ${attachment.size}]`

const stored = (ctx: ContentContext, data: string, mimeType: string, name: string): ToolResultPartContent[] => {
  const attachment = ctx.attachments.put(Buffer.from(data, 'base64'), mimeType)
  return imageMimeTypes.has(attachment.mimeType)
    ? [
        {
          text: attachmentRef(attachment.id),
          type: 'text',
        },
        {
          data: attachmentRef(attachment.id),
          type: 'image',
        },
      ]
    : [
        {
          text: line(attachment, name),
          type: 'text',
        },
      ]
}

const resourceContents = (ctx: ContentContext, content: ReadResourceResult['contents'][number]): ToolResultPartContent[] =>
  'text' in content
    ? [
        { text: content.text, type: 'text' },
      ]
    : stored(ctx, content.blob, content.mimeType ?? 'application/octet-stream', nameOf(content.uri))

export const resourceParts = (ctx: ContentContext, contents: ReadResourceResult['contents']): ToolResultPartContent[] =>
  contents.flatMap(content => resourceContents(ctx, content))

const voiceLine = async (ctx: ContentContext, block: Extract<ContentBlock, { type: 'audio' }>): Promise<string> => {
  if (ctx.transcription === undefined)
    return '[non-text message]'
  try {
    const data = Buffer.from(block.data, 'base64')
    const audio = new Blob([data], { type: block.mimeType })
    const result = await generateTranscription(ctx.transcription, {
      audio,
      fileName: `audio.${block.mimeType.split('/').at(-1) ?? 'bin'}`,
    })
    const duration = result.durationInSeconds
    const mark = duration === undefined
      ? '[voice]'
      : `[voice ${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')}]`
    return `${mark} ${result.text.trim()}`
  }
  catch (error) {
    console.warn('[ravu/mcp] transcription failed:', errorMessageFrom(error) ?? String(error))
    return '[non-text message]'
  }
}

const blockParts = async (ctx: ContentContext, block: ContentBlock): Promise<ToolResultPartContent[]> => {
  switch (block.type) {
    case 'audio':
    case 'image':
      return stored(ctx, block.data, block.mimeType, block.type)
    case 'resource':
      return resourceContents(ctx, block.resource)
    case 'resource_link':
      return resourceParts(ctx, (await ctx.readResource(block.uri)).contents)
    case 'text':
      return [
        { text: block.text, type: 'text' },
      ]
    default:
      return []
  }
}

export const contentParts = async (ctx: ContentContext, blocks: readonly ContentBlock[]): Promise<ToolResultPartContent[]> =>
  (await Promise.all(blocks.map(async block => blockParts(ctx, block)))).flat()

const eventDataSchema = z.looseObject({
  content: z.array(z.unknown()),
})

export const contentInEvent = async (ctx: ContentContext, data: unknown): Promise<{ content?: ToolResultPartContent[], data: unknown }> => {
  const parsed = eventDataSchema.safeParse(data)
  if (!parsed.success)
    return { data }
  const { content, ...rest } = parsed.data
  const blocks = content.filter(block => isSpecType.ContentBlock(block))
  const audio = blocks.filter((block): block is Extract<ContentBlock, { type: 'audio' }> => block.type === 'audio')
  let text = typeof rest.text === 'string'
    ? rest.text.trim()
    : ''
  if (audio.length > 0) {
    const caption = text
    text = [
      (await Promise.all(audio.map(async block => voiceLine(ctx, block)))).join('\n'),
      caption,
    ].filter(part => part !== '').join(' ')
  }
  return {
    content: await contentParts(ctx, blocks.filter(block => block.type !== 'audio')),
    data: {
      ...rest,
      ...(audio.length > 0 && { text }),
    },
  }
}
