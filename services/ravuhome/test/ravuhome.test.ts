import type { RavuhomeConfig } from '../src/config'

/* eslint-disable sonarjs/no-clear-text-protocols -- the fake Home Assistant is a local http address */
import process from 'node:process'

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client, fromJsonSchema, InMemoryTransport } from '@modelcontextprotocol/client'
import { parsePollResult } from '@ravu/mcp-events'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createRavuhomeClient } from '../src/client'
import { parseRavuhomeConfig, readRavuhomeConfig } from '../src/config'
import { createRavuhomeServer } from '../src/server'
import { check } from '../src/setup'
import { createRavuhomeStore } from '../src/store'
import { createHomeWatcher } from '../src/watcher'

const TOKEN = 'test-token'

interface FakeSocket {
  close: () => void
  send: (data: string) => unknown
}

interface ServiceCall {
  body: unknown
  domain: string
  service: string
}

const states = [
  {
    attributes: { friendly_name: 'Living Room' },
    entity_id: 'light.living_room',
    last_changed: '2026-01-01T00:00:00.000Z',
    state: 'on',
  },
  {
    attributes: {},
    entity_id: 'light.kitchen',
    last_changed: '2026-01-01T00:01:00.000Z',
    state: 'off',
  },
  {
    attributes: { friendly_name: 'Ignored Lamp' },
    entity_id: 'light.ignored',
    last_changed: '2026-01-01T00:02:00.000Z',
    state: 'off',
  },
  {
    attributes: { friendly_name: 'Temperature' },
    entity_id: 'sensor.temperature',
    last_changed: '2026-01-01T00:03:00.000Z',
    state: '21.5',
  },
]

const services = {
  hassio: {
    host_reboot: { description: 'Reboot the host' },
  },
  light: {
    turn_off: {},
    turn_on: { description: 'Turn a light on' },
  },
  shell_command: {
    run: { description: 'Run a shell command' },
  },
  switch: {
    toggle: { description: 'Toggle a switch' },
  },
}

const createFakeHomeAssistant = () => {
  const calls: ServiceCall[] = []
  const requests: string[] = []
  const sockets: FakeSocket[] = []
  let connections = 0
  let subscriptions = 0

  const recordCall = async (request: Request, pathname: string): Promise<Response> => {
    const parts = pathname.split('/').filter(part => part !== '')
    const body = await request.json().catch(() => ({})) as unknown
    calls.push({ body, domain: parts[2] ?? '', service: parts[3] ?? '' })
    return Response.json([
      { entity_id: 'light.living_room', state: 'on' },
    ])
  }

  const restResponse = async (request: Request, url: URL): Promise<Response> => {
    if (request.method === 'GET' && url.pathname === '/api/')
      return Response.json({ message: 'API running.', version: '2026.1.0' })
    if (request.method === 'GET' && url.pathname === '/api/states')
      return Response.json(states)
    if (request.method === 'GET' && url.pathname.startsWith('/api/states/')) {
      const found = states.find(state => state.entity_id === url.pathname.slice('/api/states/'.length))
      return found === undefined
        ? Response.json({ message: 'not found' }, { status: 404 })
        : Response.json(found)
    }
    if (request.method === 'GET' && url.pathname === '/api/services')
      return Response.json(services)
    if (request.method === 'POST' && url.pathname.startsWith('/api/services/'))
      return recordCall(request, url.pathname)
    return Response.json({ message: 'not found' }, { status: 404 })
  }

  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    fetch: async (request): Promise<Response | undefined> => {
      const url = new URL(request.url)
      requests.push(`${request.method} ${url.pathname}`)
      if (url.pathname === '/api/websocket') {
        return server.upgrade(request, { data: {} })
          ? undefined
          : new Response('expected websocket', { status: 426 })
      }
      if (request.headers.get('Authorization') !== `Bearer ${TOKEN}`)
        return Response.json({ message: 'unauthorized' }, { status: 401 })
      return restResponse(request, url)
    },
    hostname: '127.0.0.1',
    port: 0,
    websocket: {
      message: (socket, message) => {
        const parsed = JSON.parse(String(message)) as Record<string, unknown>
        if (parsed.type === 'auth') {
          socket.send(JSON.stringify(parsed.access_token === TOKEN
            ? { ha_version: '2026.1.0', type: 'auth_ok' }
            : { message: 'bad token', type: 'auth_invalid' }))
        }
        else if (parsed.type === 'subscribe_events') {
          subscriptions += 1
          socket.send(JSON.stringify({
            id: typeof parsed.id === 'number'
              ? parsed.id
              : 1,
            result: null,
            success: true,
            type: 'result',
          }))
        }
      },
      open: (socket) => {
        connections += 1
        sockets.push(socket)
        socket.send(JSON.stringify({ ha_version: '2026.1.0', type: 'auth_required' }))
      },
    },
  })

  const pushChange = (entityId: string, from: string, to: string, friendlyName?: string): void => {
    const frame = JSON.stringify({
      event: {
        data: {
          entity_id: entityId,
          new_state: {
            attributes: friendlyName === undefined
              ? {}
              : { friendly_name: friendlyName },
            entity_id: entityId,
            last_changed: new Date().toISOString(),
            state: to,
          },
          old_state: {
            attributes: friendlyName === undefined
              ? {}
              : { friendly_name: friendlyName },
            entity_id: entityId,
            last_changed: new Date(Date.now() - 1000).toISOString(),
            state: from,
          },
        },
        event_type: 'state_changed',
        origin: 'LOCAL',
        time_fired: new Date().toISOString(),
      },
      id: 2,
      type: 'event',
    })
    for (const socket of sockets)
      socket.send(frame)
  }

  return {
    calls,
    close: async (): Promise<void> => {
      for (const socket of sockets.splice(0))
        socket.close()
      await server.stop(true)
    },
    closeSockets: (): void => {
      for (const socket of sockets.splice(0))
        socket.close()
    },
    connections: (): number => connections,
    pushChange,
    requests,
    subscriptions: (): number => subscriptions,
    url: `http://127.0.0.1:${server.port}`,
  }
}

