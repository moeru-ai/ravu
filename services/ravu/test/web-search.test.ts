import { afterEach, expect, it } from 'vitest'

import { createLanguageModel, serverSearch } from '../src/config'

interface Request {
  tools?: { name?: string, type: string }[]
}

const servers: ReturnType<typeof Bun.serve>[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async server => server.stop(true)))
})

const fakeModel = (): { requests: Request[], url: string } => {
  const requests: Request[] = []
  const server = Bun.serve({
    fetch: async (request) => {
      requests.push(await request.json() as Request)
      return new Response('data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
    port: 0,
  })
  servers.push(server)
  return {
    requests,
    url: new URL('/v1/', server.url).toString(),
  }
}

it('turns the model\'s own search on for each provider route it has', () => {
  expect(serverSearch({
    api: 'responses',
    provider: 'openai',
  })).toEqual({ type: 'web_search' })
  expect(serverSearch({
    api: 'messages',
    provider: 'anthropic',
  })).toEqual({ name: 'web_search', type: 'web_search_20250305' })
  expect(serverSearch({
    api: 'responses',
    provider: 'openrouter',
  })).toEqual({ type: 'openrouter:web_search' })
  expect(serverSearch({
    api: 'messages',
    provider: 'deepseek',
  })).toBeUndefined()
  expect(serverSearch({
    api: 'responses',
    provider: 'local',
  })).toBeUndefined()
})

it('sends the server-side search tool with the same key, and sends nothing when the model has none', async () => {
  const search = serverSearch({
    api: 'responses',
    provider: 'openai',
  })
  const fake = fakeModel()
  const model = createLanguageModel({
    api: 'responses',
    apiKey: 'test-key',
    baseURL: fake.url,
    model: 'scripted',
    provider: 'openai',
  }, undefined, search)
  const stream = await model({ input: [] })
  await stream.cancel()
  expect(fake.requests[0].tools).toEqual([
    { type: 'web_search' },
  ])

  const plain = createLanguageModel({
    api: 'responses',
    apiKey: 'test-key',
    baseURL: fake.url,
    model: 'scripted',
    provider: 'openai',
  })
  const plainStream = await plain({ input: [] })
  await plainStream.cancel()
  expect(fake.requests[1].tools).toBeUndefined()
})
