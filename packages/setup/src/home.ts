import { join, resolve } from 'node:path'
import { env } from 'node:process'

import { xdgConfig, xdgData } from 'xdg-basedir'

export { expandVariables, readSecretsFile, writeSecret } from './files'

export interface RavuHome {
  config: string
  data: string
  fromEnv: boolean
}

const set = (value: string | undefined): string | undefined =>
  value === undefined || value === ''
    ? undefined
    : resolve(value)

export const resolveRavuHome = (): RavuHome => {
  const home = set(env.RAVU_HOME)
  return {
    config: set(env.RAVU_CONFIG_HOME) ?? home ?? join(xdgConfig!, 'ravu'),
    data: home ?? join(xdgData!, 'ravu'),
    fromEnv: home !== undefined,
  }
}
