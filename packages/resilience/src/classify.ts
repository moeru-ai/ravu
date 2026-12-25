import { HttpError, XSAIError } from '@xsai/text'

import { EmptyResponseError, ModelTimeoutError, StepCancelledError } from './errors'

const CONTEXT_OVERFLOW = /context[_ ](?:length|window)|too many tokens/i

// OpenCode Go intermittently rejects history whose tool calls are all answered; the same request later succeeds.
const UNPAIRED_TOOL_CALLS = /insufficient tool messages/i

export const RETRIABLE_STATUS_CODES: readonly number[] = [
  408,
  429,
  ...Array.from({ length: 100 }, (_, index) => 500 + index),
]

const retriable = new Set(RETRIABLE_STATUS_CODES)

export type Failure = 'billing' | 'fatal' | 'overflow' | 'retry' | 'switch'

export const isBillingBody = (body: string): boolean => /insufficient_quota|billing/i.test(body)

export const classify = (error: unknown): Failure => {
  if (error instanceof HttpError) {
    if (error.status === 400 && CONTEXT_OVERFLOW.test(error.body))
      return 'overflow'
    if (error.status === 402 || (error.status === 429 && isBillingBody(error.body)))
      return 'billing'
    if (error.status === 401 || error.status === 403)
      return 'switch'
    return retriable.has(error.status) || UNPAIRED_TOOL_CALLS.test(error.body)
      ? 'retry'
      : 'fatal'
  }
  if (error instanceof XSAIError) {
    return error.code === 'network-error' || error.code === 'truncated-stream'
      ? 'retry'
      : 'fatal'
  }
  if (error instanceof EmptyResponseError || error instanceof ModelTimeoutError || error instanceof StepCancelledError)
    return 'retry'
  return 'fatal'
}
