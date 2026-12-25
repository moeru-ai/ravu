import type { ImageModel } from '@xsai/image'
import type { ExecutableTool } from '@xsai/text'

import { Buffer } from 'node:buffer'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { attachmentFile } from '@ravu/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { image } from '../src'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

const directories: string[] = []

const makeDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-image-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  directories.splice(0).forEach(directory => rmSync(directory, { force: true, recursive: true }))
  vi.unstubAllGlobals()
})

const drawTool = (model: ImageModel, directory: string): ExecutableTool =>
  image({ attachments: directory, image: model }).tools!()[0] as ExecutableTool

describe('the draw tool', () => {
  it('stores the picture and returns its attachment id for send', async () => {
    const directory = makeDirectory()
    const bytes = new Uint8Array(Buffer.from(png, 'base64'))
    const model: ImageModel = async () => ({
      images: [
        new Blob([bytes], { type: 'image/png' }),
      ],
    })
    const result = await drawTool(model, directory).execute({ prompt: 'a red circle' })
    const [part] = result as { text: string, type: string }[]
    expect(part.type).toBe('text')
    expect(part.text).toMatch(/^attachment:[\da-f]{64}\.png$/)
    const path = attachmentFile(directory, part.text)
    expect(path).toBeDefined()
    expect(new Uint8Array(readFileSync(path!))).toEqual(bytes)
    expect(Bun.file(path!).type).toBe('image/png')
  })

  it('sends the prompt to the model', async () => {
    const directory = makeDirectory()
    const prompts: string[] = []
    const model: ImageModel = async (options) => {
      prompts.push(options.input)
      return {
        images: [
          new Blob([
            new Uint8Array([1]),
          ], { type: 'image/png' }),
        ],
      }
    }
    await drawTool(model, directory).execute({ prompt: 'a quiet cabin in a forest' })
    expect(prompts).toEqual(['a quiet cabin in a forest'])
  })

  it('says when the model draws nothing', async () => {
    const directory = makeDirectory()
    const empty: ImageModel = async () => ({ images: [] })
    await expect(drawTool(empty, directory).execute({ prompt: 'a red circle' }))
      .rejects
      .toThrow('Image model returned no images')
  })
})
