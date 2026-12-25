import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Client } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { stringify } from 'smol-toml'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createFakeDiscord, makeDirectory, removeDirectory } from './helpers'

const entry = join(import.meta.dirname, '../src/cli.ts')

const writeConfig = (dir: string, platforms: Record<string, { allow_servers: string[], allow_users: string[] }>): void => {
  mkdirSync(join(dir, 'ravuchat'), { recursive: true })
  writeFileSync(join(dir, 'ravuchat', 'config.toml'), stringify({ platforms }))
}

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
  throw new Error(`ravuchat did not start its HTTP server:\n${text}`)
}

describe('ravuchat CLI', () => {
  let dir: string
  let child: ReturnType<typeof Bun.spawn> | undefined

  beforeEach(() => {
    dir = makeDirectory()
    writeConfig(dir, {})
  })

  afterEach(() => {
    child?.kill('SIGKILL')
    child = undefined
    removeDirectory(dir)
  })

  it('prints the full skill for this version', async () => {
    const process = Bun.spawn(['bun', entry, 'skills', 'get'], { stdout: 'pipe' })
    expect(await process.exited).toBe(0)
    const text = await new Response(process.stdout).text()
    expect(text).toContain('Discord, Slack and Matrix reach you only as a direct message')
    expect(text).not.toContain('discovery stub')
  })

  it('answers tools/list over HTTP', async () => {
    child = Bun.spawn(['bun', entry, '--http', '--port', '0'], {
      env: {
        ...getDefaultEnvironment(),
        RAVU_HOME: dir,
      },
      stderr: 'pipe',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    const port = await waitForPort(child)
    const client = new Client({ name: 'ravuchat-http-test', version: '0.0.0' }, {
      versionNegotiation: { mode: 'auto' },
    })
    const transport = new (await import('@modelcontextprotocol/client')).StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`))
    try {
      await client.connect(transport)
      expect(client.getProtocolEra()).toBe('modern')
      expect(client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/events']).toEqual({})
      const listed = await client.listTools()
      expect(listed.tools.map(tool => tool.name)).toContain('history')
    }
    finally {
      await client.close()
    }
  })

  it('registers only history under --read-only', async () => {
    const transport = new StdioClientTransport({
      args: [entry, '--stdio', '--read-only'],
      command: 'bun',
      env: {
        ...getDefaultEnvironment(),
        RAVU_HOME: dir,
      },
      stderr: 'pipe',
    })
    const client = new Client({ name: 'ravuchat-read-only-test', version: '0.0.0' }, {
      versionNegotiation: { mode: 'auto' },
    })
    try {
      await client.connect(transport)
      expect(client.getProtocolEra()).toBe('modern')
      expect(client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/events']).toEqual({})
      const listed = await client.listTools()
      expect(listed.tools.map(tool => tool.name)).toEqual(['history'])
    }
    finally {
      await client.close()
    }
  })

  it('checks the configured platform token in doctor', async () => {
    const discord = createFakeDiscord()
    try {
      writeConfig(dir, {
        discord: { allow_servers: [], allow_users: [] },
      })
      writeFileSync(join(dir, 'ravuchat', 'secrets.env'), 'DISCORD_APPLICATION_ID=app-1\nDISCORD_BOT_TOKEN=test-token\n', { mode: 0o600 })
      const process = Bun.spawn(['bun', entry, 'doctor'], {
        env: {
          ...getDefaultEnvironment(),
          DISCORD_API_URL: discord.url,
          RAVU_HOME: dir,
        },
        stderr: 'pipe',
        stdout: 'pipe',
      })
      expect(await process.exited).toBe(0)
      expect(await new Response(process.stdout).text()).toContain('discord:')
    }
    finally {
      await discord.stop()
    }
  })
})
