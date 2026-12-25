import type { Clock } from '@ravu/core'
import type { ConfigFile } from '@ravu/ravu/internal'

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const DOCKER_LIBRARY = '/usr/local/lib/libfaketime.so.1'
const DOCKER_OFFSET_FILE = '/root/.faketime'
const LOCAL_LIBRARY_DIRECTORIES = ['/usr/lib/faketime', '/usr/lib64/faketime']

export const offsetFileOf = (data: string): string => join(data, 'docker', 'home', '.faketime')

export const writeOffset = (file: string, clock: Clock): void => {
  const seconds = Math.round((clock.now() - Date.now()) / 1000)
  mkdirSync(dirname(file), { recursive: true })
  const sign = seconds < 0
    ? '-'
    : '+'
  writeFileSync(file, `${sign}${Math.abs(seconds)}s\n`)
}

export const findLocalLibrary = (): string | undefined => {
  const multiarch = existsSync('/usr/lib')
    ? readdirSync('/usr/lib').map(name => join('/usr/lib', name, 'faketime'))
    : []
  return [
    ...multiarch,
    ...LOCAL_LIBRARY_DIRECTORIES,
  ]
    .map(directory => join(directory, 'libfaketime.so.1'))
    .find(existsSync)
}

const faketimeEnv = (library: string, file: string): Record<string, string> => ({
  FAKETIME_NO_CACHE: '1',
  FAKETIME_TIMESTAMP_FILE: file,
  LD_PRELOAD: library,
})

export const withFaketime = (plugins: ConfigFile['plugins'], offsetFile: string, localLibrary: string | undefined): ConfigFile['plugins'] => {
  const envs: Record<string, Record<string, string>> = {
    'shell-docker': faketimeEnv(DOCKER_LIBRARY, DOCKER_OFFSET_FILE),
    ...(localLibrary !== undefined && {
      'shell-local': faketimeEnv(localLibrary, offsetFile),
    }),
  }
  return {
    ...plugins,
    ...Object.fromEntries(Object.entries(envs).flatMap(([name, env]) => {
      const configured = plugins[name]
      return typeof configured === 'object'
        ? [
            [
              name,
              {
                ...configured,
                env: {
                  ...configured.env as Record<string, string> | undefined,
                  ...env,
                },
              },
            ],
          ]
        : []
    })),
  }
}
