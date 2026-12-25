import type { AdapterPostableMessage } from 'chat'

import type { Messaging } from '../src/messaging'

import { Buffer } from 'node:buffer'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { McpServer } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { openDatabase } from '../src/database'
import { createInbox } from '../src/inbox'
import { registerTools } from '../src/tools'
import { makeDirectory, removeDirectory } from './helpers'

const SCENE = 'discord:@me:dm-1'

let dir: string

const startServer = async (messaging: Messaging): Promise<Client> => {
  const server = new McpServer({ name: 'ravuchat', version: '0.0.0' }, {
    capabilities: { tools: {} },
  })
  registerTools(server, {
    access: {},
    config: {
      sendPacingCapMs: 8000,
      sendPacingMsPerChar: 0,
      sendTypingIntervalMs: 4000,
    },
    dataDirectory: dir,
    inbox: createInbox(openDatabase(':memory:'), {}),
    messaging,
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'ravuchat-test', version: '0.0.0' })
  await client.connect(clientTransport)
  return client
}

const recorded = () => {
  const posted: AdapterPostableMessage[] = []
  const messaging: Messaging = {
    edit: async () => {},
    history: async () => ({ entries: [] }),
    openDM: async () => SCENE,
    post: async (_scene, message) => {
      posted.push(message)
      return 'own-1'
    },
    react: async () => {},
    removeReaction: async () => {},
    startTyping: async () => {},
    unsend: async () => {},
  }
  return { messaging, posted }
}

beforeEach(() => {
  dir = makeDirectory()
  mkdirSync(join(dir, 'attachments'), { recursive: true })
})

afterEach(() => {
  removeDirectory(dir)
})

it('sends an attachment as a file with the message', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  writeFileSync(join(dir, 'attachments', 'abc.png'), bytes)
  const { messaging, posted } = recorded()
  const client = await startServer(messaging)

  const result = await client.callTool({
    arguments: { scene: SCENE, text: 'attachment:abc.png' },
    name: 'send',
  })

  expect(result.isError).toBeFalsy()
  expect(posted[0]).toMatchObject({
    files: [
      { filename: 'abc.png', mimeType: 'image/png' },
    ],
    markdown: '',
  })
  expect(new Uint8Array((posted[0] as { files: { data: ArrayBuffer }[] }).files[0].data)).toEqual(bytes)
  await client.close()
})

it('refuses an attachment outside the attachments directory', async () => {
  const { messaging, posted } = recorded()
  const client = await startServer(messaging)

  const result = await client.callTool({
    arguments: { scene: SCENE, text: 'attachment:../secrets.env' },
    name: 'send',
  })

  expect(posted).toHaveLength(0)
  expect(result.isError).toBe(true)
  await client.close()
})

it('sends the attachment a file URL from Core names', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  writeFileSync(join(dir, 'attachments', 'abc.png'), bytes)
  const { messaging, posted } = recorded()
  const client = await startServer(messaging)

  const result = await client.callTool({
    arguments: { scene: SCENE, text: pathToFileURL(join(dir, 'attachments', 'abc.png')).href },
    name: 'send',
  })

  expect(result.isError).toBeFalsy()
  expect(posted[0]).toMatchObject({
    files: [
      { filename: 'abc.png', mimeType: 'image/png' },
    ],
    markdown: '',
  })
  expect(new Uint8Array((posted[0] as { files: { data: ArrayBuffer }[] }).files[0].data)).toEqual(bytes)
  await client.close()
})

it('sends the attachment a data URL from Core names', async () => {
  const bytes = Buffer.from('a data block')
  const { messaging, posted } = recorded()
  const client = await startServer(messaging)

  const result = await client.callTool({
    arguments: { scene: SCENE, text: `data:application/pdf;base64,${bytes.toString('base64')}` },
    name: 'send',
  })

  expect(result.isError).toBeFalsy()
  expect(posted[0]).toMatchObject({
    files: [
      { filename: 'attachment.pdf', mimeType: 'application/pdf' },
    ],
    markdown: '',
  })
  expect(Buffer.from((posted[0] as { files: { data: Buffer }[] }).files[0].data)).toEqual(bytes)
  await client.close()
})

it('refuses a file URL outside the attachments directory', async () => {
  const { messaging, posted } = recorded()
  const client = await startServer(messaging)

  const result = await client.callTool({
    arguments: { scene: SCENE, text: pathToFileURL(join(dir, 'secrets.env')).href },
    name: 'send',
  })

  expect(posted).toHaveLength(0)
  expect(result.isError).toBe(true)
  await client.close()
})

it('sends each text of a list as its own message, in order', async () => {
  const { messaging, posted } = recorded()
  const client = await startServer(messaging)

  const result = await client.callTool({
    arguments: {
      scene: SCENE,
      text: ['Okay, go ahead', 'ping me when you are done'],
    },
    name: 'send',
  })

  expect(result.isError).toBeFalsy()
  expect(posted).toEqual([
    { markdown: 'Okay, go ahead' },
    { markdown: 'ping me when you are done' },
  ])
  await client.close()
})
