import process from 'node:process'

import { z } from 'zod'

import { envKeyOf, findProvider } from './providers'

export const providerOptionsSchema = z.strictObject({
  apiKey: z.string().optional(),
  baseURL: z.string().optional(),
  model: z.string().optional(),
  provider: z.string(),
})

export const resolveApiKey = (provider: string, explicit: string | undefined): string | undefined => {
  if (explicit !== undefined && explicit !== '')
    return explicit
  const listed = findProvider(provider)
  const envKey = listed === undefined
    ? undefined
    : envKeyOf(listed)
  return envKey === undefined
    ? undefined
    : process.env[envKey]
}
