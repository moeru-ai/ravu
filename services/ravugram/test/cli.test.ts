import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Client } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { stringify } from 'smol-toml'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  callTool,
  createFakeBotApi,
  makeDirectory,
  removeDirectory,
  resultText,
} from './helpers'

const entry = join(import.meta.dirname, '../src/cli.ts')

const waitForPort = async (child: ReturnType<typeof Bun.spawn>): Promise<number> => {
  const reader = (child.stderr as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + 10_000
  try {
    while (Date.now() < deadline) {
      const { done, value } = await reader.read()
      if (done)
        break
      text += decoder.decode(value, { stream: true })
      const match = /MCP HTTP listening at http:\/\/\S+:(\d+)\/mcp/.exec(text)
      if (match !== null)
        return Number.parseInt(match[1], 10)
    }
  }
  finally {
    reader.releaseLock()
  }
  throw new Error(`ravugram did not start its HTTP server:\n${text}`)
}

describe('ravugram CLI', () => {
  let dir: string
  let bot: ReturnType<typeof createFakeBotApi>
  let child: ReturnType<typeof Bun.spawn> | undefined

  beforeEach(() => {
    dir = makeDirectory()
    bot = createFakeBotApi()
    writeFileSync(join(dir, 'config.toml'), stringify({
      api_root: bot.apiRoot,
      owner_user_id: 1,
    }))
  })

  afterEach(async () => {
    child?.kill('SIGKILL')
    child = undefined
    await bot.stop()
    removeDirectory(dir)
  })

  const spawn = (args: string[]): ReturnType<typeof Bun.spawn> => {
    child = Bun.spawn(['bun', entry, ...args], {
      env: {
        ...getDefaultEnvironment(),
        RAVUGRAM_HOME: dir,
        TELEGRAM_BOT_TOKEN: 'test-token',
      },
      stderr: 'pipe',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    return child
  }

  it('prints the full skill for this version', async () => {
    const process = Bun.spawn(['bun', entry, 'skills', 'get'], { stdout: 'pipe' })
    expect(await process.exited).toBe(0)
    const text = await new Response(process.stdout).text()
    expect(text).toContain('Use `snapshot` first.')
    expect(text).toContain('Give `chat_id`')
    expect(text).not.toContain('discovery stub')
  })

  it('answers tools/list over HTTP', async () => {
    const process = spawn(['--http', '--port', '0'])
    const port = await waitForPort(process)
    const client = new Client({ name: 'ravugram-http-test', version: '0.0.0' }, {
      versionNegotiation: { mode: 'auto' },
    })
    const transport = new (await import('@modelcontextprotocol/client')).StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`))
    try {
      await client.connect(transport)
      expect(client.getProtocolEra()).toBe('modern')
      expect(client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/events']).toEqual({})
      const listed = await client.listTools()
      expect(listed.tools.map(tool => tool.name)).toContain('snapshot')
      expect(resultText(await callTool(client, 'snapshot'))).toBe('No chats.')
    }
    finally {
      await client.close()
    }
  })

  it('registers only the tools that neither send nor change settings under --read-only', async () => {
    const transport = new StdioClientTransport({
      args: [entry, '--stdio', '--read-only'],
      command: 'bun',
      env: {
        ...getDefaultEnvironment(),
        RAVUGRAM_HOME: dir,
        TELEGRAM_BOT_TOKEN: 'test-token',
      },
      stderr: 'pipe',
    })
    const client = new Client({ name: 'ravugram-read-only-test', version: '0.0.0' }, {
      versionNegotiation: { mode: 'auto' },
    })
    try {
      await client.connect(transport)
      expect(client.getProtocolEra()).toBe('modern')
      expect(client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/events']).toEqual({})
      const listed = await client.listTools()
      expect(listed.tools.map(tool => tool.name).sort((left, right) => left.localeCompare(right))).toEqual([
        'boundaries',
        'open',
        'scroll',
        'search',
        'snapshot',
        'stickers',
        'view',
      ])
    }
    finally {
      await client.close()
    }
  })

  it('checks the token with Telegram in doctor', async () => {
    const process = Bun.spawn(['bun', entry, 'doctor'], {
      env: {
        ...getDefaultEnvironment(),
        RAVUGRAM_HOME: dir,
        TELEGRAM_BOT_TOKEN: 'test-token',
      },
      stderr: 'pipe',
      stdout: 'pipe',
    })
    expect(await process.exited).toBe(0)
    expect(await new Response(process.stdout).text()).toContain('@ravu_test_bot')
  })

  it('configures a fresh install without asking when the flags give every answer', async () => {
    const fresh = makeDirectory()
    writeFileSync(join(fresh, 'config.toml'), stringify({ api_root: bot.apiRoot }))
    try {
      const process = Bun.spawn([
        'bun',
        entry,
        'setup',
        '--token',
        'test-token',
        '--owner-id',
        '1',
      ], {
        env: {
          ...getDefaultEnvironment(),
          RAVUGRAM_HOME: fresh,
        },
        stderr: 'pipe',
        stdout: 'pipe',
      })
      expect(await process.exited).toBe(0)
      expect(await new Response(process.stderr).text()).toBe('')
      expect(readFileSync(join(fresh, 'secrets.env'), 'utf8')).toContain('TELEGRAM_BOT_TOKEN=test-token')
      expect(Bun.TOML.parse(readFileSync(join(fresh, 'config.toml'), 'utf8'))).toMatchObject({ owner_user_id: 1 })
    }
    finally {
      removeDirectory(fresh)
    }
  })
})
