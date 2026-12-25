import type { RavuHome } from '../src/config'

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

import { fromJsonSchema, McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { ConnectorStore } from '@ravu/core/mcp'
import { afterEach, expect, it } from 'vitest'

import { readConfigFile, readConfigTable } from '../src/config'
import { addCommand, authCommand, logoutCommand, removeCommand } from '../src/mcp'
import { manifestsFor } from '../src/plugins'
import { writePid } from '../src/service'
import { executeRavu, makeHome, removeHome, writeConfig, writePlugin } from './helpers'

const ENTER = '\r'
const DOWN = '\x1B[B'
const CANCEL = '\x03'

const roots: string[] = []

const makeRavuHome = (): RavuHome => {
  const root = makeHome()
  roots.push(root)
  return {
    config: root,
    data: root,
    fromEnv: true,
  }
}

afterEach(() => {
  for (const root of roots.splice(0))
    removeHome(root)
})

const store = (home: RavuHome): ConnectorStore => new ConnectorStore(join(home.data, 'plugins', 'mcp'))

const mcpResponse = async (request: Request): Promise<Response> => {
  const server = new McpServer({ name: 'fake', version: '0.0.0' }, {
    capabilities: { tools: {} },
  })
  server.registerTool('echo', {
    inputSchema: fromJsonSchema<Record<string, never>>({
      properties: {},
      type: 'object',
    }),
  }, () => ({
    content: [
      { text: 'pong', type: 'text' },
    ],
  }))
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  await server.connect(transport)
  return transport.handleRequest(request)
}

const startOAuthServer = () => {
  const accessToken = 'access-1'
  let challenge = ''
  let code = ''
  let redirect = ''
  let state = ''
  let origin = ''
  const server = Bun.serve({
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return Response.json({
          authorization_servers: [origin],
          resource: `${origin}/mcp`,
        })
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({
          authorization_endpoint: `${origin}/authorize`,
          code_challenge_methods_supported: ['S256'],
          grant_types_supported: ['authorization_code'],
          issuer: origin,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ['code'],
          token_endpoint: `${origin}/token`,
          token_endpoint_auth_methods_supported: ['none'],
        })
      }
      if (url.pathname === '/register') {
        const metadata = await request.json() as { redirect_uris?: string[] }
        return Response.json({
          client_id: 'client-1',
          grant_types: ['authorization_code'],
          redirect_uris: metadata.redirect_uris,
          token_endpoint_auth_method: 'none',
        })
      }
      if (url.pathname === '/authorize') {
        challenge = url.searchParams.get('code_challenge') ?? ''
        redirect = url.searchParams.get('redirect_uri') ?? ''
        state = url.searchParams.get('state') ?? ''
        code = 'code-1'
        const callback = new URL(redirect)
        callback.searchParams.set('code', code)
        callback.searchParams.set('state', state)
        return Response.redirect(callback, 302)
      }
      if (url.pathname === '/token') {
        const form = new URLSearchParams(await request.text())
        const verifier = form.get('code_verifier') ?? ''
        const expected = createHash('sha256').update(verifier).digest('base64url')
        if (form.get('code') !== code || expected !== challenge)
          return Response.json({ error: 'invalid_grant' }, { status: 400 })
        return Response.json({
          access_token: accessToken,
          expires_in: 3600,
          refresh_token: 'refresh-1',
          token_type: 'Bearer',
        })
      }
      if (url.pathname === '/mcp') {
        if (request.headers.get('authorization') !== `Bearer ${accessToken}`) {
          return new Response(null, {
            headers: { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` },
            status: 401,
          })
        }
        return mcpResponse(request)
      }
      return new Response(null, { status: 404 })
    },
    port: 0,
  })
  origin = server.url.origin
  return {
    server,
    url: `${server.url.origin}/mcp`,
  }
}

interface Streams {
  chunks: string[]
  input: Readable
  output: Writable
}

const streams = (): Streams => {
  const chunks: string[] = []
  return {
    chunks,
    input: new Readable({
      read: () => {},
    }),
    output: new Writable({
      write: (chunk, _encoding, callback) => {
        chunks.push(String(chunk))
        callback()
      },
    }),
  }
}

const waitFor = async (read: () => string | undefined): Promise<string> => {
  for (let attempt = 0; attempt < 500; attempt++) {
    const found = read()
    if (found !== undefined)
      return found
    await Bun.sleep(10)
  }
  throw new Error('the command stopped before it said what the test needed')
}

it('writes a local server and a remote server through the config path', async () => {
  const home = makeRavuHome()
  writeConfig(home.config, {})

  await addCommand(home, 'mine', {
    command: ['npx', '-y', 'pkg'],
    env: ['TOKEN=7'],
  })
  await addCommand(home, 'theirs', {
    header: ['Authorization=Bearer key'],
    url: 'https://example.com/mcp',
  })

  expect(readConfigTable(join(home.config, 'config.toml')).mcp_servers).toEqual({
    mine: {
      args: ['-y', 'pkg'],
      command: 'npx',
      env: { TOKEN: '7' },
    },
    theirs: {
      headers: { Authorization: 'Bearer key' },
      url: 'https://example.com/mcp',
    },
  })
})

it('asks for the kind and the address or command when add gets no flags', async () => {
  const home = makeRavuHome()
  const waitForPrompt = async (chunks: string[], prompt: string): Promise<void> => {
    await waitFor(() => chunks.join('').includes(`◆  ${prompt}`)
      ? prompt
      : undefined)
  }

  const remote = streams()
  const addRemote = addCommand(home, 'remote', {
    terminal: { input: remote.input, output: remote.output },
  })
  await waitForPrompt(remote.chunks, 'Server kind')
  remote.input.push(ENTER)
  await waitForPrompt(remote.chunks, 'Server address')
  remote.input.push(`https://example.com/mcp${ENTER}`)
  await addRemote

  const local = streams()
  const addLocal = addCommand(home, 'local', {
    terminal: { input: local.input, output: local.output },
  })
  await waitForPrompt(local.chunks, 'Server kind')
  local.input.push(`${DOWN}${ENTER}`)
  await waitForPrompt(local.chunks, 'Command to run')
  local.input.push(`npx -y pkg${ENTER}`)
  await addLocal

  expect(readConfigTable(join(home.config, 'config.toml')).mcp_servers).toEqual({
    local: {
      args: ['-y', 'pkg'],
      command: 'npx',
    },
    remote: { url: 'https://example.com/mcp' },
  })
})

it('refuses a name that RAVU cannot use and a mixed target', async () => {
  const home = makeRavuHome()
  await expect(addCommand(home, 'bad__name', { url: 'https://example.com/mcp' })).rejects.toThrow('valid identifier')
  await expect(addCommand(home, 'both', {
    command: ['npx', 'pkg'],
    url: 'https://example.com/mcp',
  })).rejects.toThrow('not both')
  await expect(addCommand(home, 'remote', {
    env: ['TOKEN=7'],
    url: 'https://example.com/mcp',
  })).rejects.toThrow('--env works only with a local server')
  expect(existsSync(join(home.config, 'config.toml'))).toBe(false)
})

it('lists the owner\'s servers and the plugin\'s servers with where each comes from and whether it is signed in', async () => {
  const home = makeRavuHome()
  writeConfig(home.config, {
    mcpServers: {
      mine: { command: 'npx' },
      off: { enabled: false, url: 'https://off.example/mcp' },
      remote: { url: 'https://remote.example/mcp' },
    },
  })
  await writePlugin(home.config, 'theirs', {
    mcpServers: {
      mine: { command: 'npx' },
      plugin: { url: 'https://plugin.example/mcp' },
    },
  })
  const connectors = store(home)
  connectors.save('remote', {
    tokens: { access_token: 'access-1', token_type: 'Bearer' },
    url: 'https://remote.example/mcp',
  })

  const result = await executeRavu(home.config, ['mcp', 'list'])
  expect(result.code).toBe(0)
  expect(result.stdout.trim().split('\n')).toEqual([
    'feed\tplugin ravufeed\tconfigured',
    'mine\towner\tconfigured',
    'off\towner\tdisabled',
    'plugin\tplugin theirs\tconfigured',
    'remote\towner\tsigned in',
    'telegram\tplugin telegram\tconfigured',
  ])
})

it('says when she is running, so a sign-in takes effect after a restart', async () => {
  const home = makeRavuHome()
  writeConfig(home.config, {
    mcpServers: {
      mine: { command: 'npx' },
    },
  })
  writePid(home.data)

  const result = await executeRavu(home.config, ['mcp', 'list'])
  expect(result.stdout).toContain('She is running as process')
  expect(result.stdout).toContain('apply when she restarts')
})

it('removes the owner\'s table and its stored sign-in, and keeps a plugin\'s server', async () => {
  const home = makeRavuHome()
  writeConfig(home.config, {
    mcpServers: {
      mine: { command: 'npx' },
      other: { url: 'https://example.com/mcp' },
    },
  })
  await writePlugin(home.config, 'theirs', {
    mcpServers: {
      plugin: { url: 'https://plugin.example/mcp' },
    },
  })
  store(home).save('mine', {
    tokens: { access_token: 'access-1', token_type: 'Bearer' },
    url: 'https://example.com/mcp',
  })

  removeCommand(home, 'mine')
  expect(readConfigTable(join(home.config, 'config.toml')).mcp_servers).toEqual({
    other: { url: 'https://example.com/mcp' },
  })
  expect(store(home).read('mine')).toBeUndefined()

  removeCommand(home, 'other')
  expect(readConfigTable(join(home.config, 'config.toml')).mcp_servers).toBeUndefined()

  expect(() => removeCommand(home, 'plugin')).toThrow('Disable or remove that plugin instead')
  expect(() => removeCommand(home, 'unknown')).toThrow('Unknown MCP server')
})

it('signs in with the address the browser was sent from another machine, and signs out', async () => {
  const oauth = startOAuthServer()
  const home = makeRavuHome()
  try {
    writeConfig(home.config, {
      mcpServers: {
        Remote: { url: oauth.url },
      },
    })
    const { chunks, input, output } = streams()
    const running = authCommand(home, {
      terminal: { input, output },
    })
    const link = await waitFor(() => /https?:\/\/\S+/.exec(chunks.join(''))?.[0])
    const authorize = await fetch(link, { redirect: 'manual' })
    const callback = authorize.headers.get('location')
    expect(callback).toContain('code=code-1')
    input.push(`${callback}${ENTER}`)

    await running
    const saved = JSON.parse(readFileSync(join(home.data, 'plugins', 'mcp', 'connectors', 'Remote.json'), 'utf8')) as {
      tokens?: { access_token?: string }
    }
    expect(saved.tokens?.access_token).toBe('access-1')
    expect(readConfigTable(join(home.config, 'config.toml')).mcp_servers).toEqual({
      Remote: { url: oauth.url },
    })

    const listed = await executeRavu(home.config, ['mcp', 'list'])
    expect(listed.stdout).toContain('Remote\towner\tsigned in')

    logoutCommand(home, 'Remote')
    expect(store(home).read('Remote')).toBeUndefined()
    expect(() => logoutCommand(home, 'Remote')).toThrow('has no stored sign-in')
  }
  finally {
    await oauth.server.stop(true)
  }
})

it('completes the sign-in from the listener when the browser is on this machine', async () => {
  const oauth = startOAuthServer()
  const home = makeRavuHome()
  try {
    writeConfig(home.config, {
      mcpServers: {
        Remote: { url: oauth.url },
      },
    })
    const { chunks, input, output } = streams()
    const running = authCommand(home, {
      terminal: { input, output },
    })
    const link = await waitFor(() => /https?:\/\/\S+/.exec(chunks.join(''))?.[0])
    const landed = await fetch(link)
    expect(await landed.text()).toContain('close this window')

    await running
    expect(store(home).read('Remote')?.tokens?.access_token).toBe('access-1')
    input.push(null)
  }
  finally {
    await oauth.server.stop(true)
  }
})

it('writes nothing when the sign-in is cancelled', async () => {
  const oauth = startOAuthServer()
  const home = makeRavuHome()
  try {
    writeConfig(home.config, {
      mcpServers: {
        Remote: { url: oauth.url },
      },
    })
    const { chunks, input, output } = streams()
    const running = authCommand(home, {
      terminal: { input, output },
    })
    await waitFor(() => /https?:\/\/\S+/.exec(chunks.join(''))?.[0])
    input.push(CANCEL)

    await expect(running).rejects.toThrow('Cancelled')
    expect(store(home).read('Remote')).toBeUndefined()
  }
  finally {
    await oauth.server.stop(true)
  }
})

it('gives a remote config server to RAVU as an address and headers, not as a local command', () => {
  const home = makeRavuHome()
  writeConfig(home.config, {
    mcpServers: {
      local: {
        args: ['-y'],
        command: 'npx',
      },
      off: { enabled: false, url: 'https://off.example/mcp' },
      remote: {
        headers: { authorization: 'Bearer key' },
        url: 'https://example.com/mcp',
      },
    },
  })
  const config = readConfigFile(join(home.config, 'config.toml'))

  expect(manifestsFor([], config.mcpServers, { args: [], command: '/ravu' }).mcp?.mcpServers).toEqual({
    local: {
      args: ['-y'],
      command: 'npx',
      env: {},
    },
    off: { enabled: false, url: 'https://off.example/mcp' },
    remote: {
      headers: { authorization: 'Bearer key' },
      url: 'https://example.com/mcp',
    },
  })
})

it('picks the one server that needs a sign-in when auth gets no name', async () => {
  const oauth = startOAuthServer()
  const home = makeRavuHome()
  try {
    writeConfig(home.config, {
      mcpServers: {
        Other: { url: 'https://other.example/mcp' },
        Remote: { url: oauth.url },
      },
    })
    store(home).save('Other', {
      tokens: { access_token: 'access-2', token_type: 'Bearer' },
      url: 'https://other.example/mcp',
    })
    const { chunks, input, output } = streams()
    const running = authCommand(home, {
      terminal: { input, output },
    })
    const link = await waitFor(() => /https?:\/\/\S+/.exec(chunks.join(''))?.[0])
    const authorize = await fetch(link, { redirect: 'manual' })
    input.push(`${authorize.headers.get('location')}${ENTER}`)

    await running
    expect(store(home).read('Remote')?.tokens?.access_token).toBe('access-1')
    expect(store(home).read('Other')?.tokens?.access_token).toBe('access-2')
  }
  finally {
    await oauth.server.stop(true)
  }
})
