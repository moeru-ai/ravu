import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

import { imageMimeType } from '@ravu/core'

export interface FileContent {
  data: Uint8Array
  mimeType: string
}

export const fileContent = (data: Uint8Array, name: string): FileContent => {
  const detected = imageMimeType(data)
  const mimeType = (detected ?? Bun.file(name).type ?? '').split(';')[0]
  if (mimeType === '')
    throw new TypeError(`${name} has no known MIME type`)
  return {
    data,
    mimeType,
  }
}

export const readFileContent = async (path: string): Promise<FileContent> =>
  fileContent(await readFile(path), basename(path))
