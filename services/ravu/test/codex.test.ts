import { Buffer } from 'node:buffer'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { generateText } from '@xsai/text'
import { afterEach, expect, it, vi } from 'vitest'

import { createLanguageModel } from '../src/config'
import { codexAuthPath, codexCliAuthPath, readCodexSignIn, signInToCodex } from '../src/config/codex'

const homes: string[] = []

const makeHome = (): string => {
  const home = mkdtempSync(join(tmpdir(), 'ravu-codex-'))
  homes.push(home)
  return home
}

afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(codexCliAuthPath(), { force: true })
  for (const home of homes.splice(0))
    rmSync(home, { force: true, recursive: true })
})

const idToken = (accountId: string): string => [
  'header',
  Buffer.from(JSON.stringify({
    'https://api.openai.com/auth': { chatgpt_account_id: accountId },
  })).toString('base64url'),
  'signature',
].join('.')

const event = (payload: unknown): string => {
  const body = JSON.stringify(payload)
  return `data: ${body}\n\n`
}

const answer = (text: string): Response => {
  const created = event({
    response: { id: 'resp-1', model: 'gpt-6-luna', status: 'in_progress' },
    type: 'response.created',
  })
  const completed = event({
    response: {
      id: 'resp-1',
      model: 'gpt-6-luna',
      output: [
        {
          content: [
            { text, type: 'output_text' },
          ],
          id: 'msg-1',
          role: 'assistant',
          type: 'message',
        },
      ],
      status: 'completed',
    },
    type: 'response.completed',
  })
  return new Response(`${created}${completed}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const fakeCodex = () => {
  const modelHeaders: Headers[] = []
  const tokenRequests: string[] = []
  const handler = async (input: Request | string | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.host === 'auth.openai.com') {
      if (url.pathname === '/api/accounts/deviceauth/usercode')
        return Response.json({ device_auth_id: 'device-1', interval: 0, user_code: 'TEST-CODE' })
      if (url.pathname === '/api/accounts/deviceauth/token')
        return Response.json({ authorization_code: 'authorization-1', code_verifier: 'verifier-1' })
      if (url.pathname === '/oauth/token') {
        const issued = tokenRequests.length + 1
        const grant = new URLSearchParams(await request.text()).get('grant_type')
        tokenRequests.push(grant ?? '')
        return Response.json({
          access_token: `access-${issued}`,
          expires_in: 3600,
          id_token: idToken('account-test'),
          refresh_token: `refresh-${issued}`,
        })
      }
    }
    if (url.host === 'chatgpt.com') {
      modelHeaders.push(request.headers)
      return answer('OK')
    }
    throw new Error(`the fake knows no ${request.url}`)
  }
  return {
    handler,
    modelHeaders,
    tokenRequests,
  }
}

it('signs in with a device code and writes the tokens with a session id, mode 600', async () => {
  const home = makeHome()
  const fake = fakeCodex()
  vi.stubGlobal('fetch', fake.handler)
  const shown: string[] = []

  const signIn = await signInToCodex(home, (info) => {
    shown.push(`${info.url} ${info.userCode}`)
  })

  expect(shown).toEqual(['https://auth.openai.com/codex/device TEST-CODE'])
  const stored = readCodexSignIn(home)
  expect(stored).toMatchObject({
    access: 'access-1',
    accountId: 'account-test',
    refresh: 'refresh-1',
    sessionId: signIn.sessionId,
  })
  expect(stored?.expires).toBeGreaterThan(Date.now())
  expect(statSync(codexAuthPath(home)).mode & 0o777).toBe(0o600)
})

it('answers as an ordinary model and saves the rotated refresh token', async () => {
  const home = makeHome()
  const fake = fakeCodex()
  vi.stubGlobal('fetch', fake.handler)
  writeFileSync(codexAuthPath(home), JSON.stringify({
    access: 'expired-access',
    accountId: 'account-test',
    expires: Date.now() - 1000,
    refresh: 'old-refresh',
    sessionId: 'session-1',
  }))

  const result = await generateText(createLanguageModel({ api: 'codex', model: 'gpt-6-luna', provider: 'codex' }, undefined, undefined, home), {
    input: [
      { content: 'Reply with OK.', role: 'user' },
    ],
  })

  expect(result.text).toBe('OK')
  expect(fake.tokenRequests).toEqual(['refresh_token'])
  expect(readCodexSignIn(home)).toMatchObject({
    access: 'access-1',
    refresh: 'refresh-1',
    sessionId: 'session-1',
  })
  expect(statSync(codexAuthPath(home)).mode & 0o777).toBe(0o600)
  expect(fake.modelHeaders[0].get('session_id')).toBe('session-1')
  expect(fake.modelHeaders[0].get('ChatGPT-Account-Id')).toBe('account-test')
})

it('reads the sign-in once per model, not once per request', async () => {
  const home = makeHome()
  const fake = fakeCodex()
  vi.stubGlobal('fetch', fake.handler)
  writeFileSync(codexAuthPath(home), JSON.stringify({
    access: 'access-1',
    accountId: 'account-test',
    expires: Date.now() + 3_600_000,
    refresh: 'refresh-1',
    sessionId: 'session-1',
  }))
  const model = createLanguageModel({ api: 'codex', model: 'gpt-6-luna', provider: 'codex' }, undefined, undefined, home)

  await generateText(model, {
    input: [
      { content: 'Reply with OK.', role: 'user' },
    ],
  })
  writeFileSync(codexAuthPath(home), 'not a sign-in')
  const second = await generateText(model, {
    input: [
      { content: 'Reply with OK.', role: 'user' },
    ],
  })

  expect(second.text).toBe('OK')
})

it('asks for ravu setup when there is no sign-in', async () => {
  const home = makeHome()
  vi.stubGlobal('fetch', fakeCodex().handler)

  await expect(generateText(createLanguageModel({ api: 'codex', model: 'gpt-6-luna', provider: 'codex' }, undefined, undefined, home), {
    input: [
      { content: 'Reply with OK.', role: 'user' },
    ],
  })).rejects.toThrow(`There is no Codex sign-in at ${codexAuthPath(home)} or ${codexCliAuthPath()}. Run "ravu setup".`)
})

const accessToken = (name: string, expires: number): string => [
  'header',
  Buffer.from(JSON.stringify({
    exp: Math.floor(expires / 1000),
    name,
  })).toString('base64url'),
  'signature',
].join('.')

const writeCodexCliFile = (access: string, refresh: string): void => {
  writeFileSync(codexCliAuthPath(), JSON.stringify({
    auth_mode: 'chatgpt',
    last_refresh: '2026-01-01T00:00:00Z',
    OPENAI_API_KEY: null,
    tokens: {
      access_token: access,
      account_id: 'account-test',
      id_token: 'id-1',
      refresh_token: refresh,
    },
  }))
}

const codexCliFile = (): { auth_mode: string, tokens: Record<string, string> } =>
  JSON.parse(readFileSync(codexCliAuthPath(), 'utf8')) as { auth_mode: string, tokens: Record<string, string> }

const ask = async (home: string): Promise<string> => {
  const result = await generateText(createLanguageModel({ api: 'codex', model: 'gpt-6-luna', provider: 'codex' }, undefined, undefined, home), {
    input: [
      { content: 'Reply with OK.', role: 'user' },
    ],
  })
  return result.text
}

it('uses the Codex CLI sign-in when RAVU has none, and writes the refresh back in its format', async () => {
  const home = makeHome()
  const fake = fakeCodex()
  vi.stubGlobal('fetch', fake.handler)
  writeCodexCliFile(accessToken('old', Date.now() - 1000), 'old-refresh')

  expect(await ask(home)).toBe('OK')

  expect(fake.tokenRequests).toEqual(['refresh_token'])
  expect(codexCliFile()).toMatchObject({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'access-1',
      account_id: 'account-test',
      id_token: 'id-1',
      refresh_token: 'refresh-1',
    },
  })
  expect(statSync(codexCliAuthPath()).mode & 0o777).toBe(0o600)
})

it('takes a Codex CLI sign-in that is still valid without refreshing it', async () => {
  const home = makeHome()
  const fake = fakeCodex()
  vi.stubGlobal('fetch', fake.handler)
  const fresh = accessToken('fresh', Date.now() + 3_600_000)
  writeCodexCliFile(fresh, 'refresh-0')

  expect(await ask(home)).toBe('OK')

  expect(fake.tokenRequests).toEqual([])
  expect(fake.modelHeaders[0].get('authorization')).toBe(`Bearer ${fresh}`)
})

it('leaves the Codex CLI file alone when Codex refreshed it first', async () => {
  const home = makeHome()
  const fake = fakeCodex()
  vi.stubGlobal('fetch', async (input: Request | string | URL, init?: RequestInit) => {
    if (new URL(new Request(input, init).url).pathname === '/oauth/token')
      writeCodexCliFile(accessToken('codex', Date.now() + 3_600_000), 'codex-refresh')
    return fake.handler(input, init)
  })
  writeCodexCliFile(accessToken('old', Date.now() - 1000), 'old-refresh')

  expect(await ask(home)).toBe('OK')

  expect(codexCliFile().tokens.refresh_token).toBe('codex-refresh')
})

it('prefers its own sign-in to the Codex CLI one', async () => {
  const home = makeHome()
  const fake = fakeCodex()
  vi.stubGlobal('fetch', fake.handler)
  writeCodexCliFile(accessToken('cli', Date.now() + 3_600_000), 'cli-refresh')
  writeFileSync(codexAuthPath(home), JSON.stringify({
    access: 'own-access',
    accountId: 'account-test',
    expires: Date.now() + 3_600_000,
    refresh: 'own-refresh',
    sessionId: 'session-1',
  }))

  expect(await ask(home)).toBe('OK')

  expect(fake.modelHeaders[0].get('authorization')).toBe('Bearer own-access')
})
