import { withRetry } from 'fetch-extras'

import { isBillingBody, RETRIABLE_STATUS_CODES } from './classify'

const retryingFetch = withRetry({
  methods: ['POST'],
  shouldRetry: async ({ response }) => {
    if (response?.status !== 429)
      return true
    return !isBillingBody(await response.clone().text())
  },
  statusCodes: RETRIABLE_STATUS_CODES,
})(fetch)

export const resilientFetch = async (request: Request): Promise<Response> => {
  const body = request.body === null
    ? undefined
    : await request.arrayBuffer()
  return retryingFetch(request.url, {
    body,
    headers: request.headers,
    method: request.method,
    signal: request.signal,
  })
}
