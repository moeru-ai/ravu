import type { LanguageModel } from '@xsai/text'
import type { CodexAuthTokens, CodexUserCodeInfo } from 'xsai-codex'

import { Buffer } from 'node:buffer'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'

import { codexLanguageModel as codexModel } from '@ravu/providers'
import { authorizeCodexHeadless } from 'xsai-codex'
import { z } from 'zod'

import { writeFileAtomic } from '../atomic'

export interface CodexSignIn extends CodexAuthTokens {
  sessionId: string
}

const signInSchema = z.object({
  access: z.string().min(1),
  accountId: z.string().optional(),
  expires: z.number(),
  refresh: z.string().min(1),
  sessionId: z.string().min(1),
})

export const codexAuthPath = (configHome: string): string => join(configHome, 'codex-auth.json')

export const readCodexSignIn = (configHome: string): CodexSignIn | undefined => {
  const path = codexAuthPath(configHome)
  if (!existsSync(path))
    return undefined
  return signInSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
}

export const writeCodexSignIn = (configHome: string, signIn: CodexSignIn): void => {
  mkdirSync(configHome, { recursive: true })
  writeFileAtomic(codexAuthPath(configHome), `${JSON.stringify(signIn, null, 2)}\n`, 0o600)
}

const codexCliFileSchema = z.looseObject({
  tokens: z.looseObject({
    access_token: z.string().min(1),
    account_id: z.string().optional(),
    refresh_token: z.string().min(1),
  }),
})

export const codexCliAuthPath = (): string => join(env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json')

const readCodexCliFile = (): undefined | z.infer<typeof codexCliFileSchema> => {
  const path = codexCliAuthPath()
  if (!existsSync(path))
    return undefined
  const parsed = codexCliFileSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
  return parsed.success
    ? parsed.data
    : undefined
}

const expiryOf = (accessToken: string): number => {
  try {
    const payload: unknown = JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'))
    const parsed = z.object({
      exp: z.number(),
    }).safeParse(payload)
    return parsed.success
      ? parsed.data.exp * 1000
      : 0
  }
  catch {
    return 0
  }
}

export const readCodexCliSignIn = (): CodexAuthTokens | undefined => {
  const file = readCodexCliFile()
  if (file === undefined)
    return undefined
  const { access_token, account_id, refresh_token } = file.tokens
  return {
    access: access_token,
    ...(account_id !== undefined && { accountId: account_id }),
    expires: expiryOf(access_token),
    refresh: refresh_token,
  }
}

const writeCodexCliSignIn = (usedRefresh: string, tokens: CodexAuthTokens): void => {
  const file = readCodexCliFile()
  if (file?.tokens.refresh_token !== usedRefresh)
    return
  const updated = JSON.stringify({
    ...file,
    last_refresh: new Date().toISOString(),
    tokens: {
      ...file.tokens,
      access_token: tokens.access,
      account_id: tokens.accountId ?? file.tokens.account_id,
      refresh_token: tokens.refresh,
    },
  }, null, 2)
  writeFileAtomic(codexCliAuthPath(), `${updated}\n`, 0o600)
}

export const hasCodexSignIn = (configHome: string): boolean =>
  existsSync(codexAuthPath(configHome)) || readCodexCliSignIn() !== undefined

export const signInToCodex = async (
  configHome: string,
  onUserCode: (info: CodexUserCodeInfo) => void,
): Promise<CodexSignIn> => {
  const tokens = await authorizeCodexHeadless({ onUserCode })
  const signIn = {
    ...tokens,
    sessionId: crypto.randomUUID(),
  }
  writeCodexSignIn(configHome, signIn)
  return signIn
}

export const codexLanguageModel = (
  configHome: string,
  model: string,
  fetch?: (request: Request) => Promise<Response>,
): LanguageModel => {
  let signIn: CodexSignIn | undefined
  let read = false
  const sharedSessionId = crypto.randomUUID()
  const signInOf = (): CodexSignIn | undefined => {
    if (!read) {
      signIn = readCodexSignIn(configHome)
      read = true
    }
    return signIn
  }
  return async (options) => {
    const current = signInOf()
    if (current !== undefined) {
      const { sessionId } = current
      return codexModel({
        auth: current,
        fetch,
        model,
        onAuthUpdate: (tokens) => {
          signIn = { ...tokens, sessionId }
          writeCodexSignIn(configHome, signIn)
        },
        sessionId,
      })(options)
    }
    const shared = readCodexCliSignIn()
    if (shared === undefined)
      throw new Error(`There is no Codex sign-in at ${codexAuthPath(configHome)} or ${codexCliAuthPath()}. Run "ravu setup".`)
    return codexModel({
      auth: shared,
      fetch,
      model,
      onAuthUpdate: tokens => writeCodexCliSignIn(shared.refresh, tokens),
      sessionId: sharedSessionId,
    })(options)
  }
}
