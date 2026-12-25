import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { resolveRavuHome } from '@ravu/setup/home'

export interface Feed {
  cap: number
  exclude: string[]
  include: string[]
  name: string
  pollIntervalMs: number
  url: string
}

export const ravufeedDatabasePath = (): string => {
  const databasePath = join(resolveRavuHome().data, 'ravufeed', 'ravufeed.db')
  mkdirSync(dirname(databasePath), { recursive: true })
  return databasePath
}