type FakeHomeAssistant = ReturnType<typeof createFakeHomeAssistant>

const fakes: FakeHomeAssistant[] = []
const stores: ReturnType<typeof createRavuhomeStore>[] = []
const directories: string[] = []
const savedEnv = {
  HASS_TOKEN: process.env.HASS_TOKEN,
  HASS_URL: process.env.HASS_URL,
  RAVU_CONFIG_HOME: process.env.RAVU_CONFIG_HOME,
  RAVU_HOME: process.env.RAVU_HOME,
}

const makeFake = (): FakeHomeAssistant => {
  const fake = createFakeHomeAssistant()
  fakes.push(fake)
  return fake
}

const makeStore = (): ReturnType<typeof createRavuhomeStore> => {
  const store = createRavuhomeStore(':memory:')
  stores.push(store)
  return store
}

const configOf = (fake: FakeHomeAssistant, overrides: Record<string, unknown> = {}): RavuhomeConfig =>
  parseRavuhomeConfig({ url: fake.url, ...overrides })

const clientOf = (fake: FakeHomeAssistant, token: string | undefined = TOKEN) =>
  createRavuhomeClient({ baseUrl: fake.url, token })

const textOf = (result: { content: { text?: string, type: string }[] }): string =>
  result.content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('\n')

const waitFor = async (condition: () => boolean): Promise<void> => {
  await vi.waitFor(() => {
    expect(condition()).toBe(true)
  }, { timeout: 5000 })
}

afterEach(async () => {
  await Promise.all(fakes.splice(0).map(async fake => fake.close()))
  for (const store of stores.splice(0))
    store.close()
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true })
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined)
      delete process.env[name]
    else
      process.env[name] = value
  }
})

