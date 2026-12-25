import type { Journal } from '@ravu/journal'
import type { UserMessageContent } from '@xsai/text'

import { Buffer } from 'node:buffer'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, it, vi } from 'vitest'

import { attachmentFile, attachmentRef, createAttachmentStore } from '../../src/attachments'
import { createLoop } from '../../src/loop/create-loop'
import { say, scripted } from '../../src/testing'
import { testAttachments } from '../fixtures/attachments'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
const pdf = '%PDF-1.4\n%%EOF\n'

const turns = async (journal: Journal, count: number): Promise<void> => {
  await vi.waitFor(async () => {
    const ended = (await journal.query({
      kinds: ['turn'],
    }))
    expect(ended.filter(entry => entry.data.phase === 'end')).toHaveLength(count)
  }, { timeout: 5_000 })
}

it('sends an image to the model as a data URL and passes any other attachment line through', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const attachments = testAttachments()
  const image = attachments.put(Buffer.from(png, 'base64'), 'image/png')
  const document = attachments.put(Buffer.from(pdf), 'application/pdf')
  const { inputs, model } = scripted(say('seen'))
  const loop = createLoop({
    attachments,
    journal,
    model,
  })
  await loop.start()

  const line = `[attachment ${document.id}: report.pdf, application/pdf, ${pdf.length}]`
  await loop.ravu.commit([
    {
      data: {
        content: [
          {
            data: attachmentRef(image.id),
            type: 'image',
          },
          { text: line, type: 'text' },
        ],
        role: 'user',
      },
      kind: 'message',
    },
    {
      data: { text: 'look' },
      kind: 'event',
    },
  ])
  await turns(journal, 1)

  const content = (inputs[0][0] as { content: readonly UserMessageContent[] }).content
  expect(content).toContainEqual({ data: `data:image/png;base64,${png}`, type: 'image' })
  expect(content).toContainEqual({ text: line, type: 'text' })
  await loop.stop()
  await journal.close()
})

it('puts an event\'s image attachment beside its text as an image part', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const attachments = testAttachments()
  const image = attachments.put(Buffer.from(png, 'base64'), 'image/png')
  const { inputs, model } = scripted(say('seen'))
  const loop = createLoop({
    attachments,
    journal,
    model,
  })
  await loop.start()

  await loop.ravu.commit([
    {
      data: {
        capability: 'test',
        content: [
          {
            data: attachmentRef(image.id),
            type: 'image',
          },
        ],
        text: 'a photo',
      },
      kind: 'event',
    },
  ])
  await turns(journal, 1)

  const content = (inputs[0][0] as { content: readonly UserMessageContent[] }).content
  expect(content[0]).toMatchObject({ type: 'text' })
  expect((content[0] as { text: string }).text).toMatch(/^<event source="test" time=".+">a photo<\/event>$/)
  expect(content[1]).toEqual({ data: `data:image/png;base64,${png}`, type: 'image' })
  await loop.stop()
  await journal.close()
})

it('shows a lost image as a line instead of failing the turn', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const lost = `${'0'.repeat(64)}.webp`
  const { inputs, model } = scripted(say('seen'))
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
  })
  await loop.start()

  await loop.ravu.commit([
    {
      data: {
        content: [
          {
            data: attachmentRef(lost),
            type: 'image',
          },
        ],
        role: 'user',
      },
      kind: 'message',
    },
    {
      data: { text: 'look' },
      kind: 'event',
    },
  ])
  await turns(journal, 1)

  const content = (inputs[0][0] as { content: readonly UserMessageContent[] }).content
  expect(content).toContainEqual({ text: `[the image ${lost} was lost]`, type: 'text' })
  await loop.stop()
  await journal.close()
})

it('finds an attachment in a directory written with a trailing slash', () => {
  const directory = join(tmpdir(), 'ravu-attachments')
  expect(attachmentFile(`${directory}/`, attachmentRef('a.png'))).toBe(join(directory, 'a.png'))
})

it('finds an attachment named by the file URL the MCP host writes in its place, and no other file', () => {
  const store = testAttachments()
  const { id } = store.put(Buffer.from(png, 'base64'), 'image/png')
  const directory = store.path(id).slice(0, -id.length - 1)

  expect(attachmentFile(directory, store.fileUrl(id))).toBe(store.path(id))
  expect(attachmentFile(directory, 'file:///etc/hostname')).toBeUndefined()
  expect(attachmentFile(directory, 'file://example.com/a.png')).toBeUndefined()
})

it('refuses an attachment id that names a path outside the store', () => {
  const store = testAttachments()

  expect(() => store.read('../secret.txt')).toThrow('is not an attachment id')
  expect(() => store.fileUrl(`${'a'.repeat(64)}/../../x.png`)).toThrow('is not an attachment id')
})

it('finds an attachment whose id was given without its extension, as models often drop it', () => {
  const store = testAttachments()
  const { id } = store.put(Buffer.from(png, 'base64'), 'image/png')
  const hash = id.slice(0, id.indexOf('.'))
  const directory = store.path(id).slice(0, -id.length - 1)

  expect(store.path(hash)).toBe(store.path(id))
  expect(attachmentFile(directory, attachmentRef(hash))).toBe(join(directory, id))
})

it('names an image by its bytes, and keeps video out of the image types', () => {
  const store = testAttachments()
  expect(store.put(Buffer.from(png, 'base64'), 'image/jpeg').id).toMatch(/\.png$/)
  expect(store.put(Buffer.from([0x1A, 0x45, 0xDF, 0xA3]), 'image/jpeg')).toMatchObject({ mimeType: 'application/octet-stream' })
  expect(store.put(Buffer.from('heic'), 'image/heic').mimeType).toBe('image/heic')
})

it('sends a stored image under the type its bytes show, whatever its name says', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-attachments-'))
  const id = `${'a'.repeat(64)}.jpg`
  writeFileSync(join(directory, id), Buffer.from(png, 'base64'))
  expect(createAttachmentStore(directory).dataUrl(id)).toMatch(/^data:image\/png;/)
})
