export interface ModelRequest {
  input: { content?: unknown, type: string }[]
  instructions?: string
  tools?: { description?: string, name?: string, parameters?: unknown }[]
}

export type Reply = (() => Promise<Reply>) | { calls: [name: string, id: string, args?: string][] } | { failure: number } | { text: string }

const event = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`

const output = (reply: { calls: [name: string, id: string, args?: string][] } | { text: string }): unknown[] => 'text' in reply
  ? [
      {
        content: [
          { text: reply.text, type: 'output_text' },
        ],
        id: 'msg-1',
        role: 'assistant',
        type: 'message',
      },
    ]
  : reply.calls.map(([name, id, args]) => ({
      arguments: args ?? '{}',
      call_id: id,
      id: `fc-${id}`,
      name,
      type: 'function_call',
    }))

const respond = async (next: Reply): Promise<Response> => {
  if (typeof next === 'function')
    return respond(await next())
  if ('failure' in next)
    return new Response('{"error":{"message":"down"}}', { status: next.failure })
  const body = event({
    response: { id: 'resp-1', model: 'scripted', status: 'in_progress' },
    type: 'response.created',
  })
  + event({
    response: {
      id: 'resp-1',
      model: 'scripted',
      output: output(next),
      status: 'completed',
    },
    type: 'response.completed',
  })
  return new Response(`${body}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

export const createScriptedModel = (initial: Reply[]) => {
  const requests: ModelRequest[] = []
  const requestHeaders: Headers[] = []
  let script = initial
  const server = Bun.serve({
    fetch: async (request) => {
      requestHeaders.push(request.headers)
      const body = await request.json() as ModelRequest
      requests.push({
        ...body,
        instructions: body.instructions ?? body.input.find(item => (item as { role?: string }).role === 'system')?.content as string | undefined,
      })
      const next = script.shift()
      if (next === undefined)
        throw new Error('the model was called more often than the script expected')
      return respond(next)
    },
    port: 0,
  })
  return {
    requestHeaders,
    requests,
    server,
    setScript: (next: Reply[]): void => {
      script = next
    },
    url: server.url,
  }
}

export const createDecisionModel = (answers: Record<string, number> = {
  'broken promise': 0.1,
  'help': 0.1,
  'kindness': 0.1,
  'shared fun': 0.1,
  'slight': 0.1,
}) => {
  const requests: ModelRequest[] = []
  const server = Bun.serve({
    fetch: async (request) => {
      requests.push(await request.json() as ModelRequest)
      const body = event({
        response: { id: 'resp-1', model: 'scripted', status: 'in_progress' },
        type: 'response.created',
      })
      + event({
        response: {
          id: 'resp-1',
          model: 'scripted',
          output: output({
            text: JSON.stringify(answers),
          }),
          status: 'completed',
        },
        type: 'response.completed',
      })
      return new Response(`${body}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
    port: 0,
  })
  return {
    requests,
    server,
    url: server.url,
  }
}