describe('config', () => {
  it('applies defaults, strips the HASS_URL trailing slash, and prefers the config url', () => {
    expect(parseRavuhomeConfig({})).toEqual({
      cooldownMs: 30_000,
      ignoreEntities: [],
      readOnly: false,
      requestTimeoutMs: 15_000,
      url: 'http://homeassistant.local:8123',
      watchDomains: [],
      watchEntities: [],
    })
    expect(parseRavuhomeConfig({}, { HASS_URL: 'http://ha.example:8123/' }).url).toBe('http://ha.example:8123')
    expect(parseRavuhomeConfig({ cooldown_ms: 0, url: 'http://cfg.example/' }, { HASS_URL: 'http://env.example' })).toMatchObject({
      cooldownMs: 0,
      url: 'http://cfg.example',
    })
  })

  it('reads the config file and secrets, preferring secrets for the token', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ravuhome-test-'))
    directories.push(directory)
    process.env.RAVU_HOME = directory
    process.env.HASS_TOKEN = 'from-env'
    const configDirectory = join(directory, 'ravuhome')
    mkdirSync(configDirectory, { recursive: true })
    writeFileSync(join(configDirectory, 'config.toml'), 'url = "http://ha.local:8123/"\nwatch_domains = [ "light" ]\n')
    writeFileSync(join(configDirectory, 'secrets.env'), 'HASS_TOKEN=from-secrets\n', { mode: 0o600 })

    const file = readRavuhomeConfig()
    expect(file.token).toBe('from-secrets')
    expect(file.config.url).toBe('http://ha.local:8123')
    expect(file.config.watchDomains).toEqual(['light'])
    expect(file.databasePath).toBe(join(directory, 'ravuhome', 'ravuhome.db'))
    expect(file.directory).toBe(configDirectory)
  })
})

describe('rEST client', () => {
  it('filters and summarizes entities', async () => {
    const fake = makeFake()
    const client = clientOf(fake)

    const lights = await client.listEntities({ domain: 'light' })
    expect(lights.total).toBe(3)
    expect(lights.entities[0]).toEqual({
      entityId: 'light.living_room',
      friendlyName: 'Living Room',
      lastChanged: '2026-01-01T00:00:00.000Z',
      state: 'on',
    })
    expect(lights.entities[1]).not.toHaveProperty('friendlyName')

    const byQuery = await client.listEntities({ query: 'LIVING' })
    expect(byQuery).toMatchObject({ total: 1 })
    expect(byQuery.entities[0]?.entityId).toBe('light.living_room')

    const limited = await client.listEntities({ limit: 1 })
    expect(limited.total).toBe(4)
    expect(limited.entities).toHaveLength(1)
  })

  it('validates entity ids and reads a state', async () => {
    const fake = makeFake()
    const client = clientOf(fake)
    expect(await client.getState('light.living_room')).toMatchObject({ state: 'on' })
    await expect(client.getState('../config')).rejects.toThrow('not a valid entity id')
    await expect(client.getState('Light.Living_Room')).rejects.toThrow('not a valid entity id')
    expect(fake.requests.filter(request => request.includes('/api/states/..'))).toHaveLength(0)
  })

  it('hides blocked service domains and filters by domain', async () => {
    const fake = makeFake()
    const client = clientOf(fake)
    const all = await client.listServices()
    expect(all.map(entry => entry.domain)).toEqual(['light', 'switch'])
    expect(all[0]?.services).toContainEqual({ description: 'Turn a light on', name: 'turn_on' })
    expect(await client.listServices('switch')).toEqual([
      {
        domain: 'switch',
        services: [
          { description: 'Toggle a switch', name: 'toggle' },
        ],
      },
    ])
  })

  it('calls services and rejects blocked domains and invalid names', async () => {
    const fake = makeFake()
    const client = clientOf(fake)
    await client.callService('light', 'turn_on', { entity_id: 'light.living_room' })
    expect(fake.calls).toEqual([
      {
        body: { entity_id: 'light.living_room' },
        domain: 'light',
        service: 'turn_on',
      },
    ])
    await expect(client.callService('shell_command', 'run')).rejects.toThrow('blocked')
    await expect(client.callService('hassio', 'host_reboot')).rejects.toThrow('blocked')
    await expect(client.callService('../api/config', 'x')).rejects.toThrow('not a valid service domain')
    await expect(client.callService('light', '../config')).rejects.toThrow('not a valid service name')
    expect(fake.calls).toHaveLength(1)
  })
})

