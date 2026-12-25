import type { Journal } from '@ravu/journal'
import type { LanguageModel, ToolResultPart } from '@xsai/text'

import type { Clock, Manifests } from '../../src'

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fromJsonSchema, McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, it, vi } from 'vitest'

import { ConnectorStore, signIn } from '../../src/mcp'
import { createFakeHost, say, scripted, stream, toolCall } from '../../src/testing'

const manualClock = () => {
  let now = 0
  let next = 0
  const timers = new Map<number, { at: number, callback: () => void }>()
  return {
    advance: async (ms: number): Promise<void> => {
      now += ms
      while (true) {
        const due = [
          ...timers.entries(),
        ]
          .filter(([, timer]) => timer.at <= now)
          .sort((left, right) => left[1].at - right[1].at)
        if (due.length === 0)
          return
        const [entry] = due
        timers.delete(entry[0])
        entry[1].callback()
        await Promise.resolve()
      }
    },
    clearTimeout: (handle: unknown): void => {
      timers.delete(handle as number)
    },
    now: (): number => now,
    setTimeout: (callback: () => void, delayMs: number): unknown => {
      const handle = next
      next += 1
      timers.set(handle, { at: now + delayMs, callback })
      return handle
    },
  } satisfies Clock & { advance: (ms: number) => Promise<void> }
}

const mcpResponse = async (request: Request, toolNames = ['echo']): Promise<Response> => {
  const server = new McpServer({ name: 'fake', version: '0.0.0' }, {
    capabilities: { tools: {} },
  })
  for (const name of toolNames) {
    server.registerTool(name, {
      inputSchema: fromJsonSchema<Record<string, never>>({
        properties: {},
        type: 'object',
      }),
    }, () => ({
      content: [
        { text: 'pong', type: 'text' },
      ],
    }))
  }
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  await server.connect(transport)
  return transport.handleRequest(request)
}

const startOAuthServer = () => {
  let accessToken = 'access-1'
  let challenge = ''
  let code = ''
  let redirect = ''
  let state = ''
  let lastAuthorization: string | undefined
  let refreshFails = false
  let origin = ''

  const protectedResourceMetadata = (serverOrigin: string): Response =>
    Response.json({
      authorization_servers: [serverOrigin],
      resource: `${serverOrigin}/mcp`,
    })

  const authorizationServerMetadata = (serverOrigin: string): Response =>
    Response.json({
      authorization_endpoint: `${serverOrigin}/authorize`,
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      issuer: serverOrigin,
      registration_endpoint: `${serverOrigin}/register`,
      response_types_supported: ['code'],
      token_endpoint: `${serverOrigin}/token`,
      token_endpoint_auth_methods_supported: ['none'],
    })

  const registration = async (request: Request): Promise<Response> => {
    const metadata = await request.json() as { redirect_uris?: string[] }
    return Response.json({
      client_id: 'client-1',
      grant_types: ['authorization_code', 'refresh_token'],
      redirect_uris: metadata.redirect_uris,
      token_endpoint_auth_method: 'none',
    })
  }

  const authorization = (url: URL): Response => {
    challenge = url.searchParams.get('code_challenge') ?? ''
    redirect = url.searchParams.get('redirect_uri') ?? ''
    state = url.searchParams.get('state') ?? ''
    code = 'code-1'
    const callback = new URL(redirect)
    callback.searchParams.set('code', code)
    callback.searchParams.set('state', state)
    return Response.redirect(callback, 302)
  }

  const token = async (request: Request): Promise<Response> => {
    const form = new URLSearchParams(await request.text())
    if (form.get('grant_type') === 'refresh_token') {
      if (refreshFails)
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      accessToken = 'access-2'
    }
    else {
      const verifier = form.get('code_verifier') ?? ''
      const expected = createHash('sha256').update(verifier).digest('base64url')
      if (form.get('code') !== code || expected !== challenge)
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
    }
    return Response.json({
      access_token: accessToken,
      expires_in: 3600,
      refresh_token: 'refresh-1',
      token_type: 'Bearer',
    })
  }

  const mcp = async (request: Request): Promise<Response> => {
    lastAuthorization = request.headers.get('authorization') ?? undefined
    if (lastAuthorization !== `Bearer ${accessToken}`) {
      return new Response(null, {
        headers: {
          'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
        },
        status: 401,
      })
    }
    return mcpResponse(request)
  }

  const server = Bun.serve({
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
        return protectedResourceMetadata(origin)
      if (url.pathname === '/.well-known/oauth-authorization-server')
        return authorizationServerMetadata(origin)
      if (url.pathname === '/register')
        return registration(request)
      if (url.pathname === '/authorize')
        return authorization(url)
      if (url.pathname === '/token')
        return token(request)
      if (url.pathname === '/mcp')
        return mcp(request)
      return new Response(null, { status: 404 })
    },
    port: 0,
  })
  origin = server.url.origin
  return {
    expireAccess: (): void => {
      accessToken = 'expired-access'
    },
    failRefresh: (): void => {
      refreshFails = true
    },
    lastAuthorization: (): string | undefined => lastAuthorization,
    server,
    url: `${server.url.origin}/mcp`,
  }
}

