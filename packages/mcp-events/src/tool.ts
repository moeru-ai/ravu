import type { AudioContent, CallToolResult, EmbeddedResource, ImageContent } from '@modelcontextprotocol/server'

import { Buffer } from 'node:buffer'

export const textResult = (text: string): CallToolResult => ({
  content: [
    { text, type: 'text' },
  ],
})

export const errorResult = (text: string): CallToolResult => ({
  content: [
    { text, type: 'text' },
  ],
  isError: true,
})

export const escapeText = (text: string): string => text.replaceAll(/\r\n|[\r\n\u2028\u2029]/g, '\\n')

export const contentBlock = (bytes: Uint8Array, mimeType: string, name: string): AudioContent | EmbeddedResource | ImageContent => {
  const data = Buffer.from(bytes).toString('base64')
  if (mimeType.startsWith('image/'))
    return { data, mimeType, type: 'image' }
  if (mimeType.startsWith('audio/'))
    return { data, mimeType, type: 'audio' }
  return {
    resource: {
      blob: data,
      mimeType,
      uri: `file:///${name}`,
    },
    type: 'resource',
  }
}