describe('watcher', () => {
  it('authenticates, subscribes, and emits only watched state changes', async () => {
    const fake = makeFake()
    const store = makeStore()
    const watcher = createHomeWatcher({
      backoffMs: [10],
      config: configOf(fake, {
        cooldown_ms: 0,
        ignore_entities: ['light.ignored'],
        watch_domains: ['light'],
      }),
      store,
      token: TOKEN,
    })
    watcher.start()
    try {
      await waitFor(() => fake.subscriptions() >= 1)
      fake.pushChange('light.living_room', 'off', 'on', 'Living Room')
      fake.pushChange('sensor.temperature', '20', '21.5', 'Temperature')
      fake.pushChange('light.living_room', 'on', 'on', 'Living Room')
      fake.pushChange('light.ignored', 'off', 'on', 'Ignored Lamp')
      fake.pushChange('light.kitchen', 'off', 'on')
      await waitFor(() => store.checkEvents(null).events.length >= 2)

      const events = store.checkEvents(null).events
      expect(events).toHaveLength(2)
      expect(events[0]).toMatchObject({
        _meta: { 'ravu/people': [], 'ravu/scene': 'home' },
        data: {
          entityId: 'light.living_room',
          friendlyName: 'Living Room',
          from: 'off',
          text: 'home light.living_room ("Living Room"): off -> on',
          to: 'on',
        },
        name: 'home',
      })
      expect(events[1]?.data).toMatchObject({
        entityId: 'light.kitchen',
        text: 'home light.kitchen: off -> on',
      })
    }
    finally {
      watcher.stop()
    }
  })

  it('applies the per-entity cooldown', async () => {
    const fake = makeFake()
    const store = makeStore()
    const watcher = createHomeWatcher({
      backoffMs: [10],
      config: configOf(fake, {
        cooldown_ms: 60_000,
        watch_entities: ['light.living_room', 'light.kitchen'],
      }),
      store,
      token: TOKEN,
    })
    watcher.start()
    try {
      await waitFor(() => fake.subscriptions() >= 1)
      fake.pushChange('light.living_room', 'off', 'on')
      fake.pushChange('light.living_room', 'on', 'off')
      fake.pushChange('light.kitchen', 'off', 'on')
      await waitFor(() => store.checkEvents(null).events.length >= 2)
      expect(store.checkEvents(null).events.map(event => (event.data as { entityId: string }).entityId))
        .toEqual(['light.living_room', 'light.kitchen'])
    }
    finally {
      watcher.stop()
    }
  })

  it('stays quiet and never connects when no watch list is configured', async () => {
    const fake = makeFake()
    const store = makeStore()
    const watcher = createHomeWatcher({
      config: configOf(fake),
      store,
      token: TOKEN,
    })
    watcher.start()
    try {
      await Bun.sleep(100)
      expect(watcher.watched).toBe(false)
      expect(fake.connections()).toBe(0)
      expect(store.checkEvents(null).events).toEqual([])
    }
    finally {
      watcher.stop()
    }
  })

  it('reconnects after the socket closes', async () => {
    const fake = makeFake()
    const store = makeStore()
    const watcher = createHomeWatcher({
      backoffMs: [10],
      config: configOf(fake, {
        cooldown_ms: 0,
        watch_domains: ['light'],
      }),
      store,
      token: TOKEN,
    })
    watcher.start()
    try {
      await waitFor(() => fake.subscriptions() >= 1)
      fake.pushChange('light.living_room', 'off', 'on')
      await waitFor(() => store.checkEvents(null).events.length >= 1)

      fake.closeSockets()
      await waitFor(() => fake.subscriptions() >= 2)
      fake.pushChange('light.living_room', 'on', 'off')
      await waitFor(() => store.checkEvents(null).events.length >= 2)
      expect(store.checkEvents(null).events).toHaveLength(2)
    }
    finally {
      watcher.stop()
    }
  })
})