const startPlainServer = (port = 0, toolNames?: string[]) => {
  return Bun.serve({
    fetch: async request => mcpResponse(request, toolNames),
    port,
  })
}

const hostForWithDir = async (dir: string, clock: Clock, model: LanguageModel, manifests?: Manifests) => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = await createFakeHost({
    clock,
    decision: async () => {
      throw new Error('The mcp plugin has no decision model.')
    },
    journal,
    manifests,
    model,
    settings: {
      character: '',
      home: dir,
      timeZone: 'UTC',
    },
  })
  return { host, journal }
}

const hostFor = async (clock: Clock, model: LanguageModel, manifests?: Manifests) => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-mcp-connectors-'))
  const { host, journal } = await hostForWithDir(dir, clock, model, manifests)
  return { dir, host, journal }
}

const receive = async (host: Awaited<ReturnType<typeof hostFor>>['host'], text: string): Promise<void> => {
  await host.ravu.commit([
    {
      data: { capability: 'test', text },
      kind: 'event',
    },
  ])
  await host.idle()
}

const toolResults = async (journal: Journal): Promise<ToolResultPart[]> =>
  (await journal.query()).flatMap(entry => entry.kind === 'message' && typeof entry.data.content !== 'string'
    ? (entry.data.content as readonly { type: string }[]).filter((part): part is ToolResultPart => part.type === 'tool-result')
    : [])

const mcpCall = (name: string, callId: string) => () => stream({
  content: [
    toolCall(name, callId),
  ],
  role: 'assistant',
}, 'tool_calls')

const storePath = (dir: string): string => join(dir, 'plugins', 'mcp', 'connectors')

const signInTo = async (dir: string, name: string, url: string): Promise<void> => {
  let link = ''
  const signedIn = await signIn(new ConnectorStore(join(dir, 'plugins', 'mcp')), name, url, {
    ask: async () => {
      const authorize = await fetch(link, { redirect: 'manual' })
      return authorize.headers.get('location') ?? undefined
    },
    show: (value) => {
      link = value.href
    },
  })
  expect(signedIn).toBe(true)
}

it('sends a remote server\'s configured headers and skips a disabled one', async () => {
  const clock = manualClock()
  let authorization: string | undefined
  const server = Bun.serve({
    fetch: async (request) => {
      authorization = request.headers.get('authorization') ?? undefined
      return mcpResponse(request)
    },
    port: 0,
  })
  const { dir, host, journal } = await hostFor(clock, scripted(say('')).model, {
    disabled: {
      mcpServers: {
        Off: {
          enabled: false,
          url: 'http://127.0.0.1:1',
        },
      },
    },
    extra: {
      mcpServers: {
        Remote: {
          headers: { authorization: 'Bearer test' },
          url: server.url.origin,
        },
      },
    },
  })
  try {
    expect(authorization).toBe('Bearer test')
  }
  finally {
    await host.stop()
    await journal.close()
    await server.stop(true)
    rmSync(dir, { force: true, recursive: true })
  }
})

it('keeps the owner\'s sign-in for a configured server and reaches its tools', async () => {
  const oauth = startOAuthServer()
  const clock = manualClock()
  const script = scripted(
    mcpCall('Remote__echo', 'c1'),
    say('done'),
  )
  const dir = mkdtempSync(join(tmpdir(), 'ravu-mcp-connectors-'))
  try {
    await signInTo(dir, 'Remote', oauth.url)
    const { host, journal } = await hostForWithDir(dir, clock, script.model, {
      extra: {
        mcpServers: {
          Remote: { url: oauth.url },
        },
      },
    })
    try {
      const path = join(storePath(dir), 'Remote.json')
      expect(existsSync(path)).toBe(true)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      const saved = JSON.parse(readFileSync(path, 'utf8')) as {
        clientInformation?: { client_id?: string }
        tokens?: { access_token?: string }
      }
      expect(saved.clientInformation?.client_id).toBe('client-1')
      expect(saved.tokens?.access_token).toBe('access-1')

      await receive(host, 'use Remote')
      const result = (await toolResults(journal)).find(part => part.callId === 'c1')
      expect(result?.output).toBe('pong')
      expect(oauth.lastAuthorization()).toBe('Bearer access-1')
    }
    finally {
      await host.stop()
      await journal.close()
    }
  }
  finally {
    await oauth.server.stop(true)
    rmSync(dir, { force: true, recursive: true })
  }
})

