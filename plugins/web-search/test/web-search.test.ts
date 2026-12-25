import type { RavuHost } from '@ravu/core'
import type { Reply } from '@ravu/core/testing'
import type { Journal } from '@ravu/journal'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createRavuHost } from '@ravu/core'
import { say, scripted, stream, toolCall } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

import webSearchModule from '../src'

const homes: string[] = []
const hosts: RavuHost[] = []
const journals: Journal[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await Promise.all(hosts.splice(0).map(async host => host.stop()))
  await Promise.all(journals.splice(0).map(async journal => journal.close()))
  for (const home of homes.splice(0))
    rmSync(home, { force: true, recursive: true })
})

const toolResults = async (journal: Journal): Promise<string[]> => (await journal.query({
  kinds: ['message'],
})).flatMap(entry => entry.kind !== 'message' || typeof entry.data.content === 'string'
  ? []
  : entry.data.content.flatMap(part => part.type === 'tool-result' && typeof part.output === 'string'
      ? [part.output]
      : []))

const answerWith = (answer: (url: string) => Response): (input: Request | string | URL, init?: RequestInit) => Promise<Response> => async (input, init) => {
  const request = new Request(input, init)
  return answer(request.url)
}

const searchCall = (query: string): Reply => () => stream({
  content: [
    toolCall('web_search', 'web_search-1', JSON.stringify({ query })),
  ],
  role: 'assistant',
}, 'tool_calls')

const start = async ({ backends = ['tavily'], fetch, keys = {}, providerSearch = false, reply = searchCall('the news') }: {
  backends?: string[]
  fetch: (input: Request | string | URL, init?: RequestInit) => Promise<Response>
  keys?: Record<string, string>
  providerSearch?: boolean
  reply?: Reply
}) => {
  vi.stubEnv('DEEPSEEK_API_KEY', '')
  vi.stubEnv('TAVILY_API_KEY', '')
  for (const [name, value] of Object.entries(keys))
    vi.stubEnv(name, value)
  vi.stubGlobal('fetch', fetch)
  const home = mkdtempSync(join(tmpdir(), 'ravu-web-search-'))
  homes.push(home)
  const journal = createSqliteJournal({ path: ':memory:' })
  journals.push(journal)
  const { model, options } = scripted(
    reply,
    say('done'),
  )
  const host = createRavuHost({
    character: 'A card.',
    home,
    journal,
    model,
    providerSearch,
    timeZone: 'UTC',
  })
  hosts.push(host)
  await host.add('web-search', webSearchModule, { backends })
  await host.start()
  await host.ravu.commit([
    {
      data: { text: 'What happened today?' },
      kind: 'event',
    },
  ])
  await vi.waitFor(async () => {
    const ends = (await journal.query({
      kinds: ['turn'],
    })).filter(entry => entry.kind === 'turn' && entry.data.phase === 'end')
    expect(ends).toHaveLength(1)
  }, { timeout: 5_000 })
  return { journal, options }
}

describe('web_search', () => {
  it('tries the listed backends in order and names the one that answered', async () => {
    const { journal } = await start({
      backends: ['tavily', 'deepseek'],
      fetch: answerWith(url => url.startsWith('https://api.tavily.com')
        ? new Response('rate limited', { status: 429 })
        : Response.json({
            results: [
              {
                summary: 'DeepSeek found it.',
                title: 'DeepSeek result',
                url: 'https://example.com/deepseek',
              },
            ],
          })),
      keys: {
        DEEPSEEK_API_KEY: 'sk-test',
        TAVILY_API_KEY: 'tvly-test',
      },
    })
    const [result] = await toolResults(journal)
    expect(result).toContain('deepseek answered.')
    expect(result).toContain('1. DeepSeek result')
    expect(result).toContain('https://example.com/deepseek')
    expect(result).toContain('DeepSeek found it.')
    expect(result).not.toContain('tavily answered.')
  })

  it('tries a keyless route after every keyed route', async () => {
    const { journal } = await start({
      backends: ['tavily', 'deepseek'],
      fetch: answerWith(url => url.startsWith('https://api.tavily.com')
        ? Response.json({
            results: [
              {
                content: 'Tavily found it without a key.',
                title: 'Keyless result',
                url: 'https://example.com/keyless',
              },
            ],
          })
        : new Response('down', { status: 500 })),
      keys: {
        DEEPSEEK_API_KEY: 'sk-test',
      },
    })
    const [result] = await toolResults(journal)
    expect(result).toContain('tavily answered.')
    expect(result).toContain('1. Keyless result')
    expect(result).not.toContain('DeepSeek found it.')
  })

  it('shows every backend error when all of them fail', async () => {
    const { journal } = await start({
      backends: ['tavily', 'deepseek'],
      fetch: answerWith(() => new Response('down', { status: 500 })),
      keys: {
        DEEPSEEK_API_KEY: 'sk-test',
        TAVILY_API_KEY: 'tvly-test',
      },
    })
    const [result] = await toolResults(journal)
    expect(result).toContain('Every search backend failed.')
    expect(result).toContain('tavily: Tavily answered 500.')
    expect(result).toContain('deepseek: DeepSeek answered 500.')
  })

  it('offers no tool when the model has its own search', async () => {
    const { journal, options } = await start({
      fetch: answerWith(() => Response.json({ results: [] })),
      providerSearch: true,
      reply: say('done'),
    })
    expect(options[0].tools?.map(tool => tool.name) ?? []).not.toContain('web_search')
    expect(await toolResults(journal)).toEqual([])
  })

  it('offers no tool when no backend is installed', async () => {
    const { options } = await start({
      backends: [],
      fetch: answerWith(() => Response.json({ results: [] })),
      reply: say('done'),
    })
    expect(options[0].tools?.map(tool => tool.name) ?? []).not.toContain('web_search')
  })
})
