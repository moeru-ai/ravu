import type { OAuthDiscoveryState, StoredOAuthClientInformation, StoredOAuthTokens } from '@modelcontextprotocol/client'

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { z } from 'zod'

import { checkServerName } from './names'

export interface ConnectorRecord {
  authorizationServerUrl?: string
  clientInformation?: StoredOAuthClientInformation
  codeVerifier?: string
  discoveryState?: OAuthDiscoveryState
  redirectUrl?: string
  state?: string
  tokens?: StoredOAuthTokens
  url: string
}

const connectorRecordSchema = z.object({
  authorizationServerUrl: z.string().optional(),
  clientInformation: z.custom<StoredOAuthClientInformation>().optional(),
  codeVerifier: z.string().optional(),
  discoveryState: z.custom<OAuthDiscoveryState>().optional(),
  redirectUrl: z.string().optional(),
  state: z.string().optional(),
  tokens: z.custom<StoredOAuthTokens>().optional(),
  url: z.string(),
})

export class ConnectorStore {
  private readonly directory: string

  constructor(dataDir: string) {
    this.directory = join(dataDir, 'connectors')
  }

  list(): { name: string, record: ConnectorRecord }[] {
    if (!existsSync(this.directory))
      return []
    return readdirSync(this.directory)
      .filter(file => file.endsWith('.json'))
      .map(file => file.slice(0, -5))
      .sort((left, right) => left.localeCompare(right))
      .flatMap((name) => {
        const record = this.read(name)
        return record === undefined
          ? []
          : [
              { name, record },
            ]
      })
  }

  path(name: string): string {
    checkServerName(name)
    return join(this.directory, `${name}.json`)
  }

  read(name: string): ConnectorRecord | undefined {
    const path = this.path(name)
    if (!existsSync(path))
      return undefined
    const record = connectorRecordSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
    if (!record.success)
      throw new Error(`The connector file '${path}' is invalid.`)
    return record.data
  }

  remove(name: string): void {
    rmSync(this.path(name), { force: true })
  }

  save(name: string, record: ConnectorRecord): void {
    const path = this.path(name)
    mkdirSync(this.directory, { mode: 0o700, recursive: true })
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    chmodSync(path, 0o600)
  }
}