it('retries a dropped server with back-off and records that it is available again', async () => {
  const clock = manualClock()
  const server = startPlainServer()
  const port = server.port
  let calls = 0
  const offered: string[][] = []
  const model: LanguageModel = async (request) => {
    offered.push((request.tools ?? []).map(tool => tool.name))
    const last = request.input.at(-1)
    const text = typeof last === 'string'
      ? last
      : typeof last?.content === 'string'
        ? last.content
        : ''
    if (text.includes('use Local')) {
      calls += 1
      return stream({
        content: [
          toolCall('Local__echo', `echo-${calls}`),
        ],
        role: 'assistant',
      }, 'tool_calls')
    }
    return stream({
      content: [
        { text: '', type: 'text' },
      ],
      role: 'assistant',
    }, 'stop')
  }
  const { dir, host, journal } = await hostFor(clock, model, {
    extra: {
      mcpServers: {
        Local: { url: server.url.origin },
      },
    },
  })
  try {
    await server.stop(true)
    await receive(host, 'use Local')
    const events = await journal.query({
      kinds: ['event'],
    })
    expect(events.some(entry => entry.kind === 'event' && entry.data.text === 'Local is unavailable.')).toBe(true)

    await clock.advance(1000)
    await receive(host, 'are you there')
    expect(offered.at(-1)).toContain('Local__echo')

    const restarted = startPlainServer(port)
    try {
      await vi.waitFor(async () => {
        await clock.advance(1000)
        const entries = await journal.query({
          kinds: ['event'],
        })
        expect(entries.some(entry => entry.kind === 'event' && entry.data.text === 'Local is available again.')).toBe(true)
      }, { timeout: 5000 })

      await receive(host, 'use Local again')
      const result = (await toolResults(journal)).filter(part => part.callId.startsWith('echo-')).at(-1)
      expect(result?.output).toBe('pong')
    }
    finally {
      await restarted.stop(true)
    }
  }
  finally {
    await host.stop()
    await journal.close()
    await server.stop(true)
    rmSync(dir, { force: true, recursive: true })
  }
})

it('starts when a server is down and connects once it comes up', async () => {
  const clock = manualClock()
  const reserved = startPlainServer()
  const port = reserved.port
  await reserved.stop(true)
  const { dir, host, journal } = await hostFor(clock, scripted(say('')).model, {
    extra: {
      mcpServers: {
        Late: { url: `http://127.0.0.1:${port}` },
      },
    },
  })
  const server = startPlainServer(port)
  try {
    const texts = async () => (await journal.query({
      kinds: ['event'],
    })).map(entry => entry.data.text)
    expect(await texts()).toContain('Late is unavailable.')

    await vi.waitFor(async () => {
      await clock.advance(1000)
      expect(await texts()).toContain('Late is available again.')
    }, { timeout: 5000 })
  }
  finally {
    await host.stop()
    await journal.close()
    await server.stop(true)
    rmSync(dir, { force: true, recursive: true })
  }
})

it('refuses to start with a server whose configuration is wrong', async () => {
  const clock = manualClock()
  const server = startPlainServer(0, ['a.b', 'a_b'])
  try {
    await expect(hostFor(clock, scripted(say('')).model, {
      extra: {
        mcpServers: {
          Twins: { url: server.url.origin },
        },
      },
    })).rejects.toThrow('collides')
    await expect(hostFor(clock, scripted(say('')).model, {
      extra: {
        mcpServers: {
          Typo: { url: 'not a url' },
        },
      },
    })).rejects.toThrow('is not a URL')
  }
  finally {
    await server.stop(true)
  }
})

it('records that a server needs a new login when its token refresh fails', async () => {
  const oauth = startOAuthServer()
  const clock = manualClock()
  const script = scripted(
    mcpCall('Remote__echo', 'c1'),
    say(''),
    say(''),
  )
  const dir = mkdtempSync(join(tmpdir(), 'ravu-mcp-connectors-'))
  try {
    await signInTo(dir, 'Remote', oauth.url)
    const { host, journal } = await hostForWithDir(dir, clock, script.model, {
      extra: {
        mcpServers: {
          Remote: { url: oauth.url },
        },
      },
    })
    try {
      oauth.expireAccess()
      oauth.failRefresh()
      await receive(host, 'use Remote')
      const result = (await toolResults(journal)).find(part => part.callId === 'c1')
      expect(result?.isError).toBe(true)
      const events = await journal.query({
        kinds: ['event'],
      })
      expect(events.some(entry => entry.kind === 'event' && entry.data.text === 'Remote is unavailable and needs a new login.')).toBe(true)
    }
    finally {
      await host.stop()
      await journal.close()
    }
  }
  finally {
    await oauth.server.stop(true)
    rmSync(dir, { force: true, recursive: true })
  }
})
