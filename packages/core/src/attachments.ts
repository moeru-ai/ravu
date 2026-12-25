import type { Message, ToolResultPartContent, UserMessageContent } from '@xsai/text'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export interface Attachment {
  id: string
  mimeType: string
  size: number
}

export interface AttachmentStore {
  dataUrl: (id: string) => string
  fileUrl: (id: string) => string
  path: (id: string) => string
  /** Deletes every stored attachment that no entry names any more. */
  prune: (referenced: ReadonlySet<string>) => void
  put: (data: Uint8Array, mimeType: string) => Attachment
  read: (id: string) => Uint8Array
}

const EXTENSIONS: Record<string, string> = {
  'application/json': 'json',
  'application/octet-stream': 'bin',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'text/plain': 'txt',
}

export const imageMimeTypes: ReadonlySet<string> = new Set([
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
])

const startsWith = (data: Uint8Array, prefix: readonly number[]): boolean =>
  prefix.every((byte, index) => data[index] === byte)

/** The image type the bytes themselves show, for the four types model providers accept. */
export const imageMimeType = (data: Uint8Array): string | undefined => {
  if (startsWith(data, [
    0x89,
    0x50,
    0x4E,
    0x47,
    0x0D,
    0x0A,
    0x1A,
    0x0A,
  ])) {
    return 'image/png'
  }
  if (startsWith(data, [0xFF, 0xD8, 0xFF]))
    return 'image/jpeg'
  if (startsWith(data, [0x47, 0x49, 0x46, 0x38]))
    return 'image/gif'
  if (startsWith(data, [0x52, 0x49, 0x46, 0x46]) && startsWith(data.subarray(8), [0x57, 0x45, 0x42, 0x50]))
    return 'image/webp'
  return undefined
}

const MIME_TYPES = Object.fromEntries(Object.entries(EXTENSIONS).map(([mimeType, extension]) => [extension, mimeType]))

const PREFIX = 'attachment:'

export const attachmentId = (value: string): string | undefined =>
  value.startsWith(PREFIX)
    ? value.slice(PREFIX.length)
    : undefined

export const attachmentRef = (id: string): string => `${PREFIX}${id}`

export const attachmentsDirectory = (home: string): string => join(home, 'attachments')

const HASH = /^[\da-f]{64}$/

const withExtension = (directory: string, id: string): string => {
  if (!HASH.test(id))
    return id
  const matches = (existsSync(directory)
    ? readdirSync(directory)
    : []).filter(name => name.startsWith(`${id}.`))
  return matches.length === 1
    ? matches[0]
    : id
}

/** The confined file a value names, as `attachment:<id>` or as the file URL the MCP host writes in its place, or `undefined` when it names no file in `directory`. */
export const attachmentFile = (directory: string, value: string): string | undefined => {
  if (value.startsWith('file://')) {
    const path = URL.canParse(value) && new URL(value).hostname === ''
      ? fileURLToPath(value)
      : undefined
    return path !== undefined && resolve(dirname(path)) === resolve(directory)
      ? path
      : undefined
  }
  const id = attachmentId(value)
  if (id === undefined)
    return undefined
  const path = join(directory, withExtension(directory, id))
  return resolve(dirname(path)) === resolve(directory)
    ? path
    : undefined
}

export const attachmentIds = (value: unknown): string[] => {
  if (typeof value === 'string') {
    const id = attachmentId(value)
    return id === undefined
      ? []
      : [id]
  }
  if (Array.isArray(value))
    return value.flatMap(item => attachmentIds(item))
  if (value !== null && typeof value === 'object')
    return Object.values(value).flatMap(item => attachmentIds(item))
  return []
}

const mimeTypeOf = (id: string): string => {
  const extension = id.slice(id.lastIndexOf('.') + 1)
  return MIME_TYPES[extension] ?? 'application/octet-stream'
}

const ID = /^[\da-f]{64}\.[\da-z]+$/

export const createAttachmentStore = (directory: string): AttachmentStore => {
  mkdirSync(directory, { recursive: true })
  const path = (id: string): string => {
    const named = withExtension(directory, id)
    if (!ID.test(named))
      throw new Error(`'${id}' is not an attachment id.`)
    return join(directory, named)
  }
  const read = (id: string): Uint8Array => readFileSync(path(id))
  return {
    dataUrl: (id) => {
      const data = read(id)
      return `data:${imageMimeType(data) ?? mimeTypeOf(id)};base64,${Buffer.from(data).toString('base64')}`
    },
    fileUrl: id => pathToFileURL(path(id)).href,
    path,
    prune: (referenced) => {
      for (const name of readdirSync(directory)) {
        if (!referenced.has(name))
          rmSync(join(directory, name), { force: true })
      }
    },
    put: (data, mimeType) => {
      const declared = mimeType.split(';')[0].trim().toLowerCase()
      const type = imageMimeType(data) ?? (imageMimeTypes.has(declared)
        ? 'application/octet-stream'
        : declared)
      const id = `${createHash('sha256').update(data).digest('hex')}.${EXTENSIONS[type] ?? 'bin'}`
      const file = openSync(path(id), 'w')
      try {
        writeSync(file, data)
        fsyncSync(file)
      }
      finally {
        closeSync(file)
      }
      return { id, mimeType: type, size: data.length }
    },
    read,
  }
}

const resolvePart = (part: ToolResultPartContent | UserMessageContent, store: AttachmentStore): ToolResultPartContent | UserMessageContent => {
  if (part.type === 'image') {
    const id = typeof part.data === 'string'
      ? attachmentId(part.data)
      : undefined
    if (id === undefined)
      return part
    return existsSync(store.path(id))
      ? {
          ...part,
          data: store.dataUrl(id),
        }
      : { text: `[the image ${id} was lost]`, type: 'text' }
  }
  if (part.type === 'tool-result' && Array.isArray(part.output)) {
    return {
      ...part,
      output: part.output.map(inner => resolvePart(inner, store) as ToolResultPartContent),
    }
  }
  return part
}

export const resolveAttachments = (store: AttachmentStore, messages: readonly Message[]): Message[] =>
  messages.map(message => message.role === 'user' && typeof message.content !== 'string'
    ? {
        ...message,
        content: message.content.map(part => resolvePart(part, store)),
      }
    : message)
