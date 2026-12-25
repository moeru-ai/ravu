import { afterEach, describe, expect, it, vi } from 'vitest'

import { deepseekBackend, tavilyBackend } from '../src/search'

interface Call {
  body: Record<string, unknown>
  headers: Headers
  signal: AbortSignal
  url: string
}

const calls: Call[] = []

const answerWith = (answer: () => Response): void => {
  vi.stubGlobal('fetch', async (input: Request | string | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    calls.push({
      body: await request.json() as Record<string, unknown>,
      headers: request.headers,
      signal: request.signal,
      url: request.url,
    })
    return answer()
  })
}

afterEach(() => {
  calls.length = 0
  vi.unstubAllGlobals()
})

const tavilyResults = () => Response.json({
  results: [
    {
      content: 'The first description.',
      title: 'The first title',
      url: 'https://example.com/first',
    },
    {
      content: 'The second description.',
      title: 'The second title',
      url: 'https://example.com/second',
    },
  ],
})

const deepseekResults = () => Response.json({
  results: [
    {
      authority: 3,
      content: '',
      date: '2026-06-01T00:00:00+00:00',
      rerank_score: 2.4,
      site_icon: 'https://example.com/favicon.ico',
      site_name: 'Example News',
      snippet: 'DeepSeek V4 is now available.',
      summary: 'DeepSeek has released the V4 model. The release adds improved tool calling and long-context support for agent workflows.',
      title: 'DeepSeek V4 model released',
      url: 'https://example.com/deepseek-v4',
    },
    {
      authority: 2,
      content: '',
      date: null,
      rerank_score: 1.8,
      site_icon: null,
      site_name: null,
      snippet: 'The second snippet.',
      summary: 'The second summary.',
      title: 'The second title',
      url: 'https://example.com/second',
    },
  ],
})

describe('the Tavily backend', () => {
  it('searches with its key and returns title, url and description', async () => {
    answerWith(tavilyResults)
    const backend = tavilyBackend({ apiKey: 'tvly-test' })
    const found = await backend.search('the news', 5)
    expect(found).toEqual([
      {
        description: 'The first description.',
        title: 'The first title',
        url: 'https://example.com/first',
      },
      {
        description: 'The second description.',
        title: 'The second title',
        url: 'https://example.com/second',
      },
    ])
    expect(calls[0].url).toBe('https://api.tavily.com/search')
    expect(calls[0].body).toEqual({
      include_images: false,
      include_raw_content: false,
      max_results: 5,
      query: 'the news',
    })
    expect(calls[0].headers.get('authorization')).toBe('Bearer tvly-test')
    expect(calls[0].headers.get('x-tavily-access-mode')).toBeNull()
  })

  it('searches keyless, marked as keyless, without a key', async () => {
    answerWith(tavilyResults)
    const backend = tavilyBackend({})
    expect(backend.needsKey).toBe(false)
    const found = await backend.search('the news', 3)
    expect(found).toHaveLength(2)
    expect(calls[0].headers.get('x-tavily-access-mode')).toBe('keyless')
    expect(calls[0].headers.get('authorization')).toBeNull()
    expect(calls[0].body.max_results).toBe(3)
  })

  it('asks keyless when the key it has fails', async () => {
    answerWith(() => new Response('rate limited', { status: 429 }))
    const backend = tavilyBackend({ apiKey: 'tvly-test' })
    await expect(backend.search('the news', 5)).rejects.toThrow('Tavily answered 429.')
    expect(calls).toHaveLength(2)
    expect(calls[0].headers.get('authorization')).toBe('Bearer tvly-test')
    expect(calls[1].headers.get('x-tavily-access-mode')).toBe('keyless')
  })

  it('refuses a result that is not an object', async () => {
    answerWith(() => Response.json({
      results: [null],
    }))
    const backend = tavilyBackend({ apiKey: 'tvly-test' })
    await expect(backend.search('the news', 5)).rejects.toThrow()
  })

  it('forwards the signal that cancels the search', async () => {
    let seen: AbortSignal | undefined
    vi.stubGlobal('fetch', async (_input: Request | string | URL, init?: RequestInit) => {
      seen = init?.signal ?? undefined
      return Promise.resolve(tavilyResults())
    })
    const controller = new AbortController()
    controller.abort()
    await tavilyBackend({ apiKey: 'tvly-test' }).search('the news', 5, controller.signal)
    expect(seen?.aborted).toBe(true)
  })
})

describe('the DeepSeek backend', () => {
  it('searches with its key and returns title, url and description', async () => {
    answerWith(deepseekResults)
    const backend = deepseekBackend({ apiKey: 'sk-test' })
    expect(backend.needsKey).toBe(true)
    const found = await backend.search('the news', 5)
    expect(found).toEqual([
      {
        description: 'DeepSeek has released the V4 model. The release adds improved tool calling and long-context support for agent workflows.',
        title: 'DeepSeek V4 model released',
        url: 'https://example.com/deepseek-v4',
      },
      {
        description: 'The second summary.',
        title: 'The second title',
        url: 'https://example.com/second',
      },
    ])
    expect(calls[0].url).toBe('https://api.deepseek.com/v1/tools/search')
    expect(calls[0].body).toEqual({
      count: 5,
      need_content: false,
      query: 'the news',
    })
    expect(calls[0].headers.get('authorization')).toBe('Bearer sk-test')
  })

  it('cuts a query longer than the API allows', async () => {
    answerWith(deepseekResults)
    const backend = deepseekBackend({ apiKey: 'sk-test' })
    await backend.search('a'.repeat(130), 5)
    expect(calls[0].body.query).toBe('a'.repeat(128))
  })

  it('refuses without a key, before a call', async () => {
    answerWith(deepseekResults)
    const backend = deepseekBackend({})
    await expect(backend.search('the news', 5)).rejects.toThrow('DeepSeek needs its key: set DEEPSEEK_API_KEY or the plugin option apiKeys.deepseek.')
    expect(calls).toHaveLength(0)
  })

  it('names the status of a failed call', async () => {
    answerWith(() => new Response('too many', { status: 429 }))
    const backend = deepseekBackend({ apiKey: 'sk-test' })
    await expect(backend.search('the news', 5)).rejects.toThrow('DeepSeek answered 429.')
  })

  it('refuses an answer with no text', async () => {
    answerWith(() => Response.json({
      results: [
        { title: 3 },
      ],
    }))
    const backend = deepseekBackend({ apiKey: 'sk-test' })
    await expect(backend.search('the news', 5)).rejects.toThrow()
  })
})
