import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, it } from 'vitest'

import { catalogBaseURLs, fetchCatalog } from '../src'

const dirs: string[] = []

const cachePath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-catalog-'))
  dirs.push(dir)
  return join(dir, 'cache', 'models.dev.json')
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { force: true, recursive: true })
})

const raw = {
  'audio-only': {
    env: ['AUDIO_KEY'],
    id: 'audio-only',
    models: {
      speech: {
        api: {
          'generate-content': { base_url: 'https://audio.example' },
        },
        id: 'speech',
      },
    },
    name: 'Audio Only',
  },
  'opencode-go': {
    env: ['OPENCODE_API_KEY'],
    id: 'opencode-go',
    models: {
      'claude-haiku-5-5': {
        api: {
          messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' },
        },
        id: 'claude-haiku-5-5',
        limit: { context: 200000, output: 64000 },
        name: 'Claude Haiku 5.5',
      },
      'glm-flash': {
        api: {
          'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' },
        },
        id: 'glm-flash',
        limit: { context: -1 },
      },
      'gpt-6-luna': {
        api: {
          'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' },
          'responses': { base_url: 'https://opencode.ai/inference/go/openai/v1' },
        },
        id: 'gpt-6-luna',
      },
    },
    name: 'OpenCode Go',
  },
}

const serve = (responses: Response[]): { fetch: typeof globalThis.fetch, headers: Headers[] } => {
  const headers: Headers[] = []
  const fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    headers.push(input instanceof Request
      ? new Headers(input.headers)
      : new Headers(init?.headers))
    const next = responses.shift()
    if (next === undefined)
      throw new TypeError('offline')
    return next
  }, {
    preconnect: () => {},
  })
  return { fetch, headers }
}

it('keeps only the providers and models whose routes speak a wire API RAVU knows', async () => {
  const { fetch } = serve([
    Response.json(raw, {
      headers: { etag: '"v1"' },
    }),
  ])

  const catalog = await fetchCatalog(cachePath(), fetch)
  const listed = catalog['opencode-go']

  expect(catalog['audio-only']).toBeUndefined()
  expect(listed?.env).toEqual(['OPENCODE_API_KEY'])
  expect(listed?.name).toBe('OpenCode Go')
  expect(Object.keys(listed?.models ?? {})).toEqual(['claude-haiku-5-5', 'glm-flash', 'gpt-6-luna'])
  expect(listed?.models['claude-haiku-5-5']?.limit?.context).toBe(200000)
  expect(listed?.models['gpt-6-luna']?.routes.responses?.baseURL).toBe('https://opencode.ai/inference/go/openai/v1')
  expect(catalogBaseURLs(listed)).toEqual({
    chat: 'https://opencode.ai/inference/go/openai/v1/',
    messages: 'https://opencode.ai/inference/go/anthropic/v1/',
    responses: 'https://opencode.ai/inference/go/openai/v1/',
  })
})

it('keeps the cached catalog when models.dev is unchanged or unreachable', async () => {
  const path = cachePath()
  const { fetch, headers } = serve([
    Response.json(raw, {
      headers: { etag: '"v1"' },
    }),
    new Response(null, { status: 304 }),
  ])

  const first = await fetchCatalog(path, fetch)
  const unchanged = await fetchCatalog(path, fetch)
  const offline = await fetchCatalog(path, fetch)

  expect(headers[1].get('if-none-match')).toBe('"v1"')
  expect(unchanged).toEqual(first)
  expect(offline).toEqual(first)
})

it('falls back to the built-in providers when models.dev was never reached', async () => {
  const { fetch } = serve([])

  const catalog = await fetchCatalog(cachePath(), fetch)

  expect(catalog.openai?.env).toEqual(['OPENAI_API_KEY'])
  expect(catalog['opencode-go']?.env).toEqual(['OPENCODE_API_KEY'])
  expect(catalog.abacus).toBeUndefined()
  expect(catalog['audio-only']).toBeUndefined()
})