describe('mCP server', () => {
  const connect = async (server: ReturnType<typeof createRavuhomeServer>) => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'ravuhome-test', version: '0.0.0' })
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ])
    return client
  }

  it('lists tools, calls them, and polls pushed home events', async () => {
    const fake = makeFake()
    const store = makeStore()
    const config = configOf(fake, {
      cooldown_ms: 0,
      watch_domains: ['light'],
    })
    const watcher = createHomeWatcher({
      backoffMs: [10],
      config,
      store,
      token: TOKEN,
    })
    watcher.start()
    const server = createRavuhomeServer({
      client: clientOf(fake),
      config,
      store,
    })
    const client = await connect(server)
    try {
      const tools = await client.listTools()
      expect(tools.tools.map(tool => tool.name).sort((left, right) => left.localeCompare(right, 'en'))).toEqual([
        'call_service',
        'get_state',
        'list_entities',
        'list_services',
      ])

      const listed = JSON.parse(textOf(await client.callTool({
        arguments: { domain: 'light' },
        name: 'list_entities',
      }))) as { entities: unknown[], total: number }
      expect(listed.total).toBe(3)

      const state = JSON.parse(textOf(await client.callTool({
        arguments: { entity_id: 'light.living_room' },
        name: 'get_state',
      }))) as { state: string }
      expect(state.state).toBe('on')

      await client.callTool({
        arguments: { domain: 'light', entity_id: 'light.living_room', service: 'turn_on' },
        name: 'call_service',
      })
      expect(fake.calls).toEqual([
        {
          body: { entity_id: 'light.living_room' },
          domain: 'light',
          service: 'turn_on',
        },
      ])

      const blocked = textOf(await client.callTool({
        arguments: { domain: 'shell_command', service: 'run' },
        name: 'call_service',
      }))
      expect(blocked).toContain('blocked')

      await waitFor(() => fake.subscriptions() >= 1)
      fake.pushChange('light.living_room', 'off', 'on', 'Living Room')
      await waitFor(() => store.checkEvents(null).events.length >= 1)
      const poll = parsePollResult(await client.request({
        method: 'events/poll',
        params: { cursor: null, name: 'home' },
      }, fromJsonSchema({ type: 'object' }), { timeout: 10_000 }))
      expect(poll?.events).toHaveLength(1)
      expect(poll?.events[0]?.data).toMatchObject({
        entityId: 'light.living_room',
        text: 'home light.living_room ("Living Room"): off -> on',
      })
    }
    finally {
      watcher.stop()
      await Promise.all([
        client.close(),
        server.close(),
      ])
    }
  })

  it('omits call_service when read-only, by flag or by config', async () => {
    const fake = makeFake()
    const store = makeStore()
    const byFlag = createRavuhomeServer({
      client: clientOf(fake),
      config: configOf(fake),
      readOnly: true,
      store,
    })
    const flagClient = await connect(byFlag)
    try {
      expect((await flagClient.listTools()).tools.map(tool => tool.name)).not.toContain('call_service')
    }
    finally {
      await Promise.all([
        flagClient.close(),
        byFlag.close(),
      ])
    }

    const byConfig = createRavuhomeServer({
      client: clientOf(fake),
      config: configOf(fake, { read_only: true }),
      store,
    })
    const configClient = await connect(byConfig)
    try {
      expect((await configClient.listTools()).tools.map(tool => tool.name)).not.toContain('call_service')
      expect((await configClient.listTools()).tools.map(tool => tool.name)).toContain('get_state')
    }
    finally {
      await Promise.all([
        configClient.close(),
        byConfig.close(),
      ])
    }
  })
})

describe('setup doctor', () => {
  const homeWith = (token: string | undefined, url: string): string => {
    const directory = mkdtempSync(join(tmpdir(), 'ravuhome-test-'))
    directories.push(directory)
    const configDirectory = join(directory, 'ravuhome')
    mkdirSync(configDirectory, { recursive: true })
    writeFileSync(join(configDirectory, 'config.toml'), `url = "${url}"\n`)
    if (token !== undefined)
      writeFileSync(join(configDirectory, 'secrets.env'), `HASS_TOKEN=${token}\n`, { mode: 0o600 })
    process.env.RAVU_HOME = directory
    delete process.env.HASS_TOKEN
    return directory
  }

  it('passes against a reachable Home Assistant and fails without a token or on 401', async () => {
    const fake = makeFake()
    homeWith(TOKEN, fake.url)
    expect(await check()).toMatchObject({ status: 'pass' })

    homeWith(undefined, fake.url)
    expect(await check()).toMatchObject({ status: 'fail' })

    homeWith('wrong-token', fake.url)
    const rejected = await check()
    expect(rejected.status).toBe('fail')
    expect(rejected.detail).toContain('401')
  })
})
