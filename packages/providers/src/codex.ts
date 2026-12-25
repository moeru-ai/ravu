import type { LanguageModel } from '@xsai/text'
import type { CodexAuthTokens, CreateCodexResult } from 'xsai-codex'

import { createCodex } from 'xsai-codex'

export interface CodexModelOptions {
  auth: CodexAuthTokens
  fetch?: (request: Request) => Promise<Response>
  model: string
  onAuthUpdate: (tokens: CodexAuthTokens) => void
  sessionId: string
}

export const codexLanguageModel = ({ auth, fetch, model, onAuthUpdate, sessionId }: CodexModelOptions): LanguageModel => {
  let provider: Promise<CreateCodexResult> | undefined
  return async (options) => {
    if (provider === undefined) {
      const starting = createCodex({
        auth,
        fetch,
        onAuthUpdate,
        sessionId,
      })
      provider = starting
      starting.catch(() => {
        if (provider !== starting)
          return
        provider = undefined
      })
    }
    return (await provider)(model)(options)
  }
}
