import type { ModelsDevCache, ModelsDevCacheEntry, Provider as XsaiProvider } from '@xsai-ext/providers/core'

import type { BaseURLs } from './providers'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { fetchModelsDev } from '@xsai-ext/providers/core'

import { BUILTIN_CATALOG, WIRE_APIS } from './providers'

export type Catalog = Record<string, XsaiProvider>

export type CatalogModel = XsaiProvider['models'][string]

export type CatalogProvider = XsaiProvider

export const catalogBaseURLs = (provider: CatalogProvider): BaseURLs => Object.fromEntries(
  WIRE_APIS.flatMap((api) => {
    const baseURL = provider.defaults?.[api]?.baseURL
    return baseURL === undefined
      ? []
      : [
          [
            api,
            baseURL.endsWith('/')
              ? baseURL
              : `${baseURL}/`,
          ],
        ]
  }),
)

export const catalogEnvKey = (provider: CatalogProvider): string | undefined => provider.env[0]

const entryOf = (value: unknown): ModelsDevCacheEntry | undefined => {
  if (typeof value !== 'object' || value === null)
    return undefined
  const entry = value as Record<string, unknown>
  return entry.providers !== null && typeof entry.providers === 'object'
    ? {
        etag: typeof entry.etag === 'string'
          ? entry.etag
          : undefined,
        providers: entry.providers as Catalog,
      }
    : undefined
}

const readEntry = (path: string): ModelsDevCacheEntry | undefined => {
  if (!existsSync(path))
    return undefined
  try {
    return entryOf(JSON.parse(readFileSync(path, 'utf8')) as unknown)
  }
  catch {
    return undefined
  }
}

const fileCache = (path: string): ModelsDevCache => ({
  get: () => readEntry(path),
  set: (entry) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(entry))
  },
})

const snapshotCatalog: Catalog = Object.fromEntries(Object.entries(BUILTIN_CATALOG).flatMap(([id, provider]) => {
  const models = Object.fromEntries(Object.entries(provider.models).flatMap(([modelId, model]) => {
    const routes = Object.fromEntries(WIRE_APIS.flatMap(api => model.routes[api] === undefined
      ? []
      : [
          [api, model.routes[api]],
        ]))
    return Object.keys(routes).length === 0
      ? []
      : [
          [
            modelId,
            { ...model, routes },
          ],
        ]
  }))
  return Object.keys(models).length === 0
    ? []
    : [
        [
          id,
          {
            ...provider,
            defaults: Object.fromEntries(WIRE_APIS.flatMap(api => provider.defaults?.[api] === undefined
              ? []
              : [
                  [api, provider.defaults[api]],
                ])),
            models,
          },
        ],
      ]
}))

const snapshot = (): Catalog => snapshotCatalog

export const fetchCatalog = async (cachePath: string, fetch: typeof globalThis.fetch = globalThis.fetch): Promise<Catalog> => {
  try {
    return await fetchModelsDev({
      cache: fileCache(cachePath),
      fetch,
      protocols: [...WIRE_APIS],
      signal: AbortSignal.timeout(30_000),
      staleOnError: true,
      url: 'https://models.dev/experimental/v2.0/api.json?type=chat',
    })
  }
  catch {
    return readEntry(cachePath)?.providers ?? snapshot()
  }
}
