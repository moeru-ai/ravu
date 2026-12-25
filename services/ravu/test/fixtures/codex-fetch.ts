/* eslint-disable @masknet/no-top-level -- this fixture wraps the global fetch */
import process from 'node:process'

import { Buffer } from 'node:buffer'
import { appendFileSync } from 'node:fs'

const realFetch = globalThis.fetch.bind(globalThis)

const record = (line: string): void => {
  const log = process.env.RAVU_TEST_CODEX_LOG
  if (log === undefined)
    return
  appendFileSync(log, `${line}\n`)
}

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

let issued = 0

const fake = async (input: Request | string | URL, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.host === 'auth.openai.com') {
    if (url.pathname === '/api/accounts/deviceauth/usercode') {
      record('device code')
      return Response.json({ device_auth_id: 'device-1', interval: 0, user_code: 'TEST-CODE' })
    }
    if (url.pathname === '/api/accounts/deviceauth/token') {
      record('device token')
      return Response.json({ authorization_code: 'authorization-1', code_verifier: 'verifier-1' })
    }
    if (url.pathname === '/oauth/token') {
      issued++
      const grant = new URLSearchParams(await request.text()).get('grant_type') ?? ''
      record(`token ${issued} ${grant}`)
      return Response.json({
        access_token: `access-${issued}`,
        expires_in: 3600,
        id_token: idToken('account-test'),
        refresh_token: `refresh-${issued}`,
      })
    }
  }
  if (url.host === 'chatgpt.com') {
    record(`model ${request.headers.get('session_id') ?? ''} ${request.headers.get('ChatGPT-Account-Id') ?? ''}`)
    return answer('OK')
  }
  return realFetch(request)
}

globalThis.fetch = Object.assign(fake, {
  preconnect: () => {},
})
