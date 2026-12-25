import type { ConnectorStore } from './connector-store'

import { createServer } from 'node:http'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { errorMessageFrom } from '@moeru/std/error'

import { ConnectorProvider } from './connector-provider'

export interface CallbackListener {
  close: () => Promise<void>
  redirectUrl: string
}

export const listenForCallback = async (onCallback: (params: URLSearchParams) => Promise<void>): Promise<CallbackListener> => {
  const server = createServer((request, response) => {
    const callback = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (callback.pathname !== '/callback') {
      response.writeHead(404)
      response.end()
      return
    }
    void onCallback(callback.searchParams).then(
      () => {
        response.on('finish', () => server.close())
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        response.end('You can close this window.')
      },
      () => {
        response.on('finish', () => server.close())
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('The login did not complete.')
      },
    )
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string')
    throw new Error('The login listener has no port.')
  return {
    close: async () => new Promise<void>((resolve) => {
      server.close(() => resolve())
    }),
    redirectUrl: `http://127.0.0.1:${address.port}/callback`,
  }
}

export const finishTransportLogin = async (provider: ConnectorProvider, params: URLSearchParams): Promise<void> => {
  const transport = new StreamableHTTPClientTransport(new URL(provider.url), { authProvider: provider })
  try {
    await transport.finishAuth(params)
  }
  finally {
    await transport.close().catch(() => {})
  }
}

export interface SignInPrompt {
  /** Asks for the address the browser landed on; an empty answer waits for the listener. */
  ask: (signal: AbortSignal) => Promise<string | undefined>
  /** Shows the address the owner opens in a browser. */
  show: (url: URL) => void
}

/**
 * Signs in to a remote server with OAuth.
 *
 * Resolves to `false` when the server accepted the connection without a sign-in.
 */
export const signIn = async (store: ConnectorStore, name: string, url: string, prompt: SignInPrompt): Promise<boolean> => {
  const previous = store.read(name)
  store.save(name, previous?.url === url
    ? { ...previous, url }
    : { url })
  let received: (params: URLSearchParams) => void = () => {}
  let finished: () => void = () => {}
  const listened = new Promise<URLSearchParams>((resolve) => {
    received = resolve
  })
  const closing = new Promise<void>((resolve) => {
    finished = resolve
  })
  const listener = await listenForCallback(async (params) => {
    received(params)
    await closing
  })
  const provider = new ConnectorProvider(store, name, url)
  provider.beginLogin(listener.redirectUrl)
  const client = new Client({ name: 'ravu', version: '0.0.0' }, {
    versionNegotiation: { mode: 'auto' },
  })
  const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider: provider })
  const abandon = async (): Promise<void> => {
    await client.close().catch(() => {})
    await listener.close().catch(() => {})
    if (previous === undefined)
      store.remove(name)
    else
      store.save(name, previous)
  }

  let loginUrl: undefined | URL
  try {
    await client.connect(transport)
  }
  catch (error) {
    loginUrl = provider.takeLoginUrl()
    if (loginUrl === undefined) {
      await abandon()
      throw new Error(`Could not connect '${name}': ${errorMessageFrom(error)}`)
    }
  }
  await client.close().catch(() => {})
  if (loginUrl === undefined) {
    await listener.close().catch(() => {})
    if (previous === undefined)
      store.remove(name)
    return false
  }

  const controller = new AbortController()
  try {
    prompt.show(loginUrl)
    const pasted = prompt.ask(controller.signal).then((address) => {
      const trimmed = address?.trim() ?? ''
      return trimmed === ''
        ? undefined
        : new URL(trimmed).searchParams
    })
    const first = await Promise.race([listened, pasted])
    controller.abort()
    void pasted.catch(() => {})
    const params = first ?? await listened
    provider.checkState(params)
    await finishTransportLogin(provider, params)
    provider.finishLogin()
  }
  catch (error) {
    await abandon()
    throw error
  }
  finally {
    finished()
    await listener.close().catch(() => {})
  }

  const verified = new Client({ name: 'ravu', version: '0.0.0' }, {
    versionNegotiation: { mode: 'auto' },
  })
  const verification = new StreamableHTTPClientTransport(new URL(url), { authProvider: provider })
  try {
    await verified.connect(verification)
  }
  catch (error) {
    throw new Error(`Signed in to '${name}', but it still did not connect: ${errorMessageFrom(error)}`)
  }
  finally {
    await verified.close().catch(() => {})
  }
  return true
}
